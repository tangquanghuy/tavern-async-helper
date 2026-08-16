import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createDatabase, createTable, getRow, serializeDatabase, deserializeDatabase,
} from '../src/store/database.js';
import {
  applyDbOutputModules, executeDatabaseQueries, getPath, resolveDbRows, writeRows,
} from '../src/store/db-batch.js';
import { createDbCommitQueue, runDatabaseOutputGroup } from '../src/store/output-sink.js';

function batchModule(overrides = {}) {
  return {
    id: 'batch', enabled: true, source: 'render', sourceUnitId: 'u', placement: 'db_table', conditionMode: 'always',
    dbTarget: {
      table: 'records', rowMode: 'batch', rowsFrom: 'records', primaryKeyFrom: 'id',
      values: [
        { column: 'meta', from: 'meta' },
        { column: 'tags', from: 'tags' },
      ],
      writeStrategy: 'overwrite',
    },
    ...overrides,
  };
}

test('数据库 object/array 列序列化往返保持结构', () => {
  let db = createTable(createDatabase(), {
    name: 'records', primaryKey: 'id',
    columns: [{ name: 'id', type: 'string' }, { name: 'meta', type: 'object' }, { name: 'tags', type: 'array' }],
  });
  const written = writeRows(db, 'records', [{ primaryKey: 'a', values: { meta: { score: 2 }, tags: ['x', 'y'] } }]);
  assert.equal(written.ok, true);
  db = deserializeDatabase(serializeDatabase(written.database));
  assert.deepEqual(getRow(db, 'records', 'a').meta, { score: 2 });
  assert.deepEqual(getRow(db, 'records', 'a').tags, ['x', 'y']);
  assert.equal(db.tables.records.columns.find(c => c.name === 'meta').type, 'object');
});

test('安全路径支持嵌套读取并阻断原型路径', () => {
  const source = { record: { meta: { score: 3 } } };
  assert.equal(getPath(source, 'record.meta.score'), 3);
  assert.equal(getPath(source, '__proto__.polluted'), undefined);
  assert.equal(getPath(source, 'record.constructor.name'), undefined);
});

test('对象数组按 batch 映射成多行', () => {
  const fields = { records: [
    { id: 'a', meta: { score: 1 }, tags: ['x'] },
    { id: 'b', meta: { score: 2 }, tags: ['y'] },
  ] };
  const resolved = resolveDbRows(batchModule(), fields);
  assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
  assert.equal(resolved.rows.length, 2);
  const result = writeRows(createDatabase(), resolved.table, resolved.rows, resolved.strategy);
  assert.equal(result.ok, true);
  assert.deepEqual(getRow(result.database, 'records', 'b').meta, { score: 2 });
});

test('batch 在重复主键、非法元素或缺少映射值时整体失败', () => {
  const cases = [
    { records: [{ id: 'a', meta: {}, tags: [] }, { id: 'a', meta: {}, tags: [] }] },
    { records: [{ id: 'a', meta: {}, tags: [] }, 'bad'] },
    { records: [{ id: 'a', meta: {} }] },
  ];
  for (const fields of cases) {
    const result = resolveDbRows(batchModule(), fields);
    assert.equal(result.ok, false);
    assert.deepEqual(result.rows, []);
  }
});

test('同单元多个 db_table 输出先全量验证，失败时多表均不改', () => {
  const original = createDatabase();
  const good = batchModule({ id: 'good', dbTarget: { ...batchModule().dbTarget, table: 'table_a' } });
  const bad = batchModule({ id: 'bad', dbTarget: { ...batchModule().dbTarget, table: 'table_b', primaryKeyFrom: 'missing' } });
  const fields = { u: { records: [{ id: 'a', meta: { score: 1 }, tags: [] }] } };
  const result = applyDbOutputModules(original, [good, bad], fields);
  assert.equal(result.ok, false);
  assert.deepEqual(JSON.parse(serializeDatabase(result.database)), JSON.parse(serializeDatabase(original)));
  assert.equal(result.database.tables.table_a, undefined);
  assert.equal(result.database.tables.table_b, undefined);
});

test('多个数据库输出成功时只持久化一次，落盘失败不更新内存', async () => {
  const moduleA = batchModule({ id: 'a', dbTarget: { ...batchModule().dbTarget, table: 'a' } });
  const moduleB = batchModule({ id: 'b', dbTarget: { ...batchModule().dbTarget, table: 'b' } });
  const fields = { records: [{ id: 'one', meta: { n: 1 }, tags: [] }] };
  let memory = createDatabase();
  let saves = 0;
  const env = {
    readFields: () => fields,
    getDatabase: () => memory,
    setDatabase: db => { memory = db; },
    saveDatabase: async () => { saves += 1; return true; },
    dbBookName: 'Book',
  };
  const ok = await runDatabaseOutputGroup([moduleA, moduleB], env);
  assert.equal(ok.ok, true);
  assert.equal(saves, 1);
  assert.ok(memory.tables.a && memory.tables.b);

  const before = serializeDatabase(memory);
  const failed = await runDatabaseOutputGroup([batchModule({ id: 'c', dbTarget: { ...batchModule().dbTarget, table: 'c' } })], {
    ...env,
    getDatabase: () => memory,
    saveDatabase: async () => false,
  });
  assert.equal(failed.ok, false);
  assert.equal(serializeDatabase(memory), before);
  assert.equal(memory.tables.c, undefined);
});

test('提交队列串行化并发 load-modify-save，不丢失另一单元写入', async () => {
  let memory = createDatabase();
  let saves = 0;
  const enqueueDbCommit = createDbCommitQueue();
  const makeEnv = fields => ({
    enqueueDbCommit,
    readFields: () => fields,
    getDatabase: () => memory,
    setDatabase: db => { memory = db; },
    saveDatabase: async (_book, db) => {
      await new Promise(resolve => setTimeout(resolve, 2));
      saves += 1;
      assert.ok(db);
      return true;
    },
    dbBookName: 'Book',
  });
  const single = {
    id: 'single', enabled: true, source: 'render', sourceUnitId: 'u', placement: 'db_table',
    dbTarget: { table: 'rows', rowMode: 'single', rowsFrom: '', primaryKeyFrom: 'id', values: [{ column: 'value', from: 'value' }], writeStrategy: 'overwrite' },
  };
  await Promise.all([
    runDatabaseOutputGroup([single], makeEnv({ id: 'a', value: 1 })),
    runDatabaseOutputGroup([single], makeEnv({ id: 'b', value: 2 })),
  ]);
  assert.equal(saves, 2);
  assert.equal(getRow(memory, 'rows', 'a').value, 1);
  assert.equal(getRow(memory, 'rows', 'b').value, 2);
});

test('databaseQueries 支持 all/get/where、投影与 limit', () => {
  let db = writeRows(createDatabase(), 'events', [
    { primaryKey: 'a', values: { type: 'x', score: 1 } },
    { primaryKey: 'b', values: { type: 'x', score: 2 } },
    { primaryKey: 'c', values: { type: 'y', score: 3 } },
  ]).database;
  const results = executeDatabaseQueries(db, [
    { table: 'events', op: 'all', label: 'all', projection: ['score'], limit: 2 },
    { table: 'events', op: 'get', label: 'one', primaryKey: 'c' },
    { table: 'events', op: 'where', label: 'x', where: { type: 'x' }, projection: ['type', 'score'] },
  ]);
  assert.deepEqual(results[0].rows, [{ score: 1 }, { score: 2 }]);
  assert.equal(results[1].rows[0].score, 3);
  assert.equal(results[2].rows.length, 2);
});
