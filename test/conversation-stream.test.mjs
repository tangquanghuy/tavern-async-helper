// 对话流 reducer 属性测试（node:test + fast-check）。
// 对应 config-assistant-workflow design.md 的 Property 1 / 2，每条 ≥100 次迭代。
// 每条正确性属性由单独一条 fast-check 测试实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { initialStreamState, reduceEvents } from '../src/panel/conversation-stream.js';
import { stripToolCallBlocks } from '../src/agent/protocol-parser.js';

const RUNS = 100;

// ── 生成器 ──
// 非空旁白文本：不含 tool_call 标记，且剥离后非空（前缀一个非空白字符保证 trim 后非空）。
const narrationText = fc
  .string({ maxLength: 20 })
  .map((s) => s.replace(/<\/?tool_call/gi, '_'))
  .map((s) => `x${s}`);

const TOOL_NAMES = ['inspect_scheme', 'upsert_unit', 'validate'];
const toolName = fc.constantFrom(...TOOL_NAMES);

// 一轮：一条非空旁白 + 若干工具步骤（步骤挂在该轮旁白下，不产生额外消息）。
const roundGen = fc.record({
  narration: narrationText,
  tools: fc.array(fc.record({ name: toolName, isError: fc.boolean() }), { maxLength: 3 }),
});

// =====================================================================
// Feature: config-assistant-workflow, Property 1: 对话流追加保持
// Validates: Requirements 1.1, 1.2, 1.4, 1.6
// 任意「用户消息 → 若干轮(旁白+工具步骤) → 收尾摘要」事件流，归约后 messages 按发生顺序
// 含全部非空旁白与摘要；收尾摘要作为新增条目出现、不覆盖任何既有旁白。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 1: 对话流追加保持', () => {
  fc.assert(
    fc.property(
      narrationText, // 用户首条消息
      fc.array(roundGen, { minLength: 1, maxLength: 6 }),
      narrationText, // 收尾摘要
      (userText, rounds, summaryText) => {
        const events = [{ type: 'run_started' }, { type: 'user_message', text: userText }];
        const expected = [{ role: 'user', kind: 'narration', text: userText }];

        rounds.forEach((r, ri) => {
          events.push({ type: 'assistant_text', round: ri + 1, text: r.narration });
          expected.push({ role: 'assistant', kind: 'narration', text: stripToolCallBlocks(r.narration) });
          r.tools.forEach((t, ti) => {
            const callId = `c${ri}_${ti}`;
            events.push({ type: 'tool_call', id: callId, name: t.name, args: {}, round: ri + 1 });
            events.push({ type: 'tool_result', id: callId, name: t.name, isError: t.isError, structured: {} });
          });
        });

        events.push({ type: 'finish', summary: summaryText });
        expected.push({ role: 'assistant', kind: 'summary', text: summaryText.trim() });

        const state = reduceEvents(events);
        // 工具步骤挂在旁白下，不产生额外消息 → 消息序列应与 expected 一一对应。
        const actual = state.messages.map((m) => ({ role: m.role, kind: m.kind, text: m.text }));
        assert.deepEqual(actual, expected);

        // 收尾摘要是最后一条、且为新增条目（不覆盖任何旁白）。
        const last = state.messages[state.messages.length - 1];
        assert.equal(last.kind, 'summary');
        assert.equal(last.text, summaryText.trim());

        // 全部旁白按产生顺序保留，数量不因摘要而减少。
        const narrations = state.messages.filter((m) => m.role === 'assistant' && m.kind === 'narration');
        assert.equal(narrations.length, rounds.length);
        rounds.forEach((r, i) => assert.equal(narrations[i].text, stripToolCallBlocks(r.narration)));
      },
    ),
    { numRuns: RUNS },
  );
});

test('phase_review：阶段审阅正文作为助手消息进入对话流', () => {
  const state = reduceEvents([
    { type: 'run_started' },
    { type: 'tool_call', id: 'pr1', name: 'submit_phase_review', args: { phase: 'clarify', summary: '需求已确认。' } },
    { type: 'tool_result', id: 'pr1', name: 'submit_phase_review', isError: false, structured: { control: 'phase_review', phase: 'clarify', summary: '需求已确认。' } },
    { type: 'phase_review', id: 'pr1', phase: 'clarify', summary: '需求已确认。' },
  ]);

  assert.equal(state.messages.length, 2);
  assert.equal(state.messages[0].role, 'assistant');
  assert.equal(state.messages[0].steps[0].name, 'submit_phase_review');
  assert.equal(state.messages[1].role, 'assistant');
  assert.equal(state.messages[1].kind, 'artifact');
  assert.equal(state.messages[1].text, '需求已确认。');
});

// ── Property 2 生成器：空 / 纯空白 / 仅含 tool_call 块（剥离后为空）的旁白文本 ──
const whitespace = fc.array(fc.constantFrom(' ', '\t', '\n', '\r'), { maxLength: 8 }).map((a) => a.join(''));
const toolBlockId = fc.string({ minLength: 1, maxLength: 6 }).map((s) => s.replace(/["<>]/g, '_') || 'c');
const toolOnlyText = fc
  .array(fc.record({ id: toolBlockId, name: toolName, pad: whitespace }), { minLength: 1, maxLength: 3 })
  .chain((blocks) =>
    whitespace.map(
      (lead) =>
        lead +
        blocks.map((b) => `${b.pad}<tool_call id="${b.id}" name="${b.name}">{"args":{}}</tool_call>`).join(''),
    ),
  );

const emptyishNarration = fc.oneof(fc.constant(''), whitespace, toolOnlyText);

// =====================================================================
// Feature: config-assistant-workflow, Property 2: 空旁白不入流
// Validates: Requirements 1.3
// 任意为空串 / 纯空白 / 仅含 <tool_call> 块（剥离后为空）的旁白事件，reducer 不新增 narration 条目。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 2: 空旁白不入流', () => {
  fc.assert(
    fc.property(fc.array(emptyishNarration, { minLength: 1, maxLength: 8 }), (texts) => {
      // 前置校验：这些文本剥离工具块后确实为空（生成器意图）。
      texts.forEach((t) => assert.equal(stripToolCallBlocks(t), ''));

      const events = [{ type: 'run_started' }, ...texts.map((text) => ({ type: 'assistant_text', text }))];
      const state = reduceEvents(events);

      // 无任何 narration（或任何）消息被追加。
      const narrations = state.messages.filter((m) => m.kind === 'narration');
      assert.equal(narrations.length, 0);
      assert.equal(state.messages.length, 0);
    }),
    { numRuns: RUNS },
  );
});
