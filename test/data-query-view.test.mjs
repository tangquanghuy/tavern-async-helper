import test from 'node:test';
import assert from 'node:assert/strict';
import { getNodeTestApi } from '../src/test-api.js';

const api = getNodeTestApi();
const { db } = api.store;
const data = api.store.data;

function fixtureDb() {
  let value = db.createDatabase();
  value = db.createTable(value, { name: 'npcs', primaryKey: 'id', columns: [
    { name: 'id', type: 'string' }, { name: 'name', type: 'string' }, { name: 'location', type: 'string' },
    { name: 'score', type: 'number' }, { name: 'tags', type: 'array' },
  ] });
  value = db.writeRow(value, 'npcs', 'anna', { id: 'anna', name: '安娜', location: '旧港口', score: 8, tags: ['调查', '港口'] });
  value = db.writeRow(value, 'npcs', 'bob', { id: 'bob', name: '鲍勃', location: '城北', score: 3, tags: ['生活'] });
  return value;
}

test('AcuData 查询 DSL 支持组合条件、投影、排序和分页', () => {
  const result = data.queryDatabase(fixtureDb(), {
    from: 'npcs',
    where: { and: [
      { field: 'score', op: 'gte', value: 5 },
      { field: 'tags', op: 'contains', value: '港口' },
    ] },
    select: ['id', 'name', 'score'], orderBy: [{ field: 'score', direction: 'desc' }], limit: 1,
  }, { revision: 7 });
  assert.deepEqual(result.rows, [{ id: 'anna', name: '安娜', score: 8 }]);
  assert.equal(result.total, 1);
  assert.equal(result.revision, 7);
});

test('命名视图组合查询并确定性输出 YAML', () => {
  const view = {
    id: 'foreground', rootKey: '后台资料', access: ['macro'],
    sections: [{ key: '相关人物', query: { from: 'npcs', where: { field: 'location', op: 'eq', value: { $param: 'location' } }, select: ['id', 'name', 'location'] }, fieldAliases: { id: '人物ID', name: '姓名', location: '地点' } }],
    serializer: { format: 'yaml', omitEmpty: true },
  };
  const result = data.executeDataView(fixtureDb(), view, { location: '旧港口' }, { revision: 2 });
  const yaml = data.serializeDataView(result, view.serializer);
  assert.match(yaml, /后台资料:/);
  assert.match(yaml, /人物ID: anna/);
  assert.doesNotMatch(yaml, /revision|viewId|total/);
});

test('AcuData 公共 API 可查询视图并按表变化订阅', async () => {
  let current = fixtureDb();
  let revision = 1;
  const view = { id: 'all_npcs', query: { from: 'npcs', select: ['id', 'name'] }, rootKey: '人物' };
  const service = data.createAcuDataApi({ getDatabase: () => current, getViews: () => [view], getRevision: () => revision });
  const first = await service.queryView('all_npcs');
  assert.equal(first.total, 2);
  let changes = 0;
  const off = service.subscribe({ tables: ['npcs'] }, () => { changes++; });
  service._notify({ tables: [{ table: 'other' }] });
  service._notify({ tables: [{ table: 'npcs' }] });
  off();
  assert.equal(changes, 1);
});

test('AcuData 未注入写入时保持只读', async () => {
  const service = data.createAcuDataApi({ getDatabase: fixtureDb, getViews: () => [] });
  const result = await service.deleteRow('npcs', 'anna');
  assert.equal(result.ok, false);
  assert.match(String(result.error || ''), /read-only/);
});

test('AcuData applyPatches 可写行、删行并通知订阅方', async () => {
  let current = fixtureDb();
  let revision = 1;
  const service = data.createAcuDataApi({
    getDatabase: () => current,
    getViews: () => [],
    getRevision: () => revision,
    applyPatches: async (patches) => {
      for (const patch of patches) {
        if (patch.op === 'delete') current = db.deleteRow(current, patch.table, patch.primaryKey);
        else current = db.writeRow(current, patch.table, patch.primaryKey, patch.values || {});
      }
      revision += 1;
      service._notify({ tables: ['npcs'] });
      return { ok: true, persisted: true };
    },
  });
  let hits = 0;
  const off = service.subscribe({ tables: ['npcs'] }, () => { hits++; });
  const written = await service.writeRow('npcs', 'cara', { id: 'cara', name: '卡拉', location: '旧港口' });
  assert.equal(written.ok, true);
  const patched = await service.applyPatches([
    { op: 'write', table: 'npcs', primaryKey: 'cara', values: { id: 'cara', name: '卡拉', location: '城北' } },
    { op: 'delete', table: 'npcs', primaryKey: 'bob' },
  ]);
  assert.equal(patched.ok, true);
  const cara = await service.get('npcs', 'cara');
  assert.equal(cara.location, '城北');
  assert.equal(await service.get('npcs', 'bob'), undefined);
  off();
  assert.equal(hits, 2);
});

