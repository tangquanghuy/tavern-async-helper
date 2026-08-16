// data/view-engine.js —— 命名数据视图组装与确定性序列化。
import { stringify as stringifyYaml } from 'yaml';
import { cloneSafe, queryDatabase } from './query-engine.js';
import { filterRowsByHit } from './chat-scan.js';

const DEFAULT_MERGES = [
  { keys: ['start_time', 'end_time'], as: 'span', join: '-' },
  { keys: ['started_at', 'expected_end'], as: 'span', join: '-' },
  { keys: ['source_type', 'source_name'], as: 'source', join: '/' },
  { keys: ['target_type', 'target_name'], as: 'target', join: '/' },
  { keys: ['favorability', 'favorability_change'], as: 'fav', style: 'fav' },
  { keys: ['related_task', 'related_event'], as: 'related', join: ' + ' },
];

const DEFAULT_DROP_KEYS = ['updated_at', 'changed_at', 'next_update', 'scene_entry'];

const DEFAULT_OMIT_DEFAULTS = {
  source_type: ['witnessed'],
  status: ['confirmed', 'completed'],
  type: ['person'],
};

function resolveParams(value, params) {
  if (Array.isArray(value)) return value.map(item => resolveParams(item, params));
  if (!value || typeof value !== 'object') return value;
  if (Object.keys(value).length === 1 && Object.prototype.hasOwnProperty.call(value, '$param')) return cloneSafe(params[String(value.$param || '')]);
  const out = {};
  for (const key of Object.keys(value)) out[key] = resolveParams(value[key], params);
  return out;
}

function omitEmptyValue(value) {
  if (Array.isArray(value)) {
    const rows = value.map(omitEmptyValue).filter(item => item !== undefined);
    return rows.length ? rows : undefined;
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value)) {
      const next = omitEmptyValue(value[key]);
      if (next !== undefined) out[key] = next;
    }
    return Object.keys(out).length ? out : undefined;
  }
  if (value === undefined || value === null || value === '') return undefined;
  return value;
}

function isEmptyScalar(value) {
  return value === undefined || value === null || value === '';
}

function normalizeCompact(compact) {
  if (!compact) return null;
  const cfg = compact === true ? {} : (compact && typeof compact === 'object' ? compact : null);
  if (!cfg) return null;
  return {
    merges: Array.isArray(cfg.merges) ? cfg.merges : DEFAULT_MERGES,
    collapseControl: cfg.collapseControl !== false,
    omitDefaults: cfg.omitDefaults && typeof cfg.omitDefaults === 'object' ? cfg.omitDefaults : DEFAULT_OMIT_DEFAULTS,
    dropKeys: Array.isArray(cfg.dropKeys) ? cfg.dropKeys : DEFAULT_DROP_KEYS,
    tableRows: cfg.tableRows !== false,
  };
}

function joinMerge(values, rule) {
  const filled = values.filter(value => !isEmptyScalar(value));
  if (!filled.length) return undefined;
  if (rule.style === 'fav') {
    const base = values[0];
    const delta = values[1];
    if (isEmptyScalar(base)) return undefined;
    if (isEmptyScalar(delta) || Number(delta) === 0) return base;
    const num = Number(delta);
    const signed = Number.isFinite(num) ? `${num > 0 ? '+' : ''}${num}` : String(delta);
    return `${base}/${signed}`;
  }
  if (filled.length === 1) return filled[0];
  return filled.join(rule.join == null ? ':' : rule.join);
}

function collapseControl(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const status = value.status;
  const hasPrimary = !isEmptyScalar(value.primary_faction);
  const contesting = value.contesting_factions;
  const hasContesting = Array.isArray(contesting) ? contesting.length > 0 : !isEmptyScalar(contesting);
  if (!hasPrimary && !hasContesting) return isEmptyScalar(status) ? undefined : status;
  const out = {};
  if (!isEmptyScalar(status)) out.status = status;
  if (hasPrimary) out.primary_faction = value.primary_faction;
  if (hasContesting) out.contesting_factions = contesting;
  return Object.keys(out).length ? out : undefined;
}

function shouldOmitDefault(key, value, omitDefaults) {
  if (!omitDefaults || !Object.prototype.hasOwnProperty.call(omitDefaults, key)) return false;
  const expected = omitDefaults[key];
  const list = Array.isArray(expected) ? expected : [expected];
  return list.some(item => item === value);
}

