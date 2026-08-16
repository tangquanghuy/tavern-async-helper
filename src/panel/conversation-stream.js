// 对话流 reducer（Conversation_Stream）—— 纯函数、无 DOM 依赖，可 node:test 直接测。
//
// 修掉历史吞没根因：旧版 agent-chat.js 每条 bot 消息只有单个 `text` 字段，`assistant_text`
// 事件用 `botMsg.text = ev.text.trim()` 逐轮覆盖、`finish` 时又被 summary 覆盖，导致模型
// 每轮旁白被后一轮抹掉。本 reducer 改为「追加式」：每轮非空旁白追加一条独立 narration 消息，
// 收尾摘要作为**新增**条目追加，永不覆盖既有条目。
//
// 事件词汇（与 loop.js emit 的事件对齐，另加 UI 侧的用户消息事件）：
//   run_started     { runId? }                     —— 新一次运行开始，重置当前 turn
//   user_message    { text }                        —— 用户消息（role:'user'）
//   assistant_text  { text, round? }                —— 某轮助手旁白（剥离工具块后追加）
//   tool_call       { id|callId, name, args, round? }—— 工具调用（挂在当前 turn 的 steps 下）
//   tool_result     { id|callId, name, isError, structured, executionStatus } —— 工具结果（结算步骤）
//   question        { prompt:{question,options,allowFreeInput}, id? } —— 提问工具选项卡片
//   finish|finished|summary { summary?|text? }       —— 收尾摘要（追加，不覆盖旁白）
//
// 对外导出：
//   initialStreamState()               -> 初始状态
//   reduceEvent(state, event)          -> 新状态（不改动入参，纯函数）
//   reduceEvents(events, state?)       -> 顺序归约整串事件后的最终状态
//
// 数据模型（对齐 design.md 的 Message）：
//   Message = { id, seq, role, kind, text, runId?, steps?, options?, allowFreeInput?, answered? }
//     kind: 'narration' | 'summary' | 'question' | ...
//   Step    = { callId, name, args, status:'running'|'done'|'error', isError?, structured?, executionStatus? }
//
// 需求追溯：Requirements 1.1, 1.2, 1.3, 1.4, 1.6（1.5 的剥离逻辑复用 protocol-parser.stripToolCallBlocks）

import { stripToolCallBlocks } from '../agent/protocol-parser.js';

// 安全网：剥掉模型可能"用文字假装调用工具"的残留（如 `[调用工具] ask_user({...})`），
// 避免原始 JSON 泄露给用户。从首个此类标记处截断到文本末尾（这类内容通常在末尾整段出现）。
function stripToolCallEcho(text) {
  const s = String(text == null ? '' : text);
  const markers = ['[调用工具]', '【调用工具】', '[工具调用]'];
  let cut = -1;
  for (const mk of markers) {
    const i = s.indexOf(mk);
    if (i >= 0 && (cut < 0 || i < cut)) cut = i;
  }
  return (cut >= 0 ? s.slice(0, cut) : s).trim();
}

/**
 * 初始对话流状态。
 * `_turnId` 指向「当前 assistant turn」消息 id（工具步骤挂其下）；null 表示尚无当前 turn。
 * `_runId` 为当前运行标识；`_runCount` 用于在未显式给出 runId 时生成稳定 runId。
 */
export function initialStreamState() {
  return { messages: [], seq: 0, _turnId: null, _runId: null, _runCount: 0 };
}

// 追加一条新消息，返回 { state, message }。seq 全区单调递增，决定渲染顺序。
function appendMessage(state, fields) {
  const seq = state.seq + 1;
  const message = { id: `m${seq}`, seq, ...fields };
  return {
    state: { ...state, seq, messages: state.messages.concat([message]) },
    message,
  };
}

// 以 updater 生成的补丁不可变地更新指定 id 的消息（浅拷贝该消息，其余引用不变）。
function updateMessageById(state, id, updater) {
  const messages = state.messages.map((m) => (m.id === id ? { ...m, ...updater(m) } : m));
  return { ...state, messages };
}

// 确保存在「当前 turn」用于挂载工具步骤：有则返回其 id；无则新建一条空文本 assistant turn 容器。
// 空文本容器不是「旁白条目」（其 text 为空），仅承载步骤，不违反「空旁白不入流」（需求 1.3）。
function ensureCurrentTurn(state) {
  if (state._turnId) {
    const exists = state.messages.some((m) => m.id === state._turnId);
    if (exists) return { state, id: state._turnId };
  }
  const { state: ns, message } = appendMessage(state, {
    role: 'assistant',
    kind: 'narration',
    text: '',
    runId: state._runId,
    steps: [],
  });
  return { state: { ...ns, _turnId: message.id }, id: message.id };
}

// 把一个工具步骤挂到当前 turn 的 steps 尾部。
function addStepToCurrentTurn(state, step) {
  const { state: withTurn, id } = ensureCurrentTurn(state);
  return updateMessageById(withTurn, id, (m) => ({ steps: (m.steps || []).concat([step]) }));
}

