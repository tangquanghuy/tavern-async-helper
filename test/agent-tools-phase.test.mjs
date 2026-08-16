// 工具集按相位策略裁剪属性测试（node:test + fast-check）。
// 对应 config-assistant-workflow design.md 的 Property 5，运行 ≥100 次迭代。
// 每条正确性属性由单独一条 fast-check 测试实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { createToolset } from '../src/agent/tools.js';
import { validateScheme } from '../src/config/validate-scheme.js';

const RUNS = 100;

// 随机 draft 变体：单元数量 / 是否有输出 / 是否有橱窗 —— 覆盖不同方案形态。
const draftArb = fc.record({
  unitCount: fc.integer({ min: 0, max: 3 }),
  hasOutput: fc.boolean(),
  hasShowcase: fc.boolean(),
}).map(({ unitCount, hasOutput, hasShowcase }) => {
  const units = [];
  for (let i = 0; i < unitCount; i++) {
    units.push({
      id: `u${i}`, name: `单元${i}`, enabled: true, trigger: { type: 'auto', everyN: 1 },
      impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string', desc: '点评' }] } } },
    });
  }
  const draft = {
    id: 's1', name: '测试方案', units,
    review: { outputs: hasOutput ? [{ id: 'o1', sourceUnitId: 'u0', source: 'render', placement: 'live_panel', conditionMode: 'always', template: 'x' }] : [] },
    presets: { '默认': {} }, worldbook: { profiles: { default: { name: '默认方案' } } },
  };
  if (hasShowcase) draft.showcaseHtml = '<div>hi</div>';
  return draft;
});

// 澄清 / 设计相位策略：writeToolsEnabled=false（禁写工具）；askUserEnabled 随机（两相位均允许提问，但此处只关心写工具裁剪）。
const clarifyOrDesignPolicyArb = fc.record({
  writeToolsEnabled: fc.constant(false),
  askUserEnabled: fc.boolean(),
  phaseReviewEnabled: fc.boolean(),
  driftEnabled: fc.constant(false),
});

// 典型写工具集合：断言这些改草稿的工具在只读相位一律不暴露。
const WRITE_TOOLS = ['upsert_unit', 'delete_unit', 'upsert_output', 'delete_output', 'set_meta',
  'define_table', 'upsert_output_module', 'set_unit_input_wiring', 'set_showcase_html', 'replace_in_showcase',
  'upsert_worldbook_profile', 'delete_worldbook_profile', 'set_worldbook_settings',
  'set_format_fix', 'set_review_config', 'finish'];

function baseDraft() {
  return {
    id: 's1',
    name: '测试方案',
    units: [],
    review: { outputs: [] },
    presets: {},
    worldbook: { profiles: {} },
  };
}

// =====================================================================
// Feature: config-assistant-workflow, Property 5: 澄清与设计相位无写工具
// Validates: Requirements 3.1, 4.3, 4.4
// 对任意在 clarify / design 相位策略（writeToolsEnabled=false）下构建的工具集，
// 其暴露给模型的 specs SHALL 只含 sideEffectLevel==='none' 的只读 / 交互工具，
// SHALL NOT 含任何写工具；且只读工具（如 inspect_scheme）SHALL 仍可用。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 5: 澄清与设计相位无写工具', () => {
  fc.assert(
    fc.property(draftArb, clarifyOrDesignPolicyArb, (draft, phasePolicy) => {
      const tk = createToolset(draft, {
        validateScheme,
        apiProfiles: [{ id: 'api_primary', name: '副API 1' }],
        phasePolicy,
      });
      const names = tk.specs.map(s => s.function.name);
      // 1) specs 只含 sideEffectLevel==='none' 的工具。
      for (const spec of tk.specs) {
        assert.equal(spec.sideEffectLevel, 'none',
          `只读相位不应暴露非 none 工具：${spec.function && spec.function.name}(${spec.sideEffectLevel})`);
      }
      // 2) 写工具一律不出现。
      for (const w of WRITE_TOOLS) {
        assert.ok(!names.includes(w), `只读相位不应暴露写工具：${w}`);
      }
      // 3) 只读工具仍可用。
      assert.ok(names.includes('inspect_scheme'), '只读工具 inspect_scheme 应仍暴露');
      // 4) ask_user 暴露与否严格随 askUserEnabled。
      assert.equal(names.includes('ask_user'), phasePolicy.askUserEnabled === true,
        'ask_user 暴露应严格跟随 askUserEnabled');
      assert.equal(names.includes('submit_phase_review'), phasePolicy.phaseReviewEnabled === true,
        'submit_phase_review 暴露应严格跟随 phaseReviewEnabled');
    }),
    { numRuns: RUNS },
  );
});

