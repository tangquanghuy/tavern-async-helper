// 世界书动态选择脚本：把 EJS / 纯文本管道解析成条目名，再解析到具体条目。
// 纯函数，不碰酒馆 API；跑脚本、读变量在 worldbook.js。

function worldbookSelectEntryKey(book, uid) {
  return `${String(book || '')}::${uid == null ? '' : String(uid)}`;
}

function parseWorldbookSelectRef(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  if (text.startsWith('#') || text.startsWith('//') || text.startsWith('<!--')) return null;
  if (text.startsWith('<') && !text.startsWith('<<')) return null;
  const sep = text.indexOf('::');
  if (sep > 0) {
    const book = text.slice(0, sep).trim();
    const name = text.slice(sep + 2).trim();
    if (!book || !name) return null;
    return { book, name };
  }
  return { book: '', name: text };
}

function parseWorldbookSelectOutput(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map(line => parseWorldbookSelectRef(line))
    .filter(Boolean);
}

function normalizeSelectCall(a, b) {
  if (a && typeof a === 'object' && !Array.isArray(a)) {
    return {
      book: String(a.book || a.world || a.worldbook || '').trim(),
      name: String(a.comment || a.name || a.title || a.uid || '').trim(),
    };
  }
  if (b != null && String(b).trim()) {
    return { book: String(a || '').trim(), name: String(b).trim() };
  }
  return parseWorldbookSelectRef(a) || { book: '', name: '' };
}

function mergeSelectRefs(primary, secondary) {
  const out = [];
  const seen = new Set();
  for (const ref of [...(Array.isArray(primary) ? primary : []), ...(Array.isArray(secondary) ? secondary : [])]) {
    if (!ref || !String(ref.name || '').trim()) continue;
    const next = { book: String(ref.book || '').trim(), name: String(ref.name || '').trim() };
    const key = `${next.book}::${next.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(next);
  }
  return out;
}

function formatSelectCall(comment, bookName = '') {
  const escape = (value) => String(value || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const name = escape(comment);
  const book = String(bookName || '').trim();
  if (book) return `select('${escape(book)}', '${name}')`;
  return `select('${name}')`;
}

function formatSelectRefLabel(ref) {
  if (!ref || !ref.name) return '';
  return ref.book ? `${ref.book}::${ref.name}` : String(ref.name);
}

function entryMatchesSelectRef(entry, bookName, ref) {
  if (!entry || !ref || !String(ref.name || '').trim()) return false;
  if (ref.book && String(ref.book) !== String(bookName || '')) return false;
  const needle = String(ref.name).trim();
  if (entry.uid != null && String(entry.uid) === needle) return true;
  const comment = String(entry.comment || '').trim();
  const name = String(entry.name || '').trim();
  return comment === needle || name === needle;
}

function collectSelectBooksToLoad(refs, loadedBooks) {
  const loaded = new Set((Array.isArray(loadedBooks) ? loadedBooks : []).map(name => String(name || '').trim()).filter(Boolean));
  const extra = [];
  for (const ref of Array.isArray(refs) ? refs : []) {
    const book = String(ref && ref.book || '').trim();
    if (!book || loaded.has(book)) continue;
    loaded.add(book);
    extra.push(book);
  }
  return extra;
}

function resolveWorldbookSelectRefs(refs, catalogs, options = {}) {
  const enabledBookSet = options.enabledBookSet instanceof Set
    ? options.enabledBookSet
    : new Set(Array.isArray(options.enabledBooks) ? options.enabledBooks : []);
  const restrictEnabled = enabledBookSet.size > 0;
  const matched = [];
  const seen = new Set();
  const unmatched = [];

  for (const ref of Array.isArray(refs) ? refs : []) {
    if (!ref || !String(ref.name || '').trim()) continue;
    let found = null;
    for (const catalog of Array.isArray(catalogs) ? catalogs : []) {
      const book = String(catalog && catalog.book || '').trim();
      if (!book) continue;
      if (ref.book && ref.book !== book) continue;
      if (!ref.book && restrictEnabled && !enabledBookSet.has(book)) continue;
      const entry = (catalog.entries || []).find(item => entryMatchesSelectRef(item, book, ref));
      if (entry) {
        found = { book, entry };
        break;
      }
    }
    if (!found) {
      unmatched.push({ book: String(ref.book || '').trim(), name: String(ref.name || '').trim() });
      continue;
    }
    const key = worldbookSelectEntryKey(found.book, found.entry && found.entry.uid);
    if (seen.has(key)) continue;
    seen.add(key);
    matched.push(found);
  }
  return { matched, unmatched };
}

function summarizeWorldbookEntry(entry, bookName) {
  const strategy = entry && entry.strategy && typeof entry.strategy === 'object' ? entry.strategy : {};
  const enabled = !!(entry && entry.enabled !== false && entry.disabled !== true && entry.disable !== true);
  return {
    book: String(bookName || ''),
    uid: entry && entry.uid,
    comment: String((entry && (entry.comment || entry.name)) || ''),
    name: String((entry && (entry.name || entry.comment)) || ''),
    enabled,
    type: String(strategy.type || (entry && entry.type) || ''),
    keys: Array.isArray(strategy.keys) ? strategy.keys.slice() : [],
  };
}

export {
  collectSelectBooksToLoad,
  entryMatchesSelectRef,
  formatSelectCall,
  formatSelectRefLabel,
  mergeSelectRefs,
  normalizeSelectCall,
  parseWorldbookSelectOutput,
  parseWorldbookSelectRef,
  resolveWorldbookSelectRefs,
  summarizeWorldbookEntry,
  worldbookSelectEntryKey,
};
