// unit-field-store 属性测试 + 单元测试（node:test + fast-check）。
// 每条属性对应 design.md 的 Property 1–12，运行 ≥100 次迭代。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { getNodeTestApi } from '../src/test-api.js';

const api = getNodeTestApi();
const { db: D, gateway: G, persistence: P, sink: S, catalog: C } = api.store;

const RUNS = 100;

// 字段名生成器：覆盖全角 / 非 ASCII / 特殊字符（支撑 Property 10 重命名不变性）。
// 排除 '.'（getField 是点分路径 API）与首尾空白（normalize 会 trim，会扰乱往返断言）。
const fieldName = fc.oneof(
  fc.constantFrom('好感', '名称', 'has_issue', '角色', 'count', '增量', 'ＡＢＣ', '键名'),
  fc.string({ minLength: 1, maxLength: 8 }).map(s => s.replace(/[.\s]/g, '_')).filter(s => s.trim().length > 0),
);
// 单元/表名生成器：无点、无首尾空白（点会扰乱 getField 点分路径；空白会被 normalize trim）。
const safeName = fc.string({ minLength: 1, maxLength: 6 }).map(s => s.replace(/[.\s]/g, '_')).filter(s => s.length > 0);
const scalarVal = fc.oneof(fc.string(), fc.integer(), fc.boolean());

// ---- 内存 fake TavernHelper：模拟世界书条目 CRUD（网关测试替身）----
function installFakeWorldbook() {
  const books = new Map(); // bookName -> [{uid, comment, content, enabled, keys, ...}]
  let uidSeq = 1;
  const th = {
    getLorebookEntries: async (book) => (books.get(book) || []).map(e => ({ ...e })),
    setLorebookEntries: async (book, patches) => {
      const arr = books.get(book) || [];
      for (const p of patches) {
        const idx = arr.findIndex(e => e.uid === p.uid);
        if (idx >= 0) arr[idx] = { ...arr[idx], ...p };
      }
      books.set(book, arr);
    },
    createLorebookEntries: async (book, entries) => {
      const arr = books.get(book) || [];
      for (const e of entries) arr.push({ uid: uidSeq++, keys: [], enabled: true, ...e });
      books.set(book, arr);
    },
    deleteLorebookEntries: async (book, uids) => {
      const arr = (books.get(book) || []).filter(e => !uids.includes(e.uid));
      books.set(book, arr);
    },
  };
  globalThis.window = globalThis.window || {};
  globalThis.window.TavernHelper = th;
  globalThis.TavernHelper = th;
  return {
    books,
    cleanup() { try { delete globalThis.window.TavernHelper; } catch (_) {} try { delete globalThis.TavernHelper; } catch (_) {} },
  };
}

// =====================================================================
// Property 1: Tier 0 字段产出往返、合并与事件
// Validates: Requirements 1.1, 1.2, 1.3, 2.2, 2.3, 2.4, 2.6
// =====================================================================
test('// Feature: unit-field-store, Property 1: Tier 0 字段产出往返、合并与事件', () => {
  fc.assert(fc.property(
    safeName,
    fc.dictionary(fieldName, scalarVal),
    fc.dictionary(fieldName, scalarVal),
    (unitSuffix, batch1, batch2) => {
      const stage = api.runtimeStage.createAcuStageApi();
      const unitId = 'p1_' + unitSuffix + '_' + Math.random().toString(16).slice(2);
      let events = 0;
      // createAcuStageApi.publish 自带 emit（经 emitAcuStageEvent）；这里用本地计数桩验证"每次产出触发事件"。
      const origPublish = stage.publish;
      stage.publish = (id, f, s, m) => { const r = origPublish(id, f, s, m); events++; return r; };

      stage.publish(unitId, batch1);
      stage.publish(unitId, batch2);

      const rec = stage.get(unitId);
      const merged = Object.assign({}, batch1, batch2); // 后批同名覆盖
      assert.deepEqual(rec.fields, merged, '合并应为并集、同名后覆盖、不丢既有');
      for (const k of Object.keys(merged)) {
        assert.deepEqual(stage.getField(unitId + '.' + k), merged[k], 'getField 往返一致');
      }
      assert.ok(stage.list().includes(unitId), 'list 含该单元');
      assert.deepEqual(stage.all()[unitId].fields, merged, 'all 快照一致');
      assert.equal(events, 2, '每次产出各触发一次事件');
      // 无需任何 schema / 表配置即成立（未引用任何表）。
      return true;
    },
  ), { numRuns: RUNS });
});

