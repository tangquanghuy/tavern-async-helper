// panel/prompt-preset-editor.js — v2 contract on top of the original head / middle blocks / tail editor layout.
import { PROMPT_ROLES, PROMPT_STRUCTURE_VERSION } from '../config/defaults.js';

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function clone(value) { return JSON.parse(JSON.stringify(value)); }

const ICON = {
  pin: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M8 4h8l-1 6 3 3H6l3-3-1-6Z"/><path d="M12 13v7"/></svg>',
  grip: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="8" cy="7" r="1.4"/><circle cx="16" cy="7" r="1.4"/><circle cx="8" cy="12" r="1.4"/><circle cx="16" cy="12" r="1.4"/><circle cx="8" cy="17" r="1.4"/><circle cx="16" cy="17" r="1.4"/></svg>',
  caret: '<svg class="entry-caret" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="m7 10 5 5 5-5"/></svg>',
  del: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13M10 11v5m4-5v5"/></svg>',
};

function boundUnitContracts(presetName, units = []) {
  return (Array.isArray(units) ? units : [])
    .filter(unit => unit && unit.impl && unit.impl.type === 'sub' && unit.impl.sub && unit.impl.sub.presetName === presetName)
    .map(unit => ({
      unitId: String(unit.id || ''),
      unitName: String(unit.name || unit.id || ''),
      responseMode: String(unit.impl.sub.responseMode || 'json'),
      fields: clone(unit.impl.sub.format && Array.isArray(unit.impl.sub.format.fields) ? unit.impl.sub.format.fields : []),
    }));
}

function buildPromptPresetEditorModel(presetName, preset, units = []) {
  const source = preset && typeof preset === 'object' ? preset : {};
  return {
    presetName: String(presetName || ''),
    promptStructureVersion: source.promptStructureVersion || PROMPT_STRUCTURE_VERSION,
    sections: [
      { id: 'head', title: '主提示词', editable: true, role: source.head && source.head.role || 'system', content: source.head && source.head.content || '' },
      { id: 'modules', title: '提示词板块', editable: true, modules: clone(Array.isArray(source.modules) ? source.modules : []) },
      { id: 'formatPrompt', title: '格式要求', editable: true, role: source.formatPrompt && source.formatPrompt.role || 'system', content: source.formatPrompt && source.formatPrompt.content || '' },
      { id: 'unitOutputContract', title: '绑定单元返回字段', editable: false, contracts: boundUnitContracts(presetName, units) },
      { id: 'tail', title: '最终确认', editable: true, role: source.tail && source.tail.role || 'assistant', content: source.tail && source.tail.content || '' },
    ],
  };
}

function roleSelect(role, attr, className = '') {
  const current = PROMPT_ROLES.includes(role) ? role : 'system';
  return `<select class="${esc(className)}" ${attr} title="该提示词板块的发送身份" style="width:auto;min-width:92px">${PROMPT_ROLES.map(item => `<option value="${item}"${item === current ? ' selected' : ''}>${item}</option>`).join('')}</select>`;
}

function fieldRows(fields, depth = 0) {
  return (Array.isArray(fields) ? fields : []).map(field => {
    const required = field && field.required === false ? '可选' : '必填';
    const row = `<div class="pm-field-row" style="--pm-depth:${depth}"><code>${esc(field && field.key || '(items)')}</code><span>${esc(field && field.type || 'string')}</span><span>${required}</span><span>${esc(field && field.desc || '')}</span></div>`;
    let nested = '';
    if (field && field.type === 'object') nested = fieldRows(field.properties, depth + 1);
    if (field && field.type === 'array' && field.items && field.items.type === 'object') nested = fieldRows(field.items.properties, depth + 1);
    return row + nested;
  }).join('');
}

function contractDetails(contract) {
  return `<details class="pm-unit-contract" data-unit-id="${esc(contract.unitId)}"><summary><strong>${esc(contract.unitName)}</strong><span class="pm-contract-open">查看字段</span></summary><div class="pm-contract-body"><div class="pm-field-head"><span>字段</span><span>类型</span><span>要求</span><span>说明</span></div>${fieldRows(contract.fields) || '<div class="muted" style="padding:12px">该单元没有机器字段。</div>'}<div class="pm-contract-foot"><button type="button" class="btn sm" data-act="gotoUnit" data-unit-id="${esc(contract.unitId)}">前往单元修改</button></div></div></details>`;
}

function fixedCard(id, title, role, content, bodyHtml, extraClass = '') {
  return `<div class="card pm-fixed pm-collapsed ${esc(extraClass)}" data-pm="${esc(id)}">
    <div class="row pm-row" style="flex-wrap:nowrap;align-items:center;gap:8px">
      <span class="pm-lock" title="固定位置">${ICON.pin}</span>
      <button type="button" class="pm-caret" data-act="pmToggle" title="展开/收起">${ICON.caret}</button>
      <div class="pm-title" data-act="pmToggle">${esc(title)}</div>
      ${roleSelect(role, `data-preset-block-role="${esc(id)}"`)}
    </div>
    <div class="pm-cardbody">${content !== null ? `<textarea data-preset-block-content="${esc(id)}" rows="5">${esc(content || '')}</textarea>` : ''}${bodyHtml || ''}</div>
  </div>`;
}

