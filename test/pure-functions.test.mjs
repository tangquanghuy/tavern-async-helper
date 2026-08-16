// 纯函数冒烟/属性测试（node:test）。覆盖拆分后跨模块纯函数仍可正确工作。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getNodeTestApi } from '../src/test-api.js';

const api = getNodeTestApi();

test('normalizeUnit 补齐缺省字段', () => {
  const u = api.normalizeUnit({ name: '测试' }, 0);
  assert.ok(u.id, '应生成 id');
  assert.equal(u.trigger.type, 'auto');
  assert.equal(u.enabled, true);
  assert.equal(u.impl.type, 'sub');
});

test('normalizeUnit: order 关键字 trim', () => {
  const u = api.normalizeUnit({ name: 'x', trigger: { type: 'order', keyword: '  战斗  ' } }, 1);
  assert.equal(u.trigger.type, 'order');
  assert.equal(u.trigger.keyword, '战斗');
});

test('normalizeUnit 默认开启失败重试 3 次', () => {
  const u = api.normalizeUnit({ name: '测试' }, 0);
  assert.deepEqual(u.retry, { enabled: true, maxRetries: 3 });
});

test('normalizeUnitRetry 尊重显式关闭并夹紧次数', () => {
  assert.deepEqual(api.normalizeUnitRetry({ enabled: false, maxRetries: 1 }), { enabled: false, maxRetries: 1 });
  assert.deepEqual(api.normalizeUnitRetry({ maxRetries: 99 }), { enabled: true, maxRetries: 10 });
  assert.deepEqual(api.normalizeUnitRetry({ maxRetries: -2 }), { enabled: true, maxRetries: 0 });
  assert.deepEqual(api.normalizeUnitRetry(null), { enabled: true, maxRetries: 3 });
});

test('getFieldTypeLabel 映射', () => {
  assert.equal(api.getFieldTypeLabel('boolean'), '是否');
  assert.equal(api.getFieldTypeLabel('string'), '文本');
  assert.equal(api.getFieldTypeLabel('array'), '数组');
  assert.equal(api.getFieldTypeLabel('number'), '数字');
  assert.equal(api.getFieldTypeLabel('object'), '对象');
  assert.equal(api.getFieldTypeLabel('map'), '对象');
});

test('renderOutputTemplate 字段插值', () => {
  const ctx = api.buildSharedContext([{ unitId: 'reviewer', fields: { comment: '你好', has_issue: true } }]);
  const out = api.renderOutputTemplate('点评:{{comment}}', ctx);
  assert.equal(out.text, '点评:你好');
});

test('renderOutputTemplate 支持相对来源单元的嵌套点路径', () => {
  const ctx = api.buildSharedContext([{
    unitId: 'tick',
    fields: {
      patches: [{ op: 'replace', path: '/npc/斯黛拉/presence', value: 'nearby' }],
      profile: { occupation: '店主' },
    },
  }]);
  ctx.__defaultUnitId = 'tick';
  assert.equal(api.getCtxPath(ctx, 'patches.0.path'), '/npc/斯黛拉/presence');
  assert.equal(api.getCtxPath(ctx, 'profile.occupation'), '店主');
  const out = api.renderOutputTemplate('路径={{patches.0.path}} 职业={{profile.occupation}}', ctx);
  assert.equal(out.text, '路径=/npc/斯黛拉/presence 职业=店主');
});

test('outputConditionPass truthy/falsy', () => {
  const ctx = api.buildSharedContext([{ unitId: 'r', fields: { flag: true } }]);
  ctx.__defaultUnitId = 'r';
  assert.equal(api.outputConditionPass({ conditionMode: 'truthy', conditionField: 'flag' }, ctx), true);
  assert.equal(api.outputConditionPass({ conditionMode: 'falsy', conditionField: 'flag' }, ctx), false);
  assert.equal(api.outputConditionPass({ conditionMode: 'always' }, ctx), true);
});