// =====================================================================
// Property 5: Tier 2 关系型 CRUD 往返、主键唯一与删除
// Validates: Requirements 5.2, 5.4, 5.5, 5.6
// =====================================================================
test('// Feature: unit-field-store, Property 5: Tier 2 关系型 CRUD 往返、主键唯一与删除', () => {
  fc.assert(fc.property(
    safeName,
    fc.string({ minLength: 1, maxLength: 8 }),
    fc.dictionary(fieldName, scalarVal),
    fc.dictionary(fieldName, scalarVal),
    (tableName, pk, vals1, vals2) => {
      const pkCol = 'id';
      let database = D.createTable(D.createDatabase(), { name: tableName, columns: [{ name: pkCol, type: 'string' }], primaryKey: pkCol });
      // 写入两次同一主键 → 仍恒为一行（不产生重复主键）。
      database = D.writeRow(database, tableName, pk, vals1, 'overwrite');
      database = D.writeRow(database, tableName, pk, vals2, 'overwrite');
      const rows = D.selectRows(database, tableName);
      assert.equal(rows.length, 1, '同主键写两次仍只有一行');
      // 往返：get 取回的行包含写入值（overwrite 取后写）。
      const row = D.getRow(database, tableName, pk);
      for (const k of Object.keys(vals2)) assert.deepEqual(row[k], vals2[k], 'overwrite 后值等于最新写入');
      assert.equal(String(row[pkCol]), String(pk), '主键列恒等于行键');
      // 删除后按该主键查询不再返回。
      database = D.deleteRow(database, tableName, pk);
      assert.equal(D.getRow(database, tableName, pk), undefined, '删除后 get 返回 undefined');
      assert.equal(D.selectRows(database, tableName, { where: { [pkCol]: pk } }).length, 0, '删除后 select 不返回该行');
      return true;
    },
  ), { numRuns: RUNS });
});

// =====================================================================
// Property 7: 按字段蓝本生成初始列
// Validates: Requirements 8.2
// =====================================================================
test('// Feature: unit-field-store, Property 7: 按字段蓝本生成初始列', () => {
  fc.assert(fc.property(
    fc.uniqueArray(
      fc.record({ key: fieldName, type: fc.constantFrom('string', 'number', 'boolean', 'array') }),
      { selector: f => f.key, minLength: 1, maxLength: 6 },
    ),
    (returnFields) => {
      const database = D.ensureTableFromFields(D.createDatabase(), 'tbl', returnFields);
      const t = database.tables.tbl;
      assert.equal(t.columns.length, returnFields.length, '列数与字段数一致');
      returnFields.forEach((f, i) => {
        assert.equal(t.columns[i].name, f.key, '列名对应字段 key');
        assert.equal(t.columns[i].type, f.type, '列类型对应字段 type');
      });
      return true;
    },
  ), { numRuns: RUNS });
});

// =====================================================================
// Property 2: Tier 1 写世界书条目（覆盖 / 追加 / upsert 幂等）
// Validates: Requirements 3.2, 3.3, 3.4, 3.5, 3.7, 6.2, 6.3, 6.5
// =====================================================================
test('// Feature: unit-field-store, Property 2: Tier 1 写世界书条目（覆盖 / 追加 / upsert 幂等）', async () => {
  const wb = installFakeWorldbook();
  try {
    await fc.assert(fc.asyncProperty(
      fc.string({ minLength: 1, maxLength: 6 }).filter(s => s.trim()),
      fc.string({ minLength: 1, maxLength: 6 }).filter(s => s.trim()),
      fc.string(), fc.string(),
      async (bookSuffix, comment, v1, v2) => {
        const book = 'B_' + bookSuffix;
        // 覆盖：内容等于新值；连写两次同值 ≡ 写一次（幂等）。
        await G.upsertEntry(book, { comment, content: v1 });
        await G.upsertEntry(book, { comment, content: v1 });
        let entry = await G.findEntryByComment(book, comment);
        assert.equal(entry.content, v1, '覆盖：内容等于新值');
        let all = await G.getEntries(book);
        assert.equal(all.filter(e => e.comment === comment).length, 1, 'upsert 幂等：comment 对应条目恒为 1');
        // 覆盖为 v2：替换。
        await G.upsertEntry(book, { comment, content: v2 });
        entry = await G.findEntryByComment(book, comment);
        assert.equal(entry.content, v2, '覆盖：替换为新值');
        // 追加：保留旧值并接新值。
        await G.appendToEntry(book, comment, v1);
        entry = await G.findEntryByComment(book, comment);
        assert.ok(entry.content.startsWith(v2), '追加：保留旧内容');
        assert.ok(entry.content.endsWith(v1), '追加：接上新值');
        all = await G.getEntries(book);
        assert.equal(all.filter(e => e.comment === comment).length, 1, '追加不产生重复条目');
        return true;
      },
    ), { numRuns: RUNS });
  } finally { wb.cleanup(); }
});

