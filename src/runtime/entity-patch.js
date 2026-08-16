// runtime/entity-patch.js — JSON Patch 风格的实体行合并（纯函数，无 IO）。
// 模型只输出变化；程序按路径合进数据库完整行。
import { applyTableDefinitions, deleteRow, getRow, writeRow } from '../store/database.js';

const BLOCKED = new Set(['__proto__', 'prototype', 'constructor']);
const OPS = new Set(['replace', 'add', 'insert', 'remove', 'delta']);

const DEFAULT_PATCH_TABLES = {
  // world 是单行锚点（键固定 current），change_log 是只增不删的历史。
  world: { table: 'bg_world_meta', primaryKey: 'scope', allowAdd: true, allowRemoveRoot: false },
  change_log: { table: 'bg_world_change_log', primaryKey: 'change_key', allowAdd: true, allowRemoveRoot: false },
  npc: { table: 'bg_fixed_npc_state', primaryKey: 'name', allowAdd: true, allowRemoveRoot: false },
  faction: { table: 'bg_faction_state', primaryKey: 'name', allowAdd: true, allowRemoveRoot: true },
  candidate: { table: 'bg_candidate_state', primaryKey: 'name', allowAdd: true, allowRemoveRoot: true },
  task: { table: 'bg_task_state', primaryKey: 'name', allowAdd: true, allowRemoveRoot: true },
  event: { table: 'bg_event_state', primaryKey: 'name', allowAdd: true, allowRemoveRoot: true },
  region: { table: 'bg_region_state', primaryKey: 'name', allowAdd: true, allowRemoveRoot: true },
};

// 单元没有声明业务字段树时的兜底。真实方案由 patchTables[root].requiredKeys 派生自单元声明。
const ADD_REQUIRED_KEYS = {
  npc: ['name', 'presence', 'updated_at', 'next_update', 'profile', 'current_state', 'schedule', 'conditions', 'commitments', 'decisions', 'relations', 'knowledge', 'visible_effects', 'scene_entry'],
  faction: ['name', 'status', 'updated_at', 'next_update', 'current_focus', 'areas', 'resources', 'internal_groups', 'relations', 'knowledge', 'visible_effects'],
  candidate: ['name', 'status', 'updated_at', 'next_update', 'profile', 'current_state', 'schedule', 'conditions', 'relations', 'decisions', 'observations', 'retention'],
  task: ['name', 'category', 'status', 'source', 'updated_at', 'next_update', 'deadline', 'objective', 'completion_condition', 'failure_condition', 'outcome', 'participants', 'locations', 'blockers', 'stages'],
  event: ['name', 'category', 'status', 'started_at', 'updated_at', 'expected_end', 'next_update', 'locations', 'participants', 'trigger', 'current_state', 'visible_effects', 'related_tasks', 'outcome'],
  region: ['name', 'updated_at', 'next_update', 'control', 'present_factions', 'conditions', 'recent_changes'],
};

