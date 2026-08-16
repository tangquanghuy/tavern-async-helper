// agent/workflow.js —— 配置助手多相位工作流引擎（相位状态机 + 相位闸门，纯编排、副作用注入）。
//
// 设计见 config-assistant-workflow/design.md §WorkflowEngine / §相位状态机 / §数据模型。要点：
//  - 把「相位」变成一等公民：clarify → design → tasks → execute 四相位，每相位由纯数据策略
//    （PHASE_POLICY）描述（是否允许写工具 / 是否开 drift / 是否暂停 / 是否暴露提问工具 / 产出什么）。
//  - 相位闸门（Phase_Gate）：只有用户显式调用 approveArtifact 才推进到后继相位（需求 3.6/4.5/5.3）。
//  - 人在环：requestRevision 停留本相位并递增修订（需求 3.7/4.6/5.4）；backToPhase 回退并重置后继
//    相位批准（需求 4.7/5.5/7.3/7.4）；pause/resume/abort 提供暂停 / 恢复 / 中断（需求 7.1/7.2）。
//  - 草稿落地：执行相位完成后由 UI 呈现 diff（复用 panel/scheme-diff 的 computeDiff）；applyDraft
//    在用户确认后才把草稿落地为生效方案（需求 6.3），discardDraft 放弃并恢复原方案不变（需求 6.5），
//    abort 中断保留对话流与草稿改动、标记 paused 落盘（需求 7.2）。落地 / 放弃判定抽为纯函数
//    landDraft / restoreOriginal / effectiveScheme（Property 12/13），供引擎与测试复用。
//  - 提问工具（ask_user）：收到 loop 的 question 事件 → 追加 kind:'question' 卡片、status='paused'
//    （需求 14.3/14.4）；resume(reply) 把应答回灌为一条 role:'user' 消息并续跑（需求 14.5/14.6）。
//  - 自适应路由：startRequest 调注入的 classifyRequest 判 lite/full；lite 直接进 execute 相位，
//    full 从 clarify 开始（需求 2.2/2.3）；lite 仅在经提问工具征询并获用户确认后（upgradeToFull）
//    才升级为 full 转入 clarify（需求 2.5）。
//  - 每次状态变化调用注入的 store.save(workspace) 落盘（需求 8.3）。
//
// 引擎不直接碰 DOM，只维护 SpecWorkspace 状态 + 对话流（复用 conversation-stream reducer），
// 并把过程事件经注入的 onEvent 吐给 UI。所有副作用（llm / store / 时钟 / id 生成）均注入，node:test 可测。
//
// 注入依赖（deps）：
//   runAgentLoop        —— loop.js 的 runAgentLoop（相位化工具循环）
//   createToolset       —— tools.js 的 createToolset（按相位策略裁剪工具集）
//   buildSystemPrompt   —— prompt.js 的 buildSystemPrompt
//   classifyRequest     —— mode-router.js 的 classifyRequest
//   reduceEvent         —— conversation-stream.js 的 reduceEvent（对话流 reducer）
//   initialStreamState  —— conversation-stream.js 的 initialStreamState
//   store               —— workspace-store 的 { save, load, list, remove }
//   validateScheme      —— 校验器（喂给 createToolset）
//   llm                 —— 已构建好的 llm 适配器（或经 createLlm 构建，测试时注入 mock）
//   draft               —— 草稿方案（写工具就地修改）
//   apiProfiles / normalizeOutputModule —— 透传给 createToolset（可选）
//   now / genId / maxRounds / onEvent   —— 时钟 / id 生成 / 轮次上限 / UI 事件回调（可选）

import { emptyWorkspace, deserializeWorkspace } from '../store/workspace-store.js';
import {
  parseRequirementItems,
  parseTaskItems,
  formatSpecItemsForModel,
  rebuildContentFromItems,
  applyTaskStatus,
  nextOpenTask,
  incompleteTaskIds,
} from './spec-items.js';
import { buildAppliedWriteback, mergeWritebackContent } from './spec-preview.js';

// 结构化深拷贝（草稿落地 / 快照均用它，避免共享引用导致外部改动波及已落地方案）。
function clone(x) {
  try { return structuredClone(x); }
  catch (_) { return JSON.parse(JSON.stringify(x)); }
}

// ── 草稿落地 / 放弃判定（纯函数，需求 6.3/6.5，design Property 12/13）──
// 语义：执行相位对「草稿方案」（deps.draft 深拷贝）就地累积改动；「生效方案」在用户确认前
// 保持原方案不变，仅在确认后才由草稿落地覆盖。以下三个纯函数把这一判定抽出，供引擎与测试复用。

/**
 * 确认后落地：把草稿深拷贝为新的生效方案（需求 6.3）。返回独立副本，之后再改草稿不影响已落地。
 * @param {object} draft 草稿方案
 * @returns {object} 落地后的生效方案（草稿深拷贝）
 */
export function landDraft(draft) { return clone(draft); }

/**
 * 放弃 / 确认前：恢复（保持）原方案不变（需求 6.5，Property 12）。返回原方案深拷贝，草稿改动被丢弃。
 * @param {object} original 原（生效）方案
 * @returns {object} 与原方案等价的生效方案
 */
export function restoreOriginal(original) { return clone(original); }

/**
 * 落地判定（Property 12/13 合一）：确认（confirmed=true）→ 生效方案 = 草稿；
 * 未确认 / 放弃（confirmed=false）→ 生效方案 = 原方案不变。
 * @param {object} original 原（生效）方案
 * @param {object} draft 草稿方案（执行相位改动累积其上）
 * @param {boolean} confirmed 用户是否已确认 diff
 * @returns {object} 当前应生效的方案
 */