test('parseOrders 解析点单（按当前方案里的 order 单元关键字）', () => {
  api.setTestConfig({});
  const scheme = api.getScheme();
  scheme.units = [{
    id: 'record_extract', name: '结构提取示例', enabled: true,
    trigger: { type: 'order', keyword: '结构提取', situation: '' },
    impl: { type: 'sub', sub: { format: { fields: [] } } },
  }];
  api.applySchemeObject(scheme, { keepId: true });
  const orders = api.parseOrders('正文……【点单:结构提取】结尾');
  assert.ok(orders.some(o => o.keyword === '结构提取'), '应解析出结构提取点单');
});

test('selectAutoUnits everyN=1 命中', () => {
  api.setTestConfig({});
  const units = api.selectAutoUnits(0);
  assert.ok(Array.isArray(units));
});

test('countAiFloors 只数非用户楼层', () => {
  assert.equal(api.countAiFloors([
    { is_user: true, mes: 'u1' },
    { is_user: false, mes: 'a1' },
    { role: 'user', mes: 'u2' },
    { is_user: false, mes: 'a2' },
  ]), 2);
});

test('everyN 按新增 AI 楼层计，同楼层重生成不加轮', () => {
  const unit = { id: 'tick', trigger: { type: 'auto', everyN: 3 } };
  let state = api.createAutoFloorState(0);
  let r = api.collectDueAutoUnits(state, [unit], 1);
  assert.deepEqual(r.due.map(u => u.id), []);
  r = api.collectDueAutoUnits(r.state, [unit], 1);
  assert.deepEqual(r.due.map(u => u.id), [], '同楼层重生成不应触发');
  r = api.collectDueAutoUnits(r.state, [unit], 2);
  assert.deepEqual(r.due.map(u => u.id), []);
  r = api.collectDueAutoUnits(r.state, [unit], 3);
  assert.deepEqual(r.due.map(u => u.id), ['tick']);
  r = api.collectDueAutoUnits(r.state, [unit], 3);
  assert.deepEqual(r.due.map(u => u.id), [], '跑过之后同楼层再生成仍不应触发');
});

test('删楼后 everyN 锚点回退，新楼层重新累计', () => {
  const unit = { id: 'tick', trigger: { type: 'auto', everyN: 2 } };
  let state = api.createAutoFloorState(0);
  let r = api.collectDueAutoUnits(state, [unit], 2);
  assert.deepEqual(r.due.map(u => u.id), ['tick']);
  const shrunk = api.syncAutoFloorTotal(r.state, 1);
  assert.equal(shrunk.grew, false);
  assert.equal(shrunk.state.seen, 1);
  assert.equal(shrunk.state.lastRun.tick, 1);
  r = api.collectDueAutoUnits(shrunk.state, [unit], 2);
  assert.deepEqual(r.due.map(u => u.id), [], '删楼后第一层只重新起算');
  r = api.collectDueAutoUnits(r.state, [unit], 3);
  assert.deepEqual(r.due.map(u => u.id), ['tick']);
});

test('已有历史楼层时先锚定，不会把旧楼层一次性算进 everyN', () => {
  const unit = { id: 'tick', trigger: { type: 'auto', everyN: 1 } };
  const anchored = api.createAutoFloorState(10);
  let r = api.collectDueAutoUnits(anchored, [unit], 10);
  assert.deepEqual(r.due.map(u => u.id), []);
  r = api.collectDueAutoUnits(r.state, [unit], 11);
  assert.deepEqual(r.due.map(u => u.id), ['tick']);
});

test('everyN=1 从 0 到第 1 个 AI 楼层就该跑', () => {
  const unit = { id: 'tick', trigger: { type: 'auto', everyN: 1 } };
  const r = api.collectDueAutoUnits(api.createAutoFloorState(0), [unit], 1);
  assert.deepEqual(r.due.map(u => u.id), ['tick']);
});

