// panel/output-editor.js — pure output placement/target editor model and HTML helpers.
import { OUTPUT_SOURCES } from '../config/defaults.js';

const PLACEMENT_LABELS = {
  user_after: '追加至用户输入后', user_after_input: '当轮用户发言之后', assistant_end: '追加至上一条正文末尾',
  depth: '按深度注入', preflight: '同步前置注入', anchor_before_persona: '用户设定之前',
  anchor_after_persona: '用户设定之后', live_panel: '楼层进度卡片',
  worldbook_entry: '写入世界书条目', db_table: '写入数据库表',
};

function esc(value) {
  return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function pathRoot(path) { return String(path || '').split('.').filter(Boolean)[0] || ''; }

function placementOptions(current) {
  const value = String(current || '');
  const options = Object.entries(PLACEMENT_LABELS).map(([id, label]) => ({ id, label, selected: id === value, unknown: false }));
  if (value && !PLACEMENT_LABELS[value]) options.unshift({ id: value, label: '历史配置位置（请重新选择）', selected: true, unknown: true });
  return options;
}

function sourceFields(unitId, units = []) {
  const unit = (Array.isArray(units) ? units : []).find(item => item && item.id === unitId);
  if (!unit || !unit.impl) return [];
  if (unit.impl.type === 'inline') return (unit.impl.inline && unit.impl.inline.fields || []).map(item => ({ key: item.name, type: 'string', desc: '' }));
  return unit.impl.sub && unit.impl.sub.format && Array.isArray(unit.impl.sub.format.fields) ? unit.impl.sub.format.fields : [];
}

function buildOutputEditorModel(module, context = {}) {
  const source = module && typeof module === 'object' ? module : {};
  const fields = sourceFields(source.sourceUnitId, context.units);
  const fieldKeys = new Set(fields.map(item => item.key));
  const tables = context.tables && typeof context.tables === 'object' ? context.tables : {};
  const errors = [];
  if ((source.source === 'render' || source.source === 'content') && !String(source.sourceUnitId || '').trim()) errors.push('缺少来源单元');
  if (source.source === 'content' && source.placement === 'db_table') errors.push('自然语言 content 来源不可写入数据库表');
  let target = null;
  if (source.placement === 'worldbook_entry') {
    const wb = source.wbTarget || {};
    target = { kind: 'worldbook_entry', bookName: String(wb.bookName || ''), comment: String(wb.comment || ''), disabled: wb.disabled === true, writeStrategy: source.writeStrategy === 'append' ? 'append' : 'overwrite', contentFormat: ['json', 'yaml'].includes(source.contentFormat) ? source.contentFormat : 'text' };
    if (!target.bookName) errors.push('缺少目标世界书');
    if (!target.comment) errors.push('缺少目标条目 comment');
  }
  if (source.placement === 'db_table') {
    const db = source.dbTarget || {};
    target = { kind: 'db_table', table: String(db.table || ''), rowMode: db.rowMode === 'batch' ? 'batch' : 'single', rowsFrom: String(db.rowsFrom || ''), primaryKeyFrom: String(db.primaryKeyFrom || ''), values: Array.isArray(db.values) ? db.values.map(item => ({ column: String(item.column || ''), from: String(item.from || '') })) : [], writeStrategy: db.writeStrategy === 'append' ? 'append' : 'overwrite' };
    if (!target.table || !tables[target.table]) errors.push(target.table ? `目标表不存在：${target.table}` : '缺少目标表');
    if (target.rowMode === 'batch' && (!target.rowsFrom || !fieldKeys.has(pathRoot(target.rowsFrom)))) errors.push('批量来源字段不存在');
    if (target.rowMode === 'single' && target.primaryKeyFrom && !fieldKeys.has(pathRoot(target.primaryKeyFrom))) errors.push(`主键来源字段不存在：${target.primaryKeyFrom}`);
    for (const item of target.values) if (target.rowMode === 'single' && item.from && !fieldKeys.has(pathRoot(item.from))) errors.push(`列映射来源字段不存在：${item.from}`);
  }
  return {
    id: String(source.id || ''), name: String(source.name || '输出模块'), enabled: source.enabled !== false,
    source: OUTPUT_SOURCES.includes(source.source) ? source.source : 'render', sourceUnitId: String(source.sourceUnitId || ''),
    placement: String(source.placement || ''), placementOptions: placementOptions(source.placement), fields, target, errors,
    summary: outputSummary(source, context),
  };
}

function outputSummary(module, context = {}) {
  const sourceId = String(module && module.sourceUnitId || '');
  const sourceUnit = (Array.isArray(context.units) ? context.units : []).find(item => item && item.id === sourceId);
  const source = sourceUnit ? String(sourceUnit.name || '来源单元') : (sourceId ? '已选择来源单元' : '未选择来源单元');
  if (module && module.placement === 'worldbook_entry') return `${source} → 写入世界书「${module.wbTarget && module.wbTarget.comment || '未选择条目'}」`;
  if (module && module.placement === 'db_table') return `${source} → ${module.dbTarget && module.dbTarget.rowMode === 'batch' ? '批量写入数据库' : '写入一条数据库记录'}`;
  return `${source} → ${PLACEMENT_LABELS[module && module.placement] || '历史配置位置（请重新选择）'}`;
}

function outputEditorHtml(model) {
  const placement = `<select data-output-placement>${model.placementOptions.map(item => `<option value="${esc(item.id)}"${item.selected ? ' selected' : ''}${item.unknown ? ' data-unknown="true"' : ''}>${esc(item.label)}</option>`).join('')}</select>`;
  let target = '';
  if (model.target && model.target.kind === 'worldbook_entry') target = `<div data-target="worldbook_entry"><input data-wb-book value="${esc(model.target.bookName)}" placeholder="世界书"><input data-wb-comment value="${esc(model.target.comment)}" placeholder="条目 comment"><select data-write-strategy><option value="overwrite"${model.target.writeStrategy === 'overwrite' ? ' selected' : ''}>覆盖</option><option value="append"${model.target.writeStrategy === 'append' ? ' selected' : ''}>追加</option></select><select data-content-format><option>${esc(model.target.contentFormat)}</option></select></div>`;
  if (model.target && model.target.kind === 'db_table') target = `<div data-target="db_table"><input data-db-table value="${esc(model.target.table)}" placeholder="目标表"><select data-row-mode><option value="single"${model.target.rowMode === 'single' ? ' selected' : ''}>单行</option><option value="batch"${model.target.rowMode === 'batch' ? ' selected' : ''}>批量</option></select><input data-rows-from value="${esc(model.target.rowsFrom)}" placeholder="数组字段路径"><input data-primary-key-from value="${esc(model.target.primaryKeyFrom)}" placeholder="主键路径">${model.target.values.map((item, index) => `<div data-db-mapping="${index}"><input data-column value="${esc(item.column)}"><input data-from value="${esc(item.from)}"></div>`).join('')}</div>`;
  return `<article class="output-editor" data-output-id="${esc(model.id)}"><header>${esc(model.name)}<small>${esc(model.summary)}</small></header>${placement}${target}${model.errors.length ? `<ul class="blocking-errors">${model.errors.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : ''}</article>`;
}

export { PLACEMENT_LABELS, buildOutputEditorModel, outputEditorHtml, outputSummary, placementOptions, sourceFields };
