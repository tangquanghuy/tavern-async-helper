// data/worldbook-bindings.js —— 方案级世界书绑定（通用：自动维护条目 + 同步绿灯关键字）。
import { queryDatabase } from './query-engine.js';
import { databaseHasRows } from '../store/database.js';

const DEFAULT_COMMENT_PREFIX = '[异步]';
const DEFAULT_POSITION_TYPE = 'after_character_definition';
const DEFAULT_ORDER_BASE = 800;

function normalizeActivation(raw, hasKeysQuery) {
  const value = String(raw || '').trim().toLowerCase();
  if (value === 'constant' || value === 'blue' || value === '蓝灯') return 'constant';
  if (value === 'selective' || value === 'green' || value === '绿灯') return 'selective';
  return hasKeysQuery ? 'selective' : 'constant';
}

function normalizePositionType(raw) {
  const value = String(raw || '').trim();
  if (!value) return DEFAULT_POSITION_TYPE;
  if (value === 'after_char' || value === '角色后' || value === '角色定义之后' || value === '角色定义后') {
    return 'after_character_definition';
  }
  if (value === 'before_char' || value === '角色前' || value === '角色定义之前' || value === '角色定义前') {
    return 'before_character_definition';
  }
  return value;
}

function resolveCommentPrefix(raw) {
  if (raw === null) return '';
  if (raw === undefined) return DEFAULT_COMMENT_PREFIX;
  return String(raw);
}

function applyCommentPrefix(entryComment, prefix) {
  const title = String(entryComment || '').trim();
  const p = String(prefix || '');
  if (!title) return '';
  if (!p) return title;
  if (title.startsWith(p)) return title;
  return `${p}${title}`;
}

function normalizeWorldbookBinding(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim() || `wb_bind_${index + 1}`;
  const mode = String(raw.mode || 'ensure').trim() || 'ensure';
  if (!['ensure', 'sync_keys', 'ensure_entry'].includes(mode)) return null;
  const entryComment = String(raw.entryComment || raw.comment || '').trim();
  if (!entryComment) return null;

  const keysQueryRaw = raw.keysQuery && typeof raw.keysQuery === 'object' ? raw.keysQuery : null;
  const from = String(keysQueryRaw && (keysQueryRaw.from || keysQueryRaw.table) || '').trim();
  const field = String(keysQueryRaw && keysQueryRaw.field || 'name').trim() || 'name';
  const keysQuery = from
    ? {
      from,
      field,
      where: keysQueryRaw.where,
      orderBy: keysQueryRaw.orderBy,
      limit: keysQueryRaw.limit,
    }
    : null;

  const content = String(raw.content || (raw.entry && raw.entry.content) || '').trim();
  const activation = normalizeActivation(raw.activation || (raw.entry && raw.entry.activation), !!keysQuery);
  const depth = Number(raw.depth != null ? raw.depth : (raw.entry && raw.entry.depth));
  const orderRaw = raw.order != null ? raw.order : (raw.entry && raw.entry.order);
  const order = Number(orderRaw);
  const positionType = normalizePositionType(raw.positionType || (raw.entry && raw.entry.positionType) || raw.position);
  const commentPrefix = resolveCommentPrefix(raw.commentPrefix);

  // 自动建条目必须有 content；仅 sync_keys 且已存在条目时可无 content（兼容旧配置，但仍建议带 content）
  if (!content && mode !== 'sync_keys') return null;

  return {
    id,
    enabled: raw.enabled !== false,
    bookName: String(raw.bookName || '').trim(),
    entryComment,
    commentPrefix,
    mode: mode === 'ensure_entry' ? 'ensure' : mode,
    content,
    activation,
    depth: Number.isFinite(depth) ? depth : undefined,
    order: Number.isFinite(order) ? order : undefined,
    positionType,
    keysQuery,
  };
}

function normalizeWorldbookBindings(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  list.forEach((item, index) => {
    const next = normalizeWorldbookBinding(item, index);
    if (!next) return;
    if (seen.has(next.id)) return;
    seen.add(next.id);
    // 未显式写 order 时按方案顺序从 800 起依次编号
    if (next.order == null) next.order = DEFAULT_ORDER_BASE + out.length;
    out.push(next);
  });
  return out;
}

function bindingTouchesTables(binding, changedTables) {
  const wanted = Array.isArray(changedTables) ? changedTables.map(String).filter(Boolean) : [];
  // 空列表 = 全量同步（装载/手动刷新）：所有绑定都跑
  if (!wanted.length) return true;
  // 无 keysQuery 的蓝灯确保条目：任意库变更都检查一次（通常 unchanged 跳过）
  if (!binding.keysQuery || !binding.keysQuery.from) return true;
  return wanted.includes(String(binding.keysQuery.from));
}