test('submit_phase_review：仅在 phaseReviewEnabled 相位暴露并返回 phase_review 控制信号', () => {
  const phasePolicy = { phase: 'clarify', writeToolsEnabled: false, askUserEnabled: true, phaseReviewEnabled: true, driftEnabled: false };
  const tk = createToolset(baseDraft(), { validateScheme, phasePolicy });
  const spec = tk.specs.find(s => s.function.name === 'submit_phase_review');
  assert.ok(spec, 'phaseReviewEnabled=true 应暴露 submit_phase_review');
  assert.equal(spec.sideEffectLevel, 'none');
  assert.ok(spec.function.parameters.properties.phase);
  assert.ok(spec.function.parameters.properties.summary);
  assert.ok(spec.function.parameters.properties.openQuestions);
  assert.deepEqual(spec.function.parameters.required, ['summary']);

  const ok = tk.execute({
    name: 'submit_phase_review',
    args: { summary: 'REQ-1 每隔固定轮数做全量总结。\n验收：有自动触发单元；写入主世界书蓝灯' },
  });
  assert.equal(ok.structured.control, 'phase_review');
  assert.equal(ok.structured.phase, 'clarify');
  assert.equal(ok.structured.items[0].id, 'REQ-1');
  assert.ok(ok.structured.items[0].acceptance.length >= 1);

  const compat = tk.execute({
    name: 'submit_phase_review',
    args: { phase: 'design', summary: 'REQ-1 模型误填了 design，但当前仍按需求澄清处理。\n验收：相位以系统当前值为准' },
  });
  assert.equal(compat.isError, false);
  assert.equal(compat.structured.phase, 'clarify');

  const blocked = tk.execute({
    name: 'submit_phase_review',
    args: { phase: 'clarify', summary: '还没完', openQuestions: ['总结间隔是多少？'] },
  });
  assert.equal(blocked.isError, true);
  assert.equal(blocked.executionStatus, 'recoverable_error');
  assert.equal(blocked.reasonCode, 'phase_review_has_open_questions');

  const disabled = createToolset(baseDraft(), {
    validateScheme,
    phasePolicy: { phase: 'execute', writeToolsEnabled: true, askUserEnabled: false, phaseReviewEnabled: false, driftEnabled: true },
  });
  const denied = disabled.execute({
    name: 'submit_phase_review',
    args: { phase: 'execute', summary: '不应提交。' },
  });
  assert.equal(denied.isError, true);
  assert.equal(denied.reasonCode, 'phase_review_disabled');
});

