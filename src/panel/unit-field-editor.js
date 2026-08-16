// 单元字段编辑：树形按层钻入，JSON 长文本可直接改或粘贴后解析回字段树。

const FIELD_TYPE_OPTIONS = [
  ['string', '文本'],
  ['number', '数字'],
  ['boolean', '是否'],
  ['object', '对象'],
  ['array', '数组'],
];

const FIELD_TYPES = new Set(['string', 'number', 'boolean', 'object', 'array', 'map', 'any']);

function displayType(type) {
  return type === 'map' ? 'object' : type;
}

function sameDisplayedType(left, right) {
  return displayType(left) === displayType(right);
}

const editorUi = new Map();

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function encodeFieldPath(path) {
  return JSON.stringify(Array.isArray(path) ? path : []);
}

function parseFieldPath(raw) {
  try {
    const path = JSON.parse(String(raw || ''));
    return Array.isArray(path) ? path : null;
  } catch (_) {
    return null;
  }
}

function getFieldEditorUi(unitId) {
  const key = String(unitId || '');
  if (!editorUi.has(key)) editorUi.set(key, { focus: [], view: 'tree', jsonDraft: '', jsonError: '' });
  const ui = editorUi.get(key);
  if (!ui.view) ui.view = 'tree';
  return ui;
}

function setFieldEditorView(unitId, view) {
  const ui = getFieldEditorUi(unitId);
  ui.view = view === 'tree' ? 'tree' : 'json';
  if (ui.view === 'tree') {
    ui.jsonDraft = '';
    ui.jsonError = '';
  }
}

function stringifyUnitFields(fields) {
  return JSON.stringify(Array.isArray(fields) ? fields : [], null, 2);
}

function normalizePastedField(field, { requireKey = true } = {}) {
  const src = field && typeof field === 'object' && !Array.isArray(field) ? field : {};
  const type = FIELD_TYPES.has(src.type) ? src.type : 'string';
  const out = { type, desc: String(src.desc || ''), required: src.required !== false };
  if (requireKey) out.key = String(src.key || '').trim();
  if (type === 'array') {
    out.items = normalizePastedField(src.items && typeof src.items === 'object' ? src.items : { type: 'string' }, { requireKey: false });
  }
  if (type === 'map') {
    out.keyName = String(src.keyName || '').trim() || '名称';
    out.values = normalizePastedField(src.values && typeof src.values === 'object' ? src.values : { type: 'object' }, { requireKey: false });
  }
  if (type === 'object') {
    out.properties = (Array.isArray(src.properties) ? src.properties : [])
      .map(item => normalizePastedField(item, { requireKey: true }))
      .filter(item => item.key);
  }
  return out;
}

function parseUnitFieldsJson(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return { ok: true, fields: [] };
  let value;
  try {
    value = JSON.parse(raw);
  } catch (err) {
    return { ok: false, error: `JSON 解析失败：${err && err.message ? err.message : err}` };
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.fields)) {
    value = value.fields;
  }
  if (value && typeof value === 'object' && !Array.isArray(value) && String(value.key || '').trim()) {
    value = [value];
  }
  if (!Array.isArray(value)) return { ok: false, error: '根必须是字段数组，也可以是单个字段对象，或 { "fields": [...] }。' };
  return {
    ok: true,
    fields: value.map(item => normalizePastedField(item)).filter(item => item.key),
  };
}

function setFieldEditorFocus(unitId, path) {
  getFieldEditorUi(unitId).focus = Array.isArray(path) ? path.slice() : [];
}

function retreatFocusIfNeeded(unitId, fields) {
  const ui = getFieldEditorUi(unitId);
  if (!ui.focus.length) return;
  const node = getNodeAtPath(fields, ui.focus);
  if (node && canEnter(node)) return;
  const crumbs = buildCrumbs(fields, ui.focus);
  ui.focus = crumbs.length >= 2 ? crumbs[crumbs.length - 2].path.slice() : [];
}

