// 文本协议解析器属性测试（node:test + fast-check）。
// 对应 config-assistant-workflow design.md 的 Property 18/19/20/3/21，每条 ≥100 次迭代。
// 每条正确性属性由单独一条 fast-check 测试实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { parseToolCalls, stripToolCallBlocks, serializeToolCalls } from '../src/agent/protocol-parser.js';

const RUNS = 100;

// ── 生成器 ──
const TOOL_NAMES = ['inspect_scheme', 'get_field_catalog', 'upsert_unit', 'define_table', 'set_showcase_html', 'ask_user', 'submit_phase_review'];
const toolName = fc.constantFrom(...TOOL_NAMES);
const ALLOWED = new Set(TOOL_NAMES);

// JSON 安全的字符串：剔除 < 与 >，确保序列化进正文后不会引入伪 <tool_call> / </tool_call> 标记。
const safeString = fc.string({ maxLength: 12 }).map((s) => s.replace(/[<>]/g, '_'));
const safeKey = fc
  .string({ minLength: 1, maxLength: 8 })
  .map((s) => s.replace(/[<>]/g, '_'))
  .filter((s) => s !== '__proto__');
const leaf = fc.oneof(safeString, fc.integer(), fc.boolean(), fc.constant(null));
// 参数对象：JSON 可无损往返（整数 / 安全字符串 / 布尔 / null / 浅数组 / 浅对象）。
// 末尾 JSON 往返一次以规范化原型（fc.dictionary 产出 null 原型对象，而文本协议正文经 JSON
// 传输后必为普通对象原型；此规范化仅统一原型，不改内容，等同于工具参数在传输中的真实形态）。
const argsObj = fc
  .dictionary(
    safeKey,
    fc.oneof(leaf, fc.array(leaf, { maxLength: 3 }), fc.dictionary(safeKey, leaf, { maxKeys: 3 })),
    { maxKeys: 4 },
  )
  .map((o) => JSON.parse(JSON.stringify(o)));

// 旁白填充文本：不含任何 tool_call 标记。
const filler = fc.string({ maxLength: 16 }).map((s) => s.replace(/<\/?tool_call/gi, ''));

