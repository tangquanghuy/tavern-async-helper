// 草稿落地 / 放弃 / 中断的相位化测试（node:test + fast-check）。
// 对应 config-assistant-workflow design.md 的 Property 13 / 12 / 11 与任务 12.4 单元用例。
// 每条正确性属性由单独一条 fast-check 测试实现（≥100 次迭代）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';

import {
  createWorkflowEngine,
  landDraft,
  restoreOriginal,
  effectiveScheme,
  resolvePhasePolicy,
} from '../src/agent/workflow.js';
import { computeDiff } from '../src/panel/scheme-diff.js';
import { createToolset } from '../src/agent/tools.js';
import { reduceEvent, initialStreamState } from '../src/panel/conversation-stream.js';
import { validateScheme } from '../src/config/validate-scheme.js';

const RUNS = 100;

function clone(x) { try { return structuredClone(x); } catch (_) { return JSON.parse(JSON.stringify(x)); } }

// 内存 store：记录所有 save 调用，供落盘断言（需求 8.3 / 7.2）。
function memStore() {
  const saves = [];
  const map = new Map();
  return {
    saves,
    async save(w) { saves.push(w); map.set(w.id, w); return true; },
    async load(id) { return map.has(id) ? map.get(id) : null; },
    async list() { return [...map.values()]; },
    async remove(id) { map.delete(id); return true; },
  };
}

