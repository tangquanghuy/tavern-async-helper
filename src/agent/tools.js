// agent/tools.js —— 配置 Agent 的工具集（纯逻辑，无 DOM/CONFIG 依赖，可在 node 下直接测试）。
//
// 设计见《异步助手-配置Agent设计.md》§四。要点：
//  - 所有写工具操作的是「草稿方案」(draftScheme)，不碰 CONFIG；用户确认后才落地。
//  - 工具错误三分类（借鉴 TauriTavern ToolSystem §11）：
//      · 可恢复错误  → ToolResult.isError=true 回灌，run 继续（绝大多数）
//      · 空结果      → 正常成功，不当错误
//      · 系统失败    → 抛 ToolSystemError，引擎 fail-fast
//  - read-before-edit：覆盖已存在单元前必须本轮读过它；配字段/条件/订阅前必须读过对应单元字段目录。
//  - 每个写工具执行后自动跑 validateScheme，把新引入的 error 一并回灌（自校验闭环）。
//
// 用法：
//   const tk = createToolset(draft, { apiProfiles, validateScheme });
//   tk.specs                      // 工具定义数组（喂给 LLM 的 function 声明）
//   await tk.execute({ id, name, args })  // 执行一个 canonical ToolCall，返回 canonical ToolResult

// ---- 系统失败：引擎应 fail-fast，不回灌重试 ----
// 携带结构化执行状态 executionStatus='system_error'（需求 11.1/11.4），
// 供 loop 层依结构化状态判定 fail-fast，而非解析错误消息文本（与任务 6 衔接）。
export class ToolSystemError extends Error {
  constructor(msg, reasonCode) {
    super(msg);
    this.name = 'ToolSystemError';
    this.executionStatus = 'system_error';
    this.reasonCode = reasonCode || 'tool_system_error';
    this.retryable = false;
  }
}

// Tier 2 数据库纯函数（node-safe，无 CONFIG 依赖）——供 defineTable / viewTable 在草稿库上操作。
import { createDatabase, normalizeDatabase, createTable, selectRows, listTables } from '../store/database.js';
// SKILL 注册表：storage / frontend / worldbook / regex 等知识包
// - doc 合并进 SCHEMA_DOC（重内容由 get_schema_doc 按需取）
// - toolDefs 从 allToolDefs() 获取（新架构）
import { builtinSkillRegistry } from '../skills/index.js';
// 世界书条目查询（配置助手需了解角色卡/全局世界书的条目结构，才能配置 worldbook_entry 落点）。
import { getEntries as wbGetEntries, getCharPrimaryBook } from '../store/worldbook-gateway.js';
import { listWorldbooks, getEntryStrategyType, getEntryPrimaryKeys, isWorldbookEntryEnabled } from '../worldbook/worldbook.js';
import {
  parseRequirementItems,
  parseTaskItems,
  validateRequirementItems,
  validateTaskItems,
  nextOpenTask,
  applyTaskStatus,
  incompleteTaskIds,
} from './spec-items.js';
import { previewRegex, previewFormatFix, parseSelectEjsRefs, clipWorldbookContent } from './spec-preview.js';

function stableStringify(value) {
  const normalize = (v) => {
    if (v === undefined) return null;
    if (v == null || typeof v !== 'object') {
      return (typeof v === 'number' && !Number.isFinite(v)) ? null : v;
    }
    if (Array.isArray(v)) return v.map(normalize);
    return Object.keys(v).sort().reduce((out, key) => {
      out[key] = normalize(v[key]);
      return out;
    }, {});
  };
  return JSON.stringify(normalize(value));
}

function normalizedDraftSnapshotForChange(value) {
  const snap = clone(value || {});
  if (!Array.isArray(snap.units)) snap.units = [];
  if (!snap.review || typeof snap.review !== 'object' || Array.isArray(snap.review)) snap.review = {};
  if (!Array.isArray(snap.review.outputs)) snap.review.outputs = [];
  if (!snap.presets || typeof snap.presets !== 'object' || Array.isArray(snap.presets)) snap.presets = {};
  if (!Array.isArray(snap.regexes)) snap.regexes = [];
  if (!snap.worldbook || typeof snap.worldbook !== 'object' || Array.isArray(snap.worldbook)) snap.worldbook = {};
  if (!snap.worldbook.profiles || typeof snap.worldbook.profiles !== 'object' || Array.isArray(snap.worldbook.profiles)) snap.worldbook.profiles = {};
  if (snap.showcaseHtml == null) snap.showcaseHtml = '';
  return snap;
}

// ---- 世界书查询工具的执行器（run 函数），定义元数据从 skill registry 读取 ----
const worldbookToolRunners = {
  list_worldbooks: {
    async run() {
      try {
        const books = listWorldbooks();
        return { ok: true, worldbooks: books };
      } catch (e) {
        return { ok: false, isError: true, error: `获取世界书列表失败：${e.message}` };
      }
    },
  },
  get_char_worldbooks: {
    async run() {
      try {
        const primary = await getCharPrimaryBook();
        // 尝试获取附加世界书（TavernHelper.getCharWorldbookNames）
        let additional = [];
        const wins = [typeof window !== 'undefined' ? window : null, typeof globalThis !== 'undefined' ? globalThis : null].filter(Boolean);
        for (const w of wins) {
          const fn = (w.TavernHelper && w.TavernHelper.getCharWorldbookNames) || w.getCharWorldbookNames;
          if (typeof fn === 'function') {
            try {
              const result = fn('current');
              if (result && Array.isArray(result.additional)) additional = result.additional;
            } catch (_) {}
            break;
          }
        }
        return { ok: true, primary: primary || null, additional, hint: '主世界书(primary)是角色卡绑定的核心世界书，条目通常写到这里。' };
      } catch (e) {
        return { ok: false, isError: true, error: `获取角色卡世界书失败：${e.message}` };
      }
    },
  },
  list_worldbook_entries: {
    async run(args) {
      const bookName = String(args && args.bookName || '').trim();
      if (!bookName) return { ok: false, isError: true, error: 'list_worldbook_entries 需要 bookName' };
      try {
        const entries = await wbGetEntries(bookName);
        const summary = entries.map(e => {
          const strategyType = getEntryStrategyType(e);
          const isConst = strategyType === 'constant';
          const isSelective = strategyType === 'selective';
          const keys = isSelective ? getEntryPrimaryKeys(e) : [];
          const enabled = isWorldbookEntryEnabled(e);
          return {
            uid: e.uid,
            name: e.name || e.comment || `条目${e.uid}`,
            type: isConst ? 'constant(蓝灯)' : (isSelective ? 'selective(绿灯)' : 'other'),
            keys: keys.slice(0, 5).map(k => String(k).trim()),
            keysCount: keys.length,
            enabled,
            contentLength: (e.content || '').length,
          };
        });
        return {
          ok: true,
          bookName,
          entryCount: entries.length,
          entries: summary,
          hint: '蓝灯(constant)=常驻激活，绿灯(selective)=关键词触发。用 get_worldbook_entry 查看具体条目内容。',
        };
      } catch (e) {
        return { ok: false, isError: true, error: `读取世界书条目失败：${e.message}` };
      }
    },
  },
  get_worldbook_entry: {
    async run(args) {
      const bookName = String(args && args.bookName || '').trim();
      const uid = args && args.uid;
      const batchMode = Array.isArray(args && args.uids);
      const requestedUids = (batchMode ? args.uids : [uid])
        .map(v => String(v == null ? '' : v).trim())
        .filter(Boolean);
      if (!bookName) return { ok: false, isError: true, error: 'get_worldbook_entry 需要 bookName' };
      if (!requestedUids.length) return { ok: false, isError: true, error: 'get_worldbook_entry 需要 uid 或 uids' };
      try {
        const entries = await wbGetEntries(bookName);
        const byUid = new Map(entries.map(e => [String(e && e.uid), e]));
        const found = [];
        const missingUids = [];
        for (const key of requestedUids) {
          const entry = byUid.get(key);
          if (entry) found.push(entry); else missingUids.push(key);
        }
        const formatEntry = (entry) => {
          const strategyType = getEntryStrategyType(entry);
          const keys = getEntryPrimaryKeys(entry);
          // 提取位置信息
          const pos = entry.position || {};
          const positionType = typeof pos === 'object' ? pos.type : pos;
          const depth = typeof pos === 'object' ? pos.depth : entry.depth;
          const order = typeof pos === 'object' ? pos.order : entry.order;
          const clipped = clipWorldbookContent(entry.content || '', args && args.full === true);
          return {
            uid: entry.uid,
            name: entry.name || entry.comment || `条目${entry.uid}`,
            enabled: isWorldbookEntryEnabled(entry),
            strategyType,
            keys,
            position: { type: positionType, depth, order },
            content: clipped.content,
            excerpted: clipped.excerpted,
            contentLength: clipped.contentLength,
          };
        };
        if (batchMode) {
          if (!found.length) return { ok: false, isError: true, error: `条目不存在：${bookName}/${requestedUids.join(', ')}` };
          return {
            ok: true,
            bookName,
            entryCount: found.length,
            entries: found.map(formatEntry),
            missingUids,
            hint: missingUids.length
              ? `有 ${missingUids.length} 个 uid 未找到；已返回找到的条目。`
              : '已批量返回所选世界书条目详情。',
          };
        }
        const entry = found[0];
        if (!entry) return { ok: false, isError: true, error: `条目不存在：${bookName}/${uid}` };
        return { ok: true, entry: formatEntry(entry) };
      } catch (e) {
        return { ok: false, isError: true, error: `读取条目详情失败：${e.message}` };
      }
    },
  },
};

// 合并 worldbook toolDefs 与 worldbookToolRunners，生成完整工具定义
function buildWorldbookTools() {
  const out = {};
  const allDefs = builtinSkillRegistry.allToolDefs();
  // 只取 worldbook skill 的工具
  const worldbookToolNames = ['list_worldbooks', 'get_char_worldbooks', 'list_worldbook_entries', 'get_worldbook_entry'];
  for (const name of worldbookToolNames) {
    const def = allDefs[name];
    const runner = worldbookToolRunners[name];
    if (!def || !runner) continue;
    out[name] = { ...def, run: runner.run };
  }
  return out;
}

// ---- 正则工具的执行器（run 函数），定义元数据从 skill registry 读取 ----
// 正则工具操作草稿方案的 regexes 数组，不提供删除 API。
// 修改时自动备份原始状态到 _regexBackups，支持 restore_regex 恢复。
function buildRegexToolRunners(draft, state) {
  // state: { readRegexes: Set, regexBackups: Map<id, backup> }
  const ensureRegexes = () => { if (!Array.isArray(draft.regexes)) draft.regexes = []; return draft.regexes; };
  const findRegex = id => ensureRegexes().find(r => r && r.id === String(id || '').trim());
  const uuid = () => 'rx-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);

  const regexSummary = r => ({
    id: r.id,
    name: r.scriptName || '(未命名)',
    disabled: !!r.disabled,
    placement: Array.isArray(r.placement) ? r.placement : [2],
    markdownOnly: !!r.markdownOnly,
    promptOnly: !!r.promptOnly,
    builtin: !!r.builtin,
    hasBackup: state.regexBackups.has(r.id),
  });

  return {
    list_regexes: {
      run() {
        const regexes = ensureRegexes();
        return {
          ok: true,
          count: regexes.length,
          regexes: regexes.map(regexSummary),
          hint: '用 get_regex(id) 查看某正则的完整配置（匹配模式、替换内容等）。',
        };
      },
    },
    get_regex: {
      run(args) {
        const id = String(args && args.id || '').trim();
        if (!id) return { ok: false, isError: true, error: 'get_regex 缺少 id' };
        const r = findRegex(id);
        if (!r) return { ok: false, isError: true, error: `正则不存在：${id}（用 list_regexes 看现有正则）` };
        state.readRegexes.add(id);
        return {
          ok: true,
          regex: {
            id: r.id,
            scriptName: r.scriptName || '',
            findRegex: r.findRegex || '',
            replaceString: r.replaceString || '',
            placement: Array.isArray(r.placement) ? r.placement : [2],
            disabled: !!r.disabled,
            markdownOnly: !!r.markdownOnly,
            promptOnly: !!r.promptOnly,
            minDepth: typeof r.minDepth === 'number' ? r.minDepth : 0,
            maxDepth: typeof r.maxDepth === 'number' ? r.maxDepth : 30,
            builtin: !!r.builtin,
          },
          hasBackup: state.regexBackups.has(id),
        };
      },
    },
    create_regex: {
      run(args) {
        const input = args && args.regex;
        if (!input || typeof input !== 'object') return { ok: false, isError: true, error: 'create_regex 需要 regex 对象' };
        const scriptName = String(input.scriptName || '').trim();
        if (!scriptName) return { ok: false, isError: true, error: '正则缺少 scriptName（名称）' };
        const findRegexStr = String(input.findRegex || '').trim();
        if (!findRegexStr) return { ok: false, isError: true, error: '正则缺少 findRegex（匹配模式）' };
        const id = uuid();
        const newRegex = {
          id,
          scriptName,
          findRegex: findRegexStr,
          replaceString: typeof input.replaceString === 'string' ? input.replaceString : '',
          trimStrings: [],
          placement: Array.isArray(input.placement) ? input.placement.map(Number).filter(n => !isNaN(n)) : [2],
          disabled: !!input.disabled,
          markdownOnly: input.markdownOnly !== false, // 默认 true，仅影响显示
          promptOnly: !!input.promptOnly,
          runOnEdit: true,
          substituteRegex: 0,
          minDepth: typeof input.minDepth === 'number' ? input.minDepth : 0,
          maxDepth: typeof input.maxDepth === 'number' ? input.maxDepth : 30,
          builtin: false, // 助手创建的不是内置
        };
        ensureRegexes().push(newRegex);
        state.readRegexes.add(id);
        return { ok: true, action: 'created', id, regex: regexSummary(newRegex) };
      },
    },
    update_regex: {
      run(args) {
        const id = String(args && args.id || '').trim();
        if (!id) return { ok: false, isError: true, error: 'update_regex 缺少 id' };
        const r = findRegex(id);
        if (!r) return { ok: false, isError: true, error: `正则不存在：${id}` };
        if (!state.readRegexes.has(id)) {
          return { ok: false, isError: true, error: `修改正则「${id}」前必须先 get_regex("${id}") 确认现状（read-before-edit）。` };
        }
        const updates = args && args.regex;
        if (!updates || typeof updates !== 'object') return { ok: false, isError: true, error: 'update_regex 需要 regex 对象' };
        // 自动备份（仅首次修改时备份）
        if (!state.regexBackups.has(id)) {
          state.regexBackups.set(id, JSON.parse(JSON.stringify(r)));
        }
        // 应用更新
        if (typeof updates.scriptName === 'string') r.scriptName = updates.scriptName.trim();
        if (typeof updates.findRegex === 'string') r.findRegex = updates.findRegex;
        if (typeof updates.replaceString === 'string') r.replaceString = updates.replaceString;
        if (Array.isArray(updates.placement)) r.placement = updates.placement.map(Number).filter(n => !isNaN(n));
        if (typeof updates.disabled === 'boolean') r.disabled = updates.disabled;
        if (typeof updates.markdownOnly === 'boolean') r.markdownOnly = updates.markdownOnly;
        if (typeof updates.promptOnly === 'boolean') r.promptOnly = updates.promptOnly;
        if (typeof updates.minDepth === 'number') r.minDepth = updates.minDepth;
        if (typeof updates.maxDepth === 'number') r.maxDepth = updates.maxDepth;
        return {
          ok: true,
          action: 'updated',
          id,
          regex: regexSummary(r),
          hint: '已自动备份修改前状态，可用 restore_regex 恢复。',
        };
      },
    },
    restore_regex: {
      run(args) {
        const id = String(args && args.id || '').trim();
        if (!id) return { ok: false, isError: true, error: 'restore_regex 缺少 id' };
        const backup = state.regexBackups.get(id);
        if (!backup) return { ok: false, isError: true, error: `正则「${id}」没有备份可恢复（未被修改过，或已恢复）。` };
        const regexes = ensureRegexes();
        const idx = regexes.findIndex(r => r && r.id === id);
        if (idx < 0) {
          // 原正则被删了（不应该，但防御性处理）：重新插入
          regexes.push(backup);
        } else {
          regexes[idx] = backup;
        }
        state.regexBackups.delete(id);
        return { ok: true, action: 'restored', id, hint: '已恢复到修改前状态。' };
      },
    },
  };
}