test('数据宏读取视图、字段、整包字段和自然语言内容', () => {
  const viewResult = { viewId: 'v', revision: 1, total: 1, data: { 人物: [{ 姓名: '安娜' }] } };
  const handlers = data.createMacroHandlers({
    renderView: (id, params, options) => id === 'v' ? data.serializeDataView(viewResult, { format: options.format }) : '',
    getUnitState: id => id === 'u' ? { fields: { score: 8, nested: { ok: true } }, contentText: '自然语言结果' } : null,
  });
  assert.match(handlers.acu_view('v::format=yaml'), /安娜/);
  assert.equal(handlers.acu_field('u.score'), '8');
  assert.match(handlers.acu_unit('u::format=yaml'), /score: 8/);
  assert.equal(handlers.acu_content('u'), '自然语言结果');
});

test('expandAcuMacroText 不依赖酒馆宏引擎即可展开 :: 参数', () => {
  const handlers = data.createMacroHandlers({
    renderView: (id, params) => id === 'v' ? `VIEW:${id}:${params.location || ''}` : '',
    getUnitState: id => id === 'u' ? { fields: { a: 1 }, contentText: '正文' } : null,
  });
  const text = '前{{acu_view::v::location=旧港口}}中{{acu_content::u}}后{{user}}';
  const out = data.expandAcuMacroText(text, handlers);
  assert.equal(out, '前VIEW:v:旧港口中正文后{{user}}');
  const payload = { prompt: 'X{{acu_view::v}}Y', chat: [{ role: 'system', content: '{{acu_content::u}}' }] };
  data.expandAcuMacrosInPromptPayload(payload, handlers);
  assert.equal(payload.prompt, 'XVIEW:v:Y');
  assert.equal(payload.chat[0].content, '正文');
});

test('compact 合并时段/来源/好感并省略默认值，表头行输出', () => {
  const row = {
    start_time: '晚间 18:45',
    end_time: '晚间 19:15',
    source_type: 'npc',
    source_name: '斯黛拉',
    favorability: 55,
    favorability_change: 5,
    related_task: '直播',
    related_event: '',
    status: 'completed',
    type: 'person',
    control: { status: 'controlled', primary_faction: '', contesting_factions: [] },
    schedule: [
      { start_time: 'a', end_time: 'b', location: '家', action: '吃', status: 'completed', related_task: '', related_event: '', result: '干' },
      { start_time: 'c', end_time: 'd', location: '台', action: '播', status: 'completed', related_task: '直播', related_event: '', result: '开' },
    ],
  };
  const shaped = data.compactValue(row, data.normalizeCompact(true));
  assert.equal(shaped.span, '晚间 18:45-晚间 19:15');
  assert.equal(shaped.source, 'npc/斯黛拉');
  assert.equal(shaped.fav, '55/+5');
  assert.equal(shaped.related, '直播');
  assert.equal(shaped.control, 'controlled');
  assert.equal(shaped.status, undefined);
  assert.equal(shaped.type, undefined);
  assert.equal(shaped.schedule[0].span, 'a-b');
  assert.equal(shaped.schedule[0].status, undefined);

  let value = db.createDatabase();
  value = db.createTable(value, { name: 'changes', primaryKey: 'id', columns: [
    { name: 'id', type: 'string' }, { name: 'time', type: 'string' }, { name: 'kind', type: 'string' },
    { name: 'source_type', type: 'string' }, { name: 'source_name', type: 'string' }, { name: 'summary', type: 'string' },
  ] });
  value = db.writeRow(value, 'changes', '1', { id: '1', time: '晚间', kind: 'task', source_type: 'npc', source_name: '斯黛拉', summary: '重置' });
  value = db.writeRow(value, 'changes', '2', { id: '2', time: '晚间', kind: 'effect', source_type: 'npc', source_name: '斯黛拉', summary: '感谢' });
  const view = {
    id: 'c', rootKey: 'world', access: ['macro'],
    sections: [{ key: 'changes', query: { from: 'changes', select: ['time', 'kind', 'source_type', 'source_name', 'summary'] } }],
    serializer: { format: 'yaml', omitEmpty: true, compact: true },
  };
  const result = data.executeDataView(value, view, {}, { revision: 1 });
  const text = data.serializeDataView(result, view.serializer);
  assert.match(text, /<time\|kind\|source\|summary>/);
  assert.match(text, /npc\/斯黛拉/);
  assert.doesNotMatch(text, /source_type|source_name/);
});

test('旧输出中的数据库/世界书写入规则迁移到 dataWrites', () => {
  api.setTestConfig({
    units: [{ id: 'u', name: 'u', enabled: true, trigger: { type: 'auto' }, impl: { type: 'inline', inline: { fields: [{ name: 'id', content: '1' }] } }, inputs: { worldbookEntries: [], databaseQueries: [] } }],
    review: { enabled: true, outputs: [
      { id: 'chat', enabled: true, sourceUnitId: 'u', source: 'render', placement: 'user_after', template: '{{id}}' },
      { id: 'db', enabled: true, sourceUnitId: 'u', source: 'render', placement: 'db_table', dbTarget: { table: 't', primaryKeyFrom: 'id', values: [] } },
    ] }, dataWrites: [], dataViews: [],
  });
  assert.equal(api.getDataWrites().length, 1);
  assert.equal(api.getTestConfig().review.outputs.length, 1);
});