export function effectiveScheme(original, draft, confirmed) {
  return confirmed ? landDraft(draft) : restoreOriginal(original);
}

// ── 相位顺序（推进 / 回退依此）──
export const PHASE_ORDER = ['clarify', 'design', 'tasks', 'execute'];

// ── 相位策略表（纯数据，决策 1）──
// 每相位描述：writeToolsEnabled（是否暴露写工具）/ driftEnabled（是否开 drift 软纠正）/
// allowPause（是否允许暂停）/ askUserEnabled（是否暴露提问工具）/ produces（产出的 Spec_Artifact 键）。
// readOnlyOnly 仅作语义标注（design 相位强调只读读现状），实际裁剪由 writeToolsEnabled 决定。
export const PHASE_POLICY = {
  clarify: { writeToolsEnabled: false, driftEnabled: false, allowPause: true, askUserEnabled: true, phaseReviewEnabled: true, produces: 'requirements' },
  design: { writeToolsEnabled: false, driftEnabled: false, allowPause: true, askUserEnabled: true, phaseReviewEnabled: true, produces: 'design', readOnlyOnly: true },
  tasks: { writeToolsEnabled: false, driftEnabled: false, allowPause: true, askUserEnabled: true, phaseReviewEnabled: true, produces: 'tasks' },
  execute: { writeToolsEnabled: true, driftEnabled: true, allowPause: false, askUserEnabled: false, phaseReviewEnabled: false, produces: null },
};

/**
 * 解析某 (相位, 模式) 组合下的相位策略。
 * lite 模式复用 execute 的工具循环与 diff（需求 2.4），但在 execute 相位叠加 askUserEnabled=true，
 * 以便在发现请求需升级为完整工作流时经提问工具征询用户（需求 2.5 / 14.7）。保持 Phase 枚举不变。
 * 由此：ask_user 在 clarify / design / tasks 以及 execute（含 full）可用，缺信息必须暂停而不是硬写。
 * @param {string} phase 'clarify'|'design'|'tasks'|'execute'
 * @param {string} [mode] 'lite'|'full'
 * @returns {object} 相位策略（浅拷贝，可安全传给 createToolset / runAgentLoop）
 */
export function resolvePhasePolicy(phase, mode) {
  const base = PHASE_POLICY[phase];
  // 未知相位：保守回退到 execute 语义（全开写工具、开 drift、不暂停、不暴露提问工具）。
  if (!base) return { phase: 'execute', writeToolsEnabled: true, driftEnabled: true, allowPause: false, askUserEnabled: false, phaseReviewEnabled: false, produces: null };
  if (mode === 'lite' && phase === 'execute') {
    // lite 模式无法假定用户一定想做配置（可能只是闲聊 / 问答）：关掉 drift 软纠正，
    // 让模型用文字回答完即自然结束本轮（暂停等用户），不被推着追加 ask_user / 反复空转。
    // 仍暴露 ask_user（askUserEnabled）供模型在确需升级为完整工作流时主动征询（需求 2.5）。
    // 一旦走 finish，仍要求真的改过草稿，避免零改动宣称「已配置」。
    return { ...base, phase, askUserEnabled: true, phaseReviewEnabled: false, driftEnabled: false, requireDraftChange: true };
  }
  if (mode === 'full' && phase === 'execute') {
    // P2：执行缺信息必须能暂停；仍要求真实草稿改动才能 finish。
    return { ...base, phase, askUserEnabled: true, requireDraftChange: true };
  }
  return { ...base, phase };
}

// 相位对应产出的 artifact / gate 键（execute 无产物 → null）。
function producesKey(phase) {
  const p = PHASE_POLICY[phase];
  return p ? p.produces : null;
}

const ARTIFACT_CONTEXT_LABELS = {
  requirements: '已批准需求',
  design: '已批准设计',
  tasks: '已批准任务清单',
};

