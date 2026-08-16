// data/query-engine.js —— 与消费方无关的只读查询 DSL。
import { normalizeDatabase } from '../store/database.js';

function cloneSafe(value) {
  if (value === undefined) return undefined;
  try { return structuredClone(value); } catch (_) { return JSON.parse(JSON.stringify(value)); }
}

function getPath(value, path) {
  const key = String(path || '').trim();
  if (!key) return value;
  const parts = key.replace(/\[(?:"([^"]+)"|'([^']+)'|([^\]]+))\]/g, (_, a, b, c) => `.${a || b || c}`)
    .split('.').map(item => item.trim()).filter(Boolean);
  let current = value;
  for (const part of parts) {
    if (current == null || typeof current !== 'object') return undefined;
    current = current[part];
  }
  return current;
}

function scalarEqual(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return a == null && b == null;
  return String(a) === String(b);
}

function asList(value) { return Array.isArray(value) ? value : [value]; }

function matchCondition(row, condition) {
  if (!condition || typeof condition !== 'object') return true;
  if (Array.isArray(condition.and)) return condition.and.every(item => matchCondition(row, item));
  if (Array.isArray(condition.or)) return condition.or.some(item => matchCondition(row, item));
  if (condition.not) return !matchCondition(row, condition.not);
  const actual = getPath(row, condition.field);
  const expected = condition.value;
  const op = String(condition.op || 'eq').toLowerCase();
  if (op === 'exists') return condition.value === false ? actual === undefined : actual !== undefined;
  if (op === 'eq') return scalarEqual(actual, expected);
  if (op === 'ne') return !scalarEqual(actual, expected);
  if (op === 'in') return asList(expected).some(item => scalarEqual(actual, item));
  if (op === 'not_in') return !asList(expected).some(item => scalarEqual(actual, item));
  if (op === 'contains') {
    if (Array.isArray(actual)) return actual.some(item => scalarEqual(item, expected));
    return String(actual == null ? '' : actual).includes(String(expected == null ? '' : expected));
  }
  if (op === 'overlaps') {
    const expectedList = asList(expected);
    return asList(actual).some(item => expectedList.some(want => scalarEqual(item, want)));
  }
  const left = Number(actual); const right = Number(expected);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  if (op === 'lt') return left < right;
  if (op === 'lte') return left <= right;
  if (op === 'gt') return left > right;
  if (op === 'gte') return left >= right;
  return false;
}

function projectRow(row, select) {
  const fields = Array.isArray(select) ? select.map(String).map(item => item.trim()).filter(Boolean) : [];
  if (!fields.length) return cloneSafe(row);
  const out = {};
  for (const field of fields) {
    const value = getPath(row, field);
    if (value !== undefined) out[field] = cloneSafe(value);
  }
  return out;
}

function compareRows(a, b, orderBy) {
  for (const item of orderBy) {
    const field = String(item && (item.field || item.path) || '').trim();
    if (!field) continue;
    const av = getPath(a, field); const bv = getPath(b, field);
    let cmp = 0;
    if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv;
    else cmp = String(av == null ? '' : av).localeCompare(String(bv == null ? '' : bv), 'zh-CN', { numeric: true });
    if (cmp) return String(item.direction || item.dir || 'asc').toLowerCase() === 'desc' ? -cmp : cmp;
  }
  return 0;
}

function queryDatabase(db, spec = {}, options = {}) {
  const normalized = normalizeDatabase(db);
  const tableName = String(spec.from || spec.table || '').trim();
  const table = normalized.tables[tableName];
  let rows = table && table.rows ? Object.keys(table.rows).map(key => cloneSafe(table.rows[key])) : [];
  if (spec.primaryKey !== undefined) {
    const row = table && table.rows ? table.rows[String(spec.primaryKey)] : undefined;
    rows = row ? [cloneSafe(row)] : [];
  }
  if (spec.where) rows = rows.filter(row => matchCondition(row, spec.where));
  const orderBy = Array.isArray(spec.orderBy) ? spec.orderBy : [];
  if (orderBy.length) rows.sort((a, b) => compareRows(a, b, orderBy));
  const total = rows.length;
  const offset = Math.max(0, Number(spec.offset) || 0);
  const limit = Number.isInteger(Number(spec.limit)) && Number(spec.limit) >= 0 ? Number(spec.limit) : undefined;
  rows = limit === undefined ? rows.slice(offset) : rows.slice(offset, offset + limit);
  rows = rows.map(row => projectRow(row, spec.select || spec.projection));
  return {
    rows,
    total,
    revision: Number(options.revision) || 0,
    nextCursor: limit !== undefined && offset + rows.length < total ? String(offset + rows.length) : null,
  };
}

export { cloneSafe, getPath, matchCondition, projectRow, queryDatabase };