test('同楼层重生成只重跑本层已经跑过的 auto', () => {
  const tick = { id: 'tick', trigger: { type: 'auto', everyN: 1 } };
  const slow = { id: 'slow', trigger: { type: 'auto', everyN: 3 } };
  let r = api.collectDueAutoUnits(api.createAutoFloorState(0), [tick, slow], 1);
  assert.deepEqual(r.due.map(u => u.id), ['tick']);
  r = api.collectDueAutoUnits(r.state, [tick, slow], 1);
  assert.deepEqual(r.due.map(u => u.id), [], '楼层没涨时普通计数不重跑');
  const rerun = api.collectRerunAutoUnits(r.state, [tick, slow]);
  assert.deepEqual(rerun.due.map(u => u.id), ['tick'], '只有本层已跑过的单元重跑');
  assert.equal(rerun.state.lastRun.tick, 1);
});

test('worldbook entries: 酒馆启用优先，再按 order 保持顺序', () => {
  const entries = [
    { uid: 1, comment: '停用早序', order: 1, enabled: false },
    { uid: 2, comment: '启用晚序', order: 20, enabled: true },
    { uid: 3, comment: '启用早序', order: 2, enabled: true },
    { uid: 4, comment: '停用晚序', order: 9, disabled: true },
  ];
  assert.deepEqual(api.worldbook.sortWorldbookEntries(entries).map(e => e.uid), [3, 2, 1, 4]);
});

test('worldbook entries: 酒馆停用条目只标记状态，不阻止手动选中后激活', () => {
  assert.equal(api.worldbook.isWorldbookEntryEnabled({ enabled: false }), false);
  assert.equal(api.worldbook.isWorldbookEntryEnabled({ disabled: true }), false);
  assert.equal(api.worldbook.shouldActivateWorldbookEntry({ enabled: false, content: 'x', strategy: { type: 'constant' } }, 'x'), true);
});

test('switchScheme 不动机器级 apiPool', () => {
  api.setTestConfig({});
  const before = api.getTestConfig();
  const poolLenBefore = before.apiPool.length;
  api.normalizeSchemes();
  // 新建并切换一个方案
  const id = api.importScheme(JSON.stringify({ name: '测试方案' }), { activate: true });
  const after = api.getTestConfig();
  assert.equal(after.apiPool.length, poolLenBefore, '切换方案不应改变机器级 apiPool');
  assert.ok(id);
});

test('exportScheme 不含连接明文', () => {
  api.setTestConfig({});
  const json = api.exportScheme();
  const obj = JSON.parse(json);
  assert.equal(obj.apiPool, undefined, '导出方案不应含 apiPool');
  assert.equal(obj.concurrencyLimit, undefined);
});

test('serializeConfig 不含副 API 连接', () => {
  api.setTestConfig({
    apiPool: [{ id: 'api_primary', name: 'API', enabled: true, source: 'custom', url: 'https://secret.example/v1', key: 'sk-secret', model: 'm' }],
  });
  const saved = api.serializeConfig();
  assert.equal(saved.api, undefined);
  assert.equal(saved.apiPool, undefined);
  assert.doesNotMatch(JSON.stringify(saved), /sk-secret|secret\.example/);
});

test('导出再导入保留世界书启用书和勾选条目', () => {
  api.setTestConfig({
    worldbook: {
      selectedProfileId: 'lore',
      profiles: {
        default: { id: 'default', name: '默认', selectedBook: '', activationMode: 'respect_activation', enabledBooks: [], enabledEntries: {} },
        lore: {
          id: 'lore',
          name: '后台资料',
          selectedBook: 'vtuber',
          activationMode: 'force_selected',
          enabledBooks: ['vtuber'],
          enabledEntries: { vtuber: [12, '34'] },
        },
      },
    },
  });
  const json = api.exportScheme();
  const exported = JSON.parse(json);
  assert.deepEqual(exported.worldbook.profiles.lore.enabledBooks, ['vtuber']);
  assert.deepEqual(exported.worldbook.profiles.lore.enabledEntries.vtuber, [12, '34']);

  const newId = api.importScheme(json, { activate: true });
  const imported = api.getScheme();
  assert.equal(imported.id, newId);
  assert.deepEqual(imported.worldbook.profiles.lore.enabledBooks, ['vtuber']);
  assert.deepEqual(imported.worldbook.profiles.lore.enabledEntries.vtuber, [12, '34']);
});