function clipContextText(text, max = 12000) {
  const s = String(text == null ? '' : text).trim();
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n（以上内容因过长已截断）`;
}

function stableContextJson(value, max = 1600) {
  if (value === undefined) return '';
  try { return clipContextText(JSON.stringify(value == null ? null : value, null, 2), max); }
  catch { return clipContextText(String(value == null ? '' : value), max); }
}

function draftReadySummary(summary) {
  const s = String(summary == null ? '' : summary).trim();
  if (!s) return '';
  if (/草稿|待确认|等待.{0,8}确认|确认后|待应用|未应用|改动预览|diff/i.test(s)) return s;
  return `已写入草稿：${s}。请检查下方改动预览，确认后再应用到方案。`;
}

/**
 * 创建工作流引擎。副作用注入，返回一组操作方法与 getState。
 * @param {object} deps 见文件头注入依赖说明
 * @returns {object} { startRequest, approveArtifact, requestRevision, backToPhase, pause, resume, abort, applyDraft, discardDraft, upgradeToFull, loadWorkspace, getState }
 */
export function createWorkflowEngine(deps = {}) {
  const runAgentLoop = deps.runAgentLoop;
  const createToolset = deps.createToolset;
  const buildSystemPrompt = deps.buildSystemPrompt || (() => '');
  const buildTailPrompt = deps.buildTailPrompt || (() => '');
  const classifyRequest = deps.classifyRequest;
  const reduceEvent = deps.reduceEvent;
  const initialStreamState = deps.initialStreamState || (() => ({ messages: [], seq: 0, _turnId: null, _runId: null, _runCount: 0 }));
  const store = deps.store || null;
  const validateScheme = deps.validateScheme;
  const draft = deps.draft || null;
  let draftDb = (deps.initialDb && typeof deps.initialDb === 'object') ? clone(deps.initialDb) : { tables: {} };
  // 落地生效方案的副作用（需求 6.3）：确认 diff 后由 applyDraft 调用把草稿落地为生效方案。
  // 可选注入（如 agent-chat 的 applySchemeObject）；测试可注入捕获函数。缺省则只更新工作区状态。
  const applyScheme = typeof deps.applyScheme === 'function' ? deps.applyScheme : null;
  const listSchemes = typeof deps.listSchemes === 'function' ? deps.listSchemes : null;
  const duplicateScheme = typeof deps.duplicateScheme === 'function' ? deps.duplicateScheme : null;
  const apiProfiles = Array.isArray(deps.apiProfiles) ? deps.apiProfiles : [];
  const normalizeOutputModule = typeof deps.normalizeOutputModule === 'function' ? deps.normalizeOutputModule : undefined;
  const maxRounds = Number.isFinite(deps.maxRounds) ? deps.maxRounds : 12;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const onEvent = typeof deps.onEvent === 'function' ? deps.onEvent : () => {};

  let _idSeq = 0;
  const genId = typeof deps.genId === 'function'
    ? deps.genId
    : (prefix) => `${prefix || 'ws'}_${now()}_${(_idSeq += 1)}`;

  const getLlm = () => {
    if (typeof deps.llm === 'function') return deps.llm;
    if (typeof deps.createLlm === 'function') return deps.createLlm(deps.llmProfile, deps.llmDeps || {});
    return null;
  };

  // ── 内部状态 ──
  let ws = deps.workspace ? deserializeWorkspace(deps.workspace) : emptyWorkspace();
  let streamState = initialStreamState();
  if (deps.workspace && Array.isArray(ws.messages) && ws.messages.length) {
    streamState = seedStreamFromMessages(ws.messages);
  }
  let currentController = null; // 当前运行的 AbortController（供 pause / abort 中断）

  // 从既有消息数组重建对话流 reducer 状态（用于 loadWorkspace / 面板恢复）。
  function seedStreamFromMessages(messages) {
    const s = initialStreamState();
    const maxSeq = messages.reduce((mx, m) => Math.max(mx, (m && m.seq) || 0), 0);
    return { ...s, messages: messages.slice(), seq: maxSeq };
  }

  // 把一个事件喂给对话流 reducer（未知事件类型会被 reducer 忽略）。
  function dispatch(event) {
    if (typeof reduceEvent === 'function') streamState = reduceEvent(streamState, event);
  }

  // 直接向对话流追加一条引擎自造的消息（如模式横幅 / 相位横幅），沿用 reducer 的 seq 方案保持一致。
  function appendRaw(fields) {
    const seq = streamState.seq + 1;
    const message = { id: `m${seq}`, seq, ...fields };
    streamState = { ...streamState, seq, messages: streamState.messages.concat([message]) };
    return message;
  }

  function hasPendingQuestion() {
    const messages = Array.isArray(streamState.messages) ? streamState.messages : [];
    return messages.some((m) => m && m.kind === 'question' && m.answered !== true);
  }

  function hasPendingPhaseArtifact(phase) {
    const key = producesKey(phase);
    if (!key) return false;
    const artifact = ws.artifacts && ws.artifacts[key];
    return !!(artifact && artifact.approved !== true && ws.gates && ws.gates[key] === 'pending');
  }

  function findPhaseReviewEvent(result) {
    const events = Array.isArray(result && result.events) ? result.events : [];
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i];
      if (ev && ev.type === 'phase_review') return ev;
    }
    return null;
  }

  function parseItemsForPhase(phase, summary, rawItems) {
    if (phase === 'clarify') return parseRequirementItems(summary, rawItems);
    if (phase === 'tasks') return parseTaskItems(summary, rawItems);
    return Array.isArray(rawItems) ? rawItems : [];
  }

  function storePhaseReview(ev) {
    const phase = ev && ev.phase ? ev.phase : ws.phase;
    if (phase !== ws.phase) return false;
    const key = producesKey(phase);
    if (!key) return false;
    const existing = ws.artifacts[key];
    const summary = String(ev && ev.summary != null ? ev.summary : '').trim();
    const items = parseItemsForPhase(phase, summary, ev && ev.items);
    const artifact = {
      kind: key,
      content: summary,
      revision: ((existing && Number.isFinite(existing.revision)) ? existing.revision : 0) + 1,
      approved: false,
    };
    if (items && items.length) artifact.items = items;
    ws.artifacts[key] = artifact;
    ws.gates[key] = 'pending';
    return true;
  }

  function approvedArtifactContextForModel() {
    const currentIdx = PHASE_ORDER.indexOf(ws.phase);
    if (currentIdx <= 0) return '';
    const blocks = [];
    for (let i = 0; i < currentIdx; i += 1) {
      const key = producesKey(PHASE_ORDER[i]);
      const artifact = key && ws.artifacts && ws.artifacts[key];
      if (!artifact || ws.gates[key] !== 'approved') continue;
      const structured = formatSpecItemsForModel(key, artifact.items);
      const content = clipContextText(structured || artifact.content);
      if (!content) continue;
      blocks.push(`### ${ARTIFACT_CONTEXT_LABELS[key] || key}\n${content}`);
    }
    if (ws.phase === 'execute') {
      const tasks = ws.artifacts && ws.artifacts.tasks;
      const items = tasks && Array.isArray(tasks.items) ? tasks.items : [];
      if (items.length && ws.gates.tasks === 'approved') {
        const current = nextOpenTask(items);
        const remaining = incompleteTaskIds(items);
        blocks.push([
          '### 任务执行状态',
          formatSpecItemsForModel('tasks', items),
          current
            ? `当前应执行：${current.id}。先 start_task，做完再 complete_task。还剩 ${remaining.length} 条未完成。`
            : '全部任务已打勾。回读核对后才能 finish。',
        ].join('\n'));
      }
    }
    return blocks.join('\n\n');
  }

  function schemeContextForModel() {
    const snap = schemeSnapshot();
    const lines = [];
    const schemeName = draft && draft.name ? String(draft.name) : '';
    if (schemeName) lines.push(`- 方案：${schemeName}`);
    if (Array.isArray(snap.units) && snap.units.length) {
      lines.push('- 已知单元：');
      for (const u of snap.units.slice(0, 30)) {
        const fields = Array.isArray(u.fields) && u.fields.length ? `；字段：${u.fields.join(', ')}` : '';
        lines.push(`  - ${u.id || '(无 id)'} / ${u.name || '(未命名)'}${fields}`);
      }
      if (snap.units.length > 30) lines.push(`  - （另有 ${snap.units.length - 30} 个单元未列出）`);
    }
    if (Array.isArray(snap.outputs) && snap.outputs.length) {
      lines.push('- 已知输出：');
      for (const o of snap.outputs.slice(0, 20)) {
        lines.push(`  - ${o.id || '(无 id)'} / ${o.name || '(未命名)'}`);
      }
      if (snap.outputs.length > 20) lines.push(`  - （另有 ${snap.outputs.length - 20} 个输出未列出）`);
    }
    const profiles = (draft && draft.worldbook && draft.worldbook.profiles) || {};
    const profileKeys = Object.keys(profiles);
    if (profileKeys.length) {
      lines.push(`- 已知世界书方案：${profileKeys.slice(0, 12).map((id) => `${id}(${profiles[id] && profiles[id].name || '未命名'})`).join('、')}`);
    }
    if (!lines.length) return '';
    return [
      '### 当前方案概要',
      '这是冷代码可直接提供的轻量快照；只有需要字段细节、完整模块配置或写前校验时才继续读取方案工具。',
      lines.join('\n'),
    ].join('\n');
  }

  function formatStepForContext(step) {
    if (!step || typeof step !== 'object') return '';
    const name = step.name || 'unknown_tool';
    const status = step.status ? `，状态：${step.status}` : '';
    const args = stableContextJson(step.args, 700);
    const result = stableContextJson(step.structured, 1800);
    const lines = [`  - 工具 ${name}${status}`];
    if (args && args !== '{}') lines.push(`    参数：${args}`);
    if (result) lines.push(`    结果摘要：${result}`);
    return lines.join('\n');
  }

  function formatMessageForContext(message) {
    if (!message || typeof message !== 'object') return '';
    if (message.kind === 'phase_banner') return '';
    const roleLabel = message.role === 'user' ? '用户' : (message.role === 'system' ? '系统' : '助手');
    const kindLabel = {
      narration: '发言',
      summary: '摘要',
      artifact: '阶段产物',
      question: '提问',
      diff: '差异',
    }[message.kind] || message.kind || '消息';
    const lines = [];
    const text = clipContextText(message.text, message.kind === 'artifact' ? 2400 : 1200);
    if (text) lines.push(`- ${roleLabel}（${kindLabel}）：${text}`);
    const steps = Array.isArray(message.steps) ? message.steps : [];
    const formattedSteps = steps.map(formatStepForContext).filter(Boolean);
    if (formattedSteps.length) {
      if (!lines.length) lines.push(`- ${roleLabel}（工具步骤）：`);
      lines.push(...formattedSteps.slice(-5));
    }
    return lines.join('\n');
  }

  function recentConversationContextForModel(currentUserText) {
    const messages = Array.isArray(streamState.messages) ? streamState.messages : [];
    if (!messages.length) return '';
    const current = String(currentUserText == null ? '' : currentUserText).trim();
    const chunks = [];
    let used = 0;
    let skippedCurrentUser = false;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      const text = String(m && m.text != null ? m.text : '').trim();
      if (!skippedCurrentUser && m && m.role === 'user' && current && text === current) {
        skippedCurrentUser = true;
        continue;
      }
      const chunk = formatMessageForContext(m);
      if (!chunk) continue;
      const clipped = clipContextText(chunk, 3200);
      if (used + clipped.length > 12000) {
        if (!chunks.length) chunks.unshift(clipContextText(clipped, 12000));
        break;
      }
      chunks.unshift(clipped);
      used += clipped.length;
      if (chunks.length >= 14) break;
    }
    if (!chunks.length) return '';
    return [
      '### 最近对话与工具记忆',
      '以下内容用于承接前文，包括用户原始意图、助手已问过的问题、已提交的产物，以及最近工具查询结果。已出现的工具结果可直接复用；不要为了找回前情重复查询同一方案或同一世界书条目。',
      chunks.join('\n\n'),
    ].join('\n');
  }

  function workspaceContextForModel(currentUserText) {
    const blocks = [];
    const artifacts = approvedArtifactContextForModel();
    if (artifacts) blocks.push(artifacts);
    const recent = recentConversationContextForModel(currentUserText);
    if (recent) blocks.push(recent);
    const scheme = schemeContextForModel();
    if (scheme) blocks.push(scheme);
    if (!blocks.length) return '';
    return [
      '## 工作区上下文',
      '这是本次续跑的模型私有上下文，不是用户新提出的需求。已批准相位产物优先级最高；最近对话和工具记忆用于避免重复询问、重复扫方案或重复扫世界书。',
      '如上下文已经写明主世界书、副 API、触发间隔、故事时间线来源等事实，请直接承接；只有在确实需要核对当前配置状态或缺少关键信息时才读取工具或询问用户。',
      '',
      blocks.join('\n\n'),
    ].join('\n');
  }

  function userMessageForModel(userText) {
    const text = String(userText != null ? userText : '');
    const context = workspaceContextForModel(text);
    if (!context) return text;
    return `${context}\n\n## 本轮指令\n${text}`;
  }

  // 同步对话流到工作区、更新时间戳。
  function syncMessages() {
    ws.messages = streamState.messages;
    ws.updatedAt = now();
  }

  // 落盘：每次状态变化调用（需求 8.3）。store.save 可为异步，忽略其结果 / 异常（不中断引擎）。
  function save() {
    syncMessages();
    if (store && typeof store.save === 'function') {
      try {
        const r = store.save(snapshot());
        if (r && typeof r.catch === 'function') r.catch(() => {});
      } catch (_) { /* 落盘失败不中断工作流 */ }
    }
  }

  function replaceObject(target, source) {
    if (!target || typeof target !== 'object' || !source || typeof source !== 'object') return;
    Object.keys(target).forEach((k) => { delete target[k]; });
    Object.assign(target, clone(source));
  }

  // 结构化克隆当前工作区快照（对外返回 / 落盘都用它，避免外部改动内部状态）。
  function snapshot() {
    syncMessages();
    let snap;
    try { snap = structuredClone(ws); }
    catch (_) { snap = JSON.parse(JSON.stringify(ws)); }
    if (draft && typeof draft === 'object') snap.draft = clone(draft);
    if (draftDb && typeof draftDb === 'object') snap.draftDb = clone(draftDb);
    return snap;
  }

  function emitEvent(ev) { try { onEvent(ev); } catch (_) {} }

  // 从草稿构建 classifyRequest 用的只读快照（单元 / 输出的 id/name/字段）。
  function schemeSnapshot() {
    if (!draft || typeof draft !== 'object') return {};
    const units = Array.isArray(draft.units) ? draft.units.map((u) => ({
      id: u && u.id,
      name: u && u.name,
      fields: extractUnitFieldKeys(u),
    })) : [];
    const outs = (draft.review && Array.isArray(draft.review.outputs)) ? draft.review.outputs : [];
    const outputs = outs.map((o) => ({ id: o && o.id, name: o && o.name }));
    return { units, outputs };
  }

  function extractUnitFieldKeys(u) {
    if (!u || !u.impl) return [];
    const impl = u.impl;
    if (impl.type === 'inline') {
      const fields = impl.inline && Array.isArray(impl.inline.fields) ? impl.inline.fields : [];
      return fields.map((f) => f && f.name).filter(Boolean);
    }
    const fmt = impl.sub && impl.sub.format;
    const fields = fmt && Array.isArray(fmt.fields) ? fmt.fields : [];
    return fields.map((f) => f && f.key).filter(Boolean);
  }

  function makeController() {
    if (typeof AbortController !== 'undefined') return new AbortController();
    // 极简 shim（无 AbortController 环境）。
    let aborted = false;
    return { signal: { get aborted() { return aborted; }, addEventListener() {}, removeEventListener() {} }, abort() { aborted = true; } };
  }

  // ── 运行当前相位的工具循环 ──
  // userText 作为本轮用户输入喂给循环；对话流里的 user 消息由调用方（startRequest/resume）先行追加。
  async function runPhase(userText) {
    const llm = getLlm();
    if (typeof runAgentLoop !== 'function' || typeof createToolset !== 'function' || typeof llm !== 'function') {
      // 缺少运行依赖（如纯状态机测试场景）：不运行循环，保持当前状态。
      return { status: 'noop', rounds: 0, summary: '', messages: [], events: [] };
    }
    const policy = resolvePhasePolicy(ws.phase, ws.mode);
    const toolset = createToolset(draft || {}, toolsetDeps(policy));
    const promptContext = {
      schemeName: (draft && draft.name) || '当前方案',
      phase: ws.phase,
      steering: typeof deps.getAgentSteering === 'function' ? deps.getAgentSteering() : String(deps.steering || ''),
    };
    const systemPrompt = buildSystemPrompt(promptContext);
    const tailPrompt = buildTailPrompt(promptContext);

    const controller = makeController();
    currentController = controller;
    ws.status = 'active';

    let result;
    try {
      result = await runAgentLoop({
        llm,
        toolset,
        systemPrompt,
        tailPrompt,
        userMessage: userMessageForModel(userText),
        maxRounds,
        signal: controller.signal,
        phasePolicy: policy,
        onEvent: (ev) => { dispatch(ev); emitEvent(ev); },
      });
    } catch (e) {
      // 循环 fail-fast（llm / 工具系统失败）：保留对话流与草稿，标记暂停，落盘。
      currentController = null;
      ws.status = 'paused';
      save();
      emitEvent({ type: 'run_error', message: e && e.message || String(e) });
      return { status: 'error', rounds: 0, summary: '', messages: [], events: [] };
    }
    currentController = null;
    if (toolset && toolset.draftDb && typeof toolset.draftDb === 'object') draftDb = toolset.draftDb;
    applyResult(result);
    save();
    return result;
  }

  // 依循环结果更新工作区状态。
  function applyResult(result) {
    const status = result && result.status;
    const phaseReview = findPhaseReviewEvent(result);
    if (phaseReview && storePhaseReview(phaseReview)) {
      ws.status = 'paused';
      return;
    }
    if (status === 'awaiting_user') {
      // ask_user 或只读相位 0 工具调用 → 进入暂停等用户输入（需求 3.4/7.1/14.3）。
      ws.status = 'paused';
    } else if (status === 'finished') {
      // 本次运行收尾：追加收尾摘要（追加式，不覆盖既有旁白，需求 1.2）。
      // 保持 finished，下一句用户输入走 continueRequest，不重建会话、不丢草稿。
      ws.status = 'finished';
      if (result.summary) dispatch({ type: 'summary', summary: draftReadySummary(result.summary) });
    } else if (status === 'aborted') {
      // 中断：保留对话流与草稿，标记暂停（需求 7.2）。
      ws.status = 'paused';
    } else if (status === 'maxRounds') {
      // 达到自主轮次上限：保留现状并暂停，避免 UI 看起来像正常完成。
      ws.status = 'paused';
      dispatch({ type: 'summary', summary: '已达到本轮自主操作上限，先暂停在当前状态。你可以补充指令后继续。' });
    } else {
      ws.status = 'active';
    }
  }

  // 标记对话流里最近一条未应答的 question 卡片为 answered（避免重复回灌，需求 14 UI 约束）。
  function markLastQuestionAnswered() {
    const msgs = streamState.messages;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      const m = msgs[i];
      if (m && m.kind === 'question' && !m.answered) {
        const updated = { ...m, answered: true };
        streamState = { ...streamState, messages: msgs.slice(0, i).concat([updated], msgs.slice(i + 1)) };
        return;
      }
    }
  }

  function applyUpgradeToFullState() {
    ws.mode = 'full';
    ws.phase = 'clarify';
    ws.status = 'active';
    appendRaw({ role: 'system', kind: 'phase_banner', text: '已升级为完整工作流：进入需求澄清相位。' });
  }

  // ============================ 公开方法 ============================

  /**
   * 发起一次用户请求：判定工作模式并进入相应相位（需求 2.1/2.2/2.3）。
   * lite → 直接进 execute 相位；full → 从 clarify 开始。随后运行当前相位的工具循环。
   * @param {string} text 用户请求文本
   * @returns {Promise<object>} 当前工作区快照
   */
  async function startRequest(text) {
    const cls = (typeof classifyRequest === 'function')
      ? classifyRequest(text, schemeSnapshot())
      : { mode: 'full', reason: '', confidence: 'low' };
    const mode = cls && cls.mode === 'lite' ? 'lite' : 'full';

    ws = emptyWorkspace();
    ws.id = deps.workspaceId || genId('ws');
    ws.schemeId = deps.schemeId || (draft && draft.id) || '';
    ws.mode = mode;
    ws.phase = mode === 'lite' ? 'execute' : 'clarify';
    ws.status = 'active';
    ws.createdAt = now();
    ws.updatedAt = now();
    streamState = initialStreamState();

    // 模式判定结果对用户可见（需求 2.6）：以系统横幅进入对话流。
    if (cls && cls.reason) appendRaw({ role: 'system', kind: 'phase_banner', text: cls.reason });
    // 用户请求进入对话流。
    dispatch({ type: 'user_message', text: String(text != null ? text : '') });
    save();

    await runPhase(String(text != null ? text : ''));
    return getState();
  }

  /**
   * 相位闸门：批准当前相位产物 → 推进到后继相位（需求 3.6/4.5/5.3）。
   * 暂停态下默认为空操作（不改相位 / 批准，需求 3.4/7.1，design Property 7）。
   * UI 相位闸门的明确点击可传 { userInitiated:true } 作为用户输入推进；
   * 但若当前仍有未回答的 ask_user 问题，则继续保持暂停，避免绕过提问。
   * @param {string} [phase] 要批准的相位（默认当前相位）
   * @param {{userInitiated?:boolean}} [opts] 是否来自用户显式点击相位闸门
   * @returns {object} 当前工作区快照
   */
  function approveArtifact(phase, opts = {}) {
    const userInitiated = !!(opts && opts.userInitiated);
    if (ws.status === 'paused' && (!userInitiated || hasPendingQuestion())) return getState();
    const p = phase || ws.phase;
    const idx = PHASE_ORDER.indexOf(p);
    if (idx < 0) return getState();
    const key = producesKey(p);
    if (key && !hasPendingPhaseArtifact(p)) return getState();
    if (key) {
      ws.gates[key] = 'approved';
      if (ws.artifacts[key]) {
        ws.artifacts[key].approved = true;
        if (key === 'tasks' && Array.isArray(ws.artifacts[key].items)) {
          ws.artifacts[key].items = ws.artifacts[key].items.map((item) => ({ ...item, status: 'pending' }));
        }
      }
    }
    // 仅当批准的是当前相位且有后继时推进。
    if (p === ws.phase && idx < PHASE_ORDER.length - 1) {
      ws.phase = PHASE_ORDER[idx + 1];
      appendRaw({ role: 'system', kind: 'phase_banner', text: `已进入「${ws.phase}」相位。` });
    }
    save();
    return getState();
  }

  /**
   * 要求修改：该相位产物 revision 递增、approved 保持 false、相位不变（需求 3.7/4.6/5.4，Property 9）。
   * feedback 作为一条 user 消息进入对话流，供模型再次产出时参考。
   * @param {string} phase 相位
   * @param {string} [feedback] 用户修改意见
   * @returns {object} 当前工作区快照
   */
  function requestRevision(phase, feedback) {
    const p = phase || ws.phase;
    const key = producesKey(p);
    if (!key) return getState(); // execute 无产物，不适用修订
    const existing = ws.artifacts[key];
    const next = {
      kind: key,
      content: existing && typeof existing.content === 'string' ? existing.content : '',
      revision: ((existing && Number.isFinite(existing.revision)) ? existing.revision : 0) + 1,
      approved: false,
    };
    if (existing && Array.isArray(existing.items) && existing.items.length) next.items = clone(existing.items);
    ws.artifacts[key] = next;
    ws.gates[key] = 'pending';
    if (feedback != null && String(feedback).trim()) {
      dispatch({ type: 'user_message', text: String(feedback) });
    }
    save();
    return getState();
  }

  /**
   * 相位回退：相位设回 target，并把 target 之后所有相位的批准状态重置为 pending
   * （需求 4.7/5.5/7.3/7.4，Property 10）。
   * @param {string} target 目标相位
   * @returns {object} 当前工作区快照
   */
  function backToPhase(target) {
    const tIdx = PHASE_ORDER.indexOf(target);
    if (tIdx < 0) return getState();
    ws.phase = target;
    for (let i = tIdx + 1; i < PHASE_ORDER.length; i += 1) {
      const key = producesKey(PHASE_ORDER[i]);
      if (!key) continue;
      ws.gates[key] = 'pending';
      if (ws.artifacts[key]) ws.artifacts[key].approved = false;
    }
    appendRaw({ role: 'system', kind: 'phase_banner', text: `已回退到「${target}」相位。` });
    save();
    return getState();
  }

  /**
   * 暂停：停止当前运行（若有）并把状态标记为 paused，等待用户输入（需求 7.1）。
   * @returns {object} 当前工作区快照
   */
  function pause() {
    if (currentController) { try { currentController.abort(); } catch (_) {} }
    ws.status = 'paused';
    save();
    return getState();
  }

  function toolsetDeps(policy) {
    return {
      validateScheme,
      apiProfiles,
      normalizeOutputModule,
      phasePolicy: policy,
      initialDb: draftDb,
      listSchemes,
      duplicateScheme,
      onSchemeDuplicated: markBackup,
      confirmedRisks: Array.isArray(ws.confirmedRisks) ? ws.confirmedRisks : [],
      onPendingRiskWrite: (pending) => {
        ws.pendingRiskWrite = pending && typeof pending === 'object' ? clone(pending) : null;
        save();
      },
      hasSessionBackup: () => !!(ws.backupSchemeId),
      changeBaselineDraft: deps.changeBaselineDraft || null,
      getTaskBoard: () => {
        const art = ws.artifacts && ws.artifacts.tasks;
        return (art && Array.isArray(art.items)) ? art.items : [];
      },
      updateTask: (id, status) => {
        const art = ws.artifacts && ws.artifacts.tasks;
        if (!art || !Array.isArray(art.items)) return [];
        art.items = applyTaskStatus(art.items, id, status);
        save();
        return art.items;
      },
    };
  }

  function updateArtifact(phase, patch = {}) {
    const p = phase || ws.phase;
    const key = producesKey(p);
    if (!key || !ws.artifacts[key]) return getState();
    const existing = ws.artifacts[key];
    if (typeof patch.content === 'string') existing.content = patch.content;
    if (Array.isArray(patch.items)) {
      const prev = Array.isArray(existing.items) ? existing.items : [];
      const merged = patch.items.map((item, i) => {
        const old = prev.find((row) => row && row.id === item.id) || prev[i] || {};
        return { ...old, ...item };
      });
      existing.items = p === 'tasks'
        ? parseTaskItems('', merged)
        : parseRequirementItems('', merged);
      if (existing.items.length) existing.content = rebuildContentFromItems(key, existing.items) || existing.content;
    }
    save();
    return getState();
  }

  function rememberConfirmedRisk(key) {
    const riskKey = String(key || '').trim();
    if (!riskKey) return;
    if (!Array.isArray(ws.confirmedRisks)) ws.confirmedRisks = [];
    if (!ws.confirmedRisks.includes(riskKey)) ws.confirmedRisks.push(riskKey);
  }

  function applyPendingRiskWrite() {
    const pending = ws.pendingRiskWrite;
    ws.pendingRiskWrite = null;
    if (!pending || !pending.tool || !draft) return null;
    const policy = resolvePhasePolicy(ws.phase, ws.mode);
    const toolset = createToolset(draft || {}, toolsetDeps(policy));
    const result = toolset.execute({ name: pending.tool, args: pending.args || {} });
    if (toolset && toolset.draftDb && typeof toolset.draftDb === 'object') draftDb = toolset.draftDb;
    return result;
  }

  function replyAction(reply) {
    const a = String(reply && reply.action || '');
    if (a === 'upgrade_to_full' || a === 'cancel_risk') return a;
    if (/^confirm_risk:[A-Za-z0-9_.=:-]+$/.test(a)) return a;
    return '';
  }

  /**
   * 恢复：把用户应答回灌为一条 role:'user' 消息、标记对应 question 已应答、status 回 active 并续跑
   * （需求 14.5/14.6，Property 28）。
   * @param {{kind:'option'|'free', text:string}} reply 用户应答（option → text 为选项 label；free → 用户所输文本）
   * @returns {Promise<object>} 当前工作区快照
   */
  async function resume(reply) {
    if (ws.status !== 'paused') return getState();
    const r = reply || {};
    const text = String(r.text != null ? r.text : '');
    const action = replyAction(r);
    // 应答作为**新的一条 user 消息**进入对话流（追加式，不覆盖既有，需求 14.5/14.6）。
    dispatch({ type: 'user_message', text });
    markLastQuestionAnswered();
    if (action === 'upgrade_to_full' && ws.mode === 'lite') {
      applyUpgradeToFullState();
      save();
      await runPhase('用户已选择升级为完整工作流，请进入需求澄清相位，先确认具体需求和边界。');
      return getState();
    }
    if (action.startsWith('confirm_risk:')) {
      rememberConfirmedRisk(action.slice('confirm_risk:'.length));
      const applied = applyPendingRiskWrite();
      const structured = applied && applied.structured;
      if (structured && structured.control === 'await_user') {
        ws.status = 'paused';
        dispatch({ type: 'question', prompt: structured.prompt, id: applied.callId || 'risk' });
        save();
        return getState();
      }
      if (applied && applied.isError) {
        save();
        await runPhase(`用户已确认该高危改动，但写入仍失败：${(structured && structured.error) || '请检查后重试'}。`);
        return getState();
      }
      save();
      await runPhase('用户已确认该高危改动，草稿已写入。请继续完成其余配置，不要再重复同一项高危写入。');
      return getState();
    }
    if (action === 'cancel_risk') {
      ws.pendingRiskWrite = null;
      save();
      await runPhase('用户取消了这次高危改动。不要再执行它，改用更安全的配法或先说明取舍。');
      return getState();
    }
    ws.status = 'active';
    save(); // 观测点：应答已回灌、status 已恢复 active（Property 28 的直接后置条件）
    await runPhase(text);
    return getState();
  }

  /**
   * 中断当前运行：停止生成 / 工具循环，保留已产生的对话流与草稿改动（需求 7.2，Property 11）。
   * 工作区标记 paused 并落盘，可续跑。既不落地草稿、也不丢弃草稿改动。
   * @returns {object} 当前工作区快照
   */
  function abort() {
    if (ws.status === 'applied' || ws.status === 'discarded') return getState();
    if (currentController) { try { currentController.abort(); } catch (_) {} }
    ws.status = 'paused';
    save();
    return getState();
  }

  /**
   * 确认落地（需求 6.3，Property 13）：把执行相位累积的草稿改动落地为生效方案。
   * 确认前引擎从不调用 applyScheme，故生效方案保持不变；仅本方法被显式调用时才落地。
   * @param {string} [summary] 落地摘要（追加为一条 summary 消息，不覆盖既有旁白）
   * @returns {object} 当前工作区快照
   */
  function markBackup(result) {
    if (!result || !result.id) return getState();
    ws.backupSchemeId = String(result.id);
    if (result.name) ws.backupSchemeName = String(result.name);
    save();
    return getState();
  }

  function applyDraft(summary) {
    if (applyScheme && draft) {
      applyScheme(landDraft(draft));
    }
    ws.status = 'applied';
    if (ws.mode === 'full') {
      const block = buildAppliedWriteback(ws, draft, now());
      if (!ws.artifacts.design) {
        ws.artifacts.design = { kind: 'design', content: '', revision: 1, approved: true };
      }
      ws.artifacts.design.content = mergeWritebackContent(ws.artifacts.design.content, block);
    }
    const backupNote = ws.backupSchemeName ? `落地前已备份为「${ws.backupSchemeName}」。` : '';
    const text = summary != null && String(summary).trim() ? String(summary) : '';
    const combined = text && backupNote && !/备份/.test(text) ? `${text}${backupNote}` : (text || backupNote);
    if (combined) dispatch({ type: 'summary', summary: combined });
    save();
    return getState();
  }

  /**
   * 放弃草稿（需求 6.5，Property 12）：丢弃本次草稿改动、恢复原方案不变。
   * 绝不调用 applyScheme（生效方案维持原样）；仅把工作区标记 discarded 并落盘。
   * @returns {object} 当前工作区快照
   */
  function discardDraft() {
    ws.status = 'discarded';
    save();
    return getState();
  }

  /**
   * 从轻量单发升级为完整工作流（需求 2.5）：仅应在用户经提问工具确认「升级」选项后由 UI 调用。
   * 引擎不特判应答文本，升级动作由此显式方法承载；转入 clarify 相位。
   * @returns {object} 当前工作区快照
   */
  function upgradeToFull() {
    applyUpgradeToFullState();
    save();
    return getState();
  }

  /**
   * 装载 / 恢复一个工作区（面板重开续跑，需求 8.4；测试用于播种任意初始状态）。
   * @param {object} workspace SpecWorkspace（或其序列化形态）
   * @returns {object} 当前工作区快照
   */
  /**
   * 同一会话续跑：不重置工作区 / 草稿，只追加用户消息并跑当前相位。
   * applied / discarded 终态拒绝续跑，避免覆盖已落地或已放弃的会话。
   */
  async function continueRequest(text) {
    if (ws.status === 'applied' || ws.status === 'discarded') return getState();
    dispatch({ type: 'user_message', text: String(text != null ? text : '') });
    ws.status = 'active';
    save();
    await runPhase(String(text != null ? text : ''));
    return getState();
  }

  function loadWorkspace(workspace) {
    ws = deserializeWorkspace(workspace);
    streamState = Array.isArray(ws.messages) && ws.messages.length
      ? seedStreamFromMessages(ws.messages)
      : initialStreamState();
    if (ws.draft && draft) replaceObject(draft, ws.draft);
    if (ws.draftDb && typeof ws.draftDb === 'object') {
      if (draftDb && typeof draftDb === 'object') replaceObject(draftDb, ws.draftDb);
      else draftDb = clone(ws.draftDb);
    }
    return getState();
  }

  /**
   * 当前工作区快照（结构化克隆，外部改动不影响内部状态）。
   * @returns {object} SpecWorkspace 快照
   */
  function getState() {
    return snapshot();
  }

  return {
    startRequest,
    continueRequest,
    approveArtifact,
    updateArtifact,
    requestRevision,
    backToPhase,
    pause,
    resume,
    abort,
    applyDraft,
    discardDraft,
    upgradeToFull,
    markBackup,
    loadWorkspace,
    getState,
  };
}
