import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolset, SCHEMA_DOC } from '../src/agent/tools.js';
import { validateScheme } from '../src/config/validate-scheme.js';

function preset() {
  return { promptStructureVersion: 2, head: { role: 'system', content: '' }, modules: [], formatPrompt: { role: 'system', content: '' }, tail: { role: 'assistant', content: '' }, showWorldbook: false };
}
function draft() {
  return {
    id: 's', name: 'S', currentPreset: '默认',
    units: [{ id: 'u', name: 'U', enabled: true, trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { presetName: '默认', responseMode: 'dual_block', format: { fields: [{ key: 'records', type: 'array', items: { type: 'object', properties: [{ key: 'id', type: 'string' }, { key: 'meta', type: 'object', properties: [{ key: 'score', type: 'number' }] }] } }] } } }, inputs: { worldbookEntries: [], databaseQueries: [] } }],
    presets: { '默认': preset() }, review: { outputs: [] }, worldbook: { profiles: {} },
  };
}
const call = (toolset, name, args = {}) => toolset.execute({ id: name, name, args }).structured;

test('CORE_SCHEMA_DOC 与工具枚举包含 preset v2、responseMode、递归字段、batch 和 databaseQueries', () => {
  assert.deepEqual(SCHEMA_DOC.enums.responseMode, ['text', 'json', 'dual_block', 'json_patch']);
  assert.ok(SCHEMA_DOC.enums['field.type'].includes('object'));
  assert.ok(SCHEMA_DOC.enums['field.type'].includes('map'));
  assert.deepEqual(SCHEMA_DOC.enums['dbTarget.rowMode'], ['single', 'batch', 'patch']);
  assert.deepEqual(SCHEMA_DOC.enums['databaseQuery.op'], ['all', 'get', 'where']);
  assert.equal(SCHEMA_DOC.presetSchema.shape.promptStructureVersion, 2);
});

test('upsert_unit 工具 schema 暴露 responseMode 与递归 fields，写入时补齐 inputs', () => {
  const d = draft();
  const tk = createToolset(d, { validateScheme });
  const spec = tk.specs.find(item => item.function.name === 'upsert_unit').function.parameters;
  const sub = spec.properties.unit.properties.impl.properties.sub;
  assert.deepEqual(sub.properties.responseMode.enum, ['text', 'json', 'dual_block', 'json_patch']);
  assert.deepEqual(sub.properties.format.properties.fields.items.properties.type.enum, ['string', 'number', 'boolean', 'array', 'object', 'map', 'any']);

  const result = call(tk, 'upsert_unit', { unit: { id: 'new', name: 'New', trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { format: { fields: [] } } } } });
  assert.equal(result.ok, true);
  const stored = d.units.find(item => item.id === 'new');
  assert.equal(stored.impl.sub.responseMode, 'json');
  assert.deepEqual(stored.inputs, { worldbookEntries: [], databaseQueries: [] });

  call(tk, 'get_unit', { id: 'u' });
  const patched = call(tk, 'upsert_unit', {
    unit: {
      id: 'u', name: 'U', trigger: { type: 'auto', everyN: 1 },
      impl: {
        type: 'sub',
        sub: {
          responseMode: 'json_patch',
          format: {
            fields: [{
              key: 'npc', type: 'map', keyName: '正式名',
              values: { type: 'object', properties: [{ key: 'presence', type: 'string' }] },
            }],
          },
        },
      },
    },
  });
  assert.equal(patched.ok, true);
  const unit = d.units.find(item => item.id === 'u');
  assert.equal(unit.impl.sub.responseMode, 'json_patch');
  assert.equal(unit.impl.sub.format.fields[0].type, 'map');
  assert.equal(unit.impl.sub.format.fields[0].keyName, '正式名');
  assert.equal(unit.impl.sub.format.fields[0].values.properties[0].key, 'presence');
});

test('get_field_catalog 与 list_schema 返回完整递归字段和 responseMode', () => {
  const tk = createToolset(draft(), { validateScheme });
  const catalog = call(tk, 'get_field_catalog', { unitId: 'u' });
  assert.equal(catalog.fields[0].items.properties[1].properties[0].type, 'number');
  const all = call(tk, 'list_schema');
  assert.equal(all.units[0].responseMode, 'dual_block');
  assert.equal(all.units[0].fields[0].items.type, 'object');
});

test('set_unit_input_wiring 同时保存世界书条目和 databaseQueries', () => {
  const d = draft();
  const tk = createToolset(d, { validateScheme });
  call(tk, 'get_unit', { id: 'u' });
  const result = call(tk, 'set_unit_input_wiring', {
    unitId: 'u',
    worldbookEntries: [{ bookName: 'B', comment: 'State', label: '状态' }],
    databaseQueries: [{ table: 'events', op: 'where', label: '历史', where: { active: true }, projection: ['id'], limit: 5 }],
  });
  assert.equal(result.ok, true, JSON.stringify(result.validation && result.validation.errors));
  assert.equal(d.units[0].inputs.databaseQueries[0].op, 'where');
  assert.deepEqual(d.units[0].inputs.databaseQueries[0].where, { active: true });
});

test('define_table 支持 object，upsert_data_write 支持 batch 且 rowsFrom 触发字段目录闸', () => {
  const d = draft();
  const tk = createToolset(d, { validateScheme });
  const table = call(tk, 'define_table', { name: 'records', primaryKey: '__pk__', columns: [{ name: '__pk__', type: 'string' }, { name: 'meta', type: 'object' }] });
  assert.equal(table.ok, true);
  assert.equal(table.columns[1].type, 'object');

  const write = { id: 'db', source: 'render', sourceUnitId: 'u', placement: 'db_table', conditionMode: 'always', dbTarget: { table: 'records', rowMode: 'batch', rowsFrom: 'records', primaryKeyFrom: 'id', values: [{ column: 'meta', from: 'meta' }], writeStrategy: 'overwrite' } };
  assert.equal(call(tk, 'upsert_data_write', { write }).ok, false);
  call(tk, 'get_field_catalog', { unitId: 'u' });
  const result = call(tk, 'upsert_data_write', { write });
  assert.equal(result.ok, true, JSON.stringify(result.validation && result.validation.errors));
  assert.equal(result.write.dbTarget.rowMode, 'batch');
  assert.equal(result.write.dbTarget.rowsFrom, 'records');
});

test('工具参数 Schema 暴露 databaseQueries、object 列和完整 dbTarget', () => {
  const tk = createToolset(draft(), { validateScheme });
  const byName = Object.fromEntries(tk.specs.map(item => [item.function.name, item.function.parameters]));
  assert.ok(byName.set_unit_input_wiring.properties.databaseQueries);
  assert.ok(byName.define_table.properties.columns.items.properties.type.enum.includes('object'));
  assert.deepEqual(byName.upsert_output_module.properties.module.properties.dbTarget.properties.rowMode.enum, ['single', 'batch', 'patch']);
  assert.ok(byName.upsert_output_module.properties.module.properties.dbTarget.properties.rowsFrom);
});