// 合并 regex toolDefs 与 regexToolRunners，生成完整工具定义
function buildRegexTools(draft, state) {
  const out = {};
  const allDefs = builtinSkillRegistry.allToolDefs();
  // 只取 regex skill 的工具
  const regexToolNames = ['list_regexes', 'get_regex', 'create_regex', 'update_regex', 'restore_regex'];
  const runners = buildRegexToolRunners(draft, state);
  for (const name of regexToolNames) {
    const def = allDefs[name];
    const runner = runners[name];
    if (!def || !runner) continue;
    out[name] = { ...def, run: runner.run };
  }
  return out;
}

// ---- 提示词预设工具的执行器（run 函数），定义元数据从 preset skill 读取 ----
// 操作草稿方案的 presets 对象。
//
// 对助手暴露的心智模型（刻意隐藏底层 head/占位机制）：
//   副API最终看到的提示词 = [固定系统头部(助手无需也不能写)] + [助手写的任务指令 instructions]
//                          + [世界书(若 showWorldbook)] + [最近正文] + [尾部字段说明(自动，来自单元 format.fields)]
//   助手只负责"头尾之间"：任务指令 + 是否给副API看世界书。
//   看多少楼正文 / 输出字段 / 绑定 都在单元上（impl.sub.contextTurns / format.fields / presetName），用 upsert_unit 设。
// 覆盖/删除前 read-before-edit（先 get_preset）；改动自动备份，支持 restore_preset 恢复。
const PRESET_BODY_ID = '__body__';
const PRESET_WORLDBOOK_ID = '__worldbook__';
const PRESET_SPECIAL_KINDS = ['body', 'worldbook', 'tools'];
const PRESET_ROLES = ['system', 'user', 'assistant'];

function normalizePresetBlock(input, fallbackRole) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return { role: PRESET_ROLES.includes(source.role) ? source.role : fallbackRole, content: String(source.content || '') };
}