// 依 callId 从后往前查找持有该步骤的消息 id（同一 run 内的最近一条）。
function findMessageIdByStepCallId(state, callId) {
  if (callId == null) return null;
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    const m = state.messages[i];
    if (m.steps && m.steps.some((s) => s.callId === callId)) return m.id;
  }
  return null;
}

// 结算某个工具步骤（更新其状态与结构化结果）；找不到对应步骤时退化为在当前 turn 追加一条已结算步骤。
function settleStep(state, callId, patch) {
  const targetId = findMessageIdByStepCallId(state, callId);
  if (targetId) {
    return updateMessageById(state, targetId, (m) => ({
      steps: m.steps.map((s) => (s.callId === callId ? { ...s, ...patch } : s)),
    }));
  }
  return addStepToCurrentTurn(state, { callId, ...patch });
}

/**
 * 归约单个事件，返回新状态。不改动入参 state（纯函数）。
 * @param {object} state 当前对话流状态
 * @param {object} event 对话事件（含 type 字段）
 * @returns {object} 新状态
 */
export function reduceEvent(state, event) {
  const s = state || initialStreamState();
  const type = event && event.type;

  switch (type) {
    case 'run_started': {
      const runCount = s._runCount + 1;
      const runId = event.runId || `run${runCount}`;
      return { ...s, _runId: runId, _runCount: runCount, _turnId: null };
    }

    case 'user_message':
    case 'user': {
      // 用户消息进入对话流；开启新的对话回合，重置当前 turn。
      const { state: ns } = appendMessage(s, {
        role: 'user',
        kind: 'narration',
        text: String(event.text != null ? event.text : ''),
        runId: s._runId,
      });
      return { ...ns, _turnId: null };
    }

    case 'assistant_text': {
      // 剥离工具块后为空（空串 / 纯空白 / 仅含 <tool_call> 块）→ 不新增旁白条目（需求 1.3）。
      // 再经 stripToolCallEcho 剥掉模型用文字假装调用工具的残留，避免 JSON 泄露给用户。
      const clean = stripToolCallEcho(stripToolCallBlocks(String(event.text != null ? event.text : '')));
      if (!clean) return s;
      // 每轮非空旁白追加一条独立 narration 消息，永不覆盖既有（需求 1.1/1.2/1.4/1.6）。
      const { state: ns, message } = appendMessage(s, {
        role: 'assistant',
        kind: 'narration',
        text: clean,
        runId: s._runId,
        steps: [],
      });
      return { ...ns, _turnId: message.id };
    }

    case 'tool_call': {
      const callId = event.id || event.callId || `${event.round || 0}:${event.name}`;
      return addStepToCurrentTurn(s, {
        callId,
        name: event.name,
        args: event.args,
        status: 'running',
      });
    }

    case 'tool_result': {
      const callId = event.id || event.callId;
      return settleStep(s, callId, {
        name: event.name,
        status: event.isError ? 'error' : 'done',
        isError: !!event.isError,
        structured: event.structured,
        executionStatus: event.executionStatus,
      });
    }

    case 'question': {
      const prompt = event.prompt || {};
      const { state: ns } = appendMessage(s, {
        role: 'assistant',
        kind: 'question',
        text: String(prompt.question != null ? prompt.question : ''),
        options: Array.isArray(prompt.options) ? prompt.options.slice() : [],
        allowFreeInput: prompt.allowFreeInput !== false,
        answered: false,
        runId: s._runId,
      });
      return { ...ns, _turnId: null };
    }

    case 'phase_review': {
      const raw = event.summary != null ? event.summary : event.text;
      const text = String(raw != null ? raw : '').trim();
      if (!text) return { ...s, _turnId: null };
      const latest = s.messages[s.messages.length - 1];
      if (latest && latest.role === 'assistant' && String(latest.text || '').trim() === text) {
        return { ...s, _turnId: null };
      }
      const { state: ns } = appendMessage(s, {
        role: 'assistant',
        kind: 'artifact',
        text,
        runId: s._runId,
      });
      return { ...ns, _turnId: null };
    }

    case 'finish':
    case 'finished':
    case 'summary': {
      // 收尾摘要作为**新增**条目追加，不覆盖任何既有旁白（需求 1.2）。空摘要不新增。
      const raw = event.summary != null ? event.summary : event.text;
      const text = String(raw != null ? raw : '').trim();
      if (!text) return s;
      const { state: ns } = appendMessage(s, {
        role: 'assistant',
        kind: 'summary',
        text,
        runId: s._runId,
      });
      return { ...ns, _turnId: null };
    }

    default:
      return s;
  }
}

/**
 * 顺序归约整串事件，返回最终状态。
 * @param {Array<object>} events 按发生顺序排列的事件数组
 * @param {object} [state] 起始状态（默认全新初始状态）
 * @returns {object} 归约后的最终状态
 */
export function reduceEvents(events, state) {
  let acc = state || initialStreamState();
  const list = Array.isArray(events) ? events : [];
  for (const event of list) acc = reduceEvent(acc, event);
  return acc;
}
