// panel/data-view-editor.js — 命名数据视图可视化编辑（摘要默认收起，字段与别名同行）。
function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function tableNames(db) {
  return Object.keys((db && db.tables) || {});
}

function tableColumns(db, tableName) {
  const table = db && db.tables && db.tables[String(tableName || '')];
  return Array.isArray(table && table.columns)
    ? table.columns.map(col => String(col && col.name || '').trim()).filter(Boolean)
    : [];
}

function normalizeViewSections(view) {
  if (Array.isArray(view && view.sections) && view.sections.length) return view.sections;
  const query = (view && view.query) || {
    from: view && view.from,
    select: view && view.select,
    where: view && view.where,
    orderBy: view && view.orderBy,
    limit: view && view.limit,
  };
  return [{
    key: (view && (view.rootKey || view.name || view.id)) || '记录',
    query: query || { from: '', select: [], limit: 20 },
    fieldAliases: (view && view.fieldAliases) || {},
  }];
}

function optionList(values, selected, emptyLabel) {
  const list = Array.isArray(values) ? values : [];
  const cur = String(selected == null ? '' : selected);
  const head = emptyLabel ? `<option value="">${esc(emptyLabel)}</option>` : '';
  return head + list.map(value => {
    const v = String(value);
    return `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(v)}</option>`;
  }).join('');
}

function fieldPickerHtml(columns, selected, aliases) {
  const picked = new Set((Array.isArray(selected) ? selected : []).map(String));
  const map = aliases && typeof aliases === 'object' ? aliases : {};
  const list = Array.isArray(columns) ? columns : [];
  if (!list.length) return `<div class="dv-empty">先选择来源表，再勾选要输出的字段</div>`;
  return `<div class="dv-field-picker" data-role="dvFieldPicker">
    <div class="dv-field-toolbar">
      <button type="button" class="btn sm" data-act="dvSelectAllFields">全选</button>
      <button type="button" class="btn sm" data-act="dvClearFields">清空</button>
    </div>
    <div class="dv-field-table">
      <div class="dv-field-head"><span></span><span>字段</span><span>中文别名</span></div>
      ${list.map(value => {
        const v = String(value);
        const on = picked.has(v);
        return `<div class="dv-field-row ${on ? 'is-on' : ''}">
          <label class="dv-field-check"><input type="checkbox" data-dv-select value="${esc(v)}" ${on ? 'checked' : ''}></label>
          <span class="dv-field-name" title="${esc(v)}">${esc(v)}</span>
          <input type="text" class="dv-field-alias" data-dv-alias-key="${esc(v)}" value="${esc(map[v] || '')}" placeholder="给主 API 看的名字">
        </div>`;
      }).join('')}
    </div>
  </div>`;
}

/** @deprecated 保留给旧调用；现已并入 fieldPickerHtml */
function aliasRowsHtml(select, aliases) {
  return fieldPickerHtml(Array.isArray(select) ? select : [], select, aliases);
}

function sectionEditorHtml(section, index, db, open) {
  const query = (section && section.query) || {};
  const from = String(query.from || query.table || '');
  const select = Array.isArray(query.select) ? query.select : (Array.isArray(query.projection) ? query.projection : []);
  const columns = tableColumns(db, from);
  const title = String(section && (section.key || section.name) || `分段 ${index + 1}`).trim();
  const summary = from
    ? `${from} · ${select.length ? `${select.length} 字段` : '全部字段'}`
    : '尚未选择来源表';
  return `
    <details class="dv-section" data-dv-section="${index}" ${open ? 'open' : ''}>
      <summary class="dv-section-summary">
        <span class="dv-section-index">${index + 1}</span>
        <span class="dv-section-copy"><strong>${esc(title)}</strong><small>${esc(summary)}</small></span>
        <span class="dv-section-tools" onclick="event.preventDefault()">
          <button type="button" class="dv-ico-btn" data-act="dvSectionUp" data-index="${index}" ${index === 0 ? 'disabled' : ''} title="上移">↑</button>
          <button type="button" class="dv-ico-btn" data-act="dvSectionDown" data-index="${index}" title="下移">↓</button>
          <button type="button" class="dv-ico-btn danger" data-act="dvSectionRemove" data-index="${index}" title="删除">×</button>
        </span>
      </summary>
      <div class="dv-section-body">
        <div class="dv-form-grid">
          <label class="fld"><span>分段名</span><input type="text" data-dv-section-key value="${esc(section && (section.key || section.name) || '')}" placeholder="例如：当前时间"></label>
          <label class="fld"><span>来源表</span><select data-dv-from>${optionList(tableNames(db), from, '选择数据表')}</select></label>
        </div>
        <div class="dv-block">
          <div class="dv-block-label">输出字段与别名</div>
          ${fieldPickerHtml(columns, select, section && section.fieldAliases)}
        </div>
        ${query.where ? '<div class="dv-note">此分段含 where 筛选，请在下方「高级 JSON」中编辑。</div>' : ''}
      </div>
    </details>
  `;
}