test('世界书勾选 uid 数字和字符串视为同一条', () => {
  assert.equal(api.worldbook.hasWorldbookUid([12, '34'], '12'), true);
  assert.equal(api.worldbook.hasWorldbookUid([12, '34'], 34), true);
  assert.equal(api.worldbook.hasWorldbookUid([12], 13), false);
  assert.deepEqual(api.worldbook.toggleWorldbookUid([12], '12', false), []);
  assert.deepEqual(api.worldbook.toggleWorldbookUid([], '12', true), ['12']);
});

test('listEnabledWorldbookNames 认 enabledBooks，与勾选条目分开', () => {
  const cfg = {
    selectedBook: '正在看的书',
    enabledBooks: ['另一本', '空的'],
    enabledEntries: {
      '正在看的书': [1],
      '另一本': [2, 3],
      '空的': [],
    },
  };
  assert.deepEqual(api.worldbook.listEnabledWorldbookNames(cfg), ['另一本', '空的']);
  assert.equal(api.worldbook.isWorldbookBookEnabled(cfg, '正在看的书'), false);
  assert.equal(api.worldbook.isWorldbookBookEnabled(cfg, '空的'), true);
  assert.deepEqual(api.worldbook.orderEnabledWorldbookNames(cfg), ['另一本', '空的']);
  assert.deepEqual(api.worldbook.orderEnabledWorldbookNames({ ...cfg, selectedBook: '空的' }), ['空的', '另一本']);
});

test('没有 enabledBooks 时，仍按已勾选条目回退旧方案', () => {
  const cfg = {
    selectedBook: '正在看的书',
    enabledEntries: {
      '正在看的书': [1],
      '另一本': [2, 3],
      '空的': [],
    },
  };
  assert.deepEqual(api.worldbook.listEnabledWorldbookNames(cfg), ['正在看的书', '另一本']);
});

test('worldbook force_selected 强制读取已勾选的绿灯或停用条目', () => {
  const entry = { enabled: false, content: '固定 NPC 人设', strategy: { type: 'selective', keys: ['安娜'] } };
  assert.equal(api.worldbook.shouldIncludeSelectedWorldbookEntry(entry, '当前正文未提到该角色', 'respect_activation'), false);
  assert.equal(api.worldbook.shouldIncludeSelectedWorldbookEntry(entry, '当前正文未提到该角色', 'force_selected'), true);
  assert.equal(api.worldbook.shouldIncludeSelectedWorldbookEntry({ content: '' }, '安娜', 'force_selected'), false);
});

test('世界书动态选择脚本解析名字、书名::条目 与注释行', () => {
  const refs = api.worldbook.parseWorldbookSelectOutput([
    'A2_C1_总览',
    '# 注释',
    '// skip',
    '扣扣审判1.1::1️⃣剧情大纲演绎规则',
    '',
    '<div>不是名字</div>',
  ].join('\n'));
  assert.deepEqual(refs, [
    { book: '', name: 'A2_C1_总览' },
    { book: '扣扣审判1.1', name: '1️⃣剧情大纲演绎规则' },
  ]);
  assert.deepEqual(api.worldbook.normalizeSelectCall('主世界书', 'A1_C1_总览'), { book: '主世界书', name: 'A1_C1_总览' });
  assert.deepEqual(api.worldbook.normalizeSelectCall({ comment: 'A3_C2_总览', book: '剧情' }), { book: '剧情', name: 'A3_C2_总览' });
  assert.equal(api.worldbook.formatSelectCall("A2_C1_总览"), "select('A2_C1_总览')");
  assert.equal(api.worldbook.formatSelectCall("O'Brien", 'Book'), "select('Book', 'O\\'Brien')");
});

