// 配置 Agent 循环引擎测试（阶段 2）：mock LLM 脚本化工具调用序列，验证 drift 软纠正、自愈、终止条件。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAgentLoop } from '../src/agent/loop.js';
import { createToolset } from '../src/agent/tools.js';
import { validateScheme } from '../src/config/validate-scheme.js';
import { buildSystemPrompt } from '../src/agent/prompt.js';

function baseScheme() {
  return {
    id: 's1', name: '测试',
    units: [
      { id: 'r', name: '审稿', enabled: true, trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string', desc: '' }] } } } },
    ],
    review: { outputs: [] }, presets: {}, worldbook: { profiles: {} },
  };
}

// 脚本化 mock LLM：按调用次数依次返回预设的 {text, toolCalls}。
function scriptLLM(script) {
  let i = 0;
  const calls = [];
  const fn = async (messages, specs) => {
    calls.push({ messages: messages.slice(), specs });
    const step = script[Math.min(i, script.length - 1)];
    i += 1;
    return typeof step === 'function' ? step(messages) : step;
  };
  fn.calls = calls;
  return fn;
}

test('正常路径：list → upsert → finish', async () => {
  const draft = baseScheme();
  const tk = createToolset(draft, { validateScheme });
  const llm = scriptLLM([
    { text: '先看现状', toolCalls: [{ id: '1', name: 'list_units', args: {} }] },
    { text: '加个面板', toolCalls: [{ id: '2', name: 'get_field_catalog', args: { unitId: 'r' } }] },
    { text: '', toolCalls: [{ id: '3', name: 'upsert_output', args: { output: { id: 'o1', name: '面板', enabled: true, sourceUnitId: 'r', source: 'render', placement: 'live_panel', conditionMode: 'always', template: '{{comment}}' } } }] },
    { text: '完成', toolCalls: [{ id: '4', name: 'finish', args: { summary: '加了面板' } }] },
  ]);
  const r = await runAgentLoop({ llm, toolset: tk, systemPrompt: buildSystemPrompt(), userMessage: '加个面板显示点评' });
  assert.equal(r.status, 'finished');
  assert.equal(r.summary, '加了面板');
  assert.equal(draft.review.outputs.length, 1);
});

test('drift 软纠正：某轮只吐文本 → 追加提醒 → 下一轮补救', async () => {
  const draft = baseScheme();
  const tk = createToolset(draft, { validateScheme });
  const llm = scriptLLM([
    { text: '好的我帮你加一个单元', toolCalls: [] }, // drift
    { text: '这就调工具', toolCalls: [{ id: '1', name: 'finish', args: { summary: '空操作' } }] },
  ]);
  const r = await runAgentLoop({ llm, toolset: tk, userMessage: 'x' });
  assert.equal(r.status, 'finished');
  // 第二次调用 llm 时，历史里应已被追加一条 drift 提醒（user 角色）。
  const secondCallMsgs = llm.calls[1].messages;
  assert.ok(secondCallMsgs.some(m => m.role === 'user' && /没有调用任何工具/.test(m.content)), '应追加 drift 提醒');
  assert.ok(r.events.some(e => e.type === 'drift_recovery'));
});

test('自愈：配错字段 → 校验回灌 error → 下一轮修正 → finish', async () => {
  const draft = baseScheme();
  const tk = createToolset(draft, { validateScheme });
  const llm = scriptLLM([
    { text: '读字段', toolCalls: [{ id: '1', name: 'get_field_catalog', args: { unitId: 'r' } }] },
    { text: '配输出', toolCalls: [{ id: '2', name: 'upsert_output', args: { output: { id: 'o1', sourceUnitId: 'r', source: 'render', placement: 'live_panel', conditionMode: 'always', template: '{{wrong}}' } } }] },
    // 上一步 validation 会回灌「没有的字段」，模型修正模板
    { text: '修正字段名', toolCalls: [{ id: '3', name: 'upsert_output', args: { output: { id: 'o1', name: '面板', enabled: true, sourceUnitId: 'r', source: 'render', placement: 'live_panel', conditionMode: 'always', template: '{{comment}}' } } }] },
    { text: '完成', toolCalls: [{ id: '4', name: 'finish', args: { summary: '修好了' } }] },
  ]);
  const r = await runAgentLoop({ llm, toolset: tk, userMessage: 'x' });
  assert.equal(r.status, 'finished');
  assert.equal(draft.review.outputs[0].template, '{{comment}}');
});

test('finish 被打回：草稿非法时 finish 不终止，继续修', async () => {
  const draft = baseScheme();
  const tk = createToolset(draft, { validateScheme });
  let phase = 0;
  const llm = async () => {
    phase += 1;
    if (phase === 1) {
      // 先制造一个非法输出
      return { text: '配个输出', toolCalls: [{ id: '1', name: 'upsert_output', args: { output: { id: 'bad', sourceUnitId: 'ghost', source: 'render', placement: 'user_after', conditionMode: 'always', template: 'x' } } }] };
    }
    if (phase === 2) {
      // 尝试 finish，会被打回（isError）
      return { text: '完成', toolCalls: [{ id: '2', name: 'finish', args: { summary: 'done' } }] };
    }
    if (phase === 3) {
      // 删掉非法输出
      return { text: '删掉', toolCalls: [{ id: '3', name: 'delete_output', args: { id: 'bad' } }] };
    }
    return { text: '再完成', toolCalls: [{ id: '4', name: 'finish', args: { summary: '清理后完成' } }] };
  };
  const r = await runAgentLoop({ llm, toolset: tk, userMessage: 'x', maxRounds: 10 });
  assert.equal(r.status, 'finished');
  assert.equal(r.summary, '清理后完成');
  assert.equal(draft.review.outputs.length, 0);
});

test('完整工作流执行相位：空 finish 被打回后继续实际写草稿', async () => {
  const draft = baseScheme();
  const tk = createToolset(draft, {
    validateScheme,
    phasePolicy: { phase: 'execute', writeToolsEnabled: true, requireDraftChange: true },
  });
  const llm = scriptLLM([
    { text: '先声明完成', toolCalls: [{ id: 'f0', name: 'finish', args: { summary: '已配置完成' } }] },
    { text: '补写草稿', toolCalls: [{ id: 'w1', name: 'set_showcase_html', args: { html: '<div>配置面板</div>' } }] },
    { text: '再完成', toolCalls: [{ id: 'f1', name: 'finish', args: { summary: '已写入草稿：新增橱窗页面；待用户确认应用' } }] },
  ]);
  const events = [];
  const r = await runAgentLoop({ llm, toolset: tk, userMessage: 'x', maxRounds: 5, onEvent: e => events.push(e) });

  assert.equal(r.status, 'finished');
  assert.equal(r.summary, '已写入草稿：新增橱窗页面；待用户确认应用');
  assert.equal(draft.showcaseHtml, '<div>配置面板</div>');
  assert.ok(events.some(e => e.type === 'tool_result' && e.name === 'finish' && e.isError && e.structured.reasonCode === 'no_draft_changes'));
});

test('maxRounds 到顶强制停（模型一直不 finish）', async () => {
  const draft = baseScheme();
  const tk = createToolset(draft, { validateScheme });
  const llm = scriptLLM([{ text: '看看', toolCalls: [{ id: '1', name: 'list_units', args: {} }] }]); // 永远只 list
  const r = await runAgentLoop({ llm, toolset: tk, userMessage: 'x', maxRounds: 3 });
  assert.equal(r.status, 'maxRounds');
  assert.equal(r.rounds, 3);
});

test('循环会等待异步工具结果再回灌给下一轮', async () => {
  let executed = 0;
  const toolset = {
    specs: [{ type: 'function', sideEffectLevel: 'none', function: { name: 'read_async' } }],
    get finished() { return null; },
    async execute(call) {
      executed += 1;
      const raw = { ok: true, value: 42 };
      return {
        callId: call.id,
        name: call.name,
        isError: false,
        structured: raw,
        content: JSON.stringify(raw),
        executionStatus: 'ok',
      };
    },
  };
  const llm = scriptLLM([
    { text: '读异步信息', toolCalls: [{ id: 'async-1', name: 'read_async', args: {} }] },
    (messages) => {
      const toolMsg = messages.find(m => m.role === 'tool' && m.callId === 'async-1');
      assert.ok(toolMsg, '第二轮前应已有工具消息');
      assert.equal(toolMsg.content, JSON.stringify({ ok: true, value: 42 }));
      return { text: '看到了', toolCalls: [] };
    },
  ]);
  const r = await runAgentLoop({ llm, toolset, userMessage: 'x', maxRounds: 2 });
  assert.equal(executed, 1);
  assert.equal(r.status, 'maxRounds');
});

test('重复相同只读工具调用复用缓存且不显示为需修正', async () => {
  let readCount = 0;
  let finished = null;
  const okResult = (call, raw) => ({
    callId: call.id,
    name: call.name,
    isError: false,
    structured: raw,
    content: JSON.stringify(raw),
    executionStatus: 'ok',
  });
  const toolset = {
    specs: [
      { type: 'function', sideEffectLevel: 'none', function: { name: 'read_state' } },
      { type: 'function', sideEffectLevel: 'sandbox', function: { name: 'finish' } },
    ],
    get finished() { return finished; },
    async execute(call) {
      if (call.name === 'read_state') {
        readCount += 1;
        return okResult(call, { ok: true, state: 'ready' });
      }
      if (call.name === 'finish') {
        finished = { summary: call.args.summary };
        return okResult(call, { ok: true, finished: true, summary: finished.summary });
      }
      throw new Error(`unexpected tool ${call.name}`);
    },
  };
  const llm = scriptLLM([
    { text: '先查', toolCalls: [{ id: 'r1', name: 'read_state', args: { a: 1, b: 2 } }] },
    { text: '再查一次', toolCalls: [{ id: 'r2', name: 'read_state', args: { b: 2, a: 1 } }] },
    { text: '完成', toolCalls: [{ id: 'f1', name: 'finish', args: { summary: 'done' } }] },
  ]);
  const events = [];
  const r = await runAgentLoop({ llm, toolset, userMessage: 'x', maxRounds: 5, onEvent: e => events.push(e) });

  assert.equal(r.status, 'finished');
  assert.equal(readCount, 1);
  const cached = events.find(e => e.type === 'tool_result' && e.name === 'read_state' && e.structured && e.structured.cached);
  assert.ok(cached, '重复只读查询应复用缓存结果');
  assert.equal(cached.isError, false, '复用成功的只读结果不应显示为需修正');
  assert.equal(cached.executionStatus, 'ok');
  assert.equal(cached.structured.state, 'ready');
});

test('写工具成功后允许重新执行相同参数的只读验收查询', async () => {
  let readCount = 0;
  let value = 'before';
  let finished = null;
  const okResult = (call, raw) => ({
    callId: call.id,
    name: call.name,
    isError: false,
    structured: raw,
    content: JSON.stringify(raw),
    executionStatus: 'ok',
  });
  const toolset = {
    specs: [
      { type: 'function', sideEffectLevel: 'none', function: { name: 'read_state' } },
      { type: 'function', sideEffectLevel: 'sandbox', function: { name: 'write_state' } },
      { type: 'function', sideEffectLevel: 'sandbox', function: { name: 'finish' } },
    ],
    get finished() { return finished; },
    async execute(call) {
      if (call.name === 'read_state') {
        readCount += 1;
        return okResult(call, { ok: true, value });
      }
      if (call.name === 'write_state') {
        value = call.args.value;
        return okResult(call, { ok: true, value });
      }
      if (call.name === 'finish') {
        finished = { summary: call.args.summary };
        return okResult(call, { ok: true, finished: true, summary: finished.summary });
      }
      throw new Error(`unexpected tool ${call.name}`);
    },
  };
  const llm = scriptLLM([
    { text: '先读', toolCalls: [{ id: 'r1', name: 'read_state', args: {} }] },
    { text: '写入', toolCalls: [{ id: 'w1', name: 'write_state', args: { value: 'after' } }] },
    { text: '再读验收', toolCalls: [{ id: 'r2', name: 'read_state', args: {} }] },
    { text: '完成', toolCalls: [{ id: 'f1', name: 'finish', args: { summary: 'done' } }] },
  ]);
  const events = [];
  const r = await runAgentLoop({ llm, toolset, userMessage: 'x', maxRounds: 5, onEvent: e => events.push(e) });

  assert.equal(r.status, 'finished');
  assert.equal(readCount, 2, '写工具成功后同参数只读查询应重新执行');
  assert.ok(!events.some(e => e.type === 'tool_result' && e.name === 'read_state' && e.structured && e.structured.cached),
    '写后验收查询不应复用写前缓存');
  const lastRead = events.filter(e => e.type === 'tool_result' && e.name === 'read_state').at(-1);
  assert.equal(lastRead.structured.value, 'after');
});

test('abort：signal 中止循环', async () => {
  const draft = baseScheme();
  const tk = createToolset(draft, { validateScheme });
  const ac = new AbortController();
  const llm = async () => { ac.abort(); return { text: '', toolCalls: [{ id: '1', name: 'list_units', args: {} }] }; };
  const r = await runAgentLoop({ llm, toolset: tk, userMessage: 'x', signal: ac.signal });
  assert.equal(r.status, 'aborted');
});

test('llm 抛错 → 系统失败 fail-fast（向上抛）', async () => {
  const draft = baseScheme();
  const tk = createToolset(draft, { validateScheme });
  const llm = async () => { throw new Error('网络炸了'); };
  await assert.rejects(() => runAgentLoop({ llm, toolset: tk, userMessage: 'x' }), /网络炸了/);
});

test('事件流包含完整生命周期', async () => {
  const draft = baseScheme();
  const tk = createToolset(draft, { validateScheme });
  const llm = scriptLLM([{ text: '完成', toolCalls: [{ id: '1', name: 'finish', args: { summary: 's' } }] }]);
  const seen = [];
  const r = await runAgentLoop({ llm, toolset: tk, userMessage: 'x', onEvent: e => seen.push(e.type) });
  assert.ok(seen.includes('run_started'));
  assert.ok(seen.includes('tool_call'));
  assert.ok(seen.includes('tool_result'));
  assert.ok(seen.includes('finished'));
  assert.equal(r.status, 'finished');
});

test('tool_call/tool_result 事件带同一个 call id，供 UI 合并步骤', async () => {
  const draft = baseScheme();
  const tk = createToolset(draft, { validateScheme });
  const llm = scriptLLM([{ text: '完成', toolCalls: [{ id: 'same-id', name: 'finish', args: { summary: 's' } }] }]);
  const events = [];
  await runAgentLoop({ llm, toolset: tk, userMessage: 'x', onEvent: e => events.push(e) });
  const call = events.find(e => e.type === 'tool_call');
  const result = events.find(e => e.type === 'tool_result');
  assert.equal(call.id, 'same-id');
  assert.equal(result.id, 'same-id');
});