function getNodeAtPath(fields, path) {
  if (!Array.isArray(fields) || !Array.isArray(path)) return null;
  if (!path.length) return { type: 'object', properties: fields };
  let node = fields;
  for (const seg of path) {
    if (node == null) return null;
    if (seg === 'properties' || seg === 'items' || seg === 'values') node = node[seg];
    else if (Array.isArray(node)) node = node[Number(seg)];
    else return null;
  }
  return node == null ? null : node;
}

function parentArrayAtPath(fields, path) {
  if (!Array.isArray(path) || !path.length) return null;
  const last = path[path.length - 1];
  if (typeof last !== 'number' && !/^\d+$/.test(String(last))) return null;
  if (path.length === 1) return Array.isArray(fields) ? fields : null;
  const parent = getNodeAtPath(fields, path.slice(0, -1));
  return Array.isArray(parent) ? parent : null;
}

function blankField(key = 'new_field') {
  return { key, type: 'string', desc: '', required: true };
}

function blankNameless(type = 'string') {
  return applyFieldType({ desc: '', required: true }, type);
}

function applyFieldType(node, type) {
  const next = FIELD_TYPES.has(type) ? type : 'string';
  node.type = next;
  delete node.properties;
  delete node.items;
  delete node.values;
  if (next !== 'map') delete node.keyName;
  if (next === 'object') node.properties = Array.isArray(node.properties) ? node.properties : [];
  if (next === 'array') node.items = blankNameless('string');
  if (next === 'map') {
    if (!String(node.keyName || '').trim()) node.keyName = '名称';
    node.values = { type: 'object', desc: '', required: true, properties: [] };
  }
  return node;
}

function addChildField(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'object') {
    if (!Array.isArray(node.properties)) node.properties = [];
    node.properties.push(blankField());
    return true;
  }
  if (node.type === 'map') {
    if (!node.values || typeof node.values !== 'object') node.values = { type: 'object', desc: '', required: true, properties: [] };
    if (node.values.type !== 'object') applyFieldType(node.values, 'object');
    if (!Array.isArray(node.values.properties)) node.values.properties = [];
    node.values.properties.push(blankField());
    return true;
  }
  if (node.type === 'array') {
    if (!node.items) node.items = blankNameless('object');
    if (node.items.type !== 'object') applyFieldType(node.items, 'object');
    if (!Array.isArray(node.items.properties)) node.items.properties = [];
    node.items.properties.push(blankField());
    return true;
  }
  return false;
}

function addChildAtFocus(fields, focus) {
  if (!Array.isArray(fields)) return false;
  if (!focus || !focus.length) {
    fields.push(blankField());
    return true;
  }
  return addChildField(getNodeAtPath(fields, focus));
}

function removeFieldAtPath(fields, path) {
  const list = parentArrayAtPath(fields, path);
  if (!list) return false;
  const index = Number(path[path.length - 1]);
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return false;
  list.splice(index, 1);
  return true;
}

function canEnter(field) {
  const type = field && field.type;
  return type === 'object' || type === 'map' || type === 'array';
}

function childCount(field) {
  if (!field) return 0;
  if (field.type === 'object') return (field.properties || []).length;
  if (field.type === 'map' && field.values && field.values.type === 'object') return (field.values.properties || []).length;
  if (field.type === 'array' && field.items && field.items.type === 'object') return (field.items.properties || []).length;
  return 0;
}

function childEntries(node, path) {
  if (!node) return [];
  if (node.type === 'object') {
    return (node.properties || []).map((field, index) => ({ field, path: [...path, 'properties', index] }));
  }
  if (node.type === 'map' && node.values && node.values.type === 'object') {
    return (node.values.properties || []).map((field, index) => ({ field, path: [...path, 'values', 'properties', index] }));
  }
  if (node.type === 'array' && node.items && node.items.type === 'object') {
    return (node.items.properties || []).map((field, index) => ({ field, path: [...path, 'items', 'properties', index] }));
  }
  return [];
}

