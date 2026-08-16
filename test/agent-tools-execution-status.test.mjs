// 结构化工具执行状态属性测试（node:test + fast-check）。
// 对应 config-assistant-workflow design.md 的 Property 22 / 24，每条 ≥100 次迭代。
// 每条正确性属性由单独一条 fast-check 测试实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { createToolset } from '../src/agent/tools.js';
import { validateScheme } from '../src/config/validate-scheme.js';

const RUNS = 100;

function baseScheme() {
  return {
    id: 's1', name: '测试方案',
    units: [
      {
        id: 'r', name: '审稿', enabled: true, trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string', desc: '点评' }] } } },
      },
    ],
    review: { outputs: [] },
    presets: { '默认': {} }, worldbook: { profiles: { default: { name: '默认方案' } } },
  };
}

function mk() {
  return createToolset(baseScheme(), { validateScheme, apiProfiles: [{ id: 'api_primary', name: '副API 1' }] });
}

// 覆盖成功（ok）与可恢复错误（recoverable_error）两类结果的工具调用生成器。
const callArb = fc.oneof(
  fc.constant({ name: 'inspect_scheme' }),                                        // ok
  fc.constant({ name: 'list_units' }),                                            // ok
  fc.constant({ name: 'list_outputs' }),                                          // ok
  fc.constant({ name: 'get_unit', args: { id: 'r' } }),                           // ok
  fc.record({ name: fc.constant('get_unit'), args: fc.record({ id: fc.string() }) }),        // 多为 recoverable_error
  fc.record({ name: fc.constant('get_field_catalog'), args: fc.record({ unitId: fc.string() }) }),
  fc.record({ name: fc.constant('get_output'), args: fc.record({ id: fc.string() }) }),       // recoverable_error
  fc.record({ name: fc.constant('set_meta'), args: fc.record({ name: fc.string() }) }),        // ok
  fc.record({ name: fc.string() }),                                               // 未知工具 → recoverable_error
);

// =====================================================================
// Feature: config-assistant-workflow, Property 22: 工具结果携带结构化执行状态
// Validates: Requirements 11.1, 11.2
// 每个工具执行结果都带 executionStatus ∈ {ok, recoverable_error, system_error}；
// 为 recoverable_error 时同时带 reasonCode（非空字符串）与 retryable（布尔）。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 22: 工具结果携带结构化执行状态', () => {
  fc.assert(
    fc.property(callArb, (call) => {
      const tk = mk();
      const res = tk.execute(call);
      // executionStatus 必属固定集合
      assert.ok(['ok', 'recoverable_error', 'system_error'].includes(res.executionStatus),
        `executionStatus 非法：${res.executionStatus}`);
      // 与 isError 语义一致
      if (res.isError) assert.equal(res.executionStatus, 'recoverable_error');
      else assert.equal(res.executionStatus, 'ok');
      // 可恢复错误必带 reasonCode + retryable
      if (res.executionStatus === 'recoverable_error') {
        assert.equal(typeof res.reasonCode, 'string');
        assert.ok(res.reasonCode.length > 0, 'reasonCode 应非空');
        assert.equal(typeof res.retryable, 'boolean');
      }
    }),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 24: 结构化状态向后兼容
// Validates: Requirements 11.5
// 扩展结构化执行状态后，结果仍携带既有 isError/content/structured 且语义不变：
//   · structured 未被污染（不含 executionStatus）；
//   · content 仍是 structured 的 JSON 序列化；
//   · isError 与 structured.isError 语义一致。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 24: 结构化状态向后兼容', () => {
  fc.assert(
    fc.property(callArb, (call) => {
      const tk = mk();
      const res = tk.execute(call);
      // 既有字段仍在且类型不变
      assert.equal(typeof res.isError, 'boolean');
      assert.equal(typeof res.content, 'string');
      assert.ok(res.structured && typeof res.structured === 'object');
      // structured 保持原始工具返回，不被附加字段污染
      assert.equal(res.structured.executionStatus, undefined);
      // content 语义不变：仍是 structured 的 JSON 序列化
      assert.equal(res.content, JSON.stringify(res.structured));
      // isError 语义不变：与原始返回一致
      assert.equal(res.isError, !!res.structured.isError);
    }),
    { numRuns: RUNS },
  );
});
