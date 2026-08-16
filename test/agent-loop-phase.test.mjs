// loop.js 相位化测试（node:test + fast-check）。
// 对应 config-assistant-workflow design.md 的 Property 6（6.1）、Property 23（6.2）
// 与需求 14.12（6.3 单元）。每条正确性属性由单独一条 fast-check 测试实现（≥100 次迭代）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { runAgentLoop, decideToolControlFlow } from '../src/agent/loop.js';
import { createToolset } from '../src/agent/tools.js';
import { createLlm } from '../src/agent/llm.js';
import { serializeToolCalls } from '../src/agent/protocol-parser.js';
import { validateScheme } from '../src/config/validate-scheme.js';

const RUNS = 100;

function baseScheme() {
  return {
    id: 's1', name: '测试方案',
    units: [
      { id: 'r', name: '审稿', enabled: true, trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string', desc: '' }] } } } },
    ],
    review: { outputs: [] }, presets: { '默认': {} }, worldbook: { profiles: { default: { name: '默认方案' } } },
  };
}

// 恒定返回 0 工具调用的 mock LLM（模拟「只回文字不动手」的一轮），无解析诊断。
function textOnlyLLM() {
  return async () => ({ text: '我先跟你聊聊需求，不急着动手。', toolCalls: [] });
}

// =====================================================================
// Feature: config-assistant-workflow, Property 6: drift 纠正随相位策略开关
// Validates: Requirements 3.2, 6.2
// 对任意相位策略与一轮 0 工具调用的模型回复，当且仅当 phasePolicy.driftEnabled === true 时，
// runAgentLoop SHALL 追加 drift 提醒；driftEnabled === false 时 SHALL NOT 追加提醒
// （直接进入暂停）。driftEnabled === true 时提醒有次数上限（maxConsecutiveDrift，默认 1）：
// 达上限仍无工具调用则转入暂停，避免反复生成雷同内容空转到 maxRounds。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 6: drift 纠正随相位策略开关', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),                       // driftEnabled
      fc.boolean(),                       // writeToolsEnabled（不影响 drift，仅证明策略其它字段无干扰）
      fc.boolean(),                       // askUserEnabled（同上）
      fc.integer({ min: 2, max: 5 }),     // maxRounds
      async (driftEnabled, writeToolsEnabled, askUserEnabled, maxRounds) => {
        const phasePolicy = { driftEnabled, writeToolsEnabled, askUserEnabled };
        const tk = createToolset(baseScheme(), { validateScheme, phasePolicy });
        const events = [];
        const r = await runAgentLoop({
          llm: textOnlyLLM(), toolset: tk, userMessage: 'x', maxRounds,
          phasePolicy, onEvent: (e) => events.push(e),
        });
        const droveDrift = events.some(e => e.type === 'drift_recovery');
        const hasReminder = r.messages.some(m => m.role === 'user' && /没有调用任何工具/.test(m.content));
        const awaited = events.some(e => e.type === 'awaiting_user');

        if (driftEnabled) {
          // 开：先追加一次 drift 提醒；模型仍只输出文字 → 达连续上限后转入暂停（不空转到 maxRounds）。
          assert.ok(droveDrift, 'driftEnabled=true 应触发 drift_recovery');
          assert.ok(hasReminder, 'driftEnabled=true 应追加 drift 提醒');
          assert.equal(r.status, 'awaiting_user', 'drift 达上限仍不动手应暂停等用户');
          assert.ok(awaited, 'driftEnabled=true 达 drift 上限应发 awaiting_user');
        } else {
          // 关：不追加提醒，进入暂停并结束本次运行。
          assert.ok(!droveDrift, 'driftEnabled=false 不应触发 drift_recovery');
          assert.ok(!hasReminder, 'driftEnabled=false 不应追加 drift 提醒');
          assert.equal(r.status, 'awaiting_user');
          assert.ok(awaited, 'driftEnabled=false 应发 awaiting_user');
          assert.equal(r.rounds, 1, '首轮即暂停，不消耗后续自主轮次');
        }
      },
    ),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 23: 控制流依结构化状态决策
// Validates: Requirements 11.3, 11.4
// 对任意工具结果，工作流引擎「是否回灌重试 / fail-fast」的决策 SHALL 仅由 executionStatus 决定：
//   system_error → fail-fast，recoverable_error / ok → 回灌继续；
// 决策 SHALL NOT 依赖错误消息字符串内容。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 23: 控制流依结构化状态决策', () => {
  fc.assert(
    fc.property(
      fc.constantFrom('ok', 'recoverable_error', 'system_error'),
      fc.string(),   // 任意错误消息文本
      fc.string(),   // 另一段任意文本（reasonCode 之类）
      (executionStatus, message, reasonCode) => {
        // 构造带同一 executionStatus 但不同消息字符串的两个结果，决策必须一致（只看状态）。
        const resultA = { executionStatus, error: message, reasonCode };
        const resultB = { executionStatus, error: message + '_变体', reasonCode: reasonCode + 'x' };
        const decA = decideToolControlFlow(resultA.executionStatus);
        const decB = decideToolControlFlow(resultB.executionStatus);
        assert.equal(decA, decB, '同一状态、不同消息 → 决策必须一致');

        const expected = executionStatus === 'system_error' ? 'fail_fast' : 'feed_back';
        assert.equal(decA, expected);
      },
    ),
    { numRuns: RUNS },
  );
});