function cloneSafe(value) {
  try { return structuredClone(value); } catch (_) { return JSON.parse(JSON.stringify(value)); }
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function error(code, path, message) {
  return { code, path: path || '', message: String(message || code) };
}

function decodePointerSegment(segment) {
  return String(segment).replace(/~1/g, '/').replace(/~0/g, '~');
}

function parsePointer(path) {
  const raw = String(path || '');
  if (!raw.startsWith('/') || raw.length < 2) return { ok: false, error: error('path_invalid', raw, 'Path must be a JSON pointer starting with /root/name') };
  const segments = raw.slice(1).split('/').map(decodePointerSegment);
  if (!segments.length || segments.some(item => !item || BLOCKED.has(item))) {
    return { ok: false, error: error('path_blocked', raw, 'Path is empty or uses a blocked segment') };
  }
  return { ok: true, segments };
}

function normalizeOp(op) {
  const value = String(op || '').trim();
  if (value === 'insert') return 'add';
  return value;
}

function keyList(value) {
  return Array.isArray(value) ? value.map(item => String(item || '').trim()).filter(Boolean) : null;
}

function specFrom(spec, fallback) {
  const base = fallback || { table: '', primaryKey: 'name', allowAdd: true, allowRemoveRoot: true };
  if (typeof spec === 'string') return { ...base, table: spec, requiredKeys: keyList(base.requiredKeys) };
  const row = spec && typeof spec === 'object' ? spec : {};
  return {
    table: String(row.table || base.table || '').trim(),
    primaryKey: String(row.primaryKey || base.primaryKey || 'name').trim() || 'name',
    allowAdd: Object.prototype.hasOwnProperty.call(row, 'allowAdd') ? row.allowAdd !== false : !!base.allowAdd,
    allowRemoveRoot: Object.prototype.hasOwnProperty.call(row, 'allowRemoveRoot') ? row.allowRemoveRoot !== false : !!base.allowRemoveRoot,
    requiredKeys: keyList(row.requiredKeys) || keyList(base.requiredKeys),
  };
}

// 从单元声明的业务字段树推出「add 新实体时必须给全的键」。
// 顶层每个 map 字段就是一个可 patch 的实体根，它的 values.properties 就是整行的字段集合；
// 主键由程序按 map 的键名回填，所以不要求模型在 value 里重复写一遍。
function requiredKeysFromFields(fields, tables) {
  const specs = tables && typeof tables === 'object' ? tables : {};
  const out = {};
  for (const field of Array.isArray(fields) ? fields : []) {
    const root = String(field && field.key || '').trim();
    if (!root || !field || field.type !== 'map') continue;
    const values = field.values && typeof field.values === 'object' ? field.values : {};
    if (values.type !== 'object' || !Array.isArray(values.properties)) continue;
    const primaryKey = String(specs[root] && specs[root].primaryKey || '').trim();
    const keys = values.properties
      .map(item => String(item && item.key || '').trim())
      .filter(key => key && key !== primaryKey);
    if (keys.length) out[root] = keys;
  }
  return out;
}

function normalizePatchTables(input) {
  const src = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const out = {};
  for (const root of Object.keys(DEFAULT_PATCH_TABLES)) {
    out[root] = specFrom(src[root], DEFAULT_PATCH_TABLES[root]);
  }
  for (const root of Object.keys(src)) {
    if (!out[root]) out[root] = specFrom(src[root], null);
  }
  return out;
}

function findArrayIndex(list, matcher) {
  const eq = matcher.indexOf('=');
  if (eq <= 0) return -1;
  const key = matcher.slice(0, eq);
  const want = matcher.slice(eq + 1);
  if (!key || BLOCKED.has(key)) return -1;
  return list.findIndex(item => isPlainObject(item) && String(item[key]) === want);
}

function emptyObjectRejected(value) {
  return isPlainObject(value) && !Object.keys(value).length;
}

function missingAddKeys(spec, root, value) {
  const required = (spec && spec.requiredKeys) || ADD_REQUIRED_KEYS[root] || [];
  if (!required.length) return [];
  return required.filter(key => !Object.prototype.hasOwnProperty.call(value, key));
}

function checkPatchShape(item, index) {
  const errors = [];
  const path = `patches[${index}]`;
  if (!isPlainObject(item)) return [error('type_mismatch', path, 'Expected object')];
  const op = normalizeOp(item.op);
  if (!OPS.has(String(item.op || '').trim()) && !OPS.has(op)) {
    errors.push(error('patch_op_invalid', `${path}.op`, 'op must be replace, add, remove or delta'));
  }
  const parsed = parsePointer(item.path);
  if (!parsed.ok) errors.push(parsed.error);
  else if (parsed.segments.length < 2) {
    errors.push(error('path_invalid', item.path, 'Path must include entity root and name, such as /npc/斯黛拉/current_state/action'));
  }
  if (op !== 'remove' && !Object.prototype.hasOwnProperty.call(item, 'value')) {
    errors.push(error('required_field_missing', `${path}.value`, 'replace/add/delta require value'));
  }
  if (op === 'delta' && Object.prototype.hasOwnProperty.call(item, 'value') && (typeof item.value !== 'number' || !Number.isFinite(item.value))) {
    errors.push(error('type_mismatch', `${path}.value`, 'delta value must be a finite number'));
  }
  if (op === 'add' && emptyObjectRejected(item.value)) {
    errors.push(error('add_empty_object', `${path}.value`, 'add value cannot be an empty object'));
  }
  return errors;
}

function validatePatchShape(patches) {
  if (!Array.isArray(patches)) return { ok: false, errors: [error('type_mismatch', 'patches', 'Expected array')] };
  const errors = patches.flatMap((item, index) => checkPatchShape(item, index));
  return { ok: errors.length === 0, errors };
}

function walkParent(row, rest) {
  let current = row;
  for (let i = 0; i < rest.length - 1; i += 1) {
    const segment = rest[i];
    if (current == null || (typeof current !== 'object' && !Array.isArray(current))) {
      return { ok: false, code: 'path_not_found' };
    }
    if (Array.isArray(current)) {
      const index = segment === '-' ? -1 : (/^\d+$/.test(segment) ? Number(segment) : findArrayIndex(current, segment));
      if (index < 0 || index >= current.length) return { ok: false, code: 'path_not_found' };
      current = current[index];
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return { ok: false, code: 'path_not_found' };
    current = current[segment];
  }
  return { ok: true, parent: current, key: rest[rest.length - 1] };
}

function readChild(parent, key) {
  if (parent == null || (typeof parent !== 'object' && !Array.isArray(parent))) return { exists: false };
  if (Array.isArray(parent)) {
    if (key === '-') return { exists: false, append: true, index: parent.length };
    if (/^\d+$/.test(key)) {
      const index = Number(key);
      if (index < 0 || index >= parent.length) return { exists: false, index };
      return { exists: true, index, value: parent[index] };
    }
    const index = findArrayIndex(parent, key);
    if (index < 0) return { exists: false };
    return { exists: true, index, value: parent[index] };
  }
  if (!Object.prototype.hasOwnProperty.call(parent, key)) return { exists: false };
  return { exists: true, value: parent[key] };
}

function writeChild(parent, key, value, mode) {
  if (Array.isArray(parent)) {
    if (key === '-' || (mode === 'add' && /^\d+$/.test(key) && Number(key) === parent.length)) {
      parent.push(cloneSafe(value));
      return { ok: true };
    }
    const resolved = readChild(parent, key);
    if (mode === 'add') {
      const index = /^\d+$/.test(key) ? Number(key) : resolved.index;
      if (!Number.isInteger(index) || index < 0 || index > parent.length) return { ok: false, code: 'path_not_found' };
      parent.splice(index, 0, cloneSafe(value));
      return { ok: true };
    }
    if (!resolved.exists) return { ok: false, code: 'path_not_found' };
    if (mode === 'remove') {
      parent.splice(resolved.index, 1);
      return { ok: true };
    }
    parent[resolved.index] = cloneSafe(value);
    return { ok: true };
  }
  if (!isPlainObject(parent)) return { ok: false, code: 'path_not_found' };
  if (BLOCKED.has(key)) return { ok: false, code: 'path_blocked' };
  if (mode === 'remove') {
    if (!Object.prototype.hasOwnProperty.call(parent, key)) return { ok: false, code: 'path_not_found' };
    delete parent[key];
    return { ok: true };
  }
  if (mode === 'add' && Object.prototype.hasOwnProperty.call(parent, key)) return { ok: false, code: 'add_target_exists' };
  if (mode === 'replace' && !Object.prototype.hasOwnProperty.call(parent, key)) return { ok: false, code: 'path_not_found' };
  parent[key] = cloneSafe(value);
  return { ok: true };
}

function applyOnePatch(row, rest, op, value, patchPath) {
  if (!rest.length) return { ok: false, error: error('path_invalid', patchPath, 'Nested path required') };
  const walked = walkParent(row, rest);
  if (!walked.ok) return { ok: false, error: error(walked.code, patchPath, 'Target path does not exist') };
  const parent = walked.parent;
  const key = walked.key;
  if (op === 'delta') {
    const current = readChild(parent, key);
    const base = current.exists && typeof current.value === 'number' && Number.isFinite(current.value) ? current.value : 0;
    if (current.exists && typeof current.value !== 'number') {
      return { ok: false, error: error('type_mismatch', patchPath, 'delta requires a number field') };
    }
    const written = writeChild(parent, key, base + value, current.exists ? 'replace' : 'add');
    if (!written.ok) return { ok: false, error: error(written.code, patchPath, 'Failed to apply delta') };
    return { ok: true };
  }
  if (op === 'remove') {
    const written = writeChild(parent, key, undefined, 'remove');
    if (!written.ok) return { ok: false, error: error(written.code, patchPath, 'remove target does not exist') };
    return { ok: true };
  }
  const written = writeChild(parent, key, value, op);
  if (!written.ok) {
    const message = written.code === 'add_target_exists' ? 'add target already exists; use replace' : 'Failed to apply patch';
    return { ok: false, error: error(written.code, patchPath, message) };
  }
  return { ok: true };
}

function applyEntityPatches(db, patches, options = {}) {
  if (!Array.isArray(patches)) {
    return { ok: false, database: db, rowCount: 0, errors: [error('type_mismatch', 'patches', 'Expected array')], skipped: [], tables: [] };
  }
  const tables = normalizePatchTables(options.tables);
  const read = typeof options.getRow === 'function' ? options.getRow : getRow;
  const write = typeof options.writeRow === 'function' ? options.writeRow : writeRow;
  const remove = typeof options.deleteRow === 'function' ? options.deleteRow : deleteRow;

  const dirty = new Map();
  const deleted = new Set();
  const skipped = [];
  // Atomicity is per entity row: rows share no invariants, so one bad path only
  // discards that row's changes. Keeping the row whole still matters, because a
  // remove+add pair rewriting the same entity would otherwise lose the record.
  const poisoned = new Map();
  let next = db;

  function cacheKey(table, name) {
    return `${table}\u0000${name}`;
  }

  function loadRow(table, name) {
    const key = cacheKey(table, name);
    if (deleted.has(key)) return undefined;
    if (dirty.has(key)) return dirty.get(key);
    const row = read(next, table, name);
    if (row && isPlainObject(row)) {
      const copy = cloneSafe(row);
      dirty.set(key, copy);
      return copy;
    }
    return undefined;
  }

  function applyOne(item, index) {
    // Resolve the owning entity before validating, so that even a malformed patch
    // is attributed to its row; otherwise a broken add could leave a preceding
    // remove of the same entity standing on its own.
    const parsed = isPlainObject(item) ? parsePointer(item.path) : { ok: false };
    const segments = Array.isArray(parsed.segments) ? parsed.segments : [];
    const root = segments[0];
    const name = segments[1];
    const rest = segments.slice(2);
    const spec = parsed.ok && segments.length >= 2 ? tables[root] : undefined;
    const table = spec && spec.table ? spec.table : '';
    const key = table ? cacheKey(table, name) : '';
    const patchPath = isPlainObject(item) ? item.path : `patches[${index}]`;
    if (key && poisoned.has(key)) {
      return { key, error: error('entity_patch_skipped', patchPath, `Entity dropped this round: ${poisoned.get(key)}`) };
    }
    const shapeErrors = checkPatchShape(item, index);
    if (shapeErrors.length) return { key, error: shapeErrors[0] };
    const op = normalizeOp(item.op);
    if (!spec || !table) {
      return { error: error('patch_root_unknown', patchPath, `Unknown entity root: ${root}`) };
    }

    if (!rest.length) {
      if (op === 'add') {
        if (!spec.allowAdd) {
          return { key, error: error('patch_add_forbidden', patchPath, `Cannot add a new ${root} entity`) };
        }
        if (loadRow(table, name)) {
          return { key, error: error('add_target_exists', patchPath, 'Entity already exists; use replace on fields') };
        }
        if (!isPlainObject(item.value) || emptyObjectRejected(item.value)) {
          return { key, error: error('add_empty_object', `patches[${index}].value`, 'add entity value must be a complete object') };
        }
        const missing = missingAddKeys(spec, root, item.value);
        if (missing.length) {
          return { key, error: error('required_field_missing', patchPath, `add requires complete fields: ${missing.join(', ')}`) };
        }
        const row = cloneSafe(item.value);
        row[spec.primaryKey] = name;
        delete row.__pk__;
        deleted.delete(key);
        dirty.set(key, row);
        return { key };
      }
      if (op === 'remove') {
        if (!spec.allowRemoveRoot) {
          return { key, error: error('patch_remove_forbidden', patchPath, `Cannot remove a ${root} entity; replace presence or status instead`) };
        }
        const existing = loadRow(table, name);
        if (!existing) {
          return { key, error: error('path_not_found', patchPath, 'Entity does not exist') };
        }
        dirty.delete(key);
        deleted.add(key);
        return { key };
      }
      if (op === 'replace') {
        const existing = loadRow(table, name);
        if (!existing) {
          return { key, error: error('path_not_found', patchPath, 'Entity does not exist; use add to create it') };
        }
        if (!isPlainObject(item.value)) {
          return { key, error: error('type_mismatch', `patches[${index}].value`, 'Replacing a whole entity requires an object') };
        }
        const row = { ...existing, ...cloneSafe(item.value) };
        row[spec.primaryKey] = name;
        delete row.__pk__;
        dirty.set(key, row);
        return { key };
      }
      return { key, error: error('patch_op_invalid', patchPath, 'Root entity path only supports add, replace or remove') };
    }

    if (deleted.has(key)) {
      return { key, error: error('path_not_found', patchPath, 'Entity was removed earlier in this patch list') };
    }
    const row = loadRow(table, name);
    if (!row) {
      return { key, error: error('path_not_found', patchPath, 'Entity does not exist; use add to create it') };
    }
    const applied = applyOnePatch(row, rest, op, item.value, patchPath);
    if (!applied.ok) return { key, error: applied.error };
    return { key };
  }

  patches.forEach((item, index) => {
    const result = applyOne(item, index);
    if (!result.error) return;
    skipped.push(result.error);
    if (!result.key || poisoned.has(result.key)) return;
    poisoned.set(result.key, `${result.error.code} at ${result.error.path}`);
    dirty.delete(result.key);
    deleted.delete(result.key);
  });

  let rowCount = 0;
  const touched = new Set();
  for (const key of deleted) {
    if (poisoned.has(key)) continue;
    const [table, name] = key.split('\u0000');
    next = remove(next, table, name);
    touched.add(table);
    rowCount += 1;
  }
  const tableDefinitions = Array.isArray(options.tableDefinitions) ? options.tableDefinitions : [];
  for (const [key, row] of dirty) {
    if (deleted.has(key) || poisoned.has(key)) continue;
    const [table, name] = key.split('\u0000');
    const values = cloneSafe(row);
    delete values.__pk__;
    if (!next.tables || !next.tables[table]) {
      next = applyTableDefinitions(next, tableDefinitions.filter(item => item && item.name === table));
    }
    next = write(next, table, name, values, 'overwrite');
    touched.add(table);
    rowCount += 1;
  }
  return { ok: true, database: next, rowCount, errors: [], skipped, tables: [...touched] };
}

export {
  ADD_REQUIRED_KEYS,
  DEFAULT_PATCH_TABLES,
  applyEntityPatches,
  normalizePatchTables,
  parsePointer,
  requiredKeysFromFields,
  validatePatchShape,
};