function collectKeysFromDb(db, binding) {
  const query = binding && binding.keysQuery;
  if (!query || !query.from) return [];
  const field = String(query.field || 'name');
  const result = queryDatabase(db, {
    from: query.from,
    where: query.where,
    orderBy: query.orderBy || [{ field, direction: 'asc' }],
    limit: query.limit,
    select: [field],
  });
  const keys = [];
  const seen = new Set();
  for (const row of result.rows || []) {
    const value = row && row[field];
    const key = String(value == null ? '' : value).trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    keys.push(key);
  }
  return keys;
}

function buildEntrySpec(binding, keys, options = {}) {
  const selective = binding.activation !== 'constant';
  const spec = {
    comment: applyCommentPrefix(binding.entryComment, binding.commentPrefix),
    content: binding.content,
    constant: !selective,
    enabled: options.enabled !== false,
    positionType: binding.positionType || DEFAULT_POSITION_TYPE,
  };
  if (selective) spec.keys = Array.isArray(keys) ? keys : [];
  if (binding.depth != null) spec.depth = binding.depth;
  if (binding.order != null) spec.order = binding.order;
  return spec;
}

async function removeBindingEntry(env, bookName, comment) {
  if (typeof env.deleteWorldbookEntry !== 'function') return { ok: true, skipped: true, reason: 'no-cleaner' };
  const removed = await env.deleteWorldbookEntry(bookName, comment);
  if (removed && typeof removed === 'object') return removed;
  return { ok: true, skipped: !removed, reason: removed ? 'removed' : 'absent' };
}

async function runKeySyncBindings(db, bindings, changedTables, env = {}) {
  const list = normalizeWorldbookBindings(bindings);
  const ensureEntry = typeof env.ensureWorldbookEntry === 'function' ? env.ensureWorldbookEntry : null;
  const setEntryKeys = typeof env.setEntryKeys === 'function' ? env.setEntryKeys : null;
  const getBookName = typeof env.resolveBookName === 'function'
    ? env.resolveBookName
    : (binding) => String(binding && binding.bookName || '').trim();
  const viewEntriesEnabled = env.viewEntriesEnabled !== false && env.projectionEnabled !== false;
  if (!ensureEntry && !setEntryKeys && typeof env.deleteWorldbookEntry !== 'function') {
    return { ok: false, results: [], reason: 'no-writer' };
  }

  const results = [];
  for (const binding of list) {
    const bookName = String(await getBookName(binding) || '').trim();
    if (!bookName) {
      results.push({ id: binding.id, ok: false, skipped: true, reason: 'no-book' });
      continue;
    }
    const comment = applyCommentPrefix(binding.entryComment, binding.commentPrefix);
    const entryEnabled = viewEntriesEnabled && binding.enabled;
    const forceEnableSync = !entryEnabled;
    if (!forceEnableSync && !bindingTouchesTables(binding, changedTables)) {
      results.push({ id: binding.id, ok: true, skipped: true, reason: 'table-not-changed' });
      continue;
    }

    const keys = binding.keysQuery ? collectKeysFromDb(db, binding) : [];
    const hasProjection = binding.keysQuery ? keys.length > 0 : databaseHasRows(db);
    let written;
    if (!entryEnabled) {
      // 总开关/单条关闭：只停用酒馆条目，不删。
      written = ensureEntry && binding.content
        ? await ensureEntry(bookName, buildEntrySpec(binding, keys, { enabled: false }), { createIfMissing: false })
        : { ok: true, skipped: true, reason: 'disabled' };
    } else if (!hasProjection) {
      // 新聊天或当前没数据：清掉上一局留下的映射条目。
      written = await removeBindingEntry(env, bookName, comment);
    } else if (ensureEntry && binding.content) {
      written = await ensureEntry(bookName, buildEntrySpec(binding, keys, { enabled: true }), { createIfMissing: true });
    } else if (setEntryKeys && binding.keysQuery) {
      written = await setEntryKeys(bookName, comment, keys);
    } else {
      written = { ok: false, skipped: true, reason: 'missing-content-or-writer' };
    }

    results.push({
      id: binding.id,
      bookName,
      entryComment: comment,
      activation: binding.activation,
      order: binding.order,
      positionType: binding.positionType,
      keyCount: keys.length,
      ok: !!(written && written.ok),
      skipped: !!(written && written.skipped),
      reason: written && written.reason || 'unknown',
    });
  }
  return { ok: results.every(item => item.ok || item.skipped), results };
}

export {
  DEFAULT_COMMENT_PREFIX,
  DEFAULT_ORDER_BASE,
  DEFAULT_POSITION_TYPE,
  applyCommentPrefix,
  bindingTouchesTables,
  buildEntrySpec,
  collectKeysFromDb,
  normalizeWorldbookBinding,
  normalizeWorldbookBindings,
  runKeySyncBindings,
};