function buildCrumbs(fields, focus) {
  const crumbs = [{ label: '全部字段', path: [] }];
  if (!Array.isArray(focus) || !focus.length) return crumbs;
  for (let i = 0; i < focus.length; i += 1) {
    const seg = focus[i];
    if (typeof seg !== 'number' && !/^\d+$/.test(String(seg))) continue;
    const path = focus.slice(0, i + 1);
    const node = getNodeAtPath(fields, path);
    crumbs.push({ label: String(node && node.key || `#${seg}`), path });
  }
  return crumbs;
}

function typeSelectHtml(type) {
  const current = displayType(type);
  return FIELD_TYPE_OPTIONS.map(([value, label]) => (
    `<option value="${value}" ${current === value ? 'selected' : ''}>${label}</option>`
  )).join('');
}

function typeLabel(type) {
  const hit = FIELD_TYPE_OPTIONS.find(item => item[0] === type);
  return hit ? hit[1] : '文本';
}

function crumbsHtml(fields, focus) {
  const crumbs = buildCrumbs(fields, focus);
  const parent = crumbs.length > 1 ? crumbs[crumbs.length - 2] : null;
  const back = parent
    ? `<button type="button" class="btn sm u-f-back u-f-crumb" data-fpath="${esc(encodeFieldPath(parent.path))}">← 返回上一级</button>`
    : '';
  const trail = crumbs.map((item, index) => {
    const last = index === crumbs.length - 1;
    const fpath = esc(encodeFieldPath(item.path));
    if (last) return `<span class="u-f-crumb is-current">${esc(item.label)}</span>`;
    return `<button type="button" class="u-f-crumb" data-fpath="${fpath}">${esc(item.label)}</button>`;
  }).join('<span class="u-f-crumb-sep">/</span>');
  const hint = focus.length
    ? `<div class="u-f-hint">正在编辑「${esc(crumbs[crumbs.length - 1].label)}」内部的字段。返回上一级用左边按钮，或点路径里的上一级名字。</div>`
    : '<div class="u-f-hint">对象和数组点「打开内部」编辑子字段。npc 这类对象打开后，看到的是每个人共用的那份结构。</div>';
  return `<div class="u-f-nav">${back}<nav class="u-f-crumbs">${trail}</nav></div>${hint}`;
}

function focusMetaHtml(node, path) {
  if (!path.length || !node) return '';
  const fpath = esc(encodeFieldPath(path));
  const mapExtra = node.type === 'map'
    ? `<label class="u-f-mini"><span>索引键名</span><input type="text" class="u-f-keyname" data-fpath="${fpath}" value="${esc(node.keyName || '名称')}" placeholder="正式名"></label>`
    : '';
  const arrayExtra = node.type === 'array'
    ? `<label class="u-f-mini"><span>元素类型</span><select class="u-f-type" data-fpath="${esc(encodeFieldPath([...path, 'items']))}">${typeSelectHtml(node.items && node.items.type)}</select></label>`
    : '';
  return `
    <div class="u-f-focus-meta">
      <label class="u-f-mini"><span>本层类型</span><select class="u-f-type" data-fpath="${fpath}">${typeSelectHtml(node.type)}</select></label>
      <label class="u-f-mini u-f-mini-wide"><span>本层说明</span><input type="text" class="u-f-desc" data-fpath="${fpath}" value="${esc(node.desc || '')}" placeholder="这一层是什么"></label>
      ${mapExtra}${arrayExtra}
    </div>`;
}