function buildPresetModules(input) {
  const source = Array.isArray(input && input.modules) ? input.modules : [];
  const out = source.map((module, index) => {
    if (!module || typeof module !== 'object') return null;
    const kind = ['task', 'body', 'worldbook', 'tools'].includes(module.kind) ? module.kind : 'task';
    return {
      id: String(module.id || '').trim() || `pm-${Date.now().toString(36)}-${index}`,
      name: String(module.name || '').trim() || `任务模块 ${index + 1}`,
      enabled: module.enabled !== false,
      kind,
      role: PRESET_ROLES.includes(module.role) ? module.role : (kind === 'body' ? 'user' : 'system'),
      content: String(module.content || ''),
      inputLabel: String(module.inputLabel || '').trim(),
    };
  }).filter(Boolean);
  const worldbook = out.find(module => module.kind === 'worldbook' || module.id === PRESET_WORLDBOOK_ID);
  if (worldbook) {
    Object.assign(worldbook, { id: PRESET_WORLDBOOK_ID, kind: 'worldbook', enabled: input && input.showWorldbook === true, role: 'system' });
    if (!worldbook.name) worldbook.name = '世界书资料';
  } else out.unshift({ id: PRESET_WORLDBOOK_ID, name: '世界书资料', enabled: input && input.showWorldbook === true, kind: 'worldbook', role: 'system', content: '', inputLabel: '' });
  const body = out.find(module => module.kind === 'body' || module.id === PRESET_BODY_ID);
  if (body) {
    Object.assign(body, { id: PRESET_BODY_ID, kind: 'body', name: '待处理内容', enabled: true, role: 'user' });
    if (!body.inputLabel) body.inputLabel = '待处理内容';
  } else out.push({ id: PRESET_BODY_ID, name: '待处理内容', enabled: true, kind: 'body', role: 'user', content: '', inputLabel: '待处理内容' });
  const seen = new Set();
  return out.filter(module => {
    const key = PRESET_SPECIAL_KINDS.includes(module.kind) ? module.kind : module.id;
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

function buildPresetObject(input) {
  return {
    promptStructureVersion: 2,
    head: normalizePresetBlock(input && input.head, 'system'),
    modules: buildPresetModules(input),
    formatPrompt: normalizePresetBlock(input && input.formatPrompt, 'system'),
    tail: normalizePresetBlock(input && input.tail, 'assistant'),
    showWorldbook: input && input.showWorldbook === true,
  };
}

function boundPresetUnits(name, units) {
  return (Array.isArray(units) ? units : [])
    .filter(unit => unit && unit.impl && unit.impl.type === 'sub' && unit.impl.sub && unit.impl.sub.presetName === name)
    .map(unit => ({ id: unit.id, name: unit.name, responseMode: unit.impl.sub.responseMode || 'json', fields: unitReturnFields(unit) }));
}

function readPresetView(name, preset, boundUnits) {
  const source = preset && typeof preset === 'object' ? preset : {};
  return {
    name,
    promptStructureVersion: source.promptStructureVersion || 2,
    head: clone(source.head || { role: 'system', content: '' }),
    modules: clone(Array.isArray(source.modules) ? source.modules : []),
    formatPrompt: clone(source.formatPrompt || { role: 'system', content: '' }),
    tail: clone(source.tail || { role: 'assistant', content: '' }),
    showWorldbook: source.showWorldbook === true || !!(source.modules || []).find(module => module && module.kind === 'worldbook' && module.enabled !== false),
    boundUnits: clone(boundUnits || []),
    fieldOwnership: 'unit.impl.sub.format.fields',
  };
}

function buildPresetToolRunners(draft, state) {
  const ensurePresets = () => { if (!draft.presets || typeof draft.presets !== 'object') draft.presets = {}; return draft.presets; };
  const boundUnits = name => boundPresetUnits(name, draft.units);
  const summary = (name, preset) => ({
    name, promptStructureVersion: preset && preset.promptStructureVersion || 2,
    moduleCount: (preset && Array.isArray(preset.modules) ? preset.modules : []).filter(module => module && !PRESET_SPECIAL_KINDS.includes(module.kind)).length,
    showWorldbook: preset && preset.showWorldbook === true,
    boundUnits: boundUnits(name).map(unit => ({ id: unit.id, name: unit.name, responseMode: unit.responseMode, fieldCount: unit.fields.length })),
  });
  return {
    list_presets: { run() { const presets = ensurePresets(); const names = Object.keys(presets); return { ok: true, count: names.length, presets: names.map(name => summary(name, presets[name])), hint: '预设包含 head/modules/formatPrompt/tail；返回字段只在绑定单元中维护。' }; } },
    get_preset: { run(args) {
      const name = String(args && args.name || '').trim();
      if (!name) return { ok: false, isError: true, error: 'get_preset ?? name' };
      const preset = ensurePresets()[name];
      if (!preset) return { ok: false, isError: true, error: `预设不存在：${name}` };
      state.readPresets.add(name);
      return { ok: true, preset: readPresetView(name, preset, boundUnits(name)), hint: 'head/modules/formatPrompt/tail 可编辑；boundUnits.fields 只读。' };
    } },
    upsert_preset: { run(args) {
      const input = args && args.preset;
      if (!input || typeof input !== 'object') return { ok: false, isError: true, error: 'upsert_preset 需要完整 preset 对象' };
      const name = String(input.name || '').trim();
      if (!name) return { ok: false, isError: true, error: '预设缺少 name' };
      for (const block of ['head', 'formatPrompt', 'tail']) {
        if (!input[block] || typeof input[block] !== 'object') return { ok: false, isError: true, error: `preset.${block} 必须是 {role,content}` };
        if (!PRESET_ROLES.includes(input[block].role)) return { ok: false, isError: true, error: `preset.${block}.role 必须是 system/user/assistant` };
      }
      if (!Array.isArray(input.modules)) return { ok: false, isError: true, error: 'preset.modules 必须是有序数组' };
      if (Object.prototype.hasOwnProperty.call(input, 'format')) return { ok: false, isError: true, error: 'preset 不保存返回字段；字段只写在单元 impl.sub.format.fields' };
      const presets = ensurePresets();
      const exists = Object.prototype.hasOwnProperty.call(presets, name);
      if (exists && !state.readPresets.has(name)) return { ok: false, isError: true, error: `覆盖或删除预设「${name}」前请先 get_preset("${name}")。` };
      if (exists && !state.presetBackups.has(name)) state.presetBackups.set(name, clone(presets[name]));
      const next = buildPresetObject(input);
      presets[name] = next; state.readPresets.add(name);
      return { ok: true, action: exists ? 'updated' : 'created', name, preset: readPresetView(name, next, boundUnits(name)), hint: '预设已写入草稿；返回字段仍只由绑定单元拥有。' };
    } },
    delete_preset: { run(args) {
      const name = String(args && args.name || '').trim();
      if (!name) return { ok: false, isError: true, error: 'delete_preset ?? name' };
      if (name === '默认') return { ok: false, isError: true, error: '默认预设「默认」不可删除。' };
      const presets = ensurePresets();
      if (!Object.prototype.hasOwnProperty.call(presets, name)) return { ok: false, isError: true, error: `预设不存在：${name}` };
      if (!state.readPresets.has(name)) return { ok: false, isError: true, error: `覆盖或删除预设「${name}」前请先 get_preset("${name}")。` };
      const affected = boundUnits(name);
      if (!state.presetBackups.has(name)) state.presetBackups.set(name, clone(presets[name]));
      delete presets[name];
      return { ok: true, action: 'deleted', name, boundUnitsAffected: affected.map(unit => unit.id) };
    } },
    restore_preset: { run(args) {
      const name = String(args && args.name || '').trim();
      const backup = state.presetBackups.get(name);
      if (!backup) return { ok: false, isError: true, error: `预设「${name}」没有备份可恢复。` };
      ensurePresets()[name] = backup; state.presetBackups.delete(name); state.readPresets.add(name);
      return { ok: true, action: 'restored', name, preset: readPresetView(name, backup, boundUnits(name)) };
    } },
  };
}

// Merge preset toolDefs with runners.
function buildPresetTools(draft, state) {
  const out = {};
  const allDefs = builtinSkillRegistry.allToolDefs();
  const presetToolNames = ['list_presets', 'get_preset', 'upsert_preset', 'delete_preset', 'restore_preset'];
  const runners = buildPresetToolRunners(draft, state);
  for (const name of presetToolNames) {
    const def = allDefs[name];
    const runner = runners[name];
    if (!def || !runner) continue;
    out[name] = { ...def, run: runner.run };
  }
  return out;
}

// ---- 内置 schema 速查文档（get_schema_doc 返回；减少模型对格式的记忆负担）----
// 核心契约（单元/输出/枚举/规则）写死在此；SKILL 主题（storage / frontend...）由注册表合并进来。
const CORE_SCHEMA_DOC = {
  overview: [
    'A scheme contains units, presets, review.outputs, worldbook profiles, and related generic configuration.',
    'Preset order is head -> modules/input slots -> formatPrompt -> runtime unit field contract -> tail.',
    'Return fields are owned only by unit.impl.sub.format.fields; presets never own a duplicate field table.',
    'json_patch units declare a business field tree; the response envelope is always {update_analysis, patches}.',
    'Successful unit fields always enter Tier 0; worldbook_entry and db_table are additional persistence outputs.',
  ].join('\n'),
  presetSchema: {
    shape: {
      name: 'Preset name at tool input level', promptStructureVersion: 2,
      head: '{role:system|user|assistant,content:string}',
      modules: '[{id,name,enabled,kind:task|body|worldbook|tools,role,content,inputLabel?}] in order',
      formatPrompt: '{role,content}: complete user-maintained output protocol',
      unitOutputContract: 'Generated from the bound unit at runtime; read-only and not stored in preset',
      tail: '{role,content}: independent final task confirmation block',
      showWorldbook: 'boolean controlling the worldbook input slot',
    },
  },
  unit: {
    shape: {
      id: 'unique string', name: 'display name', enabled: 'boolean',
      timeoutMs: 'secondary API timeout in ms, default 120000',
      decisionSource: 'self, or the id of a steward unit that decides when this unit runs',
      retry: '{enabled:boolean default true, maxRetries:0-10 default 3}: retry after network/timeout/parse failure; user abort does not retry',
      trigger: { type: 'auto|order|pre', everyN: 'new AI floors between runs; browsing an existing swipe does not count; regenerate rolls back this floor and reruns', keyword: 'order keyword', situation: 'trigger description' },
      impl: {
        type: 'sub|inline',
        sub: {
          apiId: 'secondary API id', presetName: 'preset name', worldbookProfileId: 'worldbook profile id', contextTurns: 'recent context count',
          steward: 'true = this unit only decides which other units to run',
          responseMode: 'text|json|dual_block|json_patch',
          format: { fields: 'recursive fields: {key,type,desc?,required?,items?,properties?,values?,keyName?}; json_patch 声明业务树，不是响应形状' },
        },
        inline: { fields: '[{name,content}]' },
      },
      inputs: {
        worldbookEntries: '[{bookName,comment,label}]',
        databaseQueries: '[{table,op:all|get|where,label,projection?,limit?,primaryKey?,where?}]',
      },
    },
  },
  output: {
    shape: {
      id: 'string', name: 'string', enabled: 'boolean', sourceUnitId: 'source unit id',
      source: 'render|fixed|content', placement: 'injection placement or worldbook_entry/db_table',
      conditionMode: 'always|truthy|falsy|equals|not_equals', conditionField: 'source field', conditionValue: 'comparison value', template: 'render template',
      wbTarget: '{bookName,comment,disabled?}, with writeStrategy/contentFormat',
      dbTarget: '{table,rowMode:single|batch|patch,rowsFrom?,primaryKeyFrom,values:[{column,from}],patchTables?,writeStrategy}',
    },
  },
  dataView: {
    macro: '{{acu_view::viewId}}',
    shape: '{id,name,rootKey,sections:[{key,query,fieldAliases?,fieldOrder?}],serializer:{format:yaml|json|text,omitEmpty?,includeMeta?,compact?,hitFilter?:{field,floors}}}',
    consumers: ['AcuData.queryView/watchView', 'showcase', 'prompt/worldbook {{acu_view}}'],
    note: 'No access flags. Referencing a view id is the opt-in. Prefer AcuData.query/get/subscribe for arbitrary external table reads.',
  },
  worldbookBinding: {
    shape: '{id,enabled,bookName?,entryComment,activation:constant|selective,content,keysQuery?:{from,field,where?},order?,positionType?,commentPrefix?}',
    tools: ['list_worldbook_bindings', 'get_worldbook_binding', 'upsert_worldbook_binding', 'delete_worldbook_binding'],
    rules: [
      'Scheme-level config (worldbookBindings), same tier as dataViews/dataWrites — not inferred on DB load.',
      'Green/selective bindings MUST set keysQuery.from + field; never guess keyword column from the view.',
      'content usually {{acu_view::viewId}}; create the view first.',
      'Defaults: commentPrefix=[异步], positionType=after_character_definition, order from 800 upward.',
      'After scheme apply: DB load/commit ensures lorebook entries and syncs keys (serialized to avoid duplicates).',
      'constant = always-on digest; selective = keyword-triggered detail.',
      'Different from dataWrites worldbook_entry (unit output sink).',
    ],
  },
  database: {
    columnTypes: ['string', 'number', 'boolean', 'array', 'object'],
    persistLevels: ['chat', 'character'],
    queryOps: ['all', 'get', 'where'],
    rules: [
      'batch rowsFrom points to an object-array return field.',
      'patch rowsFrom points to a JSON Patch array; patchTables maps path roots such as npc to database tables.',
      'primaryKeyFrom and values.from are relative to fields in single mode and to each array element in batch mode.',
      'All db_table outputs from one unit form one database commit group.',
      'define_table writes name/columns/primaryKey plus optional desc and persistLevel (chat=follow this chat, character=share across chats).',
    ],
  },
  worldbookProfile: {
    shape: '{id,name,selectedBook,activationMode:respect_activation|force_selected,enabledBooks,enabledEntries:{[bookName]:uid[]},selectEjs}',
    tools: ['list_worldbook_profiles', 'get_worldbook_profile', 'upsert_worldbook_profile', 'delete_worldbook_profile', 'set_worldbook_settings'],
    rules: [
      'This is which lorebook entries the secondary API reads. Different from worldbookBindings (library → main-API lorebook).',
      'force_selected sends every checked non-empty entry; respect_activation follows blue/green lights.',
      'selectEjs is extra union, not a replacement for checks. Use getWorldInfo(entry) or getWorldInfo(book, entry). Read vars with getMessageVar("stat_data", { defaults: {} }). Do not pass null as the second argument.',
      'After creating a profile, call set_worldbook_settings to make it the selected one; units follow selectedProfileId.',
    ],
  },
  formatFix: {
    shape: '{enabled,bodyTagsText,bodyExcludeTagsText,bodyStripOtherTags,thinkingTagsText,terminalTagsText,actionTagsText,beautifyCardTagsText}',
    tools: ['get_format_fix', 'set_format_fix'],
    rules: [
      'Scheme-level body extraction for the body slot. Empty bodyTagsText = whole floor; filled = only those tag pairs.',
      'Empty bodyExcludeTagsText uses built-in defaults; filling it replaces the defaults entirely.',
    ],
  },
  reviewConfig: {
    shape: '{enabled,appendWaitTimeoutMs,waiterTimeoutMs,streamIdleFinalizeMs,beautify,noteBeautify}',
    tools: ['get_review_config', 'set_review_config'],
    note: 'review.enabled is the output master switch (panel label). false stops chat injection AND dataWrites (db/worldbook). Timeouts wait for the main-API stream. Chat modules use upsert_output; persistence uses upsert_data_write.',
  },
  enums: {
    'trigger.type': ['auto', 'order', 'pre'], 'impl.type': ['sub', 'inline'],
    responseMode: ['text', 'json', 'dual_block', 'json_patch'], 'field.type': ['string', 'number', 'boolean', 'array', 'object', 'map', 'any'],
    'output.source': ['render', 'fixed', 'content'],
    'output.placement': ['user_after', 'assistant_end', 'depth', 'preflight', 'live_panel', 'anchor_before_persona', 'anchor_after_persona', 'worldbook_entry', 'db_table'],
    'dbTarget.rowMode': ['single', 'batch', 'patch'], 'databaseQuery.op': ['all', 'get', 'where'],
    'output.writeStrategy': ['overwrite', 'append'], 'output.contentFormat': ['text', 'json', 'yaml'],
    'worldbook.activationMode': ['respect_activation', 'force_selected'],
  },
  rules: [
    'Read an existing preset or unit with get_preset/get_unit before editing it.',
    'Read get_field_catalog before field mappings and list_schema/view_table before database mappings.',
    'Execution-model prompts mention only visible labels, inputs, tasks, and output protocol; omit API scheduling, Tier, function, transaction, and persistence internals.',
    'content source is valid for natural-language chat/worldbook output and invalid for db_table field mappings.',
  ],
};

const FIELD_SCHEMA_TOOL = {
  type: 'object',
  properties: {
    key: { type: 'string' }, type: { type: 'string', enum: ['string', 'number', 'boolean', 'array', 'object', 'map', 'any'] },
    desc: { type: 'string' }, required: { type: 'boolean' },
    items: { type: 'object', description: 'Recursive array item schema: {type,desc?,required?,items?,properties?,values?,keyName?}' },
    properties: { type: 'array', items: { type: 'object' }, description: 'Recursive object child fields' },
    values: { type: 'object', description: 'map 每条记录的 schema: {type,desc?,required?,items?,properties?}' },
    keyName: { type: 'string', description: 'map 的索引键名，如 正式名 / current' },
  },
  required: ['key', 'type'], additionalProperties: false,
};

// Merge core contract and SKILL topics.
export const SCHEMA_DOC = Object.assign({}, CORE_SCHEMA_DOC, builtinSkillRegistry.docTopics());

function clone(x) {
  try { return structuredClone(x); } catch (_) { return JSON.parse(JSON.stringify(x)); }
}

// ---- 结构化执行状态（需求 11.1/11.2/11.5，design ExecutionOutcome）----
// 从工具的原始返回 raw 归一出结构化执行状态：
//   · 可恢复错误（raw.isError 为真）→ 'recoverable_error'，并带稳定 reasonCode 与 retryable 标志。
//   · 正常成功                      → 'ok'。
//   · 系统失败（工具内部抛异常）      → 由 ToolSystemError 承载 'system_error'（见 execute 的 catch）。
// 纯函数，供 toResult 调用，附加字段不改动 raw 自身（保持 structured 向后兼容）。
export function classifyExecutionOutcome(raw) {
  const isError = !!(raw && raw.isError);
  if (isError) {
    const reasonCode = (raw && typeof raw.reasonCode === 'string' && raw.reasonCode.trim())
      ? raw.reasonCode
      : 'tool_error';
    const retryable = (raw && typeof raw.retryable === 'boolean') ? raw.retryable : true;
    return { executionStatus: 'recoverable_error', reasonCode, retryable };
  }
  return { executionStatus: 'ok' };
}

// ---- 副作用分级与回放安全（需求 12，移植自 TavernHeadless replay-safety.ts 的精简纯函数思路）----
// 副作用级别集合（需求 12.1）：
//   · 'none'        —— 读工具 / 交互工具，无副作用。
//   · 'sandbox'     —— 改草稿的写工具，作用于草稿深拷贝、可整体放弃。
//   · 'irreversible'—— 不可逆外部副作用（如后续覆盖正文 / 动作 API）；本期无此类工具，闸门先接好。
export const SIDE_EFFECT_LEVELS = ['none', 'sandbox', 'irreversible'];

// 依据副作用级别与「是否已获不可逆许可」评估回放/自动执行安全性（纯函数，需求 12.2/12.3）。
// 精简 TavernHeadless evaluateToolReplaySafety：本框架的写工具都作用于可放弃草稿（sandbox），故可自动执行。
// @param {{sideEffectLevel?:string, allowIrreversible?:boolean}} input
// @returns {{replaySafety, canAutoExecute:boolean, requiresConfirmation:boolean, reason:string}}
export function evaluateReplaySafety(input = {}) {
  const sideEffectLevel = input && input.sideEffectLevel;
  const allowIrreversible = input && input.allowIrreversible;
  switch (sideEffectLevel) {
    case 'none':
      // 无副作用 → 随时可自动执行。
      return { replaySafety: 'safe', canAutoExecute: true, requiresConfirmation: false, reason: 'no_side_effect' };
    case 'sandbox':
      // 作用于草稿、可放弃 → 相位内允许自动执行（需求 12.3）。
      return { replaySafety: 'safe', canAutoExecute: true, requiresConfirmation: false, reason: 'sandbox_discardable' };
    case 'irreversible':
      // 不可逆：仅在显式许可下自动执行，否则须先确认（需求 12.2）。
      return allowIrreversible === true
        ? { replaySafety: 'confirm_on_replay', canAutoExecute: true, requiresConfirmation: false, reason: 'irreversible_explicitly_allowed' }
        : { replaySafety: 'never_auto_replay', canAutoExecute: false, requiresConfirmation: true, reason: 'irreversible_needs_confirmation' };
    default:
      // 未标注 / 非法级别：保守起见须先确认，不自动执行。
      return { replaySafety: 'uncertain', canAutoExecute: false, requiresConfirmation: true, reason: 'missing_side_effect_level' };
  }
}

// 自动执行判定（需求 12.2/12.3）：none / sandbox 可自动执行；irreversible 仅在 allowIrreversible===true 时可，否则须先确认。
// @param {{sideEffectLevel?:string, allowIrreversible?:boolean}} input
// @returns {boolean}
export function canAutoExecute(input = {}) {
  return evaluateReplaySafety(input).canAutoExecute === true;
}

// 复刻 getUnitReturnFields 纯逻辑（草稿态，不依赖 CONFIG）。
function unitReturnFields(unit) {
  if (!unit || typeof unit !== 'object' || !unit.impl) return [];
  const impl = unit.impl;
  if (impl.type === 'inline') {
    const fields = impl.inline && Array.isArray(impl.inline.fields) ? impl.inline.fields : [];
    return fields.filter(field => field && String(field.name || '').trim())
      .map(field => ({ key: String(field.name).trim(), type: 'string', desc: '', required: true }));
  }
  const format = impl.sub && impl.sub.format;
  const fields = format && Array.isArray(format.fields) ? format.fields : [];
  return fields.filter(field => field && String(field.key || '').trim()).map(field => clone(field));
}

function unitSummary(u) {
  return {
    id: u.id,
    name: u.name,
    enabled: u.enabled !== false,
    trigger: u.trigger && u.trigger.type,
    keyword: (u.trigger && u.trigger.keyword) || undefined,
    impl: u.impl && u.impl.type,
    steward: !!(u.impl && u.impl.sub && u.impl.sub.steward),
    responseMode: u.impl && u.impl.sub && u.impl.sub.responseMode || undefined,
    fields: unitReturnFields(u).map(f => f.key),
  };
}

function outputSummary(o) {
  return {
    id: o.id,
    name: o.name,
    enabled: o.enabled !== false,
    sourceUnitId: o.sourceUnitId || '',
    placement: o.placement,
    conditionMode: o.conditionMode || 'always',
    conditionField: o.conditionField || undefined,
  };
}

function readTaskBoard(getTaskBoard) {
  if (typeof getTaskBoard !== 'function') return [];
  try {
    const list = getTaskBoard();
    return Array.isArray(list) ? list : [];
  } catch (_) {
    return [];
  }
}

function finishSummaryOverclaimsApplied(summary) {
  const s = String(summary || '').trim();
  if (!s) return false;
  const explicitlyDraftOnly = /草稿|待确认|等待.{0,8}确认|确认后|待应用|未应用|改动预览|diff/i.test(s);
  if (explicitlyDraftOnly) return false;
  return /配置成功|已配置成功|配置完成|已配置完成|已完成配置|已配置好|已落地|已应用|已生效|已经生效|应用到方案|写入生效方案/.test(s);
}

/**
 * 创建工具集。
 * @param {object} draft 草稿方案（会被写工具就地修改）
 * @param {object} deps
 *   - validateScheme(scheme) => { ok, errors, warnings }（必填）
 *   - apiProfiles: [{id,name}]（可选，永不含 key）
 */
export function createToolset(draft, deps = {}) {
  const validateScheme = deps.validateScheme;
  if (typeof validateScheme !== 'function') throw new ToolSystemError('createToolset 缺少 validateScheme 依赖');
  const apiProfiles = Array.isArray(deps.apiProfiles) ? deps.apiProfiles.map(p => ({ id: p.id, name: p.name })) : [];
  // 输出模块规整器（unit-field-store）：注入 scheme-config 的 normalizeOutputModule，确保 agent 产出可执行。
  const normalizeOutputModule = typeof deps.normalizeOutputModule === 'function' ? deps.normalizeOutputModule : null;
  // 草稿数据库（Tier 2）：defineTable / viewTable 在此操作；调用方可经 tk.draftDb 在确认时落盘。
  let draftDb = normalizeDatabase(deps.initialDb || createDatabase());

  // ---- 相位策略（需求 3.1/4.3/4.4/14.7/14.8）----
  // phasePolicy 可缺省：缺省 = 全开（写工具暴露、保持既有行为向后兼容），且不暴露交互工具 ask_user
  // （ask_user 是需要 loop 层配合暂停的新工具，仅在相位显式开启时暴露）。
  //   · writeToolsEnabled === false（澄清/设计等只读相位）：specs 只暴露 sideEffectLevel==='none' 的只读/交互工具，
  //     写工具（sandbox）不进 specs；若写工具仍被 execute 调用，回灌 write_disabled_in_phase 诊断而非执行改动。
  //   · askUserEnabled === true：把 ask_user 纳入 specs，否则不暴露。
  const phasePolicy = (deps.phasePolicy && typeof deps.phasePolicy === 'object') ? deps.phasePolicy : null;
  // 缺省全开：仅当显式 writeToolsEnabled === false 才关闭写工具。
  const writeToolsEnabled = !(phasePolicy && phasePolicy.writeToolsEnabled === false);
  // ask_user 仅在显式 askUserEnabled === true 时暴露（缺省不暴露，保持既有行为）。
  const askUserEnabled = !!(phasePolicy && phasePolicy.askUserEnabled === true);
  const phaseReviewEnabled = !!(phasePolicy && phasePolicy.phaseReviewEnabled === true);
  const currentPhase = phasePolicy && typeof phasePolicy.phase === 'string' ? phasePolicy.phase : '';
  const requireDraftChange = !!(phasePolicy && phasePolicy.requireDraftChange === true);
  const getTaskBoard = typeof deps.getTaskBoard === 'function' ? deps.getTaskBoard : null;
  const updateTask = typeof deps.updateTask === 'function' ? deps.updateTask : null;
  const taskToolsEnabled = currentPhase === 'execute';
  const previewSelectEjs = typeof deps.previewSelectEjs === 'function' ? deps.previewSelectEjs : null;
  let autoBackupDone = typeof deps.hasSessionBackup === 'function' ? !!deps.hasSessionBackup() : false;
  const BIG_WRITE_TOOLS = new Set([
    'upsert_unit', 'delete_unit', 'upsert_preset', 'delete_preset',
    'upsert_worldbook_profile', 'delete_worldbook_profile', 'set_worldbook_settings',
    'create_regex', 'update_regex', 'set_showcase_html', 'define_table',
    'upsert_data_write', 'upsert_data_view', 'upsert_worldbook_binding',
    'upsert_output', 'delete_output', 'set_format_fix',
  ]);
  const ensureBigChangeBackup = () => {
    if (autoBackupDone) return null;
    if (typeof deps.duplicateScheme !== 'function') return null;
    if (typeof deps.hasSessionBackup === 'function' && deps.hasSessionBackup()) {
      autoBackupDone = true;
      return null;
    }
    const baseline = deps.changeBaselineDraft && typeof deps.changeBaselineDraft === 'object'
      ? deps.changeBaselineDraft
      : null;
    try {
      const result = deps.duplicateScheme(
        (baseline && baseline.id) || (draft && draft.id),
        baseline ? { scheme: baseline } : {},
      );
      autoBackupDone = true;
      if (typeof deps.onSchemeDuplicated === 'function') {
        try { deps.onSchemeDuplicated(result); } catch (_) { /* 记录失败不影响备份本身 */ }
      }
      return result;
    } catch (_) {
      return null;
    }
  };
  const confirmedRisks = new Set(
    Array.isArray(deps.confirmedRisks) ? deps.confirmedRisks.map((k) => String(k || '').trim()).filter(Boolean) : [],
  );
  const onPendingRiskWrite = typeof deps.onPendingRiskWrite === 'function' ? deps.onPendingRiskWrite : null;
  const riskGate = (key, question, toolName, args) => {
    const riskKey = String(key || '').trim();
    if (!riskKey || confirmedRisks.has(riskKey)) return null;
    if (onPendingRiskWrite) {
      try { onPendingRiskWrite({ key: riskKey, tool: toolName, args: clone(args || {}), question }); }
      catch (_) { /* 记录失败仍要挡住这次写入 */ }
    }
    return {
      ok: true,
      control: 'await_user',
      riskKey,
      prompt: {
        question,
        options: [
          { label: '确定继续', action: `confirm_risk:${riskKey}` },
          { label: '取消这次改动', action: 'cancel_risk' },
        ],
        allowFreeInput: false,
      },
    };
  };
  const baselineDraftForChange = Object.prototype.hasOwnProperty.call(deps, 'changeBaselineDraft')
    ? deps.changeBaselineDraft
    : draft;
  const baselineDbForChange = Object.prototype.hasOwnProperty.call(deps, 'changeBaselineDb')
    ? deps.changeBaselineDb
    : draftDb;
  const baselineDraftSnapshotForChange = normalizedDraftSnapshotForChange(baselineDraftForChange);
  const baselineDbSnapshotForChange = clone(normalizeDatabase(baselineDbForChange));
  const configChangeSignature = (draftValue, dbValue) => stableStringify({
    draft: normalizedDraftSnapshotForChange(draftValue),
    draftDb: normalizeDatabase(dbValue),
  });
  const initialConfigChangeSignature = stableStringify({
    draft: baselineDraftSnapshotForChange,
    draftDb: baselineDbSnapshotForChange,
  });
  const hasConfigChanged = () => configChangeSignature(draft, draftDb) !== initialConfigChangeSignature;

  // 本轮已读过的单元（read-before-edit 闸）：读过完整单元 / 读过字段目录。
  const readUnits = new Set();
  const readFieldCatalog = new Set();
  let readShowcase = false; // 改橱窗 HTML 前必须本轮先 get_showcase_html
  let finished = null; // { summary } 一旦 finish 成功

  // 正则工具状态：已读正则 + 修改备份（支持 restore_regex 恢复）
  const regexState = { readRegexes: new Set(), regexBackups: new Map() };
  // 预设工具状态：已读预设（read-before-edit）+ 修改/删除备份（支持 restore_preset 恢复）
  const presetState = { readPresets: new Set(), presetBackups: new Map() };

  const ensureUnits = () => { if (!Array.isArray(draft.units)) draft.units = []; return draft.units; };
  const ensureOutputs = () => {
    if (!draft.review || typeof draft.review !== 'object') draft.review = {};
    if (!Array.isArray(draft.review.outputs)) draft.review.outputs = [];
    return draft.review.outputs;
  };
  const ensureDataWrites = () => { if (!Array.isArray(draft.dataWrites)) draft.dataWrites = []; return draft.dataWrites; };
  const ensureDataViews = () => { if (!Array.isArray(draft.dataViews)) draft.dataViews = []; return draft.dataViews; };
  const ensureWorldbookBindings = () => { if (!Array.isArray(draft.worldbookBindings)) draft.worldbookBindings = []; return draft.worldbookBindings; };
  const readWorldbookProfiles = new Set();
  let readFormatFix = false;
  const peekWorldbook = () => {
    const wb = draft.worldbook && typeof draft.worldbook === 'object' && !Array.isArray(draft.worldbook) ? draft.worldbook : {};
    const profiles = wb.profiles && typeof wb.profiles === 'object' && !Array.isArray(wb.profiles) ? wb.profiles : {};
    const selected = String(wb.selectedProfileId || '').trim();
    return {
      selectedProfileId: (selected && profiles[selected])
        ? selected
        : (profiles.default ? 'default' : (Object.keys(profiles)[0] || 'default')),
      projectionEnabled: wb.projectionEnabled !== false,
      profiles,
    };
  };
  const ensureWorldbook = () => {
    if (!draft.worldbook || typeof draft.worldbook !== 'object' || Array.isArray(draft.worldbook)) draft.worldbook = {};
    if (!draft.worldbook.profiles || typeof draft.worldbook.profiles !== 'object' || Array.isArray(draft.worldbook.profiles)) {
      draft.worldbook.profiles = {};
    }
    if (!draft.worldbook.profiles.default) {
      draft.worldbook.profiles.default = {
        id: 'default', name: '默认', selectedBook: '',
        activationMode: 'respect_activation', enabledBooks: [], enabledEntries: {}, selectEjs: '',
      };
    }
    if (draft.worldbook.projectionEnabled == null) draft.worldbook.projectionEnabled = true;
    const selected = String(draft.worldbook.selectedProfileId || '').trim();
    if (!selected || !draft.worldbook.profiles[selected]) {
      draft.worldbook.selectedProfileId = draft.worldbook.profiles.default ? 'default' : (Object.keys(draft.worldbook.profiles)[0] || 'default');
    }
    return draft.worldbook;
  };
  const applySelectedProfileToUnits = (id) => {
    for (const unit of ensureUnits()) {
      if (unit && unit.impl && unit.impl.sub && typeof unit.impl.sub === 'object') {
        unit.impl.sub.worldbookProfileId = id;
      }
    }
  };
  const normalizeEnabledEntries = (raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out = {};
    for (const book of Object.keys(raw)) {
      const name = String(book || '').trim();
      if (!name) continue;
      const uids = Array.isArray(raw[book]) ? raw[book] : [];
      out[name] = uids.map(u => String(u).trim()).filter(Boolean);
    }
    return out;
  };
  const deriveEnabledBooks = (entries) => Object.keys(entries || {}).filter(name => Array.isArray(entries[name]) && entries[name].length);
  const profileSummary = (p) => {
    const entries = p && p.enabledEntries && typeof p.enabledEntries === 'object' ? p.enabledEntries : {};
    const entryCount = Object.keys(entries).reduce((n, book) => n + (Array.isArray(entries[book]) ? entries[book].length : 0), 0);
    const books = Array.isArray(p && p.enabledBooks) ? p.enabledBooks : deriveEnabledBooks(entries);
    return {
      id: p && p.id,
      name: (p && p.name) || (p && p.id) || '',
      activationMode: p && p.activationMode === 'force_selected' ? 'force_selected' : 'respect_activation',
      selectedBook: (p && p.selectedBook) || '',
      enabledBookCount: books.length,
      enabledEntryCount: entryCount,
      hasSelectEjs: !!(p && p.selectEjs && String(p.selectEjs).trim()),
    };
  };
  const persistLevelOf = (value, fallback = 'chat') => {
    const s = String(value == null ? '' : value).trim().toLowerCase();
    if (s === 'character' || s === 'worldbook' || s === 'cross_chat' || s === 'cross-chat') return 'character';
    if (s === 'chat') return 'chat';
    return fallback;
  };
  const peekSchemeTables = () => {
    if (!draft.database || typeof draft.database !== 'object' || Array.isArray(draft.database)) return [];
    return Array.isArray(draft.database.tables) ? draft.database.tables : [];
  };
  const schemeTableDefs = () => {
    if (!draft.database || typeof draft.database !== 'object' || Array.isArray(draft.database)) draft.database = { tables: [] };
    if (!Array.isArray(draft.database.tables)) draft.database.tables = [];
    return draft.database.tables;
  };
  const findSchemeTableDef = (name) => peekSchemeTables().find(t => t && String(t.name || '').trim() === name) || null;
  const upsertSchemeTableDef = ({ name, primaryKey, columns, desc, persistLevel }) => {
    const tables = schemeTableDefs();
    const idx = tables.findIndex(t => t && String(t.name || '').trim() === name);
    const prev = idx >= 0 ? tables[idx] : null;
    const next = {
      name,
      primaryKey,
      columns: (columns || []).map(c => {
        const col = { name: c.name, type: c.type || 'string' };
        const d = String(c.desc || '').trim();
        if (d) col.desc = d;
        return col;
      }),
      persistLevel: persistLevelOf(persistLevel, (prev && prev.persistLevel) || 'chat'),
    };
    const tableDesc = desc !== undefined ? String(desc || '').trim() : String(prev && prev.desc || '').trim();
    if (tableDesc) next.desc = tableDesc;
    if (idx >= 0) tables[idx] = next;
    else tables.push(next);
    return next;
  };
  const tableOverview = (name, live) => {
    const def = findSchemeTableDef(name);
    const columns = ((live && live.columns) || (def && def.columns) || []).map(c => {
      const col = { name: c.name, type: c.type };
      if (c.desc) col.desc = c.desc;
      return col;
    });
    const out = {
      name,
      primaryKey: (live && live.primaryKey) || (def && def.primaryKey) || '',
      columns,
      rowCount: live && live.rows ? Object.keys(live.rows).length : 0,
      persistLevel: (def && def.persistLevel) || 'chat',
    };
    if (def && def.desc) out.desc = def.desc;
    return out;
  };
  const collectTableOverviews = () => {
    const live = draftDb.tables || {};
    const names = new Set([...Object.keys(live), ...peekSchemeTables().map(t => t && String(t.name || '').trim()).filter(Boolean)]);
    return [...names].map(name => tableOverview(name, live[name]));
  };
  const formatFixSummary = () => {
    const ff = draft.formatFix && typeof draft.formatFix === 'object' && !Array.isArray(draft.formatFix) ? draft.formatFix : {};
    return {
      enabled: ff.enabled !== false,
      bodyTagsText: String(ff.bodyTagsText || ''),
      bodyExcludeTagsText: String(ff.bodyExcludeTagsText || ''),
      bodyStripOtherTags: ff.bodyStripOtherTags !== false,
    };
  };
  const reviewConfigSummary = () => {
    const r = draft.review && typeof draft.review === 'object' && !Array.isArray(draft.review) ? draft.review : {};
    return {
      enabled: r.enabled !== false,
      appendWaitTimeoutMs: r.appendWaitTimeoutMs,
      waiterTimeoutMs: r.waiterTimeoutMs,
      streamIdleFinalizeMs: r.streamIdleFinalizeMs,
    };
  };
  const bindingSummary = (item) => {
    if (!item || typeof item !== 'object') return null;
    const keysQuery = item.keysQuery && typeof item.keysQuery === 'object' ? item.keysQuery : null;
    const from = String(keysQuery && (keysQuery.from || keysQuery.table) || '').trim();
    const field = String(keysQuery && keysQuery.field || 'name').trim() || 'name';
    return {
      id: String(item.id || ''),
      enabled: item.enabled !== false,
      entryComment: String(item.entryComment || item.comment || ''),
      activation: String(item.activation || '').toLowerCase() === 'selective' ? 'selective' : 'constant',
      content: String(item.content || ''),
      bookName: String(item.bookName || ''),
      keysQuery: from ? { from, field } : undefined,
    };
  };
  const normalizeBindingInput = (raw, index = 0) => {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'binding 必须是对象' };
    const id = String(raw.id || '').trim() || `wb_bind_${index + 1}`;
    const entryComment = String(raw.entryComment || raw.comment || '').trim();
    if (!entryComment) return { ok: false, error: 'entryComment（世界书条目标题）必填' };
    const content = String(raw.content || '').trim();
    const keysQueryRaw = raw.keysQuery && typeof raw.keysQuery === 'object' ? raw.keysQuery : null;
    const from = String(keysQueryRaw && (keysQueryRaw.from || keysQueryRaw.table) || '').trim();
    const field = String(keysQueryRaw && keysQueryRaw.field || 'name').trim() || 'name';
    const activationRaw = String(raw.activation || '').trim().toLowerCase();
    let activation = 'constant';
    if (activationRaw === 'selective' || activationRaw === 'green' || activationRaw === '绿灯') activation = 'selective';
    else if (activationRaw === 'constant' || activationRaw === 'blue' || activationRaw === '蓝灯') activation = 'constant';
    else activation = from ? 'selective' : 'constant';
    if (!content && !from) return { ok: false, error: 'content 或 keysQuery.from 至少填一个' };
    if (activation === 'selective' && !from) return { ok: false, error: '绿灯绑定必须提供 keysQuery.from（关键字表）与 field（关键字字段）' };
    if (!content) return { ok: false, error: 'content 必填，通常为 {{acu_view::视图id}}' };
    const binding = {
      id,
      enabled: raw.enabled !== false,
      bookName: String(raw.bookName || '').trim(),
      entryComment,
      mode: 'ensure',
      content,
      activation,
    };
    if (raw.depth != null && Number.isFinite(Number(raw.depth))) binding.depth = Number(raw.depth);
    if (raw.order != null && Number.isFinite(Number(raw.order))) binding.order = Number(raw.order);
    if (activation === 'selective' && from) {
      binding.keysQuery = {
        from,
        field,
        where: keysQueryRaw.where,
        orderBy: keysQueryRaw.orderBy,
        limit: keysQueryRaw.limit,
      };
    }
    return { ok: true, binding };
  };
  const findUnit = id => ensureUnits().find(u => u && u.id === String(id || '').trim());
  const findOutput = id => ensureOutputs().find(o => o && o.id === String(id || '').trim());
  const schemeOverview = () => {
    const units = ensureUnits().map(u => ({
      ...unitSummary(u),
      fields: unitReturnFields(u),
    }));
    const outputs = ensureOutputs().map(outputSummary);
    const tables = collectTableOverviews();
    const wb = peekWorldbook();
    const validation = validateScheme(draft);
    return {
      ok: true,
      name: draft.name || '',
      currentPreset: draft.currentPreset || '',
      regexEnabled: draft.regexEnabled !== false,
      units,
      outputs,
      dataWrites: ensureDataWrites().map(outputSummary),
      dataViews: ensureDataViews().map(view => ({ id: view.id, name: view.name || view.id, sections: Array.isArray(view.sections) ? view.sections.length : 1, macro: `{{acu_view::${view.id}}}` })),
      worldbookBindings: ensureWorldbookBindings().map(bindingSummary).filter(Boolean),
      worldbook: {
        selectedProfileId: wb.selectedProfileId || 'default',
        projectionEnabled: wb.projectionEnabled !== false,
        profiles: Object.keys(wb.profiles || {}).map(id => profileSummary(Object.assign({ id }, wb.profiles[id]))),
      },
      formatFix: formatFixSummary(),
      outputGate: Object.assign(reviewConfigSummary(), {
        hint: 'review.enabled 是输出总开关：关掉会停止聊天注入，也会停止写库/写世界书。不要随手关。超时是等主 API 流，不是配置助手审阅。',
      }),
      tables,
      apiProfiles,
      showcase: {
        exists: !!(typeof draft.showcaseHtml === 'string' && draft.showcaseHtml.trim()),
        length: typeof draft.showcaseHtml === 'string' ? draft.showcaseHtml.length : 0,
      },
      validation: { ok: validation.ok, errors: validation.errors, warnings: validation.warnings },
      hint: '这是方案总览，含世界书方案摘要、正文抽取、输出总开关、默认预设。覆盖既有单元仍要 get_unit；改橱窗仍要 get_showcase_html；覆盖已有世界书方案仍要 get_worldbook_profile；改已有正文抽取标签仍要 get_format_fix。',
    };
  };

  // 写工具收尾：跑全量校验，把当前 errors/warnings 附在结果里回灌。
  const withValidation = (extra) => {
    const v = validateScheme(draft);
    return {
      ...extra,
      validation: { ok: v.ok, errors: v.errors, warnings: v.warnings },
      hint: v.ok
        ? '草稿当前校验通过。可以继续完成同一模块的相关写入；完成一组相关改动后或 finish 前，再用 inspect_scheme / get_* / list_* 批量回读核对。'
        : `草稿当前有 ${v.errors.length} 处引用/枚举错误，请修正后再 finish。`,
    };
  };

  // ---------- 工具定义 + 执行器 ----------
  const tools = {
    // ===== 读工具 =====
    inspect_scheme: {
      readOnly: true,
      description: '一次读取方案总览：单元+字段、输出、表、世界书方案摘要、正文抽取、输出总开关、默认预设、可用副 API、橱窗状态、当前校验。优先用它判断现状，避免反复 list_*。它不能代替 get_*：覆盖既有单元仍需 get_unit，配字段仍需 get_field_catalog，改橱窗仍需 get_showcase_html，覆盖已有世界书方案仍需 get_worldbook_profile。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() { return schemeOverview(); },
    },
    list_schemes: {
      readOnly: true,
      description: '列出本机已保存的配置方案（只含 id/名称）。大改前可用它确认要备份哪一份；不含方案正文，也不含密钥。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() {
        if (typeof deps.listSchemes !== 'function') {
          return { ok: false, isError: true, error: '当前环境不能列举方案列表。' };
        }
        const schemes = deps.listSchemes();
        return { ok: true, schemes: Array.isArray(schemes) ? schemes : [] };
      },
    },
    duplicate_scheme: {
      readOnly: false,
      description: '把指定方案（默认当前生效方案）复制一份到方案列表，不切换当前方案。大改前应先备份。name 可省略，默认「原名-备份-时间」。这会立刻写入本机方案列表，不是草稿；之后的 upsert_* 仍只改草稿，用户确认后才覆盖当前方案。',
      parameters: {
        type: 'object',
        properties: {
          sourceId: { type: 'string', description: '要备份的方案 id；省略则备份当前生效方案' },
          name: { type: 'string', description: '备份方案名称；省略则自动加时间戳' },
        },
        additionalProperties: false,
      },
      run(args) {
        if (typeof deps.duplicateScheme !== 'function') {
          return { ok: false, isError: true, error: '当前环境不能备份方案。' };
        }
        try {
          const result = deps.duplicateScheme(args && args.sourceId, { name: args && args.name });
          if (typeof deps.onSchemeDuplicated === 'function') {
            try { deps.onSchemeDuplicated(result); } catch (_) { /* 记录失败不影响备份本身 */ }
          }
          return {
            ok: true,
            backup: result,
            hint: '已写入方案列表，当前方案未切换。后续改动仍在草稿里，用户确认后才覆盖当前方案。',
          };
        } catch (e) {
          return { ok: false, isError: true, error: (e && e.message) || String(e) };
        }
      },
    },
    list_units: {
      readOnly: true,
      description: '列出当前草稿里的所有单元（摘要：id/名称/触发/类型/返回字段名）。先看有哪些单元，避免瞎编引用。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() {
        const units = ensureUnits();
        return { ok: true, units: units.map(unitSummary) };
      },
    },
    get_unit: {
      readOnly: true,
      description: '读取某个单元的完整结构。改这个单元前必须先调它。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      run(args) {
        const id = String(args && args.id || '').trim();
        if (!id) return { ok: false, isError: true, error: 'get_unit 缺少 id' };
        const u = findUnit(id);
        if (!u) return { ok: false, isError: true, error: `单元不存在：${id}（用 list_units 看现有单元）` };
        readUnits.add(id);
        readFieldCatalog.add(id);
        return { ok: true, unit: clone(u) };
      },
    },
    get_field_catalog: {
      readOnly: true,
      description: '读取某单元声明的字段树（key/type/desc，含 map 的 values/keyName）。json_patch 这里是业务树；输出模块实际能引用的是外壳字段 update_analysis / patches。配映射前必须先调。',
      parameters: { type: 'object', properties: { unitId: { type: 'string' } }, required: ['unitId'], additionalProperties: false },
      run(args) {
        const id = String(args && args.unitId || '').trim();
        if (!id) return { ok: false, isError: true, error: 'get_field_catalog 缺少 unitId' };
        const u = findUnit(id);
        if (!u) return { ok: false, isError: true, error: `单元不存在：${id}` };
        readFieldCatalog.add(id);
        return { ok: true, unitId: id, fields: unitReturnFields(u) }; // 空数组是合法成功结果
      },
    },
    list_outputs: {
      readOnly: true,
      description: '列出所有输出模块（摘要：id/来源单元/落点/条件）。看产出怎么连线的。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() { return { ok: true, outputs: ensureOutputs().map(outputSummary) }; },
    },
    get_output: {
      readOnly: true,
      description: '读取某个输出模块的完整结构。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      run(args) {
        const o = findOutput(args && args.id);
        if (!o) return { ok: false, isError: true, error: `输出模块不存在：${args && args.id}` };
        return { ok: true, output: clone(o) };
      },
    },
    list_worldbook_profiles: {
      readOnly: true,
      description: '列出世界书方案摘要（id/name/读取方式/勾选数量）。改某一方案前再用 get_worldbook_profile 读全文。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() {
        const wb = peekWorldbook();
        return {
          ok: true,
          selectedProfileId: wb.selectedProfileId || 'default',
          projectionEnabled: wb.projectionEnabled !== false,
          profiles: Object.keys(wb.profiles || {}).map(id => profileSummary(Object.assign({ id }, wb.profiles[id]))),
        };
      },
    },
    get_worldbook_profile: {
      readOnly: true,
      description: '读取某个世界书方案的完整勾选、读取方式和 selectEjs。覆盖已有方案前必须先调它。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      run(args) {
        const id = String(args && args.id || '').trim();
        if (!id) return { ok: false, isError: true, error: 'get_worldbook_profile 缺少 id' };
        const wb = peekWorldbook();
        const profile = wb.profiles[id];
        if (!profile) return { ok: false, isError: true, error: `世界书方案不存在：${id}（用 list_worldbook_profiles 看现有方案）` };
        readWorldbookProfiles.add(id);
        return {
          ok: true,
          selectedProfileId: wb.selectedProfileId || 'default',
          projectionEnabled: wb.projectionEnabled !== false,
          profile: clone(Object.assign({ id }, profile)),
        };
      },
    },
    upsert_worldbook_profile: {
      readOnly: false,
      description: '新增或覆盖一套副 API 世界书方案：勾选哪些书/条目、读取方式（蓝绿灯或已勾选整段给）、selectEjs。覆盖已有方案前必须 get_worldbook_profile。新建后若要作为当前方案，再调 set_worldbook_settings。selectEjs 用 getWorldInfo(条目名) 或 getWorldInfo(书名, 条目名)；读变量用 getMessageVar("stat_data", { defaults: {} })，不要把第二参写成 null。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '方案 id，如 lore' },
          name: { type: 'string' },
          selectedBook: { type: 'string', description: '面板默认打开的书名' },
          activationMode: { type: 'string', enum: ['respect_activation', 'force_selected'], description: 'respect_activation=跟蓝绿灯；force_selected=已勾选非空条目整段给副 API' },
          enabledBooks: { type: 'array', items: { type: 'string' }, description: '勾选的世界书名；省略则按 enabledEntries 里非空书推导' },
          enabledEntries: { type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } }, description: '书名 → 条目 uid 列表。uid 从 list_worldbook_entries 取，写成字符串即可' },
          selectEjs: { type: 'string', description: '额外按名字并入的脚本，不取代勾选' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      run(args) {
        const id = String(args && args.id || '').trim();
        if (!id) return { ok: false, isError: true, error: 'upsert_worldbook_profile 缺少 id' };
        const wb = ensureWorldbook();
        const existed = !!(wb.profiles[id]);
        if (existed && !readWorldbookProfiles.has(id)) {
          return { ok: false, isError: true, error: `世界书方案「${id}」已存在，覆盖前请先 get_worldbook_profile("${id}")。` };
        }
        const nextMode = args.activationMode != null
          ? (args.activationMode === 'force_selected' ? 'force_selected' : 'respect_activation')
          : ((existed && wb.profiles[id] && wb.profiles[id].activationMode === 'force_selected') ? 'force_selected' : 'respect_activation');
        const nextSelect = args.selectEjs != null
          ? String(args.selectEjs || '')
          : String((existed && wb.profiles[id] && wb.profiles[id].selectEjs) || '');
        if (nextMode === 'force_selected') {
          const gate = riskGate('worldbook.force_selected', '「已勾选整段给」会把勾选条目整段塞给副 API，可能带上停用/绿灯条目。确定这样配吗？', 'upsert_worldbook_profile', args);
          if (gate) return gate;
        }
        if (String(nextSelect || '').trim()) {
          const gate = riskGate('worldbook.selectEjs', 'selectEjs 会额外并入世界书条目。确定要写这段脚本吗？', 'upsert_worldbook_profile', args);
          if (gate) return gate;
        }
        if (args.activationMode != null) {
          const mode = String(args.activationMode || '').trim();
          if (mode && mode !== 'respect_activation' && mode !== 'force_selected') {
            return { ok: false, isError: true, error: `activationMode 必须是 respect_activation 或 force_selected，当前：${mode}` };
          }
        }
        const prev = existed ? wb.profiles[id] : {};
        const next = {
          id,
          name: args.name != null ? String(args.name).trim() || id : String(prev.name || id),
          selectedBook: args.selectedBook != null ? String(args.selectedBook || '') : String(prev.selectedBook || ''),
          activationMode: args.activationMode != null
            ? (args.activationMode === 'force_selected' ? 'force_selected' : 'respect_activation')
            : (prev.activationMode === 'force_selected' ? 'force_selected' : 'respect_activation'),
          selectEjs: args.selectEjs != null ? String(args.selectEjs || '') : String(prev.selectEjs || ''),
        };
        const entries = args.enabledEntries !== undefined
          ? normalizeEnabledEntries(args.enabledEntries)
          : normalizeEnabledEntries(prev.enabledEntries);
        next.enabledEntries = entries;
        if (args.enabledBooks !== undefined) {
          const seen = new Set();
          next.enabledBooks = (Array.isArray(args.enabledBooks) ? args.enabledBooks : [])
            .map(name => String(name || '').trim())
            .filter(name => {
              if (!name || seen.has(name)) return false;
              seen.add(name);
              return true;
            });
        } else if (Array.isArray(prev.enabledBooks) && args.enabledEntries === undefined) {
          next.enabledBooks = prev.enabledBooks.slice();
        } else {
          next.enabledBooks = deriveEnabledBooks(entries);
        }
        wb.profiles[id] = next;
        readWorldbookProfiles.add(id);
        return withValidation({
          ok: true,
          action: existed ? 'updated' : 'created',
          profile: clone(next),
          hint: existed
            ? '已覆盖世界书方案。finish 前用 get_worldbook_profile 回读勾选与读取方式。'
            : '已新建世界书方案。若要让单元实际使用它，再调 set_worldbook_settings 把它设为当前方案。',
        });
      },
    },
    delete_worldbook_profile: {
      readOnly: false,
      description: '删除一套世界书方案。不能删 default，也不能删当前正在使用的方案（先 set_worldbook_settings 换掉）。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      run(args) {
        const id = String(args && args.id || '').trim();
        if (!id) return { ok: false, isError: true, error: 'delete_worldbook_profile 缺少 id' };
        if (id === 'default') return { ok: false, isError: true, error: '不能删除默认世界书方案 default' };
        const wb = ensureWorldbook();
        if (!wb.profiles[id]) return { ok: false, isError: true, error: `世界书方案不存在：${id}` };
        if (String(wb.selectedProfileId || '') === id) {
          return { ok: false, isError: true, error: `「${id}」是当前世界书方案，请先 set_worldbook_settings 换到其他方案再删。` };
        }
        const removed = wb.profiles[id];
        delete wb.profiles[id];
        for (const unit of ensureUnits()) {
          if (unit && unit.impl && unit.impl.sub && unit.impl.sub.worldbookProfileId === id) {
            unit.impl.sub.worldbookProfileId = wb.selectedProfileId || 'default';
          }
        }
        return withValidation({ ok: true, id, name: (removed && removed.name) || id });
      },
    },
    set_worldbook_settings: {
      readOnly: false,
      description: '设置当前世界书方案（selectedProfileId）以及是否启用主 API 库→世界书投影（projectionEnabled）。选中后单元的 worldbookProfileId 会跟着指向这一套。',
      parameters: {
        type: 'object',
        properties: {
          selectedProfileId: { type: 'string' },
          projectionEnabled: { type: 'boolean', description: 'false=关掉库→世界书条目投影；默认保持原值' },
        },
        additionalProperties: false,
      },
      run(args) {
        const wb = ensureWorldbook();
        if (args && (args.selectedProfileId != null || args.projectionEnabled != null)) {
          const gate = riskGate('worldbook.settings', '这会改当前世界书方案，所有副 API 单元的 worldbookProfileId 会跟着切换。确定继续吗？', 'set_worldbook_settings', args);
          if (gate) return gate;
        }
        if (args && args.selectedProfileId != null) {
          const id = String(args.selectedProfileId || '').trim();
          if (!id) return { ok: false, isError: true, error: 'selectedProfileId 不能为空' };
          if (!wb.profiles[id]) return { ok: false, isError: true, error: `世界书方案不存在：${id}（先 upsert_worldbook_profile）` };
          wb.selectedProfileId = id;
          applySelectedProfileToUnits(id);
        }
        if (args && args.projectionEnabled != null) wb.projectionEnabled = args.projectionEnabled !== false;
        return withValidation({
          ok: true,
          selectedProfileId: wb.selectedProfileId || 'default',
          projectionEnabled: wb.projectionEnabled !== false,
        });
      },
    },
    get_format_fix: {
      readOnly: true,
      description: '读取方案级正文抽取（formatFix）：从聊天楼层切出 body 槽真正看到的最近正文。改已有抽取规则前必须先调它。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() {
        readFormatFix = true;
        const ff = draft.formatFix && typeof draft.formatFix === 'object' && !Array.isArray(draft.formatFix) ? clone(draft.formatFix) : {};
        return { ok: true, formatFix: ff };
      },
    },
    set_format_fix: {
      readOnly: false,
      description: '写入方案级正文抽取。空的取正文标签=整楼当正文；填了则只取这些标签。排除标签留空=用内置默认；自己填写则完全覆盖默认。改已有规则前必须 get_format_fix。',
      parameters: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          bodyTagsText: { type: 'string', description: '一行一对，如 <now_plot></now_plot>' },
          bodyExcludeTagsText: { type: 'string', description: '留空=内置默认；填写则完全覆盖' },
          bodyStripOtherTags: { type: 'boolean' },
          thinkingTagsText: { type: 'string' },
          terminalTagsText: { type: 'string' },
          actionTagsText: { type: 'string' },
          beautifyCardTagsText: { type: 'string' },
        },
        additionalProperties: false,
      },
      run(args) {
        const existed = !!(draft.formatFix && typeof draft.formatFix === 'object' && !Array.isArray(draft.formatFix) && Object.keys(draft.formatFix).length);
        if (existed && !readFormatFix) {
          return { ok: false, isError: true, error: '方案已有正文抽取规则，覆盖前请先 get_format_fix。' };
        }
        if (!draft.formatFix || typeof draft.formatFix !== 'object' || Array.isArray(draft.formatFix)) draft.formatFix = {};
        const keys = ['enabled', 'bodyTagsText', 'bodyExcludeTagsText', 'bodyStripOtherTags', 'thinkingTagsText', 'terminalTagsText', 'actionTagsText', 'beautifyCardTagsText'];
        for (const key of keys) {
          if (args && Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined) {
            draft.formatFix[key] = args[key];
          }
        }
        readFormatFix = true;
        return withValidation({ ok: true, formatFix: clone(draft.formatFix) });
      },
    },
    get_review_config: {
      readOnly: true,
      description: '读取输出总开关与主 API 等待超时（字段在 review 上，不含输出模块列表）。enabled=false 会停掉聊天注入和写库/写世界书。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() {
        const r = draft.review && typeof draft.review === 'object' && !Array.isArray(draft.review) ? draft.review : {};
        return {
          ok: true,
          review: {
            enabled: r.enabled !== false,
            appendWaitTimeoutMs: r.appendWaitTimeoutMs,
            waiterTimeoutMs: r.waiterTimeoutMs,
            streamIdleFinalizeMs: r.streamIdleFinalizeMs,
            beautify: r.beautify || '',
            noteBeautify: r.noteBeautify || '',
          },
        };
      },
    },
    set_review_config: {
      readOnly: false,
      description: '写入输出总开关与主 API 等待超时。enabled 对应面板「输出总开关」：false 会停掉所有聊天输出注入，也会停掉 dataWrites（写库/写世界书）。不要为了配方案随手关掉。不改输出模块列表（聊天用 upsert_output，持久化用 upsert_data_write）。',
      parameters: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
          appendWaitTimeoutMs: { type: 'number' },
          waiterTimeoutMs: { type: 'number' },
          streamIdleFinalizeMs: { type: 'number' },
          beautify: { type: 'string' },
          noteBeautify: { type: 'string' },
        },
        additionalProperties: false,
      },
      run(args) {
        if (args && args.enabled === false) {
          const gate = riskGate('review.enabled=false', '关掉输出总开关会停止聊天注入，也会停止写库和写世界书。确定要关吗？', 'set_review_config', args);
          if (gate) return gate;
        }
        if (!draft.review || typeof draft.review !== 'object' || Array.isArray(draft.review)) draft.review = {};
        if (!Array.isArray(draft.review.outputs)) draft.review.outputs = [];
        const timeouts = ['appendWaitTimeoutMs', 'waiterTimeoutMs', 'streamIdleFinalizeMs'];
        for (const key of timeouts) {
          if (args && args[key] != null) {
            const n = Number(args[key]);
            if (!Number.isFinite(n) || n < 0) return { ok: false, isError: true, error: `${key} 必须是 ≥0 的数字` };
            draft.review[key] = n;
          }
        }
        if (args && args.enabled != null) draft.review.enabled = args.enabled !== false;
        if (args && args.beautify != null) draft.review.beautify = String(args.beautify);
        if (args && args.noteBeautify != null) draft.review.noteBeautify = String(args.noteBeautify);
        return withValidation({
          ok: true,
          review: {
            enabled: draft.review.enabled !== false,
            appendWaitTimeoutMs: draft.review.appendWaitTimeoutMs,
            waiterTimeoutMs: draft.review.waiterTimeoutMs,
            streamIdleFinalizeMs: draft.review.streamIdleFinalizeMs,
            beautify: draft.review.beautify || '',
            noteBeautify: draft.review.noteBeautify || '',
          },
        });
      },
    },

    // ===== 世界书条目查询工具（从 worldbook SKILL 动态构建）=====
    ...buildWorldbookTools(),

    // ===== 正则渲染工具（从 regex SKILL 动态构建）=====
    ...buildRegexTools(draft, regexState),

    // ===== 提示词预设工具（从 preset SKILL 动态构建）=====
    ...buildPresetTools(draft, presetState),

    list_api_profiles: {
      readOnly: true,
      description: '列出副 API 池（id/name，不含密钥/地址）。单元指定执行 API 时查 slot。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() { return { ok: true, apiProfiles }; },
    },
    get_schema_doc: {
      readOnly: true,
      description: '按主题查内置 schema 速查（枚举值、字段规则、单元/输出形状）。必须指定 topic，不要一次取全部。不确定有哪些主题时先不传 topic，只拿清单。',
      parameters: { type: 'object', properties: { topic: { type: 'string', description: '如 overview、unit、storage、worldbook、prompt-engineering；省略只返回主题清单' } }, additionalProperties: false },
      run(args) {
        const topic = String(args && args.topic || '').trim();
        const topics = Object.keys(SCHEMA_DOC);
        if (!topic) {
          return {
            ok: true,
            topic: '',
            topics,
            hint: '必须指定 topic 再查正文。常用：overview、unit、storage、worldbook、preset、prompt-engineering、regex。',
          };
        }
        if (SCHEMA_DOC[topic] !== undefined) return { ok: true, topic, doc: SCHEMA_DOC[topic] };
        return {
          ok: false,
          isError: true,
          error: `没有这个主题：${topic}。可用：${topics.join('、')}`,
          reasonCode: 'schema_topic_unknown',
          retryable: true,
          topics,
        };
      },
    },
    preview_regex: {
      readOnly: true,
      sideEffectLevel: 'none',
      description: '用样例文本试跑一条正则，看谁会被匹配、替换成什么。可传草稿里的正则 id，或直接传 findRegex/replaceString。validate 只证明 JSON 合法，改正则后应打样。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '草稿正则 id；省略则用 findRegex' },
          findRegex: { type: 'string', description: '匹配模式，如 /pattern/g' },
          replaceString: { type: 'string', description: '替换文本' },
          sample: { type: 'string', description: '样例楼层或 HTML 片段' },
        },
        required: ['sample'],
        additionalProperties: false,
      },
      run(args) {
        let findRegex = String(args && args.findRegex || '');
        let replaceString = typeof (args && args.replaceString) === 'string' ? args.replaceString : '';
        const id = String(args && args.id || '').trim();
        if (id) {
          const list = Array.isArray(draft.regexes) ? draft.regexes : [];
          const r = list.find((item) => item && item.id === id);
          if (!r) return { ok: false, isError: true, error: `正则不存在：${id}` };
          findRegex = r.findRegex || findRegex;
          if (!replaceString) replaceString = r.replaceString || '';
        }
        const result = previewRegex({ findRegex, replaceString, sample: args && args.sample });
        if (result.isError) return result;
        return { ...result, id: id || '', findRegex };
      },
    },
    preview_format_fix: {
      readOnly: true,
      sideEffectLevel: 'none',
      description: '用样例楼层试跑当前草稿的正文抽取（formatFix），看 body 槽实际会切出哪一段。',
      parameters: {
        type: 'object',
        properties: { sample: { type: 'string', description: '样例楼层原文，可含标签' } },
        required: ['sample'],
        additionalProperties: false,
      },
      run(args) {
        return previewFormatFix(draft && draft.formatFix, args && args.sample);
      },
    },
    preview_select_ejs: {
      readOnly: true,
      sideEffectLevel: 'none',
      description: '预览世界书方案的 selectEjs：先解析脚本里点名的条目；若环境支持试运行，再返回实际命中列表。',
      parameters: {
        type: 'object',
        properties: {
          profileId: { type: 'string', description: '世界书方案 id；省略则用当前方案' },
          script: { type: 'string', description: '直接预览这段脚本；省略则读方案上的 selectEjs' },
          sample: { type: 'string', description: '可选：当作近楼扫描文本' },
        },
        additionalProperties: false,
      },
      async run(args) {
        const wb = draft.worldbook && typeof draft.worldbook === 'object' ? draft.worldbook : {};
        const profiles = wb.profiles && typeof wb.profiles === 'object' ? wb.profiles : {};
        const id = String(args && args.profileId || wb.selectedProfileId || 'default').trim();
        const profile = profiles[id] || {};
        const script = args && args.script != null ? String(args.script) : String(profile.selectEjs || '');
        const refs = parseSelectEjsRefs(script);
        const base = { ok: true, profileId: id, script, refs, ran: false };
        if (!previewSelectEjs) return { ...base, hint: '当前环境不能实际执行 EJS，已列出脚本点名的条目。' };
        try {
          const ran = await previewSelectEjs({ ...profile, selectEjs: script }, args && args.sample);
          return { ...base, ran: true, matched: ran && ran.matched, unmatched: ran && ran.unmatched, extraCount: ran && ran.extraCount, error: ran && ran.error };
        } catch (e) {
          return { ...base, error: (e && e.message) || String(e) };
        }
      },
    },

    // ===== 写工具 =====
    upsert_unit: {
      readOnly: false,
      description: '新增或覆盖一个单元（按 id）。覆盖已存在单元前必须本轮先 get_unit 读过它。',
      parameters: {
        type: 'object',
        properties: {
          unit: {
            type: 'object',
            properties: {
              id: { type: 'string' }, name: { type: 'string' }, enabled: { type: 'boolean' },
              trigger: { type: 'object' }, decisionSource: { type: 'string' }, timeoutMs: { type: 'number' },
              retry: { type: 'object', properties: { enabled: { type: 'boolean' }, maxRetries: { type: 'integer', minimum: 0, maximum: 10 } }, additionalProperties: false },
              impl: { type: 'object', properties: {
                type: { type: 'string', enum: ['sub', 'inline'] },
                sub: { type: 'object', properties: {
                  apiId: { type: 'string' }, presetName: { type: 'string' }, worldbookProfileId: { type: 'string' }, contextTurns: { type: 'integer', minimum: 1 }, steward: { type: 'boolean' },
                  responseMode: { type: 'string', enum: ['text', 'json', 'dual_block', 'json_patch'] },
                  format: { type: 'object', properties: { fields: { type: 'array', items: FIELD_SCHEMA_TOOL } }, required: ['fields'], additionalProperties: false },
                }, required: ['responseMode', 'format'], additionalProperties: true },
                inline: { type: 'object' },
              }, required: ['type'], additionalProperties: true },
              inputs: { type: 'object', description: '{worldbookEntries,databaseQueries}' },
            },
            required: ['id', 'name', 'trigger', 'impl'], additionalProperties: true,
          },
        },
        required: ['unit'], additionalProperties: false,
      },
      run(args) {
        const unit = args && args.unit;
        if (!unit || typeof unit !== 'object') return { ok: false, isError: true, error: 'upsert_unit 需要 unit 对象' };
        const id = String(unit.id || '').trim();
        if (!id) return { ok: false, isError: true, error: '单元缺少 id' };
        const units = ensureUnits();
        const idx = units.findIndex(u => u && u.id === id);
        if (idx >= 0 && !readUnits.has(id)) {
          return { ok: false, isError: true, error: `你在覆盖已存在单元「${id}」，但本轮还没读过它。请先 get_unit("${id}") 确认现状再改（read-before-edit）。` };
        }
        const stored = clone(unit);
        if (stored.impl && stored.impl.type === 'sub') {
          stored.impl.sub = stored.impl.sub && typeof stored.impl.sub === 'object' ? stored.impl.sub : {};
          if (!['text', 'json', 'dual_block', 'json_patch'].includes(stored.impl.sub.responseMode)) stored.impl.sub.responseMode = 'json';
          if (!stored.impl.sub.format || typeof stored.impl.sub.format !== 'object') stored.impl.sub.format = { fields: [] };
          if (!Array.isArray(stored.impl.sub.format.fields)) stored.impl.sub.format.fields = [];
        }
        const wiring = stored.inputs && typeof stored.inputs === 'object' ? stored.inputs : {};
        stored.inputs = {
          worldbookEntries: Array.isArray(wiring.worldbookEntries) ? wiring.worldbookEntries : [],
          databaseQueries: Array.isArray(wiring.databaseQueries) ? wiring.databaseQueries : [],
        };
        if (idx >= 0) units[idx] = stored; else units.push(stored);
        readUnits.add(id); readFieldCatalog.add(id);
        return withValidation({ ok: true, action: idx >= 0 ? 'updated' : 'created', id, name: stored.name || '未命名单元' });
      },
    },
    delete_unit: {
      readOnly: false,
      description: '删除一个单元（按 id）。会提示哪些输出模块/决策来源因此失效。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      run(args) {
        const id = String(args && args.id || '').trim();
        const units = ensureUnits();
        const idx = units.findIndex(u => u && u.id === id);
        if (idx < 0) return { ok: false, isError: true, error: `单元不存在：${id}` };
        const removedName = units[idx] && units[idx].name || '未命名单元';
        units.splice(idx, 1);
        const orphanOutputs = ensureOutputs().filter(o => o.sourceUnitId === id).map(o => o.id);
        const orphanDecision = units.filter(u => u && u.decisionSource === id).map(u => u.id);
        return withValidation({ ok: true, id, name: removedName, orphanOutputs, orphanDecision });
      },
    },
    upsert_output: {
      readOnly: false,
      description: '新增或覆盖一条聊天/面板输出（review.outputs：注入正文、深度、实时面板）。不要用它写 db_table / worldbook_entry，那些走 upsert_data_write。配 conditionField/模板字段前必须先 get_field_catalog。',
      parameters: { type: 'object', properties: { output: { type: 'object' } }, required: ['output'], additionalProperties: false },
      run(args) {
        const output = args && args.output;
        if (!output || typeof output !== 'object') return { ok: false, isError: true, error: 'upsert_output 需要 output 对象' };
        const id = String(output.id || '').trim();
        if (!id) return { ok: false, isError: true, error: '输出模块缺少 id' };
        const src = String(output.sourceUnitId || '').trim();
        const usesFields = String(output.conditionField || '').trim() || /\{\{/.test(String(output.template || ''));
        if (src && usesFields && !readFieldCatalog.has(src)) {
          return { ok: false, isError: true, error: `该输出引用了单元「${src}」的字段，但本轮还没读过它的字段目录。请先 get_field_catalog("${src}") 再配（杜绝字段名瞎编）。` };
        }
        const outputs = ensureOutputs();
        const idx = outputs.findIndex(o => o && o.id === id);
        const stored = clone(output);
        if (idx >= 0) outputs[idx] = stored; else outputs.push(stored);
        return withValidation({ ok: true, action: idx >= 0 ? 'updated' : 'created', id, name: stored.name || '未命名输出' });
      },
    },
    delete_output: {
      readOnly: false,
      description: '删除一个输出模块（按 id）。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      run(args) {
        const id = String(args && args.id || '').trim();
        const outputs = ensureOutputs();
        const idx = outputs.findIndex(o => o && o.id === id);
        if (idx < 0) return { ok: false, isError: true, error: `输出模块不存在：${id}` };
        const removedName = outputs[idx] && outputs[idx].name || '未命名输出';
        outputs.splice(idx, 1);
        return withValidation({ ok: true, id, name: removedName });
      },
    },
    set_meta: {
      readOnly: false,
      description: '修改方案元信息：名称、当前默认预设、是否启用正则。currentPreset 必须是已有预设名。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          currentPreset: { type: 'string', description: '方案默认使用的预设名，必须已存在' },
          regexEnabled: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      run(args) {
        if (args && typeof args.name === 'string' && args.name.trim()) draft.name = args.name.trim();
        if (args && args.currentPreset != null) {
          const name = String(args.currentPreset || '').trim();
          if (!name) return { ok: false, isError: true, error: 'currentPreset 不能为空' };
          const presets = draft.presets && typeof draft.presets === 'object' && !Array.isArray(draft.presets) ? draft.presets : {};
          if (!Object.prototype.hasOwnProperty.call(presets, name)) {
            return { ok: false, isError: true, error: `预设不存在：${name}（先 upsert_preset 再建默认预设）` };
          }
          draft.currentPreset = name;
        }
        if (args && args.regexEnabled != null) draft.regexEnabled = args.regexEnabled !== false;
        return {
          ok: true,
          name: draft.name,
          currentPreset: draft.currentPreset || '',
          regexEnabled: draft.regexEnabled !== false,
          hint: '已写入草稿。finish 前用 inspect_scheme 回读 name / currentPreset / regexEnabled。',
        };
      },
    },

    // ===== 分档存储工具（unit-field-store）=====
    list_schema: {
      readOnly: true,
      description: '一次拉全清单：当前所有单元及字段、所有表及列、可用读/写 API 形态。配存储链路前先看它，别瞎编单元/字段/表名。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() {
        const units = ensureUnits().map(u => ({
          id: u.id, name: u.name, enabled: u.enabled !== false,
          trigger: (u.trigger && u.trigger.type) || 'auto',
          responseMode: u.impl && u.impl.sub && u.impl.sub.responseMode || undefined,
          fields: unitReturnFields(u),
          inputs: {
            worldbookEntries: (u.inputs && Array.isArray(u.inputs.worldbookEntries) ? u.inputs.worldbookEntries : []).map(e => ({ bookName: e.bookName, comment: e.comment, label: e.label || '' })),
            databaseQueries: clone(u.inputs && Array.isArray(u.inputs.databaseQueries) ? u.inputs.databaseQueries : []),
          },
        }));
        const tables = collectTableOverviews();
        return { ok: true, units, tables, dataWrites: ensureDataWrites().map(outputSummary), dataViews: ensureDataViews().map(view => ({ id: view.id, name: view.name || view.id, macro: `{{acu_view::${view.id}}}` })), worldbookBindings: ensureWorldbookBindings().map(bindingSummary).filter(Boolean), ladder: SCHEMA_DOC.storage.ladder };
      },
    },
    view_table: {
      readOnly: true,
      description: '查看某张表的列定义（标主键）与行记录。',
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false },
      run(args) {
        const name = String(args && args.name || '').trim();
        const t = draftDb.tables && draftDb.tables[name];
        if (!t && !findSchemeTableDef(name)) return { ok: false, isError: true, error: `表不存在：${name}（用 list_schema 看现有表）` };
        const overview = tableOverview(name, t);
        return { ok: true, ...overview, columns: overview.columns, rows: t ? selectRows(draftDb, name) : [] };
      },
    },
    define_table: {
      readOnly: false,
      description: '声明/调整一张表：列名+类型、主键、可选说明 desc、持久级别 persistLevel（chat=跟当前聊天走，character=跨聊天共用）。仅当数据需按键累积/被查询/跨轮长期维护才建表。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          columns: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                type: { type: 'string', description: 'string|number|boolean|array|object', enum: ['string', 'number', 'boolean', 'array', 'object'] },
                desc: { type: 'string', description: '列说明，给面板和后续配置看' },
              },
              required: ['name'],
            },
          },
          primaryKey: { type: 'string', description: '主键列名，省略=首列' },
          desc: { type: 'string', description: '表说明' },
          persistLevel: { type: 'string', enum: ['chat', 'character'], description: 'chat=跟当前聊天楼层走；character=跨聊天共用' },
        },
        required: ['name', 'columns'],
        additionalProperties: false,
      },
      run(args) {
        const name = String(args && args.name || '').trim();
        if (!name) return { ok: false, isError: true, error: 'define_table 缺少表名' };
        const columns = Array.isArray(args && args.columns) ? args.columns : [];
        if (!columns.length) return { ok: false, isError: true, error: '表至少需要一列' };
        if (args && args.persistLevel != null) {
          const level = String(args.persistLevel || '').trim().toLowerCase();
          if (level && level !== 'chat' && level !== 'character') {
            return { ok: false, isError: true, error: `persistLevel 必须是 chat 或 character，当前：${args.persistLevel}` };
          }
          if (level === 'character') {
            const gate = riskGate('table.persistLevel=character', `表「${name}」设为角色级后会跨聊天共用。确定这样建/改吗？`, 'define_table', args);
            if (gate) return gate;
          }
        }
        draftDb = createTable(draftDb, { name, columns, primaryKey: args && args.primaryKey });
        const t = draftDb.tables[name];
        const def = upsertSchemeTableDef({
          name,
          primaryKey: t.primaryKey,
          columns: (t.columns || []).map((c, i) => {
            const src = columns[i] && String(columns[i].name || '').trim() === c.name
              ? columns[i]
              : columns.find(col => col && String(col.name || '').trim() === c.name);
            return { name: c.name, type: c.type, desc: src && src.desc };
          }),
          desc: args && args.desc,
          persistLevel: args && args.persistLevel,
        });
        return {
          ok: true,
          action: listTables(draftDb).includes(name) ? 'defined' : 'created',
          name,
          primaryKey: t.primaryKey,
          columns: def.columns,
          desc: def.desc,
          persistLevel: def.persistLevel,
        };
      },
    },
    upsert_output_module: {
      readOnly: false,
      description: '已退役。聊天/面板注入用 upsert_output，写库/写世界书条目用 upsert_data_write。调用本工具会直接报错。',
      parameters: {
        type: 'object',
        properties: {
          module: {
            type: 'object',
            properties: {
              id: { type: 'string' }, name: { type: 'string' }, enabled: { type: 'boolean' },
              source: { type: 'string', enum: ['render', 'fixed', 'content'] }, sourceUnitId: { type: 'string' },
              placement: { type: 'string' }, conditionMode: { type: 'string' }, conditionField: { type: 'string' }, conditionValue: {}, template: { type: 'string' },
              wbTarget: { type: 'object', properties: { bookName: { type: 'string' }, comment: { type: 'string' }, disabled: { type: 'boolean' } }, additionalProperties: false },
              contentFormat: { type: 'string', enum: ['text', 'json', 'yaml'] }, writeStrategy: { type: 'string', enum: ['overwrite', 'append'] },
              dbTarget: { type: 'object', properties: {
                table: { type: 'string' }, rowMode: { type: 'string', enum: ['single', 'batch', 'patch'] }, rowsFrom: { type: 'string' }, primaryKeyFrom: { type: 'string' },
                values: { type: 'array', items: { type: 'object', properties: { column: { type: 'string' }, from: { type: 'string' } }, required: ['column', 'from'], additionalProperties: false } },
                writeStrategy: { type: 'string', enum: ['overwrite', 'append'] },
                patchTables: { type: 'object', additionalProperties: true },
              }, additionalProperties: false },
            },
            required: ['id', 'placement'], additionalProperties: true,
          },
        }, required: ['module'], additionalProperties: false,
      },
      run() {
        return {
          ok: false,
          isError: true,
          reasonCode: 'legacy_tool_retired',
          retryable: true,
          error: 'upsert_output_module 已退役。聊天/面板注入请改用 upsert_output；写库或写世界书条目请改用 upsert_data_write。',
        };
      },
    },
    list_data_views: {
      readOnly: true,
      description: '列出命名数据视图及其宏。视图可供 AcuData、展示面板和 acu_view 宏使用。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() { return { ok: true, views: ensureDataViews().map(view => ({ id: view.id, name: view.name || view.id, macro: `{{acu_view::${view.id}}}`, view: clone(view) })) }; },
    },
    get_data_view: {
      readOnly: true,
      description: '读取一个命名数据视图的完整结构。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      run(args) { const view = ensureDataViews().find(item => item && item.id === String(args && args.id || '')); return view ? { ok: true, view: clone(view), macro: `{{acu_view::${view.id}}}` } : { ok: false, isError: true, error: `数据视图不存在：${args && args.id}` }; },
    },
    upsert_data_view: {
      readOnly: false,
      description: '新增或更新命名数据视图。视图定义查询区块、字段别名和 YAML/JSON 序列化。',
      parameters: { type: 'object', properties: { view: { type: 'object', additionalProperties: true } }, required: ['view'], additionalProperties: false },
      run(args) {
        const view = clone(args && args.view);
        const id = String(view && view.id || '').trim();
        if (!id) return { ok: false, isError: true, error: '数据视图缺少 id' };
        view.id = id; view.name = String(view.name || id); delete view.access;
        if (!view.serializer || typeof view.serializer !== 'object') view.serializer = { format: 'yaml', omitEmpty: true, includeMeta: false };
        const views = ensureDataViews(); const index = views.findIndex(item => item && item.id === id);
        if (index >= 0) views[index] = view; else views.push(view);
        return withValidation({ ok: true, action: index >= 0 ? 'updated' : 'created', view, macro: `{{acu_view::${id}}}` });
      },
    },
    delete_data_view: {
      readOnly: false,
      description: '删除命名数据视图。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      run(args) { const id = String(args && args.id || ''); const views = ensureDataViews(); const index = views.findIndex(item => item && item.id === id); if (index < 0) return { ok: false, isError: true, error: `数据视图不存在：${id}` }; views.splice(index, 1); return withValidation({ ok: true, action: 'deleted', id }); },
    },
    list_data_writes: {
      readOnly: true,
      description: '列出单元结果到数据库或世界书的持久化写入规则。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() { return { ok: true, dataWrites: ensureDataWrites().map(item => clone(item)) }; },
    },
    upsert_data_write: {
      readOnly: false,
      description: '新增或更新持久化写入（dataWrites）。只接受 db_table 或 worldbook_entry。json_patch 用 rowMode=patch、rowsFrom=patches。聊天注入不要走这里，用 upsert_output。',
      parameters: { type: 'object', properties: { write: { type: 'object', additionalProperties: true } }, required: ['write'], additionalProperties: false },
      run(args) {
        const write = normalizeOutputModule ? normalizeOutputModule(clone(args && args.write)) : clone(args && args.write); const id = String(write && write.id || '').trim();
        if (!id) return { ok: false, isError: true, error: '数据写入规则缺少 id' };
        if (!['db_table', 'worldbook_entry'].includes(write.placement)) return { ok: false, isError: true, error: '数据写入规则 placement 必须是 db_table 或 worldbook_entry' };
        const src = String(write.sourceUnitId || '').trim();
        if (src && !readFieldCatalog.has(src)) return { ok: false, isError: true, error: `配置数据写入前请先 get_field_catalog("${src}")` };
        const writes = ensureDataWrites(); const index = writes.findIndex(item => item && item.id === id);
        if (index >= 0) writes[index] = write; else writes.push(write);
        return withValidation({ ok: true, action: index >= 0 ? 'updated' : 'created', write });
      },
    },
    list_worldbook_bindings: {
      readOnly: true,
      description: '列出方案级 worldbookBindings：数据库装载/提交后按绑定自动创建或更新世界书条目（蓝灯索引 / 绿灯详档+关键字同步）。关键字来自 keysQuery 表字段，不会自动猜。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() { return { ok: true, bindings: ensureWorldbookBindings().map(bindingSummary).filter(Boolean) }; },
    },
    get_worldbook_binding: {
      readOnly: true,
      description: '读取一条世界书绑定的完整结构。覆盖已有绑定前建议先读。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      run(args) {
        const id = String(args && args.id || '').trim();
        const item = ensureWorldbookBindings().find(binding => binding && binding.id === id);
        return item
          ? { ok: true, binding: clone(item) }
          : { ok: false, isError: true, error: `世界书绑定不存在：${id}` };
      },
    },
    upsert_worldbook_binding: {
      readOnly: false,
      description: '新增或更新方案级世界书绑定。绿灯必须写 keysQuery.from + field（关键字表.字段）；content 通常为 {{acu_view::视图id}}。这是配置方案字段，不是装库后自动推断。',
      parameters: { type: 'object', properties: { binding: { type: 'object', additionalProperties: true } }, required: ['binding'], additionalProperties: false },
      run(args) {
        const list = ensureWorldbookBindings();
        const parsed = normalizeBindingInput(clone(args && args.binding), list.length);
        if (!parsed.ok) return { ok: false, isError: true, error: parsed.error };
        const binding = parsed.binding;
        const index = list.findIndex(item => item && item.id === binding.id);
        if (index >= 0) list[index] = binding; else list.push(binding);
        return withValidation({ ok: true, action: index >= 0 ? 'updated' : 'created', binding });
      },
    },
    delete_worldbook_binding: {
      readOnly: false,
      description: '删除方案里的一条世界书绑定（不删除已存在的世界书条目本身）。',
      parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
      run(args) {
        const id = String(args && args.id || '').trim();
        const list = ensureWorldbookBindings();
        const index = list.findIndex(item => item && item.id === id);
        if (index < 0) return { ok: false, isError: true, error: `世界书绑定不存在：${id}` };
        list.splice(index, 1);
        return withValidation({ ok: true, action: 'deleted', id });
      },
    },

    set_unit_input_wiring: {
      readOnly: false,
      description: '给某单元配置输入接线：引用世界书条目作为输入（读旧内容喂单元）。改单元前必须先 get_unit。',
      parameters: {
        type: 'object',
        properties: {
          unitId: { type: 'string' },
          worldbookEntries: { type: 'array', items: { type: 'object', properties: { bookName: { type: 'string' }, comment: { type: 'string' }, label: { type: 'string' } }, required: ['bookName', 'comment'], additionalProperties: false } },
          databaseQueries: { type: 'array', items: { type: 'object', properties: {
            table: { type: 'string' }, op: { type: 'string', enum: ['all', 'get', 'where'] }, label: { type: 'string' }, projection: { type: 'array', items: { type: 'string' } }, limit: { type: 'integer', minimum: 1 }, primaryKey: {}, where: { type: 'object' },
          }, required: ['table', 'op', 'label'], additionalProperties: false } },
        },
        required: ['unitId'],
        additionalProperties: false,
      },
      run(args) {
        const id = String(args && args.unitId || '').trim();
        const u = findUnit(id);
        if (!u) return { ok: false, isError: true, error: `单元不存在：${id}` };
        if (!readUnits.has(id)) return { ok: false, isError: true, error: `改单元「${id}」前必须本轮先 get_unit("${id}")（read-before-edit）。` };
        const entries = (Array.isArray(args && args.worldbookEntries) ? args.worldbookEntries : [])
          .map(e => e && typeof e === 'object' ? { bookName: String(e.bookName || '').trim(), comment: String(e.comment || '').trim(), label: String(e.label || '').trim() } : null)
          .filter(e => e && e.bookName && e.comment);
        const databaseQueries = (Array.isArray(args && args.databaseQueries) ? args.databaseQueries : [])
          .map((query, index) => query && typeof query === 'object' ? {
            table: String(query.table || '').trim(),
            op: ['all', 'get', 'where'].includes(query.op) ? query.op : 'all',
            label: String(query.label || '').trim() || `数据库查询 ${index + 1}`,
            projection: (Array.isArray(query.projection) ? query.projection : []).map(value => String(value || '').trim()).filter(Boolean),
            ...(query.limit !== undefined ? { limit: Math.max(1, Math.floor(Number(query.limit)) || 1) } : {}),
            ...(query.op === 'get' ? { primaryKey: clone(query.primaryKey) } : {}),
            ...(query.op === 'where' ? { where: clone(query.where && typeof query.where === 'object' ? query.where : {}) } : {}),
          } : null).filter(query => query && query.table);
        u.inputs = { worldbookEntries: entries, databaseQueries };
        return withValidation({ ok: true, unitId: id, worldbookEntries: entries, databaseQueries });
      },
    },

    // ===== 橱窗页面工具（前端 SKILL 配套）=====
    // showcaseHtml 是随方案存取的一段自由 HTML（用户用 AI 写的自包含页面）。引擎对其内容零认知，只做管道读写。
    get_showcase_html: {
      readOnly: true,
      description: '读取当前橱窗页面 HTML（showcaseHtml）。改橱窗前必须先读它（read-before-edit）。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() {
        readShowcase = true;
        const html = typeof draft.showcaseHtml === 'string' ? draft.showcaseHtml : '';
        return { ok: true, showcaseHtml: html, length: html.length };
      },
    },
    set_showcase_html: {
      readOnly: false,
      description: '整体设置橱窗页面 HTML（从零新建或整页重写）。只改局部时用 replace_in_showcase 更稳、省 token。覆盖已有页面前必须先 get_showcase_html。',
      parameters: { type: 'object', properties: { html: { type: 'string' } }, required: ['html'], additionalProperties: false },
      run(args) {
        const html = typeof (args && args.html) === 'string' ? args.html : null;
        if (html == null) return { ok: false, isError: true, error: 'set_showcase_html 需要 html 字符串' };
        const existing = typeof draft.showcaseHtml === 'string' ? draft.showcaseHtml : '';
        if (existing.trim() && !readShowcase) {
          return { ok: false, isError: true, error: '橱窗已有页面，覆盖前必须先 get_showcase_html 读它（read-before-edit）。' };
        }
        draft.showcaseHtml = html;
        readShowcase = true;
        return { ok: true, action: existing ? 'overwritten' : 'created', length: html.length };
      },
    },
    replace_in_showcase: {
      readOnly: false,
      description: '在橱窗 HTML 里把 oldStr 替换成 newStr（增量改，省 token、不丢块）。oldStr 必须在页面中唯一命中，否则报错。改前必须先 get_showcase_html。',
      parameters: { type: 'object', properties: { oldStr: { type: 'string' }, newStr: { type: 'string' } }, required: ['oldStr', 'newStr'], additionalProperties: false },
      run(args) {
        if (!readShowcase) return { ok: false, isError: true, error: '改橱窗前必须先 get_showcase_html（read-before-edit）。' };
        const oldStr = String(args && args.oldStr != null ? args.oldStr : '');
        const newStr = String(args && args.newStr != null ? args.newStr : '');
        if (!oldStr) return { ok: false, isError: true, error: 'replace_in_showcase 需要非空 oldStr' };
        const html = typeof draft.showcaseHtml === 'string' ? draft.showcaseHtml : '';
        const first = html.indexOf(oldStr);
        if (first < 0) return { ok: false, isError: true, error: 'oldStr 在橱窗 HTML 中未找到，请先 get_showcase_html 核对原文。' };
        if (html.indexOf(oldStr, first + 1) >= 0) return { ok: false, isError: true, error: 'oldStr 在橱窗 HTML 中命中多处，请补足上下文让它唯一。' };
        draft.showcaseHtml = html.slice(0, first) + newStr + html.slice(first + oldStr.length);
        return { ok: true, action: 'replaced', length: draft.showcaseHtml.length };
      },
    },

    // ===== 收尾工具 =====
    validate: {
      readOnly: true,
      description: '对当前草稿跑全量校验，返回 errors/warnings。finish 前自检用；它只能证明结构合法，不能代替按模块/目标对象用 inspect_scheme / get_* / list_* 批量回读核对目标内容是否真的写入。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() {
        const v = validateScheme(draft);
        return { ok: true, valid: v.ok, errors: v.errors, warnings: v.warnings };
      },
    },
    finish: {
      readOnly: false,
      description: '声明执行相位草稿已准备好，附草稿变更摘要。finish 不会把草稿应用到真实方案，只会进入用户确认/改动预览；用户点“应用到方案”后才真正落地。调用 finish 前必须先用 validate 做结构自检，并按模块/目标对象用 inspect_scheme / get_* / list_* 批量回读你改过的目标，确认草稿里确实出现了用户要求的名称、字段、正文、正则、世界书目标或其他配置值。如果本轮有已批准任务清单，必须先把每条任务 complete_task 打勾，不能留下未完成项。不要每写一个字段就回读一次；同一单元/预设/正则/橱窗/输出组应先写完一组相关改动再回读。如果回读发现为空、缺字段、写错位置或没有满足用户要求，继续修，不要 finish。summary 必须写成“已写入草稿/待确认应用”的口径，禁止写“配置成功/已应用/已生效”。涉及世界书或正则写入/改配置时，summary 必须具体列出写入到哪里、写了什么、何时生效。引擎做最终校验：有 error 会被打回让你继续修；执行相位（含 lite）还必须真的产生草稿改动，无 error 且有改动后才进入用户确认。',
      parameters: { type: 'object', properties: { summary: { type: 'string', description: '草稿变更摘要；必须说明这是草稿、待用户确认应用；涉及 worldbook_entry/世界书/正则时必须包含目标位置、写入内容摘要、写入策略或作用范围' } }, required: ['summary'], additionalProperties: false },
      run(args) {
        const v = validateScheme(draft);
        if (!v.ok) {
          return { ok: false, isError: true, error: `还不能完成：草稿有 ${v.errors.length} 处错误，请先修掉。`, errors: v.errors };
        }
        const openTaskIds = incompleteTaskIds(readTaskBoard(getTaskBoard));
        if (openTaskIds.length) {
          return {
            ok: false,
            isError: true,
            error: `还不能完成：已批准任务清单还有未打勾项（${openTaskIds.join('、')}）。请 start_task / complete_task 逐条做完，缺信息用 ask_user 暂停，不要直接 finish。`,
            reasonCode: 'tasks_incomplete',
            retryable: true,
            openTaskIds,
          };
        }
        if (requireDraftChange && !hasConfigChanged()) {
          return {
            ok: false,
            isError: true,
            error: '还不能完成：本次执行相位没有检测到任何草稿改动。请按已批准的任务清单实际调用 upsert_* / create_regex / define_table / set_showcase_html 等写工具；如果确实无需改动，请如实说明并暂停让用户确认，而不是调用 finish 宣称已配置。',
            reasonCode: 'no_draft_changes',
            retryable: true,
          };
        }
        const summary = String((args && args.summary) || '').trim() || '（无摘要）';
        if (finishSummaryOverclaimsApplied(summary)) {
          return {
            ok: false,
            isError: true,
            error: 'finish 只能声明“草稿已准备好，等待用户确认应用”，不能写成“配置成功 / 已应用 / 已生效”。请重新调用 finish，并在 summary 中明确“已写入草稿”和“待用户确认应用”。',
            reasonCode: 'finish_summary_overclaims_applied',
            retryable: true,
          };
        }
        finished = { summary };
        return { ok: true, finished: true, draftOnly: true, requiresUserConfirmation: true, summary: finished.summary, warnings: v.warnings };
      },
    },

    // ===== 交互工具（AI 主动提问）=====
    // ask_user：模型主动向用户抛问题 + 一组可点选项 + 可选自由输入框。
    // 交互 / 只读类，sideEffectLevel:'none'，不改动草稿方案（需求 14.1/14.2）。
    // 执行只做校验并返回控制信号，真正的暂停 / 应答回灌由 loop.js + workflow.js 消费（决策 6）。
    submit_phase_review: {
      readOnly: true,
      sideEffectLevel: 'none',
      description: '提交当前工作流相位的审阅产物，请用户批准后进入下一相位。不要自行推测相位；系统会按当前真实相位处理。仅当当前相位已经没有待澄清问题、内容足以让用户确认时调用；还有问题时改用 ask_user。clarify 的 summary 必须写成带 REQ-n 和验收标准的条目。tasks 相位的 summary 必须是面向执行相位的工具/API级任务清单，每条编号任务都要包含工具名或配置路径，并包含 validate 自检步骤。',
      parameters: {
        type: 'object',
        properties: {
          phase: { type: 'string', description: '兼容旧格式的可选字段；通常省略。系统会按当前真实相位处理，不要根据正文内容自行填写 design/tasks。' },
          summary: { type: 'string', description: '提交给用户审批的当前相位产物正文或摘要；clarify 必须含 REQ-n 与验收；tasks 必须写成可执行 checklist，逐项包含工具/API或配置路径、目标对象、关键参数和验收方式' },
          items: {
            type: 'array',
            description: '可选的结构化条目。clarify 用 {id,title,acceptance[]}，tasks 用 {id,title,tool}。有则优先于从 summary 解析。',
            items: { type: 'object' },
          },
          openQuestions: {
            type: 'array',
            description: '仍未解决的问题；正常提交时必须为空数组或省略',
            items: { type: 'string' },
          },
        },
        required: ['summary'],
        additionalProperties: false,
      },
      run(args) {
        if (!phaseReviewEnabled) {
          return {
            ok: false,
            isError: true,
            error: '当前相位不能提交阶段审阅。',
            reasonCode: 'phase_review_disabled',
            retryable: true,
          };
        }
        const requestedPhase = String(args && args.phase != null ? args.phase : '').trim();
        const phase = currentPhase || requestedPhase;
        const summary = String(args && args.summary != null ? args.summary : '').trim();
        const openQuestions = (Array.isArray(args && args.openQuestions) ? args.openQuestions : [])
          .map(q => String(q == null ? '' : q).trim())
          .filter(Boolean);
        if (!phase) {
          return { ok: false, isError: true, error: 'submit_phase_review 无法确定当前相位', reasonCode: 'missing_args_field', retryable: true };
        }
        if (!summary) {
          return { ok: false, isError: true, error: 'submit_phase_review 需要非空 summary', reasonCode: 'missing_args_field', retryable: true };
        }
        if (openQuestions.length) {
          return {
            ok: false,
            isError: true,
            error: '仍有未解决问题时不要提交阶段审阅，请改用 ask_user 向用户确认。',
            reasonCode: 'phase_review_has_open_questions',
            retryable: true,
            openQuestions,
          };
        }
        const rawItems = Array.isArray(args && args.items) ? args.items : null;
        let items = [];
        if (phase === 'clarify') {
          items = parseRequirementItems(summary, rawItems);
          const reqCheck = validateRequirementItems(items);
          if (reqCheck) return reqCheck;
        } else if (phase === 'tasks') {
          items = parseTaskItems(summary, rawItems);
          const tasksCheck = validateTaskItems(items);
          if (tasksCheck) return tasksCheck;
        }
        return {
          ok: true,
          control: 'phase_review',
          phase,
          summary,
          items,
          openQuestions: [],
        };
      },
    },
    list_tasks: {
      readOnly: true,
      sideEffectLevel: 'none',
      description: '读取已批准任务清单及每条状态（pending / in_progress / done）。执行相位应先看下一条未完成任务，再 start_task。',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      run() {
        const tasks = readTaskBoard(getTaskBoard);
        const current = nextOpenTask(tasks);
        return {
          ok: true,
          tasks,
          currentTaskId: current ? current.id : '',
          remaining: incompleteTaskIds(tasks).length,
        };
      },
    },
    start_task: {
      readOnly: true,
      sideEffectLevel: 'none',
      description: '开始下一条未完成任务（或指定 id）。执行相位写草稿前必须先把当前任务标为进行中。一次只能有一条 in_progress。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '任务 id，如 T2；省略则开始下一条未完成任务' },
        },
        additionalProperties: false,
      },
      run(args) {
        const tasks = readTaskBoard(getTaskBoard);
        if (!tasks.length) {
          return { ok: false, isError: true, error: '当前没有已批准的任务清单。', reasonCode: 'no_task_board', retryable: true };
        }
        const wanted = String(args && args.id != null ? args.id : '').trim();
        const current = nextOpenTask(tasks);
        const target = wanted ? tasks.find((item) => item.id === wanted) : current;
        if (!target) {
          return { ok: false, isError: true, error: wanted ? `找不到任务 ${wanted}` : '没有未完成任务', reasonCode: 'task_not_found', retryable: true };
        }
        if (target.status === 'done') {
          return { ok: false, isError: true, error: `任务 ${target.id} 已经完成，请 start_task 下一项。`, reasonCode: 'task_already_done', retryable: true };
        }
        const inProgress = tasks.find((item) => item.status === 'in_progress');
        if (inProgress && inProgress.id !== target.id) {
          return {
            ok: false,
            isError: true,
            error: `请先 complete_task「${inProgress.id}」，再开始 ${target.id}。一次只跑一条任务。`,
            reasonCode: 'task_already_started',
            retryable: true,
            currentTaskId: inProgress.id,
          };
        }
        if (wanted && current && current.status !== 'in_progress' && target.id !== current.id) {
          return {
            ok: false,
            isError: true,
            error: `请按顺序执行，下一项是 ${current.id}，不要跳到 ${target.id}。`,
            reasonCode: 'task_out_of_order',
            retryable: true,
            currentTaskId: current.id,
          };
        }
        const next = typeof updateTask === 'function' ? updateTask(target.id, 'in_progress') : applyTaskStatus(tasks, target.id, 'in_progress');
        return { ok: true, taskId: target.id, status: 'in_progress', tasks: next || readTaskBoard(getTaskBoard) };
      },
    },
    complete_task: {
      readOnly: true,
      sideEffectLevel: 'none',
      description: '把当前进行中的任务打勾为 done。写完并回读确认后再打勾，然后 start_task 下一项。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '任务 id；省略则完成当前 in_progress 任务' },
          note: { type: 'string', description: '可选：这条做完后看到了什么' },
        },
        additionalProperties: false,
      },
      run(args) {
        const tasks = readTaskBoard(getTaskBoard);
        if (!tasks.length) {
          return { ok: false, isError: true, error: '当前没有已批准的任务清单。', reasonCode: 'no_task_board', retryable: true };
        }
        const wanted = String(args && args.id != null ? args.id : '').trim();
        const inProgress = tasks.find((item) => item.status === 'in_progress');
        const target = wanted ? tasks.find((item) => item.id === wanted) : inProgress;
        if (!target) {
          return { ok: false, isError: true, error: wanted ? `找不到任务 ${wanted}` : '没有进行中的任务，请先 start_task。', reasonCode: 'task_not_started', retryable: true };
        }
        if (target.status === 'done') {
          return { ok: true, taskId: target.id, status: 'done', tasks, alreadyDone: true };
        }
        if (target.status !== 'in_progress') {
          return { ok: false, isError: true, error: `任务 ${target.id} 尚未 start_task，不能打勾。`, reasonCode: 'task_not_started', retryable: true };
        }
        const next = typeof updateTask === 'function' ? updateTask(target.id, 'done') : applyTaskStatus(tasks, target.id, 'done');
        const remaining = incompleteTaskIds(next || []);
        return {
          ok: true,
          taskId: target.id,
          status: 'done',
          note: String(args && args.note != null ? args.note : '').trim(),
          remaining: remaining.length,
          nextTaskId: remaining[0] || '',
          tasks: next || readTaskBoard(getTaskBoard),
        };
      },
    },
    ask_user: {
      readOnly: true,
      sideEffectLevel: 'none',
      description: '向用户主动提问：给出一个问题文本、一组可点选项（每项含 label、可选 description、可选 action）、以及是否允许自由输入。用于需求 / 设计含糊、或需用户拍板（含是否升级为完整工作流）时征询，不改动草稿。若某选项表示升级为完整工作流，必须设置 action="upgrade_to_full"，不要只写在 label 里。选项与自由输入至少要有其一，否则调用会被拒绝。',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '问题文本（必填）' },
          options: {
            type: 'array',
            description: '可点选项，按给定顺序原样呈现（不排序不去重）；可省略，默认空数组',
            items: {
              type: 'object',
              properties: {
                label: { type: 'string', description: '选项标签；用户点选后以此文本作为下一轮用户消息回灌' },
                description: { type: 'string', description: '选项补充说明（可选）' },
                action: { type: 'string', enum: ['upgrade_to_full'], description: '可选结构化动作。仅当该选项明确表示把 lite 快速通道升级为完整工作流时填写 upgrade_to_full。' },
              },
              required: ['label'],
              additionalProperties: false,
            },
          },
          allowFreeInput: { type: 'boolean', description: '是否允许自由输入（可选，默认 true）' },
        },
        required: ['question'],
        additionalProperties: false,
      },
      run(args) {
        const question = String(args && args.question != null ? args.question : '').trim();
        // options 顺序原样透传，不排序、不去重（需求 14.11）；仅剔除非对象 / 空 label 的坏项，保留其余项的相对顺序。
        const rawOptions = Array.isArray(args && args.options) ? args.options : [];
        const options = rawOptions
          .filter(o => o && typeof o === 'object' && String(o.label || '').trim())
          .map((o) => {
            const opt = { label: String(o.label).trim() };
            if (typeof o.description === 'string' && o.description.trim()) opt.description = o.description.trim();
            if (o.action === 'upgrade_to_full') opt.action = 'upgrade_to_full';
            return opt;
          });
        // allowFreeInput 默认 true：仅当显式传入 === false 才关闭。
        const allowFreeInput = !(args && args.allowFreeInput === false);
        if (!question) {
          return { ok: false, isError: true, error: 'ask_user 需要非空 question', reasonCode: 'missing_args_field', retryable: true };
        }
        // 无有效应答方式（需求 14.10）：选项为空且不允许自由输入 → 可恢复错误，不进入暂停、不产生 question 卡片。
        if (options.length === 0 && allowFreeInput === false) {
          return {
            ok: false,
            isError: true,
            error: 'ask_user 无有效应答方式：请至少提供一个选项，或允许自由输入（allowFreeInput=true）。',
            reasonCode: 'no_reply_channel',
            retryable: true,
          };
        }
        // 否则（选项非空，或选项为空但允许自由输入的纯自由输入情形，需求 14.9）→ 进入暂停：
        // 返回 control:'await_user' 与提示载荷，交由 loop / workflow 追加 question 卡片并暂停（需求 14.3）。
        return {
          ok: true,
          control: 'await_user',
          prompt: { question, options, allowFreeInput },
        };
      },
    },
  };

  // 副作用分级（需求 12.1）：给每个工具定义补 sideEffectLevel。
  // 读工具 / 交互工具 => 'none'；改草稿的写工具 => 'sandbox'（作用于草稿、可放弃）。
  // 预留 'irreversible' 供后续动作 API：此类工具应在定义上显式声明 sideEffectLevel:'irreversible'，此处不覆盖已声明的合法级别。
  Object.keys(tools).forEach((name) => {
    const t = tools[name];
    if (!SIDE_EFFECT_LEVELS.includes(t.sideEffectLevel)) {
      t.sideEffectLevel = t.readOnly ? 'none' : 'sandbox';
    }
  });

  // 喂给 LLM 的 function 声明（OpenAI tools 形态）。
  // 附带 sideEffectLevel（顶层，非 function 内）：供相位裁剪 / 自动执行闸门读取；llm.js 只取 { type, function } 发送，不会外泄给 API。
  // 相位裁剪（需求 3.1/4.3/4.4/14.7/14.8）：
  //   · ask_user：仅在 askUserEnabled 时暴露；
  //   · 只读相位（writeToolsEnabled===false）：只暴露 sideEffectLevel==='none' 的只读 / 交互工具。
  const specs = Object.keys(tools)
    .filter((name) => {
      if (name === 'ask_user') return askUserEnabled;
      if (name === 'submit_phase_review') return phaseReviewEnabled;
      if (name === 'list_tasks' || name === 'start_task' || name === 'complete_task') return taskToolsEnabled;
      if (!writeToolsEnabled && tools[name].sideEffectLevel !== 'none') return false;
      return true;
    })
    .map(name => ({
      type: 'function',
      sideEffectLevel: tools[name].sideEffectLevel,
      function: {
        name,
        description: tools[name].description,
        parameters: tools[name].parameters,
      },
    }));

  /**
   * 执行一个 canonical ToolCall，返回 canonical ToolResult。
   * 支持同步和异步 run 函数：同步 run 直接返回结果，异步 run 返回 Promise。
   * @param {{id?:string, name:string, args?:object}} call
   * @returns {{ callId, name, content, isError, structured }|Promise<{ callId, name, content, isError, structured }>}
   */
  function execute(call) {
    const name = call && call.name;
    const callId = (call && call.id) || name || 'call';
    // 仅按自有键查表：避免 valueOf / toString / constructor 等原型链方法名被误判为已注册工具
    // （否则 tools[name] 会取到 Object.prototype 上的方法，tool.run 缺失而被当成系统失败）。
    const tool = Object.hasOwn(tools, name) ? tools[name] : null;
    if (!tool) {
      // 未知工具名：可恢复（模型下一轮可改用正确工具名）。
      return toResult(callId, name, { ok: false, isError: true, error: `未知工具：${name}` });
    }
    // 只读相位拦截写工具（需求 3.1/4.3）：不执行改动，回灌可恢复诊断 write_disabled_in_phase，
    // 提示模型当前处于澄清 / 设计相位、应先与用户谈拢再落地（而非在此相位改草稿）。
    if (!writeToolsEnabled && tool.sideEffectLevel !== 'none') {
      return toResult(callId, name, {
        ok: false,
        isError: true,
        error: `当前相位不允许写操作，工具「${name}」已被禁用。请先与用户谈拢需求 / 方案，进入执行相位后再落地改动。`,
        reasonCode: 'write_disabled_in_phase',
        retryable: true,
      });
    }
    if (
      writeToolsEnabled
      && tool.sideEffectLevel !== 'none'
      && name !== 'finish'
    ) {
      const board = readTaskBoard(getTaskBoard);
      if (board.length) {
        const current = board.find((item) => item && item.status === 'in_progress');
        const remaining = incompleteTaskIds(board);
        if (remaining.length && !current) {
          const next = nextOpenTask(board);
          return toResult(callId, name, {
            ok: false,
            isError: true,
            error: `请先 start_task${next ? `「${next.id}」` : '下一项未完成任务'}，再调用「${name}」。不要跳过任务清单一次性自由发挥。`,
            reasonCode: 'task_not_started',
            retryable: true,
            currentTaskId: next ? next.id : '',
          });
        }
      }
    }
    if (writeToolsEnabled && tool.sideEffectLevel !== 'none' && BIG_WRITE_TOOLS.has(name)) {
      ensureBigChangeBackup();
    }
    let raw;
    try {
      raw = tool.run(call.args || {});
    } catch (e) {
      // 工具内部抛异常视为系统失败：引擎 fail-fast。
      throw new ToolSystemError(`工具 ${name} 执行异常：${e && e.message || e}`);
    }
    // 支持异步 run：如果 run 返回 Promise，则等待后再 toResult
    if (raw && typeof raw.then === 'function') {
      return raw.then(resolved => toResult(callId, name, resolved));
    }
    return toResult(callId, name, raw);
  }

  function toResult(callId, name, raw) {
    const isError = !!(raw && raw.isError);
    // 附加结构化执行状态（需求 11.1/11.2）；既有 isError/content/structured 形状与语义不变（需求 11.5）。
    const outcome = classifyExecutionOutcome(raw);
    const result = {
      callId,
      name,
      isError,
      structured: raw,
      content: JSON.stringify(raw),
      executionStatus: outcome.executionStatus,
    };
    if (outcome.executionStatus === 'recoverable_error') {
      result.reasonCode = outcome.reasonCode;
      result.retryable = outcome.retryable;
    }
    return result;
  }

  return {
    specs,
    execute,
    get finished() { return finished; },
    get draftDb() { return draftDb; },
    // 测试/调试用：暴露内部只读状态
    _debug: { readUnits, readFieldCatalog },
  };
}