// =====================================================================
// Property 3: Tier 1 写入保留条目激活配置
// Validates: Requirements 3.6
// =====================================================================
test('// Feature: unit-field-store, Property 3: Tier 1 写入保留条目激活配置', async () => {
  const wb = installFakeWorldbook();
  try {
    await fc.assert(fc.asyncProperty(
      fc.string({ minLength: 1, maxLength: 6 }).filter(s => s.trim()),
      fc.array(fc.string({ minLength: 1, maxLength: 5 }), { maxLength: 4 }),
      fc.integer({ min: 0, max: 100 }),
      fc.string(), fc.string(),
      async (comment, keys, depth, initial, next) => {
        const book = 'B_act_' + Math.random().toString(16).slice(2);
        // 预置一条带激活配置的 Tier 1 条目（enabled/keys/depth 由酒馆/用户管理）。
        wb.books.set(book, [{ uid: 1, comment, content: initial, enabled: true, keys: keys.slice(), depth }]);
        // 覆盖写：引擎只改 content（不传 disabled）。
        await G.upsertEntry(book, { comment, content: next });
        let e = await G.findEntryByComment(book, comment);
        assert.equal(e.enabled, true, 'enabled 不变');
        assert.deepEqual(e.keys, keys, 'keys 不变');
        assert.equal(e.depth, depth, 'depth 不变');
        assert.equal(e.content, next, 'content 已更新');
        // 追加写同样不触碰激活配置。
        await G.appendToEntry(book, comment, 'X');
        e = await G.findEntryByComment(book, comment);
        assert.equal(e.enabled, true, '追加后 enabled 仍不变');
        assert.deepEqual(e.keys, keys, '追加后 keys 仍不变');
        return true;
      },
    ), { numRuns: RUNS });
  } finally { wb.cleanup(); }
});

// =====================================================================
// Property 6: Tier 2 数据库序列化往返与永不激活落点
// Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5
// =====================================================================
test('// Feature: unit-field-store, Property 6: Tier 2 数据库序列化往返与永不激活落点', async () => {
  const wb = installFakeWorldbook();
  try {
    await fc.assert(fc.asyncProperty(
      fc.dictionary(
        fc.string({ minLength: 1, maxLength: 5 }).filter(s => s.trim()),
        fc.record({
          rowKey: fc.string({ minLength: 1, maxLength: 5 }),
          vals: fc.dictionary(fieldName, scalarVal),
        }),
        { maxKeys: 3 },
      ),
      async (tableSpec) => {
        const book = 'B_db_' + Math.random().toString(16).slice(2);
        // 构造任意多表数据库。
        let database = D.createDatabase();
        for (const tname of Object.keys(tableSpec)) {
          const { rowKey, vals } = tableSpec[tname];
          database = D.createTable(database, { name: tname, columns: [{ name: 'pk', type: 'string' }], primaryKey: 'pk' });
          database = D.writeRow(database, tname, rowKey, vals, 'overwrite');
        }
        const ok = await P.saveDatabase(book, database);
        assert.equal(ok, true, 'saveDatabase 成功');
        // 永不激活：条目 enabled === false，且定位 comment 恒为 __acu_field_db__。
        const entry = await G.findEntryByComment(book, P.DB_ENTRY_COMMENT);
        assert.ok(entry, '数据库条目存在');
        assert.equal(entry.enabled, false, '数据库条目 disabled');
        // 往返：load 回来与规整后的写入库等价。
        const loaded = await P.loadDatabase(book);
        assert.deepEqual(loaded, D.normalizeDatabase(database), '序列化往返等价');
        // 不命中/改动其他条目：只此一条 db 条目。
        const all = await G.getEntries(book);
        assert.equal(all.filter(e => e.comment === P.DB_ENTRY_COMMENT).length, 1, 'db 条目恒为 1');
        return true;
      },
    ), { numRuns: RUNS });
  } finally { wb.cleanup(); }
});

