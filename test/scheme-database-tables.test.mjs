import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getNodeTestApi } from '../src/test-api.js';
import { applyTableDefinitions, createDatabase, getRow } from '../src/store/database.js';
import { writeRows } from '../src/store/db-batch.js';
import { applyEntityPatches } from '../src/runtime/entity-patch.js';

const api = getNodeTestApi();

const SAMPLE_SCHEME = {
  id: 'sample_tables',
  name: '表声明样例',
  units: [{
    id: 'tick',
    name: '推进',
    enabled: true,
    trigger: { type: 'order', keyword: '推进' },
    impl: {
      type: 'sub',
      sub: {
        apiId: '',
        presetName: '推进',
        responseMode: 'json_patch',
        format: {
          fields: [
            { key: 'world', type: 'object', properties: [{ key: 'scope', type: 'string' }, { key: 'world_time', type: 'string' }] },
            { key: 'npcs', type: 'array', items: { type: 'object', properties: [{ key: 'name', type: 'string' }] } },
          ],
        },
      },
    },
    inputs: { worldbookEntries: [], databaseQueries: [] },
  }],
  presets: {
    推进: {
      promptStructureVersion: 2,
      head: { role: 'system', content: '整理本轮可见事实。' },
      modules: [{ id: '__body__', name: '待处理内容', enabled: true, kind: 'body', role: 'user', content: '', inputLabel: '待处理内容' }],
      formatPrompt: { role: 'system', content: '只输出约定字段。' },
      tail: { role: 'assistant', content: '开始。' },
    },
  },
  database: {
    tables: [
      { name: 'bg_world_meta', primaryKey: 'scope', persistLevel: 'chat', columns: [{ name: 'scope', type: 'string' }, { name: 'world_time', type: 'string' }] },
      { name: 'bg_fixed_npc_state', primaryKey: 'name', persistLevel: 'chat', columns: [{ name: 'name', type: 'string' }] },
    ],
  },
  dataWrites: [],
  dataViews: [],
  review: { enabled: false, outputs: [] },
  regexes: [],
};

test('导入方案保留 database.tables，不把空表写进库快照', () => {
  api.setTestConfig({});
  const id = api.importScheme(SAMPLE_SCHEME, { activate: true });
  const scheme = api.getScheme();
  assert.equal(scheme.id, id);
  assert.ok(scheme.database && Array.isArray(scheme.database.tables));
  const names = scheme.database.tables.map(item => item.name);
  assert.ok(names.includes('bg_world_meta'));
  assert.ok(names.includes('bg_fixed_npc_state'));
  const exported = JSON.parse(api.exportScheme());
  assert.ok(exported.database.tables.some(item => item.name === 'bg_world_meta'));
});

test('旧方案没有 database 时，从 patchTables 和字段树推导表声明', () => {
  api.setTestConfig({});
  const raw = structuredClone(SAMPLE_SCHEME);
  delete raw.database;
  raw.dataWrites = [{
    id: 'patch_world',
    name: '补丁写入',
    enabled: true,
    sourceUnitId: 'tick',
    source: 'render',
    placement: 'db_table',
    dbTarget: {
      table: 'bg_world_meta',
      rowMode: 'patch',
      patchTables: {
        world: { table: 'bg_world_meta', primaryKey: 'scope' },
        npcs: { table: 'bg_fixed_npc_state', primaryKey: 'name' },
      },
    },
  }];
  const normalized = api.normalizeSchemeObject(raw);
  assert.ok(normalized.database.tables.length >= 2);
  assert.equal(normalized.database.tables.find(item => item.name === 'bg_fixed_npc_state').primaryKey, 'name');
  assert.equal(normalized.database.tables.find(item => item.name === 'bg_fixed_npc_state').persistLevel, 'chat');
});

test('第一次写入才按方案表定义建表，未写入的表不会出现', () => {
  const defs = [
    { name: 'bg_world_meta', primaryKey: 'scope', columns: [{ name: 'scope', type: 'string' }, { name: 'world_time', type: 'string' }] },
    { name: 'bg_faction_state', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }, { name: 'status', type: 'string' }] },
  ];
  const written = writeRows(createDatabase(), 'bg_world_meta', [
    { primaryKey: 'current', values: { world_time: '霜月13日 晨' } },
  ], 'overwrite', defs);
  assert.equal(written.ok, true);
  assert.equal(written.database.tables.bg_world_meta.primaryKey, 'scope');
  assert.equal(getRow(written.database, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
  assert.equal(written.database.tables.bg_faction_state, undefined);
});

test('补丁写入只为被改到的表套用方案结构', () => {
  const defs = api.getSchemeTableDefinitions(SAMPLE_SCHEME);
  const applied = applyEntityPatches(createDatabase(), [
    { op: 'add', path: '/world/current', value: { world_time: '霜月13日 晨' } },
  ], {
    tables: { world: { table: 'bg_world_meta', primaryKey: 'scope', allowAdd: true } },
    tableDefinitions: defs,
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.database.tables.bg_world_meta.primaryKey, 'scope');
  assert.equal(getRow(applied.database, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
  assert.equal(applied.database.tables.bg_faction_state, undefined);
});

test('面板用的叠加视图能看见方案表，但不改原库', () => {
  const live = createDatabase();
  const defs = [
    { name: 'bg_region_state', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }, { name: 'updated_at', type: 'string' }] },
  ];
  const view = applyTableDefinitions(live, defs);
  assert.ok(view.tables.bg_region_state);
  assert.equal(live.tables.bg_region_state, undefined);
});
