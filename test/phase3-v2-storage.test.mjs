import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { createDatabase, createTable, getRow, serializeDatabase, deserializeDatabase } from '../src/store/database.js';
import { applyDbOutputModules, resolveDbRows, writeRows } from '../src/store/db-batch.js';
import { createDbCommitQueue, runDatabaseOutputGroup } from '../src/store/output-sink.js';

function batchModule(table = 'records') {
  return {
    id: `batch_${table}`, enabled: true, source: 'render', sourceUnitId: 'u', placement: 'db_table', conditionMode: 'always',
    dbTarget: {
      table, rowMode: 'batch', rowsFrom: 'records', primaryKeyFrom: 'id',
      values: [{ column: 'score', from: 'score' }, { column: 'active', from: 'active' }, { column: 'meta', from: 'meta' }, { column: 'tags', from: 'tags' }],
      writeStrategy: 'overwrite',
    },
  };
}

const idArb = fc.stringMatching(/^[a-z][a-z0-9_]{0,11}$/);
const recordArb = fc.record({
  id: idArb,
  score: fc.integer({ min: -100000, max: 100000 }),
  active: fc.boolean(),
  meta: fc.record({ rank: fc.integer({ min: 0, max: 999 }), note: fc.string({ maxLength: 24 }) }),
  tags: fc.array(fc.string({ maxLength: 12 }), { maxLength: 6 }),
});

test('V2 属性：任意唯一对象数组可批量映射、结构化往返且重复执行幂等', () => {
  fc.assert(fc.property(
    fc.uniqueArray(recordArb, { selector: item => item.id, maxLength: 30 }),
    records => {
      const module = batchModule();
      const resolved = resolveDbRows(module, { records });
      assert.equal(resolved.ok, true, JSON.stringify(resolved.errors));
      const schemaDb = createTable(createDatabase(), { name: 'records', primaryKey: 'id', columns: [
        { name: 'id', type: 'string' }, { name: 'score', type: 'number' }, { name: 'active', type: 'boolean' },
        { name: 'meta', type: 'object' }, { name: 'tags', type: 'array' },
      ] });
      const first = writeRows(schemaDb, resolved.table, resolved.rows, resolved.strategy);
      assert.equal(first.ok, true);
      const roundTripped = deserializeDatabase(serializeDatabase(first.database));
      for (const record of records) {
        const row = getRow(roundTripped, 'records', record.id);
        assert.deepEqual(row, JSON.parse(JSON.stringify(record)));
      }
      const second = applyDbOutputModules(roundTripped, [module], { u: { records } });
      assert.equal(second.ok, true, JSON.stringify(second.errors));
      assert.equal(serializeDatabase(second.database), serializeDatabase(roundTripped));
    },
  ), { numRuns: 120 });
});

test('V2 属性：任意重复主键都会阻断整批，输入数据库保持不变', () => {
  fc.assert(fc.property(recordArb, fc.integer(), (record, seed) => {
    const before = writeRows(createDatabase(), 'existing', [{ primaryKey: 'seed', values: { value: seed } }]).database;
    const duplicate = { ...record, score: record.score + 1 };
    const result = applyDbOutputModules(before, [batchModule()], { u: { records: [record, duplicate] } });
    assert.equal(result.ok, false);
    assert.equal(serializeDatabase(result.database), serializeDatabase(before));
    assert.equal(result.database.tables.records, undefined);
  }), { numRuns: 100 });
});

test('V2 属性：并发提交逐次物理持久化且不丢行', async () => {
  await fc.assert(fc.asyncProperty(
    fc.uniqueArray(fc.record({ id: idArb, value: fc.integer() }), { selector: item => item.id, minLength: 1, maxLength: 16 }),
    async records => {
      let memory = createDatabase();
      let saves = 0;
      const enqueueDbCommit = createDbCommitQueue();
      const single = {
        id: 'single', enabled: true, source: 'render', sourceUnitId: 'u', placement: 'db_table', conditionMode: 'always',
        dbTarget: { table: 'rows', rowMode: 'single', rowsFrom: '', primaryKeyFrom: 'id', values: [{ column: 'value', from: 'value' }], writeStrategy: 'overwrite' },
      };
      await Promise.all(records.map((record, index) => runDatabaseOutputGroup([single], {
        enqueueDbCommit,
        readFields: () => record,
        getDatabase: () => memory,
        setDatabase: db => { memory = db; },
        saveDatabase: async (_book, db) => {
          await new Promise(resolve => setTimeout(resolve, index % 3));
          assert.ok(db.tables.rows);
          saves += 1;
          return true;
        },
        dbBookName: 'Book',
      })));
      assert.equal(saves, records.length);
      for (const record of records) assert.equal(getRow(memory, 'rows', record.id).value, record.value);
      assert.equal(Object.keys(memory.tables.rows.rows).length, records.length);
    },
  ), { numRuns: 40 });
});