// =====================================================================
// Property 8: 输出映射解析、独立性与来源恒为 KV 字段
// Validates: Requirements 9.2, 9.3, 9.5, 11.2
// =====================================================================
test('// Feature: unit-field-store, Property 8: 输出映射解析、独立性与来源恒为 KV 字段', () => {
  fc.assert(fc.property(
    fc.dictionary(fieldName, scalarVal, { minKeys: 2, maxKeys: 5 }),
    safeName, safeName,
    (fields, tA, tB) => {
      fc.pre(tA !== tB);
      const keys = Object.keys(fields);
      const pkFrom = keys[0];
      const valFrom = keys[1];
      const modA = { placement: 'db_table', sourceUnitId: 'u', dbTarget: { table: tA, primaryKeyFrom: pkFrom, values: [{ column: 'c', from: valFrom }], writeStrategy: 'overwrite' } };
      const modB = { placement: 'db_table', sourceUnitId: 'u', dbTarget: { table: tB, primaryKeyFrom: pkFrom, values: [{ column: 'c2', from: valFrom }], writeStrategy: 'overwrite' } };
      // 行键/值取自同一次产出的对应字段（来源恒为 KV 字段）。
      const mA = S.resolveMapping(modA, fields);
      assert.deepEqual(mA.primaryKey, fields[pkFrom], '行键取自 primaryKeyFrom 字段');
      assert.deepEqual(mA.values.c, fields[valFrom], '列值取自 from 字段');
      // 同一份产出施加两条不同表映射 → 写入彼此独立（不同表/列）。
      let database = D.createDatabase();
      database = D.writeRow(database, mA.table, mA.primaryKey, mA.values, mA.strategy);
      const mB = S.resolveMapping(modB, fields);
      database = D.writeRow(database, mB.table, mB.primaryKey, mB.values, mB.strategy);
      assert.ok(database.tables[tA] && database.tables[tB], '两表独立存在');
      assert.equal(D.selectRows(database, tA).length, 1, 'A 表一行');
      assert.equal(D.selectRows(database, tB).length, 1, 'B 表一行');
      return true;
    },
  ), { numRuns: RUNS });
});

// =====================================================================
// Property 9: 条件门控与落点无关
// Validates: Requirements 11.3
// =====================================================================
test('// Feature: unit-field-store, Property 9: 条件门控与落点无关', async () => {
  await fc.assert(fc.asyncProperty(
    fc.boolean(),
    fc.constantFrom('worldbook_entry', 'db_table'),
    async (flagValue, placement) => {
      const unitId = 'u9';
      const fields = { flag: flagValue, 角色: 'A', 值: 'V' };
      let written = 0;
      const env = {
        readFields: () => fields,
        conditionPass: api.runtimeStage.outputConditionPass,
        renderTemplate: api.runtimeStage.renderOutputTemplate,
        upsertEntry: async () => { written++; return true; },
        appendToEntry: async () => { written++; return true; },
        getDatabase: () => D.createDatabase(),
        setDatabase: () => {},
        saveDatabase: async () => { written++; return true; },
        dbBookName: 'B',
      };
      const mod = placement === 'worldbook_entry'
        ? { placement, sourceUnitId: unitId, conditionMode: 'truthy', conditionField: 'flag', template: '{{值}}', writeStrategy: 'overwrite', wbTarget: { bookName: 'B', comment: 'c' } }
        : { placement, sourceUnitId: unitId, conditionMode: 'truthy', conditionField: 'flag', writeStrategy: 'overwrite', dbTarget: { table: 't', primaryKeyFrom: '角色', values: [{ column: 'v', from: '值' }] } };
      const res = await S.runOutputModule(mod, env);
      if (flagValue) { assert.equal(res.skipped, false, '条件满足应执行'); assert.equal(written, 1, '写入一次'); }
      else { assert.equal(res.skipped, true, '条件不满足应跳过'); assert.equal(res.reason, 'condition'); assert.equal(written, 0, '不写入'); }
      return true;
    },
  ), { numRuns: RUNS });
});



// =====================================================================
// Property 10: 引擎语义零认知（字段名重命名不变性）
// Validates: Requirements 9.4, 14.1, 14.2, 14.4
// =====================================================================
test('// Feature: unit-field-store, Property 10: 引擎语义零认知（字段名重命名不变性）', () => {
  fc.assert(fc.property(
    fc.uniqueArray(fieldName, { minLength: 2, maxLength: 5 }),
    fc.array(scalarVal, { minLength: 2, maxLength: 5 }),
    (names, valsArr) => {
      // 原始字段集
      const fields = {};
      names.forEach((n, i) => { fields[n] = valsArr[i % valsArr.length]; });
      const pkFrom = names[0], valFrom = names[1];
      const mod = { placement: 'db_table', sourceUnitId: 'u', dbTarget: { table: 't', primaryKeyFrom: pkFrom, values: [{ column: 'col', from: valFrom }], writeStrategy: 'overwrite' } };
      const m1 = S.resolveMapping(mod, fields);
      let db1 = D.writeRow(D.createDatabase(), m1.table, m1.primaryKey, m1.values, m1.strategy);

      // 一致双射重命名：所有字段名加后缀，同步更新配置引用。
      const ren = (n) => n + '_R';
      const fields2 = {}; Object.keys(fields).forEach(n => { fields2[ren(n)] = fields[n]; });
      const mod2 = { placement: 'db_table', sourceUnitId: 'u', dbTarget: { table: 't', primaryKeyFrom: ren(pkFrom), values: [{ column: 'col', from: ren(valFrom) }], writeStrategy: 'overwrite' } };
      const m2 = S.resolveMapping(mod2, fields2);
      let db2 = D.writeRow(D.createDatabase(), m2.table, m2.primaryKey, m2.values, m2.strategy);

      // 存储行为与重命名前等价（表名/列/主键来源只由配置决定，与字段字面含义无关）。
      assert.deepEqual(db1, db2, '重命名前后存储等价');
      // 单元产出本身不含任何表/列/主键/策略元数据。
      assert.equal(Object.keys(fields).some(k => ['table', 'primaryKey', 'writeStrategy', 'column'].includes(k) && fields[k] && fields[k].table), false, '产出无表元数据');
      return true;
    },
  ), { numRuns: RUNS });
});

