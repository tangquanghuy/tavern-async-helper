import test from 'node:test';
import assert from 'node:assert/strict';
import { getNodeTestApi } from '../src/test-api.js';
import {
  bindingTouchesTables,
  buildEntrySpec,
  collectKeysFromDb,
  normalizeWorldbookBindings,
  runKeySyncBindings,
} from '../src/data/worldbook-bindings.js';
import { executeDataView, serializeDataView } from '../src/data/view-engine.js';
import { filterRowsByHit, sanitizeChatText } from '../src/data/chat-scan.js';

const api = getNodeTestApi();
const { db } = api.store;

function fixtureDb() {
  let value = db.createDatabase();
  value = db.createTable(value, {
    name: 'npcs',
    primaryKey: 'id',
    columns: [
      { name: 'id', type: 'string' },
      { name: 'name', type: 'string' },
      { name: 'presence', type: 'string' },
    ],
  });
  value = db.writeRow(value, 'npcs', 'a', { id: 'a', name: '斯黛拉', presence: 'foreground' });
  value = db.writeRow(value, 'npcs', 'b', { id: 'b', name: '零零七', presence: 'nearby' });
  value = db.writeRow(value, 'npcs', 'c', { id: 'c', name: '旧人', presence: 'retired' });
  return value;
}

test('worldbookBindings 规范化：蓝灯无需 keysQuery，绿灯要 content', () => {
  const list = normalizeWorldbookBindings([
    { id: 'digest', entryComment: '后台世界总索引', activation: 'constant', content: '{{acu_view::bg_main_digest_v09}}' },
    { id: 'npc', entryComment: '固定人物·详档', activation: 'selective', content: '{{acu_view::bg_fixed_npc_detail_v09}}', keysQuery: { from: 'npcs', field: 'name' } },
    { id: 'bad', entryComment: '无正文无表' },
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].activation, 'constant');
  assert.equal(list[1].activation, 'selective');
  assert.equal(list[0].order, 800);
  assert.equal(list[1].order, 801);
  assert.equal(list[0].positionType, 'after_character_definition');
  assert.equal(bindingTouchesTables(list[0], ['npcs']), true);
  assert.equal(bindingTouchesTables(list[1], ['tasks']), false);
});

test('collectKeysFromDb 去重并尊重 where', () => {
  const binding = normalizeWorldbookBindings([{
    id: 'npc',
    entryComment: '固定人物·详档',
    content: '{{acu_view::x}}',
    keysQuery: {
      from: 'npcs',
      field: 'name',
      where: { field: 'presence', op: 'not_in', value: ['retired'] },
    },
  }])[0];
  const keys = collectKeysFromDb(fixtureDb(), binding);
  assert.deepEqual(keys.slice().sort(), ['斯黛拉', '零零七'].sort());
});

test('runKeySyncBindings 自动 ensure 条目并写入 keys', async () => {
  const calls = [];
  const bindings = normalizeWorldbookBindings([{
    id: 'npc',
    bookName: '书',
    entryComment: '固定人物·详档',
    activation: 'selective',
    content: '{{acu_view::bg_fixed_npc_detail_v09}}',
    keysQuery: { from: 'npcs', field: 'name', where: { field: 'presence', op: 'not_in', value: ['retired'] } },
  }]);
  const skipped = await runKeySyncBindings(fixtureDb(), bindings, ['tasks'], {
    ensureWorldbookEntry: async (...args) => { calls.push(args); return { ok: true, skipped: false, reason: 'created' }; },
  });
  assert.equal(calls.length, 0);
  assert.equal(skipped.results[0].reason, 'table-not-changed');

  const written = await runKeySyncBindings(fixtureDb(), bindings, ['npcs'], {
    ensureWorldbookEntry: async (...args) => { calls.push(args); return { ok: true, skipped: false, reason: 'created' }; },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], '书');
  assert.equal(calls[0][1].comment, '[异步]固定人物·详档');
  assert.equal(calls[0][1].content, '{{acu_view::bg_fixed_npc_detail_v09}}');
  assert.equal(calls[0][1].constant, false);
  assert.equal(calls[0][1].positionType, 'after_character_definition');
  assert.equal(calls[0][1].order, 800);
  assert.deepEqual(calls[0][1].keys.slice().sort(), ['斯黛拉', '零零七'].sort());
  assert.equal(written.results[0].ok, true);
  assert.equal(buildEntrySpec(bindings[0], ['斯黛拉']).constant, false);
});