test('世界书动态选择按名字解析到已启用书，书名限定可跨书', () => {
  const catalogs = [
    { book: '主书', entries: [{ uid: 1, comment: 'A1_C1_总览', content: '一' }, { uid: 2, comment: '常驻规则', content: '规则' }] },
    { book: '附录', entries: [{ uid: 9, comment: 'A1_C1_总览', content: '附录同名' }] },
  ];
  const enabled = resolve => api.worldbook.resolveWorldbookSelectRefs(resolve, catalogs, { enabledBooks: ['主书'] });
  const hit = enabled([{ book: '', name: 'A1_C1_总览' }]);
  assert.equal(hit.matched.length, 1);
  assert.equal(hit.matched[0].book, '主书');
  assert.equal(hit.matched[0].entry.uid, 1);
  const cross = enabled([{ book: '附录', name: 'A1_C1_总览' }]);
  assert.equal(cross.matched[0].book, '附录');
  const miss = enabled([{ book: '', name: '不存在' }]);
  assert.equal(miss.matched.length, 0);
  assert.deepEqual(miss.unmatched, [{ book: '', name: '不存在' }]);
  assert.deepEqual(api.worldbook.collectSelectBooksToLoad([{ book: '附录', name: 'A1_C1_总览' }], ['主书']), ['附录']);
});

test('runWorldbookSelectEjs 无 EJS 标签时按行收集名字', async () => {
  const ran = await api.worldbook.runWorldbookSelectEjs('A2_C1_总览\n# skip\n常驻规则');
  assert.equal(ran.error, '');
  assert.deepEqual(ran.refs, [
    { book: '', name: 'A2_C1_总览' },
    { book: '', name: '常驻规则' },
  ]);
});

test('normalizeWorldbookProfiles 保留 selectEjs，非法 activationMode 回退 respect_activation', () => {
  api.setTestConfig({
    worldbook: {
      selectedProfileId: 'lore',
      profiles: {
        default: { id: 'default', name: '默认', selectedBook: '', enabledEntries: {} },
        lore: { id: 'lore', name: '后台资料', selectedBook: '主世界书', activationMode: 'force_selected', selectEjs: "select('A2_C1_总览')", enabledEntries: {} },
      },
    },
  });
  assert.equal(api.getTestConfig().worldbook.profiles.lore.selectEjs, "select('A2_C1_总览')");

  api.setTestConfig({
    worldbook: {
      selectedProfileId: 'lore',
      profiles: {
        default: { id: 'default', name: '默认', selectedBook: '', enabledEntries: {} },
        lore: { id: 'lore', name: '后台资料', selectedBook: '主世界书', activationMode: 'force_selected', enabledEntries: {} },
      },
    },
  });
  assert.equal(api.getTestConfig().worldbook.profiles.lore.activationMode, 'force_selected');
});

test('normalizeWorldbookProfiles 保留 force_selected，非法值回退 respect_activation', () => {
  api.setTestConfig({
    worldbook: {
      selectedProfileId: 'lore',
      profiles: {
        default: { id: 'default', name: '默认', selectedBook: '', enabledEntries: {} },
        lore: { id: 'lore', name: '后台资料', selectedBook: '主世界书', activationMode: 'force_selected', enabledEntries: {} },
      },
    },
  });
  assert.equal(api.getTestConfig().worldbook.profiles.lore.activationMode, 'force_selected');

  api.setTestConfig({
    worldbook: {
      selectedProfileId: 'bad',
      profiles: {
        default: { id: 'default', name: '默认', selectedBook: '', enabledEntries: {} },
        bad: { id: 'bad', name: '错误模式', selectedBook: '主世界书', activationMode: 'wrong', enabledEntries: {} },
      },
    },
  });
  assert.equal(api.getTestConfig().worldbook.profiles.bad.activationMode, 'respect_activation');
});