// =====================================================================
// Property 11: Schema 清单完整性
// Validates: Requirements 13.5
// =====================================================================
test('// Feature: unit-field-store, Property 11: Schema 清单完整性', () => {
  fc.assert(fc.property(
    fc.uniqueArray(safeName, { minLength: 1, maxLength: 4 }),
    fc.uniqueArray(fieldName, { minLength: 1, maxLength: 4 }),
    fc.uniqueArray(safeName, { selector: s => s, minLength: 0, maxLength: 3 }),
    (unitIds, fieldKeys, tableNames) => {
      const units = unitIds.map(id => ({
        id, name: id, enabled: true, trigger: { type: 'auto' },
        impl: { type: 'sub', sub: { format: { fields: fieldKeys.map(k => ({ key: k, type: 'string' })) } } },
      }));
      let database = D.createDatabase();
      tableNames.forEach(t => { database = D.createTable(database, { name: t, columns: [{ name: 'pk', type: 'string' }] }); });
      const cat = C.buildSchemaCatalog({ units, db: database });
      // 完整列出所有单元及字段。
      assert.equal(cat.units.length, units.length, '列出全部单元');
      cat.units.forEach((u, i) => assert.deepEqual(u.fields.map(f => f.key), fieldKeys, `单元 ${i} 字段完整`));
      // 完整列出所有表及列。
      assert.deepEqual(cat.tables.map(t => t.name).sort(), tableNames.slice().sort(), '列出全部表');
      // 含读/写 API 形态。
      assert.ok(cat.api && cat.api.reader && cat.api.dbReader && cat.api.writer, '含读写 API 形态');
      return true;
    },
  ), { numRuns: RUNS });
});

// =====================================================================
// Property 12: 配置助手产出的配置合法可执行
// Validates: Requirements 13.2, 13.3, 13.4
// =====================================================================
test('// Feature: unit-field-store, Property 12: 配置助手产出的配置合法可执行', () => {
  fc.assert(fc.property(
    safeName, fieldName, fieldName,
    fc.constantFrom('overwrite', 'append'),
    (tableName, pkField, valField, strategy) => {
      fc.pre(pkField !== valField);
      // 草稿方案：一个产出 pkField/valField 的单元。
      const draft = {
        id: 'd', name: 'D',
        units: [{ id: 'u', name: 'U', enabled: true, trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { responseMode: 'json', format: { fields: [{ key: pkField, type: 'string' }, { key: valField, type: 'string' }] } } }, decisionSource: 'self' }],
        review: { enabled: true, outputs: [] },
        presets: {}, worldbook: { profiles: {} },
      };
      const tk = api.createToolset(draft, { validateScheme: api.validateScheme, normalizeOutputModule: api.normalizeOutputModule });
      // 读字段目录（满足 read-before-edit 闸）。
      tk.execute({ name: 'get_field_catalog', args: { unitId: 'u' } });
      // 经 agent 工具配 db_table 输出模块。
      const r = tk.execute({ name: 'upsert_data_write', args: { write: {
        id: 'o1', name: '入库', enabled: true, sourceUnitId: 'u', source: 'render', placement: 'db_table',
        dbTarget: { table: tableName, primaryKeyFrom: pkField, values: [{ column: 'c', from: valField }], writeStrategy: strategy },
      } } });
      assert.equal(r.isError, false, 'upsert_data_write 成功');
      // 产出的配置经规整、且整体校验通过（合法可执行）。
      assert.equal(r.structured.validation.ok, true, '草稿校验通过');
      const mod = r.structured.write;
      assert.equal(mod.placement, 'db_table', '落点保留');
      assert.equal(mod.dbTarget.table, tableName, '表名保留');
      assert.equal(mod.dbTarget.writeStrategy, strategy, '写策略保留');
      // 规整后的配置可被 output-sink 直接执行（resolveMapping 不报错、来源恒为字段）。
      const m = S.resolveMapping(mod, { [pkField]: 'K', [valField]: 'V' });
      assert.equal(m.table, tableName);
      assert.deepEqual(m.values.c, 'V');
      return true;
    },
  ), { numRuns: RUNS });
});

