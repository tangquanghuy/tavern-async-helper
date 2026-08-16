import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROMPT_STRUCTURE_VERSION,
  RESPONSE_MODES,
  FIELD_SCHEMA_TYPES,
  DB_ROW_MODES,
  DB_QUERY_OPERATIONS,
  UNIT_RESPONSE_RESULT_KEYS,
  DB_GROUP_COMMIT_STATUSES,
  DEFAULT_SCHEME,
  BLANK_SCHEME,
} from '../src/config/defaults.js';
import {
  normalizePresetObject,
  normalizeUnit,
  normalizeOutputModule,
  normalizeDatabaseQuery,
} from '../src/config/scheme-config.js';
import { validateScheme } from '../src/config/validate-scheme.js';

function preset() {
  return {
    promptStructureVersion: PROMPT_STRUCTURE_VERSION,
    head: { role: 'system', content: 'HEAD' },
    modules: [
      { id: '__body__', name: '待处理内容', enabled: true, kind: 'body', role: 'user', content: '', inputLabel: '待处理内容' },
    ],
    formatPrompt: { role: 'system', content: 'FORMAT' },
    tail: { role: 'assistant', content: 'TAIL' },
    showWorldbook: false,
  };
}

function schemeWith(field, extra = {}) {
  return {
    id: 'contract', name: 'contract', currentPreset: 'p',
    units: [{
      id: 'u', name: 'u', enabled: true,
      trigger: { type: 'auto', everyN: 1 },
      impl: { type: 'sub', sub: { responseMode: 'dual_block', format: { fields: [field] } } },
      inputs: { worldbookEntries: [], databaseQueries: [] },
    }],
    presets: { p: preset() },
    review: { outputs: [] },
    worldbook: { profiles: {} },
    ...extra,
  };
}

test('阶段 0 枚举与统一结果/组提交契约已冻结', () => {
  assert.deepEqual(RESPONSE_MODES, ['text', 'json', 'dual_block', 'json_patch']);
  assert.deepEqual(FIELD_SCHEMA_TYPES, ['string', 'number', 'boolean', 'array', 'object', 'map', 'any']);
  assert.deepEqual(DB_ROW_MODES, ['single', 'batch', 'patch']);
  assert.deepEqual(DB_QUERY_OPERATIONS, ['all', 'get', 'where']);
  assert.deepEqual(UNIT_RESPONSE_RESULT_KEYS, ['unitId', 'responseMode', 'contentText', 'unitFields', 'rawText', 'valid', 'errors']);
  assert.deepEqual(DB_GROUP_COMMIT_STATUSES, ['committed', 'skipped', 'failed']);
});

test('preset 只保留 head/modules/formatPrompt/tail，不保留 preset.format 字段所有权', () => {
  const out = normalizePresetObject({
    head: { role: 'user', content: 'H' },
    modules: [{ id: 'm', name: 'M', content: 'C' }],
    formatPrompt: { role: 'system', content: 'F' },
    tail: { role: 'assistant', content: 'T' },
    format: { fields: [{ key: 'illegal', type: 'string' }] },
  });
  assert.equal(out.promptStructureVersion, PROMPT_STRUCTURE_VERSION);
  assert.deepEqual(out.head, { role: 'user', content: 'H' });
  assert.equal(out.modules[0].kind, 'task');
  assert.deepEqual(out.formatPrompt, { role: 'system', content: 'F' });
  assert.deepEqual(out.tail, { role: 'assistant', content: 'T' });
  assert.equal(Object.hasOwn(out, 'format'), false);
});

test('unit 规整 responseMode、递归字段和 databaseQueries', () => {
  const out = normalizeUnit({
    id: 'u', name: 'U', trigger: { type: 'auto', everyN: 1 },
    impl: { type: 'sub', sub: {
      responseMode: 'dual_block',
      format: { fields: [{
        key: 'records', type: 'array', desc: 'rows',
        items: { type: 'object', properties: [
          { key: 'id', type: 'string' },
          { key: 'meta', type: 'object', required: false, properties: [{ key: 'score', type: 'number' }] },
        ] },
      }] },
    } },
    inputs: { databaseQueries: [{ table: 'events', op: 'where', label: '历史事件', where: { active: true }, projection: ['id'], limit: 5 }] },
  });
  assert.equal(out.impl.sub.responseMode, 'dual_block');
  assert.equal(out.impl.sub.format.fields[0].items.type, 'object');
  assert.equal(out.impl.sub.format.fields[0].items.properties[1].properties[0].type, 'number');
  assert.deepEqual(out.inputs.databaseQueries[0], {
    table: 'events', op: 'where', label: '历史事件', projection: ['id'], where: { active: true }, limit: 5,
  });
});

test('补丁对象的 value 即使落盘为 string 也会规整成 any', () => {
  const out = normalizeUnit({
    id: 'u',
    impl: { type: 'sub', sub: { format: { fields: [{
      key: 'patches', type: 'array', items: { type: 'object', properties: [
        { key: 'op', type: 'string' },
        { key: 'path', type: 'string' },
        { key: 'value', type: 'string', required: false },
      ] },
    }] } } },
  });
  const valueField = out.impl.sub.format.fields[0].items.properties.find(item => item.key === 'value');
  assert.equal(valueField.type, 'any');
  assert.equal(valueField.required, false);
});

