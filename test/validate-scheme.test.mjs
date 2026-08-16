// 校验闸测试：重点验证「引用完整性」——这是底层 normalize 不会发现、agent 最易翻车的地方。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateScheme } from '../src/config/validate-scheme.js';

// 一个最小合法方案
function baseScheme() {
  return {
    id: 's1', name: '测试',
    units: [
      { id: 'r', name: '审稿', enabled: true, trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { responseMode: 'json', format: { fields: [{ key: 'comment', type: 'string', desc: '' }] } } } },
    ],
    review: { outputs: [
      { id: 'o1', name: '面板', source: 'render', sourceUnitId: 'r', placement: 'live_panel', conditionMode: 'always', template: '{{comment}}' },
    ] },
    presets: {}, worldbook: { profiles: {} },
  };
}

test('合法方案通过', () => {
  const r = validateScheme(baseScheme());
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test('sourceUnitId 指向不存在单元 → 报错', () => {
  const s = baseScheme();
  s.review.outputs[0].sourceUnitId = 'nope';
  const r = validateScheme(s);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => /来源单元不存在/.test(e.msg)));
});

test('模板引用不存在的字段 → 报错', () => {
  const s = baseScheme();
  s.review.outputs[0].template = '{{not_a_field}}';
  const r = validateScheme(s);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => /没有的字段/.test(e.msg)));
});

test('conditionField 引用不存在字段 → 报错', () => {
  const s = baseScheme();
  s.review.outputs[0].conditionMode = 'truthy';
  s.review.outputs[0].conditionField = 'ghost';
  const r = validateScheme(s);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => /不是单元.*的返回字段/.test(e.msg)));
});

test('{{json}} 是特殊宏，不算字段引用', () => {
  const s = baseScheme();
  s.review.outputs[0].template = '<x>{{json}}</x>';
  const r = validateScheme(s);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test('非法枚举（trigger.type / placement）→ 报错', () => {
  const s = baseScheme();
  s.units[0].trigger.type = 'wrong';
  s.review.outputs[0].placement = 'nowhere';
  const r = validateScheme(s);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => /触发方式/.test(e.msg)));
  assert.ok(r.errors.some(e => /落点不合法/.test(e.msg)));
});

test('重复单元 id → 报错', () => {
  const s = baseScheme();
  s.units.push({ id: 'r', name: '撞车', trigger: { type: 'auto' }, impl: { type: 'inline', inline: { fields: [{ name: 'x', content: 'y' }] } } });
  const r = validateScheme(s);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => /id 重复/.test(e.msg)));
});

test('inline 单元字段可被 render 输出引用', () => {
  const s = baseScheme();
  s.units.push({ id: 'cb', name: '战斗', trigger: { type: 'order', keyword: '战斗' }, impl: { type: 'inline', inline: { fields: [{ name: '命中', content: '...' }] } } });
  s.review.outputs.push({ id: 'o2', name: '战斗参考', source: 'render', sourceUnitId: 'cb', placement: 'user_after', conditionMode: 'always', template: '{{命中}}' });
  const r = validateScheme(s);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
});

test('两个 pre 管家 → 报错', () => {
  const s = baseScheme();
  s.units = [
    { id: 'p1', name: 'a', trigger: { type: 'pre' }, impl: { type: 'sub', sub: { steward: true, format: { fields: [{ key: 'k', type: 'string' }] } } } },
    { id: 'p2', name: 'b', trigger: { type: 'pre' }, impl: { type: 'sub', sub: { steward: true, format: { fields: [{ key: 'k', type: 'string' }] } } } },
  ];
  s.review.outputs = [];
  const r = validateScheme(s);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => /前置（pre）管家至多一个/.test(e.msg)));
});

test('decisionSource 指向非管家 → 报错', () => {
  const s = baseScheme();
  s.units.push({ id: 'x', name: 'x', trigger: { type: 'auto', everyN: 1 }, decisionSource: 'r',
    impl: { type: 'sub', sub: { responseMode: 'json', format: { fields: [{ key: 'k', type: 'string' }] } } } });
  const r = validateScheme(s);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => /不是管家单元/.test(e.msg)));
});

test('subscribe 路径非法 → 报错', () => {
  const s = baseScheme();
  s.review.outputs[0].subscribe = ['r.comment', 'r.ghost', 'nope.x'];
  const r = validateScheme(s);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => /订阅字段 ghost/.test(e.msg)));
  assert.ok(r.errors.some(e => /订阅指向不存在的单元：nope/.test(e.msg)));
});

test('世界书方案 activationMode 合法值通过、非法值报错', () => {
  const ok = baseScheme();
  ok.worldbook.profiles.lore = { id: 'lore', name: '后台资料', selectedBook: '主世界书', activationMode: 'force_selected', selectEjs: "select('A2_C1_总览')", enabledEntries: {} };
  assert.equal(validateScheme(ok).ok, true);

  const bad = baseScheme();
  bad.worldbook.profiles.lore = { id: 'lore', name: '后台资料', selectedBook: '主世界书', activationMode: 'wrong', enabledEntries: {} };
  const r = validateScheme(bad);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some(e => /activationMode/.test(e.path)));

  const badScript = baseScheme();
  badScript.worldbook.profiles.lore = { id: 'lore', name: '后台资料', selectedBook: '主世界书', selectEjs: 12, enabledEntries: {} };
  const r2 = validateScheme(badScript);
  assert.equal(r2.ok, false);
  assert.ok(r2.errors.some(e => /selectEjs/.test(e.path)));
});


test('worldbook output validates contentFormat, disabled, and structured append combination', () => {
  const ok = baseScheme();
  ok.review.outputs[0] = {
    id: 'state', name: 'state', source: 'render', sourceUnitId: 'r', placement: 'worldbook_entry',
    conditionMode: 'always', template: '{{comment}}', contentFormat: 'yaml', writeStrategy: 'overwrite',
    wbTarget: { bookName: 'B', comment: 'state', disabled: true },
  };
  assert.equal(validateScheme(ok).ok, true);

  const badFormat = structuredClone(ok);
  badFormat.review.outputs[0].contentFormat = 'xml';
  assert.ok(validateScheme(badFormat).errors.some(e => e.path.endsWith('.contentFormat')));

  const badDisabled = structuredClone(ok);
  badDisabled.review.outputs[0].wbTarget.disabled = 'true';
  assert.ok(validateScheme(badDisabled).errors.some(e => e.path.endsWith('.wbTarget.disabled')));

  const badAppend = structuredClone(ok);
  badAppend.review.outputs[0].writeStrategy = 'append';
  assert.ok(validateScheme(badAppend).errors.some(e => e.path.endsWith('.contentFormat')));
});

test('retry 非法形状 → 报错，缺省或合法对象通过', () => {
  const ok = baseScheme();
  ok.units[0].retry = { enabled: true, maxRetries: 3 };
  assert.equal(validateScheme(ok).ok, true, JSON.stringify(validateScheme(ok).errors));

  const badType = baseScheme();
  badType.units[0].retry = 3;
  assert.ok(validateScheme(badType).errors.some(e => e.path.endsWith('.retry')));

  const badN = baseScheme();
  badN.units[0].retry = { enabled: true, maxRetries: 99 };
  assert.ok(validateScheme(badN).errors.some(e => e.path.endsWith('.retry.maxRetries')));
});