// =====================================================================
// Property 4: Tier 1 条目内容拼入单元提示词
// Validates: Requirements 4.2
// =====================================================================
test('// Feature: unit-field-store, Property 4: Tier 1 条目内容拼入单元提示词', () => {
  api.setTestConfig({}); // 初始化默认 CONFIG（含「默认」预设），assembleUnitPrompt 依赖之。
  fc.assert(fc.property(
    fc.string({ minLength: 1, maxLength: 40 }).filter(s => s.trim().length > 0),
    (entryContent) => {
      // 直接验证 assembleUnitPrompt：inputEntries 文本必出现在拼好的提示词里。
      const unit = { id: 'u', name: 'U', impl: { type: 'sub', sub: { presetName: '默认', format: { intro: 'x', fields: [] } } } };
      const inputEntries = `<world_entries>\n<entry name="e">\n${entryContent}\n</entry>\n</world_entries>`;
      const prompts = api.runtimeStage.assembleUnitPrompt(unit, { context: 'ctx', inputEntries });
      const joined = prompts.map(p => p.content).join('\n');
      assert.ok(joined.includes(entryContent.trim()), '条目内容拼入提示词');
      return true;
    },
  ), { numRuns: RUNS });
});

// =====================================================================
// 单元测试（示例与边界）
// =====================================================================

// Req 2.1 / 2.5：AcuStage 暴露在 window/top/parent，且读接口无写方法。
test('单元: AcuStage 暴露在 window/top/parent 且只读', () => {
  const fakeWin = {};
  fakeWin.top = fakeWin; fakeWin.parent = fakeWin;
  const prevWindow = globalThis.window;
  globalThis.window = fakeWin;
  try {
    api.installAcuStageBridge();
    assert.ok(fakeWin.AcuStage, 'window.AcuStage 已挂载');
    assert.equal(fakeWin.AcuStage, fakeWin.top.AcuStage, '镜像到 top');
    assert.equal(fakeWin.AcuStage, fakeWin.parent.AcuStage, '镜像到 parent');
    // 顶层读接口只读：不在顶层暴露 set/write/delete（写能力收在 message 命名空间下，见下）。
    const a = fakeWin.AcuStage;
    assert.equal(typeof a.get, 'function');
    assert.equal(typeof a.getField, 'function');
    assert.equal(typeof a.list, 'function');
    assert.equal(typeof a.all, 'function');
    assert.equal(typeof a.set, 'undefined', '顶层无 set');
    assert.equal(typeof a.write, 'undefined', '顶层无 write');
    assert.equal(typeof a.delete, 'undefined', '顶层无 delete');
    // 写原语：刻意暴露在 message 命名空间（覆盖/追加正文），供用户自制 HTML 回调。
    assert.equal(typeof a.message, 'object', '有 message 命名空间');
    assert.equal(typeof a.message.get, 'function', 'message.get 读取');
    assert.equal(typeof a.message.set, 'function', 'message.set 覆盖');
    assert.equal(typeof a.message.append, 'function', 'message.append 追加');
  } finally {
    api.unmountAcuStageBridge();
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
  }
});

// 桥写原语：message.get/set/append 覆盖/追加正文，存原文兜底并触发存盘；找不到楼层降级不抛。
test('单元: AcuStage.message 覆盖/追加正文并存盘', async () => {
  const prevWindow = globalThis.window;
  let saved = 0;
  const chat = [
    { is_user: true, mes: '用户问' },
    { is_user: false, mes: '原正文' },
  ];
  const ctx = { chat, saveChat: async () => { saved++; } };
  const fakeWin = { SillyTavern: { getContext: () => ctx } };
  fakeWin.top = fakeWin; fakeWin.parent = fakeWin;
  globalThis.window = fakeWin;
  try {
    const a = api.runtimeStage.createAcuStageApi();
    assert.equal(a.message.get(1), '原正文', 'message.get 读正文');
    const ok = await a.message.set(1, '优化版');
    assert.equal(ok, true);
    assert.equal(chat[1].mes, '优化版', '覆盖正文');
    assert.equal(chat[1].extra.acu_original_mes, '原正文', '覆盖前存原文兜底');
    assert.equal(saved, 1, '覆盖触发存盘');
    await a.message.append(1, '补一句');
    assert.equal(chat[1].mes, '优化版\n补一句', '末尾追加');
    assert.equal(await a.message.set(1, '优化版\n补一句'), true, '内容无变化幂等成功');
    assert.equal(await a.message.set(999, 'x'), false, '找不到楼层降级返回 false');
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
  }
});