test('map 字段规整出 keyName 与 values，缺省 keyName 补成名称', () => {
  const out = normalizeUnit({
    id: 'u',
    impl: { type: 'sub', sub: { format: { fields: [
      {
        key: 'npc', type: 'map', keyName: '正式名', desc: '固定人物。',
        values: { type: 'object', properties: [{ key: 'name', type: 'string' }] },
      },
      { key: 'region', type: 'map', values: { type: 'string' } },
    ] } } },
  });
  const [npc, region] = out.impl.sub.format.fields;
  assert.equal(npc.type, 'map');
  assert.equal(npc.keyName, '正式名');
  assert.equal(npc.values.type, 'object');
  assert.equal(npc.values.properties[0].key, 'name');
  assert.equal(Object.hasOwn(npc.values, 'key'), false);
  assert.equal(region.keyName, '名称');
});

test('旧扁平字段与旧单行 dbTarget 规整到冻结的新结构', () => {
  const unit = normalizeUnit({ id: 'u', impl: { type: 'sub', sub: { format: { fields: [{ key: 'tags', type: 'array', desc: '' }] } } } });
  assert.equal(unit.impl.sub.responseMode, 'json');
  assert.deepEqual(unit.impl.sub.format.fields[0].items, { type: 'string', desc: '', required: true });

  const output = normalizeOutputModule({
    id: 'o', source: 'render', sourceUnitId: 'u', placement: 'db_table',
    dbTarget: { table: 't', primaryKeyFrom: 'id', values: [{ column: 'name', from: 'name' }] },
  });
  assert.equal(output.dbTarget.rowMode, 'single');
  assert.equal(output.dbTarget.rowsFrom, '');
  assert.equal(output.dbTarget.writeStrategy, 'overwrite');
});

test('batch dbTarget 保留 rowsFrom、相对路径和组内写策略', () => {
  const output = normalizeOutputModule({
    id: 'o', source: 'render', sourceUnitId: 'u', placement: 'db_table',
    dbTarget: {
      table: 't', rowMode: 'batch', rowsFrom: 'records', primaryKeyFrom: 'id',
      values: [{ column: 'score', from: 'meta.score' }], writeStrategy: 'append',
    },
  });
  assert.deepEqual(output.dbTarget, {
    table: 't', rowMode: 'batch', rowsFrom: 'records', primaryKeyFrom: 'id',
    values: [{ column: 'score', from: 'meta.score' }], writeStrategy: 'append',
  });
});

test('validateScheme 接受递归对象数组、batch 映射和数据库输入', () => {
  const s = schemeWith({
    key: 'records', type: 'array', items: { type: 'object', properties: [
      { key: 'id', type: 'string' },
      { key: 'meta', type: 'object', properties: [{ key: 'score', type: 'number' }] },
    ] },
  });
  s.units[0].inputs.databaseQueries = [{ table: 'history', op: 'all', label: '历史记录', projection: ['id'], limit: 20 }];
  s.review.outputs.push({
    id: 'db', source: 'render', sourceUnitId: 'u', placement: 'db_table', conditionMode: 'always',
    dbTarget: { table: 'records', rowMode: 'batch', rowsFrom: 'records', primaryKeyFrom: 'id', values: [{ column: 'score', from: 'meta.score' }], writeStrategy: 'overwrite' },
  });
  const result = validateScheme(s);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test('validateScheme 阻断 preset.format、非法 role、重复嵌套字段和不完整 batch', () => {
  const s = schemeWith({ key: 'record', type: 'object', properties: [{ key: 'id', type: 'string' }, { key: 'id', type: 'number' }] });
  s.presets.p.format = { fields: [{ key: 'duplicate-owner', type: 'string' }] };
  s.presets.p.tail.role = 'tool';
  s.review.outputs.push({
    id: 'db', source: 'render', sourceUnitId: 'u', placement: 'db_table', conditionMode: 'always',
    dbTarget: { table: 't', rowMode: 'batch', rowsFrom: '', primaryKeyFrom: 'id', values: [{ column: 'id', from: 'id' }], writeStrategy: 'overwrite' },
  });
  const result = validateScheme(s);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(e => e.path === 'presets.p.format'));
  assert.ok(result.errors.some(e => e.path === 'presets.p.tail.role'));
  assert.ok(result.errors.some(e => /Duplicate property key/.test(e.msg)));
  assert.ok(result.errors.some(e => e.path.endsWith('.rowsFrom')));
});

test('默认方案与空白方案均已直接采用新结构', () => {
  for (const value of [DEFAULT_SCHEME, BLANK_SCHEME]) {
    const result = validateScheme(value);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    for (const item of Object.values(value.presets)) {
      assert.equal(item.promptStructureVersion, PROMPT_STRUCTURE_VERSION);
      assert.equal(Object.hasOwn(item, 'format'), false);
      assert.ok(item.head && item.formatPrompt && item.tail);
    }
    for (const unit of value.units) {
      if (unit.impl.type === 'sub') assert.ok(RESPONSE_MODES.includes(unit.impl.sub.responseMode));
    }
  }
});

test('normalizeDatabaseQuery 固定 all/get/where 配置形状', () => {
  assert.deepEqual(normalizeDatabaseQuery({ table: 't', op: 'get', label: 'one', primaryKey: 7 }), {
    table: 't', op: 'get', label: 'one', projection: [], primaryKey: 7,
  });
  assert.deepEqual(normalizeDatabaseQuery({ table: 't', op: 'unknown', label: '' }, 2), {
    table: 't', op: 'all', label: 'Database query 3', projection: [],
  });
});
