import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOutputEditorModel, outputEditorHtml, outputSummary, placementOptions } from '../src/panel/output-editor.js';

const units = [{ id: 'u', name: 'U', impl: { type: 'sub', sub: { format: { fields: [{ key: 'id', type: 'string' }, { key: 'records', type: 'array', items: { type: 'object', properties: [{ key: 'id', type: 'string' }] } }] } } } }];
const tables = { records: { name: 'records', primaryKey: '__pk__', columns: [{ name: '__pk__', type: 'string' }], rows: {} } };

test('未知 placement 原值保留并显式显示未知落点', () => {
  const options = placementOptions('future_sink');
  assert.equal(options[0].id, 'future_sink');
  assert.equal(options[0].selected, true);
  assert.equal(options[0].unknown, true);
  assert.match(options[0].label, /历史配置位置/);
  const model = buildOutputEditorModel({ id: 'o', placement: 'future_sink', source: 'fixed' }, { units, tables });
  assert.equal(model.placement, 'future_sink');
  assert.match(outputEditorHtml(model), /value="future_sink" selected data-unknown="true"/);
});

test('worldbook_entry 编辑器暴露目标、disabled、策略与格式', () => {
  const module = { id: 'w', name: 'W', source: 'content', sourceUnitId: 'u', placement: 'worldbook_entry', wbTarget: { bookName: 'Book', comment: 'State', disabled: true }, writeStrategy: 'append', contentFormat: 'text' };
  const model = buildOutputEditorModel(module, { units, tables });
  assert.equal(model.errors.length, 0);
  assert.deepEqual(model.target, { kind: 'worldbook_entry', bookName: 'Book', comment: 'State', disabled: true, writeStrategy: 'append', contentFormat: 'text' });
  const html = outputEditorHtml(model);
  assert.match(html, /data-target="worldbook_entry"/);
  assert.match(html, /data-wb-book/);
  assert.match(outputSummary(module), /已选择来源单元 → 写入世界书「State」/);
});

test('db_table 编辑器支持 single/batch、数组来源、路径映射与真实表检查', () => {
  const module = { id: 'd', source: 'render', sourceUnitId: 'u', placement: 'db_table', dbTarget: { table: 'records', rowMode: 'batch', rowsFrom: 'records', primaryKeyFrom: 'id', values: [{ column: '__pk__', from: 'id' }], writeStrategy: 'overwrite' } };
  const model = buildOutputEditorModel(module, { units, tables });
  assert.equal(model.errors.length, 0, JSON.stringify(model.errors));
  assert.equal(model.target.rowMode, 'batch');
  assert.match(outputEditorHtml(model), /data-row-mode/);
  assert.match(outputEditorHtml(model), /data-rows-from/);
});

test('字段或表不存在时生成阻断错误，content 不可写 db_table', () => {
  const model = buildOutputEditorModel({ id: 'd', source: 'content', sourceUnitId: 'u', placement: 'db_table', dbTarget: { table: 'missing', rowMode: 'single', primaryKeyFrom: 'bad', values: [{ column: 'x', from: 'bad' }] } }, { units, tables });
  assert.ok(model.errors.some(item => /content/.test(item)));
  assert.ok(model.errors.some(item => /目标表不存在/.test(item)));
  assert.ok(model.errors.some(item => /主键来源字段不存在/.test(item)));
  assert.match(outputEditorHtml(model), /blocking-errors/);
});