// =====================================================================
// 单元测试（6.3 / 需求 14.12）：兼容模式下 <tool_call> 文本块发起的 ask_user
// 经解析后驱动与原生函数调用一致的 await_user 暂停路径。
// =====================================================================
test('兼容模式：<tool_call> 发起的 ask_user 驱动同一 await_user 暂停路径', async () => {
  // 构造一个文本协议 ask_user 块（序列化侧统一 {args:{...}} 包一层，解析侧宽松取回）。
  const askBlock = serializeToolCalls([{
    callId: 'q1',
    toolName: 'ask_user',
    args: {
      question: '这看起来是新增功能，要升级为完整工作流吗？',
      options: [{ label: '升级为完整工作流' }, { label: '保持轻量单发' }],
      allowFreeInput: false,
    },
  }]);
  // 副 API 原生返回一段旁白 + 文本协议工具块（无原生 tool_calls）。
  const generateRaw = async () => `我理解了你的需求。\n${askBlock}`;
  const llm = createLlm({ id: 'p', model: 'm' }, {
    generateRaw,
    textProtocol: true,
    buildTextProtocolPrompt: () => '（文本协议格式说明）',
    buildCustomApi: () => ({}),
  });

  // clarify/design/lite 相位：暴露 ask_user（askUserEnabled=true）、drift 关闭。
  const tk = createToolset(baseScheme(), {
    validateScheme,
    phasePolicy: { writeToolsEnabled: false, askUserEnabled: true, driftEnabled: false },
  });

  const events = [];
  const r = await runAgentLoop({
    llm, toolset: tk, userMessage: '帮我加一个新单元', maxRounds: 5,
    phasePolicy: { writeToolsEnabled: false, askUserEnabled: true, driftEnabled: false },
    onEvent: (e) => events.push(e),
  });

  // 结束于暂停等用户应答。
  assert.equal(r.status, 'awaiting_user');

  // 发出了携带 prompt 的 question 事件（与原生路径一致）。
  const qEvent = events.find(e => e.type === 'question');
  assert.ok(qEvent, '应发 question 事件');
  assert.equal(qEvent.prompt.question, '这看起来是新增功能，要升级为完整工作流吗？');
  assert.deepEqual(qEvent.prompt.options.map(o => o.label), ['升级为完整工作流', '保持轻量单发']);
  assert.equal(qEvent.prompt.allowFreeInput, false);

  // 发出了 awaiting_user 事件。
  assert.ok(events.some(e => e.type === 'awaiting_user'), '应发 awaiting_user 事件');

  // transcript 良构：ask_user 调用得到占位 tool 结果 {awaiting:true}。
  const toolMsg = r.messages.find(m => m.role === 'tool' && m.name === 'ask_user');
  assert.ok(toolMsg, '应为 ask_user 调用回一个占位 tool 结果');
  assert.deepEqual(JSON.parse(toolMsg.content), { awaiting: true });

  // 未追加 drift 提醒。
  assert.ok(!r.messages.some(m => m.role === 'user' && /没有调用任何工具/.test(m.content)), '不应追加 drift 提醒');
});

test('submit_phase_review 驱动 phase_review 暂停路径', async () => {
  const llm = async () => ({
    text: '当前阶段已经整理完毕。',
    toolCalls: [{
      id: 'pr1',
      name: 'submit_phase_review',
      args: { phase: 'clarify', summary: 'REQ-1 每隔固定轮数做全量总结。\n验收：有自动触发单元；写入主世界书蓝灯' },
    }],
  });
  const phasePolicy = { phase: 'clarify', writeToolsEnabled: false, askUserEnabled: true, phaseReviewEnabled: true, driftEnabled: false };
  const tk = createToolset(baseScheme(), { validateScheme, phasePolicy });
  const events = [];
  const r = await runAgentLoop({
    llm,
    toolset: tk,
    userMessage: '帮我新增一个功能',
    maxRounds: 5,
    phasePolicy,
    onEvent: (e) => events.push(e),
  });

  assert.equal(r.status, 'awaiting_user');
  const review = events.find(e => e.type === 'phase_review');
  assert.ok(review, '应发 phase_review 事件');
  assert.equal(review.phase, 'clarify');
  assert.match(review.summary, /REQ-1/);
  assert.ok(Array.isArray(review.items) && review.items[0].id === 'REQ-1');
  assert.ok(events.some(e => e.type === 'awaiting_user' && e.reason === 'phase_review'), '应以 phase_review 原因暂停');
  assert.ok(!events.some(e => e.type === 'question'), '阶段审阅不应生成 question 事件');
  const toolMsg = r.messages.find(m => m.role === 'tool' && m.name === 'submit_phase_review');
  assert.deepEqual(JSON.parse(toolMsg.content), { phaseReview: true });
});