test('关掉总开关或单条绑定只停用酒馆条目，不删条', async () => {
  const specs = [];
  const bindings = normalizeWorldbookBindings([
    { id: 'digest', bookName: '书', entryComment: '后台世界总索引', activation: 'constant', content: '{{acu_view::x}}' },
    { id: 'npc', bookName: '书', entryComment: '固定人物·详档', enabled: false, activation: 'selective', content: '{{acu_view::y}}', keysQuery: { from: 'npcs', field: 'name' } },
  ]);
  const off = await runKeySyncBindings(fixtureDb(), bindings, [], {
    viewEntriesEnabled: false,
    ensureWorldbookEntry: async (_book, spec) => {
      specs.push(spec);
      return { ok: true, skipped: false, reason: 'updated' };
    },
    deleteWorldbookEntry: async () => { throw new Error('不应删除映射条目'); },
  });
  assert.equal(specs.length, 2);
  assert.equal(specs.every(item => item.enabled === false), true);
  assert.equal(off.results.every(item => item.ok), true);

  specs.length = 0;
  const oneOff = await runKeySyncBindings(fixtureDb(), bindings, [], {
    ensureWorldbookEntry: async (_book, spec) => {
      specs.push(spec);
      return { ok: true, skipped: false, reason: 'updated' };
    },
    deleteWorldbookEntry: async () => { throw new Error('不应删除映射条目'); },
  });
  assert.equal(specs[0].comment, '[异步]后台世界总索引');
  assert.equal(specs[0].enabled, true);
  assert.equal(specs[1].comment, '[异步]固定人物·详档');
  assert.equal(specs[1].enabled, false);
  assert.equal(oneOff.results.every(item => item.ok), true);
});

test('空库/新聊天会清掉映射条目，不新建', async () => {
  const created = [];
  const removed = [];
  const bindings = normalizeWorldbookBindings([
    { id: 'digest', bookName: '书', entryComment: '后台世界总索引', activation: 'constant', content: '{{acu_view::bg_main_digest_v09}}' },
    { id: 'npc', bookName: '书', entryComment: '固定人物·详档', activation: 'selective', content: '{{acu_view::x}}', keysQuery: { from: 'npcs', field: 'name' } },
  ]);
  const empty = db.createDatabase();
  const written = await runKeySyncBindings(empty, bindings, [], {
    ensureWorldbookEntry: async (_book, spec) => {
      created.push(spec.comment);
      return { ok: true, skipped: false, reason: 'created' };
    },
    deleteWorldbookEntry: async (_book, comment) => {
      removed.push(comment);
      return true;
    },
  });
  assert.deepEqual(created, []);
  assert.deepEqual(removed, ['[异步]后台世界总索引', '[异步]固定人物·详档']);
  assert.equal(written.results.every(item => item.reason === 'removed'), true);
});

test('蓝灯 binding 在任意表变更时 ensure', async () => {
  const calls = [];
  const bindings = normalizeWorldbookBindings([{
    id: 'digest',
    bookName: '书',
    entryComment: '后台世界总索引',
    activation: 'constant',
    content: '{{acu_view::bg_main_digest_v09}}',
  }]);
  await runKeySyncBindings(fixtureDb(), bindings, ['npcs'], {
    ensureWorldbookEntry: async (...args) => { calls.push(args); return { ok: true, skipped: false, reason: 'created' }; },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].constant, true);
  assert.equal(calls[0][1].comment, '[异步]后台世界总索引');
  assert.equal(calls[0][1].keys, undefined);
  assert.equal(calls[0][1].order, 800);
});

test('hitFilter 只保留近楼命中的行', () => {
  const view = {
    id: 'detail',
    rootKey: '人物',
    access: ['macro'],
    sections: [{ key: '列表', query: { from: 'npcs', select: ['name', 'presence'] } }],
    serializer: { format: 'yaml', omitEmpty: true, hitFilter: { field: 'name', floors: 5 } },
  };
  const hit = executeDataView(fixtureDb(), view, {}, { chatText: '今晚去找斯黛拉' });
  assert.equal(hit.data.人物.列表.length, 1);
  assert.equal(hit.data.人物.列表[0].name, '斯黛拉');
  const miss = executeDataView(fixtureDb(), view, {}, { chatText: '今天天气不错' });
  assert.deepEqual(miss.data, {});
  assert.equal(serializeDataView(miss, view.serializer), '');
});

test('chat-scan 基础工具', () => {
  assert.equal(sanitizeChatText('a<update>x</update>b').includes('x'), false);
  assert.deepEqual(filterRowsByHit([{ name: '斯黛拉' }, { name: '路人' }], 'name', '见斯黛拉'), [{ name: '斯黛拉' }]);
});
