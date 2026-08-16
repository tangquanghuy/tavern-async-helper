// 由 _split.mjs 自动从单文件 IIFE 拆出（零 dedent，原样保留）。
import { deepMerge, esc, structuredCloneSafe } from '../core/utils.js';
import { SCRIPT_ID, getCore } from '../core/env.js';
import { CONFIG, log, notify, rt, toast } from '../core/state.js';
import {
  ACU_STAGE_EVENT_FIELD_UPDATED,
  ACU_STAGE_FIND,
  ACU_STAGE_FIND_CAP,
  ACU_STAGE_PROMPT_STRIP_REGEX_NAME,
  ACU_STAGE_BEAUTIFY_REGEX_NAME,
  BEAUTIFY_ACU_STAGE_HTML,
  BEAUTIFY_LIVE_REVIEW_HTML,
  BEAUTIFY_OMEN_HTML,
  BEAUTIFY_SEAL_HTML,
  DEFAULT_FORMAT_FIX_CONFIG,
  DEFAULT_REGEXES,
  LIVE_REVIEW_FIND,
  LIVE_REVIEW_FIND_CAP,
  LIVE_REVIEW_PROMPT_STRIP_REGEX_NAME,
  LIVE_REVIEW_BEAUTIFY_REGEX_NAME,
  LIVE_REVIEW_SHELL_TAG,
  NOTE_BEAUTIFY_REGEX_NAME,
  NOTE_FIND_CAP,
  NOTE_TAG,
  ORDER_REGEX_NAME,
  OUTPUT_PLACEMENTS,
  OUTPUT_SOURCE_FIXED,
  REVIEW_BEAUTIFY_REGEX_NAME,
  REVIEW_FIND_CAP,
  REVIEW_TAG,
  STAGE_PERSIST_KEY,
  WAITER_BODY_MODULE_ID,
  WAITER_FORMAT_INTRO_DEFAULT,
  WAITER_TOOL_MODULE_ID,
  WAITER_WORLDBOOK_MODULE_ID,
} from '../config/defaults.js';
import { buildCustomApiFromProfile, buildRecipe, buildStewardTools, getApiProfileById, getConcurrencyLimit, getCurrentPreset, getDataViews, getDataWrites, getManagedUnits, getScheme, getSchemeTableDefinitions, getStewards, getUnitById, getUnits, getWorldbookBindings, getWorldbookProfileById, isSelfDriven, isWorldbookProjectionEnabled, normalizeUnitRetry, parseUnitJson, resolveOrders, runtimePlacement, selectPreUnits } from '../config/scheme-config.js';
import { buildSelectedWorldbookText, listEnabledWorldbookNames } from '../worldbook/worldbook.js';
import { findEntryByComment as wbFindEntryByComment, upsertEntry as wbUpsertEntry, appendToEntry as wbAppendToEntry, getCharPrimaryBook as wbGetCharPrimaryBook, setEntryKeys as wbSetEntryKeys, ensureWorldbookEntry as wbEnsureWorldbookEntry, deleteEntryByComment as wbDeleteEntryByComment } from '../store/worldbook-gateway.js';
import { applyTableDefinitions, createDatabase, normalizeDatabase, serializeDatabase, selectRows as dbSelectRows, getRow as dbGetRow, listTables as dbListTables, writeRow as dbWriteRow, deleteRow as dbDeleteRow } from '../store/database.js';
import { applyChatIsolationToWorldbook, saveWorkingDatabase, normalizeChatId, applyChatDatabaseToMessage, applyUndoSnapshotToMetadata, readUndoSnapshot, readMessageChatCheckpoint, DB_ENTRY_COMMENT, DB_CHAT_FIELD, DB_CHAT_OWNER_FIELD, DB_UNDO_FIELD } from '../store/db-persistence.js';
import { createDbCommitQueue, runDatabaseOutputGroup, runOutputModule } from '../store/output-sink.js';
import { executeDatabaseQueries } from '../store/db-batch.js';
import { ACU_DATA_EVENT_CHANGED, ACU_DATA_EVENT_READY, createAcuDataApi } from '../data/public-api.js';
import { createMacroHandlers, expandAcuMacroText, expandAcuMacrosInPromptPayload } from '../data/macros.js';
import { serializeDataView } from '../data/view-engine.js';
import { runKeySyncBindings } from '../data/worldbook-bindings.js';
import { createRecentChatTextReader } from '../data/chat-scan.js';
import { buildUnitJsonSchema, buildUnitOutputContract, extractGeneratedText, formatUnitResponseErrors, parseUnitResponse, stringifyGeneratedRaw } from './unit-response.js';
import { formatDatabaseQueryBlocks } from './current-variables.js';
import { requiredKeysFromFields, validatePatchShape } from './entity-patch.js';
import { buildUnitExecutionPlan as buildUnitExecutionPlanCore, buildUnitRequestPreview } from './unit-request-plan.js';
import { collectDueAutoUnits, collectRerunAutoUnits, countAiFloors, createAutoFloorState, syncAutoFloorTotal } from './auto-floor.js';
import { requestDebugRender } from '../panel/render.js';
  // ==========================================================================
  // 3. Agent 运行时（单元调度 + 实时面板 + 注入）
  // ==========================================================================
  // 遗留标签名（兼容旧格式，新代码使用从 defaults.js 导入的 LIVE_REVIEW_SHELL_TAG）
  const LEGACY_LIVE_REVIEW_SHELL_TAG = 'acu-review-shell';
  const LEGACY_LIVE_REVIEW_SLOT_TAG = 'acu-review-slot';
  // 实时面板 ID 前缀（框架级机制，与具体单元语义无关；保留 _review_ 名称以保持向后兼容）
  const LIVE_REVIEW_ID_PREFIX = 'acu_live_review_';
  const NEXT_INPUT_REVIEW_ID_PREFIX = `${SCRIPT_ID}_next_review_`;
  const FORMAT_FIX_API_NAME = '__fixMessageTagBlocks__';
  const FORMAT_FIX_PROCESSING_IDS = new Set();
  let _formatFixApi = null;

  function getSpecialistFormat(worker) {
    return getPresetFormat(worker && worker.presetName);
  }

  function getOrderKeyword(order) {
    return typeof order === 'object' && order ? String(order.keyword || '').trim() : String(order || '').trim();
  }

  function getOrderArgs(order) {
    return typeof order === 'object' && order ? String(order.args || '') : '';
  }

  function buildModulePreviewText(modules, fallbackPrefix = '模块') {
    const list = (modules || []).filter(m => m && m.enabled && (m.content || '').trim());
    if (!list.length) return '';
    return list
      .map((m, i) => `【${(m.name || '').trim() || (fallbackPrefix + ' ' + (i + 1))}】\n${String(m.content || '').trim()}`)
      .join('\n\n');
  }

  function getWaiterHeadRole() { return CONFIG.waiter && CONFIG.waiter.headRole === 'user' ? 'user' : 'system'; }
  function getWaiterTailRole() { return CONFIG.waiter && CONFIG.waiter.tailRole === 'user' ? 'user' : 'system'; }
  function getWaiterHeadText() {
    return String((CONFIG.waiter && CONFIG.waiter.headPrompt) || '').trim();
  }
  function getWaiterTailText(unit = null) {
    return buildWaiterFormatText(unit ? getPresetFormat(unit.presetName) : getWaiterFormat());
  }
  function getWaiterConfirmRole() {
    const r = CONFIG.waiter && CONFIG.waiter.confirmRole;
    return (r === 'user' || r === 'system' || r === 'assistant') ? r : 'assistant';
  }
  function getWaiterConfirmText() { return String((CONFIG.waiter && CONFIG.waiter.confirmPrompt) || '').trim(); }

  // ---- 格式要求(尾部)：KV 字段表 → schema + 尾部文本 ----
  function ensureWaiterFormat() {
    if (!CONFIG.waiter || typeof CONFIG.waiter !== 'object') CONFIG.waiter = {};
    let f = CONFIG.waiter.format;
    if (!f || typeof f !== 'object') f = CONFIG.waiter.format = {};
    if (typeof f.intro !== 'string') f.intro = WAITER_FORMAT_INTRO_DEFAULT;
    if (!Array.isArray(f.fields)) f.fields = [{ key: 'result', type: 'string', desc: '' }];
    f.advanced = !!f.advanced;
    if (typeof f.customText !== 'string') f.customText = '';
    return f;
  }

  function ensurePresetFormat(presetName = CONFIG.currentPreset) {
    const name = String(presetName || CONFIG.currentPreset || '默认');
    if (name === '默认') return ensureWaiterFormat();
    if (!CONFIG.presets || typeof CONFIG.presets !== 'object') CONFIG.presets = {};
    const preset = CONFIG.presets[name] || (CONFIG.presets[name] = { modules: [] });
    let f = preset.format;
    if (!f || typeof f !== 'object') f = preset.format = {};
    if (typeof f.intro !== 'string') f.intro = WAITER_FORMAT_INTRO_DEFAULT;
    if (!Array.isArray(f.fields)) f.fields = [{ key: 'result', type: 'string', desc: '' }];
    f.advanced = !!f.advanced;
    if (typeof f.customText !== 'string') f.customText = '';
    return f;
  }

  function normalizeFormatObject(f, fallbackFields) {
    const src = f && typeof f === 'object' ? f : {};
    const fields = (Array.isArray(src.fields) ? src.fields : [])
      .map(x => x && typeof x === 'object' ? {
        key: String(x.key || '').trim(),
        type: ['string', 'boolean', 'array', 'number'].includes(x.type) ? x.type : 'string',
        desc: String(x.desc || ''),
      } : null)
      .filter(x => x && x.key);
    return {
      intro: typeof src.intro === 'string' ? src.intro : WAITER_FORMAT_INTRO_DEFAULT,
      fields: fields.length ? fields : structuredCloneSafe(fallbackFields || [{ key: 'result', type: 'string', desc: '' }]),
      advanced: !!src.advanced,
      customText: typeof src.customText === 'string' ? src.customText : '',
    };
  }

  function getWaiterFormat() {
    return normalizeFormatObject((CONFIG.waiter && CONFIG.waiter.format) || {}, []);
  }

  function getPresetFormat(presetName = CONFIG.currentPreset) {
    const name = String(presetName || CONFIG.currentPreset || '默认');
    if (name === '默认') return getWaiterFormat();
    const preset = CONFIG.presets && CONFIG.presets[name];
    return normalizeFormatObject(preset && preset.format, [{ key: 'result', type: 'string', desc: '' }]);
  }

  function schemaTypeFor(type) {
    if (type === 'boolean') return { type: 'boolean' };
    if (type === 'number') return { type: 'number' };
    if (type === 'array') return { type: 'array', items: { type: 'string' } };
    return { type: 'string' };
  }

  // 由字段表派生 JSON schema（始终从 KV 走，高级模式也一样）。
  function buildWaiterSchema(format = null) {
    const fields = ((format || getWaiterFormat()).fields || []).filter(f => f && f.key);
    const properties = {};
    const required = [];
    for (const f of fields) {
      properties[f.key] = schemaTypeFor(f.type);
      required.push(f.key);
    }
    // 无字段时给一个最小可用 schema（去掉对 WAITER_SCHEMA 死常量的回退，design §3.2）。
    if (!fields.length) {
      properties.result = schemaTypeFor('string');
      required.push('result');
    }
    return {
      name: 'acu_waiter',
      strict: true,
      value: { type: 'object', properties, required, additionalProperties: false },
    };
  }

  // 由字段表自动拼出发给副 API 的尾部「格式要求」文本；高级模式直接用 customText。
  function buildAssembledFormatText(format = null) {
    const f = format || getWaiterFormat();
    const lines = [
      '<!-- 你需要按照如下要求完成正文 -->',
      '<format_constraints>',
      '字段说明：',
    ];
    for (const fld of f.fields) lines.push(`- ${fld.key}：${String(fld.desc || '').trim()}`);
    lines.push('</format_constraints>');
    return lines.join('\n');
  }

  function buildWaiterFormatText(format = null) {
    const f = format || getWaiterFormat();
    if (f.advanced && f.customText.trim()) return f.customText.trim();
    return buildAssembledFormatText(f);
  }

  function normalizeRole(role, fallback) {
    return role === 'user' ? 'user' : (role === 'system' ? 'system' : (fallback || 'system'));
  }

  // 待审核材料只放正文；用户输入和世界书不混入，避免污染审核边界。
  function buildWaiterMaterialText(context) {
    const ctx = String(context || '').trim();
    return `<待审核正文>\n${ctx || '（当前聊天暂无可用正文）'}\n</待审核正文>`;
  }

  function stripJsonFence(text) {
    const source = String(text || '').trim();
    const fenced = source.match(/^```(?:json|JSON)?\s*([\s\S]*?)\s*```$/);
    return fenced ? fenced[1].trim() : source;
  }

  function extractFirstJsonObject(text) {
    const source = stripJsonFence(text);
    let start = -1;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = 0; i < source.length; i++) {
      const ch = source[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        if (depth === 0) start = i;
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0 && start >= 0) return source.slice(start, i + 1);
      }
    }
    return source;
  }

  function parseWaiterJson(text) {
    const jsonText = extractFirstJsonObject(text);
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('副API返回的 JSON 不是对象');
    }
    return parsed;
  }

  // 按提示词预设顺序生成有序消息序列：头部 → 中间模块/特殊块/待审核正文 → 尾部。
  // 每块带自己的 role（system/user），相邻同 role 合并为一条消息，role 可任意穿插。
  function buildWaiterBlockSequence(materialText, wbText, unit = null) {
    const seq = [];
    const head = getWaiterHeadText();
    if (head) seq.push({ role: getWaiterHeadRole(), label: '主提示词(头部)', content: head });

    const preset = getCurrentPreset(unit && unit.presetName);
    const toolText = '';
    for (const m of (preset.modules || [])) {
      if (!m) continue;
      if (m.kind === 'worldbook' || m.id === WAITER_WORLDBOOK_MODULE_ID) {
        if (m.enabled === false) continue;
        const c = String(wbText || '').trim();
        if (c) seq.push({ role: normalizeRole(m.role, 'system'), label: '世界书条目', content: `<info>\n${c}\n</info>` });
        continue;
      }
      if (m.kind === 'tools' || m.id === WAITER_TOOL_MODULE_ID) {
        if (m.enabled === false || !toolText) continue;
        seq.push({ role: normalizeRole(m.role, 'system'), label: '工具清单', content: toolText });
        continue;
      }
      if (m.kind === 'body' || m.id === WAITER_BODY_MODULE_ID) {
        seq.push({ role: normalizeRole(m.role, 'user'), label: '待审核正文', content: String(materialText || '') });
        continue;
      }
      if (m.enabled === false) continue;
      const c = String(m.content || '').trim();
      if (!c) continue;
      seq.push({ role: normalizeRole(m.role, 'system'), label: (m.name || '模块').trim(), content: c });
    }

    const tail = getWaiterTailText(unit);
    if (tail) seq.push({ role: getWaiterTailRole(), label: '格式要求(尾部)', content: tail });

    return seq;
  }

  // 相邻同 role 合并成一条消息，得到最终 ordered_prompts。
  function buildWaiterOrderedPrompts(materialText, wbText, unit = null) {
    const out = [];
    for (const item of buildWaiterBlockSequence(materialText, wbText, unit)) {
      const content = String(item.content || '').trim();
      if (!content) continue;
      const last = out[out.length - 1];
      if (last && last.role === item.role) last.content += '\n\n' + content;
      else out.push({ role: item.role, content });
    }
    return out;
  }

  function buildRecentContext(turns) {
    const context = getStContext();
    const chat = context && Array.isArray(context.chat) ? context.chat : [];
    const n = Math.max(1, Math.floor(Number(turns)) || 6);
    // 只把 assistant 楼层里「指定正文标签」包裹的内容发给副 API 审核；
    // 用户输入、思考域、终止标签、工具块等一律不进入待审核文本。
    return chat
      .filter(m => m && !m.is_hidden && !isUserRecord(m))
      .map(m => {
        const text = getCleanNowPlotText(getRecordText(m));
        return text ? { role: 'assistant', text } : null;
      })
      .filter(Boolean)
      .slice(-n)
      .map(m => m.text)
      .join('\n\n');
  }

  function buildRecentUserInputContext(turns) {
    const context = getStContext();
    const chat = context && Array.isArray(context.chat) ? context.chat : [];
    const n = Math.max(1, Math.floor(Number(turns)) || 6);
    return chat
      .filter(m => m && !m.is_hidden && isUserRecord(m))
      .map(m => stripNextInputAppendBlocks(getRecordText(m)).trim())
      .filter(Boolean)
      .slice(-n)
      .join('\n\n');
  }

  function buildPreflightContext(messageId) {
    const recentAssistant = buildRecentContext().trim();
    const target = resolveChatTarget(messageId);
    const currentUser = target && target.record && isUserRecord(target.record)
      ? stripNextInputAppendBlocks(getRecordText(target.record)).trim()
      : '';
    return [
      recentAssistant ? `<最近正文>\n${recentAssistant}\n</最近正文>` : '',
      currentUser ? `<本轮用户输入>\n${currentUser}\n</本轮用户输入>` : '',
    ].filter(Boolean).join('\n\n');
  }

  function buildWorldbookTriggerScanText(reviewContext) {
    return [
      '<用户输入>',
      buildRecentUserInputContext().trim() || '（无）',
      '</用户输入>',
      '',
      '<待审核正文>',
      String(reviewContext || '').trim() || '（无）',
      '</待审核正文>',
    ].join('\n');
  }

  async function buildWaiterPromptPreviewData(unitId) {
    const requested = String(unitId || '').trim();
    const unit = requested ? getUnitById(requested) : getUnits().find(item => item && item.impl && item.impl.type === 'sub');
    if (!unit) return { unitId: '', messages: [], ordered_prompts: [], json_schema: null, responseMode: 'json', error: 'no-sub-unit' };
    const plan = await buildUnitExecutionPlan(unit, { preview: true, token: 'preview' });
    const preview = buildUnitRequestPreview(plan);
    return { ...preview, messages: preview.ordered_prompts };
  }

  function createDispatchCollector() {
    return {
      tasks: [],
      add(task) {
        if (!task || !task.id) return null;
        if (this.tasks.some(t => t.id === task.id)) return task.id;
        this.tasks.push(Object.assign({
          status: 'pending',
          createdAt: Date.now(),
          settledAt: 0,
          result: null,
          error: null,
        }, task));
        return task.id;
      },
      settle(id, payload = {}) {
        const task = this.tasks.find(t => t && t.id === id);
        if (!task || task.status !== 'pending') return false;
        task.status = payload.error ? 'failed' : 'done';
        task.error = payload.error || null;
        task.result = payload.error ? null : (payload.result || null);
        task.settledAt = Date.now();
        return true;
      },
      collectReady(token) {
        return this.tasks
          .filter(t => t && t.token === token && t.status === 'done' && t.result)
          .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.id).localeCompare(String(b.id)));
      },
      hasPending(token) {
        return this.tasks.some(t => t && t.token === token && t.status === 'pending');
      },
      hasReady(token) {
        return this.tasks.some(t => t && t.token === token && t.status === 'done' && t.result);
      },
      readyCount(token) {
        return this.tasks.filter(t => t && t.token === token && t.status === 'done' && t.result).length;
      },
      consume(ids) {
        const set = new Set(Array.isArray(ids) ? ids : []);
        if (!set.size) return;
        this.tasks = this.tasks.filter(t => !set.has(t.id));
      },
      invalidate() {
        this.tasks = [];
      },
    };
  }

  const collector = createDispatchCollector();

  // 运行时状态（task collector + 作废）—— rt 已移至 core/state.js（跨模块共享同一引用）
  const PREFLIGHT_CANDIDATE_TTL_MS = 30000;
  const completedLiveReviews = new Set();
  const liveReviewPatchVersions = new Map();
  const liveReviewStateStore = new Map();
  const acuStageStore = new Map();
  let acuStageApi = null;
  let acuDataApi = null;
  let acuDataRevision = 0;
  let acuDataMacrosInstalled = false;
  let acuMacroHandlers = null;
  let acuMacroPromptHooksInstalled = false;
  let acuMacrosHostRegistered = false;
  const acuMacroPromptHookOffs = [];
  // Tier 2 当前库内存快照（unit-field-store）：装载时由 runtime 注入，AcuStage.db 与输出落点共读。
  let acuDbSnapshot = createDatabase();
  let acuDbLoadedKey = '';
  let acuDbUndoSnapshot = null;
  let acuDbUndoReady = false;
  let chatChangedReloadTimer = 0;
  let chatChangedReloadTries = 0;
  const enqueueDbCommit = createDbCommitQueue();
  function getAcuDb() { return acuDbSnapshot; }
  function setAcuDb(db) { acuDbSnapshot = normalizeDatabase(db); return acuDbSnapshot; }
  function databasesEquivalent(left, right) {
    const a = normalizeDatabase(left);
    const b = normalizeDatabase(right);
    delete a.isolationChatId;
    delete b.isolationChatId;
    delete a.tipKey;
    delete b.tipKey;
    delete a.contentHash;
    delete b.contentHash;
    return serializeDatabase(a) === serializeDatabase(b);
  }
  function hasDbUndo() { return acuDbUndoReady; }
  function rememberDbUndo(db) {
    acuDbUndoSnapshot = normalizeDatabase(db);
    acuDbUndoReady = true;
  }
  function clearDbUndo() {
    acuDbUndoSnapshot = null;
    acuDbUndoReady = false;
  }
  function loadDbUndoFromMetadata(chatId) {
    const loaded = readUndoSnapshot(getChatMetadataSnapshot(), chatId);
    if (!loaded.found) {
      clearDbUndo();
      return;
    }
    rememberDbUndo(loaded.database);
  }

  function getActiveChatId() {
    try {
      const ctx = getStContext();
      if (ctx && typeof ctx.getCurrentChatId === 'function') {
        const id = normalizeChatId(ctx.getCurrentChatId());
        if (id) return id;
      }
      if (ctx && ctx.chatId != null) {
        const id = normalizeChatId(ctx.chatId);
        if (id) return id;
      }
    } catch (_) {}
    return normalizeChatId(rt.currentChatFileName);
  }

  function currentDbLoadKey(bookName, chatId) {
    return `${normalizeChatId(chatId)}::${String(bookName || '').trim()}`;
  }

  function getChatMetadataSnapshot() {
    try {
      const ctx = getStContext();
      const meta = ctx && ctx.chatMetadata;
      return meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : null;
    } catch (_) {
      return null;
    }
  }

  function getChatMessagesSnapshot() {
    try {
      const ctx = getStContext();
      return ctx && Array.isArray(ctx.chat) ? ctx.chat : [];
    } catch (_) {
      return [];
    }
  }

  function writeLatestChatFloorCheckpoint(chatDb, meta = {}) {
    const ctx = getStContext();
    if (!ctx) return false;
    const chat = Array.isArray(ctx.chat) ? ctx.chat : [];
    if (!chat.length) return true;
    applyChatDatabaseToMessage(chat[chat.length - 1], chatDb, meta);
    return true;
  }

  async function writeChatMetadataSnapshot(nextMeta) {
    const ctx = getStContext();
    if (!ctx) return false;
    const current = ctx.chatMetadata && typeof ctx.chatMetadata === 'object' ? ctx.chatMetadata : {};
    if (nextMeta[DB_CHAT_FIELD] === undefined) delete current[DB_CHAT_FIELD];
    else current[DB_CHAT_FIELD] = nextMeta[DB_CHAT_FIELD];
    if (nextMeta[DB_CHAT_OWNER_FIELD] === undefined) delete current[DB_CHAT_OWNER_FIELD];
    else current[DB_CHAT_OWNER_FIELD] = nextMeta[DB_CHAT_OWNER_FIELD];
    if (nextMeta[DB_UNDO_FIELD] === undefined) delete current[DB_UNDO_FIELD];
    else current[DB_UNDO_FIELD] = nextMeta[DB_UNDO_FIELD];
    ctx.chatMetadata = current;
    try {
      if (typeof ctx.updateChatMetadata === 'function') {
        ctx.updateChatMetadata({
          [DB_CHAT_FIELD]: nextMeta[DB_CHAT_FIELD],
          [DB_CHAT_OWNER_FIELD]: nextMeta[DB_CHAT_OWNER_FIELD],
          [DB_UNDO_FIELD]: nextMeta[DB_UNDO_FIELD],
        }, false);
      }
    } catch (_) {}
    const io = getChatPersistenceFns(ctx);
    try {
      if (typeof ctx.saveMetadata === 'function') await ctx.saveMetadata();
      else if (io.saveChat) await io.saveChat();
    } catch (e) {
      log.warn('[Tier2] 保存聊天级数据库失败：', e);
      return false;
    }
    return true;
  }

  async function persistWorkingSnapshot(db, options = {}) {
    const book = await resolveDbBookName();
    const chatId = getActiveChatId();
    const expected = normalizeChatId(options.expectedChatId);
    const characterOnly = options.characterOnly === true || !!(expected && chatId && expected !== chatId);
    const persistChatId = characterOnly ? expected || chatId : chatId;
    let pendingUndo = options.undoSnapshot;
    let pendingUndoPresent = options.undoPresent;
    if (!characterOnly && options.skipUndo !== true && pendingUndo === undefined) {
      const prev = getAcuDb();
      if (!databasesEquivalent(prev, db)) {
        pendingUndo = prev;
        pendingUndoPresent = true;
      }
    }
    const result = await saveWorkingDatabase(db, {
      bookName: book,
      chatId: persistChatId,
      metadata: getChatMetadataSnapshot(),
      messages: getChatMessagesSnapshot(),
      tableDefinitions: getSchemeTableDefinitions(getScheme()),
      characterOnly,
      writeChatFloor: async (chatDb, meta) => writeLatestChatFloorCheckpoint(chatDb, meta),
      writeChatMetadata: async (nextMeta) => {
        const undoPresent = pendingUndoPresent === true || (pendingUndoPresent == null && acuDbUndoReady);
        const undoDb = pendingUndo !== undefined ? pendingUndo : acuDbUndoSnapshot;
        return writeChatMetadataSnapshot(applyUndoSnapshotToMetadata(nextMeta, undoDb, persistChatId, undoPresent));
      },
    });
    if (result && result.ok && pendingUndoPresent === true) rememberDbUndo(pendingUndo);
    return !!(result && result.ok);
  }

  async function rollbackLastDbUpdate() {
    const run = async () => {
      await ensureDbLoaded({ immediate: true });
      if (!acuDbUndoReady) return { ok: false, persisted: false, error: '没有可回滚的上次更新' };
      const current = getAcuDb();
      const previous = acuDbUndoSnapshot;
      const persisted = await persistWorkingSnapshot(previous, {
        skipUndo: true,
        undoSnapshot: current,
        undoPresent: true,
      });
      if (!persisted) return { ok: false, persisted: false, error: '回滚保存失败' };
      setAcuDb(previous);
      acuDbLoadedKey = currentDbLoadKey(await resolveDbBookName(), getActiveChatId());
      notifyAcuDataChanged({ source: 'db-undo', tables: [] });
      return { ok: true, persisted: true };
    };
    return typeof enqueueDbCommit === 'function' ? enqueueDbCommit(run) : run();
  }

  function emitAcuDataEvent(name, payload) {
    for (const w of getAcuStageWindows()) {
      try { if (w && typeof w.dispatchEvent === 'function' && typeof w.CustomEvent === 'function') w.dispatchEvent(new w.CustomEvent(name, { detail: payload })); } catch (_) {}
    }
  }

  function getLatestPersistedUnitState(unitId) {
    const id = String(unitId || '').trim();
    if (!id) return null;
    try {
      const context = getStContext();
      const chat = context && Array.isArray(context.chat) ? context.chat : [];
      for (let index = chat.length - 1; index >= 0; index--) {
        const stage = chat[index] && chat[index].variables && chat[index].variables[STAGE_PERSIST_KEY];
        const state = stage && stage.workers && stage.workers[id];
        if (state && state.valid !== false && state.status === 'done') return Object.assign({ workerId: id, messageId: index }, structuredCloneSafe(state));
      }
    } catch (_) {}
    return null;
  }

  function getMacroUnitState(unitId, scope = 'current') {
    const id = String(unitId || '').trim();
    if (!id) return null;
    if (scope === 'latest') return getLatestPersistedUnitState(id) || acuStageStore.get(id) || null;
    return acuStageStore.get(id) || null;
  }

  async function persistMutatedDb(db, change = {}) {
    const next = normalizeDatabase(db);
    const persisted = await persistWorkingSnapshot(next);
    if (!persisted) return { ok: false, persisted: false, error: 'save failed' };
    setAcuDb(next);
    acuDbLoadedKey = currentDbLoadKey(await resolveDbBookName(), getActiveChatId());
    notifyAcuDataChanged(Object.assign({ source: 'acu-data' }, change));
    return { ok: true, persisted: true };
  }

  async function applyAcuDataPatches(patches) {
    const run = async () => {
      await ensureDbLoaded({ immediate: true });
      let next = getAcuDb();
      const tables = [];
      for (const patch of Array.isArray(patches) ? patches : []) {
        if (!patch || typeof patch !== 'object') continue;
        const table = String(patch.table || '').trim();
        if (!table) continue;
        tables.push(table);
        const op = String(patch.op || 'write').toLowerCase();
        if (op === 'delete') next = dbDeleteRow(next, table, patch.primaryKey);
        else {
          if (!next.tables || !next.tables[table]) {
            try { next = applyTableDefinitions(next, getSchemeTableDefinitions(getScheme()).filter(item => item && item.name === table)); }
            catch (_) {}
          }
          next = dbWriteRow(next, table, patch.primaryKey, patch.values && typeof patch.values === 'object' ? patch.values : {});
        }
      }
      return persistMutatedDb(next, { tables: Array.from(new Set(tables)) });
    };
    return typeof enqueueDbCommit === 'function' ? enqueueDbCommit(run) : run();
  }

  function createRuntimeAcuDataApi() {
    if (acuDataApi) return acuDataApi;
    acuDataApi = createAcuDataApi({
      getDatabase: getAcuDb,
      getViews: getDataViews,
      getRevision: () => acuDataRevision,
      ensureReady: ensureDbLoaded,
      applyPatches: applyAcuDataPatches,
    });
    return acuDataApi;
  }

  function notifyAcuDataChanged(change = {}) {
    acuDataRevision += 1;
    const payload = Object.assign({ revision: acuDataRevision, updatedAt: Date.now(), tables: [] }, change);
    const api = createRuntimeAcuDataApi();
    if (api && api._notify) api._notify(payload);
    emitAcuDataEvent(ACU_DATA_EVENT_CHANGED, payload);
    Promise.resolve()
      .then(() => syncWorldbookBindingKeys(payload))
      .catch(err => log.warn('[worldbookBindings] 同步关键字失败：', err));
    return payload;
  }

  let _worldbookBindingSyncChain = Promise.resolve();

  async function syncWorldbookBindingKeys(change = {}) {
    const expectedChatId = normalizeChatId(getActiveChatId());
    const run = async () => {
      if (normalizeChatId(getActiveChatId()) !== expectedChatId) {
        return { ok: true, skipped: true, reason: 'chat-changed' };
      }
      const bindings = getWorldbookBindings() || [];
      if (!bindings.length) return null;
      const tables = Array.isArray(change.tables)
        ? change.tables.map(item => typeof item === 'string' ? item : item && item.table).filter(Boolean)
        : [];
      return runKeySyncBindings(getAcuDb(), bindings, tables, {
        viewEntriesEnabled: isWorldbookProjectionEnabled(),
        ensureWorldbookEntry: wbEnsureWorldbookEntry,
        setEntryKeys: wbSetEntryKeys,
        deleteWorldbookEntry: wbDeleteEntryByComment,
        resolveBookName: async (binding) => {
          const explicit = String(binding && binding.bookName || '').trim();
          if (explicit) return explicit;
          return await resolveDbBookName();
        },
      });
    };
    // 串行化：装载与多次库变更并发时，避免 find→create 竞态造成重复条目
    const next = _worldbookBindingSyncChain.then(run, run);
    _worldbookBindingSyncChain = next.then(() => null, () => null);
    return next;
  }

  function getMacroHostContext() {
    // 宏相关 API 在 SillyTavern.getContext() 上；不要求 chat 已加载。
    const tryCtx = (st) => {
      if (!st || typeof st.getContext !== 'function') return null;
      try { return st.getContext() || null; } catch (_) { return null; }
    };
    try {
      if (typeof SillyTavern !== 'undefined') {
        const ctx = tryCtx(SillyTavern);
        if (ctx) return ctx;
      }
    } catch (_) {}
    for (const w of getAcuStageWindows()) {
      try {
        const ctx = tryCtx(w && w.SillyTavern);
        if (ctx) return ctx;
      } catch (_) {}
    }
    return null;
  }

  function createAcuMacroHandlers() {
    const api = createRuntimeAcuDataApi();
    const getRecentChatText = createRecentChatTextReader({ defaultFloors: 5 });
    return createMacroHandlers({
      renderView: (id, params, options) => {
        const view = (getDataViews() || []).find(item => item && item.id === id);
        if (!view) return '';
        const result = api._queryViewSync(id, params || {}, Object.assign({}, options || {}, { getRecentChatText }));
        return serializeDataView(result, Object.assign({}, view.serializer || {}, options || {}));
      },
      getUnitState: getMacroUnitState,
    });
  }

  function expandAcuMacrosNow(text) {
    if (!acuMacroHandlers) acuMacroHandlers = createAcuMacroHandlers();
    return expandAcuMacroText(text, acuMacroHandlers);
  }

  function uninstallAcuMacroPromptHooks() {
    while (acuMacroPromptHookOffs.length) {
      const off = acuMacroPromptHookOffs.pop();
      try { if (off && typeof off.stop === 'function') off.stop(); } catch (_) {}
    }
    acuMacroPromptHooksInstalled = false;
  }

  function installAcuMacroPromptHooks() {
    if (acuMacroPromptHooksInstalled) return true;
    // 正式展开路径：旧酒馆 registerMacro 无法处理 {{name::args}}，必须在提示词组装后自行替换。
    // dryRun 也要展开，否则提示词查看器 / token 预览仍是原文。
    const onPayload = (data) => {
      try {
        if (!acuMacroHandlers) acuMacroHandlers = createAcuMacroHandlers();
        expandAcuMacrosInPromptPayload(data, acuMacroHandlers);
      } catch (err) {
        try { log.warn('[AcuData] 提示词宏展开失败：', err); } catch (_) {}
      }
    };
    const hooks = [
      bindDirectSillyEvent('GENERATE_AFTER_COMBINE_PROMPTS', onPayload),
      bindDirectSillyEvent('GENERATE_AFTER_DATA', onPayload),
      bindDirectSillyEvent('CHAT_COMPLETION_PROMPT_READY', onPayload),
    ].filter(Boolean);
    if (!hooks.length) return false;
    for (const h of hooks) acuMacroPromptHookOffs.push(h);
    acuMacroPromptHooksInstalled = true;
    return true;
  }

  function tryRegisterAcuMacrosWithHost(handlers) {
    // 可选增强：新宏引擎开启时提供自动补全；展开不依赖它。
    const ctx = getMacroHostContext();
    const macrosApi = ctx && ctx.macros;
    if (!macrosApi || typeof macrosApi.register !== 'function') return false;
    const wrapHandler = (fn) => (execCtx) => {
      const unnamed = Array.isArray(execCtx && execCtx.unnamedArgs) ? execCtx.unnamedArgs.slice() : [];
      if (Array.isArray(execCtx && execCtx.list)) unnamed.push(...execCtx.list);
      return fn({
        unnamedArgs: unnamed,
        namedArgs: (execCtx && execCtx.namedArgs && typeof execCtx.namedArgs === 'object') ? execCtx.namedArgs : {},
      });
    };
    const specs = [
      { name: 'acu_view', fn: handlers.acu_view, description: '读取异步助手命名数据视图', idArg: 'id', idDesc: '数据视图 id' },
      { name: 'acu_field', fn: handlers.acu_field, description: '读取异步助手单元字段', idArg: 'path', idDesc: '单元字段路径，如 unitId.field' },
      { name: 'acu_unit', fn: handlers.acu_unit, description: '读取异步助手单元字段包', idArg: 'id', idDesc: '单元 id' },
      { name: 'acu_content', fn: handlers.acu_content, description: '读取异步助手单元自然语言内容', idArg: 'id', idDesc: '单元 id' },
    ];
    let any = false;
    for (const spec of specs) {
      try {
        const def = macrosApi.register(spec.name, {
          description: spec.description,
          category: (macrosApi.category && macrosApi.category.UTILITY) || 'utility',
          unnamedArgs: [{ name: spec.idArg, description: spec.idDesc }],
          list: { min: 0 },
          strictArgs: false,
          displayOverride: `{{${spec.name}::${spec.idArg}}}`,
          exampleUsage: [`{{${spec.name}::example}}`],
          handler: wrapHandler(spec.fn),
        });
        if (def) any = true;
      } catch (_) {}
    }
    return any;
  }

  function installAcuDataMacros() {
    acuMacroHandlers = createAcuMacroHandlers();
    const hooked = installAcuMacroPromptHooks();
    if (!acuMacrosHostRegistered) {
      try { acuMacrosHostRegistered = !!tryRegisterAcuMacrosWithHost(acuMacroHandlers); } catch (_) {}
    }
    const api = createRuntimeAcuDataApi();
    try { api.expandMacros = expandAcuMacrosNow; } catch (_) {}
    for (const w of getAcuStageWindows()) {
      try {
        if (w && w.AcuData) w.AcuData.expandMacros = expandAcuMacrosNow;
      } catch (_) {}
    }
    acuDataMacrosInstalled = hooked;
    if (!hooked) {
      try { log.warn('[AcuData] 提示词宏事件钩子未挂上：暂不可展开 {{acu_view::…}}'); } catch (_) {}
    }
    return hooked;
  }

  function installAcuDataBridge() {
    const api = createRuntimeAcuDataApi();
    for (const w of getAcuStageWindows()) { try { w.AcuData = api; } catch (_) {} }
    try { if (typeof initializeGlobal === 'function') initializeGlobal('AcuData', api); } catch (_) {}
    installAcuDataMacros();
    return api;
  }
  // 库表 / 世界书绑定的落盘目标：只认角色卡主世界书。
  // 条目页 selectedBook / enabledEntries 只给副 API 看资料，绝不作为写入目标。
  let _dbPrimaryBook = '';
  function getSelectedDbBookName() {
    return String(_dbPrimaryBook || '').trim();
  }
  async function resolveDbBookName() {
    try {
      _dbPrimaryBook = String(await wbGetCharPrimaryBook() || '').trim();
    } catch (_) {
      _dbPrimaryBook = '';
    }
    return _dbPrimaryBook;
  }
  function getDbBookName() { return getSelectedDbBookName(); }
  const DEBUG_EMPTY_TEXT = '（暂无记录）';
  const debugState = {
    lastCount: null,
    lastReview: null,
    lastAppend: null,
    nextOutputPreview: null,
    manualRun: null,
    directEvents: null,
  };
  function traceLiveReview(...args) {
    log.debug('[live-review]', ...args);
  }

  function nowDebugTime() {
    try { return new Date().toLocaleString(); }
    catch (_) { return String(Date.now()); }
  }

  function compactDebugText(text, max = 1200) {
    const s = String(text == null ? '' : text);
    return s.length > max ? s.slice(0, max) + `\n…（已截断，原长 ${s.length} 字符）` : s;
  }

  function setDebugState(partial = {}) {
    Object.assign(debugState, partial);
    requestDebugRender();
  }

  // 遗留兼容：installLiveReviewStateBridge 现在只是 installAcuStageBridge 的别名
  // __acuLiveReviewGetState__ 已废弃，实时面板状态统一走 AcuStage.get(workerId)
  function installLiveReviewStateBridge() {
    installAcuStageBridge();
  }

  function getAcuStageWindows() {
    const wins = [];
    try { wins.push(window); } catch (_) {}
    try { if (window.parent && !wins.includes(window.parent)) wins.push(window.parent); } catch (_) {}
    try { if (window.top && !wins.includes(window.top)) wins.push(window.top); } catch (_) {}
    try {
      const { win } = getCore();
      if (win && !wins.includes(win)) wins.push(win);
    } catch (_) {}
    return wins.filter(Boolean);
  }

  function emitAcuStageEvent(payload) {
    try {
      if (typeof eventEmit === 'function') eventEmit(ACU_STAGE_EVENT_FIELD_UPDATED, payload);
    } catch (_) {}
    for (const w of getAcuStageWindows()) {
      try {
        if (w && typeof w.dispatchEvent === 'function' && typeof w.CustomEvent === 'function') {
          w.dispatchEvent(new w.CustomEvent(ACU_STAGE_EVENT_FIELD_UPDATED, { detail: payload }));
        }
      } catch (_) {}
    }
  }

  // AcuStage 写原语：把文本写进某条消息正文（覆盖/追加），复用与 assistant_end 同一条写回链路。
  // 语义无关——只搬字符串，不认识字段含义；供用户自制 HTML（如正文里的按钮）经桥回调。
  // mode: 'overwrite' 覆盖 | 'append' 末尾追加。覆盖时把原文存进 rec.extra.acu_original_mes 兜底（可恢复）。
  async function writeMessageText(mesId, text, mode) {
    try {
      // mesId 守卫：页面侧 closest('.mes').getAttribute('mesid') 在没找到时返回 null/'';
      // 不设守卫则 Number(null)===0 会静默写到第 0 楼，必须拒绝。
      if (mesId === null || mesId === undefined || mesId === '') {
        log.warn('[AcuStage.message] mesId 非法（null/空），写入跳过', { mesId });
        return false;
      }
      const target = resolveChatTarget(mesId);
      if (!target || !target.record) { log.warn('[AcuStage.message] 找不到目标楼层', { mesId }); return false; }
      const rec = target.record;
      const original = String(getRecordText(rec) || '');
      const incoming = String(text == null ? '' : text);
      const nextText = mode === 'append' ? (original ? `${original}\n${incoming}` : incoming) : incoming;
      if (nextText === original) return true; // 幂等：无变化直接成功
      if (mode === 'overwrite') {
        try {
          if (!rec.extra || typeof rec.extra !== 'object') rec.extra = {};
          if (rec.extra.acu_original_mes === undefined) rec.extra.acu_original_mes = original;
        } catch (_) {}
      }
      applyRecordText(rec, nextText);
      emitMessageUpdated(target.index);
      try {
        const io = getChatPersistenceFns(target.context);
        if (io && io.saveChat) await io.saveChat();
      } catch (e) { log.warn('[AcuStage.message] 存盘失败：', e); }
      return true;
    } catch (e) { log.warn('[AcuStage.message] 写入失败：', e); return false; }
  }

  function createAcuStageApi() {
    return {
      events: { FIELD_UPDATED: ACU_STAGE_EVENT_FIELD_UPDATED },
      publish(workerId, fields = {}, status = 'done', meta = {}) {
        const id = String(workerId || '').trim();
        if (!id) return null;
        const prev = acuStageStore.get(id) || {};
        const nextFields = Object.assign({}, prev.fields || {}, fields && typeof fields === 'object' ? fields : {});
        const next = {
          workerId: id,
          fields: nextFields,
          contentText: meta.contentText !== undefined ? String(meta.contentText || '') : String(prev.contentText || ''),
          responseMode: meta.responseMode || prev.responseMode || 'json',
          rawText: meta.rawText !== undefined ? String(meta.rawText || '') : String(prev.rawText || ''),
          valid: meta.valid !== undefined ? meta.valid === true : prev.valid !== false,
          errors: Array.isArray(meta.errors) ? structuredCloneSafe(meta.errors) : (prev.errors || []),
          status: String(status || prev.status || 'done'),
          round: meta.round !== undefined ? meta.round : prev.round,
          messageId: meta.messageId !== undefined ? meta.messageId : prev.messageId,
          updatedAt: Date.now(),
        };
        acuStageStore.set(id, next);
        emitAcuStageEvent({ workerId: id, fields: nextFields, contentText: next.contentText, responseMode: next.responseMode, valid: next.valid, errors: next.errors, status: next.status, round: next.round, messageId: next.messageId, updatedAt: next.updatedAt });
        return next;
      },
      get(workerId) {
        const id = String(workerId || '').trim();
        return id ? (acuStageStore.get(id) || null) : null;
      },
      getField(path) {
        const parts = String(path || '').split('.').map(s => s.trim()).filter(Boolean);
        if (parts.length < 2) return undefined;
        const state = acuStageStore.get(parts.shift());
        let cur = state && state.fields;
        for (const part of parts) {
          if (cur == null || typeof cur !== 'object') return undefined;
          cur = cur[part];
        }
        return cur;
      },
      list() {
        return Array.from(acuStageStore.keys());
      },
      getContent(workerId) {
        const state = acuStageStore.get(String(workerId || '').trim());
        return state ? String(state.contentText || '') : '';
      },
      all() {
        const out = {};
        for (const [id, state] of acuStageStore.entries()) {
          out[id] = { fields: Object.assign({}, state && state.fields), status: state && state.status, round: state && state.round, updatedAt: state && state.updatedAt };
        }
        return out;
      },
      // Tier 2 只读查表 API（unit-field-store Req 10）：读 runtime 注入的当前库快照。
      // 全部只读、不暴露写库方法；查不存在的表/行返回空（[] / undefined），不抛。
      db: {
        select(tableName, where) {
          try { return dbSelectRows(getAcuDb(), tableName, { where }); } catch (_) { return []; }
        },
        get(tableName, primaryKey) {
          try { return dbGetRow(getAcuDb(), tableName, primaryKey); } catch (_) { return undefined; }
        },
        tables() {
          try { return dbListTables(getAcuDb()); } catch (_) { return []; }
        },
      },
      // 写原语（unit-field-store 后续：桥动作 API）：语义无关的机械动词，供用户自制 HTML 回调。
      // get 只读取；set 覆盖；append 末尾追加。三者皆按 mesId 定位（页面侧用 closest('.mes') 取楼号）。
      // 返回 Promise（set/append 内部 await saveChat 持久化）。
      message: {
        get(mesId) {
          try {
            const target = resolveChatTarget(mesId);
            return target && target.record ? getRecordText(target.record) : '';
          } catch (_) { return ''; }
        },
        set(mesId, text) { return writeMessageText(mesId, text, 'overwrite'); },
        append(mesId, text) { return writeMessageText(mesId, text, 'append'); },
      },
    };
  }

  function installAcuStageBridge() {
    if (!acuStageApi) acuStageApi = createAcuStageApi();
    for (const w of getAcuStageWindows()) {
      try { w.AcuStage = acuStageApi; } catch (_) {}
    }
    try {
      if (typeof initializeGlobal === 'function') initializeGlobal('AcuStage', acuStageApi);
    } catch (_) {}
    try { installAcuDataBridge(); } catch (_) {}
    return acuStageApi;
  }

  function unmountAcuStageBridge() {
    for (const w of getAcuStageWindows()) {
      try { if (w.AcuStage === acuStageApi) delete w.AcuStage; } catch (_) { try { if (w.AcuStage === acuStageApi) w.AcuStage = undefined; } catch (e) {} }
    }
    acuStageStore.clear();
    acuStageApi = null;
    for (const w of getAcuStageWindows()) { try { if (w.AcuData === acuDataApi) delete w.AcuData; } catch (_) {} }
    acuDataApi = null;
    uninstallAcuMacroPromptHooks();
    acuMacroHandlers = null;
    acuMacrosHostRegistered = false;
    acuDataMacrosInstalled = false;
  }

  function publishWorkerFields(workerId, fields, status = 'done', meta = {}) {
    const api = installAcuStageBridge();
    return api && api.publish ? api.publish(workerId, fields, status, meta) : null;
  }

  function readMessageVariables(record) {
    if (!record || typeof record !== 'object') return {};
    if (!record.variables || typeof record.variables !== 'object') record.variables = {};
    return record.variables;
  }

  async function persistStage(messageId, workerId, fields, status = 'done', meta = {}) {
    const id = String(workerId || '').trim();
    if (!id) return false;
    try {
      const target = resolveChatTarget(Number(messageId));
      const rec = target && target.record;
      if (!rec) return false;
      const vars = readMessageVariables(rec);
      const stage = vars[STAGE_PERSIST_KEY] && typeof vars[STAGE_PERSIST_KEY] === 'object'
        ? vars[STAGE_PERSIST_KEY]
        : { round: Number(messageId), workers: {} };
      if (!stage.workers || typeof stage.workers !== 'object') stage.workers = {};
      stage.round = Number(messageId);
      stage.workers[id] = {
        fields: fields && typeof fields === 'object' ? fields : {},
        contentText: String(meta.contentText || ''), responseMode: meta.responseMode || 'json', rawText: String(meta.rawText || ''),
        valid: meta.valid !== false, errors: Array.isArray(meta.errors) ? structuredCloneSafe(meta.errors) : [],
        status: String(status || 'done'), updatedAt: Date.now(),
      };
      vars[STAGE_PERSIST_KEY] = stage;
      const io = getChatPersistenceFns(target.context);
      if (io.saveChat) await io.saveChat();
      return true;
    } catch (e) {
      log.warn('AcuStage 楼层变量持久化失败：', e);
      return false;
    }
  }

  function readStage(messageId) {
    try {
      const target = resolveChatTarget(Number(messageId));
      const rec = target && target.record;
      const vars = rec && rec.variables;
      return vars && vars[STAGE_PERSIST_KEY] || null;
    } catch (_) {
      return null;
    }
  }

  function cleanupStageVars(currentFloor, keepFloors) {
    const current = Math.max(0, Number(currentFloor) || 0);
    const rawKeep = Number(keepFloors);
    const keep = Math.max(0, Number.isFinite(rawKeep) ? rawKeep : 50);
    const minKeep = Math.max(0, current - keep);
    const removed = [];
    try {
      const context = getStContext();
      const chat = context && Array.isArray(context.chat) ? context.chat : [];
      for (let i = 0; i < chat.length; i++) {
        if (i >= minKeep) continue;
        const rec = chat[i];
        if (rec && rec.variables && Object.prototype.hasOwnProperty.call(rec.variables, STAGE_PERSIST_KEY)) {
          delete rec.variables[STAGE_PERSIST_KEY];
          removed.push(i);
        }
      }
      if (removed.length) {
        const io = getChatPersistenceFns(context);
        if (io.saveChat) io.saveChat();
      }
    } catch (e) {
      log.warn('AcuStage 历史变量清理失败：', e);
    }
    return removed;
  }

  function setLiveReviewState(reviewId, patch = {}) {
    const id = String(reviewId || '').trim();
    if (!id) return;
    const prev = liveReviewStateStore.get(id) || {};
    const next = {
      mode: patch.mode !== undefined ? patch.mode : prev.mode || 'live',
      state: patch.state !== undefined ? patch.state : prev.state || '等待中',
      phase: patch.phase !== undefined ? patch.phase : prev.phase || '等待 Agent 接管',
      model: patch.model !== undefined ? patch.model : (prev.model || ''),
      content: patch.content !== undefined ? patch.content : prev.content || '正在准备后台审核…',
      finalText: patch.finalText !== undefined ? patch.finalText : prev.finalText || '',
      updatedAt: Date.now(),
    };
    liveReviewStateStore.set(id, next);
    traceLiveReview('state:set', {
      reviewId: id,
      mode: next.mode,
      state: next.state,
      phase: next.phase,
      contentLength: String(next.content || '').length,
      finalTextLength: String(next.finalText || '').length,
    });
  }

  function invalidate(reason) {
    if (rt.pending || rt.pendingRules || rt.readyAppend || (rt.readyAppendQueue && rt.readyAppendQueue.length) || collector.tasks.length) log.debug('暂存作废：', reason);
    if (rt.preflight && rt.preflight.abortController) {
      try { rt.preflight.abortController.abort(reason || 'invalidate'); } catch (_) {}
    }
    rt.pending = null;
    rt.pendingRules = null;
    rt.readyAppend = null;
    rt.readyAppendQueue = [];
    rt.preflight = null;
    if (rt.preflightCandidates && typeof rt.preflightCandidates.clear === 'function') rt.preflightCandidates.clear();
    rt.preflightObservedChatLength = getCurrentChatLength();
    collector.invalidate();
    rt.token++;
  }

  function hasPendingAppendState() {
    return !!(rt.pending || rt.readyAppend || (rt.readyAppendQueue && rt.readyAppendQueue.length) || rt.pendingRules || collector.hasPending(rt.token) || collector.hasReady(rt.token));
  }

  function getReadyAppendQueueLength() {
    return collector.readyCount(rt.token) || (Array.isArray(rt.readyAppendQueue) ? rt.readyAppendQueue.length : (rt.readyAppend ? 1 : 0));
  }

  // Tier 1/Tier 2 写落点分派（unit-field-store Req 11）：把某单元产出经 output-sink 写入
  //   世界书条目 / 数据库表。读源恒为 Tier 0 KV 字段（由 sourceUnitId 引用）；条件门控与落点无关。
  //   异步 fire-and-forget：失败只告警，绝不阻断当轮注入路径或彼此（design Error Handling）。
  function buildSinkEnv(dbBook) {
    return {
      readFields: (unitId) => {
        const st = acuStageStore.get(String(unitId || '').trim());
        return st && st.fields ? st.fields : {};
      },
      readContent: (unitId) => {
        const st = acuStageStore.get(String(unitId || '').trim());
        return st ? String(st.contentText || '') : '';
      },
      enqueueDbCommit,
      conditionPass: outputConditionPass,
      renderTemplate: renderOutputTemplate,
      upsertEntry: wbUpsertEntry,
      appendToEntry: wbAppendToEntry,
      getDatabase: getAcuDb,
      setDatabase: setAcuDb,
      saveDatabase: async (_book, db, opts = {}) => persistWorkingSnapshot(db, opts),
      dbBookName: String(dbBook || ''),
      getChatId: getActiveChatId,
      getTableDefinitions: () => getSchemeTableDefinitions(getScheme()),
    };
  }

  async function loadWorkingSnapshotNow(options = {}) {
    const book = await resolveDbBookName();
    const chatId = getActiveChatId();
    const key = currentDbLoadKey(book, chatId);
    const defs = getSchemeTableDefinitions(getScheme());
    const reason = options.reason || (acuDbLoadedKey && acuDbLoadedKey !== key ? 'chat-changed' : 'refresh');
    const messages = Array.isArray(options.messages) ? options.messages : getChatMessagesSnapshot();
    try {
      const isolated = await applyChatIsolationToWorldbook({
        bookName: book,
        chatId,
        metadata: getChatMetadataSnapshot(),
        messages,
        waitForMessages: reason === 'chat-changed' && chatChangedReloadTries < 4,
        tableDefinitions: defs,
        reason,
        writeChatFloor: async (chatDb, meta) => writeLatestChatFloorCheckpoint(chatDb, meta),
        writeChatMetadata: async (nextMeta) => writeChatMetadataSnapshot(nextMeta),
      });
      if (isolated && isolated.reason === 'messages-not-ready') {
        setAcuDb(createDatabase());
        acuDbLoadedKey = '';
        scheduleChatChangedReload();
        return acuDbSnapshot;
      }
      chatChangedReloadTries = 0;
      setAcuDb(isolated && isolated.database || createDatabase());
    } catch (e) {
      log.warn('[Tier2] 装载数据库失败：', e);
      setAcuDb(createDatabase());
    }
    acuDbLoadedKey = currentDbLoadKey(book, getActiveChatId());
    loadDbUndoFromMetadata(getActiveChatId());
    Promise.resolve()
      .then(() => syncWorldbookBindingKeys({ tables: [], source: 'db-loaded' }))
      .catch(err => log.warn('[worldbookBindings] 装载后同步失败：', err));
    return acuDbSnapshot;
  }

  function scheduleChatChangedReload() {
    if (chatChangedReloadTries >= 4) return;
    chatChangedReloadTries += 1;
    const delay = chatChangedReloadTries === 1 ? 350 : 900;
    try { clearTimeout(chatChangedReloadTimer); } catch (_) {}
    chatChangedReloadTimer = setTimeout(() => {
      enqueueDbCommit(async () => {
        acuDbLoadedKey = '';
        await loadWorkingSnapshotNow({ reason: 'chat-changed' });
        if (acuDbLoadedKey) notifyAcuDataChanged({ source: 'chat-changed', tables: [] });
      }).catch(err => log.warn('[Tier2] 换聊天后延迟重载数据库失败：', err));
    }, delay);
  }

  function reloadWorkingSnapshotFromFloors(source, options = {}) {
    const reason = source === 'message-swiped' ? 'checkout-swipe' : 'checkout-delete';
    enqueueDbCommit(async () => {
      await loadWorkingSnapshotNow({ reason, messages: options.messages });
      notifyAcuDataChanged({ source: source || 'floor-realign', tables: [] });
    }).catch(err => log.warn('[Tier2] 按楼层重载数据库失败：', err));
  }

  function currentFloorHasSwipeCheckpoint() {
    const chat = getChatMessagesSnapshot();
    const last = chat.length ? chat[chat.length - 1] : null;
    return !!(last && readMessageChatCheckpoint(last).found);
  }

  function markSameFloorAutoRerun(reason) {
    rt.autoRerunSameFloor = true;
    log.debug('同楼层将重跑 auto：', reason);
  }

  function rollbackRegeneratingFloor() {
    const chat = getChatMessagesSnapshot();
    const prior = chat.length > 1 ? chat.slice(0, -1) : [];
    reloadWorkingSnapshotFromFloors('message-deleted', { messages: prior });
  }

  async function ensureDbLoaded(options = {}) {
    const force = options.force === true;
    const book = await resolveDbBookName();
    const key = currentDbLoadKey(book, getActiveChatId());
    const reason = options.reason || (acuDbLoadedKey && acuDbLoadedKey !== key ? 'chat-changed' : 'refresh');
    if (!force && !options.immediate && acuDbLoadedKey === key) return acuDbSnapshot;
    const load = () => loadWorkingSnapshotNow({ reason });
    if (options.immediate === true) return load();
    return enqueueDbCommit(load);
  }

  // 业务库读写世界书活库；楼层 extra / metadata 只作当前尖端备份。
  async function persistAcuDb(db, change = {}) {
    const run = async () => {
      const next = normalizeDatabase(db);
      try {
        const ok = await persistWorkingSnapshot(next);
        if (ok) {
          setAcuDb(next);
          acuDbLoadedKey = currentDbLoadKey(await resolveDbBookName(), getActiveChatId());
          notifyAcuDataChanged(Object.assign({ source: 'database-ui' }, change));
        }
        return ok;
      } catch (e) {
        log.warn('[Tier2] 回写数据库失败：', e);
        return false;
      }
    };
    return enqueueDbCommit(run);
  }

  // patch 落点的「add 必须给全哪些键」跟着单元声明的业务字段树走，而不是在写入配置里另抄一份。
  // 只在派发时贴上，不写回配置，免得单元改字段后留一份对不上的旧清单。
  function withDerivedRequiredKeys(module, unitId) {
    const target = module && module.dbTarget;
    if (!target || target.rowMode !== 'patch') return module;
    const unit = getUnitById(unitId);
    const fields = unit && unit.impl && unit.impl.sub && unit.impl.sub.format && unit.impl.sub.format.fields;
    const derived = requiredKeysFromFields(fields, target.patchTables);
    if (!Object.keys(derived).length) return module;
    const patchTables = { ...(target.patchTables || {}) };
    for (const root of Object.keys(derived)) {
      const spec = patchTables[root];
      if (!spec) continue;
      patchTables[root] = typeof spec === 'string'
        ? { table: spec, requiredKeys: derived[root] }
        : { ...spec, requiredKeys: derived[root] };
    }
    return { ...module, dbTarget: { ...target, patchTables } };
  }

  function scheduleSinkOutputs(unitId) {
    const id = String(unitId || '').trim();
    if (!id) return Promise.resolve([]);
    return Promise.resolve()
      .then(() => dispatchSinkOutputs(id))
      .catch(e => {
        log.warn('[落点分派] 调度失败：', e);
        return [];
      });
  }

  async function dispatchSinkOutputs(unitId) {
    const id = String(unitId || '').trim();
    if (!id || !(CONFIG.review && CONFIG.review.enabled)) return [];
    const sinks = getDataWrites().filter(module => module && module.enabled !== false
      && (module.placement === 'worldbook_entry' || module.placement === 'db_table')
      && String(module.sourceUnitId || '').trim() === id);
    if (!sinks.length) return [];
    const dbModules = sinks.filter(module => module.placement === 'db_table').map(module => withDerivedRequiredKeys(module, id));
    const worldbookModules = sinks.filter(module => module.placement === 'worldbook_entry');
    if (dbModules.length) await ensureDbLoaded();
    const dbBook = dbModules.length ? await resolveDbBookName() : '';
    const env = buildSinkEnv(dbBook);
    const results = [];
    for (const module of worldbookModules) {
      try { results.push(await runOutputModule(module, env)); }
      catch (e) { log.warn(`[sink] output module ${module && module.id} write failed:`, e); results.push({ placement: 'worldbook_entry', ok: false, reason: 'error' }); }
    }
    if (dbModules.length) {
      try {
        const committed = await runDatabaseOutputGroup(dbModules, env);
        results.push(committed);
        if (committed && committed.ok && committed.status === 'committed') {
          notifyAcuDataChanged({
            source: 'unit-output',
            sourceUnitId: id,
            moduleIds: (committed.results || []).map(item => item.moduleId).filter(Boolean),
            rowCount: Number(committed.rowCount) || 0,
            tables: (committed.results || []).filter(item => item.table).map(item => ({ table: item.table, operation: 'upsert' })),
          });
        }
      }
      catch (e) { log.warn('[sink] database output group failed:', e); results.push({ placement: 'db_table', ok: false, reason: 'error' }); }
    }
    return results;
  }

  function enqueueReadyAppend(record) {
    if (!record || !record.result || record.result.valid === false) return;
    // 写落点分派（恰好一次/单元产出）：auto/delegated 两条产出路径都经此处入队。
    scheduleSinkOutputs(record.result.unitId || record.result.workerId || record.specialistId);
    const taskId = record.id || `${SCRIPT_ID}_legacy_ready_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    collector.add({
      id: taskId,
      token: record.token,
      basisMsgId: record.basisMsgId,
      kind: record.kind || 'reviewer',
      specialistId: record.specialistId || '',
      order: Number.isFinite(Number(record.order)) ? Number(record.order) : 0,
      createdAt: record.createdAt || Date.now(),
    });
    collector.settle(taskId, { result: record.result });
    if (!Array.isArray(rt.readyAppendQueue)) rt.readyAppendQueue = [];
    const token = record.token;
    const basisMsgId = record.basisMsgId;
    const exists = rt.readyAppendQueue.some(item =>
      item && item.result === record.result
      || (item && token != null && item.token === token && item.basisMsgId === basisMsgId)
    );
    if (!exists) rt.readyAppendQueue.push(record);
    rt.readyAppend = rt.readyAppendQueue[0] || record;
    setDebugState({
      lastAppend: Object.assign({}, debugState.lastAppend || {}, {
        at: nowDebugTime(),
        phase: '副API结果已缓存',
        pending: hasPendingAppendState(),
        ready: !!rt.readyAppend,
        readyQueueLength: getReadyAppendQueueLength(),
        pendingRules: !!rt.pendingRules,
        waitOutcome: 'ready',
        waitReason: '',
        waitError: '',
        result: record.result,
        appendBlocks: [],
        suffix: '',
      }),
    });
  }

  function getReadyAppendSource() {
    const ready = collector.collectReady(rt.token);
    if (ready.length) {
      const first = ready[0];
      rt.readyAppend = { token: first.token, basisMsgId: first.basisMsgId, result: first.result, taskId: first.id };
      return rt.readyAppend;
    }
    if (Array.isArray(rt.readyAppendQueue) && rt.readyAppendQueue.length) {
      rt.readyAppend = rt.readyAppendQueue[0];
      return rt.readyAppendQueue[0];
    }
    return rt.readyAppend && rt.readyAppend.result ? rt.readyAppend : null;
  }

  function consumeBuiltAppendState(built) {
    if (!built) return;
    if (built.usedRules) rt.pendingRules = null;
    if (Array.isArray(built.consumedTaskIds) && built.consumedTaskIds.length) collector.consume(built.consumedTaskIds);
    if (built.usedReady && built.readySource) {
      if (Array.isArray(rt.readyAppendQueue)) {
        rt.readyAppendQueue = rt.readyAppendQueue.filter(item => item !== built.readySource);
      }
      if (rt.readyAppend === built.readySource) rt.readyAppend = null;
      rt.readyAppend = getReadyAppendSource();
    }
    if (built.usedPending && (!built.pendingSource || rt.pending === built.pendingSource)) rt.pending = null;
    if (!built.usedReady && built.result && rt.readyAppend && rt.readyAppend.result === built.result) rt.readyAppend = null;
    if (!built.usedPending && built.result && rt.pending && rt.pending.result === built.result) rt.pending = null;
  }

  function isStoppedGenerationError(error) {
    const msg = String(error && error.message || error || '');
    return error && (error.name === 'AbortError' || error.name === 'WaiterTimeoutError')
      || /aborted|已停止|stopped|cancelled|canceled|timed out|timeout|超时/i.test(msg)
      || /生成\s*ID\s*['"][^'"]+['"]\s*已停止/.test(msg);
  }

  function getWaiterTimeoutMs() {
    const n = Number(CONFIG.review && CONFIG.review.waiterTimeoutMs);
    return Number.isFinite(n) && n > 0 ? n : 120000;
  }

  function getAppendWaitTimeoutMs() {
    const n = Number(CONFIG.review && CONFIG.review.appendWaitTimeoutMs);
    return Number.isFinite(n) && n > 0 ? n : 8000;
  }

  function getStreamIdleFinalizeMs() {
    const n = Number(CONFIG.review && CONFIG.review.streamIdleFinalizeMs);
    return Number.isFinite(n) && n > 0 ? n : 8000;
  }

  function isPreflightEnabled() {
    // 前置由「是否存在启用的 self pre 单元，或存在 pre 管家」自动推导，不再依赖独立总开关（单元模型一致性）。
    if (!CONFIG.enabled) return false;
    if (selectPreUnits().length) return true;
    return !!getStewards().pre;
  }

  function getPreflightTimeoutMs() {
    const n = Number(CONFIG.preflight && CONFIG.preflight.timeoutMs);
    return Number.isFinite(n) && n > 0 ? n : getWaiterTimeoutMs();
  }

  function makeAbortPromise(signal, message = 'preflight aborted') {
    if (!signal) return new Promise(() => {});
    if (signal.aborted) return Promise.reject(createTimeoutError(message, 'AbortError'));
    return new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(createTimeoutError(message, 'AbortError')), { once: true });
    });
  }

  function throwIfSignalAborted(signal, message = 'generation aborted') {
    if (signal && signal.aborted) throw createTimeoutError(message, 'AbortError');
  }

  function createTimeoutError(message, code) {
    const error = new Error(message);
    error.name = code || 'TimeoutError';
    return error;
  }

  function withTimeout(promise, timeoutMs) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
    let timer = null;
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(createTimeoutError(`Secondary API request timed out after ${timeoutMs}ms`, 'WaiterTimeoutError'));
      }, timeoutMs);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => {
      if (timer !== null) clearTimeout(timer);
    });
  }

  // auto 单元运行 + 实时面板 + 暂存追加（基于 runUnit，框架对字段名零认知）。
  async function runAutoUnit(options = {}) {
    const liveReview = options.liveReview || null;
    const runToken = Number.isFinite(Number(options.token)) ? Number(options.token) : null;
    const unit = options.worker || options.unit || null;
    const debugKey = options.debugKey || 'lastReview';
    const silentNotify = options.silentNotify === true;
    const setReviewDebug = (patch, replace = false) => {
      setDebugState({ [debugKey]: replace ? patch : Object.assign({}, debugState[debugKey] || {}, patch) });
    };
    if (!unit) return null;
    const context = typeof options.context === 'string' ? options.context : buildRecentContext(unit.impl && unit.impl.sub && unit.impl.sub.contextTurns);
    setReviewDebug({
      at: nowDebugTime(),
      phase: '准备请求',
      liveReviewId: liveReview && liveReview.reviewId || '',
      messageId: liveReview && liveReview.messageId,
      token: runToken,
      workerId: unit.id || '',
      workerName: unit.name || '',
      raw: '', parsed: null, result: null, error: '',
    }, true);
    if (!context.trim()) {
      setReviewDebug({ at: nowDebugTime(), phase: '跳过', error: '没有可发送给副 API 的最近正文' });
      if (liveReview && liveReview.reviewId) {
        updateLiveReviewPanel(liveReview.reviewId, {
          state: 'Skipped', phase: 'No context available',
          model: CONFIG.api && CONFIG.api.model,
          content: '没有可发送给副 API 的最近正文，本轮未启动后台单元。', finalText: '',
        });
      }
      return null;
    }
    rt.isRunning = true;
    if (liveReview && liveReview.reviewId) {
      updateLiveReviewPanel(liveReview.reviewId, {
        state: 'Running', phase: '副 API 运行中',
        model: CONFIG.api && CONFIG.api.model,
        content: '副 API 正在读正文…', finalText: '',
      });
    }
    const unitLabel = String(unit.name || unit.id || '后台单元').trim() || '后台单元';
    if (!silentNotify) notify('info', `开始调用「${unitLabel}」…`);
    try {
      throwIfSignalAborted(options.signal, 'preflight aborted');
      const unitResult = await runUnit(unit, { context, signal: options.signal, messageId: liveReview && liveReview.messageId }, runToken);
      if (!unitResult || unitResult.valid === false) {
        const rawText = unitResult && (unitResult.rawText || unitResult.rawSource) || '';
        setReviewDebug({
          at: nowDebugTime(),
          phase: '失败',
          raw: rawText,
          rawText,
          rawLength: String(rawText).length,
          parsed: null,
          result: unitResult || null,
          error: unitResult && unitResult.errors && unitResult.errors.length
            ? formatUnitResponseErrors(unitResult.errors)
            : '副 API 未返回有效结果',
        });
        if (!silentNotify) notify('error', `「${unitLabel}」调用失败`);
        if (liveReview && liveReview.reviewId) {
          updateLiveReviewPanel(liveReview.reviewId, {
            state: 'Failed', phase: '副 API 未返回',
            model: CONFIG.api && CONFIG.api.model,
            content: rawText
              ? `本轮副 API 返回无法通过校验。\n\n${compactDebugText(rawText, 1800)}`
              : '本轮副 API 未返回有效结果。',
            finalText: '',
          });
        }
        return null;
      }
      const result = {
        workerId: unit.id,
        unitId: unit.id,
        fields: unitResult.fields,
        contentText: unitResult.contentText || '',
        responseMode: unitResult.responseMode || 'json',
        rawText: unitResult.rawText || '',
        valid: unitResult.valid !== false,
        errors: unitResult.errors || [],
        raw: unitResult.rawText || unitResult.fields,
        liveReviewId: liveReview && liveReview.reviewId || '',
      };
      if (options.enqueue !== false) {
        enqueueReadyAppend({
          token: runToken,
          basisMsgId: liveReview && liveReview.messageId,
          kind: 'auto_worker',
          order: 0,
          result,
          createdAt: Date.now(),
        });
      } else {
        // 聊天注入仍等下一轮；库/世界书落点立刻写，橱窗才能跟上自动更新。
        await scheduleSinkOutputs(unit.id);
      }
      setReviewDebug({
        at: nowDebugTime(),
        phase: '解析完成',
        raw: unitResult.rawText || unitResult.rawSource || '',
        rawText: unitResult.rawText || '',
        rawLength: String(unitResult.rawText || '').length,
        parsed: unitResult.fields,
        result,
        error: '',
      });
      if (!silentNotify) notify('success', `「${unitLabel}」调用完成`);
      if (liveReview && liveReview.reviewId) {
        const panelPreview = buildOutputModulePreview(result, '', { mode: 'panel' });
        const finalStatusText = panelPreview.livePanel || '单元产出已准备好，将随下一轮用户输入追加。';
        updateLiveReviewPanel(liveReview.reviewId, {
          state: '已暂存', phase: '等待输出模块写入',
          model: CONFIG.api && CONFIG.api.model,
          content: finalStatusText, finalText: finalStatusText,
        });
        await persistLiveReviewShell(liveReview.messageId, liveReview.reviewId, 'note', finalStatusText);
        completedLiveReviews.add(liveReview.reviewId);
        liveReviewPatchVersions.delete(liveReview.reviewId);
      }
      return result;
    } catch (e) {
      log.warn('后台单元运行失败：', e);
      setReviewDebug({ at: nowDebugTime(), phase: '失败', error: e && e.stack || e && e.message || String(e) });
      if (!silentNotify) notify('error', `「${unitLabel}」调用失败`);
      if (liveReview && liveReview.reviewId) {
        updateLiveReviewPanel(liveReview.reviewId, {
          state: 'Failed', phase: 'Secondary API request failed',
          model: CONFIG.api && CONFIG.api.model,
          content: e && e.message ? e.message : String(e), finalText: '',
        });
        liveReviewPatchVersions.delete(liveReview.reviewId);
      }
      return null;
    } finally {
      rt.isRunning = false;
    }
  }


  function appendPreflightLiveReviewShellToMessage(messageId, reviewId) {
    const target = resolveChatTarget(messageId);
    if (!target || !target.record) return false;
    const original = getRecordText(target.record);
    const shell = buildLiveReviewShell(reviewId, 'live');
    if (original.includes(`<${LIVE_REVIEW_SHELL_TAG} id="${reviewId}"`)) return true;
    const next = original ? `${original}\n\n${shell}` : shell;
    applyRecordText(target.record, next);
    emitMessageUpdated(target.index);
    return true;
  }

  function getCurrentChatLength() {
    try {
      const context = getStContext();
      return context && Array.isArray(context.chat) ? context.chat.length : -1;
    } catch (_) {
      return -1;
    }
  }

  function normalizePreflightMessageId(messageId, options = {}) {
    const raw = (messageId && typeof messageId === 'object')
      ? (messageId.messageId ?? messageId.message_id ?? messageId.mesid ?? messageId.id ?? messageId.index)
      : messageId;
    const numeric = Number(raw);
    if (Number.isInteger(numeric) && numeric >= 0) {
      const target = resolveChatTarget(numeric);
      if (target && Number.isInteger(target.index) && target.index >= 0) return target.index;
      return numeric;
    }
    if (options.allowLatestUserFallback !== true) return null;
    const latest = getLastUserTarget();
    if (latest && Number.isInteger(latest.index) && latest.index >= 0) return latest.index;
    return null;
  }

  function prunePreflightCandidates(now = Date.now()) {
    if (!rt.preflightCandidates || typeof rt.preflightCandidates.forEach !== 'function') return;
    rt.preflightCandidates.forEach((createdAt, key) => {
      if (!Number.isFinite(Number(createdAt)) || now - Number(createdAt) > PREFLIGHT_CANDIDATE_TTL_MS) {
        rt.preflightCandidates.delete(key);
      }
    });
  }

  function markPreflightCandidate(messageId) {
    const currentLength = getCurrentChatLength();
    const previousLength = Number(rt.preflightObservedChatLength);
    rt.preflightObservedChatLength = currentLength;
    const hasNewChatRecord = currentLength > 0 && Number.isFinite(previousLength) && previousLength >= 0 && currentLength > previousLength;
    if (!hasNewChatRecord) {
      log.debug('同步前置跳过候选登记：MESSAGE_SENT 未观察到新增聊天楼层', { messageId, currentLength, previousLength });
      return false;
    }
    const id = normalizePreflightMessageId(messageId, { allowLatestUserFallback: true });
    if (id == null) return false;
    if (id !== currentLength - 1) {
      log.debug('同步前置跳过候选登记：候选不是最新新增楼层', { messageId, id, latestIndex: currentLength - 1 });
      return false;
    }
    const target = resolveChatTarget(id);
    if (!target || !target.record || !isUserRecord(target.record)) {
      log.debug('同步前置跳过候选登记：最新新增楼层不是用户消息', { messageId, id });
      return false;
    }
    prunePreflightCandidates();
    rt.preflightCandidates.set(String(id), Date.now());
    log.debug('同步前置已登记新发送用户楼层候选', { messageId, id });
    return true;
  }

  function consumePreflightCandidate(messageId) {
    const id = normalizePreflightMessageId(messageId);
    if (id == null) return false;
    const key = String(id);
    const createdAt = rt.preflightCandidates && rt.preflightCandidates.get
      ? Number(rt.preflightCandidates.get(key))
      : 0;
    if (!createdAt || Date.now() - createdAt > PREFLIGHT_CANDIDATE_TTL_MS) {
      if (rt.preflightCandidates && typeof rt.preflightCandidates.delete === 'function') rt.preflightCandidates.delete(key);
      return false;
    }
    rt.preflightCandidates.delete(key);
    log.debug('同步前置命中新发送用户楼层候选', { messageId, id });
    return true;
  }

  async function runPreflightBarrier(messageId, options = {}) {
    if (!isPreflightEnabled()) return false;
    if (rt.preflight && rt.preflight.running) return false;
    const targetMessageId = normalizePreflightMessageId(messageId);
    if (targetMessageId == null) return false;
    if (!options.force && !consumePreflightCandidate(targetMessageId)) {
      log.debug('同步前置跳过：USER_MESSAGE_RENDERED 未匹配本轮 MESSAGE_SENT 候选', { messageId });
      return false;
    }
    const target = resolveChatTarget(targetMessageId);
    if (!target || !target.record || !isUserRecord(target.record)) return false;

    const token = ++rt.token;
    const reviewId = `${LIVE_REVIEW_ID_PREFIX}preflight_${targetMessageId}_${Date.now()}`;
    const liveReview = { messageId: targetMessageId, reviewId, createdAt: Date.now() };
    const ac = new AbortController();
    rt.preflight = { running: true, token, messageId: targetMessageId, reviewId, abortController: ac };

    let stopOff = null;
    try {
      appendPreflightLiveReviewShellToMessage(targetMessageId, reviewId);
      liveReviewPatchVersions.set(reviewId, 0);
      updateLiveReviewPanel(reviewId, {
        mode: 'live',
        state: '召回中',
        phase: '同步前置召回启动',
        model: CONFIG.api && CONFIG.api.model,
        content: '正在暂停本轮主 API，先让副 API 解析上下文、召回工具资料并整理参考信息。',
        finalText: '',
      });

      const onStop = () => {
        try { ac.abort('user-stop'); } catch (_) {}
      };
      if (typeof eventOn === 'function' && tavern_events && tavern_events.GENERATION_STOPPED) {
        stopOff = eventOn(tavern_events.GENERATION_STOPPED, onStop);
      } else {
        stopOff = bindDirectSillyEvent('GENERATION_STOPPED', onStop);
      }

      const context = buildPreflightContext(targetMessageId);
      if (!context.trim()) {
        updateLiveReviewPanel(reviewId, {
          mode: 'failed',
          state: '跳过',
          phase: '没有可用上下文',
          content: '本轮没有可发送给副 API 的上下文，已直接放行主 API。',
          finalText: '',
        });
        await persistLiveReviewShell(targetMessageId, reviewId, 'failed', '本轮没有可发送给副 API 的上下文，已直接放行主 API。');
        return false;
      }

      const preflightUnits = selectPreUnits();
      // pre 管家（design 增补 A.4，Req 12.5/12.6）：在前置窗口先决策。
      // syncFetch（pre 受管单元）→ 同步 runUnit 并入本轮结果注入；schedule（auto/order 受管单元）→ 记入待排程，窗口后走异步追加管线。
      const preSteward = getStewards().pre;
      let stewardSyncResults = [];
      let stewardScheduleUnits = [];
      if (preSteward) {
        try {
          const decision = await runSteward(preSteward, { context }, token);
          stewardScheduleUnits = decision.scheduleUnits || [];
          for (const u of (decision.syncFetchUnits || [])) {
            try {
              const r = await runUnit(u, { context, messageId: targetMessageId }, token);
              if (r && r.valid !== false) {
                stewardSyncResults.push(r);
                await scheduleSinkOutputs(u.id);
              }
            } catch (e) { log.warn(`pre 管家同步取数单元 ${u && u.id} 失败：`, e); }
          }
        } catch (e) { log.warn('pre 管家决策失败：', e); }
      }
      const workersToRun = preflightUnits;
      if (!workersToRun.length && !stewardSyncResults.length && !stewardScheduleUnits.length) {
        updateLiveReviewPanel(reviewId, {
          state: '跳过', phase: '无前置单元',
          content: '没有配置前置（pre）单元，已直接放行主 API。', finalText: '',
        });
        await persistLiveReviewShell(targetMessageId, reviewId, 'note', '没有配置前置单元，已直接放行主 API。');
        return false;
      }
      const results = workersToRun.length ? await withTimeout(
        Promise.race([
          Promise.all(workersToRun.map((unit, index) => runAutoUnit({
            liveReview: index === 0 ? liveReview : null,
            token,
            enqueue: false,
            worker: unit,
            context,
            signal: ac.signal,
            debugKey: index === 0 ? 'lastReview' : `lastReview_${unit.id}`,
            silentNotify: true,
          }).catch(error => {
            log.warn(`同步前置单元 ${unit && unit.id || index} 失败：`, error);
            publishWorkerFields(unit && unit.id, {}, 'failed', { messageId: targetMessageId, round: targetMessageId });
            return null;
          }))),
          makeAbortPromise(ac.signal, 'preflight aborted by user'),
        ]),
        getPreflightTimeoutMs(),
      ) : [];
      // 窗口后把 pre 管家的排程激活单元汇入异步追加管线（不阻塞主 AI、不回产出给管家）。
      if (stewardScheduleUnits.length) {
        const plan = stewardScheduleUnits.map(u => ({ unit: u, keyword: u.trigger.keyword || u.id, args: '' }));
        try { dispatchUnitPlan(plan, ++rt.token, targetMessageId, 0); } catch (e) { log.warn('pre 管家排程派发失败：', e); }
      }
      const validResults = (Array.isArray(results) ? results : [results]).filter(Boolean).concat(stewardSyncResults);
      const result = validResults[0] || null;

      if (ac.signal.aborted || !validResults.length) {
        return false;
      }

      const outputPreview = buildOutputModulePreview(validResults, '', { mode: 'preflight' });
      setDebugState({ nextOutputPreview: Object.assign({}, outputPreview, { source: 'preflight' }) });
      const injected = outputPreview.preflightItems && outputPreview.preflightItems.length
        ? applyDepthInjection(outputPreview.preflightItems)
        : false;
      const finalText = [
        outputPreview.livePanel || '副 API 前置召回完成。',
        injected ? '前置召回内容已注入本轮主 API。' : '本轮无可注入的前置召回内容。',
      ].filter(Boolean).join('\n\n');

      updateLiveReviewPanel(reviewId, {
        state: injected ? '已注入' : '已完成',
        phase: '主 API 即将开始创作',
        model: CONFIG.api && CONFIG.api.model,
        content: finalText,
        finalText,
      });
      await persistLiveReviewShell(targetMessageId, reviewId, 'note', finalText);
      completedLiveReviews.add(reviewId);
      return injected;
    } catch (e) {
      const stopped = isStoppedGenerationError(e);
      if (stopped && !ac.signal.aborted) {
        try { ac.abort(e && e.message || 'preflight stopped'); } catch (_) {}
      }
      const text = stopped
        ? '副 API 前置召回已停止，本轮不会注入前置内容。'
        : `副 API 前置召回失败：${e && e.message || e}`;
      updateLiveReviewPanel(reviewId, {
        mode: 'failed',
        state: stopped ? '已停止' : '失败',
        phase: stopped ? '用户停止前置召回' : '副 API 前置召回失败',
        model: CONFIG.api && CONFIG.api.model,
        content: text,
        finalText: '',
      });
      await persistLiveReviewShell(targetMessageId, reviewId, 'failed', text);
      if (!stopped) log.warn('preflight 同步前置召回失败：', e);
      return false;
    } finally {
      try { stopOff && stopOff.stop && stopOff.stop(); } catch (_) {}
      if (rt.preflight && rt.preflight.reviewId === reviewId) rt.preflight = null;
      liveReviewPatchVersions.delete(reviewId);
    }
  }

  function buildCustomApi() {
    return buildCustomApiFromProfile(getApiProfileById(''));
  }

  function getUnitRetryPolicy(unit) {
    const retry = normalizeUnitRetry(unit && unit.retry);
    return {
      enabled: retry.enabled,
      maxRetries: retry.maxRetries,
      attempts: retry.enabled ? retry.maxRetries + 1 : 1,
    };
  }

  // 用户主动停止不重试；超时 / 网络 / 解析失败可重试。
  function isUserCancelledUnitError(error) {
    if (!error) return false;
    if (error.name === 'AbortError') return true;
    const msg = String(error.message || error || '');
    if (/timed out|timeout|超时/i.test(msg)) return false;
    return /aborted|已停止|stopped|cancelled|canceled/i.test(msg)
      || /生成\s*ID\s*['"][^'"]+['"]\s*已停止/.test(msg);
  }

  function sleepWithSignal(ms, signal) {
    return new Promise((resolve, reject) => {
      if (signal && signal.aborted) {
        reject(createTimeoutError('generation aborted', 'AbortError'));
        return;
      }
      const wait = Math.max(0, Number(ms) || 0);
      const timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      }, wait);
      function onAbort() {
        clearTimeout(timer);
        reject(createTimeoutError('generation aborted', 'AbortError'));
      }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function waitUnitRetry(unitId, attempt, maxRetries, signal, reason) {
    log.warn(`Unit ${unitId} 第 ${attempt} 次${reason}，将重试（${attempt}/${maxRetries}）`);
    await sleepWithSignal(Math.min(4000, 800 * attempt), signal);
  }

  // ---- 单元运行（design §2.1）：合并 runWaiter + runSpecialist ----
  // 统一入口，按 impl.type 分流；统一返回 { unitId, fields }，框架对字段名零认知。
  async function runUnit(unit, ctx = {}, token = null) {
    if (!unit || typeof unit !== 'object') return null;
    const impl = unit.impl || {};
    if (impl.type === 'inline') {
      const unitFields = {};
      const inlineFields = impl.inline && Array.isArray(impl.inline.fields) ? impl.inline.fields : [];
      for (const field of inlineFields) if (field && String(field.name || '').trim()) unitFields[String(field.name).trim()] = String(field.content == null ? '' : field.content);
      const rawText = JSON.stringify(unitFields);
      const result = { unitId: unit.id, responseMode: 'json', contentText: '', unitFields, fields: unitFields, rawText, rawSource: rawText, valid: true, errors: [] };
      publishWorkerFields(unit.id, unitFields, 'done', { token, messageId: ctx.messageId, ...result });
      if (Number.isInteger(Number(ctx.messageId))) await persistStage(ctx.messageId, unit.id, unitFields, 'done', result);
      return result;
    }

    const sub = impl.sub || {};
    const policy = getUnitRetryPolicy(unit);
    let lastInvalid = null;
    for (let attempt = 1; attempt <= policy.attempts; attempt++) {
      throwIfSignalAborted(ctx.signal, 'generation aborted');
      try {
        const plan = await buildUnitExecutionPlan(unit, { ...ctx, token, apiId: ctx.apiId || sub.apiId });
        const raw = await withTimeout(generateRaw(plan.request), unit.timeoutMs);
        const rawSource = stringifyGeneratedRaw(raw);
        const parsed = parseUnitResponse({ unitId: unit.id, responseMode: sub.responseMode || 'json', fields: sub.format && sub.format.fields || [], rawText: extractGeneratedText(raw) });
        if (parsed.valid && Array.isArray(parsed.unitFields && parsed.unitFields.patches)) {
          // Malformed patches are dropped per entity when written, so they must not
          // invalidate the whole response and throw away the valid ones with them.
          const shape = validatePatchShape(parsed.unitFields.patches);
          if (!shape.ok) {
            parsed.patchWarnings = shape.errors;
            log.warn(`Unit ${unit.id} produced ${shape.errors.length} malformed patch(es):`, formatUnitResponseErrors(shape.errors));
          }
        }
        const result = { ...parsed, fields: parsed.unitFields, rawSource };
        if (parsed.valid) {
          publishWorkerFields(unit.id, parsed.unitFields, 'done', { token, messageId: ctx.messageId, ...parsed });
          if (Number.isInteger(Number(ctx.messageId))) await persistStage(ctx.messageId, unit.id, parsed.unitFields, 'done', parsed);
          return result;
        }
        lastInvalid = result;
        if (attempt < policy.attempts) {
          await waitUnitRetry(unit.id, attempt, policy.maxRetries, ctx.signal, '返回无法解析');
          continue;
        }
        publishWorkerFields(unit.id, {}, 'failed', { token, messageId: ctx.messageId, ...parsed, rawSource });
        if (Number.isInteger(Number(ctx.messageId))) await persistStage(ctx.messageId, unit.id, {}, 'failed', { ...parsed, rawSource });
        if (ctx && ctx.throwOnError === true) {
          const failure = new Error(`Unit response validation failed: ${formatUnitResponseErrors(parsed.errors)}`);
          failure.unitResponse = { ...parsed, rawSource };
          throw failure;
        }
        return result;
      } catch (e) {
        if (e && e.unitResponse) {
          if (ctx && ctx.throwOnError === true) throw e;
          return lastInvalid;
        }
        const cancelled = isUserCancelledUnitError(e);
        if (cancelled || attempt >= policy.attempts) {
          log.warn(`Unit ${unit.id} failed:`, e);
          if (!cancelled && lastInvalid) {
            publishWorkerFields(unit.id, {}, 'failed', { token, messageId: ctx.messageId, ...lastInvalid });
            if (Number.isInteger(Number(ctx.messageId))) await persistStage(ctx.messageId, unit.id, {}, 'failed', lastInvalid);
          }
          if (ctx && ctx.throwOnError === true) throw e;
          return cancelled ? null : lastInvalid;
        }
        try {
          await waitUnitRetry(unit.id, attempt, policy.maxRetries, ctx.signal, `失败：${e && e.message || e}`);
        } catch (abortErr) {
          if (ctx && ctx.throwOnError === true) throw abortErr;
          return null;
        }
      }
    }
    return lastInvalid;
  }

  // ---- 管家执行（design 增补 A.4，Req 12.5/12.6）----
  // 解析副 API 返回里的工具调用。兼容数组(已结构化) / {tool_calls} / OpenAI choices 结构。
  function parseStewardToolCalls(raw) {
    const out = [];
    const pushCall = (name) => { const n = String(name || '').trim(); if (n) out.push(n); };
    try {
      if (!raw) return out;
      let calls = null;
      if (Array.isArray(raw.tool_calls)) calls = raw.tool_calls;
      else if (raw.choices && raw.choices[0] && raw.choices[0].message && Array.isArray(raw.choices[0].message.tool_calls)) {
        calls = raw.choices[0].message.tool_calls;
      } else if (Array.isArray(raw)) calls = raw;
      if (!Array.isArray(calls)) return out;
      for (const c of calls) {
        if (!c) continue;
        if (typeof c === 'string') { pushCall(c); continue; }
        if (c.function && c.function.name) pushCall(c.function.name);
        else if (c.name) pushCall(c.name);
      }
    } catch (_) {}
    return out;
  }

  // 跑一个管家单元：返回 { syncFetchUnits, scheduleUnits }，按管家本轮的 TC 调用过滤受管单元。
  // 不解析 JSON 产出（管家产出靠 TC 表达激活意图）；无 tools 或调用为空则两者皆空。
  async function runSteward(steward, ctx = {}, token = null) {
    if (!steward || steward.impl.type !== 'sub' || steward.impl.sub.steward !== true) {
      return { syncFetchUnits: [], scheduleUnits: [] };
    }
    const managed = getManagedUnits(steward.id);
    const tools = buildStewardTools(steward);
    if (!tools.length) return { syncFetchUnits: [], scheduleUnits: [] };
    const sub = steward.impl.sub;
    const context = typeof ctx.context === 'string' ? ctx.context : (() => { try { return buildRecentContext(sub.contextTurns); } catch (_) { return ''; } })();
    const policy = getUnitRetryPolicy(steward);
    let calledNames = [];
    for (let attempt = 1; attempt <= policy.attempts; attempt++) {
      try {
        throwIfSignalAborted(ctx.signal, 'generation aborted');
        const worldbook = await buildSelectedWorldbookText(buildWorldbookTriggerScanText(context), getWorldbookProfileById(sub.worldbookProfileId));
        const prompts = assembleUnitPrompt(steward, { context, worldbook, keyword: ctx.keyword, args: ctx.args });
        const request = buildUnitRequest(steward, prompts, token, sub.apiId);
        const raw = await withTimeout(generateRaw(request), steward.timeoutMs);
        calledNames = parseStewardToolCalls(raw);
        break;
      } catch (e) {
        if (isUserCancelledUnitError(e) || attempt >= policy.attempts) {
          log.warn(`管家 ${steward.id} 决策失败：`, e);
          return { syncFetchUnits: [], scheduleUnits: [] };
        }
        try {
          await waitUnitRetry(steward.id, attempt, policy.maxRetries, ctx.signal, `决策失败：${e && e.message || e}`);
        } catch (_) {
          return { syncFetchUnits: [], scheduleUnits: [] };
        }
      }
    }
    const calledSet = new Set(calledNames);
    const syncFetchUnits = managed.syncFetch.filter(u => calledSet.has(u.id));
    const scheduleUnits = managed.schedule.filter(u => calledSet.has(u.id));
    return { syncFetchUnits, scheduleUnits };
  }

  // 拼装 sub 单元提示词：来源为 impl.sub.presetName 指向的预设（design §2.2 / 3.2）。
  // Tier 1 输入接线（unit-field-store Req 4）：读单元配置引用的世界书条目，拼成可注入文本。
  // 由冷代码读取并拼接，单元不自查；条目缺失/读取失败以空内容降级并告警，不中断单元（Req 4.4）。
  async function buildUnitInputEntriesText(unit) {
    const entries = unit && unit.inputs && Array.isArray(unit.inputs.worldbookEntries) ? unit.inputs.worldbookEntries : [];
    if (!entries.length) return '';
    const blocks = [];
    for (const ref of entries) {
      const bookName = String(ref && ref.bookName || '').trim();
      const comment = String(ref && ref.comment || '').trim();
      if (!bookName || !comment) continue;
      const label = String(ref && ref.label || '').trim() || comment;
      let content = '';
      try {
        const entry = await wbFindEntryByComment(bookName, comment);
        if (entry && entry.content != null) content = String(entry.content);
        else log.warn(`[Tier1 输入] 条目缺失，降级为空：${bookName}/${comment}`);
      } catch (e) {
        log.warn(`[Tier1 输入] 读取条目失败，降级为空：${bookName}/${comment}`, e);
      }
      blocks.push(`<entry name="${esc(label)}">\n${content}\n</entry>`);
    }
    return blocks.length ? `<world_entries>\n${blocks.join('\n')}\n</world_entries>` : '';
  }

  async function buildUnitDatabaseInputs(unit) {
    const queries = unit && unit.inputs && Array.isArray(unit.inputs.databaseQueries) ? unit.inputs.databaseQueries : [];
    if (!queries.length) return { text: '', queries: [] };
    const snapshot = getAcuDb();
    if (!snapshot || !snapshot.tables || !Object.keys(snapshot.tables).length) await ensureDbLoaded();
    const results = executeDatabaseQueries(getAcuDb(), queries);
    return {
      text: formatDatabaseQueryBlocks(results),
      queries: results.map(item => ({ label: item.label, table: item.table, op: item.op, rowCount: item.rows.length })),
    };
  }

  async function buildUnitExecutionPlan(unit, ctx = {}) {
    return buildUnitExecutionPlanCore(unit, ctx, {
      buildContext: async current => buildRecentContext(current.impl && current.impl.sub && current.impl.sub.contextTurns),
      buildWorldbook: async (current, planCtx) => {
        const sub = current.impl && current.impl.sub || {};
        const profile = getWorldbookProfileById(sub.worldbookProfileId);
        const text = await buildSelectedWorldbookText(buildWorldbookTriggerScanText(planCtx.context), profile);
        const books = listEnabledWorldbookNames(profile);
        return { text, profileId: profile && profile.id || sub.worldbookProfileId || 'default', selectedBook: books.join(' + ') || (profile && profile.selectedBook) || '', activationMode: profile && profile.activationMode || 'respect_activation', entries: [] };
      },
      buildFixedInputs: async current => ({ text: await buildUnitInputEntriesText(current), worldbookEntries: current.inputs && current.inputs.worldbookEntries || [] }),
      buildDatabaseInputs: async current => buildUnitDatabaseInputs(current),
      assembleUnitPrompt,
      buildUnitRequest,
    });
  }

  function assembleUnitPrompt(unit, opts = {}) {
    const sub = unit && unit.impl && unit.impl.sub || {};
    const preset = getCurrentPreset(sub.presetName) || {};
    const context = String(opts.context || '').trim();
    const worldbook = String(opts.worldbook || '').trim();
    const inputEntries = String(opts.inputEntries || '').trim();
    const databaseInputs = String(opts.databaseInputs || '').trim();
    const sequence = [];
    const pushBlock = (block, fallbackRole) => {
      const content = String(block && block.content || '').trim();
      if (content) sequence.push({ role: normalizeRole(block.role, fallbackRole), content });
    };
    // 变量更新规则留在模块原位（历史故事之下）；格式契约紧跟在它后面。
    const isVariableRulesModule = module => {
      const id = String(module && module.id || '');
      const content = String(module && module.content || '');
      return id === 'macro_variable_rules' || content.includes('<变量更新规则>');
    };
    const responseMode = sub.responseMode || 'json';
    const formatRole = normalizeRole(preset.formatPrompt && preset.formatPrompt.role, 'system');
    let bodyEmitted = false;
    let fixedInputsEmitted = false;
    let databaseInputsEmitted = false;
    let formatEmitted = false;

    const emitFormat = () => {
      if (formatEmitted) return;
      formatEmitted = true;
      const contract = buildUnitOutputContract(unit, responseMode);
      const formatPrompt = String(preset.formatPrompt && preset.formatPrompt.content || '').trim();
      if (responseMode === 'json_patch' && contract) {
        const splitAt = contract.indexOf('\n\n变量输出格式:');
        const structure = (splitAt >= 0 ? contract.slice(0, splitAt) : contract).trim();
        const envelope = (splitAt >= 0 ? contract.slice(splitAt) : '').trim();
        if (structure) sequence.push({ role: formatRole, content: structure });
        if (databaseInputs && !databaseInputsEmitted) {
          sequence.push({ role: 'system', content: databaseInputs });
          databaseInputsEmitted = true;
        }
        const rest = [formatPrompt, envelope].filter(Boolean).join('\n\n');
        if (rest) sequence.push({ role: formatRole, content: rest });
        return;
      }
      if (databaseInputs && !databaseInputsEmitted) {
        sequence.push({ role: 'system', content: databaseInputs });
        databaseInputsEmitted = true;
      }
      const formatContent = [formatPrompt, contract].filter(Boolean).join('\n\n');
      if (formatContent) sequence.push({ role: formatRole, content: formatContent });
    };

    pushBlock(preset.head, 'system');
    for (const module of Array.isArray(preset.modules) ? preset.modules : []) {
      if (!module || module.enabled === false) continue;
      if (isVariableRulesModule(module)) {
        pushBlock(module, 'system');
        emitFormat();
        continue;
      }
      if (module.kind === 'worldbook' || module.id === WAITER_WORLDBOOK_MODULE_ID) {
        if (worldbook) sequence.push({ role: normalizeRole(module.role, 'system'), content: `<info>\n${worldbook}\n</info>` });
        if (inputEntries) { sequence.push({ role: normalizeRole(module.role, 'system'), content: inputEntries }); fixedInputsEmitted = true; }
        if (databaseInputs && responseMode !== 'json_patch') {
          sequence.push({ role: normalizeRole(module.role, 'system'), content: databaseInputs });
          databaseInputsEmitted = true;
        }
        continue;
      }
      if (module.kind === 'tools' || module.id === WAITER_TOOL_MODULE_ID) continue;
      if (module.kind === 'body' || module.id === WAITER_BODY_MODULE_ID) {
        const label = String(module.inputLabel || '\u5f85\u5904\u7406\u5185\u5bb9').trim().replace(/[<>\s]/g, '_') || '\u5f85\u5904\u7406\u5185\u5bb9';
        sequence.push({ role: normalizeRole(module.role, 'user'), content: `<${label}>\n${context || '\uff08\u65e0\uff09'}\n</${label}>` });
        bodyEmitted = true;
        continue;
      }
      pushBlock(module, 'system');
    }
    const keyword = String(opts.keyword || '').trim();
    const args = String(opts.args || '').trim();
    if (keyword || args) {
      const parts = ['<push_input>', `<keyword>${keyword || '\uff08\u65e0\uff09'}</keyword>`];
      if (args) parts.push(`<order_args>\n${args}\n</order_args>`);
      parts.push('</push_input>');
      sequence.push({ role: 'user', content: parts.join('\n') });
    }
    if (!bodyEmitted) sequence.push({ role: 'user', content: `<\u5f85\u5904\u7406\u5185\u5bb9>\n${context || '\uff08\u65e0\uff09'}\n</\u5f85\u5904\u7406\u5185\u5bb9>` });
    if (inputEntries && !fixedInputsEmitted) sequence.push({ role: 'system', content: inputEntries });
    if (!formatEmitted) {
      if (databaseInputs && !databaseInputsEmitted) {
        sequence.push({ role: 'system', content: databaseInputs });
        databaseInputsEmitted = true;
      }
      emitFormat();
    }
    if (databaseInputs && !databaseInputsEmitted) sequence.push({ role: 'system', content: databaseInputs });
    pushBlock(preset.tail, 'assistant');
    return sequence.filter(item => String(item.content || '').trim()).map(item => ({ role: item.role, content: String(item.content).trim() }));
  }

  // 构建 sub 单元请求：schema 由 impl.sub.format 经 buildWaiterSchema 派生，apiId 引用 apiPool。
  function buildUnitRequest(unit, prompts, token, apiId) {
    const sub = (unit && unit.impl && unit.impl.sub) || {};
    const safeId = String(unit && unit.id || 'unit').replace(/[^\w-]+/g, '_');
    const generationId = `${SCRIPT_ID}_unit_${safeId}_${token}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const request = {
      generation_id: generationId,
      should_stream: false,
      should_silence: true,
      custom_api: buildCustomApiFromProfile(getApiProfileById(apiId || sub.apiId)),
      ordered_prompts: Array.isArray(prompts) ? prompts : [],
    };
    const responseMode = sub.responseMode || 'json';
    if (responseMode === 'json' || responseMode === 'json_patch') {
      request.json_schema = buildUnitJsonSchema(sub.format && sub.format.fields || [], { name: `acu_${safeId}`, responseMode });
    }
    // 管家：附加受管单元 TC function 声明 + 一段说明同步取数/排程激活语义的系统提示（Req 12.12）。
    if (unit && unit.impl.type === 'sub' && unit.impl.sub.steward === true) {
      const tools = buildStewardTools(unit);
      if (tools.length) {
        request.tools = tools.map(t => ({ type: t.type, function: t.function }));
        request.tool_choice = 'auto';
        const syncNames = tools.filter(t => t.__stewardAction === 'syncFetch').map(t => t.function.name);
        const schedNames = tools.filter(t => t.__stewardAction === 'schedule').map(t => t.function.name);
        const lines = ['你可调用下列后台单元来辅助本轮。'];
        if (syncNames.length) lines.push(`标注[同步取数]的（${syncNames.join('、')}）会立即返回真实结果供你参考。`);
        if (schedNames.length) lines.push(`标注[排程激活]的（${schedNames.join('、')}）只会在正文之后运行、不返回任何内容，你只是决定要不要触发它。`);
        request.ordered_prompts = request.ordered_prompts.concat([{ role: 'system', content: lines.join('\n') }]);
      }
    }
    return request;
  }

  function buildSpecialistCustomApi(worker, apiId) {
    const cfg = buildCustomApiFromProfile(getApiProfileById(apiId));
    const a = worker && worker.api && typeof worker.api === 'object' ? worker.api : {};
    if (a.url) cfg.apiurl = a.url;
    if (a.apiurl) cfg.apiurl = a.apiurl;
    if (a.key) cfg.key = a.key;
    if (a.model) cfg.model = a.model;
    if (a.source) cfg.source = a.source;
    return cfg;
  }

  function readDispatchState() {
    const state = {};
    try {
      const vars = getVariables({ type: 'script' }) || {};
      state.script = vars;
    } catch (_) {}
    try {
      const ctx = getStContext();
      if (ctx) {
        state.character = ctx.name2 || ctx.character || '';
        state.chatLength = Array.isArray(ctx.chat) ? ctx.chat.length : 0;
      }
    } catch (_) {}
    return state;
  }

  function pickPath(obj, path) {
    const keys = String(path || '').split('.').map(s => s.trim()).filter(Boolean);
    let cur = obj;
    for (const key of keys) {
      if (cur == null || typeof cur !== 'object') return undefined;
      cur = cur[key];
    }
    return cur;
  }

  function assemblePushInput(worker, input = {}) {
    const w = worker || {};
    const push = w.pushInput || {};
    const state = input.state && typeof input.state === 'object' ? input.state : {};
    const selectedState = {};
    for (const key of (Array.isArray(push.stateKeys) ? push.stateKeys : [])) {
      const value = pickPath(state, key);
      if (value !== undefined) selectedState[key] = value;
    }
    const parts = [
      '<push_input>',
      `<keyword>${String(input.keyword || '').trim() || '（无）'}</keyword>`,
    ];
    if (push.includeOrderArgs !== false) {
      parts.push(`<order_args>\n${String(input.args || '').trim() || '（无）'}\n</order_args>`);
    }
    if (Object.keys(selectedState).length) {
      parts.push(`<state_snapshot>\n${JSON.stringify(selectedState, null, 2)}\n</state_snapshot>`);
    }
    if (push.includeContext !== false) {
      parts.push(`<recent_context>\n${String(input.context || '').trim() || '（无最近正文）'}\n</recent_context>`);
    }
    if (String(input.worldbook || '').trim()) {
      parts.push(`<worldbook>\n${String(input.worldbook || '').trim()}\n</worldbook>`);
    }
    parts.push('</push_input>');
    const ordered = [];
    const preset = getCurrentPreset(w.presetName);
    const presetText = (preset && Array.isArray(preset.modules) ? preset.modules : [])
      .filter(m => m && m.enabled !== false && !['body', 'worldbook', 'tools'].includes(m.kind) && ![WAITER_BODY_MODULE_ID, WAITER_WORLDBOOK_MODULE_ID, WAITER_TOOL_MODULE_ID].includes(m.id))
      .map(m => String(m.content || '').trim())
      .filter(Boolean)
      .join('\n\n');
    if (presetText) ordered.push({ role: 'system', content: presetText });
    const fmt = getSpecialistFormat(w);
    const fieldLines = (fmt.fields || []).map(f => `- ${f.key}：${String(f.desc || '').trim()}`).join('\n');
    if (fieldLines) ordered.push({ role: 'system', content: `${fmt.intro || WAITER_FORMAT_INTRO_DEFAULT}\n字段说明：\n${fieldLines}` });
    ordered.push({ role: 'user', content: parts.join('\n') });
    return ordered;
  }

  function buildSpecialistRequest(worker, orderedPrompts, token, apiId) {
    const generationId = `${SCRIPT_ID}_specialist_${String(worker && worker.id || 'worker').replace(/[^\w-]+/g, '_')}_${token}_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const request = {
      generation_id: generationId,
      should_stream: false,
      should_silence: true,
      custom_api: buildSpecialistCustomApi(worker, apiId),
      json_schema: buildSpecialistSchema(worker),
      ordered_prompts: Array.isArray(orderedPrompts) ? orderedPrompts : [],
    };
    if (worker && worker.tc && worker.tc.enabled === true) {
      request.tools = Array.isArray(worker.tc.tools) ? worker.tc.tools : [];
      request.tool_choice = 'auto';
    }
    if (worker && worker.api && Number.isFinite(Number(worker.api.temperature))) request.temperature = Number(worker.api.temperature);
    return request;
  }

  function buildSpecialistSchema(worker) {
    const fmt = getSpecialistFormat(worker);
    const fields = Array.isArray(fmt.fields) ? fmt.fields.filter(f => f && f.key) : [];
    if (!fields.length) return worker && worker.schema ? worker.schema : buildWaiterSchema({ fields: [] });
    const properties = {};
    const required = [];
    for (const f of fields) {
      properties[f.key] = schemaTypeFor(f.type);
      required.push(f.key);
    }
    return {
      name: `acu_${String(worker && worker.id || 'specialist').replace(/[^\w-]+/g, '_')}`,
      strict: true,
      value: { type: 'object', properties, required, additionalProperties: false },
    };
  }

  function parseSpecialistJson(raw) {
    const text = typeof raw === 'string' ? raw : (raw && raw.content) || '';
    return parseWaiterJson(text);
  }

  function getSchemaWhitelist(worker) {
    const schema = buildSpecialistSchema(worker);
    const props = schema && schema.value && schema.value.properties;
    return props && typeof props === 'object' ? Object.keys(props) : [];
  }

  function sanitizeBySchema(worker, result) {
    const src = result && typeof result === 'object' ? result : {};
    const keys = getSchemaWhitelist(worker);
    const out = {};
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(src, key)) out[key] = src[key];
    }
    return out;
  }

  function sanitizeByWhitelist(worker, result) {
    return sanitizeBySchema(worker, result);
  }

  function npcStatsCalculator(decision, inputs = {}) {
    const out = Object.assign({}, decision || {});
    const level = Math.max(1, Math.round(Number(inputs.level || inputs.等级 || 1) || 1));
    const tier = String(out.设计档次 || '');
    const role = String(out.定位 || '');
    const tierMul = tier === '首领' ? 1.8 : (tier === '精英' ? 1.25 : 0.85);
    const roleMul = /坦|守|防/.test(role) ? 1.18 : (/刺|速|游击/.test(role) ? 0.92 : 1);
    out.数值 = {
      等级: level,
      HP: Math.round((90 + level * 34) * tierMul * roleMul),
      攻击: Math.round((14 + level * 6) * tierMul),
      防御: Math.round((7 + level * 3) * tierMul * (/坦|守|防/.test(role) ? 1.25 : 1)),
      速度: Math.round((10 + level * 2) * (/刺|速|游击/.test(role) ? 1.25 : 1)),
    };
    return out;
  }

  const CALCULATORS = {
    'npc-stats': npcStatsCalculator,
  };

  function gatherCalcInputs() {
    const state = readDispatchState();
    const level =
      pickPath(state, 'script.主角.等级')
      || pickPath(state, 'script.player.level')
      || pickPath(state, 'script.level')
      || 1;
    return { state, level };
  }

  function runCalculator(name, decision, inputs = {}) {
    const key = String(name || '').trim();
    const fn = key && CALCULATORS[key];
    if (typeof fn !== 'function') return decision;
    try {
      return fn(decision, inputs);
    } catch (e) {
      log.warn(`计算器 ${key} 失败，保留语义产物：`, e);
      return decision;
    }
  }

  async function runSpecialistUnitOrder(item, token) {
    const unit = item && item.unit;
    if (!unit || unit.enabled === false) return null;
    const context = typeof (item && item.context) === 'string' ? item.context : (() => { try { return buildRecentContext(); } catch (_) { return ''; } })();
    const result = await runUnit(unit, { context, keyword: item.keyword, args: item.args, apiId: item.apiId }, token);
    if (!result || result.valid === false) return null;
    return { kind: 'delegated_worker', workerId: unit.id, unitId: unit.id, keyword: item.keyword, args: item.args, fields: result.fields, contentText: result.contentText || '', responseMode: result.responseMode, rawText: result.rawText, valid: result.valid, errors: result.errors || [], raw: result.rawText || result.fields };
  }

  async function runDebugWorker(workerId, options = {}) {
    const activateOutputs = !!(options && options.activateOutputs === true);
    const unit = getUnitById(workerId);
    if (!unit) {
      setDebugState({
        manualRun: {
          at: nowDebugTime(),
          phase: '失败',
          workerId: String(workerId || ''),
          workerName: '',
          raw: '',
          parsed: null,
          result: null,
          outputPreview: null,
          activateOutputs,
          outputActivated: false,
          running: false,
          error: '请选择一个后台助手',
        },
      });
      toast('请选择一个后台助手');
      return null;
    }
    if (debugState.manualRun && debugState.manualRun.running) {
      toast('后台助手正在调用中');
      return null;
    }

    const token = Number.isFinite(Number(rt.token)) ? Number(rt.token) : 0;
    const chatLength = getCurrentChatLength();
    const basisMsgId = chatLength > 0 ? chatLength - 1 : null;
    setDebugState({
      manualRun: {
        at: nowDebugTime(),
        phase: '调用中',
        workerId: unit.id,
        workerName: unit.name || unit.id,
        raw: '',
        rawText: '',
        rawLength: '',
        errors: [],
        parsed: null,
        result: null,
        outputPreview: null,
        activateOutputs,
        outputActivated: false,
        activationMessage: activateOutputs ? '等待后台助手返回后进入正文输出管线…' : '本次只生成预览，不触发输出模块副作用。',
        basisMsgId,
        running: true,
        error: '',
      },
    });

    try {
      const runContext = {};
      if (activateOutputs && Number.isInteger(basisMsgId)) runContext.messageId = basisMsgId;
      const unitResult = await runUnit(unit, runContext, token);
      if (!unitResult) throw new Error('后台助手未返回有效结果');

      const rawText = unitResult.rawText || unitResult.rawSource || '';
      const result = {
        workerId: unit.id,
        unitId: unit.id,
        fields: unitResult.fields || {},
        contentText: unitResult.contentText || '',
        responseMode: unitResult.responseMode || 'json',
        rawText,
        rawSource: unitResult.rawSource || '',
        valid: unitResult.valid !== false,
        errors: unitResult.errors || [],
        raw: rawText || unitResult.fields || {},
        liveReviewId: '',
      };

      if (unitResult.valid === false) {
        setDebugState({
          manualRun: Object.assign({}, debugState.manualRun || {}, {
            at: nowDebugTime(),
            phase: '失败（返回无法解析）',
            raw: '',
            rawText,
            rawSource: unitResult.rawSource || '',
            rawLength: String(rawText).length,
            errors: unitResult.errors || [],
            parsed: null,
            result,
            outputPreview: null,
            activateOutputs,
            outputActivated: false,
            activationMessage: '副 API 已返回，但未能通过 JSON 校验。原文见下方「副 API 原文」。',
            running: false,
            error: formatUnitResponseErrors(unitResult.errors || []),
          }),
        });
        toast('副 API 返回无法解析为 JSON，请查看「副 API 原文」');
        return result;
      }

      const preview = buildOutputModulePreview(result, '', { mode: 'async' });
      if (activateOutputs) {
        enqueueReadyAppend({
          id: `${SCRIPT_ID}_debug_task_${token}_${String(unit.id || 'unit').replace(/[^\w-]+/g, '_')}_${Date.now()}`,
          token,
          basisMsgId,
          kind: 'auto_worker',
          specialistId: unit.id,
          order: 0,
          result,
          createdAt: Date.now(),
        });
      }

      const outputsEnabled = !!(preview && preview.outputsEnabled);
      const activationMessage = !activateOutputs
        ? '仅完成调试预览；未写入聊天，也未进入下一轮输出缓存。'
        : outputsEnabled
          ? '结果已进入与正文相同的输出管线：持久化落点会立即派发，其余落点将在下一次正文生成时应用。'
          : '结果已进入正文输出管线，但“启用输出模块”总开关当前关闭，本次不会产生输出模块内容。';
      setDebugState({
        manualRun: Object.assign({}, debugState.manualRun || {}, {
          at: nowDebugTime(),
          phase: activateOutputs ? '完成（真实输出）' : '完成（仅预览）',
          raw: JSON.stringify(result.fields || {}, null, 2),
          rawText,
          rawSource: unitResult.rawSource || '',
          rawLength: String(rawText).length,
          errors: result.errors || [],
          parsed: result.fields || null,
          result,
          outputPreview: preview,
          activateOutputs,
          outputActivated: activateOutputs,
          activationMessage,
          readyQueueLength: getReadyAppendQueueLength(),
          running: false,
          error: '',
        }),
      });
      toast(activateOutputs ? '后台助手调用完成，已进入真实输出管线' : '后台助手调试完成');
      return result;
    } catch (e) {
      const detail = e && e.unitResponse || null;
      const rawText = detail && (detail.rawText || detail.rawSource) || '';
      setDebugState({
        manualRun: Object.assign({}, debugState.manualRun || {}, {
          at: nowDebugTime(),
          phase: '失败',
          raw: '',
          rawText,
          rawSource: detail && detail.rawSource || '',
          rawLength: String(rawText).length,
          parsed: detail && detail.unitFields || null,
          errors: detail && detail.errors || [],
          activateOutputs,
          outputActivated: false,
          activationMessage: rawText ? '请求失败，但已保留副 API 原文，见下方。' : '请求失败，副 API 没有返回可用文本。',
          running: false,
          error: e && e.message || String(e),
        }),
      });
      toast('后台助手调用失败：' + (e && e.message || e));
      return null;
    }
  }
  function makeSpecialistTaskId(token, index, item) {
    return `${SCRIPT_ID}_unit_task_${token}_${index}_${String(item.unit && item.unit.id || '').replace(/[^\w-]+/g, '_')}_${Date.now()}`;
  }

  async function dispatchSpecialists(orders, token, basisMsgId, orderOffset = 0) {
    const plan = resolveOrders(orders);
    return dispatchUnitPlan(plan, token, basisMsgId, orderOffset);
  }

  // 把已解析的执行计划（[{unit, keyword, args}]）走异步追加管线（collector + 并发 + 暂存）。
  // 点单（resolveOrders 产出）与管家排程激活（getManagedUnits().schedule）共用此管线。
  async function dispatchUnitPlan(plan, token, basisMsgId, orderOffset = 0) {
    if (!Array.isArray(plan) || !plan.length) return [];
    plan.forEach((item, index) => {
      const taskId = makeSpecialistTaskId(token, orderOffset + index, item);
      item.__taskId = taskId;
      collector.add({
        id: taskId,
        token,
        basisMsgId,
        kind: 'delegated_worker',
        specialistId: item.unit.id,
        order: 100 + orderOffset + index,
        createdAt: Date.now(),
      });
    });
    runWithConcurrency(plan, getConcurrencyLimit(), async item => {
      try {
        const result = await runSpecialistUnitOrder(item, token);
        if (result && Number.isInteger(Number(basisMsgId))) {
          await persistStage(basisMsgId, result.unitId, result.fields || {}, 'done');
        }
        if (result) {
          await scheduleSinkOutputs(result.unitId || item.unit.id);
          collector.settle(item.__taskId, { result });
        }
        else collector.settle(item.__taskId, { error: new Error('unit_empty_result') });
        return result;
      } catch (e) {
        collector.settle(item.__taskId, { error: e });
        return null;
      }
    }).catch(e => log.warn('单元分发批次失败：', e));
    log.debug('已启动单元分发：', plan.map(x => `${x.keyword}->${x.unit.id}`));
    return plan;
  }

  // ---- 点单解析（读主AI输出里的【点单:xxx】，从原始楼层文本读取） ----
  const ORDER_PARSE_RE = /【点单[：:]\s*([^】]+)】/g;
  function parseOrders(messageText) {
    const found = [];
    const seen = new Set();
    const allowed = new Set(buildRecipe().map(r => r.keyword));
    let m;
    ORDER_PARSE_RE.lastIndex = 0;
    while ((m = ORDER_PARSE_RE.exec(String(messageText || ''))) !== null) {
      const inner = String(m[1] || '').trim();
      if (!inner) continue;
      const cut = inner.indexOf('|');
      const keyword = (cut >= 0 ? inner.slice(0, cut) : inner).trim();
      const args = cut >= 0 ? inner.slice(cut + 1).trim() : '';
      if (!keyword || !allowed.has(keyword)) continue;
      const dedupeKey = `${keyword}\u0000${args}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      found.push({ keyword, args });
    }
    return found;
  }

  async function runWithConcurrency(items, limit, fn) {
    const list = Array.isArray(items) ? items : [];
    const max = Math.max(1, Math.floor(Number(limit)) || 1);
    const results = new Array(list.length);
    let next = 0;
    async function workerLoop() {
      while (next < list.length) {
        const index = next++;
        results[index] = await fn(list[index], index);
      }
    }
    const workers = [];
    for (let i = 0; i < Math.min(max, list.length); i++) workers.push(workerLoop());
    await Promise.all(workers);
    return results;
  }

  function escapeRegex(text) {
    return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function stripNextInputAppendBlocks(text) {
    let out = String(text || '');
    out = out.replace(new RegExp(
      `\\n*<${LIVE_REVIEW_SHELL_TAG}\\s+id="[^"]+"(?:\\s+mode="[^"]*")?\\s*>[\\s\\S]*?<\\/${LIVE_REVIEW_SHELL_TAG}>`,
      'g',
    ), '');
    const nextReviewRe = new RegExp(
      `\\n*<${LIVE_REVIEW_SHELL_TAG}\\s+id="${escapeRegex(NEXT_INPUT_REVIEW_ID_PREFIX)}[^"]+"(?:\\s+mode="[^"]*")?\\s*>[\\s\\S]*?<\\/${LIVE_REVIEW_SHELL_TAG}>`,
      'g',
    );
    out = out.replace(nextReviewRe, '');
    out = out.replace(new RegExp(`\\n*<${REVIEW_TAG}>[\\s\\S]*?<\\/${REVIEW_TAG}>`, 'g'), '');
    out = out.replace(new RegExp(`\\n*<${NOTE_TAG}>[\\s\\S]*?<\\/${NOTE_TAG}>`, 'g'), '');
    out = out.replace(/\n*<工具资料 source="后台服务台">[\s\S]*?<\/工具资料>/g, '');
    out = out.replace(/\n*<服务台 source="后台助手">[\s\S]*?<\/服务台>/g, '');
    out = out.replace(/\n*<专才产物(?:\s+[^>]*)?>[\s\S]*?<\/专才产物>/g, '');
    out = out.replace(/\n*<助手产物(?:\s+[^>]*)?>[\s\S]*?<\/助手产物>/g, '');
    return out.trimEnd();
  }

  function appendAfterUserInputText(baseText, suffix) {
    const cleanBase = stripNextInputAppendBlocks(baseText);
    const cleanSuffix = String(suffix || '').trim();
    if (!cleanSuffix) return cleanBase;
    return cleanBase ? `${cleanBase}\n\n${cleanSuffix}` : cleanSuffix;
  }

  function getLastUserTarget() {
    const context = getStContext();
    const chat = context && Array.isArray(context.chat) ? context.chat : null;
    if (!chat || !chat.length) return { context, chat: null, index: -1, record: null };
    const index = chat.length - 1;
    const rec = chat[index];
    if (rec && (rec.is_user || rec.role === 'user')) return { context, chat, index, record: rec };
    return { context, chat, index: -1, record: null };
  }

  // 最近一条 assistant 楼层（用于 placement=assistant_end，把内容写进上一条正文末尾）
  function getLastAssistantTarget() {
    const context = getStContext();
    const chat = context && Array.isArray(context.chat) ? context.chat : null;
    if (!chat || !chat.length) return { context, chat: null, index: -1, record: null };
    for (let i = chat.length - 1; i >= 0; i--) {
      const rec = chat[i];
      if (rec && !rec.is_user && rec.role !== 'user' && !isUserRecord(rec)) {
        return { context, chat, index: i, record: rec };
      }
    }
    return { context, chat, index: -1, record: null };
  }

  // ---- 输出模块：模板引擎 + 上下文 ----
  // ctx 取自单元产出的字段（result.fields），按 unitId.字段 路径铺平。
  function getResultContent(result) {
    return result && typeof result === 'object' ? String(result.contentText || '') : '';
  }

  function getResultFields(result) {
    if (!result || typeof result !== 'object') return {};
    if (result.fields && typeof result.fields === 'object') return result.fields;
    return {};
  }

  function buildSharedContext(workerResults, options = {}) {
    const list = Array.isArray(workerResults) ? workerResults : (workerResults ? [workerResults] : []);
    const ctx = { __raw: {}, __contentByUnit: {} };
    for (const result of list) {
      if (!result) continue;
      const unitId = String(result.unitId || result.workerId || '').trim();
      const fields = getResultFields(result);
      if (unitId) { ctx[unitId] = fields; ctx.__contentByUnit[unitId] = getResultContent(result); }
      if (!ctx.__defaultUnitId && unitId) ctx.__defaultUnitId = unitId;
      Object.assign(ctx.__raw, fields);
    }
    return ctx;
  }

  function walkCtxPath(root, segs) {
    let cur = root;
    for (const part of segs) {
      if (cur == null || typeof cur !== 'object') return undefined;
      if (Array.isArray(cur) && /^\d+$/.test(part)) {
        cur = cur[Number(part)];
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
      cur = cur[part];
    }
    return cur;
  }

  function getCtxPath(ctx, path) {
    const key = String(path || '').trim();
    if (!key || !ctx || typeof ctx !== 'object') return undefined;
    if (Object.prototype.hasOwnProperty.call(ctx, key)) return ctx[key];
    const parts = key.split('.').map(s => s.trim()).filter(Boolean);
    if (!parts.length) return undefined;
    if (parts.length > 1) {
      const fromCtx = walkCtxPath(ctx, parts);
      if (fromCtx !== undefined) return fromCtx;
    }
    const defaultUnitId = ctx.__defaultUnitId;
    if (key === 'content') return defaultUnitId && ctx.__contentByUnit ? ctx.__contentByUnit[defaultUnitId] : '';
    const fromUnit = walkCtxPath(defaultUnitId ? ctx[defaultUnitId] : null, parts);
    if (fromUnit !== undefined) return fromUnit;
    return walkCtxPath(ctx.__raw, parts);
  }

  // 纯按 unitId 铺平：ctx[unitId]=fields + __raw 合并；框架对字段名零认知（design §3.1）。
  function buildOutputContext(result, _toolPayload, options = {}) {
    const list = Array.isArray(result) ? result.filter(Boolean) : (result ? [result] : []);
    const raw = list.reduce((acc, item) => Object.assign(acc, getResultFields(item)), {});
    const ctx = buildSharedContext(result, {});
    ctx.__raw = raw;
    return ctx;
  }

  function buildAcuStageTag(mod) {
    const panelId = String(mod && (mod.panelId || mod.id) || 'default').replace(/"/g, '&quot;');
    const subscribe = Array.isArray(mod && mod.subscribe) ? mod.subscribe.map(String).map(s => s.trim()).filter(Boolean).join(',') : '';
    return `<acu-stage id="${panelId}"${subscribe ? ` subscribe="${subscribe.replace(/"/g, '&quot;')}"` : ''}></acu-stage>`;
  }

  function _tplTruthy(v) {
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'string') return v.trim().length > 0;
    return !!v;
  }

  function outputConditionPass(mod, ctx) {
    const mode = mod && ['always', 'truthy', 'falsy', 'equals', 'not_equals'].includes(mod.conditionMode) ? mod.conditionMode : 'always';
    if (mode === 'always') return true;
    const key = String(mod && mod.conditionField || '').trim();
    if (!key) return true;
    const value = getCtxPath(ctx, key);
    if (value === undefined) return false;
    if (mode === 'equals' || mode === 'not_equals') {
      const actual = Array.isArray(value) ? value.join('、') : String(value);
      const expected = String(mod && mod.conditionValue || '');
      return mode === 'equals' ? actual === expected : actual !== expected;
    }
    const ok = _tplTruthy(value);
    return mode === 'truthy' ? ok : !ok;
  }

  function _tplRenderArray(v, mode) {
    const arr = Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean) : [];
    if (mode === 'count') return String(arr.length);
    if (mode === 'inline') return arr.join('、');
    return arr.map(x => `- ${x}`).join('\n');
  }

  // 模板：支持 {{#if key}}…{{/if}} / {{#unless key}}…{{/unless}} / {{key}} / {{key|inline|count}} / {{json}}
  function renderOutputTemplate(template, ctx) {
    const usedKeys = new Set();
    let s = String(template || '');
    s = s.replace(/\{\{#if\s+([^\s{}|]+)\s*\}\}([\s\S]*?)\{\{\/if\}\}/g, (_m, key, inner) => {
      usedKeys.add(key);
      return _tplTruthy(getCtxPath(ctx, key)) ? inner : '';
    });
    s = s.replace(/\{\{#unless\s+([^\s{}|]+)\s*\}\}([\s\S]*?)\{\{\/unless\}\}/g, (_m, key, inner) => {
      usedKeys.add(key);
      return _tplTruthy(getCtxPath(ctx, key)) ? '' : inner;
    });
    s = s.replace(/\{\{\s*([^\s{}|]+)(?:\|([a-zA-Z]+))?\s*\}\}/g, (_m, key, mode) => {
      usedKeys.add(key);
      if (key === 'json') return JSON.stringify(ctx.__raw || {}, null, 2);
      const v = getCtxPath(ctx, key);
      if (v == null) return '';
      if (Array.isArray(v)) return _tplRenderArray(v, mode);
      if (typeof v === 'boolean') return v ? '是' : '否';
      return String(v);
    });
    return { text: s.trim(), usedKeys };
  }

  function getReviewOutputs() {
    return (CONFIG.review && Array.isArray(CONFIG.review.outputs)) ? CONFIG.review.outputs : [];
  }

  function describeOutputPlacement(mod) {
    const placement = OUTPUT_PLACEMENTS.includes(mod && mod.placement) ? mod.placement : 'user_after';
    if (placement === 'depth' || placement === 'preflight') return `${placement}:${Number(mod && mod.depth) || 0}/${['system', 'user', 'assistant'].includes(mod && mod.role) ? mod.role : 'system'}`;
    return placement;
  }

  function outputPlacementApplies(placement, mode) {
    const p = runtimePlacement(OUTPUT_PLACEMENTS.includes(placement) ? placement : 'user_after');
    const m = mode || 'async';
    if (m === 'preflight') return p === 'preflight' || p === 'live_panel';
    if (m === 'panel') return p === 'live_panel';
    return p === 'user_after' || p === 'assistant_end' || p === 'depth' || p === 'live_panel';
  }

  function buildOutputModulePreview(workerResult, toolPayload = '', options = {}) {
    const outputsEnabled = !!(CONFIG.review && CONFIG.review.enabled);
    const ctx = buildOutputContext(workerResult, toolPayload, { suppressMenu: options.suppressMenu === true });
    const modules = [];
    const mode = options.mode || 'async';
    const buckets = { user_after: [], assistant_end: [], depth: [], preflight: [], live_panel: [] };
    for (const mod of getReviewOutputs()) {
      if (!mod || mod.enabled === false) continue;
      // 字段引用相对 sourceUnitId 解析（design §3.1）：单段 key 回退到该单元字段。
      const sourceUnitId = String(mod.sourceUnitId || '').trim();
      if (sourceUnitId) ctx.__defaultUnitId = sourceUnitId;
      const originalPlacement = OUTPUT_PLACEMENTS.includes(mod.placement) ? mod.placement : 'user_after';
      const placement = runtimePlacement(originalPlacement);
      const placementApplies = outputPlacementApplies(placement, mode);
      const conditionPassed = outputsEnabled && placementApplies && outputConditionPass(mod, ctx);
      let text = '';
      if (conditionPassed) {
        text = mod.source === OUTPUT_SOURCE_FIXED
          ? (String(mod.template || '').trim() || buildAcuStageTag(mod))
          : (mod.source === 'content' && !String(mod.template || '').trim()
            ? String(ctx.__contentByUnit && ctx.__contentByUnit[sourceUnitId] || '').trim()
            : String(renderOutputTemplate(mod.template, ctx).text || '').trim());
      }
      modules.push({
        id: String(mod.id || ''),
        name: String(mod.name || mod.id || '输出模块'),
        placement: describeOutputPlacement(mod),
        conditionMode: mod.conditionMode || 'always',
        conditionField: mod.conditionField || '',
        conditionValue: mod.conditionValue || '',
        passed: !!conditionPassed,
        text,
      });
      if (!text) continue;
      if (placement === 'assistant_end') buckets.assistant_end.push(text);
      else if (placement === 'depth') buckets.depth.push({ content: text, depth: Number(mod.depth) || 0, role: ['system', 'user', 'assistant'].includes(mod.role) ? mod.role : 'system', id: String(mod.id || '') });
      else if (placement === 'preflight') buckets.preflight.push({ content: text, depth: Number(mod.depth) || 0, role: ['system', 'user', 'assistant'].includes(mod.role) ? mod.role : 'system', id: String(mod.id || '') });
      else if (placement === 'live_panel') buckets.live_panel.push(text);
      else buckets.user_after.push(text);
    }
    return {
      at: nowDebugTime(),
      outputsEnabled,
      mode,
      workerId: Array.isArray(workerResult)
        ? workerResult.map(r => r && (r.workerId || r.specialistId)).filter(Boolean).join(',')
        : (workerResult && (workerResult.workerId || workerResult.specialistId) || ''),
      context: ctx,
      modules,
      appendBlocks: buckets.user_after.concat(buckets.assistant_end).concat(buckets.depth.map(it => it.content)),
      suffix: buckets.user_after.join('\n\n').trim(),
      assistantEnd: buckets.assistant_end.join('\n\n').trim(),
      depthItems: buckets.depth,
      preflightItems: buckets.preflight,
      preflight: buckets.preflight.map(it => it.content).join('\n\n').trim(),
      livePanel: buckets.live_panel.join('\n\n').trim(),
    };
  }

  function emitMessageUpdated(messageId) {
    try {
      if (typeof eventEmit === 'function') {
        eventEmit(tavern_events.MESSAGE_UPDATED, messageId);
        return;
      }
    } catch (_) {}
    try {
      const w = getCore().win;
      const st = w && w.SillyTavern;
      if (st && st.eventSource && st.eventTypes && st.eventTypes.MESSAGE_UPDATED) {
        st.eventSource.emit(st.eventTypes.MESSAGE_UPDATED, messageId);
      }
    } catch (_) {}
  }

  function getSendTextareaValue() {
    try {
      const { $, win } = getCore();
      const jq = $ || (win && win.jQuery);
      if (!jq) return '';
      return jq('#send_textarea').val() || '';
    } catch (_) {
      return '';
    }
  }

  function setSendTextareaValue(text) {
    try {
      const { $, win } = getCore();
      const jq = $ || (win && win.jQuery);
      if (!jq) return false;
      const $ta = jq('#send_textarea');
      if (!$ta.length) return false;
      $ta.val(text);
      $ta.trigger('input');
      return true;
    } catch (_) {
      return false;
    }
  }

  function getOptionUserText(option) {
    if (!option || typeof option !== 'object') return '';
    if (option.injects && option.injects[0] && typeof option.injects[0].content === 'string') return option.injects[0].content;
    const keys = ['prompt', 'user_input', 'message', 'input', 'userInput'];
    for (const key of keys) {
      if (typeof option[key] === 'string' && option[key].trim()) return option[key];
    }
    for (const key of keys) {
      if (typeof option[key] === 'string') return option[key];
    }
    return '';
  }

  function writeOptionUserText(option, text) {
    if (!option || typeof option !== 'object') return false;
    let wrote = false;
    if (option.injects && option.injects[0] && typeof option.injects[0].content === 'string') {
      option.injects[0].content = text;
      wrote = true;
    }
    const keys = ['prompt', 'user_input', 'message', 'input', 'userInput'];
    const hadKnownTextKey = keys.some(key => typeof option[key] === 'string');
    for (const key of keys) {
      if (typeof option[key] === 'string') {
        option[key] = text;
        wrote = true;
      }
    }
    if (!wrote && !hadKnownTextKey) {
      option.user_input = text;
      wrote = true;
    }
    return wrote;
  }

  function appendToCurrentUserInput(option, suffix, opts = {}) {
    const cleanSuffix = String(suffix || '').trim();
    if (!cleanSuffix) return { ok: false, target: 'empty_suffix' };
    const optionText = getOptionUserText(option);
    const preferLastUser = !!opts.preferLastUser;

    if (preferLastUser) {
      const target = getLastUserTarget();
      const rec = target.record;
      if (rec) {
        const originalText = getRecordText(rec);
        const nextText = appendAfterUserInputText(originalText, cleanSuffix);
        applyRecordText(rec, nextText);
        writeOptionUserText(option, nextText);
        emitMessageUpdated(target.index);
        if (String(getSendTextareaValue() || '') === String(originalText || '')) setSendTextareaValue('');
        log.debug('已追加后台提示到最后一条用户消息之后');
        return {
          ok: true,
          target: 'last_user_message',
          messageIndex: target.index,
          beforeLength: String(originalText || '').length,
          afterLength: nextText.length,
          optionKeys: option && typeof option === 'object' ? Object.keys(option).filter(Boolean) : [],
        };
      }
    }

    if (optionText.trim()) {
      const nextText = appendAfterUserInputText(optionText, cleanSuffix);
      writeOptionUserText(option, nextText);
      const textInBox = String(getSendTextareaValue() || '');
      if (textInBox && String(textInBox) === String(optionText)) setSendTextareaValue(nextText);
      log.debug('已追加后台提示到生成参数用户输入之后');
      return {
        ok: true,
        target: 'generation_option',
        beforeLength: optionText.length,
        afterLength: nextText.length,
        optionKeys: option && typeof option === 'object' ? Object.keys(option).filter(Boolean) : [],
      };
    }

    const target = getLastUserTarget();
    const rec = target.record;
    if (rec) {
      const originalText = getRecordText(rec);
      const nextText = appendAfterUserInputText(originalText, cleanSuffix);
      applyRecordText(rec, nextText);
      writeOptionUserText(option, nextText);
      emitMessageUpdated(target.index);
      if (String(getSendTextareaValue() || '') === String(originalText || '')) setSendTextareaValue('');
      log.debug('已追加后台提示到最后一条用户消息之后');
      return {
        ok: true,
        target: 'last_user_message',
        messageIndex: target.index,
        beforeLength: String(originalText || '').length,
        afterLength: nextText.length,
        optionKeys: option && typeof option === 'object' ? Object.keys(option).filter(Boolean) : [],
      };
    }

    const textInBox = String(getSendTextareaValue() || '');
    if (textInBox.trim()) {
      const nextText = appendAfterUserInputText(textInBox, cleanSuffix);
      setSendTextareaValue(nextText);
      writeOptionUserText(option, nextText);
      log.debug('已追加后台提示到输入框文本之后');
      return {
        ok: true,
        target: 'send_textarea',
        beforeLength: textInBox.length,
        afterLength: nextText.length,
        optionKeys: option && typeof option === 'object' ? Object.keys(option).filter(Boolean) : [],
      };
    }

    if (option && typeof option === 'object') {
      const nextText = appendAfterUserInputText('', cleanSuffix);
      writeOptionUserText(option, nextText);
      log.debug('已追加后台提示到生成参数之后');
      return {
        ok: true,
        target: 'generation_option_empty',
        beforeLength: 0,
        afterLength: nextText.length,
        optionKeys: Object.keys(option).filter(Boolean),
      };
    }

    return { ok: false, target: 'not_found' };
  }

  // 获取酒馆主上下文（优先 getContext() 取"实时" chat，全局 SillyTavern.chat 仅兜底）
  function getStContext() {
    const wins = [];
    try { wins.push(window); } catch (_) {}
    try { if (window.parent && window.parent !== window) wins.push(window.parent); } catch (_) {}
    try { if (window.top && window.top !== window) wins.push(window.top); } catch (_) {}
    // 1) 优先 getContext()：返回实时聊天数组
    for (const w of wins) {
      try {
        const st = w && w.SillyTavern;
        if (st && typeof st.getContext === 'function') {
          const c = st.getContext();
          if (c && Array.isArray(c.chat)) return c;
        }
      } catch (_) {}
    }
    try {
      if (typeof SillyTavern !== 'undefined' && SillyTavern && typeof SillyTavern.getContext === 'function') {
        const c = SillyTavern.getContext();
        if (c && Array.isArray(c.chat)) return c;
      }
    } catch (_) {}
    // 2) 兜底：直接用带 chat 的 SillyTavern / context 对象（可能是快照）
    try { if (typeof SillyTavern !== 'undefined' && SillyTavern && Array.isArray(SillyTavern.chat)) return SillyTavern; } catch (_) {}
    for (const w of wins) {
      try {
        const st = w && w.SillyTavern;
        if (st && Array.isArray(st.chat)) return st;
        if (w && w.context && Array.isArray(w.context.chat)) return w.context;
      } catch (_) {}
    }
    return null;
  }

  // 读取一条 chat 记录的正文（兼容 mes / swipes / message）
  function getRecordText(rec) {
    if (!rec) return '';
    if (typeof rec.mes === 'string' && rec.mes) return rec.mes;
    if (Array.isArray(rec.swipes)) {
      const sid = Math.max(0, Number(rec.swipe_id ?? 0) || 0);
      if (typeof rec.swipes[sid] === 'string') return rec.swipes[sid];
    }
    if (typeof rec.message === 'string') return rec.message;
    return '';
  }

  // 把正文写进一条 chat 记录（同步 mes / message / 当前 swipe）
  function applyRecordText(rec, text) {
    if (!rec || typeof rec !== 'object') return false;
    rec.mes = text;
    if (typeof rec.message === 'string' || !Object.prototype.hasOwnProperty.call(rec, 'mes')) rec.message = text;
    if (Array.isArray(rec.swipes)) {
      const sid = Math.max(0, Number(rec.swipe_id ?? 0) || 0);
      if (sid < rec.swipes.length) rec.swipes[sid] = text;
    }
    return true;
  }

  function isUserRecord(rec) {
    return !!(rec && (rec.is_user || rec.role === 'user'));
  }

  function stripReviewShellsForCount(text) {
    const liveRe = new RegExp(
      `\\n*<(?:${LIVE_REVIEW_SHELL_TAG}|${LEGACY_LIVE_REVIEW_SHELL_TAG})\\s+id="[^"]+"(?:\\s+mode="[^"]*")?\\s*>[\\s\\S]*?<\\/(?:${LIVE_REVIEW_SHELL_TAG}|${LEGACY_LIVE_REVIEW_SHELL_TAG})>\\s*`,
      'gi',
    );
    const slotRe = new RegExp(`\\n*<${LEGACY_LIVE_REVIEW_SLOT_TAG}\\s+id="[^"]*"\\s*>\\s*<\\/${LEGACY_LIVE_REVIEW_SLOT_TAG}>\\s*`, 'gi');
    return String(text || '').replace(liveRe, '').replace(slotRe, '');
  }

  // 副 API 取正文：只认用户写下的标签。留空表示整楼都当正文，不再暗用 now_plot。
  function getConfiguredBodyPairs() {
    try {
      const cfg = getFormatFixConfig();
      return parseConfiguredTagPairs(cfg && cfg.bodyTagsText, '');
    } catch (_) {}
    return [];
  }

  function extractNowPlotText(text) {
    const source = String(text || '');
    const pairs = getConfiguredBodyPairs();
    if (!pairs.length) return source.trim();
    const out = [];
    for (const pair of pairs) {
      const re = new RegExp(`<\\s*${escapeRegex(pair.name)}\\b[^>]*>([\\s\\S]*?)<\\s*\\/\\s*${escapeRegex(pair.name)}\\s*>`, 'gi');
      let m;
      while ((m = re.exec(source)) !== null) {
        const inner = (m[1] || '').trim();
        if (inner) out.push(inner);
      }
    }
    return out.join('\n\n');
  }

  function hasCompleteNowPlotPair(text) {
    const pairs = getConfiguredBodyPairs();
    if (!pairs.length) return true;
    return hasCompleteConfiguredPair(text, pairs);
  }

  // 整段丢掉排除标签（开闭标签 + 内部）。按标签名各自配对，避免 alternation + \\1 对不上。
  function stripExcludedTagBlocks(text, pairs) {
    let out = String(text || '');
    const list = (Array.isArray(pairs) ? pairs : []).filter(pair => pair && pair.name);
    if (!list.length) return out;
    let prev = '';
    while (out !== prev) {
      prev = out;
      for (const pair of list) {
        const name = escapeRegex(pair.name);
        const re = new RegExp(`<\\s*${name}\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*${name}\\s*>`, 'gi');
        out = out.replace(re, '');
      }
    }
    return out;
  }

  function stripNarrativeNoise(text, options = {}) {
    const rules = options.rules || null;
    const excludePairs = Array.isArray(options.excludePairs)
      ? options.excludePairs
      : (rules && Array.isArray(rules.bodyExcludePairs) ? rules.bodyExcludePairs : getFormatFixRules().bodyExcludePairs);
    const stripOther = options.stripOtherTags != null
      ? options.stripOtherTags !== false
      : (rules ? rules.bodyStripOtherTags !== false : getFormatFixRules().bodyStripOtherTags !== false);
    let out = stripExcludedTagBlocks(text, excludePairs);
    if (stripOther) out = out.replace(/<[^>]+>/g, '');
    return out.trim();
  }

  function getCleanNowPlotText(text) {
    const source = stripReviewShellsForCount(text);
    const rules = getFormatFixRules();
    // 先整段丢掉排除块，再按取正文标签抽取。否则取正文会先剥开外壳，排除就只剩剥标签。
    const withoutExcluded = stripExcludedTagBlocks(source, rules.bodyExcludePairs);
    if (!hasCompleteNowPlotPair(withoutExcluded)) return '';
    return stripNarrativeNoise(extractNowPlotText(withoutExcluded), { rules, excludePairs: [] });
  }

  function stripNonNarrativeForCount(text) {
    return getCleanNowPlotText(text);
  }

  function countReviewableChars(text) {
    return stripNonNarrativeForCount(text).replace(/\s+/g, '').length;
  }

  function getDomMessageTextForCount(messageId, fallbackIndex) {
    try {
      const doc = window.top && window.top.document;
      if (!doc) return '';
      const safeMesId = String(messageId == null ? '' : messageId).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      let el = safeMesId ? doc.querySelector(`#chat .mes[mesid="${safeMesId}"]`) : null;
      if (!el && Number.isInteger(fallbackIndex) && fallbackIndex >= 0) {
        const all = Array.from(doc.querySelectorAll('#chat .mes'));
        el = all[fallbackIndex] || null;
      }
      if (!el) return '';
      const body = el.querySelector('.mes_text') || el.querySelector('.mes_block') || el;
      const clone = body.cloneNode(true);
      clone.querySelectorAll([
        'script',
        'style',
        'iframe',
        'textarea',
        'button',
        '[hidden]',
        '.mes_buttons',
        '.extraMesButtons',
        '.swipe_left',
        '.swipe_right',
        '.mes_edit_buttons',
        '.mes_reasoning',
        '.reasoning',
        '.timestamp',
        '.ch_name',
        '.avatar',
      ].join(',')).forEach(node => node.remove());
      return clone.innerText || clone.textContent || '';
    } catch (_) {
      return '';
    }
  }

  function getReviewableCharCountInfo(rec, messageId, fallbackIndex) {
    const recordText = getRecordText(rec);
    const recordNarrative = stripNonNarrativeForCount(recordText);
    return {
      source: 'record_now_plot',
      charCount: recordNarrative.replace(/\s+/g, '').length,
      sample: compactDebugText(recordNarrative.trim(), 500),
      recordLength: String(recordText || '').length,
      domLength: 0,
    };
  }

  function extractLiveReviewId(text) {
    const re = new RegExp(
      `<(?:${LIVE_REVIEW_SHELL_TAG}|${LEGACY_LIVE_REVIEW_SHELL_TAG})\\s+id="([^"]+)"(?:\\s+mode="[^"]*")?\\s*>`,
      'i',
    );
    const match = re.exec(String(text || ''));
    return match && match[1] ? String(match[1]).trim() : '';
  }

  function getReviewableGenerationTarget(messageId) {
    const target = resolveChatTarget(messageId);
    const context = target.context || getStContext();
    const chat = target.chat || (context && Array.isArray(context.chat) ? context.chat : null);
    if (!chat || !chat.length) return { ok: false, reason: 'chat_not_found', target };

    let targetIndex = target.index;
    let targetRecord = target.record;
    let targetSource = target.source || '';
    if (!targetRecord) {
      for (let i = chat.length - 1; i >= 0; i--) {
        if (chat[i] && !isUserRecord(chat[i])) {
          targetIndex = i;
          targetRecord = chat[i];
          targetSource = 'latest_ai_fallback';
          break;
        }
      }
    }
    if (!targetRecord) return { ok: false, reason: 'event_message_not_found', target };
    if (isUserRecord(targetRecord)) {
      return { ok: false, reason: 'event_message_is_user', target: { context, chat, index: targetIndex, record: targetRecord, source: targetSource } };
    }

    const rawText = getRecordText(targetRecord);
    const reviewId = extractLiveReviewId(rawText);
    if (!hasCompleteNowPlotPair(stripReviewShellsForCount(rawText))) {
      return {
        ok: false,
        reason: 'missing_complete_now_plot',
        charCount: 0,
        countInfo: {
          source: 'record',
          charCount: 0,
          sample: '',
          recordLength: String(rawText || '').length,
          domLength: 0,
        },
        reviewId,
        target: { context, chat, index: targetIndex, record: targetRecord, source: targetSource },
      };
    }

    const countInfo = getReviewableCharCountInfo(targetRecord, messageId, targetIndex);
    const charCount = countInfo.charCount;
    if (!charCount) {
      return {
        ok: false,
        reason: 'empty_now_plot',
        charCount,
        countInfo,
        reviewId,
        target: { context, chat, index: targetIndex, record: targetRecord, source: targetSource },
      };
    }

    return {
      ok: true,
      charCount,
      countInfo,
      reviewId,
      target: { context, chat, index: targetIndex, record: targetRecord, source: targetSource },
      eventTarget: target,
    };
  }

  // 在 context.chat 中稳健定位目标楼层（直接索引 → message_id → DOM mesid）
  function resolveChatTarget(messageId) {
    const context = getStContext();
    const chat = context && Array.isArray(context.chat) ? context.chat : null;
    if (!chat || !chat.length) return { context, chat: null, index: -1, record: null };
    const rawId = String(messageId == null ? '' : messageId).trim();
    const mid = Number(messageId);
    let index = -1;
    let source = '';
    if (Number.isInteger(mid) && mid >= 0 && mid < chat.length && chat[mid]) {
      index = mid;
      source = 'index';
    }
    if (index < 0) {
      index = chat.findIndex(it => {
        if (!it) return false;
        const ids = [it.message_id, it.id, it.mesid, it.extra && it.extra.message_id].filter(v => v !== undefined && v !== null);
        return ids.some(v => String(v) === rawId || (Number.isFinite(mid) && Number(v) === mid));
      });
      if (index >= 0) source = 'message_id';
    }
    if (index < 0) {
      try {
        const topDoc = window.top && window.top.document;
        const safeMesId = rawId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        const el = topDoc && safeMesId && topDoc.querySelector(`#chat .mes[mesid="${safeMesId}"]`);
        if (el) {
          const all = Array.from(topDoc.querySelectorAll('#chat .mes'));
          const di = all.indexOf(el);
          if (di >= 0 && di < chat.length) {
            index = di;
            source = 'dom_mesid';
          }
        }
      } catch (_) {}
    }
    return { context, chat, index, source, record: index >= 0 ? chat[index] : null };
  }

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function getFormatFixConfig() {
    if (!CONFIG.formatFix || typeof CONFIG.formatFix !== 'object') {
      CONFIG.formatFix = structuredCloneSafe(DEFAULT_FORMAT_FIX_CONFIG);
    } else {
      CONFIG.formatFix = deepMerge(structuredCloneSafe(DEFAULT_FORMAT_FIX_CONFIG), CONFIG.formatFix);
    }
    return CONFIG.formatFix;
  }

  function normalizeNewlines(text) {
    return String(text || '').replace(/\r\n?/g, '\n');
  }

  function trimOuterWhitespace(text) {
    return String(text || '').replace(/^\s+|\s+$/g, '');
  }

  function trimLeadingBlankLines(text) {
    return String(text || '').replace(/^(?:[ \t]*\n)+/, '');
  }

  function trimTrailingBlankLines(text) {
    return String(text || '').replace(/(?:\n[ \t]*)+$/, '');
  }

  function collapseBlankLines(text) {
    return String(text || '').replace(/\n[ \t]*\n[ \t]*\n+/g, '\n\n');
  }

  function parseConfiguredTagPairs(text, fallbackText = '') {
    const source = String(text == null || text === '' ? fallbackText : text);
    const seen = new Set();
    const pairs = [];
    const addName = (name) => {
      const tag = String(name || '').trim();
      if (!tag) return;
      const key = tag.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      pairs.push({ name: tag, key, open: `<${tag}>`, close: `</${tag}>` });
    };
    source.split(/\r?\n/).forEach(line => {
      const raw = String(line || '').trim();
      if (!raw) return;
      const tagMatches = Array.from(raw.matchAll(/<\s*(\/?)\s*([\p{L}_][\p{L}\p{N}_:-]*)\b[^>]*>/gu));
      if (tagMatches.length) {
        const opens = tagMatches.filter(m => !m[1]).map(m => m[2]);
        const names = opens.length ? opens : tagMatches.map(m => m[2]);
        names.forEach(addName);
        return;
      }
      if (/^[\p{L}_][\p{L}\p{N}_:-]*$/u.test(raw)) addName(raw);
    });
    return pairs;
  }

  function tagNameAlternation(pairs) {
    return (pairs || []).map(pair => escapeRegex(pair.name)).join('|');
  }

  function makeTagRegex(pairs, kind = 'both', flags = 'gi') {
    const names = tagNameAlternation(pairs);
    if (!names) return null;
    if (kind === 'open') return new RegExp(`<\\s*(?:${names})\\b[^>]*>`, flags);
    if (kind === 'close') return new RegExp(`<\\s*\\/\\s*(?:${names})\\s*>`, flags);
    return new RegExp(`<\\s*\\/?\\s*(?:${names})\\b[^>]*>`, flags);
  }

  function makeTagBlockRegex(pairs, flags = 'gi') {
    const list = (Array.isArray(pairs) ? pairs : []).filter(pair => pair && pair.name);
    if (!list.length) return null;
    const parts = list.map(pair => {
      const name = escapeRegex(pair.name);
      return `<\\s*${name}\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*${name}\\s*>`;
    });
    return new RegExp(parts.join('|'), flags);
  }

  function findFirstMatchWithFreshRegex(text, regex) {
    if (!regex) return null;
    const fresh = new RegExp(regex.source, regex.flags);
    const match = fresh.exec(String(text || ''));
    return match ? { index: match.index, value: match[0] } : null;
  }

  function getFormatFixRules() {
    const cfg = getFormatFixConfig();
    const bodyPairs = parseConfiguredTagPairs(cfg.bodyTagsText, DEFAULT_FORMAT_FIX_CONFIG.bodyTagsText);
    const thinkingPairs = parseConfiguredTagPairs(cfg.thinkingTagsText, DEFAULT_FORMAT_FIX_CONFIG.thinkingTagsText);
    const terminalPairs = parseConfiguredTagPairs(cfg.terminalTagsText, DEFAULT_FORMAT_FIX_CONFIG.terminalTagsText);
    const actionPairs = parseConfiguredTagPairs(cfg.actionTagsText, DEFAULT_FORMAT_FIX_CONFIG.actionTagsText);
    const beautifyCardPairs = parseConfiguredTagPairs(cfg.beautifyCardTagsText, DEFAULT_FORMAT_FIX_CONFIG.beautifyCardTagsText);
    const bodyExcludePairs = parseConfiguredTagPairs(cfg.bodyExcludeTagsText, DEFAULT_FORMAT_FIX_CONFIG.bodyExcludeTagsText);
    const primaryBody = bodyPairs[0] || parseConfiguredTagPairs(DEFAULT_FORMAT_FIX_CONFIG.bodyTagsText)[0];
    return {
      enabled: cfg.enabled !== false,
      bodyPairs,
      primaryBody,
      thinkingCloseRe: makeTagRegex(thinkingPairs, 'close', 'i'),
      bodyTagRe: makeTagRegex(bodyPairs, 'both', 'gi'),
      bodyTagTestRe: makeTagRegex(bodyPairs, 'both', 'i'),
      actionBlockRe: makeTagBlockRegex(actionPairs, 'gi'),
      actionBlockTestRe: makeTagBlockRegex(actionPairs, 'i'),
      terminalOpenRe: makeTagRegex(terminalPairs, 'open', 'i'),
      beautifyCardPairs,
      bodyExcludePairs,
      bodyStripOtherTags: cfg.bodyStripOtherTags !== false,
    };
  }

  function findEarliestFormatAnchorIndex(text, rules) {
    const match = findFirstMatchWithFreshRegex(text, rules.terminalOpenRe);
    return match ? match.index : -1;
  }

  function hasCompleteConfiguredPair(text, pairs) {
    const source = String(text || '');
    return (pairs || []).some(pair => {
      const re = new RegExp(`<\\s*${escapeRegex(pair.name)}\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*${escapeRegex(pair.name)}\\s*>`, 'i');
      return re.test(source);
    });
  }

  function getCompleteConfiguredRanges(text, pairs) {
    const source = String(text || '');
    const ranges = [];
    for (const pair of pairs || []) {
      const tagRegex = new RegExp(`<\\s*(\\/?)\\s*${escapeRegex(pair.name)}\\b[^>]*>`, 'gi');
      const stack = [];
      let match;
      while ((match = tagRegex.exec(source)) !== null) {
        const isCloseTag = !!match[1];
        if (!isCloseTag) {
          stack.push(match.index);
          continue;
        }
        const openIndex = stack.pop();
        if (!Number.isInteger(openIndex)) continue;
        ranges.push({ start: openIndex, end: match.index + match[0].length });
      }
    }
    return ranges.sort((left, right) => left.start - right.start || left.end - right.end);
  }

  function getConfiguredCardRanges(text, pairs) {
    const source = String(text || '');
    const ranges = [];
    for (const pair of pairs || []) {
      const tagRegex = new RegExp(`<\\s*${escapeRegex(pair.name)}\\b[^>]*>[\\s\\S]*?<\\s*\\/\\s*${escapeRegex(pair.name)}\\s*>`, 'gi');
      let match;
      while ((match = tagRegex.exec(source)) !== null) {
        ranges.push({ tagName: pair.name, start: match.index, end: match.index + match[0].length });
      }
    }
    return ranges.sort((left, right) => left.start - right.start || right.end - left.end);
  }

  function isRangeWrappedByAny(targetRange, ranges) {
    return ranges.some(range => targetRange.start >= range.start && targetRange.end <= range.end);
  }

  function hasBeautifyCardOutsideBodyTag(text, rules) {
    const bodyRanges = getCompleteConfiguredRanges(text, rules.bodyPairs);
    if (!bodyRanges.length) return false;
    const cardRanges = getConfiguredCardRanges(text, rules.beautifyCardPairs);
    return cardRanges.some(range => !isRangeWrappedByAny(range, bodyRanges));
  }

  function extractConfiguredBlocks(text, blockRe) {
    const blocks = [];
    if (!blockRe) return { text: String(text || ''), blocks };
    const cleaned = String(text || '').replace(new RegExp(blockRe.source, blockRe.flags), block => {
      const trimmedBlock = trimOuterWhitespace(block);
      if (trimmedBlock) blocks.push(trimmedBlock);
      return '\n';
    });
    return { text: cleaned, blocks };
  }

  function hasFormatFixRelevantTag(text, rules) {
    const source = String(text || '');
    return !!(
      (rules.thinkingCloseRe && rules.thinkingCloseRe.test(source))
      || (rules.bodyTagTestRe && rules.bodyTagTestRe.test(source))
      || (rules.actionBlockTestRe && rules.actionBlockTestRe.test(source))
      || (rules.terminalOpenRe && rules.terminalOpenRe.test(source))
    );
  }

  function removeConfiguredBodyTags(text, rules) {
    return rules.bodyTagRe ? String(text || '').replace(new RegExp(rules.bodyTagRe.source, rules.bodyTagRe.flags), '') : String(text || '');
  }

  function normalizeFormatTagBlocks(message) {
    const rules = getFormatFixRules();
    const original = normalizeNewlines(message);
    if (!rules.enabled) {
      return { changed: false, skipped: true, reason: 'format_fix_disabled', message: original };
    }
    if (!rules.primaryBody) {
      return { changed: false, skipped: true, reason: 'missing_body_tag_config', message: original };
    }
    if (!hasFormatFixRelevantTag(original, rules)) {
      return { changed: false, skipped: true, reason: 'no_relevant_tags', message: original };
    }

    const thinkingMatch = findFirstMatchWithFreshRegex(original, rules.thinkingCloseRe);
    if (!thinkingMatch) {
      return { changed: false, skipped: true, reason: 'missing_thinking_close', message: original };
    }

    const thinkingEnd = thinkingMatch.index + thinkingMatch.value.length;
    const prefix = trimTrailingBlankLines(original.slice(0, thinkingEnd));
    const tail = original.slice(thinkingEnd);
    const anchorIndex = findEarliestFormatAnchorIndex(tail, rules);

    const middleRaw = anchorIndex >= 0 ? tail.slice(0, anchorIndex) : tail;
    const suffixRaw = anchorIndex >= 0 ? tail.slice(anchorIndex) : '';
    const middleActionExtract = extractConfiguredBlocks(middleRaw, rules.actionBlockRe);
    const suffixActionExtract = extractConfiguredBlocks(suffixRaw, rules.actionBlockRe);
    const middleWithoutAction = middleActionExtract.text;
    const suffixWithoutAction = suffixActionExtract.text;
    const actionBlocks = [...middleActionExtract.blocks, ...suffixActionExtract.blocks];

    const hasBodyPair = hasCompleteConfiguredPair(middleWithoutAction, rules.bodyPairs);
    const shouldRewrapBody = hasBodyPair && hasBeautifyCardOutsideBodyTag(middleWithoutAction, rules);
    const cleanedMiddle = hasBodyPair && !shouldRewrapBody
      ? trimOuterWhitespace(collapseBlankLines(middleWithoutAction))
      : trimOuterWhitespace(collapseBlankLines(removeConfiguredBodyTags(middleWithoutAction, rules)));
    const cleanedSuffix = trimLeadingBlankLines(collapseBlankLines(removeConfiguredBodyTags(suffixWithoutAction, rules)));

    let normalized = `${prefix}\n\n`;
    if (hasBodyPair && !shouldRewrapBody) {
      normalized += cleanedMiddle;
    } else {
      normalized += `${rules.primaryBody.open}\n`;
      if (cleanedMiddle) normalized += `${cleanedMiddle}\n`;
      normalized += rules.primaryBody.close;
    }

    if (actionBlocks.length > 0) normalized += `\n${actionBlocks.join('\n')}`;
    if (cleanedSuffix) normalized += `\n\n${cleanedSuffix}`;
    normalized = trimTrailingBlankLines(normalized);

    return {
      changed: normalized !== original,
      skipped: false,
      reason: normalized !== original
        ? (shouldRewrapBody ? 'rewrapped_for_beautify_cards' : 'normalized')
        : 'already_normalized',
      message: normalized,
    };
  }

  function appendLiveReviewShellToMessage(message, messageId) {
    const reviewId = makeLiveReviewId(messageId);
    const liveRe = new RegExp(
      `\\n*<(?:${LIVE_REVIEW_SHELL_TAG}|${LEGACY_LIVE_REVIEW_SHELL_TAG})\\s+id="[^"]+"(?:\\s+mode="[^"]*")?\\s*>[\\s\\S]*?<\\/(?:${LIVE_REVIEW_SHELL_TAG}|${LEGACY_LIVE_REVIEW_SHELL_TAG})>\\s*`,
      'gi',
    );
    const slotRe = new RegExp(`\\n*<${LEGACY_LIVE_REVIEW_SLOT_TAG}\\s+id="[^"]*"\\s*>\\s*<\\/${LEGACY_LIVE_REVIEW_SLOT_TAG}>\\s*`, 'gi');
    const base = trimTrailingBlankLines(String(message || '').replace(liveRe, '').replace(slotRe, ''));
    return { reviewId, message: `${base}\n\n${buildLiveReviewShell(reviewId, 'live')}` };
  }

  async function rewriteFixedMessage(messageId, normalizedMessage, options = {}) {
    const { notifyUser = false, persist = true, reload = true, logWrite = true } = options;
    const target = resolveChatTarget(messageId);
    const rec = target.record;
    if (!rec) throw new Error(`找不到 context.chat 中可写回的第 ${messageId} 楼`);
    applyRecordText(rec, normalizedMessage);
    const io = getChatPersistenceFns(target.context);
    if (persist && io.saveChat) await io.saveChat();
    if (reload && io.reloadChat) await io.reloadChat();
    if (logWrite) log.debug('已完成格式修复并回写楼层', { messageId });
    if (notifyUser) notify('success', `第 ${messageId} 楼格式修复完成`);
  }

  async function fixMessageTagsById(messageId, options = {}) {
    const { notify: shouldNotify = false, force = false } = options;
    const id = Number(messageId);
    if (!Number.isInteger(id) || id < 0) {
      const error = new Error(`非法楼层号: ${messageId}`);
      if (shouldNotify) notify('error', error.message);
      throw error;
    }
    if (FORMAT_FIX_PROCESSING_IDS.has(id)) {
      return { changed: false, skipped: true, reason: 'processing', message_id: id };
    }
    FORMAT_FIX_PROCESSING_IDS.add(id);
    try {
      const target = resolveChatTarget(id);
      const rec = target.record;
      if (!rec) {
        if (shouldNotify) notify('warning', `找不到第 ${id} 楼`);
        return { changed: false, skipped: true, reason: 'message_not_found', message_id: id };
      }
      const originalMessage = getRecordText(rec);
      const normalized = normalizeFormatTagBlocks(originalMessage);
      const withReviewSlot = appendLiveReviewShellToMessage(normalized.message, id);
      const normalizedWithSlot = withReviewSlot.message;
      const shouldWrite = force
        ? normalizedWithSlot !== normalizeNewlines(originalMessage)
        : (normalized.changed || normalizedWithSlot !== normalizeNewlines(originalMessage));

      if (!shouldWrite) {
        if (shouldNotify) {
          notify('info', normalized.skipped ? `第 ${id} 楼未处理：${normalized.reason}` : `第 ${id} 楼无需修正`);
        }
        return { ...normalized, message_id: id };
      }

      await rewriteFixedMessage(id, normalizedWithSlot, { notifyUser: shouldNotify });
      return { ...normalized, review_id: withReviewSlot.reviewId, message_id: id };
    } catch (e) {
      log.warn('格式修复失败：', e);
      if (shouldNotify) notify('error', `处理第 ${id} 楼失败：${e && e.message || e}`);
      throw e;
    } finally {
      FORMAT_FIX_PROCESSING_IDS.delete(id);
    }
  }

  function getLatestAiMessageIndex() {
    const context = getStContext();
    const chat = context && Array.isArray(context.chat) ? context.chat : [];
    for (let i = chat.length - 1; i >= 0; i--) {
      if (chat[i] && !isUserRecord(chat[i])) return i;
    }
    return chat.length ? chat.length - 1 : -1;
  }

  async function fixLatestMessageTags(options = {}) {
    const id = getLatestAiMessageIndex();
    if (id < 0) return { changed: false, skipped: true, reason: 'message_not_found', message_id: id };
    return fixMessageTagsById(id, options);
  }

  function getFormatFixWindows() {
    const wins = [];
    try { wins.push(window); } catch (_) {}
    try { if (window.parent && !wins.includes(window.parent)) wins.push(window.parent); } catch (_) {}
    try { if (window.top && !wins.includes(window.top)) wins.push(window.top); } catch (_) {}
    try {
      const { win } = getCore();
      if (win && !wins.includes(win)) wins.push(win);
    } catch (_) {}
    return wins;
  }

  function mountFormatFixApi() {
    _formatFixApi = {
      normalizeTagBlocks: normalizeFormatTagBlocks,
      fixMessageTagsById,
      fixLatestMessageTags,
      getRules: getFormatFixRules,
    };
    for (const w of getFormatFixWindows()) {
      try { w[FORMAT_FIX_API_NAME] = _formatFixApi; } catch (_) {}
    }
    try {
      if (typeof initializeGlobal === 'function') initializeGlobal(FORMAT_FIX_API_NAME, _formatFixApi);
    } catch (_) {}
  }

  function unmountFormatFixApi() {
    for (const w of getFormatFixWindows()) {
      try {
        if (w[FORMAT_FIX_API_NAME] === _formatFixApi) delete w[FORMAT_FIX_API_NAME];
      } catch (_) {
        try { if (w[FORMAT_FIX_API_NAME] === _formatFixApi) w[FORMAT_FIX_API_NAME] = undefined; } catch (e) {}
      }
    }
    _formatFixApi = null;
  }

  function getMessageTagCleanerApi() {
    const wins = [];
    try { wins.push(window); } catch (_) {}
    try { if (window.parent && window.parent !== window) wins.push(window.parent); } catch (_) {}
    try { if (window.top && window.top !== window) wins.push(window.top); } catch (_) {}
    try {
      const { win } = getCore();
      if (win && !wins.includes(win)) wins.push(win);
    } catch (_) {}
    for (const w of wins) {
      try {
        const api = w && w.__fixMessageTagBlocks__;
        if (api && typeof api.fixMessageTagsById === 'function') return api;
      } catch (_) {}
    }
    return _formatFixApi;
  }

  async function ensureMessageTagsFixed(messageId) {
    const api = getMessageTagCleanerApi();
    if (!api) return { skipped: true, reason: 'tag_cleaner_api_not_found' };
    const id = Number(messageId);
    if (!Number.isInteger(id) || id < 0) return { skipped: true, reason: 'invalid_message_id' };
    let last = null;
    for (let i = 0; i < 4; i++) {
      try {
        last = await api.fixMessageTagsById(id, { notify: false });
        if (!last || last.reason !== 'processing') return last;
      } catch (e) {
        log.warn('调用楼层正文标签清理脚本失败：', e);
        return { skipped: true, reason: 'tag_cleaner_failed', error: e };
      }
      await sleep(180 + i * 120);
    }
    return last || { skipped: true, reason: 'tag_cleaner_processing' };
  }

  function getChatPersistenceFns(ctx) {
    let top = null; try { top = window.top; } catch (_) {}
    return {
      saveChat: (ctx && typeof ctx.saveChat === 'function') ? ctx.saveChat.bind(ctx)
        : (top && typeof top.saveChat === 'function' ? top.saveChat.bind(top) : null),
      reloadChat: (ctx && typeof ctx.reloadCurrentChat === 'function') ? ctx.reloadCurrentChat.bind(ctx)
        : (top && typeof top.reloadCurrentChat === 'function' ? top.reloadCurrentChat.bind(top) : null),
    };
  }

  function buildLiveReviewShell(reviewId, mode = 'live', text = '') {
    const safeId = String(reviewId || '').trim();
    const safeMode = String(mode || 'live').trim() || 'live';
    const body = String(text || '').trim();
    return body
      ? `<${LIVE_REVIEW_SHELL_TAG} id="${safeId}" mode="${safeMode}">\n${body}\n</${LIVE_REVIEW_SHELL_TAG}>`
      : `<${LIVE_REVIEW_SHELL_TAG} id="${safeId}" mode="${safeMode}"></${LIVE_REVIEW_SHELL_TAG}>`;
  }

  async function persistLiveReviewShell(messageId, reviewId, mode, reviewText = '') {
    if (!reviewId) return false;
    try {
      const target = resolveChatTarget(Number(messageId));
      const rec = target.record;
      if (!rec) return false;
      const source = String(getRecordText(rec) || '');
      const shellRe = new RegExp(
        `<${LIVE_REVIEW_SHELL_TAG}\\s+id="${escapeRegex(String(reviewId).trim())}"(?:\\s+mode="[^"]*")?\\s*>[\\s\\S]*?<\\/${LIVE_REVIEW_SHELL_TAG}>`,
        'i',
      );
      if (!shellRe.test(source)) {
        log.warn('未找到可持久化的审核壳标签', { messageId, reviewId, mode });
        return false;
      }
      const nextText = source.replace(shellRe, buildLiveReviewShell(reviewId, mode, reviewText));
      if (nextText === source) return false;
      applyRecordText(rec, nextText);
      const io = getChatPersistenceFns(target.context);
      if (io.saveChat) await io.saveChat();
      log.debug('已持久化统一审核壳标签', { messageId, reviewId, mode });
      return true;
    } catch (e) {
      log.warn('持久化统一审核壳标签失败：', e);
      return false;
    }
  }

  // ---- 正则常量（遗留：仅用于 LEGACY_REVIEW_REGEX_IDS，主要常量已迁移到 schemes/default.js） ----
  const REVIEW_HIDE_REGEX_NAME = `${SCRIPT_ID}_review_hide`;
  const NOTE_STRIP_REGEX_NAME = `${SCRIPT_ID}_note_strip`;
  const REVIEW_SHELL_ISSUE_PROMPT_REGEX_NAME = `${SCRIPT_ID}_review_shell_issue_prompt`;
  const REVIEW_SHELL_NONISSUE_PROMPT_REGEX_NAME = `${SCRIPT_ID}_review_shell_nonissue_prompt`;
  // 遗留正则 ID 集合（用于清理升级）
  const LEGACY_REVIEW_REGEX_IDS = new Set([
    REVIEW_HIDE_REGEX_NAME,
    NOTE_STRIP_REGEX_NAME,
    REVIEW_SHELL_ISSUE_PROMPT_REGEX_NAME,
    REVIEW_SHELL_NONISSUE_PROMPT_REGEX_NAME,
  ]);
  // 点单模式（本地常量，不需要从 schemes 导入）
  const ORDER_FIND = '/【点单[：:][^】]*】/g';

  // defaultRegexCards 已移至 src/schemes/default.js 的 DEFAULT_REGEXES
  // 此处保留兼容包装，返回 DEFAULT_REGEXES 的克隆
  function defaultRegexCards() {
    return structuredCloneSafe(DEFAULT_REGEXES);
  }

  function updateLiveReviewPanel(reviewId, patch = {}) {
    const version = patch.version || (liveReviewPatchVersions.get(reviewId) || 0) + 1;
    const latestVersion = liveReviewPatchVersions.get(reviewId) || 0;
    if ((patch.version || 0) && patch.version < latestVersion) {
      traceLiveReview('panel:update-skip-stale', {
        reviewId,
        patchVersion: patch.version,
        latestVersion,
        state: patch.state,
        phase: patch.phase,
      });
      return;
    }
    liveReviewPatchVersions.set(reviewId, version);
    setLiveReviewState(reviewId, patch);
    traceLiveReview('panel:update', {
      reviewId,
      state: patch.state,
      phase: patch.phase,
      retryIndex: patch.retryIndex || 0,
      version,
    });
  }

  function makeLiveReviewId(messageId) {
    return `${LIVE_REVIEW_ID_PREFIX}${messageId}`;
  }

  function createLiveReviewTarget(messageId, existingReviewId = '') {
    const targetMessageId = Number(messageId);
    if (!Number.isInteger(targetMessageId) || targetMessageId < 0) return null;
    const reviewId = String(existingReviewId || '').trim() || makeLiveReviewId(targetMessageId);
    if (completedLiveReviews.has(reviewId)) return null;
    liveReviewPatchVersions.set(reviewId, 0);
    updateLiveReviewPanel(reviewId, {
      mode: 'live',
      state: 'Queued',
      phase: 'Agent queued review',
      model: CONFIG.api && CONFIG.api.model,
      content: 'Waiting for reviewer task...',
      finalText: '',
    });
    traceLiveReview('target:create', { messageId: targetMessageId, reviewId });
    return { messageId: targetMessageId, reviewId, createdAt: Date.now() };
  }

  async function generateRawWithLiveEvents(request, handlers = {}) {
    handlers = handlers || {};
    const rawFn = typeof handlers.generateRaw === 'function'
      ? handlers.generateRaw
      : (typeof generateRaw !== 'undefined' ? generateRaw : null);
    const stops = [];
    let streamCount = 0;
    let lastFullText = '';
    let idleTimer = null;
    let resolveEventResult = null;
    const clearIdleTimer = () => {
      if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
    };
    const eventResultPromise = new Promise(resolve => {
      resolveEventResult = (source, text) => {
        const finalText = String(text || lastFullText || '');
        if (!finalText.trim()) return;
        clearIdleTimer();
        traceLiveReview('stream:event-result-resolved', {
          generationId: request.generation_id,
          source,
          textLength: finalText.length,
        });
        resolve({ source, text: finalText });
      };
    });
    if (typeof eventOn === 'function' && typeof iframe_events !== 'undefined') {
      traceLiveReview('stream:subscribe', {
        generationId: request.generation_id,
        hasGenerationStarted: !!iframe_events.GENERATION_STARTED,
        hasStreamFully: !!iframe_events.STREAM_TOKEN_RECEIVED_FULLY,
        hasGenerationEnded: !!iframe_events.GENERATION_ENDED,
      });
      stops.push(eventOn(iframe_events.GENERATION_STARTED, (generationId) => {
        if (generationId === request.generation_id) {
          traceLiveReview('stream:event-generation-started', { generationId });
          if (handlers.onStart) handlers.onStart();
        }
      }));
      stops.push(eventOn(iframe_events.STREAM_TOKEN_RECEIVED_FULLY, (text, generationId) => {
        if (generationId === request.generation_id) {
          streamCount++;
          lastFullText = String(text || '');
          traceLiveReview('stream:event-token-fully', {
            generationId,
            streamCount,
            textLength: lastFullText.length,
          });
          if (handlers.onStream) handlers.onStream(text);
          clearIdleTimer();
          idleTimer = setTimeout(() => {
            try {
              parseWaiterJson(lastFullText);
              if (resolveEventResult) resolveEventResult('stream_idle', lastFullText);
            } catch (e) {
              traceLiveReview('stream:idle-json-not-ready', {
                generationId: request.generation_id,
                textLength: lastFullText.length,
                message: e && e.message || String(e),
              });
            }
          }, getStreamIdleFinalizeMs());
        }
      }));
      stops.push(eventOn(iframe_events.GENERATION_ENDED, (text, generationId) => {
        if (generationId === request.generation_id) {
          const finalText = String(text || lastFullText || '');
          traceLiveReview('stream:event-generation-ended', {
            generationId,
            textLength: finalText.length,
          });
          if (resolveEventResult) resolveEventResult('generation_ended_event', finalText);
        }
      }));
    } else {
      traceLiveReview('stream:subscribe-skipped', {
        hasEventOn: typeof eventOn === 'function',
        hasIframeEvents: typeof iframe_events !== 'undefined',
      });
    }
    try {
      if (typeof rawFn !== 'function') throw new Error('generateRaw 不可用');
      const rawPromise = rawFn(request)
        .then(result => {
          const text = typeof result === 'string' ? result : (result && result.content) || String(result ?? '');
          traceLiveReview('stream:generateRaw-resolved', {
            generationId: request.generation_id,
            textLength: text.length,
          });
          return { source: 'generateRaw', text };
        })
        .catch(error => {
          traceLiveReview('stream:generateRaw-rejected', {
            generationId: request.generation_id,
            message: error && error.message || String(error),
            fallbackLength: lastFullText.length,
          });
          if (lastFullText.trim() && isStoppedGenerationError(error)) {
            return { source: 'generateRaw_rejected_fallback', text: lastFullText };
          }
          throw error;
        });
      const result = await Promise.race([rawPromise, eventResultPromise]);
      const text = result && result.text || '';
      traceLiveReview('stream:finish', {
        generationId: request.generation_id,
        streamCount,
        source: result && result.source || '',
        resultLength: text.length,
      });
      return text;
    } finally {
      clearIdleTimer();
      stops.forEach(stop => { try { stop && stop.stop && stop.stop(); } catch (_) {} });
    }
  }

  const BUILTIN_REGEX_IDS = new Set([ORDER_REGEX_NAME]);
  function isBuiltinRegex(card) { return !!(card && (card.builtin || BUILTIN_REGEX_IDS.has(card.id))); }

  // ---- 用户自定义正则：ST 卡片格式（见 正则样式.json） <-> 酒馆 TavernRegex ----
  // placement 枚举：1=用户输入 2=AI输出 3=快捷命令 5=世界书 6=推理
  function uuid() {
    try { if (crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (_) {}
    return 'rx-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function newRegexCard() {
    return {
      id: uuid(), scriptName: '新建正则', findRegex: '', replaceString: '',
      trimStrings: [], placement: [2], disabled: false,
      markdownOnly: true, promptOnly: false, runOnEdit: false,
      substituteRegex: 0, minDepth: null, maxDepth: null,
    };
  }

  // 规范化任意导入对象 → 内部卡片
  function normalizeRegexCard(o) {
    if (!o || typeof o !== 'object') return null;
    const pl = Array.isArray(o.placement) ? o.placement.map(Number).filter(n => !isNaN(n)) : [2];
    return {
      id: typeof o.id === 'string' && o.id ? o.id : uuid(),
      scriptName: String(o.scriptName || o.script_name || '未命名正则'),
      findRegex: String(o.findRegex || o.find_regex || ''),
      replaceString: String(o.replaceString || o.replace_string || ''),
      trimStrings: Array.isArray(o.trimStrings) ? o.trimStrings.slice() : (Array.isArray(o.trim_strings) ? o.trim_strings.slice() : []),
      placement: pl.length ? pl : [2],
      disabled: !!o.disabled,
      markdownOnly: o.markdownOnly !== undefined ? !!o.markdownOnly : true,
      promptOnly: !!o.promptOnly,
      runOnEdit: !!o.runOnEdit,
      substituteRegex: Number(o.substituteRegex) || 0,
      minDepth: (o.minDepth === null || o.minDepth === undefined || o.minDepth === '') ? null : Number(o.minDepth),
      maxDepth: (o.maxDepth === null || o.maxDepth === undefined || o.maxDepth === '') ? null : Number(o.maxDepth),
    };
  }

  function cardToTavernRegex(card) {
    const pl = Array.isArray(card.placement) ? card.placement : [];
    const neither = !card.markdownOnly && !card.promptOnly;
    return {
      id: card.id, script_name: card.scriptName || '未命名正则', enabled: !card.disabled,
      find_regex: card.findRegex || '', replace_string: card.replaceString || '',
      trim_strings: Array.isArray(card.trimStrings) ? card.trimStrings : [],
      source: {
        user_input: pl.includes(1), ai_output: pl.includes(2),
        slash_command: pl.includes(3), world_info: pl.includes(5),
      },
      destination: { display: !!card.markdownOnly || neither, prompt: !!card.promptOnly || neither },
      run_on_edit: !!card.runOnEdit,
      min_depth: (card.minDepth === null || card.minDepth === undefined) ? null : Number(card.minDepth),
      max_depth: (card.maxDepth === null || card.maxDepth === undefined) ? null : Number(card.maxDepth),
    };
  }

  function getRegexes() { return Array.isArray(CONFIG.regexes) ? CONFIG.regexes : (CONFIG.regexes = []); }
  function findRegexCard(id) { return getRegexes().find(c => c.id === id) || null; }

  function desiredRegexes() {
    if (!CONFIG.regexEnabled) return []; // 总开关关闭：移除脚本全部正则
    return getRegexes().map(cardToTavernRegex);
  }

  // 本脚本管理的酒馆正则 id 集合（列表内全部正则的 id + 名称）
  function managedRegexIds() {
    const ids = new Set(BUILTIN_REGEX_IDS);
    getRegexes().forEach(c => { ids.add(c.id); ids.add(c.scriptName); });
    return ids;
  }

  function regexEq(a, b) {
    return a && b && a.enabled === b.enabled && a.replace_string === b.replace_string
      && a.find_regex === b.find_regex && a.min_depth === b.min_depth && a.max_depth === b.max_depth
      && a.destination.display === b.destination.display && a.destination.prompt === b.destination.prompt
      && a.source.user_input === b.source.user_input && a.source.ai_output === b.source.ai_output
      && a.source.slash_command === b.source.slash_command && a.source.world_info === b.source.world_info
      && a.run_on_edit === b.run_on_edit && a.script_name === b.script_name;
  }

  // 防抖调度：把短时间内的多次正则改动合并成一次"应用"，避免每改一条就触发整聊天重载卡顿
  let _syncTimer = null;
  function syncRegexes(delay = 600) {
    if (_syncTimer) { clearTimeout(_syncTimer); _syncTimer = null; }
    if (delay <= 0) return applyRegexesNow();
    _syncTimer = setTimeout(() => { _syncTimer = null; applyRegexesNow(); }, delay);
  }

  async function applyRegexesNow() {
    if (typeof getTavernRegexes !== 'function' || typeof updateTavernRegexesWith !== 'function') {
      log.warn('酒馆正则 API 不可用，隔离/可见性未生效'); return;
    }
    const desired = desiredRegexes();
    try {
      const current = getTavernRegexes({ type: 'global' });
      const ours = managedRegexIds();
      // 比对：所有 desired 都已存在且一致，且 current 里没有多余的"我们的" id
      const allMatch = desired.every(d => regexEq(current.find(r => r.id === d.id || r.script_name === d.script_name), d));
      const noStale = current.filter(r => ours.has(r.id) || ours.has(r.script_name)).length === desired.length;
      if (allMatch && noStale) return; // 无变化，避免触发整聊天重载
      await updateTavernRegexesWith((regexes) => {
        return regexes.filter(r => !(ours.has(r.id) || ours.has(r.script_name))).concat(desired);
      }, { type: 'global' });
      log.info('正则已同步（隔离 + 自定义）');
    } catch (e) { log.warn('同步正则失败：', e); }
  }

  async function removeRegexes() {
    if (typeof getTavernRegexes !== 'function' || typeof updateTavernRegexesWith !== 'function') return;
    // 卸载时移除本脚本注入到酒馆全局的正则；方案仍在脚本变量，副 API 连接在本机缓存，下次启动会重新同步。
    try {
      const ours = managedRegexIds();
      const current = getTavernRegexes({ type: 'global' });
      if (!current.some(r => ours.has(r.id) || ours.has(r.script_name))) return;
      await updateTavernRegexesWith((regexes) => regexes.filter(r => !(ours.has(r.id) || ours.has(r.script_name))), { type: 'global' });
      log.info('已移除本脚本注入的酒馆正则');
    } catch (e) { /* best-effort */ }
  }

  let lastInjection = null;
  function clearInjection() {
    if (lastInjection) { try { lastInjection.uninject(); } catch (_) {} lastInjection = null; }
  }

  // 解析可用的 injectPrompts（TavernHelper 暴露的全局函数）
  function resolveInjectFn() {
    try { if (typeof injectPrompts === 'function') return injectPrompts; } catch (_) {}
    try { const w = getCore().win; if (w && typeof w.injectPrompts === 'function') return w.injectPrompts; } catch (_) {}
    try { const w = getCore().win; if (w && w.TavernHelper && typeof w.TavernHelper.injectPrompts === 'function') return w.TavernHelper.injectPrompts.bind(w.TavernHelper); } catch (_) {}
    return null;
  }

  // placement=depth：按深度临时注入（仅对下一次生成有效），保存句柄供 clearInjection 取消。
  function applyDepthInjection(depthItems) {
    if (!Array.isArray(depthItems) || !depthItems.length) return false;
    const inject = resolveInjectFn();
    if (!inject) { log.warn('injectPrompts 不可用，depth 注入跳过'); return false; }
    const prompts = depthItems.map((it, i) => ({
      id: `${SCRIPT_ID}_out_${it.id || i}`,
      position: 'in_chat',
      depth: Number(it.depth) || 0,
      role: ['system', 'user', 'assistant'].includes(it.role) ? it.role : 'system',
      content: String(it.content || ''),
    })).filter(p => p.content.trim());
    if (!prompts.length) return false;
    try {
      clearInjection();
      lastInjection = inject(prompts, { once: true });
      log.debug('已按深度注入输出模块', { count: prompts.length });
      return true;
    } catch (e) { log.warn('depth 注入失败：', e); return false; }
  }

  // placement=assistant_end：把内容写进最近一条 assistant 楼层正文末尾（先 strip 旧块再追加，幂等）。
  function applyAssistantEndPlacement(text) {
    const clean = String(text || '').trim();
    if (!clean) return false;
    const target = getLastAssistantTarget();
    if (!target || !target.record) { log.warn('未找到 assistant 楼层，assistant_end 注入跳过'); return false; }
    try {
      const originalText = getRecordText(target.record);
      const nextText = appendAfterUserInputText(originalText, clean);
      if (String(nextText) === String(originalText || '')) return false;
      applyRecordText(target.record, nextText);
      emitMessageUpdated(target.index);
      log.debug('已把输出模块写入 assistant 楼层末尾', { index: target.index });
      return true;
    } catch (e) { log.warn('assistant_end 注入失败：', e); return false; }
  }

  // 统一应用「非用户输入后」的落点（assistant_end + depth）。user_after 仍走原有 suffix 链路。
  function applyExtraPlacements(built) {
    if (!built) return false;
    let any = false;
    if (built.assistantEnd) any = applyAssistantEndPlacement(built.assistantEnd) || any;
    if (built.depthItems && built.depthItems.length) any = applyDepthInjection(built.depthItems) || any;
    return any;
  }

  function getSillyEventApi() {
    const wins = [];
    try { wins.push(getCore().win); } catch (_) {}
    try { wins.push(window); } catch (_) {}
    try { if (window.parent && window.parent !== window) wins.push(window.parent); } catch (_) {}
    try { if (window.top && window.top !== window) wins.push(window.top); } catch (_) {}
    for (const w of wins) {
      try {
        const st = w && w.SillyTavern;
        const ctx = st && typeof st.getContext === 'function' ? st.getContext() : st;
        const eventSource = ctx && (ctx.eventSource || (st && st.eventSource));
        const eventTypes = ctx && (ctx.eventTypes || (st && st.eventTypes));
        if (eventSource && eventTypes) return { eventSource, eventTypes };
      } catch (_) {}
    }
    return { eventSource: null, eventTypes: null };
  }

  function bindDirectSillyEvent(eventName, handler) {
    const { eventSource, eventTypes } = getSillyEventApi();
    const evt = eventTypes && eventTypes[eventName];
    if (!eventSource || !evt || typeof eventSource.on !== 'function') return null;
    eventSource.on(evt, handler);
    return {
      stop: () => {
        try {
          if (typeof eventSource.off === 'function') eventSource.off(evt, handler);
          else if (typeof eventSource.removeListener === 'function') eventSource.removeListener(evt, handler);
        } catch (_) {}
      },
    };
  }

  async function buildAndConsumePendingAppendBlocks(options = {}) {
    const consume = options.consume !== false;
    const waitMs = Number.isFinite(Number(options.waitMs)) ? Math.max(0, Number(options.waitMs)) : 0;
    const deadline = waitMs > 0 ? Date.now() + waitMs : 0;
    while (waitMs > 0 && collector.hasPending(rt.token) && !collector.collectReady(rt.token).length && Date.now() < deadline) {
      await sleep(Math.min(120, Math.max(10, deadline - Date.now())));
    }
    const appendBlocks = [];
    let usedRules = false;
    let usedReady = false;
    let usedPending = false;
    let readySource = null;
    let pendingSource = null;

    const readyTasks = collector.collectReady(rt.token);
    const consumedTaskIds = readyTasks.map(t => t.id);
    readySource = readyTasks[0] || getReadyAppendSource();
    let result = readyTasks.find(t => t.kind === 'auto_worker' && t.result) ? readyTasks.find(t => t.kind === 'auto_worker' && t.result).result : (readyTasks[0] && readyTasks[0].result || null);
    let waitOutcome = readyTasks.length ? { type: 'ready', result, count: readyTasks.length } : null;
    if (readyTasks.length) usedReady = true;

    if (!readyTasks.length && collector.hasPending(rt.token)) {
      pendingSource = { token: rt.token, kind: 'collector' };
      waitOutcome = { type: 'pending', reason: 'tasks_not_finished' };
    } else if (!readyTasks.length && rt.pending) {
      const pending = rt.pending;
      pendingSource = pending;
      waitOutcome = pending.settled
        ? (pending.error ? { type: 'error', error: pending.error } : { type: 'pending_settled_no_cache' })
        : { type: 'pending', reason: 'waiter_not_finished' };
    }

    const autoWorkerResults = readyTasks.filter(t => t.kind === 'auto_worker' && t.result).map(t => t.result);
    if (!autoWorkerResults.length && result && result.kind !== 'delegated_worker') autoWorkerResults.push(result);
    if (rt.pendingRules) {
      usedRules = true;
      if (consume) rt.pendingRules = null;
    }

    // 按「输出模块」逐个渲染模板，分桶到各自落点。
    const outputsEnabled = !!(CONFIG.review && CONFIG.review.enabled);
    const buckets = { user_after: [], assistant_end: [], depth: [], live_panel: [] };
    const outputPreviews = [];
    const pushPlacement = (mod, text) => {
      const placement = runtimePlacement(OUTPUT_PLACEMENTS.includes(mod && mod.placement) ? mod.placement : 'user_after');
      if (placement === 'assistant_end') buckets.assistant_end.push(text);
      else if (placement === 'depth') buckets.depth.push({ content: text, depth: Number(mod && mod.depth) || 0, role: ['system', 'user', 'assistant'].includes(mod && mod.role) ? mod.role : 'system', id: String(mod && mod.id || '') });
      else if (placement === 'live_panel') {
        buckets.live_panel.push(text);
        return;
      }
      else if (placement === 'preflight') return;
      else buckets.user_after.push(text);
      appendBlocks.push(text);
    };
    const renderWorkerOutputs = (workerResult) => {
      if (!outputsEnabled) return;
      const preview = buildOutputModulePreview(workerResult, '', { mode: 'async' });
      outputPreviews.push(preview);
      for (const modPreview of preview.modules || []) {
        const text = String(modPreview.text || '').trim();
        if (!text) continue;
        const sourceMod = getReviewOutputs().find(mod => mod && mod.id === modPreview.id) || {};
        pushPlacement(sourceMod, text);
      }
    };
    // auto 单元 + order 单元（delegated_worker）产出统一走输出模块渲染。
    const allResults = autoWorkerResults.slice();
    for (const task of readyTasks) {
      if (task && task.kind === 'delegated_worker' && task.result) allResults.push(task.result);
    }
    for (const workerResult of allResults) renderWorkerOutputs(workerResult);
    const suffix = buckets.user_after.join('\n\n').trim();
    const assistantEnd = buckets.assistant_end.join('\n\n').trim();
    const depthItems = buckets.depth;
    const livePanel = buckets.live_panel.join('\n\n').trim();
    const outputPreview = {
      at: nowDebugTime(),
      source: 'auto',
      outputPreviews,
      appendBlocks,
      suffix,
      assistantEnd,
      depthItems,
      livePanel,
    };
    setDebugState({ nextOutputPreview: outputPreview });
    return { appendBlocks, suffix, assistantEnd, depthItems, waitOutcome, result, usedRules, usedReady, usedPending, readySource, pendingSource, consumedTaskIds, outputPreview };
  }

  // 读取当前待消费的点单关键字（pendingRules 可能在上面已被 consume 置空，这里取消费前的快照）
  function readySourcePendingRulesOrders() {
    return (rt.pendingRules && Array.isArray(rt.pendingRules.orders)) ? rt.pendingRules.orders : (rt._lastPendingRulesOrders || []);
  }

  function resolveSentUserTarget(messageId) {
    const byId = resolveChatTarget(messageId);
    if (byId && byId.record && isUserRecord(byId.record)) return byId;
    const latest = getLastUserTarget();
    if (latest && latest.record) return latest;
    return byId || { context: null, chat: null, index: -1, record: null };
  }

  async function appendPendingToSentUserMessage(messageId) {
    if (rt.appendInFlight) return rt.appendInFlight;
    rt.appendInFlight = (async () => {
      setDebugState({
        lastAppend: {
          at: nowDebugTime(),
          phase: 'MESSAGE_SENT 写入用户楼层',
          type: 'message_sent',
          dryRun: false,
          skipped: '',
          pending: hasPendingAppendState(),
          ready: !!rt.readyAppend,
          pendingRules: !!rt.pendingRules,
          waitOutcome: '',
          appendBlocks: [],
          suffix: '',
          appendResult: null,
        },
      });
      if (!CONFIG.enabled) {
        setDebugState({ lastAppend: Object.assign({}, debugState.lastAppend || {}, { at: nowDebugTime(), skipped: 'disabled' }) });
        return null;
      }
      const built = await buildAndConsumePendingAppendBlocks({ consume: false, waitMs: getAppendWaitTimeoutMs() });
      const target = resolveSentUserTarget(messageId);
      let appendResult = null;
      let userApplied = false;
      if (built.suffix && target && target.record && isUserRecord(target.record)) {
        const originalText = getRecordText(target.record);
        const nextText = appendAfterUserInputText(originalText, built.suffix);
        applyRecordText(target.record, nextText);
        emitMessageUpdated(target.index);
        if (String(getSendTextareaValue() || '') === String(originalText || '')) setSendTextareaValue('');
        userApplied = true;
        appendResult = {
          ok: true,
          target: 'message_sent_user_message',
          messageIndex: target.index,
          beforeLength: String(originalText || '').length,
          afterLength: nextText.length,
        };
        log.debug('已在 MESSAGE_SENT 后追加审核块到用户楼层', appendResult);
      }
      const extraApplied = applyExtraPlacements(built);
      const panelOnlyHandled = !!built.livePanel;
      if (userApplied || extraApplied || panelOnlyHandled) {
        consumeBuiltAppendState(built);
        if (!appendResult) appendResult = { ok: true, target: extraApplied ? 'message_sent_extra_only' : 'message_sent_panel_only', messageIndex: target && target.index };
      } else {
        appendResult = {
          ok: false,
          target: built.suffix ? 'message_sent_user_not_found'
            : ((built.assistantEnd || (built.depthItems && built.depthItems.length)) ? 'message_sent_extra_failed' : 'empty_suffix'),
          messageIndex: target && target.index,
        };
      }
      setDebugState({
        lastAppend: Object.assign({}, debugState.lastAppend || {}, {
          at: nowDebugTime(),
          phase: appendResult.ok
            ? 'MESSAGE_SENT 写入完成'
            : (built.waitOutcome && built.waitOutcome.type === 'pending' ? '副API未完成，留待下次' : 'MESSAGE_SENT 无可写入内容'),
          waitOutcome: built.waitOutcome && built.waitOutcome.type || '',
          waitReason: built.waitOutcome && built.waitOutcome.reason || '',
          waitError: built.waitOutcome && built.waitOutcome.error ? (built.waitOutcome.error.message || String(built.waitOutcome.error)) : '',
          result: built.result || null,
          ready: !!rt.readyAppend,
          appendBlocks: built.appendBlocks,
          suffix: built.suffix,
          appendResult,
        }),
      });
      return appendResult;
    })().finally(() => {
      rt.appendInFlight = null;
    });
    return rt.appendInFlight;
  }

  let _tavernGenerateHookInstalled = false;
  let _originalTavernHelperGenerate = null;
  let _tavernGenerateHookFn = null;
  let _tavernGenerateHookRetryTimer = null;
  function installTavernGenerateHook() {
    if (_tavernGenerateHookInstalled) return;
    let win = null;
    try { win = getCore().win || window; } catch (_) { win = window; }
    const th = win && win.TavernHelper;
    if (!th || typeof th.generate !== 'function') return;
    _originalTavernHelperGenerate = th.generate;
    _tavernGenerateHookFn = async function (...args) {
      const option = args[0] || {};
      try {
        if (CONFIG.enabled && !isPreflightEnabled() && !(option && option.automatic_trigger) && !(option && option.quiet_prompt)) {
          setDebugState({
            lastAppend: {
              at: nowDebugTime(),
              phase: 'TavernHelper.generate hook',
              type: 'tavernhelper',
              dryRun: false,
              skipped: '',
              pending: hasPendingAppendState(),
              ready: !!rt.readyAppend,
              pendingRules: !!rt.pendingRules,
              waitOutcome: '',
              appendBlocks: [],
              suffix: '',
              appendResult: null,
            },
          });
          clearInjection();
          // 不在此处统一 clearInjection：depth 注入用 once:true 自动过期，applyDepthInjection 内部会先清旧的，
          // 避免把 MESSAGE_SENT 本轮刚设好的 depth 注入误清掉。
          const built = await buildAndConsumePendingAppendBlocks({ consume: false, waitMs: getAppendWaitTimeoutMs() });
          setDebugState({
            lastAppend: Object.assign({}, debugState.lastAppend || {}, {
              at: nowDebugTime(),
              phase: built.suffix
                ? 'TavernHelper.generate 写回'
                : (built.waitOutcome && built.waitOutcome.type === 'pending' ? '副API未完成，留待下次' : 'TavernHelper.generate 无可追加内容'),
              waitOutcome: built.waitOutcome && built.waitOutcome.type || '',
              waitReason: built.waitOutcome && built.waitOutcome.reason || '',
              waitError: built.waitOutcome && built.waitOutcome.error ? (built.waitOutcome.error.message || String(built.waitOutcome.error)) : '',
              result: built.result || null,
              ready: !!rt.readyAppend,
              appendBlocks: built.appendBlocks,
              suffix: built.suffix,
            }),
          });
          if (built.suffix) {
            const appendResult = appendToCurrentUserInput(option, built.suffix);
            const extraApplied = applyExtraPlacements(built);
            if ((appendResult && appendResult.ok) || extraApplied) consumeBuiltAppendState(built);
            setDebugState({
              lastAppend: Object.assign({}, debugState.lastAppend || {}, {
                at: nowDebugTime(),
                ready: !!rt.readyAppend,
                appendResult,
              }),
            });
          } else {
            const extraApplied = applyExtraPlacements(built);
            if (extraApplied || built.livePanel) consumeBuiltAppendState(built);
          }
        }
      } catch (e) {
        log.warn('TavernHelper.generate 追加审核意见失败：', e);
        setDebugState({
          lastAppend: Object.assign({}, debugState.lastAppend || {}, {
            at: nowDebugTime(),
            phase: 'TavernHelper.generate 追加失败',
            waitError: e && e.message || String(e),
          }),
        });
      }
      return _originalTavernHelperGenerate.apply(this, args);
    };
    th.generate = _tavernGenerateHookFn;
    _tavernGenerateHookInstalled = true;
    log.debug('TavernHelper.generate hook 已安装');
  }

  function scheduleTavernGenerateHookInstall(retry = 0) {
    if (_tavernGenerateHookInstalled) return;
    scheduleTavernGenerateHookInstall();
    if (_tavernGenerateHookInstalled || retry >= 40) return;
    if (_tavernGenerateHookRetryTimer) clearTimeout(_tavernGenerateHookRetryTimer);
    _tavernGenerateHookRetryTimer = setTimeout(() => {
      _tavernGenerateHookRetryTimer = null;
      scheduleTavernGenerateHookInstall(retry + 1);
    }, 300);
  }

  // 卸载 TavernHelper.generate hook 并复位相关状态（拆模块后供 render.js 的 cleanup 调用，
  // 因为这些 let 是本模块私有，跨模块不能直接重新赋值）。
  function teardownTavernGenerateHook() {
    if (_tavernGenerateHookRetryTimer) { clearTimeout(_tavernGenerateHookRetryTimer); _tavernGenerateHookRetryTimer = null; }
    try {
      const { win } = getCore();
      if (_tavernGenerateHookInstalled && win && win.TavernHelper && win.TavernHelper.generate === _tavernGenerateHookFn && _originalTavernHelperGenerate) {
        win.TavernHelper.generate = _originalTavernHelperGenerate;
      }
    } catch (_) {}
    _tavernGenerateHookInstalled = false;
    _originalTavernHelperGenerate = null;
    _tavernGenerateHookFn = null;
  }

  // 取消未触发的正则同步定时器（同上，_syncTimer 本模块私有）。
  function cancelSyncTimer() {
    if (_syncTimer) { clearTimeout(_syncTimer); _syncTimer = null; }
  }

  // ---- 事件接线（运行时） ----
  const _eventOffs = [];

  function normalizeChatFileName(name) {
    const s = String(name || '').trim();
    return (!s || s === 'null' || s === 'undefined') ? '' : s;
  }

  function registerAgentEvents() {
    installLiveReviewStateBridge();
    installAcuDataBridge();
    installTavernGenerateHook();
    // Tier 2（unit-field-store Req 10/13）：启动时把当前库快照装载进内存，供 AcuStage.db 只读查询。
    try { ensureDbLoaded(); } catch (e) { log.warn('[Tier2] 启动装载数据库失败：', e); }
    rt.preflightObservedChatLength = getCurrentChatLength();
    rt.autoFloor = createAutoFloorState(countAiFloors(getChatMessagesSnapshot()));
    // (A) turn N 结束 → 读点单（备规则）+ 异步跑服务员（审核+菜单）
    const afterGenerationHandler = async (message_id) => {
      if (!CONFIG.enabled) return;
      if (isPreflightEnabled()) return;
      const myToken = ++rt.token;
      traceLiveReview('generation-ended:received', { messageId: message_id, token: myToken });

      const cleanResult = await ensureMessageTagsFixed(message_id);
      const reviewTarget = getReviewableGenerationTarget(message_id);
      traceLiveReview('generation-ended:reviewable-count', {
        messageId: message_id,
        ok: reviewTarget.ok,
        charCount: reviewTarget.charCount || 0,
        cleanerReason: cleanResult && cleanResult.reason || '',
      });
      setDebugState({
        lastCount: {
          at: nowDebugTime(),
          messageId: message_id,
          token: myToken,
          cleanerReason: cleanResult && cleanResult.reason || '',
          cleanerChanged: cleanResult && cleanResult.changed,
          ok: !!reviewTarget.ok,
          reason: reviewTarget.reason || '',
          charCount: reviewTarget.charCount || 0,
          source: reviewTarget.countInfo && reviewTarget.countInfo.source || '',
          sample: reviewTarget.countInfo && reviewTarget.countInfo.sample || '',
          recordLength: reviewTarget.countInfo && reviewTarget.countInfo.recordLength || 0,
          domLength: reviewTarget.countInfo && reviewTarget.countInfo.domLength || 0,
          targetIndex: reviewTarget.target && reviewTarget.target.index,
          targetSource: reviewTarget.target && reviewTarget.target.source || '',
          reviewId: reviewTarget.reviewId || '',
        },
      });
      if (!reviewTarget.ok) {
        rt.pending = null;
        if (reviewTarget.reviewId) {
          const skipText = `本轮未启动副 API：${reviewTarget.reason || 'not_reviewable'}`;
          updateLiveReviewPanel(reviewTarget.reviewId, {
            mode: 'failed',
            state: 'Skipped',
            phase: 'Not reviewable',
            model: CONFIG.api && CONFIG.api.model,
            content: skipText,
            finalText: '',
          });
          persistLiveReviewShell(reviewTarget.target && reviewTarget.target.index >= 0 ? reviewTarget.target.index : message_id, reviewTarget.reviewId, 'failed', skipText);
        }
        traceLiveReview('generation-ended:skip-review', {
          messageId: message_id,
          reason: reviewTarget.reason,
          charCount: reviewTarget.charCount || 0,
        });
        return;
      }
      const targetMessageId = reviewTarget.target && reviewTarget.target.index >= 0
        ? reviewTarget.target.index
        : Number(message_id);
      const cleanupEvery = 50;
      if (cleanupEvery > 0 && targetMessageId > 0 && targetMessageId % cleanupEvery === 0) {
        cleanupStageVars(targetMessageId, 50);
      }
      const liveReviewId = reviewTarget.reviewId || makeLiveReviewId(targetMessageId);

      // 1. 点单：读本轮主AI输出里的【点单:xxx】 → 派发 order 单元。
      let parsedOrders = [];
      try {
        parsedOrders = parseOrders(getRecordText(reviewTarget.target.record));
        if (parsedOrders.length) {
          rt.pendingRules = { token: myToken, orders: parsedOrders };
          rt._lastPendingRulesOrders = parsedOrders;
          log.debug('检测到点单：', parsedOrders);
          dispatchSpecialists(parsedOrders, myToken, targetMessageId, 0);
        }
      } catch (e) { log.warn('解析点单失败：', e); }

      // 2. 异步跑 auto 单元（按 AI 楼层 everyN）。新楼层按间隔计；同楼层重新生成/新 swipe 回滚后重跑本层已跑过的单元。
      const autoCandidates = getUnits().filter(u => u && u.enabled !== false && isSelfDriven(u) && u.trigger && u.trigger.type === 'auto');
      const totalAiFloors = countAiFloors(getChatMessagesSnapshot());
      const rerunSameFloor = rt.autoRerunSameFloor === true;
      rt.autoRerunSameFloor = false;
      const synced = syncAutoFloorTotal(rt.autoFloor, totalAiFloors);
      const picked = (!synced.grew && rerunSameFloor)
        ? collectRerunAutoUnits(synced.state, autoCandidates)
        : collectDueAutoUnits(rt.autoFloor, autoCandidates, totalAiFloors);
      rt.autoFloor = picked.state;
      const dueUnits = picked.due;
      // post 管家（design 增补 A.4，Req 12.6）：正文后决策，其排程激活汇入异步追加管线（只 schedule，不回产出）。
      const postSteward = getStewards().post;
      if (postSteward) {
        (async () => {
          try {
            const decision = await runSteward(postSteward, {}, myToken);
            const sched = decision.scheduleUnits || [];
            if (sched.length) {
              const plan = sched.map(u => ({ unit: u, keyword: u.trigger.keyword || u.id, args: '' }));
              dispatchUnitPlan(plan, myToken, targetMessageId, 200);
            }
          } catch (e) { log.warn('post 管家决策失败：', e); }
        })();
      }
      if (!dueUnits.length) {
        rt.pending = null;
        traceLiveReview('generation-ended:skip-review', {
          messageId: targetMessageId,
          reason: 'no_auto_unit_due',
        });
        return;
      }
      const promises = dueUnits.slice(0, getConcurrencyLimit()).map((autoUnit, index) => {
        const autoTaskId = `${SCRIPT_ID}_auto_task_${myToken}_${index}_${Date.now()}`;
        collector.add({
          id: autoTaskId,
          token: myToken,
          basisMsgId: targetMessageId,
          kind: 'auto_worker',
          specialistId: autoUnit.id,
          order: index,
          createdAt: Date.now(),
        });
        const rawPromise = (async () => {
          const liveReview = index === 0 ? createLiveReviewTarget(targetMessageId, liveReviewId) : null;
          traceLiveReview('generation-ended:target-ready', {
            messageId: targetMessageId,
            charCount: reviewTarget.charCount,
            reviewId: liveReview && liveReview.reviewId || '',
            unitId: autoUnit.id,
          });
          return runAutoUnit({ liveReview, token: myToken, enqueue: false, worker: autoUnit });
        })();
        return rawPromise.then(
          result => {
            if (result) {
              collector.settle(autoTaskId, { result });
            } else {
              collector.settle(autoTaskId, { error: new Error('auto_unit_empty_result') });
            }
            return result;
          },
          error => {
            collector.settle(autoTaskId, { error });
            log.warn('auto 单元任务失败：', error);
            return null;
          },
        );
      });
      const promise = Promise.all(promises);
      rt.pending = { token: myToken, promise, basisMsgId: targetMessageId, taskId: `${SCRIPT_ID}_auto_batch_${myToken}`, settled: false, result: null, error: null };
      promise.finally(() => {
        if (rt.pending && rt.pending.taskId === `${SCRIPT_ID}_auto_batch_${myToken}`) rt.pending = null;
      });
      log.debug('已启动 auto 单元 token=', myToken, dueUnits.map(w => w.id));

      // 3. 产出不再追加到上一条 AI 楼层；下一轮发送前会追加到用户输入之后。
    };
    _eventOffs.push(
      typeof eventMakeLast === 'function'
        ? eventMakeLast(tavern_events.GENERATION_ENDED, afterGenerationHandler)
        : eventOn(tavern_events.GENERATION_ENDED, afterGenerationHandler),
    );

    if (tavern_events.MESSAGE_SENT) {
      _eventOffs.push(eventOn(tavern_events.MESSAGE_SENT, (messageId) => {
        if (isPreflightEnabled()) {
          markPreflightCandidate(messageId);
          return;
        }
        appendPendingToSentUserMessage(messageId).catch(e => {
          log.warn('MESSAGE_SENT 追加审核块失败：', e);
        });
      }));
    }
    const directMessageSentOff = bindDirectSillyEvent('MESSAGE_SENT', (messageId) => {
      if (isPreflightEnabled()) {
        markPreflightCandidate(messageId);
        return;
      }
      appendPendingToSentUserMessage(messageId).catch(e => {
        log.warn('direct MESSAGE_SENT 追加审核块失败：', e);
      });
    });
    if (directMessageSentOff) _eventOffs.push(directMessageSentOff);
    setDebugState({
      directEvents: Object.assign({}, debugState.directEvents || {}, {
        messageSent: !!directMessageSentOff,
      }),
    });

    const userRenderedHandler = async (messageId) => {
      if (!isPreflightEnabled()) return;
      await runPreflightBarrier(messageId);
    };
    if (tavern_events.USER_MESSAGE_RENDERED) {
      _eventOffs.push(eventOn(tavern_events.USER_MESSAGE_RENDERED, userRenderedHandler));
    } else {
      const directUserRenderedOff = bindDirectSillyEvent('USER_MESSAGE_RENDERED', userRenderedHandler);
      if (directUserRenderedOff) _eventOffs.push(directUserRenderedOff);
    }

    // (B) turn N+1 发送前 → 把规则（上轮点单）+ 审核 + 菜单追加到用户输入之后。
    // 使用 makeLast，避免数据库脚本等发送前拦截在我们之后覆盖用户输入。
    const beforeGenerateAppendHandler = async (type, option, dry_run) => {
      setDebugState({
        lastAppend: {
          at: nowDebugTime(),
          phase: '进入发送前追加',
          type,
          dryRun: !!dry_run,
          skipped: '',
          pending: hasPendingAppendState(),
          ready: !!rt.readyAppend,
          pendingRules: !!rt.pendingRules,
          waitOutcome: '',
          appendBlocks: [],
          suffix: '',
          appendResult: null,
        },
      });
      if (!dry_run && String(type || '') === 'regenerate') {
        markSameFloorAutoRerun('regenerate');
        invalidate('regenerate');
        rollbackRegeneratingFloor();
      }
      if (!CONFIG.enabled || dry_run) return;
      if (isPreflightEnabled()) {
        setDebugState({ lastAppend: Object.assign({}, debugState.lastAppend || {}, { at: nowDebugTime(), skipped: 'preflight_enabled' }) });
        return;
      }
      if (option && option.automatic_trigger) {
        setDebugState({ lastAppend: Object.assign({}, debugState.lastAppend || {}, { at: nowDebugTime(), skipped: 'automatic_trigger' }) });
        return;
      }
      if (type === 'quiet' || (option && option.quiet_prompt)) {
        setDebugState({ lastAppend: Object.assign({}, debugState.lastAppend || {}, { at: nowDebugTime(), skipped: 'quiet' }) });
        return;
      }

      // 不在此处统一 clearInjection：避免把 MESSAGE_SENT 本轮刚设好的 depth 注入误清掉；
      // depth 注入用 once:true 自动过期，applyDepthInjection 内部也会先清旧的。
      if (rt.appendInFlight) {
        await rt.appendInFlight;
        if (!hasPendingAppendState()) {
          setDebugState({
            lastAppend: Object.assign({}, debugState.lastAppend || {}, {
              at: nowDebugTime(),
              phase: '发送前追加已由 MESSAGE_SENT 完成',
            }),
          });
          return;
        }
      }
      const built = await buildAndConsumePendingAppendBlocks({ consume: false, waitMs: getAppendWaitTimeoutMs() });
      setDebugState({
        lastAppend: Object.assign({}, debugState.lastAppend || {}, {
          at: nowDebugTime(),
          phase: built.appendBlocks.length
            ? '读取已完成缓存'
            : (built.livePanel ? '仅实时面板，无需写入上下文' : (built.waitOutcome && built.waitOutcome.type === 'pending' ? '副API未完成，留待下次' : '无已完成缓存')),
          waitOutcome: built.waitOutcome && built.waitOutcome.type || '',
          waitReason: built.waitOutcome && built.waitOutcome.reason || '',
          waitError: built.waitOutcome && built.waitOutcome.error ? (built.waitOutcome.error.message || String(built.waitOutcome.error)) : '',
          result: built.result || null,
          ready: !!rt.readyAppend,
        }),
      });

      if (built.appendBlocks.length) {
        const appendResult = built.suffix
          ? appendToCurrentUserInput(option, built.suffix, { preferLastUser: true })
          : { ok: false, target: 'empty_suffix' };
        const extraApplied = applyExtraPlacements(built);
        if ((appendResult && appendResult.ok) || extraApplied) consumeBuiltAppendState(built);
        setDebugState({
          lastAppend: Object.assign({}, debugState.lastAppend || {}, {
            at: nowDebugTime(),
            phase: '追加完成',
            ready: !!rt.readyAppend,
            appendBlocks: built.appendBlocks,
            suffix: built.suffix,
            appendResult,
          }),
        });
        if (!((appendResult && appendResult.ok) || extraApplied)) {
          log.warn('未找到可追加目标：用户输入/楼层/输入框/depth/assistant_end 均未命中');
        } else {
          log.debug('已应用本轮输出模块', {
            blockCount: built.appendBlocks.length,
            suffixLength: built.suffix.length,
            assistantEnd: !!built.assistantEnd,
            depthCount: built.depthItems ? built.depthItems.length : 0,
          });
        }
      } else {
        if (built.livePanel) consumeBuiltAppendState(built);
        setDebugState({
          lastAppend: Object.assign({}, debugState.lastAppend || {}, {
            at: nowDebugTime(),
            phase: built.livePanel ? '仅实时面板，无需写入上下文' : (built.waitOutcome && built.waitOutcome.type === 'pending' ? '副API未完成，留待下次' : '无可追加内容'),
            ready: !!rt.readyAppend,
            appendBlocks: [],
            suffix: '',
          }),
        });
      }
    };
    _eventOffs.push(
      typeof eventMakeLast === 'function'
        ? eventMakeLast(tavern_events.GENERATION_AFTER_COMMANDS, beforeGenerateAppendHandler)
        : eventOn(tavern_events.GENERATION_AFTER_COMMANDS, beforeGenerateAppendHandler),
    );
    const directAfterCommandsOff = bindDirectSillyEvent('GENERATION_AFTER_COMMANDS', beforeGenerateAppendHandler);
    if (directAfterCommandsOff) _eventOffs.push(directAfterCommandsOff);
    setDebugState({
      directEvents: Object.assign({}, debugState.directEvents || {}, {
        generationAfterCommands: !!directAfterCommandsOff,
      }),
    });

    // (C) 基准变化 → 作废暂存
    _eventOffs.push(eventOn(tavern_events.MESSAGE_SWIPED, () => {
      invalidate('swipe');
      if (currentFloorHasSwipeCheckpoint()) rt.autoRerunSameFloor = false;
      else markSameFloorAutoRerun('new-swipe');
      reloadWorkingSnapshotFromFloors('message-swiped');
    }));
    _eventOffs.push(eventOn(tavern_events.MESSAGE_EDITED, () => invalidate('edit')));
    _eventOffs.push(eventOn(tavern_events.MESSAGE_DELETED, () => {
      invalidate('delete');
      const synced = syncAutoFloorTotal(rt.autoFloor, countAiFloors(getChatMessagesSnapshot()));
      rt.autoFloor = synced.state;
      reloadWorkingSnapshotFromFloors('message-deleted');
    }));
    if (tavern_events.CHAT_CHANGED) {
      _eventOffs.push(eventOn(tavern_events.CHAT_CHANGED, (chatFileName) => {
        try { installAcuDataMacros(); } catch (_) {}
        const nextChat = normalizeChatFileName(chatFileName);
        const actualChange = !!nextChat && !!rt.currentChatFileName && nextChat !== rt.currentChatFileName;
        if (nextChat) rt.currentChatFileName = nextChat;
        if (actualChange) {
          invalidate('chat_changed');
          chatChangedReloadTries = 0;
          rt.preflightObservedChatLength = getCurrentChatLength();
          rt.autoFloor = createAutoFloorState(countAiFloors(getChatMessagesSnapshot()));
          enqueueDbCommit(async () => {
            acuDbLoadedKey = '';
            setAcuDb(createDatabase());
            await loadWorkingSnapshotNow({ reason: 'chat-changed' });
            notifyAcuDataChanged({ source: 'chat-changed', tables: [] });
          }).catch(err => log.warn('[Tier2] 切换聊天后重载数据库失败：', err));
        }
      }));
    }
  }

  // 拉取副 API 的模型列表
  async function fetchModelList(profile) {
    const api = profile || getApiProfileById('');
    const models = await getModelList({ apiurl: api.url, key: api.key });
    return Array.isArray(models) ? models : [];
  }



export {
  ACU_STAGE_BEAUTIFY_REGEX_NAME,
  ACU_STAGE_FIND,
  ACU_STAGE_FIND_CAP,
  ACU_STAGE_PROMPT_STRIP_REGEX_NAME,
  // unit-field-store: Tier 2 + 落点分派
  getAcuDb,
  setAcuDb,
  getActiveChatId,
  createRuntimeAcuDataApi,
  installAcuDataBridge,
  notifyAcuDataChanged,
  getDbBookName,
  getSelectedDbBookName,
  resolveDbBookName,
  syncWorldbookBindingKeys,
  ensureDbLoaded,
  persistAcuDb,
  rollbackLastDbUpdate,
  hasDbUndo,
  dispatchSinkOutputs,
  buildSinkEnv,
  buildUnitInputEntriesText,
  buildUnitDatabaseInputs,
  buildUnitExecutionPlan,
  BUILTIN_REGEX_IDS,
  CALCULATORS,
  DEBUG_EMPTY_TEXT,
  FORMAT_FIX_API_NAME,
  FORMAT_FIX_PROCESSING_IDS,
  LEGACY_LIVE_REVIEW_SHELL_TAG,
  LEGACY_LIVE_REVIEW_SLOT_TAG,
  LEGACY_REVIEW_REGEX_IDS,
  LIVE_REVIEW_BEAUTIFY_REGEX_NAME,
  LIVE_REVIEW_FIND,
  LIVE_REVIEW_FIND_CAP,
  LIVE_REVIEW_ID_PREFIX,
  LIVE_REVIEW_PROMPT_STRIP_REGEX_NAME,
  LIVE_REVIEW_SHELL_TAG,
  NEXT_INPUT_REVIEW_ID_PREFIX,
  NOTE_BEAUTIFY_REGEX_NAME,
  NOTE_FIND_CAP,
  NOTE_STRIP_REGEX_NAME,
  NOTE_TAG,
  ORDER_FIND,
  ORDER_PARSE_RE,
  ORDER_REGEX_NAME,
  PREFLIGHT_CANDIDATE_TTL_MS,
  REVIEW_BEAUTIFY_REGEX_NAME,
  REVIEW_FIND_CAP,
  REVIEW_HIDE_REGEX_NAME,
  REVIEW_SHELL_ISSUE_PROMPT_REGEX_NAME,
  REVIEW_SHELL_NONISSUE_PROMPT_REGEX_NAME,
  REVIEW_TAG,
  _eventOffs,
  _formatFixApi,
  _originalTavernHelperGenerate,
  _syncTimer,
  _tavernGenerateHookFn,
  _tavernGenerateHookInstalled,
  _tavernGenerateHookRetryTimer,
  teardownTavernGenerateHook,
  cancelSyncTimer,
  _tplRenderArray,
  _tplTruthy,
  acuStageApi,
  acuStageStore,
  appendAfterUserInputText,
  appendLiveReviewShellToMessage,
  appendPendingToSentUserMessage,
  appendPreflightLiveReviewShellToMessage,
  appendToCurrentUserInput,
  applyAssistantEndPlacement,
  applyDepthInjection,
  applyExtraPlacements,
  applyRecordText,
  applyRegexesNow,
  assemblePushInput,
  assembleUnitPrompt,
  bindDirectSillyEvent,
  buildAcuStageTag,
  buildAndConsumePendingAppendBlocks,
  buildAssembledFormatText,
  buildCustomApi,
  buildLiveReviewShell,
  buildModulePreviewText,
  buildOutputContext,
  buildOutputModulePreview,
  buildPreflightContext,
  buildRecentContext,
  buildRecentUserInputContext,
  buildSharedContext,
  buildSpecialistCustomApi,
  buildSpecialistRequest,
  buildSpecialistSchema,
  buildUnitRequest,
  buildWaiterBlockSequence,
  buildWaiterFormatText,
  buildWaiterMaterialText,
  buildWaiterOrderedPrompts,
  buildWaiterPromptPreviewData,
  buildWaiterSchema,
  buildWorldbookTriggerScanText,
  cardToTavernRegex,
  cleanupStageVars,
  clearInjection,
  collapseBlankLines,
  collector,
  compactDebugText,
  completedLiveReviews,
  consumeBuiltAppendState,
  consumePreflightCandidate,
  countReviewableChars,
  createAcuStageApi,
  createDispatchCollector,
  createLiveReviewTarget,
  createTimeoutError,
  debugState,
  defaultRegexCards,
  describeOutputPlacement,
  desiredRegexes,
  dispatchSpecialists,
  dispatchUnitPlan,
  emitAcuStageEvent,
  emitMessageUpdated,
  enqueueReadyAppend,
  ensureMessageTagsFixed,
  ensurePresetFormat,
  ensureWaiterFormat,
  escapeRegex,
  extractConfiguredBlocks,
  extractFirstJsonObject,
  extractLiveReviewId,
  extractNowPlotText,
  fetchModelList,
  findEarliestFormatAnchorIndex,
  findFirstMatchWithFreshRegex,
  findRegexCard,
  fixLatestMessageTags,
  fixMessageTagsById,
  gatherCalcInputs,
  generateRawWithLiveEvents,
  getAcuStageWindows,
  getAppendWaitTimeoutMs,
  getChatPersistenceFns,
  getCleanNowPlotText,
  getCompleteConfiguredRanges,
  getConfiguredBodyPairs,
  getConfiguredCardRanges,
  getCtxPath,
  getCurrentChatLength,
  getDomMessageTextForCount,
  getFormatFixConfig,
  getFormatFixRules,
  getFormatFixWindows,
  getLastAssistantTarget,
  getLastUserTarget,
  getLatestAiMessageIndex,
  getMessageTagCleanerApi,
  getOptionUserText,
  getOrderArgs,
  getOrderKeyword,
  getPreflightTimeoutMs,
  getPresetFormat,
  getReadyAppendQueueLength,
  getReadyAppendSource,
  getRecordText,
  getRegexes,
  getResultContent,
  getResultFields,
  getReviewOutputs,
  getReviewableCharCountInfo,
  getReviewableGenerationTarget,
  getSchemaWhitelist,
  getSendTextareaValue,
  getSillyEventApi,
  getSpecialistFormat,
  getStContext,
  getStreamIdleFinalizeMs,
  getWaiterConfirmRole,
  getWaiterConfirmText,
  getWaiterFormat,
  getWaiterHeadRole,
  getWaiterHeadText,
  getWaiterTailRole,
  getWaiterTailText,
  getWaiterTimeoutMs,
  hasBeautifyCardOutsideBodyTag,
  hasCompleteConfiguredPair,
  hasCompleteNowPlotPair,
  hasFormatFixRelevantTag,
  hasPendingAppendState,
  installAcuStageBridge,
  installLiveReviewStateBridge,
  installTavernGenerateHook,
  invalidate,
  isBuiltinRegex,
  isPreflightEnabled,
  isRangeWrappedByAny,
  isStoppedGenerationError,
  isUserRecord,
  lastInjection,
  liveReviewPatchVersions,
  liveReviewStateStore,
  makeAbortPromise,
  makeLiveReviewId,
  makeSpecialistTaskId,
  makeTagBlockRegex,
  makeTagRegex,
  managedRegexIds,
  markPreflightCandidate,
  mountFormatFixApi,
  newRegexCard,
  normalizeChatFileName,
  normalizeFormatObject,
  normalizeFormatTagBlocks,
  normalizeNewlines,
  normalizePreflightMessageId,
  normalizeRegexCard,
  normalizeRole,
  nowDebugTime,
  npcStatsCalculator,
  outputConditionPass,
  outputPlacementApplies,
  parseConfiguredTagPairs,
  parseOrders,
  parseSpecialistJson,
  parseStewardToolCalls,
  parseWaiterJson,
  persistLiveReviewShell,
  persistStage,
  pickPath,
  prunePreflightCandidates,
  publishWorkerFields,
  readDispatchState,
  readMessageVariables,
  readStage,
  readySourcePendingRulesOrders,
  regexEq,
  registerAgentEvents,
  removeConfiguredBodyTags,
  removeRegexes,
  renderOutputTemplate,
  resolveChatTarget,
  resolveInjectFn,
  resolveSentUserTarget,
  rewriteFixedMessage,
  runCalculator,
  runDebugWorker,
  runPreflightBarrier,
  runAutoUnit as runReviewUnit,
  runSpecialistUnitOrder,
  runSteward,
  runUnit,
  runWithConcurrency,
  sanitizeBySchema,
  sanitizeByWhitelist,
  scheduleTavernGenerateHookInstall,
  schemaTypeFor,
  setDebugState,
  setLiveReviewState,
  setSendTextareaValue,
  sleep,
  stripJsonFence,
  stripNarrativeNoise,
  stripNextInputAppendBlocks,
  stripNonNarrativeForCount,
  stripReviewShellsForCount,
  syncRegexes,
  tagNameAlternation,
  throwIfSignalAborted,
  traceLiveReview,
  trimLeadingBlankLines,
  trimOuterWhitespace,
  trimTrailingBlankLines,
  unmountAcuStageBridge,
  unmountFormatFixApi,
  updateLiveReviewPanel,
  uuid,
  withTimeout,
  writeOptionUserText,
};