test('submit_phase_review：tasks 相位拒绝泛泛任务清单，要求工具/API级可执行项', () => {
  const tk = createToolset(baseDraft(), {
    validateScheme,
    phasePolicy: { phase: 'tasks', writeToolsEnabled: false, askUserEnabled: false, phaseReviewEnabled: true, driftEnabled: false },
  });

  const vague = tk.execute({
    name: 'submit_phase_review',
    args: {
      summary: [
        '1. 环境侦察：先看看当前配置和世界书。',
        '2. 编写指导手册：创建一个总结提示词。',
        '3. 部署定时钟：让它每隔一段时间自动工作。',
        '4. 建造存放档案库：把总结放进世界书。',
        '5. 最终防线自检：检查没有问题后交付。',
      ].join('\n'),
    },
  });
  assert.equal(vague.isError, true);
  assert.equal(vague.reasonCode, 'phase_review_tasks_not_executable');
  assert.equal(vague.structured.hasValidateStep, false);
  assert.ok(vague.structured.missingTechnicalMarkerTasks.length > 0, '应指出缺少工具/API标记的任务');

  const concrete = tk.execute({
    name: 'submit_phase_review',
    args: {
      summary: [
        '1. 工具/API：inspect_scheme；目标：读取现有 units、review.outputs、presets；关键参数：无；验收：拿到真实 unitId、字段 key 与现有输出 id，后续引用不凭空猜。',
        '2. 工具/API：get_char_worldbooks + list_worldbook_entries；目标：确认主世界书 primary 与总结条目 comment/uid；关键参数：bookName=primary；验收：确定 wbTarget.bookName 与 wbTarget.comment。',
        '3. 工具/API：upsert_preset；目标：新增或覆盖总结预设；关键参数：instructions 写总结规则，showWorldbook 按日期推测需求设置；验收：预设名可被 impl.sub.presetName 引用。',
        '4. 工具/API：upsert_unit；目标：创建 auto sub 单元；关键参数：trigger.everyN、impl.sub.contextTurns、impl.sub.format.fields=[summary_text]、impl.sub.presetName；验收：validate 不报字段或枚举错误。',
        '5. 工具/API：upsert_output_module；目标：配置 worldbook_entry 输出；关键参数：sourceUnitId、template={{summary_text}}、wbTarget.bookName/comment、writeStrategy=overwrite；验收：review.outputs 有目标落点。',
        '6. 工具/API：validate；目标：全量校验草稿；关键参数：无；验收：valid=true 后进入 execute 相位按清单落地。',
      ].join('\n'),
    },
  });
  assert.equal(concrete.isError, false);
  assert.equal(concrete.structured.control, 'phase_review');
  assert.equal(concrete.structured.phase, 'tasks');
  assert.ok(concrete.structured.items.length >= 2, '任务应解析成结构化条目');
  assert.equal(concrete.structured.items[0].id, 'T1');
});

test('submit_phase_review：clarify 拒绝没有验收 ID 的叙述', () => {
  const tk = createToolset(baseDraft(), {
    validateScheme,
    phasePolicy: { phase: 'clarify', writeToolsEnabled: false, askUserEnabled: true, phaseReviewEnabled: true, driftEnabled: false },
  });
  const vague = tk.execute({
    name: 'submit_phase_review',
    args: { summary: '需求已整理完成。' },
  });
  assert.equal(vague.isError, true);
  assert.equal(vague.reasonCode, 'phase_review_requirements_incomplete');
});

test('execute：按任务清单打勾，未开始不能写，未完成不能 finish', () => {
  let board = [
    { id: 'T1', title: 'inspect_scheme 读现状', tool: 'inspect_scheme', status: 'pending' },
    { id: 'T2', title: 'validate 自检', tool: 'validate', status: 'pending' },
  ];
  const tk = createToolset(baseDraft(), {
    validateScheme,
    phasePolicy: { phase: 'execute', writeToolsEnabled: true, askUserEnabled: true, requireDraftChange: true },
    getTaskBoard: () => board,
    updateTask: (id, status) => {
      board = board.map((item) => ({
        ...item,
        status: item.id === id ? status : (status === 'in_progress' && item.status === 'in_progress' ? 'pending' : item.status),
      }));
      return board;
    },
  });
  const names = tk.specs.map((s) => s.function.name);
  assert.ok(names.includes('list_tasks'));
  assert.ok(names.includes('start_task'));
  assert.ok(names.includes('complete_task'));
  assert.ok(names.includes('ask_user'));

  const blockedWrite = tk.execute({ name: 'set_meta', args: { name: '先别写' } });
  assert.equal(blockedWrite.reasonCode, 'task_not_started');

  const blockedFinish = tk.execute({ name: 'finish', args: { summary: '已写入草稿，待确认应用' } });
  assert.equal(blockedFinish.reasonCode, 'tasks_incomplete');

  assert.equal(tk.execute({ name: 'start_task', args: {} }).structured.taskId, 'T1');
  assert.equal(tk.execute({ name: 'set_meta', args: { name: '测试方案-改' } }).isError, false);
  assert.equal(tk.execute({ name: 'complete_task', args: {} }).structured.taskId, 'T1');
  assert.equal(tk.execute({ name: 'start_task', args: {} }).structured.taskId, 'T2');
  assert.equal(tk.execute({ name: 'complete_task', args: {} }).structured.remaining, 0);
  const done = tk.execute({ name: 'finish', args: { summary: '已写入草稿：方案名已改；待用户确认应用' } });
  assert.equal(done.isError, false, done.structured && done.structured.error);
});
