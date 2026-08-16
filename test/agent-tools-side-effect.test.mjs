// 工具副作用分级与自动执行闸门属性测试（node:test + fast-check）。
// 对应 config-assistant-workflow design.md 的 Property 25 / 26，每条 ≥100 次迭代。
// 每条正确性属性由单独一条 fast-check 测试实现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { createToolset, evaluateReplaySafety, canAutoExecute, SIDE_EFFECT_LEVELS } from '../src/agent/tools.js';
import { validateScheme } from '../src/config/validate-scheme.js';

const RUNS = 100;

// 随机 draft 变体：单元数量 / 是否有输出 / 是否有橱窗 —— 覆盖 createToolset 的不同输入，
// 断言无论 draft 形态如何，产出的每个工具都带合法副作用级别。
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

// =====================================================================
// Feature: config-assistant-workflow, Property 25: 全部工具带副作用级别
// Validates: Requirements 12.1
// 对任意 draft 形态，createToolset 产出的每个工具 SHALL 携带
// sideEffectLevel ∈ {none, sandbox, irreversible}；且读工具为 none、写工具为 sandbox。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 25: 全部工具带副作用级别', () => {
  fc.assert(
    fc.property(draftArb, (draft) => {
      const tk = createToolset(draft, { validateScheme, apiProfiles: [{ id: 'api_primary', name: '副API 1' }] });
      assert.ok(tk.specs.length > 0, 'specs 不应为空');
      for (const spec of tk.specs) {
        assert.ok(SIDE_EFFECT_LEVELS.includes(spec.sideEffectLevel),
          `工具 ${spec.function && spec.function.name} 的 sideEffectLevel 非法：${spec.sideEffectLevel}`);
        // 本期无 irreversible 工具：草稿写工具皆为 sandbox、读工具为 none。
        assert.notEqual(spec.sideEffectLevel, 'irreversible',
          `本期不应有 irreversible 工具：${spec.function && spec.function.name}`);
      }
    }),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 26: 自动执行闸门判定
// Validates: Requirements 12.2, 12.3
// 对任意 sideEffectLevel 与 allowIrreversible 组合，自动执行判定 SHALL 满足：
//   · none / sandbox               → 可自动执行；
//   · irreversible 且 allowIrreversible===true → 可自动执行；
//   · irreversible 且未获许可       → 不可自动执行（须先确认）；
//   · 未标注 / 非法级别             → 保守默认不可自动执行。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 26: 自动执行闸门判定', () => {
  // 含合法三级 + 非法/缺失级别，覆盖「任意组合」。
  const levelArb = fc.constantFrom('none', 'sandbox', 'irreversible', '', 'unknown', undefined);
  // allowIrreversible：true / false / undefined（覆盖非布尔的宽松输入）。
  const allowArb = fc.constantFrom(true, false, undefined);
  fc.assert(
    fc.property(levelArb, allowArb, (sideEffectLevel, allowIrreversible) => {
      const auto = canAutoExecute({ sideEffectLevel, allowIrreversible });
      const evald = evaluateReplaySafety({ sideEffectLevel, allowIrreversible });
      // canAutoExecute 与 evaluateReplaySafety 结论一致。
      assert.equal(auto, evald.canAutoExecute === true);
      // requiresConfirmation 与 canAutoExecute 互斥（合法闸门语义）。
      assert.equal(evald.requiresConfirmation, !auto);
      if (sideEffectLevel === 'none' || sideEffectLevel === 'sandbox') {
        assert.equal(auto, true, `${sideEffectLevel} 应可自动执行`);
      } else if (sideEffectLevel === 'irreversible') {
        assert.equal(auto, allowIrreversible === true,
          `irreversible 仅在 allowIrreversible===true 时可自动执行（allow=${allowIrreversible}）`);
      } else {
        // 未标注 / 非法级别：保守默认须先确认。
        assert.equal(auto, false, `非法级别 ${JSON.stringify(sideEffectLevel)} 不应自动执行`);
      }
    }),
    { numRuns: RUNS },
  );
});
