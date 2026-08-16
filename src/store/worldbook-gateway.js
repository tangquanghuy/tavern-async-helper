// store/worldbook-gateway.js —— 世界书条目级 CRUD 网关（Tier 1 落点 + Tier 2 物理后端共用）。
//
// 设计见 unit-field-store/design.md §Worldbook_Gateway。要点：
//  - 封装酒馆 TavernHelper 的 get/set/create/delete 条目接口，按 comment 做稳定定位。
//  - 接口不可用时一律降级不抛：返回安全值（[] / null / false）并 log.warn（Tier 0 照常工作）。
//  - upsertEntry 按 comment 稳定 upsert：存在则更新、不存在则创建，绝不产生重复条目。
//  - 写 Tier 1 叙事条目时默认不触碰 enabled / 关键字 / 深度（激活权归酒馆）；
//    仅当显式传 disabled 时才设 enabled；显式传 keys 数组时才更新关键字（bindings 专用）。
import { log } from '../core/state.js';

// 探测可用的世界书 API：优先 TavernHelper 方法，回退裸全局；任一窗口命中即用。
function resolveWbApi() {
  const wins = [];
  const add = (w) => { try { if (w && !wins.includes(w)) wins.push(w); } catch (_) {} };
  try { add(typeof window !== 'undefined' ? window : null); } catch (_) {}
  try { add(typeof window !== 'undefined' ? window.parent : null); } catch (_) {}
  try { add(typeof window !== 'undefined' ? window.top : null); } catch (_) {}
  try { add(typeof globalThis !== 'undefined' ? globalThis : null); } catch (_) {}
  const pick = (names) => {
    for (const w of wins) {
      const th = w && w.TavernHelper;
      for (const n of names) {
        if (th && typeof th[n] === 'function') return th[n].bind(th);
        if (w && typeof w[n] === 'function') return w[n].bind(w);
      }
    }
    return null;
  };
  const get = pick(['getLorebookEntries']);
  const set = pick(['setLorebookEntries']);
  const create = pick(['createLorebookEntries', 'createLorebookEntry']);
  const del = pick(['deleteLorebookEntries', 'deleteLorebookEntry']);
  if (!get) return null;
  return { get, set, create, del };
}

function isWorldbookApiAvailable() {
  return !!resolveWbApi();
}

function pickLorebookName(value) {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    return String(value.name || value.lorebook || value.bookName || value.primary || '').trim();
  }
  return '';
}

function collectWindowCandidates() {
  const wins = [];
  const add = (w) => { try { if (w && !wins.includes(w)) wins.push(w); } catch (_) {} };
  try { add(typeof window !== 'undefined' ? window : null); } catch (_) {}
  try { add(typeof window !== 'undefined' ? window.parent : null); } catch (_) {}
  try { add(typeof window !== 'undefined' ? window.top : null); } catch (_) {}
  try { add(typeof globalThis !== 'undefined' ? globalThis : null); } catch (_) {}
  return wins;
}

// 角色卡绑定的主世界书名（聊天库投影 / 跨聊天库的写入目标）。
// 先 getCurrentCharPrimaryLorebook，再回退 getCharLorebooks().primary；不可用/出错降级为 ''，不抛。
async function getCharPrimaryBook() {
  const wins = collectWindowCandidates();
  for (const w of wins) {
    const th = w && w.TavernHelper;
    const fn = (th && typeof th.getCurrentCharPrimaryLorebook === 'function')
      ? th.getCurrentCharPrimaryLorebook.bind(th)
      : (w && typeof w.getCurrentCharPrimaryLorebook === 'function' ? w.getCurrentCharPrimaryLorebook.bind(w) : null);
    if (!fn) continue;
    try {
      const name = pickLorebookName(await fn());
      if (name) return name;
    } catch (e) {
      log.warn('[wb-gateway] 读取角色卡主世界书失败：', e);
    }
  }
  for (const w of wins) {
    const th = w && w.TavernHelper;
    const fn = (th && typeof th.getCharLorebooks === 'function')
      ? th.getCharLorebooks.bind(th)
      : (w && typeof w.getCharLorebooks === 'function' ? w.getCharLorebooks.bind(w) : null);
    if (!fn) continue;
    try {
      const books = await fn({ type: 'all' });
      const name = pickLorebookName(books && (books.primary || books.primaryLorebook || books));
      if (name) return name;
    } catch (e) {
      log.warn('[wb-gateway] 读取角色卡世界书列表失败：', e);
    }
  }
  return '';
}