// =====================================================================
// Feature: config-assistant-workflow, Property 18: 文本协议嵌套与边界配对
// Validates: Requirements 10.1
// 相邻多块被逐个正确切分（贪婪正则会把它们并成一块），嵌套块坍缩为一个顶层块（malformed）。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 18: 文本协议嵌套与边界配对', () => {
  fc.assert(
    fc.property(
      fc.array(fc.record({ nested: fc.boolean(), name: toolName, args: argsObj }), { minLength: 1, maxLength: 5 }),
      fc.array(filler, { minLength: 6, maxLength: 6 }),
      (items, fills) => {
        let text = fills[0];
        const expectedValidIds = [];
        const expectedNestedIds = [];
        items.forEach((it, i) => {
          const callId = `c${i}`;
          if (it.nested) {
            // 外层块的正文里嵌套一个完整子块 —— depth 配对应把外层识别为「一个」顶层块。
            const inner = `<tool_call id="in${i}" name="${it.name}">{"args":{}}</tool_call>`;
            text += `<tool_call id="${callId}" name="${it.name}">${inner}</tool_call>`;
            expectedNestedIds.push(callId);
          } else {
            text += serializeToolCalls([{ callId, toolName: it.name, args: it.args }]);
            expectedValidIds.push(callId);
          }
          text += fills[i + 1] || '';
        });

        const res = parseToolCalls(text, ALLOWED);

        // 顶层块总数 = 列表项数（嵌套块不额外计数）。
        assert.equal(res.stats.blockCount, items.length);
        // 合法块按序解析进 calls。
        assert.deepEqual(res.calls.map((c) => c.callId), expectedValidIds);
        // 嵌套块坍缩为一个顶层块并诊断 malformed_block。
        for (const id of expectedNestedIds) {
          assert.ok(res.diagnostics.some((d) => d.callId === id && d.reason === 'malformed_block'));
        }
      },
    ),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 19: 坏块产出稳定诊断码
// Validates: Requirements 10.2
// =====================================================================
test('// Feature: config-assistant-workflow, Property 19: 坏块产出稳定诊断码', () => {
  const allowed = new Set(['valid_tool']);
  const builders = {
    malformed_block: () => '<tool_call id="a" name="valid_tool"><tool_call id="b" name="valid_tool">{"args":{}}</tool_call></tool_call>',
    malformed_attributes: () => '<tool_call id="a" name="valid_tool" junkjunk>{"args":{}}</tool_call>',
    missing_tool_name: () => '<tool_call id="a">{"args":{}}</tool_call>',
    invalid_tool_name: () => '<tool_call id="a" name="1bad name">{"args":{}}</tool_call>',
    missing_call_id: () => '<tool_call name="valid_tool">{"args":{}}</tool_call>',
    duplicate_call_id: () => '<tool_call id="d" name="valid_tool">{"args":{}}</tool_call><tool_call id="d" name="valid_tool">{"args":{}}</tool_call>',
    tool_not_registered: () => '<tool_call id="a" name="ghost_tool">{"args":{}}</tool_call>',
    json_parse_failed: () => '<tool_call id="a" name="valid_tool">{not valid json}</tool_call>',
    missing_args_field: () => '<tool_call id="a" name="valid_tool">[1,2,3]</tool_call>',
  };
  const codes = Object.keys(builders);

  fc.assert(
    fc.property(fc.constantFrom(...codes), (code) => {
      const res = parseToolCalls(builders[code](), allowed);
      // 该坏块的诊断 reason 取自固定诊断码集合中对应的那一个。
      assert.ok(res.diagnostics.some((d) => d.reason === code), `expected diagnostic ${code}, got ${JSON.stringify(res.diagnostics)}`);
      if (code === 'duplicate_call_id') {
        assert.equal(res.calls.length, 1); // 第一个被接受，重复者被诊断。
      } else {
        assert.equal(res.calls.length, 0);
      }
    }),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 20: 混合块不整体丢弃
// Validates: Requirements 10.4
// =====================================================================
test('// Feature: config-assistant-workflow, Property 20: 混合块不整体丢弃', () => {
  const allowed = new Set(['valid_tool']);
  const badKind = fc.constantFrom('missing_tool_name', 'json_parse_failed', 'tool_not_registered', 'missing_args_field');

  fc.assert(
    fc.property(
      fc.array(fc.record({ valid: fc.boolean(), kind: badKind, args: argsObj }), { minLength: 1, maxLength: 6 }),
      fc.array(filler, { minLength: 7, maxLength: 7 }),
      (items, fills) => {
        let text = fills[0];
        let validCount = 0;
        let invalidCount = 0;
        items.forEach((it, i) => {
          if (it.valid) {
            text += serializeToolCalls([{ callId: `v${i}`, toolName: 'valid_tool', args: it.args }]);
            validCount += 1;
          } else {
            invalidCount += 1;
            if (it.kind === 'missing_tool_name') text += `<tool_call id="x${i}">{"args":{}}</tool_call>`;
            else if (it.kind === 'json_parse_failed') text += `<tool_call id="j${i}" name="valid_tool">{bad}</tool_call>`;
            else if (it.kind === 'tool_not_registered') text += `<tool_call id="g${i}" name="ghost">{"args":{}}</tool_call>`;
            else text += `<tool_call id="m${i}" name="valid_tool">42</tool_call>`; // missing_args_field
          }
          text += fills[i + 1] || '';
        });

        const res = parseToolCalls(text, allowed);
        assert.equal(res.stats.blockCount, items.length);
        assert.equal(res.calls.length, validCount);
        assert.equal(res.diagnostics.length, invalidCount);
        // 每个块恰好产出一个结果：calls 与 diagnostics 数量之和 = 块总数。
        assert.equal(res.calls.length + res.diagnostics.length, res.stats.blockCount);
      },
    ),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 3: 剥离工具块得纯旁白
// Validates: Requirements 1.5, 10.5
// =====================================================================
test('// Feature: config-assistant-workflow, Property 3: 剥离工具块得纯旁白', () => {
  fc.assert(
    fc.property(
      fc.array(fc.record({ name: toolName, args: argsObj }), { minLength: 0, maxLength: 5 }),
      fc.array(filler, { minLength: 6, maxLength: 6 }),
      (calls, fills) => {
        let text = fills[0];
        let expectedNarration = fills[0];
        calls.forEach((c, i) => {
          text += serializeToolCalls([{ callId: `c${i}`, toolName: c.name, args: c.args }]);
          const nextFill = fills[i + 1] || '';
          text += nextFill;
          expectedNarration += nextFill;
        });

        const stripped = stripToolCallBlocks(text);
        // 工具块之外的旁白被保留（整体首尾 trim）。
        assert.equal(stripped, expectedNarration.trim());
        // 剥离后不再残留任何可识别的 <tool_call> 起始标记。
        assert.equal(parseToolCalls(stripped, ALLOWED).stats.blockCount, 0);
      },
    ),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 21: 文本协议往返一致（重中之重）
// Validates: Requirements 10.6
// =====================================================================
test('// Feature: config-assistant-workflow, Property 21: 文本协议往返一致', () => {
  fc.assert(
    fc.property(fc.array(fc.record({ name: toolName, args: argsObj }), { minLength: 0, maxLength: 6 }), (specs) => {
      const original = specs.map((s, i) => ({ callId: `call_${i}`, toolName: s.name, args: s.args }));
      const res = parseToolCalls(serializeToolCalls(original), ALLOWED);
      // 无诊断、数量一致、逐项等价（含 args 深等价）、顺序一致。
      assert.deepEqual(res.diagnostics, []);
      assert.equal(res.calls.length, original.length);
      assert.deepEqual(res.calls, original);
    }),
    { numRuns: RUNS },
  );
});