function compactValue(value, cfg) {
  if (!cfg) return value;
  if (Array.isArray(value)) return value.map(item => compactValue(item, cfg));
  if (!value || typeof value !== 'object') return value;

  const dropKeys = new Set(Array.isArray(cfg.dropKeys) ? cfg.dropKeys : []);
  const consumed = new Set();
  const out = {};
  for (const rule of cfg.merges || []) {
    const keys = Array.isArray(rule.keys) ? rule.keys : [];
    if (keys.length < 2) continue;
    const present = keys.filter(key => Object.prototype.hasOwnProperty.call(value, key));
    if (!present.length) continue;
    const merged = joinMerge(keys.map(key => value[key]), rule);
    keys.forEach(key => consumed.add(key));
    if (merged !== undefined) out[String(rule.as || keys[0])] = compactValue(merged, cfg);
  }

  for (const key of Object.keys(value)) {
    if (consumed.has(key) || dropKeys.has(key)) continue;
    let next = value[key];
    if (cfg.collapseControl && key === 'control') next = collapseControl(next);
    else next = compactValue(next, cfg);
    if (shouldOmitDefault(key, next, cfg.omitDefaults)) continue;
    out[key] = next;
  }
  return out;
}

function isFlatScalar(value) {
  return value === null || value === undefined || ['string', 'number', 'boolean'].includes(typeof value);
}

function canTableize(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return false;
  if (!rows.every(item => item && typeof item === 'object' && !Array.isArray(item))) return false;
  const keys = [];
  const seen = new Set();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) { seen.add(key); keys.push(key); }
    }
  }
  return keys.length > 0 && rows.every(row => keys.every(key => !Object.prototype.hasOwnProperty.call(row, key) || isFlatScalar(row[key])));
}

function yamlQuote(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  const text = String(value);
  if (text === '') return '""';
  if (/[:#\[\]{},&*!|>'"%@`\n]|^\s|\s$/.test(text)) return JSON.stringify(text);
  return text;
}

function renderTableYaml(value, indent = 0, tableRows = true) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) {
    if (tableRows && canTableize(value)) {
      const keys = [];
      const seen = new Set();
      for (const row of value) {
        for (const key of Object.keys(row)) {
          if (!seen.has(key)) { seen.add(key); keys.push(key); }
        }
      }
      const lines = [`${pad}<${keys.join('|')}>`];
      for (const row of value) {
        lines.push(`${pad}${keys.map(key => yamlQuote(Object.prototype.hasOwnProperty.call(row, key) ? row[key] : '')).join('|')}`);
      }
      return lines.join('\n');
    }
    if (!value.length) return `${pad}[]`;
    return value.map(item => {
      if (item && typeof item === 'object') {
        const body = renderTableYaml(item, indent + 2, tableRows);
        if (!body.includes('\n') && (body.trim().startsWith('{') || body.trim().startsWith('[') || body.trim().startsWith('<'))) {
          return `${pad}- ${body.trim()}`;
        }
        return `${pad}-\n${body}`;
      }
      return `${pad}- ${yamlQuote(item)}`;
    }).join('\n');
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (!keys.length) return `${pad}{}`;
    if (keys.every(key => isFlatScalar(value[key]))) {
      return `${pad}{${keys.map(key => `${key}: ${yamlQuote(value[key])}`).join(', ')}}`;
    }
    return keys.map(key => {
      const inner = value[key];
      if (inner && typeof inner === 'object') {
        const body = renderTableYaml(inner, indent + 2, tableRows);
        if (!body.includes('\n') && (body.trim().startsWith('{') || body.trim().startsWith('[') || body.trim().startsWith('<'))) {
          return `${pad}${key}: ${body.trim()}`;
        }
        return `${pad}${key}:\n${body}`;
      }
      return `${pad}${key}: ${yamlQuote(inner)}`;
    }).join('\n');
  }
  return `${pad}${yamlQuote(value)}`;
}

function aliasRow(row, aliases = {}, fieldOrder = []) {
  const ordered = Array.isArray(fieldOrder) && fieldOrder.length ? fieldOrder : Object.keys(row || {});
  const out = {};
  for (const field of ordered) {
    if (!Object.prototype.hasOwnProperty.call(row || {}, field)) continue;
    out[String(aliases[field] || field)] = cloneSafe(row[field]);
  }
  for (const field of Object.keys(row || {})) {
    if (ordered.includes(field)) continue;
    out[String(aliases[field] || field)] = cloneSafe(row[field]);
  }
  return out;
}

