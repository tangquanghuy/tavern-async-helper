// panel/database-editor.js — pure database management state operations and dry-run preview.
import { createTable, deleteRow, normalizeDatabase } from '../store/database.js';
import { applyDbOutputModules } from '../store/db-batch.js';

function clone(value) { try { return structuredClone(value); } catch (_) { return JSON.parse(JSON.stringify(value)); } }
function esc(value) { return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;'); }

function valueMatchesType(value, type) {
  if (value == null) return true;
  if (type === 'array') return Array.isArray(value);
  if (type === 'object') return !!value && typeof value === 'object' && !Array.isArray(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === type;
}

function planTableSchemaChange(db, name, definition = {}) {
  const database = normalizeDatabase(db);
  const tableName = String(name || definition.name || '').trim();
  const previous = database.tables[tableName];
  const columns = (Array.isArray(definition.columns) ? definition.columns : []).map(item => ({ name: String(item && item.name || '').trim(), type: ['string', 'number', 'boolean', 'array', 'object'].includes(item && item.type) ? item.type : 'string' })).filter(item => item.name);
  const primaryKey = String(definition.primaryKey || columns[0] && columns[0].name || '');
  const errors = [];
  const warnings = [];
  if (!tableName) errors.push('表名为空');
  if (!columns.length) errors.push('至少需要一列');
  if (!columns.some(item => item.name === primaryKey)) errors.push('主键必须指向现有列');
  const duplicate = columns.find((item, index) => columns.findIndex(other => other.name === item.name) !== index);
  if (duplicate) errors.push(`列名重复：${duplicate.name}`);
  if (previous) {
    const rows = Object.values(previous.rows || {});
    const nextNames = new Set(columns.map(item => item.name));
    for (const old of previous.columns || []) if (!nextNames.has(old.name) && rows.some(row => row[old.name] !== undefined)) warnings.push(`删除列 ${old.name} 将丢弃现有值`);
    for (const column of columns) {
      const mismatches = rows.filter(row => row[column.name] !== undefined && !valueMatchesType(row[column.name], column.type)).length;
      if (mismatches) errors.push(`列 ${column.name} 有 ${mismatches} 行不符合 ${column.type}`);
    }
    const keys = rows.map(row => row[primaryKey]).filter(value => value !== undefined && value !== null && String(value) !== '');
    if (keys.length !== rows.length) errors.push(`现有行缺少新主键 ${primaryKey}`);
    if (new Set(keys.map(String)).size !== keys.length) errors.push(`新主键 ${primaryKey} 存在重复值`);
  }
  return { ok: errors.length === 0, tableName, previous: clone(previous || null), next: { name: tableName, columns, primaryKey }, errors, warnings };
}

function applyTableSchemaChange(db, plan) {
  const original = normalizeDatabase(db);
  if (!plan || !plan.ok) return { ok: false, database: original, errors: plan && plan.errors || ['结构变更计划无效'] };
  let next = createTable(original, plan.next);
  const table = next.tables[plan.tableName];
  if (plan.previous) {
    const rows = Object.create(null);
    for (const row of Object.values(plan.previous.rows || {})) {
      const projected = {};
      for (const column of plan.next.columns) if (row[column.name] !== undefined) projected[column.name] = clone(row[column.name]);
      const key = String(projected[plan.next.primaryKey]);
      rows[key] = projected;
    }
    table.rows = rows;
  }
  return { ok: true, database: next, errors: [], warnings: plan.warnings || [] };
}

function createTableOperation(db, definition) {
  return applyTableSchemaChange(db, planTableSchemaChange(db, definition && definition.name, definition));
}

function deleteRowOperation(db, table, primaryKey) {
  const before = normalizeDatabase(db);
  const exists = !!(before.tables[table] && before.tables[table].rows && before.tables[table].rows[String(primaryKey)]);
  return { ok: exists, database: exists ? deleteRow(before, table, primaryKey) : before, error: exists ? '' : '目标行不存在' };
}

function databasePersistenceInfo(options = {}) {
  const bookName = String(options.primaryBook || options.selectedBook || '').trim();
  const chatId = String(options.chatId || '').trim();
  return {
    bookName,
    source: bookName ? 'character_primary' : 'unresolved',
    internalEntry: '__acu_field_db__',
    editableInternalEntry: false,
    chatField: '__acu_field_db__',
    chatId,
    chatReady: !!chatId,
  };
}

function previewDbOutputWrite(db, modules, fieldsByUnit) {
  const result = applyDbOutputModules(db, modules, fieldsByUnit);
  return { ...result, dryRun: true, changedTables: result.ok ? result.results.filter(item => !item.skipped).map(item => ({ moduleId: item.moduleId, table: item.table, rowCount: item.rowCount })) : [] };
}

const DB_COLUMN_TYPES = [
  ['string', '\u6587\u672c'],
  ['number', '\u6570\u5b57'],
  ['boolean', '\u662f / \u5426'],
  ['array', '\u6570\u7ec4'],
  ['object', '\u5bf9\u8c61'],
];

function databaseColumnRowHtml(column = {}, index = 0, primaryKey = 'id') {
  const name = String(column.name || (index === 0 ? 'id' : ''));
  const type = DB_COLUMN_TYPES.some(item => item[0] === column.type) ? column.type : 'string';
  const primary = primaryKey ? name === primaryKey : index === 0;
  return `<div class="db-column-row" data-db-column>
    <label class="db-primary-choice" title="\u8bbe\u4e3a\u4e3b\u952e"><input type="radio" name="db-create-primary" data-db-column-primary ${primary ? 'checked' : ''}><span>\u4e3b\u952e</span></label>
    <input data-db-column-name value="${esc(name)}" placeholder="\u5b57\u6bb5\u540d\uff0c\u5982 npc_id">
    <select data-db-column-type>${DB_COLUMN_TYPES.map(([value, label]) => `<option value="${value}" ${value === type ? 'selected' : ''}>${label}</option>`).join('')}</select>
    <button type="button" class="db-column-remove" data-act="dbRemoveColumn" title="\u5220\u9664\u5b57\u6bb5">\u00d7</button>
  </div>`;
}

function databaseEditorHtml(db, persistence, options = {}) {
  const database = normalizeDatabase(db);
  const names = Object.keys(database.tables);
  const info = persistence || databasePersistenceInfo();
  const selectedTable = String(options.selectedTable || '');
  const tableDefinition = options.tableDefinition && typeof options.tableDefinition === 'object' ? options.tableDefinition : null;
  const editMode = !!tableDefinition;
  const draftName = String(tableDefinition && tableDefinition.name || '');
  const draftColumns = editMode && Array.isArray(tableDefinition.columns) && tableDefinition.columns.length ? tableDefinition.columns : [{ name: 'id', type: 'string' }];
  const draftPrimaryKey = String(tableDefinition && tableDefinition.primaryKey || draftColumns[0].name || 'id');
  const creatingNew = options.createOpen === true && !editMode;
  const createOpen = creatingNew || (!names.length && options.createOpen !== false && !editMode);
  const schemaFormHtml = `
    <section class="db-create-panel db-schema-panel ${editMode || createOpen ? 'is-open' : ''}" data-db-create>
      <div class="db-create-head">
        <div><h3>${editMode ? '修改表结构' : '新建数据表'}</h3><p>${editMode ? '调整字段名称、类型或主键；保存前会检查现有数据。' : '先命名数据表，再定义需要保存的字段。'}</p></div>
        <button type="button" class="db-create-close" data-act="dbCancelCreate" title="收起">×</button>
      </div>
      <div class="db-create-body is-stack">
        <label class="db-create-name"><span>数据表名称</span><input data-db-create-name value="${esc(draftName)}" placeholder="例如：npc_relations" autocomplete="off" ${editMode ? 'readonly' : ''}><small>${editMode ? '表名已被写入规则引用，修改结构时保持不变。' : '建议使用简短、稳定的英文标识。'}</small></label>
        <div class="db-schema-builder">
          <div class="db-schema-head"><div><strong>字段结构</strong><small>主键用来唯一识别每条记录。</small></div><button type="button" class="btn sm" data-act="dbAddColumn">+ 添加字段</button></div>
          <div class="db-column-labels"><span>主键</span><span>字段名</span><span>数据类型</span><span></span></div>
          <div class="db-column-list" data-db-column-list>${draftColumns.map((column, index) => databaseColumnRowHtml(column, index, draftPrimaryKey)).join('')}</div>
        </div>
        <input type="hidden" data-db-create-pk value="${esc(draftPrimaryKey)}">
        <input type="hidden" data-db-editing-table value="${esc(editMode ? draftName : '')}">
        <textarea data-db-create-columns hidden>${esc(JSON.stringify(draftColumns))}</textarea>
        <div class="db-create-error" data-role="dbCreateErrors" aria-live="polite"></div>
      </div>
      <div class="db-create-actions"><button type="button" class="btn" data-act="dbCancelCreate">取消</button><button type="button" class="btn primary" data-act="dbCreateTable">${editMode ? '保存表结构' : '创建数据表'}</button></div>
    </section>`;
  let detailHtml = String(options.detailHtml || '<div class="db-detail-empty"><div class="db-empty-icon">▦</div><strong>选择一张数据表</strong><span>从左侧选择表，或先创建第一张表。</span></div>');
  if (editMode) detailHtml = `${schemaFormHtml}${detailHtml}`;
  const persistLevels = options.persistLevels && typeof options.persistLevels === 'object' ? options.persistLevels : {};
  const ready = !!(info.chatReady || info.bookName);
  const sourceLabel = info.chatReady
    ? (info.bookName
      ? `世界书「${info.bookName}」隐藏条目是活库；当前聊天楼层只保存该时间点的备份。跨聊天表只活在世界书`
      : '活库在角色卡主世界书；当前聊天楼层只是该时间点的备份')
    : (info.bookName ? '已定位主世界书活库，但当前没有聊天，聊天级表的楼层备份还不能写' : '打开聊天后才能把聊天级表备份到楼层');
  const persistenceClass = ready ? 'is-ready' : 'is-warning';
  const tableItems = names.map(name => {
    const active = name === selectedTable;
    const crossChat = persistLevels[name] === 'character';
    const level = crossChat ? '跨聊天' : '当前聊天';
    return `<article class="db-table-item ${active ? 'is-active' : ''}" data-table="${esc(name)}">
      <button type="button" class="db-table-select" data-act="dbSelectTable" data-table="${esc(name)}">
        <span class="db-table-glyph">▦</span>
        <span class="db-table-copy"><strong>${esc(name)}</strong><small class="db-table-scope ${crossChat ? 'is-character' : 'is-chat'}">${esc(level)}</small></span>
      </button>
    </article>`;
  }).join('');

  return `<div class="database-editor">
    <div class="db-persistence ${persistenceClass}">
      <span class="db-persistence-icon">${ready ? '✓' : '!'}</span>
      <span class="db-persistence-copy"><small>数据保存位置</small><strong>${esc(info.chatReady ? (info.chatId || '当前聊天') : (info.bookName || '尚未打开聊天'))}</strong><em>${esc(sourceLabel)}</em></span>
    </div>

    ${!editMode ? schemaFormHtml : ''}

    <div class="db-browser">
      <aside class="db-table-sidebar">
        <div class="db-table-sidebar-head"><div><strong>数据表</strong><small>${names.length} 张</small></div><button type="button" class="btn sm primary" data-act="dbToggleCreate">+ 新建</button></div>
        <div class="db-tables">${tableItems || `<div class="db-table-empty"><span>▦</span><strong>当前还没有数据表</strong><small>创建后，单元才能将结构化结果长期保存。</small></div>`}</div>
      </aside>
      <main class="db-table-detail" data-role="dbTableDetail">${detailHtml}</main>
    </div>
  </div>`;
}

export { applyTableSchemaChange, createTableOperation, databaseColumnRowHtml, databaseEditorHtml, databasePersistenceInfo, deleteRowOperation, planTableSchemaChange, previewDbOutputWrite, valueMatchesType };
