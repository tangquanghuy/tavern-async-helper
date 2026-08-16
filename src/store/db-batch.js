// store/db-batch.js — pure safe-path mapping and atomic multi-module database application.
import { applyEntityPatches } from '../runtime/entity-patch.js';
import { applyTableDefinitions, createTable, getRow, normalizeDatabase, selectRows, writeRow } from './database.js';

const BLOCKED_PATH_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

function cloneSafe(value) {
  try { return structuredClone(value); } catch (_) { return JSON.parse(JSON.stringify(value)); }
}

function safePathSegments(path) {
  const parts = String(path || '').split('.').map(item => item.trim()).filter(Boolean);
  if (!parts.length || parts.some(item => BLOCKED_PATH_SEGMENTS.has(item))) return [];
  return parts;
}

function getPath(value, path) {
  const parts = safePathSegments(path);
  if (!parts.length) return undefined;
  let current = value;
  for (const part of parts) {
    if (current == null || (typeof current !== 'object' && !Array.isArray(current))) return undefined;
    if (!Object.prototype.hasOwnProperty.call(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

function hasUsablePrimaryKey(value) {
  return value !== undefined && value !== null && String(value) !== '';
}

function resolveDbRows(module, fields) {
  const target = module && module.dbTarget && typeof module.dbTarget === 'object' ? module.dbTarget : {};
  const table = String(target.table || '').trim();
  const rowMode = target.rowMode === 'batch' ? 'batch' : 'single';
  const strategy = target.writeStrategy === 'append' ? 'append' : 'overwrite';
  const mappings = Array.isArray(target.values) ? target.values : [];
  const source = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {};
  const errors = [];
  if (!table) errors.push({ code: 'table_required', path: 'dbTarget.table' });
  if (!String(target.primaryKeyFrom || '').trim()) errors.push({ code: 'primary_key_path_required', path: 'dbTarget.primaryKeyFrom' });
  if (!mappings.length) errors.push({ code: 'value_mapping_required', path: 'dbTarget.values' });
  if (errors.length) return { ok: false, table, rowMode, strategy, rows: [], errors };

  let items;
  if (rowMode === 'batch') {
    const rowsFrom = String(target.rowsFrom || '').trim();
    if (!rowsFrom) return { ok: false, table, rowMode, strategy, rows: [], errors: [{ code: 'rows_path_required', path: 'dbTarget.rowsFrom' }] };
    items = getPath(source, rowsFrom);
    if (!Array.isArray(items)) return { ok: false, table, rowMode, strategy, rows: [], errors: [{ code: 'rows_source_not_array', path: rowsFrom }] };
  } else items = [source];

  const rows = [];
  const seen = new Set();
  items.forEach((item, index) => {
    const basePath = rowMode === 'batch' ? `rows[${index}]` : 'fields';
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      errors.push({ code: 'row_not_object', path: basePath });
      return;
    }
    const primaryKey = getPath(item, target.primaryKeyFrom);
    if (!hasUsablePrimaryKey(primaryKey)) {
      errors.push({ code: 'primary_key_missing', path: `${basePath}.${target.primaryKeyFrom}` });
      return;
    }
    const key = String(primaryKey);
    if (seen.has(key)) {
      errors.push({ code: 'duplicate_primary_key', path: `${basePath}.${target.primaryKeyFrom}`, value: key });
      return;
    }
    seen.add(key);
    const values = {};
    for (const [mappingIndex, mapping] of mappings.entries()) {
      const column = String(mapping && mapping.column || '').trim();
      const from = String(mapping && mapping.from || '').trim();
      if (!column || !from) {
        errors.push({ code: 'mapping_invalid', path: `dbTarget.values[${mappingIndex}]` });
        continue;
      }
      const mapped = getPath(item, from);
      if (mapped === undefined) {
        errors.push({ code: 'mapping_value_missing', path: `${basePath}.${from}`, column });
        continue;
      }
      values[column] = cloneSafe(mapped);
    }
    rows.push({ primaryKey, values });
  });
  return { ok: errors.length === 0, table, rowMode, strategy, rows: errors.length ? [] : rows, errors };
}

function writeRows(db, table, rows, strategy = 'overwrite', tableDefinitions) {
  const original = normalizeDatabase(db);
  const name = String(table || '').trim();
  const sourceRows = Array.isArray(rows) ? rows : [];
  const errors = [];
  const seen = new Set();
  if (!name) errors.push({ code: 'table_required', path: 'table' });
  sourceRows.forEach((row, index) => {
    if (!row || !hasUsablePrimaryKey(row.primaryKey)) errors.push({ code: 'primary_key_missing', path: `rows[${index}].primaryKey` });
    const key = row && hasUsablePrimaryKey(row.primaryKey) ? String(row.primaryKey) : '';
    if (key && seen.has(key)) errors.push({ code: 'duplicate_primary_key', path: `rows[${index}].primaryKey`, value: key });
    if (key) seen.add(key);
    if (!row || !row.values || typeof row.values !== 'object' || Array.isArray(row.values)) errors.push({ code: 'row_values_invalid', path: `rows[${index}].values` });
  });
  if (errors.length) return { ok: false, database: original, rowCount: 0, errors };
  let next = original;
  if (!next.tables[name]) {
    const declared = (Array.isArray(tableDefinitions) ? tableDefinitions : []).filter(item => item && item.name === name);
    if (declared.length) next = applyTableDefinitions(next, declared);
    else {
      const sampleValues = sourceRows.length ? sourceRows[0].values : {};
      const columns = [{ name: '__pk__', type: 'string' }, ...Object.keys(sampleValues).map(column => {
        const value = sampleValues[column];
        const type = Array.isArray(value) ? 'array' : (value && typeof value === 'object' ? 'object' : (typeof value === 'number' ? 'number' : (typeof value === 'boolean' ? 'boolean' : 'string')));
        return { name: column, type };
      })];
      next = createTable(next, { name, columns, primaryKey: '__pk__' });
    }
  }
  for (const row of sourceRows) next = writeRow(next, name, row.primaryKey, row.values, strategy);
  return { ok: true, database: next, rowCount: sourceRows.length, errors: [] };
}

function projectRow(row, projection) {
  if (!row || typeof row !== 'object') return row;
  const columns = (Array.isArray(projection) ? projection : []).map(item => String(item || '').trim()).filter(Boolean);
  if (!columns.length) return cloneSafe(row);
  const out = {};
  for (const column of columns) if (Object.prototype.hasOwnProperty.call(row, column)) out[column] = cloneSafe(row[column]);
  return out;
}

function executeDatabaseQuery(db, query = {}) {
  const table = String(query.table || '').trim();
  const op = ['all', 'get', 'where'].includes(query.op) ? query.op : 'all';
  const limit = Number.isInteger(Number(query.limit)) && Number(query.limit) >= 1 ? Number(query.limit) : undefined;
  let rows;
  if (op === 'get') {
    const row = getRow(db, table, query.primaryKey);
    rows = row === undefined ? [] : [row];
  } else if (op === 'where') rows = selectRows(db, table, { where: query.where || {} });
  else rows = selectRows(db, table);
  if (limit !== undefined) rows = rows.slice(0, limit);
  return rows.map(row => projectRow(row, query.projection));
}

function executeDatabaseQueries(db, queries = []) {
  return (Array.isArray(queries) ? queries : []).map((query, index) => ({
    label: String(query && query.label || '').trim() || `Database query ${index + 1}`,
    table: String(query && query.table || '').trim(),
    op: ['all', 'get', 'where'].includes(query && query.op) ? query.op : 'all',
    rows: executeDatabaseQuery(db, query || {}),
  }));
}

function applyDbOutputModules(db, modules, fieldsByUnit, options = {}) {
  const original = normalizeDatabase(db);
  let next = original;
  const results = [];
  const list = (Array.isArray(modules) ? modules : []).filter(item => item && item.enabled !== false && item.placement === 'db_table');
  for (const module of list) {
    const unitId = String(module.sourceUnitId || '').trim();
    const fields = typeof fieldsByUnit === 'function' ? fieldsByUnit(unitId) : (fieldsByUnit && fieldsByUnit[unitId]);
    if (typeof options.conditionPass === 'function' && !options.conditionPass(module, fields || {})) {
      results.push({ moduleId: module.id, ok: true, skipped: true, reason: 'condition', rowCount: 0 });
      continue;
    }
    const target = module && module.dbTarget && typeof module.dbTarget === 'object' ? module.dbTarget : {};
    if (target.rowMode === 'patch') {
      const rowsFrom = String(target.rowsFrom || 'patches').trim() || 'patches';
      const patches = getPath(fields || {}, rowsFrom);
      if (patches !== undefined && !Array.isArray(patches)) {
        const errors = [{ code: 'rows_source_not_array', path: rowsFrom }];
        results.push({ moduleId: module.id, ok: false, skipped: false, reason: 'patch-invalid', rowCount: 0, errors });
        return { ok: false, status: 'failed', database: original, results, errors };
      }
      const applied = applyEntityPatches(next, Array.isArray(patches) ? patches : [], {
        tables: target.patchTables,
        tableDefinitions: options.tableDefinitions,
      });
      if (!applied.ok) {
        results.push({ moduleId: module.id, ok: false, skipped: false, reason: 'patch-invalid', rowCount: 0, errors: applied.errors, table: applied.tables && applied.tables[0] || '' });
        return { ok: false, status: 'failed', database: original, results, errors: applied.errors };
      }
      next = applied.database;
      const dropped = Array.isArray(applied.skipped) ? applied.skipped : [];
      results.push({
        moduleId: module.id,
        ok: true,
        skipped: applied.rowCount === 0,
        reason: applied.rowCount ? 'applied' : 'empty',
        rowCount: applied.rowCount,
        table: (applied.tables || []).join(','),
        droppedPatches: dropped,
      });
      continue;
    }
    const resolved = resolveDbRows(module, fields || {});
    if (!resolved.ok) {
      results.push({ moduleId: module.id, ok: false, skipped: false, reason: 'mapping-invalid', rowCount: 0, errors: resolved.errors });
      return { ok: false, status: 'failed', database: original, results, errors: resolved.errors };
    }
    const written = writeRows(next, resolved.table, resolved.rows, resolved.strategy, options.tableDefinitions);
    if (!written.ok) {
      results.push({ moduleId: module.id, ok: false, skipped: false, reason: 'write-invalid', rowCount: 0, errors: written.errors });
      return { ok: false, status: 'failed', database: original, results, errors: written.errors };
    }
    next = written.database;
    results.push({ moduleId: module.id, ok: true, skipped: false, reason: 'applied', rowCount: written.rowCount, table: resolved.table });
  }
  const rowCount = results.reduce((sum, item) => sum + Number(item.rowCount || 0), 0);
  return { ok: true, status: rowCount ? 'committed' : 'skipped', database: next, results, errors: [], rowCount };
}

export {
  applyDbOutputModules, executeDatabaseQueries, executeDatabaseQuery, getPath, projectRow,
  resolveDbRows, safePathSegments, writeRows,
};