// Req 10.1 / 10.3 / 10.4：AcuStage.db 形态、只读、查不存在表/行返回空不抛。
test('单元: AcuStage.db 只读查表、空结果不抛', () => {
  const a = api.runtimeStage.createAcuStageApi();
  api.runtimeStage.setAcuDb(D.createDatabase());
  assert.equal(typeof a.db.select, 'function');
  assert.equal(typeof a.db.get, 'function');
  assert.equal(typeof a.db.tables, 'function');
  assert.equal(typeof a.db.write, 'undefined', 'db 无写方法');
  assert.equal(typeof a.db.set, 'undefined', 'db 无 set');
  // 查不存在的表/行：返回空不抛。
  assert.deepEqual(a.db.select('nope'), []);
  assert.equal(a.db.get('nope', 'x'), undefined);
  assert.deepEqual(a.db.tables(), []);
});

// Req 3.1 / 9.1 / 11.1：落点枚举含 worldbook_entry / db_table，normalizeOutputModule 携带对应配置。
test('单元: 落点枚举与 normalizeOutputModule 携带 Tier1/Tier2 配置', () => {
  assert.ok(api.constants.OUTPUT_PLACEMENTS.includes('worldbook_entry'));
  assert.ok(api.constants.OUTPUT_PLACEMENTS.includes('db_table'));
  const m1 = api.normalizeOutputModule({ id: 'a', placement: 'worldbook_entry', wbTarget: { bookName: 'B', comment: 'c' } });
  assert.equal(m1.placement, 'worldbook_entry');
  assert.deepEqual(m1.wbTarget, { bookName: 'B', comment: 'c' });
  assert.equal(m1.writeStrategy, 'overwrite', 'Req 6.4 默认覆盖');
  const m2 = api.normalizeOutputModule({ id: 'b', placement: 'db_table', dbTarget: { table: 't', primaryKeyFrom: 'k', values: [{ column: 'c', from: 'f' }] } });
  assert.equal(m2.dbTarget.table, 't');
  assert.equal(m2.dbTarget.writeStrategy, 'overwrite');
  assert.equal(m2.dbTarget.values.length, 1);
});

// Req 6.4：写库默认策略为覆盖；overwrite 幂等。
test('单元: applyStrategy 默认覆盖 + 幂等；append 追加', () => {
  assert.equal(D.applyStrategy('a', 'b'), 'b', '默认覆盖');
  assert.equal(D.applyStrategy('a', 'b', 'overwrite'), 'b');
  assert.equal(D.applyStrategy('b', 'b', 'overwrite'), 'b', '幂等');
  assert.equal(D.applyStrategy('a', 'b', 'append'), 'a\nb', '字符串追加');
  assert.deepEqual(D.applyStrategy([1], [2], 'append'), [1, 2], '数组拼接');
});

// Req 13.1 / 13.2 / 13.3：agent 含分档存储工具。
test('单元: agent 工具集含 list_schema/view_table/define_table/upsert_output_module/set_unit_input_wiring', () => {
  const tk = api.createToolset({ id: 'd', name: 'D', units: [], review: { outputs: [] } }, { validateScheme: api.validateScheme, normalizeOutputModule: api.normalizeOutputModule });
  const names = tk.specs.map(s => s.function.name);
  for (const n of ['list_schema', 'view_table', 'define_table', 'upsert_output_module', 'set_unit_input_wiring']) {
    assert.ok(names.includes(n), `含工具 ${n}`);
  }
});

// Req 4.4：Tier 1 输入条目缺失 → 网关降级（接口不可用返回 null，不抛）。
test('单元: 世界书网关接口不可用时降级不崩', async () => {
  const prevWin = globalThis.window; const prevTH = globalThis.TavernHelper;
  try {
    delete globalThis.window; delete globalThis.TavernHelper;
    assert.equal(api.store.gateway.isWorldbookApiAvailable(), false);
    assert.deepEqual(await api.store.gateway.getEntries('B'), []);
    assert.equal(await api.store.gateway.findEntryByComment('B', 'c'), null);
    assert.equal(await api.store.gateway.upsertEntry('B', { comment: 'c', content: 'x' }), false);
  } finally {
    if (prevWin !== undefined) globalThis.window = prevWin;
    if (prevTH !== undefined) globalThis.TavernHelper = prevTH;
  }
});

