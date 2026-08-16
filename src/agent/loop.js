// agent/loop.js —— 配置 Agent 的工具循环引擎（纯编排，副作用注入）。
//
// 设计见《异步助手-配置Agent设计.md》§三与 config-assistant-workflow design.md（相位化）。要点：
//  - canonical 消息 / ToolCall / ToolResult：provider 差异收口在注入的 llm 适配器里，这里只认归一形状。
//  - 循环：调 llm → 拿到 {text, toolCalls, diagnostics} → 执行工具 → 回灌 tool 消息 → 下一轮。
//  - 相位策略（phasePolicy，可缺省）：
//      · driftEnabled === false → 某轮 0 工具调用不追加 drift 提醒，改发 awaiting_user 事件并结束本次运行（暂停等用户）。
//        driftEnabled === true / 缺省 → 保留既有 drift 软纠正（追加合成 user 提醒，继续）。
//  - 控制流裁决依结构化 executionStatus（需求 11.3/11.4）：system_error → fail-fast；ok/recoverable_error → 回灌继续。
//  - 兼容模式：本轮无有效工具调用但有解析诊断 → 把诊断拼成一条 user 提醒回灌，供弱模型自纠正（需求 10.3）。
//  - ask_user（control:'await_user'）：先回占位 tool 结果保持 transcript 良构，再发 question + awaiting_user 事件并结束本次运行进入暂停（需求 14.3）。
//  - 终止：finished / maxRounds / awaiting_user（暂停）/ 工具系统失败(throw) / 外部 abort。
//  - onEvent 把过程事件吐给 UI（journal 化时间线）。
//
// 注入依赖：
//   llm(messages, toolSpecs, { signal }) => Promise<{ text, toolCalls:[{id,name,args}], diagnostics? }>
//   toolset: createToolset(...) 的返回（含 specs / execute / finished）
//
// 返回：{ status:'finished'|'maxRounds'|'awaiting_user'|'aborted', rounds, summary, messages, events }

import { driftReminder } from './prompt.js';

// ── 依结构化执行状态裁决控制流（需求 11.3/11.4，design Property 23）──
// 仅依据 executionStatus 决定「fail-fast 还是回灌继续」，绝不解析错误消息字符串内容：
//   · 'system_error'                 → 'fail_fast'（终止本次运行）
//   · 'ok' / 'recoverable_error' / 其它 → 'feed_back'（把工具结果回灌历史，模型下一轮据此修正）
// 纯函数，供循环调用，同时供属性测试直接验证「决策只由状态决定，与消息文本无关」。
export function decideToolControlFlow(executionStatus) {
  return executionStatus === 'system_error' ? 'fail_fast' : 'feed_back';
}

// 把解析诊断（坏工具块原因码）拼成一条合成 user 提醒，供兼容模式弱模型自纠正（需求 10.3）。
function formatDiagnosticsFeedback(diagnostics) {
  const lines = diagnostics.map((d) => {
    const idPart = d && d.callId ? `（id=${d.callId}）` : '';
    const namePart = d && d.toolName ? ` name=${d.toolName}` : '';
    return `- 工具块${idPart}${namePart} 解析失败：${d && d.reason}`;
  });
  return [
    '你上一轮的工具调用块存在解析问题，未被执行：',
    lines.join('\n'),
    '请修正后重新发出工具调用（检查 <tool_call id="..." name="...">{JSON}</tool_call> 的属性拼写与 JSON 合法性）。',
  ].join('\n');
}

function stableToolArgs(value) {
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
  return JSON.stringify(normalize(value && typeof value === 'object' ? value : {}));
}

function buildSpecMap(specs) {
  const map = new Map();
  for (const spec of Array.isArray(specs) ? specs : []) {
    const name = spec && spec.function && spec.function.name;
    if (name) map.set(name, spec);
  }
  return map;
}

function isReadOnlyToolCall(specsByName, call) {
  const spec = specsByName.get(call && call.name);
  return !!(spec && spec.sideEffectLevel === 'none');
}

function cachedReadOnlyToolResult(call, cached) {
  const raw = {
    ...((cached && cached.structured && typeof cached.structured === 'object') ? cached.structured : {}),
    cached: true,
    cacheHint: `已复用本轮相同草稿状态下只读工具「${call && call.name || ''}」的上次结果。`,
  };
  return {
    callId: (call && call.id) || (call && call.name) || 'call',
    name: call && call.name,
    isError: !!(cached && cached.isError),
    structured: raw,
    content: JSON.stringify(raw),
    executionStatus: (cached && cached.executionStatus) || 'ok',
    reasonCode: cached && cached.reasonCode,
    retryable: cached && cached.retryable,
  };
}