function fieldRowHtml(field, path) {
  const fpath = esc(encodeFieldPath(path));
  const enter = canEnter(field)
    ? `<button type="button" class="btn sm u-f-enter" data-fpath="${fpath}" title="打开这一层内部的子字段">打开内部${childCount(field) ? ` · ${childCount(field)}` : ''}</button>`
    : '<span class="u-f-enter-spacer"></span>';
  return `
    <div class="u-field-row" data-fpath="${fpath}">
      <input type="text" class="u-f-key" data-fpath="${fpath}" value="${esc(field && field.key || '')}" placeholder="字段名">
      <select class="u-f-type" data-fpath="${fpath}">${typeSelectHtml(field && field.type)}</select>
      <input type="text" class="u-f-desc" data-fpath="${fpath}" value="${esc(field && field.desc || '')}" placeholder="说明">
      ${enter}
      <button type="button" class="btn sm u-f-del" data-fpath="${fpath}" title="删除字段">✕</button>
    </div>`;
}

function emptyLayerHtml(node, focus) {
  if (!focus.length) return '<div class="muted">还没有字段。先加一个顶层字段；对象和数组用「打开内部」再配里面的结构。</div>';
  if (node && node.type === 'array' && node.items && node.items.type !== 'object') {
    return `<div class="muted">当前数组元素是${typeLabel(node.items.type)}，没有子字段。把元素类型改成「对象」后才能往元素上挂字段。</div>`;
  }
  if (node && node.type === 'map' && node.values && node.values.type !== 'object') {
    return `<div class="muted">当前取值不是对象，没有子字段。</div>`;
  }
  return '<div class="muted">这一层还没有子字段。</div>';
}

function viewTabsHtml(view) {
  const jsonOn = view === 'json';
  return `
    <div class="u-f-views" role="tablist">
      <button type="button" class="u-f-view ${jsonOn ? '' : 'is-on'}" data-view="tree">树形</button>
      <button type="button" class="u-f-view ${jsonOn ? 'is-on' : ''}" data-view="json">JSON</button>
    </div>`;
}

function renderUnitFieldJson(fields, options = {}) {
  const text = options.jsonError
    ? String(options.jsonDraft || '')
    : stringifyUnitFields(fields);
  const status = options.jsonError
    ? `<div class="u-f-json-status is-error">${esc(options.jsonError)}</div>`
    : '<div class="u-f-json-status">改完或粘贴后自动解析。根是字段数组；也可以贴单个字段，或 <code>{"fields":[...]}</code>。</div>';
  return `
    <div class="u-field-editor" data-view="json">
      ${viewTabsHtml('json')}
      <textarea class="u-f-json" spellcheck="false" rows="18">${esc(text)}</textarea>
      ${status}
    </div>`;
}

function renderUnitFieldTree(fields, options = {}) {
  const list = Array.isArray(fields) ? fields : [];
  const view = options.view === 'json' ? 'json' : 'tree';
  if (view === 'json') return renderUnitFieldJson(list, options);
  const focus = Array.isArray(options.focus) ? options.focus : [];
  const node = getNodeAtPath(list, focus);
  const entries = focus.length
    ? childEntries(node, focus)
    : list.map((field, index) => ({ field, path: [index] }));
  const rows = entries.length
    ? entries.map(item => fieldRowHtml(item.field, item.path)).join('')
    : emptyLayerHtml(node, focus);
  return `
    <div class="u-field-editor" data-view="tree" data-focus="${esc(encodeFieldPath(focus))}">
      ${viewTabsHtml('tree')}
      ${crumbsHtml(list, focus)}
      ${focusMetaHtml(node, focus)}
      <div class="u-field-layer">${rows}</div>
    </div>`;
}

export {
  FIELD_TYPE_OPTIONS,
  addChildAtFocus,
  addChildField,
  applyFieldType,
  blankField,
  buildCrumbs,
  canEnter,
  childCount,
  encodeFieldPath,
  getFieldEditorUi,
  getNodeAtPath,
  parseFieldPath,
  parseUnitFieldsJson,
  removeFieldAtPath,
  renderUnitFieldTree,
  retreatFocusIfNeeded,
  sameDisplayedType,
  setFieldEditorFocus,
  setFieldEditorView,
  stringifyUnitFields,
};