// 读全部条目（不可用/出错 → []）。
async function getEntries(bookName) {
  const nm = String(bookName || '').trim();
  if (!nm) return [];
  const api = resolveWbApi();
  if (!api) { log.warn('[wb-gateway] 世界书接口不可用，getEntries 降级为空'); return []; }
  try {
    const entries = await api.get(nm);
    return Array.isArray(entries) ? entries : [];
  } catch (e) {
    log.warn(`[wb-gateway] 读取条目失败 (${nm})：`, e);
    return [];
  }
}

// 按 comment 稳定定位单条（不存在/出错 → null）。
// 兼容：目标带前缀时，也可命中同名无前缀的旧条目（避免重复建）。
async function findEntryByComment(bookName, comment) {
  const target = String(comment == null ? '' : comment);
  const entries = await getEntries(bookName);
  const exact = entries.find(e => e && String(e.comment == null ? '' : e.comment) === target);
  if (exact) return exact;
  const bare = target.replace(/^\[异步\]\s*/, '').trim();
  if (bare && bare !== target) {
    return entries.find(e => e && String(e.comment == null ? '' : e.comment).trim() === bare) || null;
  }
  return null;
}

function normalizeKeys(keys) {
  if (!Array.isArray(keys)) return null;
  const out = [];
  const seen = new Set();
  for (const item of keys) {
    const key = String(item == null ? '' : item).trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

function sameKeyList(a, b) {
  const left = Array.isArray(a) ? a.map(item => String(item || '')) : [];
  const right = Array.isArray(b) ? b.map(item => String(item || '')) : [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) if (left[i] !== right[i]) return false;
  return true;
}

function entryPositionType(entry) {
  if (!entry) return '';
  if (entry.position && typeof entry.position === 'object') return String(entry.position.type || '').trim();
  if (typeof entry.position === 'string') return String(entry.position).trim();
  return '';
}

function entryOrderValue(entry) {
  if (!entry) return null;
  if (entry.position && typeof entry.position === 'object' && entry.position.order != null) {
    const n = Number(entry.position.order);
    return Number.isFinite(n) ? n : null;
  }
  if (entry.order != null) {
    const n = Number(entry.order);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function entryKeyList(entry) {
  if (!entry) return [];
  if (Array.isArray(entry.keys)) return entry.keys;
  if (Array.isArray(entry.key)) return entry.key;
  if (entry.strategy && Array.isArray(entry.strategy.keys)) return entry.strategy.keys;
  return [];
}

function applyActivationFields(target, constant, keys) {
  const type = constant ? 'constant' : 'selective';
  const list = Array.isArray(keys) ? keys : [];
  target.type = type;
  target.constant = !!constant;
  target.selective = !constant;
  target.strategy = { type, keys: list };
}

function applyKeyFields(target, keys) {
  target.keys = keys;
  target.key = keys;
}

function applyPositionFields(target, { positionType, order, depth, existing } = {}) {
  if (order !== undefined && Number.isFinite(Number(order))) target.order = Number(order);
  if (depth !== undefined && Number.isFinite(Number(depth))) target.depth = Number(depth);
  if (!positionType) return;
  const existingPos = existing && existing.position;
  if (existingPos && typeof existingPos === 'object') {
    const position = Object.assign({}, existingPos, { type: positionType });
    if (order !== undefined && Number.isFinite(Number(order))) position.order = Number(order);
    if (depth !== undefined && Number.isFinite(Number(depth))) position.depth = Number(depth);
    target.position = position;
    return;
  }
  target.position = positionType;
}

// 按 comment 稳定 upsert：存在则更新、不存在则创建，绝不产生重复条目。
//  - disabled 显式传 true/false 时才写 enabled
//  - keys 显式传入数组时才写关键字
//  - constant 显式传 true/false 时写蓝/绿灯（兼容 strategy.type + selective）
//  - depth / order / positionType 显式传入时写入 position
async function upsertEntry(bookName, { comment, content, disabled, keys, constant, depth, order, positionType } = {}) {
  const nm = String(bookName || '').trim();
  if (!nm) return false;
  const api = resolveWbApi();
  if (!api) { log.warn('[wb-gateway] 世界书接口不可用，upsertEntry 降级跳过'); return false; }
  const cm = String(comment == null ? '' : comment);
  const touchContent = content !== undefined;
  const text = touchContent ? String(content == null ? '' : content) : undefined;
  const touchEnabled = disabled === true || disabled === false;
  const nextKeys = keys !== undefined ? normalizeKeys(keys) : null;
  const touchKeys = nextKeys !== null;
  const touchConstant = constant === true || constant === false;
  const touchDepth = depth !== undefined && Number.isFinite(Number(depth));
  const touchOrder = order !== undefined && Number.isFinite(Number(order));
  const nextPositionType = String(positionType || '').trim();
  const touchPositionType = !!nextPositionType;
  try {
    const existing = await findEntryByComment(nm, cm);
    if (existing) {
      if (typeof api.set !== 'function') { log.warn('[wb-gateway] setLorebookEntries 不可用，无法更新条目'); return false; }
      const patch = { uid: existing.uid };
      if (String(existing.comment == null ? '' : existing.comment) !== cm) patch.comment = cm;
      if (touchContent) patch.content = text;
      if (touchEnabled) patch.enabled = !disabled;
      if (touchKeys) applyKeyFields(patch, nextKeys);
      if (touchConstant) {
        applyActivationFields(patch, constant, touchKeys ? nextKeys : entryKeyList(existing));
      } else if (touchKeys && existing.strategy && typeof existing.strategy === 'object') {
        patch.strategy = Object.assign({}, existing.strategy, { keys: nextKeys });
      }
      if (touchDepth || touchOrder || touchPositionType) {
        applyPositionFields(patch, {
          positionType: touchPositionType ? nextPositionType : '',
          order: touchOrder ? order : undefined,
          depth: touchDepth ? depth : undefined,
          existing,
        });
      }
      if (Object.keys(patch).length <= 1) return true;
      await api.set(nm, [patch]);
      return true;
    }
    if (typeof api.create !== 'function') { log.warn('[wb-gateway] createLorebookEntries 不可用，无法创建条目'); return false; }
    const fresh = {
      comment: cm,
      content: touchContent ? text : '',
      enabled: touchEnabled ? !disabled : true,
    };
    applyKeyFields(fresh, touchKeys ? nextKeys : []);
    if (touchConstant) applyActivationFields(fresh, constant, fresh.keys);
    else if (touchKeys) applyActivationFields(fresh, false, fresh.keys);
    if (touchDepth || touchOrder || touchPositionType) {
      applyPositionFields(fresh, {
        positionType: touchPositionType ? nextPositionType : '',
        order: touchOrder ? order : undefined,
        depth: touchDepth ? depth : undefined,
      });
    }
    await api.create(nm, [fresh]);
    return true;
  } catch (e) {
    log.warn(`[wb-gateway] upsertEntry 失败 (${nm}/${cm})：`, e);
    return false;
  }
}

function sameText(a, b) {
  return String(a == null ? '' : a) === String(b == null ? '' : b);
}

function entryIsConstant(entry) {
  if (!entry) return false;
  const type = String((entry.type || (entry.strategy && entry.strategy.type) || '')).trim();
  if (type === 'constant') return true;
  if (type === 'selective' || type === 'vectorized') return false;
  return entry.constant === true;
}

function entryIsEnabled(entry) {
  if (!entry) return true;
  if (entry.enabled === false || entry.disabled === true) return false;
  return true;
}

// bindings 专用：确保条目存在并同步 content / keys / 蓝绿灯 / 位置顺序。无变化则跳过写入。
async function ensureWorldbookEntry(bookName, spec = {}, options = {}) {
  const nm = String(bookName || '').trim();
  const cm = String(spec.comment == null ? '' : spec.comment).trim();
  if (!nm || !cm) return { ok: false, skipped: true, reason: 'invalid-args' };
  const content = spec.content !== undefined ? String(spec.content == null ? '' : spec.content) : undefined;
  const keys = spec.keys !== undefined ? normalizeKeys(spec.keys) : null;
  const constant = spec.constant === true || spec.constant === false ? spec.constant : undefined;
  const order = spec.order !== undefined && Number.isFinite(Number(spec.order)) ? Number(spec.order) : undefined;
  const depth = spec.depth !== undefined && Number.isFinite(Number(spec.depth)) ? Number(spec.depth) : undefined;
  const positionType = String(spec.positionType || '').trim() || undefined;
  try {
    const existing = await findEntryByComment(nm, cm);
    if (!existing && options.createIfMissing === false) {
      return { ok: true, skipped: true, reason: 'no-data' };
    }
    if (existing) {
      const sameContent = content === undefined || sameText(existing.content, content);
      const sameKeys = keys === null || sameKeyList(entryKeyList(existing), keys);
      const sameConst = constant === undefined || entryIsConstant(existing) === constant;
      const sameOrder = order === undefined || entryOrderValue(existing) === order;
      const samePos = !positionType || entryPositionType(existing) === positionType;
      const sameComment = String(existing.comment == null ? '' : existing.comment) === cm;
      const sameEnabled = entryIsEnabled(existing) === (spec.enabled !== false);
      if (sameContent && sameKeys && sameConst && sameOrder && samePos && sameComment && sameEnabled) {
        return { ok: true, skipped: true, reason: 'unchanged' };
      }
    }
    const ok = await upsertEntry(nm, {
      comment: cm,
      content,
      keys: keys === null ? undefined : keys,
      constant,
      disabled: spec.enabled === false,
      depth,
      order,
      positionType,
    });
    return { ok: !!ok, skipped: false, reason: ok ? (existing ? 'updated' : 'created') : 'write-failed' };
  } catch (e) {
    log.warn(`[wb-gateway] ensureWorldbookEntry 失败 (${nm}/${cm})：`, e);
    return { ok: false, skipped: false, reason: 'error' };
  }
}

// 只更新关键字；条目不存在时若提供 content 则创建，否则跳过。
async function setEntryKeys(bookName, comment, keys, options = {}) {
  const nm = String(bookName || '').trim();
  const cm = String(comment == null ? '' : comment).trim();
  const nextKeys = normalizeKeys(keys);
  if (!nm || !cm || nextKeys === null) return { ok: false, skipped: true, reason: 'invalid-args' };
  try {
    const existing = await findEntryByComment(nm, cm);
    if (!existing) {
      const content = options.content != null ? String(options.content) : '';
      if (!content && options.createIfMissing !== true) return { ok: false, skipped: true, reason: 'entry-not-found' };
      return ensureWorldbookEntry(nm, {
        comment: cm,
        content,
        keys: nextKeys,
        constant: false,
        enabled: true,
      });
    }
    if (sameKeyList(entryKeyList(existing), nextKeys)) {
      return { ok: true, skipped: true, reason: 'unchanged' };
    }
    const ok = await upsertEntry(nm, { comment: cm, keys: nextKeys, constant: false });
    return { ok: !!ok, skipped: false, reason: ok ? 'written' : 'write-failed' };
  } catch (e) {
    log.warn(`[wb-gateway] setEntryKeys 失败 (${nm}/${cm})：`, e);
    return { ok: false, skipped: false, reason: 'error' };
  }
}

// 在保留目标条目原内容的基础上追加文本（条目不存在则等价于写入新值）。
async function appendToEntry(bookName, comment, text, sep = '\n', options = {}) {
  const existing = await findEntryByComment(bookName, comment);
  const prev = existing && existing.content != null ? String(existing.content) : '';
  const add = String(text == null ? '' : text);
  const merged = prev ? (prev + String(sep) + add) : add;
  const disabled = options && (options.disabled === true || options.disabled === false) ? options.disabled : undefined;
  return upsertEntry(bookName, { comment, content: merged, disabled });
}

// 按 comment 删除条目（不存在/不可用 → false）。
async function deleteEntryByComment(bookName, comment) {
  const nm = String(bookName || '').trim();
  if (!nm) return false;
  const api = resolveWbApi();
  if (!api || typeof api.del !== 'function') { log.warn('[wb-gateway] 删除接口不可用，deleteEntryByComment 降级跳过'); return false; }
  try {
    const existing = await findEntryByComment(nm, comment);
    if (!existing) return false;
    await api.del(nm, [existing.uid]);
    return true;
  } catch (e) {
    log.warn(`[wb-gateway] deleteEntryByComment 失败 (${nm})：`, e);
    return false;
  }
}

export {
  isWorldbookApiAvailable,
  getCharPrimaryBook,
  getEntries,
  findEntryByComment,
  upsertEntry,
  setEntryKeys,
  ensureWorldbookEntry,
  appendToEntry,
  deleteEntryByComment,
  normalizeKeys,
};