function specialModuleCard(item, title, hint, body = '') {
  return `<div class="card pm-body" data-mid="${esc(item.id)}" data-module-id="${esc(item.id)}">
    <div class="row pm-row" style="flex-wrap:nowrap;align-items:center;gap:8px">
      <span class="m-grip" title="拖动排序">${ICON.grip}</span>
      <div style="flex:1;min-width:0"><div style="font-weight:600">${esc(title)}</div><div class="muted" style="font-size:12px;margin-top:2px">${esc(hint)}</div></div>
      ${roleSelect(item.role, 'data-module-role', 'm-role')}
      <label class="sw"><input type="checkbox" class="m-en" data-module-enabled${item.enabled === false ? '' : ' checked'}><span class="tk"></span><span class="th"></span></label>
    </div>${body}
  </div>`;
}

function moduleCard(item) {
  const kind = item && item.kind || 'task';
  if (kind === 'worldbook') return specialModuleCard(item, item.name || '世界书条目', '按当前世界书方案筛选后放入这个位置。');
  if (kind === 'tools') return specialModuleCard(item, item.name || '工具清单', '运行时把该单元可用的工具说明放入这个位置。');
  if (kind === 'body') return specialModuleCard(item, item.name || '待处理内容', '运行时把该单元可见的最近正文放入这个位置；实际包装标签在请求预览中核对。');
  return `<div class="card pm-collapsed" data-mid="${esc(item.id)}" data-module-id="${esc(item.id)}">
    <div class="row pm-row" style="flex-wrap:nowrap;align-items:center;gap:8px">
      <span class="m-grip" title="拖动排序">${ICON.grip}</span>
      <button type="button" class="pm-caret" data-act="pmToggle" title="展开/收起">${ICON.caret}</button>
      <input type="text" class="m-name" data-module-name value="${esc(item.name || '')}" style="flex:1;min-width:120px" aria-label="提示词板块名称">
      ${roleSelect(item.role, 'data-module-role', 'm-role')}
      <label class="sw"><input type="checkbox" class="m-en" data-module-enabled${item.enabled === false ? '' : ' checked'}><span class="tk"></span><span class="th"></span></label>
      <button type="button" class="m-del" title="删除提示词板块">${ICON.del}</button>
    </div>
    <div class="pm-cardbody"><textarea class="m-content" data-module-content rows="4" placeholder="写入这一提示词板块的内容">${esc(item.content || '')}</textarea></div>
  </div>`;
}

function promptPresetEditorHtml(model) {
  const sections = Object.fromEntries((model && model.sections || []).map(section => [section.id, section]));
  const head = sections.head || {};
  const modules = sections.modules && sections.modules.modules || [];
  const format = sections.formatPrompt || {};
  const contract = sections.unitOutputContract || { contracts: [] };
  const tail = sections.tail || {};

  const headCard = fixedCard('head', '主提示词（头部）', head.role, head.content, '');
  const middleCards = modules.map(moduleCard).join('');
  const contracts = (contract.contracts || []).map(contractDetails).join('') || '<div class="muted">当前预设没有绑定的 sub 单元。</div>';
  const formatExtra = `<div class="pm-format-section"><div class="pm-subhead"><strong>单元返回字段</strong></div><div class="pm-contract-list">${contracts}</div></div>`;
  const formatCard = fixedCard('formatPrompt', '格式要求', format.role, format.content, formatExtra);
  const tailCard = fixedCard('tail', '尾部', tail.role, tail.content, '');

  return `<div class="prompt-preset-v2" data-preset="${esc(model && model.presetName || '')}">${headCard}${middleCards}<button type="button" class="btn" data-act="addModule" style="border-style:dashed">＋ 新增提示词板块</button>${formatCard}${tailCard}</div>`;
}

function updatePromptPresetBlock(preset, blockId, patch = {}) {
  if (!['head', 'formatPrompt', 'tail'].includes(blockId)) return clone(preset || {});
  const next = clone(preset || {});
  const current = next[blockId] && typeof next[blockId] === 'object' ? next[blockId] : {};
  next[blockId] = {
    role: PROMPT_ROLES.includes(patch.role) ? patch.role : (PROMPT_ROLES.includes(current.role) ? current.role : (blockId === 'tail' ? 'assistant' : 'system')),
    content: patch.content !== undefined ? String(patch.content) : String(current.content || ''),
  };
  next.promptStructureVersion = PROMPT_STRUCTURE_VERSION;
  delete next.format;
  return next;
}

function reorderPresetModules(preset, orderedIds = []) {
  const next = clone(preset || {});
  const modules = Array.isArray(next.modules) ? next.modules : [];
  const byId = new Map(modules.map(item => [String(item && item.id || ''), item]));
  const ordered = [];
  for (const id of orderedIds) if (byId.has(String(id))) { ordered.push(byId.get(String(id))); byId.delete(String(id)); }
  next.modules = ordered.concat([...byId.values()]);
  return next;
}

export { boundUnitContracts, buildPromptPresetEditorModel, promptPresetEditorHtml, reorderPresetModules, updatePromptPresetBlock };