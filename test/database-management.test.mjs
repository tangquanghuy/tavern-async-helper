import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyTableDefinitions, createDatabase, createTable, writeRow, getRow } from '../src/store/database.js';
import {
  applyTableSchemaChange, createTableOperation, databaseEditorHtml, databasePersistenceInfo,
  deleteRowOperation, planTableSchemaChange, previewDbOutputWrite,
} from '../src/panel/database-editor.js';

test('建表操作支持 object/array 列与主键', () => {
  const result = createTableOperation(createDatabase(), { name: 'records', primaryKey: 'id', columns: [{ name: 'id', type: 'string' }, { name: 'meta', type: 'object' }, { name: 'tags', type: 'array' }] });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.equal(result.database.tables.records.primaryKey, 'id');
  assert.equal(result.database.tables.records.columns[1].type, 'object');
});

test('改列类型和改主键先生成冲突预览', () => {
  let db = createTable(createDatabase(), { name: 't', primaryKey: 'id', columns: [{ name: 'id', type: 'string' }, { name: 'score', type: 'number' }] });
  db = writeRow(db, 't', 'a', { score: 1 });
  const badType = planTableSchemaChange(db, 't', { name: 't', primaryKey: 'id', columns: [{ name: 'id', type: 'string' }, { name: 'score', type: 'boolean' }] });
  assert.equal(badType.ok, false);
  assert.ok(badType.errors.some(item => /不符合 boolean/.test(item)));
  const badPk = planTableSchemaChange(db, 't', { name: 't', primaryKey: 'score', columns: [{ name: 'id', type: 'string' }, { name: 'score', type: 'number' }] });
  assert.equal(badPk.ok, true);
  const applied = applyTableSchemaChange(db, badPk);
  assert.equal(applied.ok, true);
  assert.equal(applied.database.tables.t.primaryKey, 'score');
});

test('删除有数据的列产生警告，应用后按新列投影行', () => {
  let db = createTable(createDatabase(), { name: 't', primaryKey: 'id', columns: [{ name: 'id', type: 'string' }, { name: 'note', type: 'string' }] });
  db = writeRow(db, 't', 'a', { note: 'x' });
  const plan = planTableSchemaChange(db, 't', { name: 't', primaryKey: 'id', columns: [{ name: 'id', type: 'string' }] });
  assert.equal(plan.ok, true);
  assert.ok(plan.warnings.some(item => /删除列 note/.test(item)));
  const applied = applyTableSchemaChange(db, plan);
  assert.equal(getRow(applied.database, 't', 'a').note, undefined);
});

test('查看/删除行返回明确结果且不就地修改原数据库', () => {
  let db = createTable(createDatabase(), { name: 't', primaryKey: 'id', columns: [{ name: 'id', type: 'string' }] });
  db = writeRow(db, 't', 'a', {});
  const result = deleteRowOperation(db, 't', 'a');
  assert.equal(result.ok, true);
  assert.ok(getRow(db, 't', 'a'));
  assert.equal(getRow(result.database, 't', 'a'), undefined);
  assert.equal(deleteRowOperation(db, 't', 'missing').ok, false);
});

test('持久化说明只认角色卡主世界书，不跟条目页勾选走', () => {
  assert.deepEqual(databasePersistenceInfo({ primaryBook: 'Primary', chatId: 'chatA' }), {
    bookName: 'Primary',
    source: 'character_primary',
    internalEntry: '__acu_field_db__',
    editableInternalEntry: false,
    chatField: '__acu_field_db__',
    chatId: 'chatA',
    chatReady: true,
  });
  assert.equal(databasePersistenceInfo({ selectedBook: 'LoreView', primaryBook: 'Primary' }).bookName, 'Primary');
  assert.equal(databasePersistenceInfo({}).source, 'unresolved');
});

test('db_table dry-run 复用原子映射且不改输入数据库', () => {
  const db = createDatabase();
  const module = { id: 'd', enabled: true, source: 'render', sourceUnitId: 'u', placement: 'db_table', dbTarget: { table: 'rows', rowMode: 'batch', rowsFrom: 'records', primaryKeyFrom: 'id', values: [{ column: 'value', from: 'value' }], writeStrategy: 'overwrite' } };
  const preview = previewDbOutputWrite(db, [module], { u: { records: [{ id: 'a', value: 1 }, { id: 'b', value: 2 }] } });
  assert.equal(preview.ok, true);
  assert.equal(preview.dryRun, true);
  assert.deepEqual(preview.changedTables, [{ moduleId: 'd', table: 'rows', rowCount: 2 }]);
  assert.equal(db.tables.rows, undefined);
});

test('数据库编辑器 HTML 提供建表、结构修改与内部条目只读说明', () => {
  const html = databaseEditorHtml(createDatabase(), databasePersistenceInfo({ primaryBook: 'Book' }));
  assert.match(html, /data-db-create/);
  assert.match(html, /dbCreateTable/);
  assert.doesNotMatch(html, /__acu_field_db__|Tier 2/);
  assert.match(html, /数据保存位置/);
  assert.match(html, /当前还没有数据表/);
  assert.match(html, /data-db-column/);
  assert.match(html, /dbAddColumn/);
  assert.match(html, /data-db-create-columns hidden/);
});


test('database editor reuses the visual column builder for schema edits', () => {
  const db = createTable(createDatabase(), {
    name: 'events', primaryKey: 'id',
    columns: [{ name: 'id', type: 'string' }, { name: 'score', type: 'number' }],
  });
  const html = databaseEditorHtml(db, databasePersistenceInfo({ primaryBook: 'Book' }), {
    selectedTable: 'events', createOpen: true, tableDefinition: db.tables.events,
  });
  assert.match(html, /修改表结构/);
  assert.doesNotMatch(html, /EDIT TABLE|NEW TABLE/);
  assert.match(html, /data-db-editing-table value="events"/);
  assert.match(html, /data-db-create-name value="events"[^>]*readonly/);
  assert.match(html, /value="score"/);
  assert.match(html, /dbCreateTable/);
});

test('方案表定义只补缺表和缺列，不改已有行', () => {
  let db = createTable(createDatabase(), { name: 'bg_world_meta', primaryKey: 'scope', columns: [{ name: 'scope', type: 'string' }] });
  db = writeRow(db, 'bg_world_meta', 'current', { world_time: '霜月12日 夜' });
  const next = applyTableDefinitions(db, [
    { name: 'bg_world_meta', primaryKey: 'scope', columns: [{ name: 'scope', type: 'string' }, { name: 'world_time', type: 'string' }] },
    { name: 'bg_faction_state', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }, { name: 'status', type: 'string' }] },
  ]);
  assert.equal(getRow(next, 'bg_world_meta', 'current').world_time, '霜月12日 夜');
  assert.ok(next.tables.bg_world_meta.columns.some(col => col.name === 'world_time'));
  assert.equal(next.tables.bg_faction_state.primaryKey, 'name');
  assert.equal(Object.keys(next.tables.bg_faction_state.rows).length, 0);
  assert.equal(db.tables.bg_faction_state, undefined);
});
