// ask_user 提问工具测试（node:test + fast-check）。
// 对应 config-assistant-workflow design.md 的 Property 30（属性）与需求 14.1/14.2（单元）。
// 每条正确性属性由单独一条 fast-check 测试实现（≥100 次迭代）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { createToolset } from '../src/agent/tools.js';
import { validateScheme } from '../src/config/validate-scheme.js';

const RUNS = 100;

function baseScheme() {
  return {
    id: 's1', name: '测试方案', units: [], review: { outputs: [] },
    presets: { '默认': {} }, worldbook: { profiles: { default: { name: '默认方案' } } },
  };
}

function mk(phasePolicy) {
  return createToolset(baseScheme(), {
    validateScheme,
    apiProfiles: [{ id: 'api_primary', name: '副API 1' }],
    phasePolicy,
  });
}

// 生成 label 非空（trim 后非空）的合法选项，保证过滤后数量与输入一致，便于判定「选项为空」。
const optionArb = fc.record({
  label: fc.string({ minLength: 1 }).map(s => 'opt_' + s.replace(/\s+/g, '_')),
  description: fc.option(fc.string(), { nil: undefined }),
});

// =====================================================================
// Feature: config-assistant-workflow, Property 30: 无有效应答方式则拒绝，否则暂停
// Validates: Requirements 14.9, 14.10
// 对任意选项列表与允许自由输入标志的组合，ask_user 的执行 SHALL 满足：
//   · 选项为空且不允许自由输入 → recoverable_error 且 reasonCode==='no_reply_channel'、
//     不产生 await_user 控制、不追加 question 消息；
//   · 否则（选项非空，或允许自由输入）→ 返回 control==='await_user' 并进入暂停。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 30: 无有效应答方式则拒绝，否则暂停', () => {
  fc.assert(
    fc.property(
      fc.array(optionArb, { maxLength: 5 }),
      fc.boolean(),
      (options, allowFreeInput) => {
        // execute 不按 askUserEnabled 过滤（ask_user 为 none 级），故默认工具集即可执行它。
        const tk = mk();
        const res = tk.execute({ name: 'ask_user', args: { question: '要怎么办？', options, allowFreeInput } });
        const noChannel = options.length === 0 && allowFreeInput === false;
        if (noChannel) {
          // 拒绝：可恢复错误，reasonCode='no_reply_channel'，无 await_user 控制。
          assert.equal(res.isError, true);
          assert.equal(res.executionStatus, 'recoverable_error');
          assert.equal(res.reasonCode, 'no_reply_channel');
          assert.equal(res.retryable, true);
          assert.notEqual(res.structured.control, 'await_user');
        } else {
          // 暂停：control='await_user'，携带原样透传的 prompt。
          assert.equal(res.isError, false);
          assert.equal(res.executionStatus, 'ok');
          assert.equal(res.structured.control, 'await_user');
          assert.equal(res.structured.prompt.question, '要怎么办？');
          assert.equal(res.structured.prompt.allowFreeInput, allowFreeInput);
          // 选项顺序原样透传、数量一致（合法 label 不被过滤）。
          assert.equal(res.structured.prompt.options.length, options.length);
          res.structured.prompt.options.forEach((o, i) => {
            assert.equal(o.label, options[i].label);
          });
        }
      },
    ),
    { numRuns: RUNS },
  );
});

// ===== 单元测试：ask_user 定义（需求 14.1 / 14.2）=====

test('ask_user 在 askUserEnabled 相位已注册，schema 含 question/options/allowFreeInput/action 字段', () => {
  const tk = mk({ writeToolsEnabled: false, askUserEnabled: true });
  const spec = tk.specs.find(s => s.function.name === 'ask_user');
  assert.ok(spec, 'askUserEnabled 相位应暴露 ask_user');
  const props = spec.function.parameters.properties;
  assert.ok(props.question, 'schema 缺 question');
  assert.ok(props.options, 'schema 缺 options');
  assert.ok(props.allowFreeInput, 'schema 缺 allowFreeInput');
  // options 每项含 label 与可选 description。
  const optProps = props.options.items.properties;
  assert.ok(optProps.label, 'options 项缺 label');
  assert.ok(optProps.description, 'options 项缺 description');
  assert.ok(optProps.action, 'options 项缺 action');
  assert.deepEqual(spec.function.parameters.required, ['question'], 'question 为必填');
});

test('ask_user 选项支持显式升级完整工作流 action，并过滤未知 action', () => {
  const tk = mk({ writeToolsEnabled: false, askUserEnabled: true });
  const res = tk.execute({
    name: 'ask_user',
    args: {
      question: '要升级吗？',
      options: [
        { label: '升级为完整工作流', description: '先澄清再落地', action: 'upgrade_to_full' },
        { label: '保持轻量单发', action: 'unknown_action' },
      ],
      allowFreeInput: false,
    },
  });
  assert.equal(res.isError, false);
  assert.equal(res.structured.control, 'await_user');
  assert.deepEqual(res.structured.prompt.options[0], {
    label: '升级为完整工作流',
    description: '先澄清再落地',
    action: 'upgrade_to_full',
  });
  assert.deepEqual(res.structured.prompt.options[1], { label: '保持轻量单发' });
});

test('ask_user 的 sideEffectLevel === none（交互 / 只读，不改草稿）', () => {
  const tk = mk({ writeToolsEnabled: false, askUserEnabled: true });
  const spec = tk.specs.find(s => s.function.name === 'ask_user');
  assert.equal(spec.sideEffectLevel, 'none');
});

test('askUserEnabled 关闭时 ask_user 不出现在 specs', () => {
  const tk = mk({ writeToolsEnabled: false, askUserEnabled: false });
  const names = tk.specs.map(s => s.function.name);
  assert.ok(!names.includes('ask_user'), 'askUserEnabled=false 不应暴露 ask_user');
});

test('缺省 phasePolicy（向后兼容）：ask_user 不暴露、写工具照常暴露', () => {
  const tk = createToolset(baseScheme(), { validateScheme });
  const names = tk.specs.map(s => s.function.name);
  assert.ok(!names.includes('ask_user'), '缺省不暴露 ask_user');
  assert.ok(!names.includes('submit_phase_review'), '缺省不暴露 submit_phase_review');
  assert.ok(names.includes('upsert_unit'), '缺省应暴露写工具 upsert_unit');
});

test('只读相位调用写工具 → write_disabled_in_phase 可恢复诊断，不改草稿', () => {
  const draft = baseScheme();
  draft.units.push({ id: 'r', name: '审稿', enabled: true, trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string' }] } } } });
  const tk = createToolset(draft, { validateScheme, phasePolicy: { writeToolsEnabled: false, askUserEnabled: true } });
  const res = tk.execute({ name: 'set_meta', args: { name: '新名字' } });
  assert.equal(res.isError, true);
  assert.equal(res.executionStatus, 'recoverable_error');
  assert.equal(res.reasonCode, 'write_disabled_in_phase');
  assert.notEqual(draft.name, '新名字', '只读相位写工具不应改动草稿');
});

test('ask_user 纯自由输入（选项为空 + 允许输入）→ 暂停', () => {
  const tk = mk();
  const res = tk.execute({ name: 'ask_user', args: { question: '随便说', options: [], allowFreeInput: true } });
  assert.equal(res.isError, false);
  assert.equal(res.structured.control, 'await_user');
  assert.deepEqual(res.structured.prompt.options, []);
  assert.equal(res.structured.prompt.allowFreeInput, true);
});