function rewriteFieldOrder(order, merges) {
  if (!Array.isArray(order) || !order.length) return order;
  const rules = Array.isArray(merges) ? merges : [];
  const skip = new Set();
  for (const rule of rules) (rule.keys || []).forEach(key => skip.add(key));
  const out = [];
  const inserted = new Set();
  for (const field of order) {
    const rule = rules.find(item => Array.isArray(item.keys) && item.keys.includes(field));
    if (rule) {
      const as = String(rule.as || field);
      if (!inserted.has(as)) { out.push(as); inserted.add(as); }
      continue;
    }
    if (skip.has(field)) continue;
    out.push(field);
  }
  return out;
}

function findView(views, id) {
  return (Array.isArray(views) ? views : []).find(view => view && String(view.id || '') === String(id || '')) || null;
}

function normalizeHitFilter(raw) {
  if (!raw) return null;
  const cfg = raw === true ? {} : (raw && typeof raw === 'object' ? raw : null);
  if (!cfg) return null;
  return {
    field: String(cfg.field || 'name').trim() || 'name',
    floors: Math.max(1, Number(cfg.floors) || 5),
  };
}

function executeDataView(db, view, params = {}, options = {}) {
  if (!view || typeof view !== 'object') return { ok: false, viewId: '', data: {}, rows: [], total: 0, revision: Number(options.revision) || 0, errors: ['view_not_found'] };
  const sections = Array.isArray(view.sections) && view.sections.length
    ? view.sections
    : [{ key: view.rootKey || view.name || view.id || 'data', query: view.query || { from: view.from, select: view.select, where: view.where, orderBy: view.orderBy, limit: view.limit }, fieldAliases: view.fieldAliases, fieldOrder: view.fieldOrder }];
  const serializer = Object.assign({}, view.serializer || {}, options.serializer || {});
  const compactCfg = normalizeCompact(serializer.compact);
  const hitFilter = normalizeHitFilter(serializer.hitFilter);
  let chatText = '';
  if (hitFilter) {
    if (typeof options.chatText === 'string') chatText = options.chatText;
    else if (typeof options.getRecentChatText === 'function') chatText = String(options.getRecentChatText(hitFilter.floors) || '');
    else if (typeof serializer.getRecentChatText === 'function') chatText = String(serializer.getRecentChatText(hitFilter.floors) || '');
  }
  const body = {};
  let total = 0;
  const errors = [];
  for (const section of sections) {
    const key = String(section && (section.key || section.name) || '').trim();
    if (!key) continue;
    const spec = resolveParams(section.query || {}, params);
    const result = queryDatabase(db, spec, options);
    total += result.total;
    const aliases = Object.assign({}, section.fieldAliases || {});
    const baseOrder = section.fieldOrder || spec.select || spec.projection || [];
    const fieldOrder = compactCfg ? rewriteFieldOrder(baseOrder, compactCfg.merges) : baseOrder;
    let rows = result.rows.map(row => (compactCfg ? compactValue(cloneSafe(row), compactCfg) : cloneSafe(row)));
    if (hitFilter) rows = filterRowsByHit(rows, hitFilter.field, chatText);
    body[key] = rows.map(row => aliasRow(row, aliases, fieldOrder));
  }
  const rootKey = String(view.rootKey || '').trim();
  let data = rootKey ? { [rootKey]: body } : body;
  if (serializer.omitEmpty !== false) data = omitEmptyValue(data) || {};
  return { ok: !errors.length, viewId: String(view.id || ''), data, rows: sections.length === 1 ? (Object.values(body)[0] || []) : [], total, revision: Number(options.revision) || 0, errors };
}

function serializeDataView(result, serializer = {}) {
  const format = String(serializer.format || 'yaml').toLowerCase();
  const includeMeta = serializer.includeMeta === true;
  const compactCfg = normalizeCompact(serializer.compact);
  const payload = includeMeta
    ? { viewId: result.viewId, revision: result.revision, total: result.total, data: result.data }
    : result.data;
  if (!payload || (typeof payload === 'object' && !Object.keys(payload).length)) return '';
  if (format === 'json') return JSON.stringify(payload, null, 2);
  if (format === 'text') return typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  if (compactCfg && compactCfg.tableRows) return renderTableYaml(payload, 0, true).trim();
  return stringifyYaml(payload, { aliasDuplicateObjects: false, lineWidth: Number(serializer.lineWidth) || 0 }).trim();
}

export {
  aliasRow,
  compactValue,
  executeDataView,
  findView,
  normalizeCompact,
  normalizeHitFilter,
  omitEmptyValue,
  renderTableYaml,
  resolveParams,
  serializeDataView,
};