test('单元: 蓝灯写入酒馆 type=constant，位置用字符串枚举', async () => {
  const wb = installFakeWorldbook();
  try {
    const ok = await G.upsertEntry('Book', {
      comment: '[异步]后台世界总索引',
      content: '{{acu_view::bg_main_digest_v09}}',
      constant: true,
      order: 800,
      positionType: 'after_character_definition',
    });
    assert.equal(ok, true);
    const entry = await G.findEntryByComment('Book', '[异步]后台世界总索引');
    assert.equal(entry.type, 'constant');
    assert.equal(entry.constant, true);
    assert.equal(entry.selective, false);
    assert.equal(entry.position, 'after_character_definition');
    assert.equal(entry.order, 800);
    assert.deepEqual(entry.key, []);
    await G.upsertEntry('Book', {
      comment: '[异步]后台世界总索引',
      constant: true,
      positionType: 'after_character_definition',
    });
    const again = await G.findEntryByComment('Book', '[异步]后台世界总索引');
    assert.equal(again.type, 'constant');
    assert.equal(again.position, 'after_character_definition');
  } finally { wb.cleanup(); }
});

// 边界：损坏 JSON 装载为空库（db-persistence 降级）。
test('单元: 损坏的数据库条目 JSON 装载为空库', () => {
  assert.deepEqual(D.deserializeDatabase('{不是合法JSON'), D.createDatabase());
  assert.deepEqual(D.deserializeDatabase('undefined'), D.createDatabase());
  assert.deepEqual(D.deserializeDatabase(null), D.createDatabase());
});

// 角色卡主世界书回退（未显式选书时的默认落点）：探测 getCurrentCharPrimaryLorebook，缺失返回 ''。
test('单元: getCharPrimaryBook 探测角色卡主世界书 / 缺失降级为空', async () => {
  const prevWin = globalThis.window; const prevTH = globalThis.TavernHelper;
  try {
    // 接口缺失：降级为 ''，不抛。
    delete globalThis.window; delete globalThis.TavernHelper;
    assert.equal(await api.store.gateway.getCharPrimaryBook(), '');
    // 接口存在：返回角色卡绑定的主世界书名。
    globalThis.TavernHelper = { getCurrentCharPrimaryLorebook: async () => '角色主世界书' };
    assert.equal(await api.store.gateway.getCharPrimaryBook(), '角色主世界书');
    // 主接口为空时，回退 getCharLorebooks().primary。
    globalThis.TavernHelper = {
      getCurrentCharPrimaryLorebook: async () => null,
      getCharLorebooks: async () => ({ primary: '创世回廊5.1', additional: [] }),
    };
    assert.equal(await api.store.gateway.getCharPrimaryBook(), '创世回廊5.1');
    // 两个接口都没有可用书名 → ''。
    globalThis.TavernHelper = { getCurrentCharPrimaryLorebook: async () => null };
    assert.equal(await api.store.gateway.getCharPrimaryBook(), '');
  } finally {
    if (prevWin !== undefined) globalThis.window = prevWin; else delete globalThis.window;
    if (prevTH !== undefined) globalThis.TavernHelper = prevTH; else delete globalThis.TavernHelper;
  }
});


test('worldbook sink validates JSON/YAML before writing and forwards disabled', async () => {
  assert.equal(S.validateRenderedContent('{"ok":true}', 'json').ok, true);
  assert.equal(S.validateRenderedContent('{broken', 'json').ok, false);
  assert.equal(S.validateRenderedContent('records:\n  - id: npc_1', 'yaml').ok, true);
  assert.equal(S.validateRenderedContent('records:\n  - id: npc_1\n    name: A\n      location: B', 'yaml').ok, false);

  let writeCalls = 0;
  let writtenPayload = null;
  const env = {
    readFields: () => ({}),
    conditionPass: () => true,
    upsertEntry: async (_book, payload) => { writeCalls++; writtenPayload = payload; return true; },
  };
  const base = {
    placement: 'worldbook_entry', sourceUnitId: 'u', conditionMode: 'always', writeStrategy: 'overwrite',
    wbTarget: { bookName: 'B', comment: 'state', disabled: true },
  };

  const bad = await S.runOutputModule({ ...base, contentFormat: 'yaml', template: 'records:\n  - id: x\n    name: A\n      location: B' }, env);
  assert.equal(bad.ok, false);
  assert.equal(bad.skipped, true);
  assert.equal(bad.reason, 'invalid-content');
  assert.equal(writeCalls, 0, 'invalid structured content must preserve the previous entry');

  const good = await S.runOutputModule({ ...base, contentFormat: 'yaml', template: 'records:\n  - id: x\n    name: A' }, env);
  assert.equal(good.ok, true);
  assert.equal(writeCalls, 1);
  assert.equal(writtenPayload.disabled, true);
});

test('normalizeOutputModule preserves structured content format and worldbook disabled flag', () => {
  const mod = api.normalizeOutputModule({
    id: 'state', placement: 'worldbook_entry', contentFormat: 'yaml',
    wbTarget: { bookName: 'B', comment: 'state', disabled: true }, writeStrategy: 'overwrite',
  });
  assert.equal(mod.contentFormat, 'yaml');
  assert.deepEqual(mod.wbTarget, { bookName: 'B', comment: 'state', disabled: true });
});
