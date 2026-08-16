// panel/worldbook-binding-editor.js —— 世界书绑定可视化表单（视图→内容，表.字段→关键字）。

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function optionList(values, selected, emptyLabel) {
  const list = Array.isArray(values) ? values : [];
  const cur = String(selected == null ? '' : selected);
  const opts = [`<option value="">${esc(emptyLabel || '请选择')}</option>`]
    .concat(list.map(v => {
      const id = String(v && (v.id != null ? v.id : v) || '');
      const label = String(v && (v.label != null ? v.label : (v.name != null ? `${v.name}（${v.id}）` : v)) || id);
      return `<option value="${esc(id)}" ${id === cur ? 'selected' : ''}>${esc(label)}</option>`;
    }));
  if (cur && !list.some(v => String(v && (v.id != null ? v.id : v) || '') === cur)) {
    opts.push(`<option value="${esc(cur)}" selected>${esc(cur)}（当前）</option>`);
  }
  return opts.join('');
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

function parseViewIdFromContent(content) {
  const m = String(content || '').match(/\{\{\s*acu_view\s*::\s*([^}:|\s]+)/i);
  return m ? String(m[1] || '').trim() : '';
}

function macroForView(viewId) {
  const id = String(viewId || '').trim();
  return id ? `{{acu_view::${id}}}` : '';
}

/** 在已有 content（可含标签说明）里替换视图宏；没有宏时才整段写成裸宏。 */
function replaceViewMacroInContent(content, viewId) {
  const macro = macroForView(viewId);
  const text = String(content || '');
  if (!macro) return text;
  if (/\{\{\s*acu_view\s*::/i.test(text)) {
    return text.replace(/\{\{\s*acu_view\s*::\s*[^}]*\}\}/i, macro);
  }
  return macro;
}

function worldbookBindingCardHtml(item, db, views, options = {}) {
  const id = String(item && item.id || '');
  const activation = item && item.activation === 'selective' ? 'selective' : 'constant';
  const table = item && item.keysQuery && item.keysQuery.from || '';
  const field = item && item.keysQuery && item.keysQuery.field || 'name';
  const content = String(item && item.content || '');
  const viewId = parseViewIdFromContent(content);
  const customContent = !viewId;
  const persistLevels = options.persistLevels && typeof options.persistLevels === 'object' ? options.persistLevels : {};
  const sourceLevel = table && persistLevels[table] === 'character' ? 'character' : 'chat';
  const scopeLabel = activation === 'selective'
    ? (table ? (sourceLevel === 'character' ? '跨聊天投影' : '当前聊天投影') : '当前聊天投影')
    : '当前库投影';
  const viewOptions = (Array.isArray(views) ? views : []).map(v => ({
    id: v.id,
    name: v.name || v.id,
  }));
  const columns = tableColumns(db, table);
  const fieldChoices = columns.length ? columns : (field ? [field] : ['name']);
  const title = String(item && item.entryComment || id);
  const enabled = !(item && item.enabled === false);
  const summaryBits = [
    enabled ? '酒馆启用' : '酒馆停用',
    viewId || (content ? '自定义 content' : '未选视图'),
    activation === 'selective' && table ? `${table}.${field}` : '',
  ].filter(Boolean);
  const lampCls = activation === 'constant' ? 'lamp-const' : 'lamp-key';
  const lampTitle = activation === 'constant' ? '常驻激活' : '关键词激活';
  const iconHtml = activation === 'constant' ? '<span class="entry-icon" title="常驻">⚙</span>' : '';

  return `<article class="db-config-card wb-card${enabled ? '' : ' is-off'}" data-binding-id="${esc(id)}">
    <div class="wb-card-head">
      <label class="sw" title="酒馆启用这条映射条目" data-stop-toggle>
        <input type="checkbox" class="wb-bind-en" data-id="${esc(id)}" ${enabled ? 'checked' : ''}>
        <span class="tk"></span><span class="th"></span>
      </label>
      <span class="entry-lamp ${lampCls}" title="${esc(lampTitle)}"></span>
      ${iconHtml}
      <button type="button" class="wb-card-toggle" data-act="toggleWorldbookBinding" data-id="${esc(id)}">
        <span class="wb-card-copy">
          <strong>${esc(title)}</strong>
          <small>${esc(summaryBits.join(' · ') || '未配置')}</small>
          <small class="db-table-scope ${sourceLevel === 'character' ? 'is-character' : 'is-chat'}">${esc(scopeLabel)}</small>
        </span>
      </button>
      <button type="button" class="btn sm danger" data-act="deleteWorldbookBinding" data-id="${esc(id)}">删除</button>
    </div>
    <div class="wb-binding-form" data-role="worldbookBindingForm" hidden>
      <div class="wb-row">
        <label class="fld"><span>条目标题</span><input type="text" data-wb-comment value="${esc(item && item.entryComment || '')}" placeholder="世界书 comment"></label>
        <label class="fld"><span>激活</span>
          <select data-wb-activation>
            <option value="constant" ${activation === 'constant' ? 'selected' : ''}>常驻（蓝灯）</option>
            <option value="selective" ${activation === 'selective' ? 'selected' : ''}>关键词（绿灯）</option>
          </select>
        </label>
        <label class="fld"><span>视图</span>
          <select data-wb-view>
            ${optionList(viewOptions, viewId, '自定义…')}
          </select>
        </label>
      </div>
      <label class="fld wb-content-field" ${customContent ? '' : 'hidden'}>
        <span>content</span>
        <input type="text" data-wb-content value="${esc(content)}" placeholder="{{acu_view::视图id}}">
      </label>
      <input type="hidden" data-wb-content-shadow value="${esc(content)}">
      <div class="wb-keys" data-role="wbKeys" ${activation === 'selective' ? '' : 'hidden'}>
        <label class="fld"><span>关键字表</span><select data-wb-from>${optionList(tableNames(db), table, '选择表')}</select></label>
        <label class="fld"><span>字段</span><select data-wb-field>${optionList(fieldChoices, field, '选择字段')}</select></label>
        <label class="fld"><span>世界书（可空）</span><input type="text" data-wb-book value="${esc(item && item.bookName || '')}" placeholder="默认角色卡主世界书"></label>
      </div>
      <div class="dv-section-actions">
        <button type="button" class="btn sm primary" data-act="saveWorldbookBindingForm" data-id="${esc(id)}">保存</button>
      </div>
      <details class="wb-advanced">
        <summary>高级 JSON</summary>
        <textarea class="wb-binding-json" rows="8">${esc(JSON.stringify(item, null, 2))}</textarea>
        <button type="button" class="btn sm" data-act="saveWorldbookBinding" data-id="${esc(id)}">保存 JSON</button>
      </details>
    </div>
  </article>`;
}

function readWorldbookBindingFromForm(card, fallback) {
  const base = fallback && typeof fallback === 'object' ? JSON.parse(JSON.stringify(fallback)) : {};
  if (!card) return base;
  const form = card.querySelector('[data-role="worldbookBindingForm"]');
  if (!form) return base;
  const entryComment = String(form.querySelector('[data-wb-comment]') && form.querySelector('[data-wb-comment]').value || '').trim();
  const activation = String(form.querySelector('[data-wb-activation]') && form.querySelector('[data-wb-activation]').value || 'constant') === 'selective'
    ? 'selective'
    : 'constant';
  const viewId = String(form.querySelector('[data-wb-view]') && form.querySelector('[data-wb-view]').value || '').trim();
  const contentInput = form.querySelector('[data-wb-content]');
  const shadow = form.querySelector('[data-wb-content-shadow]');
  let content = '';
  if (viewId) {
    const prev = String(contentInput && contentInput.value || shadow && shadow.value || base.content || '');
    content = replaceViewMacroInContent(prev, viewId);
  } else {
    content = String(contentInput && contentInput.value || shadow && shadow.value || '').trim();
  }
  const bookName = String(form.querySelector('[data-wb-book]') && form.querySelector('[data-wb-book]').value || '').trim();
  const from = String(form.querySelector('[data-wb-from]') && form.querySelector('[data-wb-from]').value || '').trim();
  const field = String(form.querySelector('[data-wb-field]') && form.querySelector('[data-wb-field]').value || 'name').trim() || 'name';
  const next = {
    ...base,
    id: base.id,
    enabled: base.enabled !== false,
    bookName,
    entryComment: entryComment || base.entryComment || base.id,
    activation,
    content: content || base.content || '',
    mode: 'ensure',
  };
  if (activation === 'selective' && from) {
    next.keysQuery = Object.assign({}, base.keysQuery && typeof base.keysQuery === 'object' ? base.keysQuery : {}, {
      from,
      field,
    });
  } else {
    delete next.keysQuery;
  }
  return next;
}

function syncWorldbookBindingFormUi(card) {
  if (!card) return;
  const form = card.querySelector('[data-role="worldbookBindingForm"]');
  if (!form) return;
  const activation = String(form.querySelector('[data-wb-activation]') && form.querySelector('[data-wb-activation]').value || 'constant');
  const keys = form.querySelector('[data-role="wbKeys"]');
  if (keys) keys.hidden = activation !== 'selective';
  const viewSel = form.querySelector('[data-wb-view]');
  const contentEl = form.querySelector('[data-wb-content]');
  const contentField = form.querySelector('.wb-content-field');
  const shadow = form.querySelector('[data-wb-content-shadow]');
  const viewId = viewSel ? String(viewSel.value || '').trim() : '';
  if (contentField) contentField.hidden = !!viewId;
  if (viewId) {
    const prev = String(shadow && shadow.value || contentEl && contentEl.value || '');
    const macroWrapped = replaceViewMacroInContent(prev, viewId);
    if (contentEl) contentEl.value = macroWrapped;
    if (shadow) shadow.value = macroWrapped;
  }
  const lamp = card.querySelector('.entry-lamp');
  if (lamp) {
    lamp.classList.toggle('lamp-const', activation !== 'selective');
    lamp.classList.toggle('lamp-key', activation === 'selective');
    lamp.title = activation === 'selective' ? '关键词激活' : '常驻激活';
  }
  let icon = card.querySelector('.entry-icon');
  if (activation === 'selective') {
    if (icon) icon.remove();
  } else if (!icon) {
    if (lamp) lamp.insertAdjacentHTML('afterend', '<span class="entry-icon" title="常驻">⚙</span>');
  }
}

export {
  worldbookBindingCardHtml,
  readWorldbookBindingFromForm,
  syncWorldbookBindingFormUi,
  parseViewIdFromContent,
  replaceViewMacroInContent,
  macroForView,
};