// 一个可校验通过的基础方案（含单元与输出）。
function baseScheme() {
  return {
    id: 's1', name: '测试方案',
    units: [
      { id: 'r', name: '审稿', enabled: true, trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string', desc: '' }] } } } },
      { id: 's', name: '统计', enabled: true, trigger: { type: 'auto', everyN: 2 },
        impl: { type: 'sub', sub: { format: { fields: [{ key: 'count', type: 'number', desc: '' }] } } } },
    ],
    review: { outputs: [] }, presets: { '默认': {} }, worldbook: { profiles: { default: { name: '默认方案' } } },
  };
}

// ── 生成器 ──
const token = (prefix, max = 6) => fc.string({ minLength: 1, maxLength: max }).map((s) => prefix + s.replace(/[^0-9a-zA-Z]/g, 'x'));
const unitArb = fc.record({
  id: token('u_'),
  name: fc.string({ maxLength: 12 }),
  enabled: fc.boolean(),
  trigger: fc.record({ type: fc.constantFrom('auto', 'order', 'pre'), everyN: fc.integer({ min: 1, max: 5 }), keyword: fc.string({ maxLength: 6 }) }),
});
const outputArb = fc.record({
  id: token('o_'), name: fc.string({ maxLength: 12 }),
  sourceUnitId: token('u_'), placement: fc.constantFrom('live_panel', 'user_after', 'assistant_end'),
});
const schemeArb = fc.record({
  id: token('s_'),
  name: fc.string({ maxLength: 12 }),
  units: fc.array(unitArb, { maxLength: 4 }),
  review: fc.record({ outputs: fc.array(outputArb, { maxLength: 4 }) }),
}).map((s) => JSON.parse(JSON.stringify(s))); // 归一为普通原型对象（fc.record 会产 null 原型嵌套，clone 后原型不一致）

// 草稿改动 op 序列：在草稿深拷贝上就地累积任意结构性改动（模拟执行相位工具循环）。
const opArb = fc.oneof(
  fc.record({ t: fc.constant('addUnit'), unit: unitArb }),
  fc.record({ t: fc.constant('delUnit'), idx: fc.nat(10) }),
  fc.record({ t: fc.constant('renameUnit'), idx: fc.nat(10), name: fc.string({ maxLength: 8 }) }),
  fc.record({ t: fc.constant('addOutput'), out: outputArb }),
);
function applyMutations(draft, ops) {
  for (const op of ops) {
    if (op.t === 'addUnit') draft.units.push(clone(op.unit));
    else if (op.t === 'delUnit' && draft.units.length) draft.units.splice(op.idx % draft.units.length, 1);
    else if (op.t === 'renameUnit' && draft.units.length) draft.units[op.idx % draft.units.length].name = op.name;
    else if (op.t === 'addOutput') draft.review.outputs.push(clone(op.out));
  }
}

// 可正常规整往返的对话流消息（避开 question 的选项归一，保持 before/after 快照可深比较）。
const msgArb = fc.record({
  id: token('m_'),
  seq: fc.nat(1000),
  role: fc.constantFrom('user', 'assistant', 'system'),
  kind: fc.constantFrom('narration', 'summary', 'phase_banner'),
  text: fc.string({ maxLength: 20 }),
});

// =====================================================================
// Feature: config-assistant-workflow, Property 13: 确认前不落地
// Validates: Requirements 6.3
// 对任意执行相位产生的草稿改动，在用户确认 diff 之前，生效方案 SHALL 保持不变；
// 仅在确认后草稿 SHALL 落地为生效方案。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 13: 确认前不落地', () => {
  fc.assert(
    fc.property(schemeArb, fc.array(opArb, { maxLength: 8 }), (original, ops) => {
      const originalSnapshot = clone(original);
      const draft = clone(original);
      applyMutations(draft, ops);

      // 草稿改动绝不波及原方案（生效方案在确认前保持不变）。
      assert.deepStrictEqual(original, originalSnapshot, '草稿改动不应影响原方案对象');

      // 确认前（confirmed=false）：生效方案 = 原方案。
      const beforeConfirm = effectiveScheme(originalSnapshot, draft, false);
      assert.deepStrictEqual(beforeConfirm, originalSnapshot, '确认前生效方案应等于原方案');

      // 确认后（confirmed=true）：生效方案 = 草稿。
      const afterConfirm = effectiveScheme(originalSnapshot, draft, true);
      assert.deepStrictEqual(afterConfirm, draft, '确认后生效方案应等于草稿');

      // 落地返回的是独立副本：改动它不回灌到草稿 / 原方案。
      assert.notStrictEqual(afterConfirm, draft, '落地结果应为独立副本');
      afterConfirm.name = '__mutated__';
      assert.notEqual(draft.name, '__mutated__', '改动落地副本不应回灌草稿');
    }),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 12: 放弃草稿恢复原方案
// Validates: Requirements 6.5
// 对任意原方案与执行相位对草稿所做的任意改动，放弃 diff 后当前生效方案 SHALL 与原方案等价。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 12: 放弃草稿恢复原方案', () => {
  fc.assert(
    fc.property(schemeArb, fc.array(opArb, { maxLength: 8 }), (original, ops) => {
      const originalSnapshot = clone(original);
      const draft = clone(original);
      applyMutations(draft, ops);

      // 放弃：当前生效方案与原方案等价（草稿改动被丢弃）。
      const effective = restoreOriginal(originalSnapshot);
      assert.deepStrictEqual(effective, originalSnapshot, '放弃后生效方案应与原方案等价');
      // 返回独立副本，且与草稿无关。
      assert.notStrictEqual(effective, originalSnapshot, '恢复结果应为独立副本');
      // effectiveScheme(confirmed=false) 与 restoreOriginal 语义一致。
      assert.deepStrictEqual(effectiveScheme(originalSnapshot, draft, false), originalSnapshot);
    }),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 11: 中断保留对话流与草稿
// Validates: Requirements 7.2
// 对任意正在运行的一轮生成或工具循环，触发 abort() 后，工作区的 messages（已产生的对话流）
// 与草稿方案的已完成改动 SHALL 全部保留（且标记 paused、落盘）。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 11: 中断保留对话流与草稿', () => {
  fc.assert(
    fc.property(fc.array(msgArb, { maxLength: 6 }), fc.array(opArb, { maxLength: 6 }), (messages, ops) => {
      const draft = baseScheme();
      const store = memStore();
      const engine = createWorkflowEngine({ reduceEvent, initialStreamState, store, draft });
      engine.loadWorkspace({ id: 'w1', schemeId: 's1', mode: 'full', phase: 'execute', status: 'active', messages });

      // 模拟工具循环已完成的草稿改动。
      applyMutations(draft, ops);
      const draftSnapshot = clone(draft);
      const before = engine.getState();
      const savesBefore = store.saves.length;

      const after = engine.abort();

      // 对话流全部保留（逐条不变，不覆盖 / 不丢弃）。
      assert.deepStrictEqual(after.messages, before.messages, '中断应保留已产生的对话流');
      // 草稿改动全部保留。
      assert.deepStrictEqual(draft, draftSnapshot, '中断应保留草稿的已完成改动');
      // 标记 paused 并落盘（可续跑）。
      assert.equal(after.status, 'paused', '中断后工作区应标记 paused');
      assert.ok(store.saves.length > savesBefore, '中断应落盘');
    }),
    { numRuns: RUNS },
  );
});

// =====================================================================
// 12.4 单元：read-before-edit 复用 + 增量不破坏（未要求改动的配置保持原样）。
// Validates: Requirements 6.1, 6.4
// =====================================================================
test('12.4 执行相位：read-before-edit 生效，未要求改动的单元 / 输出保持原样', () => {
  const draft = baseScheme();
  // 加一个既有输出模块，作为「未要求改动」的对照。
  draft.review.outputs.push({ id: 'o1', name: '面板输出', enabled: true, sourceUnitId: 'r', placement: 'live_panel', conditionMode: 'always', template: '{{comment}}' });
  const otherUnitSnapshot = clone(draft.units[1]); // 单元 s：本次不改
  const outputsSnapshot = clone(draft.review.outputs); // 输出：本次不改

  const tk = createToolset(draft, { validateScheme, phasePolicy: resolvePhasePolicy('execute', 'full') });

  // read-before-edit（需求 6.1）：未先 get_unit 就覆盖已存在单元 → 可恢复错误，草稿不变。
  const blocked = tk.execute({ name: 'upsert_unit', args: { unit: { id: 'r', name: '越权改名', enabled: true, trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string' }] } } } } } });
  assert.equal(blocked.isError, true, '未 read 就覆盖应被拒');
  assert.match(blocked.structured.error, /read-before-edit|还没读过/);
  assert.equal(draft.units[0].name, '审稿', '被拒后草稿不应被改');

  // 先读再改（read-before-edit 复用既有工具循环闸门）。
  tk.execute({ name: 'get_unit', args: { id: 'r' } });
  const ok = tk.execute({ name: 'upsert_unit', args: { unit: { id: 'r', name: '审稿改', enabled: true, trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string', desc: '' }] } } } } } });
  assert.equal(ok.isError, false, '先 read 再改应成功');
  assert.equal(draft.units[0].name, '审稿改', '目标单元应被改动');

  // 增量语义（需求 6.4）：未要求改动的单元 s 与输出模块保持原样。
  assert.deepStrictEqual(draft.units[1], otherUnitSnapshot, '未要求改动的单元应保持原样');
  assert.deepStrictEqual(draft.review.outputs, outputsSnapshot, '未要求改动的输出应保持原样');
});

// =====================================================================
// 12 引擎行为单元：applyDraft 确认后才落地；discardDraft 放弃不落地。
// Validates: Requirements 6.3, 6.5
// =====================================================================
test('12 引擎：确认前不落地、applyDraft 落地草稿、discardDraft 不落地', () => {
  const draft = baseScheme();
  const landed = [];
  const store = memStore();
  const engine = createWorkflowEngine({
    reduceEvent, initialStreamState, store, draft,
    applyScheme: (s) => landed.push(s),
  });
  engine.loadWorkspace({ id: 'w', schemeId: 's1', mode: 'lite', phase: 'execute', status: 'active' });

  // 执行相位改动草稿。
  draft.units.push({ id: 'new', name: '新增单元', enabled: true, trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { format: { fields: [{ key: 'x', type: 'string' }] } } } });

  // 确认前：从未调用 applyScheme（不落地，需求 6.3）。
  assert.equal(landed.length, 0, '确认前不应落地');

  // 确认落地：applyScheme 被调用一次，内容为草稿深拷贝。
  const applied = engine.applyDraft('已应用改动');
  assert.equal(applied.status, 'applied');
  assert.equal(landed.length, 1, '确认后应落地一次');
  assert.deepStrictEqual(landed[0], draft, '落地内容应为草稿深拷贝');
  assert.notStrictEqual(landed[0], draft, '落地内容应为独立副本');
});

test('12 引擎：applyDraft 落地失败时不标记 applied', () => {
  const draft = baseScheme();
  const store = memStore();
  const engine = createWorkflowEngine({
    reduceEvent,
    initialStreamState,
    store,
    draft,
    applyScheme: () => { throw new Error('落地失败'); },
  });
  engine.loadWorkspace({ id: 'w_apply_fail', schemeId: 's1', mode: 'lite', phase: 'execute', status: 'active' });

  assert.throws(() => engine.applyDraft('已应用改动'), /落地失败/);
  assert.equal(engine.getState().status, 'active', '落地失败不应误标记为 applied');
});

test('12 引擎：discardDraft 放弃不落地、标记 discarded 并落盘', () => {
  const draft = baseScheme();
  const landed = [];
  const store = memStore();
  const engine = createWorkflowEngine({
    reduceEvent, initialStreamState, store, draft,
    applyScheme: (s) => landed.push(s),
  });
  engine.loadWorkspace({ id: 'w', schemeId: 's1', mode: 'lite', phase: 'execute', status: 'active' });
  draft.units.push({ id: 'tmp', name: '临时', enabled: true, trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { format: { fields: [] } } } });

  const discarded = engine.discardDraft();
  assert.equal(discarded.status, 'discarded', '放弃后应标记 discarded');
  assert.equal(landed.length, 0, '放弃绝不落地（生效方案不变）');
  assert.ok(store.saves.length > 0, '放弃应落盘');
});

// =====================================================================
// 12 单元：computeDiff 抽出后行为正确（增 / 改 / 删 + 校验）。
// Validates: Requirements 6.3
// =====================================================================
test('12 单元：computeDiff 正确识别单元 / 输出的增改删并附校验', () => {
  const before = baseScheme();
  const after = clone(before);
  after.units[0].name = '审稿改名';                 // mod 单元
  after.units.splice(1, 1);                          // del 单元 s
  after.units.push({ id: 'n', name: '新单元', enabled: true, trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { format: { fields: [] } } } }); // add 单元
  after.review.outputs.push({ id: 'o1', name: '新输出', enabled: true, sourceUnitId: 'r', placement: 'live_panel', conditionMode: 'always', template: '{{comment}}' }); // add 输出

  const diff = computeDiff(before, after, validateScheme);
  const has = (op, frag) => diff.lines.some((l) => l.op === op && l.name.includes(frag));
  assert.ok(has('mod', '审稿改名'), '应识别单元改动');
  assert.ok(has('del', '统计'), '应识别单元删除');
  assert.ok(has('add', '新单元'), '应识别单元新增');
  assert.ok(has('add', '新输出'), '应识别输出新增');
  assert.equal(typeof diff.valid, 'boolean', 'diff 应携带校验结果');

  // 无 validateScheme 注入时 valid 默认 true（纯函数降级）。
  assert.equal(computeDiff(before, before).valid, true);
});

test('12 单元：computeDiff 覆盖预设 / 正则 / 橱窗 / 世界书方案 / 数据库表改动', () => {
  const before = baseScheme();
  const after = clone(before);
  after.presets['总结预设'] = {
    modules: [
      { id: 'm1', name: '规则', role: 'system', content: '只总结正文' },
      { id: '__body__', name: '正文', kind: 'body', role: 'user' },
    ],
  };
  after.regexes = [{ id: 'rx1', scriptName: '总结渲染', findRegex: '<summary>', placement: [2], disabled: false }];
  after.showcaseHtml = '<div>panel</div>';
  after.worldbook.profiles.extra = { name: '总结世界书', items: [{ bookName: '主世界书', comment: '剧情总结' }] };

  const beforeDb = { tables: {} };
  const afterDb = { tables: { memory: { primaryKey: 'id', columns: [{ name: 'id', type: 'string' }], rows: {} } } };
  const diff = computeDiff(before, after, validateScheme, { beforeDb, afterDb });
  const names = diff.lines.map(l => l.name);

  assert.ok(names.some(n => n.includes('预设 · 总结预设')), '应显示预设改动');
  assert.ok(names.some(n => n.includes('正则 · 总结渲染')), '应显示正则改动');
  assert.ok(names.some(n => n.includes('橱窗页面')), '应显示橱窗改动');
  assert.ok(names.some(n => n.includes('世界书方案 · 总结世界书')), '应显示世界书方案改动');
  assert.ok(names.some(n => n.includes('数据库表 · memory')), '应显示数据库草稿改动');
});

test('12 单元：computeDiff 覆盖正文抽取 / 输出总开关 / 写库 / 绑定 / 默认预设', () => {
  const before = baseScheme();
  const after = clone(before);
  after.currentPreset = '总结预设';
  after.regexEnabled = false;
  after.formatFix = { enabled: true, bodyTagsText: '<content></content>' };
  after.review = Object.assign({}, after.review, { enabled: false, appendWaitTimeoutMs: 9000 });
  after.dataWrites = [{ id: 'dw1', name: '写记忆', placement: 'db_table' }];
  after.dataViews = [{ id: 'v1', name: '记忆视图', sections: [{ id: 's1' }] }];
  after.worldbookBindings = [{ id: 'b1', entryComment: '当前变量', bookName: '主世界书' }];
  after.worldbook = Object.assign({}, after.worldbook, { selectedProfileId: 'extra', projectionEnabled: false });
  after.database = { tables: [{ name: 'memory', primaryKey: 'id', persistLevel: 'character', columns: [{ name: 'id', type: 'string' }] }] };
  after.worldbook.profiles = Object.assign({}, after.worldbook.profiles, {
    extra: { name: '总结世界书', enabledEntries: { 主世界书: ['1', '2'] } },
  });

  const diff = computeDiff(before, after, validateScheme);
  const names = diff.lines.map(l => l.name);
  assert.ok(names.some(n => n.includes('默认预设')), '应显示默认预设改动');
  assert.ok(names.some(n => n.includes('正则总开关')), '应显示正则总开关');
  assert.ok(names.some(n => n.includes('正文抽取')), '应显示正文抽取');
  assert.ok(names.some(n => n.includes('输出总开关')), '应显示输出总开关');
  assert.ok(names.some(n => n.includes('数据写入 · 写记忆')), '应显示数据写入');
  assert.ok(names.some(n => n.includes('数据视图 · 记忆视图')), '应显示数据视图');
  assert.ok(names.some(n => n.includes('世界书绑定 · 当前变量')), '应显示世界书绑定');
  assert.ok(names.some(n => n.includes('世界书方案设置')), '应显示世界书方案设置');
  assert.ok(names.some(n => n.includes('方案表 · memory')), '应显示方案表');
  const profileLine = diff.lines.find(l => l.name.includes('世界书方案 · 总结世界书'));
  assert.ok(profileLine && profileLine.meta.includes('2 个条目'), '世界书方案 meta 应统计 enabledEntries');
});