function dataViewVisualEditorHtml(view, db, options) {
  const serializer = (view && view.serializer) || {};
  const format = String(serializer.format || 'yaml').toLowerCase();
  const omitEmpty = serializer.omitEmpty !== false;
  const sections = normalizeViewSections(view);
  const open = !!(options && options.open);
  return `
    <details class="dv-editor" data-role="dataViewVisual" ${open ? 'open' : ''}>
      <summary class="dv-editor-summary">
        <span class="dv-editor-title"><strong>编辑视图配置</strong><em>改表 / 字段 / 别名 / 格式</em></span>
        <span class="dv-editor-toggle" data-closed="展开" data-opened="收起"></span>
      </summary>
      <div class="dv-editor-body">
        <div class="dv-form-grid dv-form-grid-3">
          <label class="fld"><span>显示名</span><input type="text" data-dv-name value="${esc(view && view.name || '')}"></label>
          <label class="fld"><span>根键</span><input type="text" data-dv-root value="${esc(view && view.rootKey || '')}" placeholder="可选；仅影响 YAML 顶层名，不是世界书关键字"></label>
          <div class="fld"><span>格式</span>
            <div class="dv-format-seg" role="group" aria-label="输出格式">
              <button type="button" class="dv-format-btn ${format === 'yaml' ? 'on' : ''}" data-act="dvPickFormat" data-format="yaml">YAML</button>
              <button type="button" class="dv-format-btn ${format === 'json' ? 'on' : ''}" data-act="dvPickFormat" data-format="json">JSON</button>
              <button type="button" class="dv-format-btn ${format === 'text' ? 'on' : ''}" data-act="dvPickFormat" data-format="text">文本</button>
            </div>
            <input type="hidden" data-dv-format value="${esc(format === 'json' || format === 'text' ? format : 'yaml')}">
          </div>
        </div>
        <div class="dv-access">
          <label class="dv-check"><input type="checkbox" data-dv-omit ${omitEmpty ? 'checked' : ''}><span>省略空值</span></label>
        </div>
        <div class="dv-block">
          <div class="dv-block-label">查询分段</div>
          <div class="dv-sections" data-role="dataViewSections">
            ${sections.map((section, index) => sectionEditorHtml(section, index, db, false)).join('') || '<div class="dv-empty">尚无分段</div>'}
          </div>
        </div>
        <div class="dv-section-actions">
          <button type="button" class="btn sm" data-act="dvSectionAdd">+ 分段</button>
          <button type="button" class="btn sm" data-act="dvCollapseEditor">收起编辑</button>
          <button type="button" class="btn sm primary" data-act="saveDataViewVisual" data-id="${esc(view && view.id || '')}">保存视图</button>
        </div>
      </div>
    </details>
  `;
}

function readSectionFromEl(sectionEl) {
  const key = String(sectionEl.querySelector('[data-dv-section-key]') && sectionEl.querySelector('[data-dv-section-key]').value || '').trim() || '记录';
  const from = String(sectionEl.querySelector('[data-dv-from]') && sectionEl.querySelector('[data-dv-from]').value || '').trim();
  const select = Array.from(sectionEl.querySelectorAll('[data-dv-select]:checked')).map(el => el.value);
  const fieldAliases = {};
  sectionEl.querySelectorAll('[data-dv-alias-key]').forEach(input => {
    const field = input.getAttribute('data-dv-alias-key');
    const alias = String(input.value || '').trim();
    if (field && alias) fieldAliases[field] = alias;
  });
  return { key, query: { from, select }, fieldAliases };
}

function readDataViewFromEditor(card, fallbackView) {
  const editor = card && card.querySelector('[data-role="dataViewVisual"]');
  const base = fallbackView && typeof fallbackView === 'object' ? JSON.parse(JSON.stringify(fallbackView)) : {};
  if (!editor) return base;
  const name = String(editor.querySelector('[data-dv-name]') && editor.querySelector('[data-dv-name]').value || '').trim() || base.name || base.id || '未命名视图';
  const rootKey = String(editor.querySelector('[data-dv-root]') && editor.querySelector('[data-dv-root]').value || '').trim();
  const format = String(editor.querySelector('[data-dv-format]') && editor.querySelector('[data-dv-format]').value || 'yaml');
  const omitEmpty = !!(editor.querySelector('[data-dv-omit]') && editor.querySelector('[data-dv-omit]').checked);
  const sections = Array.from(editor.querySelectorAll('[data-dv-section]')).map(readSectionFromEl);
  const previous = normalizeViewSections(base);
  sections.forEach((section, index) => {
    const prev = previous[index];
    const prevQuery = prev && prev.query ? prev.query : null;
    if (!prevQuery) {
      if (!Number.isFinite(Number(section.query.limit))) section.query.limit = 20;
      return;
    }
    if (prevQuery.where) section.query.where = prevQuery.where;
    if (prevQuery.orderBy) section.query.orderBy = prevQuery.orderBy;
    if (Number.isFinite(Number(prevQuery.limit))) section.query.limit = Number(prevQuery.limit);
    else if (!Number.isFinite(Number(section.query.limit))) section.query.limit = 20;
  });
  const next = {
    ...base,
    id: base.id,
    name,
    rootKey,
    serializer: Object.assign({}, base.serializer || {}, { format, omitEmpty, includeMeta: false }),
    sections,
  };
  delete next.access;
  return next;
}

function mutateViewSections(view, mutator) {
  const next = view && typeof view === 'object'
    ? JSON.parse(JSON.stringify(view))
    : { id: '', name: '新数据视图', sections: [] };
  next.sections = normalizeViewSections(next);
  mutator(next.sections);
  if (!next.sections.length) {
    next.sections.push({ key: '记录', query: { from: '', select: [], limit: 20 }, fieldAliases: {} });
  }
  return next;
}

export {
  aliasRowsHtml,
  dataViewVisualEditorHtml,
  fieldPickerHtml,
  mutateViewSections,
  normalizeViewSections,
  readDataViewFromEditor,
  sectionEditorHtml,
  tableColumns,
  tableNames,
};