export async function runAgentLoop(opts = {}) {
  const {
    llm,
    toolset,
    systemPrompt,
    tailPrompt,             // 可选：历史+用户输入之后的末尾提醒（格式铁律 / 使用政策等）
    userMessage,
    maxRounds = 12,
    signal,                 // 可选 AbortSignal
    onEvent = () => {},
    phasePolicy,            // 可选相位策略：{ writeToolsEnabled, driftEnabled, askUserEnabled, ... }
  } = opts;

  if (typeof llm !== 'function') throw new Error('runAgentLoop 缺少 llm 适配器');
  if (!toolset || typeof toolset.execute !== 'function') throw new Error('runAgentLoop 缺少 toolset');

  // drift 缺省全开（向后兼容）：仅当相位策略显式 driftEnabled === false 才关闭。
  const driftEnabled = !(phasePolicy && phasePolicy.driftEnabled === false);
  // 连续 drift 上限：模型连续 N 轮只输出文字（不调工具）后，视为它有意纯文字回复（闲聊 / 拒绝 /
  // 需要澄清），停止逼它调工具，转入暂停等用户输入。默认 1（提醒一次仍不动就暂停），避免反复生成雷同内容。
  const maxConsecutiveDrift = Number.isFinite(phasePolicy && phasePolicy.maxConsecutiveDrift)
    ? phasePolicy.maxConsecutiveDrift
    : 1;

  const events = [];
  const emit = (type, data) => { const ev = { type, ...data }; events.push(ev); try { onEvent(ev); } catch (_) {} };

  const messages = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  if (userMessage) messages.push({ role: 'user', content: String(userMessage) });

  const aborted = () => signal && signal.aborted;
  const specsByName = buildSpecMap(toolset.specs);
  const readOnlyToolCache = new Map();

  let rounds = 0;
  let consecutiveDrift = 0; // 连续「只输出文字、无工具调用」的轮数（调工具后清零）
  emit('run_started', { maxRounds });

  while (rounds < maxRounds) {
    if (aborted()) { emit('aborted', { rounds }); return done('aborted'); }
    rounds += 1;
    emit('round_started', { round: rounds });

    let reply;
    try {
      reply = await llm(messages, toolset.specs, { signal, tailPrompt });
    } catch (e) {
      if (aborted()) { emit('aborted', { rounds }); return done('aborted'); }
      emit('llm_error', { round: rounds, message: e && e.message || String(e) });
      throw e; // LLM 调用失败属系统失败，fail-fast
    }
    if (aborted()) { emit('aborted', { rounds }); return done('aborted'); }

    const text = reply && reply.text ? String(reply.text) : '';
    const toolCalls = (reply && Array.isArray(reply.toolCalls)) ? reply.toolCalls : [];
    const diagnostics = (reply && Array.isArray(reply.diagnostics)) ? reply.diagnostics : [];

    // 把 assistant 这轮回复入历史（含工具调用，供 provider 续接）。
    messages.push({ role: 'assistant', content: text, toolCalls });
    if (text) emit('assistant_text', { round: rounds, text });

    // 本轮没有任何有效工具调用。
    if (!toolCalls.length) {
      // 兼容模式：有解析诊断（坏工具块）→ 合成 user 反馈回灌，供弱模型自纠正（需求 10.3）。
      if (diagnostics.length) {
        emit('diagnostics_feedback', { round: rounds, diagnostics });
        messages.push({ role: 'user', content: formatDiagnosticsFeedback(diagnostics) });
        continue;
      }
      if (toolset.finished) { emit('finished', { round: rounds }); return done('finished'); }
      // driftEnabled === false（澄清 / 设计等只读相位）：不追加 drift 提醒，进入暂停等用户输入（需求 3.2/3.3/3.4）。
      if (!driftEnabled) {
        emit('awaiting_user', { round: rounds, reason: 'no_tool_call' });
        return done('awaiting_user');
      }
      // driftEnabled === true：drift 软纠正，但有次数上限。
      // 连续 drift 达上限（模型执意只输出文字）→ 判定为它有意纯文字回复（闲聊 / 拒绝 / 澄清），
      // 停止逼它调工具，转入暂停等用户输入，避免反复生成雷同内容（loop 空转到 maxRounds）。
      consecutiveDrift += 1;
      if (consecutiveDrift > maxConsecutiveDrift) {
        emit('awaiting_user', { round: rounds, reason: 'text_only_response' });
        return done('awaiting_user');
      }
      emit('drift_recovery', { round: rounds });
      messages.push({ role: 'user', content: driftReminder('finish') });
      continue;
    }

    // 本轮有工具调用：清零 drift 计数（模型在实际动手）。
    consecutiveDrift = 0;

    // 执行本轮所有工具调用。
    let finishedThisRound = false;
    for (const call of toolCalls) {
      emit('tool_call', { round: rounds, id: call.id, name: call.name, args: call.args });
      let result;
      try {
        const signature = `${call && call.name || ''}:${stableToolArgs(call && call.args)}`;
        const isReadOnly = isReadOnlyToolCall(specsByName, call);
        if (isReadOnly && readOnlyToolCache.has(signature)) {
          result = cachedReadOnlyToolResult(call, readOnlyToolCache.get(signature));
        } else {
          result = await toolset.execute(call); // 工具系统失败会 throw（fail-fast）；await 兼容 async 世界书工具
          if (isReadOnly) {
            readOnlyToolCache.set(signature, result);
          } else if (!result.isError) {
            // 写工具成功后草稿状态可能已变化；之前的只读结果不再可靠。
            readOnlyToolCache.clear();
          }
        }
      } catch (e) {
        // 工具抛异常 = 系统失败：ToolSystemError 带 executionStatus='system_error'。
        // 依结构化执行状态裁决（需求 11.3/11.4），而非解析错误消息字符串。
        const status = (e && e.executionStatus) || 'system_error';
        if (decideToolControlFlow(status) === 'fail_fast') {
          emit('tool_system_error', { round: rounds, name: call.name, message: e && e.message || String(e), executionStatus: status });
          throw e;
        }
        // 理论不可达（execute 仅对系统失败抛出）；保守起见仍 fail-fast 以免静默吞错。
        emit('tool_system_error', { round: rounds, name: call.name, message: e && e.message || String(e), executionStatus: status });
        throw e;
      }
      emit('tool_result', { round: rounds, id: result.callId || call.id, name: call.name, isError: result.isError, structured: result.structured, executionStatus: result.executionStatus });

      // ask_user：工具结果携带 control:'await_user' → 进入暂停（需求 14.3，含兼容模式经 <tool_call> 发起，需求 14.12）。
      // 先回一个占位 tool 结果（{awaiting:true}）保持原生函数调用 transcript 良构（决策 6），
      // 再发 question（携带 prompt）+ awaiting_user 事件并结束本次运行；不追加 drift、不消耗后续自主轮次。
      if (result.structured && result.structured.control === 'await_user') {
        messages.push({ role: 'tool', callId: result.callId, name: result.name, content: JSON.stringify({ awaiting: true }) });
        emit('question', { round: rounds, id: result.callId || call.id, name: result.name, prompt: result.structured.prompt });
        emit('awaiting_user', { round: rounds, reason: 'ask_user', id: result.callId || call.id });
        return done('awaiting_user');
      }

      if (result.structured && result.structured.control === 'phase_review') {
        messages.push({ role: 'tool', callId: result.callId, name: result.name, content: JSON.stringify({ phaseReview: true }) });
        emit('phase_review', {
          round: rounds,
          id: result.callId || call.id,
          name: result.name,
          phase: result.structured.phase,
          summary: result.structured.summary,
          items: Array.isArray(result.structured.items) ? result.structured.items : [],
        });
        emit('awaiting_user', { round: rounds, reason: 'phase_review', id: result.callId || call.id });
        return done('awaiting_user');
      }

      // 常规工具结果：依结构化执行状态回灌继续（system_error 已在上面的 catch fail-fast）。
      messages.push({ role: 'tool', callId: result.callId, name: result.name, content: result.content });
      if (call.name === 'finish' && !result.isError && toolset.finished) finishedThisRound = true;
    }

    if (finishedThisRound) { emit('finished', { round: rounds }); return done('finished'); }
  }

  emit('max_rounds', { rounds });
  return done('maxRounds');

  function done(status) {
    return {
      status,
      rounds,
      summary: toolset.finished ? toolset.finished.summary : '',
      messages,
      events,
    };
  }
}
