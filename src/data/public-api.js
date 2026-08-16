// data/public-api.js —— AcuData 公共查询/视图/订阅 API；写库为可选注入。
import { cloneSafe, queryDatabase } from './query-engine.js';
import { executeDataView, findView, serializeDataView } from './view-engine.js';

const ACU_DATA_EVENT_CHANGED = 'acu-data:changed';
const ACU_DATA_EVENT_READY = 'acu-data:ready';

function createAcuDataApi(deps = {}) {
  const listeners = new Set();
  const getDb = () => typeof deps.getDatabase === 'function' ? deps.getDatabase() : {};
  const getViews = () => typeof deps.getViews === 'function' ? deps.getViews() : [];
  const revision = () => Number(typeof deps.getRevision === 'function' ? deps.getRevision() : 0) || 0;
  const ensure = async () => { if (typeof deps.ensureReady === 'function') await deps.ensureReady(); };
  const notify = change => { for (const fn of Array.from(listeners)) { try { fn(cloneSafe(change)); } catch (_) {} } };
  const queryViewSync = (id, params = {}, options = {}) => {
    const view = findView(getViews(), id);
    return executeDataView(getDb(), view, params, {
      revision: revision(),
      serializer: options.serializer,
      getRecentChatText: options.getRecentChatText,
      chatText: options.chatText,
    });
  };
  return {
    version: 1,
    events: { CHANGED: ACU_DATA_EVENT_CHANGED, READY: ACU_DATA_EVENT_READY },
    async ready() { await ensure(); return true; },
    async listTables() { await ensure(); return Object.keys((getDb() && getDb().tables) || {}); },
    async describeTable(name) { await ensure(); const table = getDb() && getDb().tables && getDb().tables[String(name || '')]; return table ? cloneSafe({ name: table.name, primaryKey: table.primaryKey, columns: table.columns }) : null; },
    async get(table, primaryKey) { await ensure(); const result = queryDatabase(getDb(), { from: table, primaryKey }, { revision: revision() }); return result.rows[0]; },
    async query(spec) { await ensure(); return queryDatabase(getDb(), spec || {}, { revision: revision() }); },
    async listViews() { await ensure(); return getViews().map(view => ({ id: view.id, name: view.name || view.id })); },
    async queryView(id, params = {}, options = {}) { await ensure(); return queryViewSync(id, params, options); },
    async renderView(id, params = {}, options = {}) { await ensure(); const result = queryViewSync(id, params, options); const view = findView(getViews(), id) || {}; return serializeDataView(result, Object.assign({}, view.serializer || {}, options.serializer || {}, options.format ? { format: options.format } : {})); },
    subscribe(filter, callback) {
      const fn = typeof filter === 'function' ? filter : callback;
      const spec = typeof filter === 'function' ? {} : (filter || {});
      if (typeof fn !== 'function') return () => {};
      const wrapped = change => {
        const wanted = Array.isArray(spec.tables) ? spec.tables.map(String) : [];
        const changed = Array.isArray(change && change.tables) ? change.tables.map(item => typeof item === 'string' ? item : item.table) : [];
        if (!wanted.length || wanted.some(table => changed.includes(table))) fn(change);
      };
      listeners.add(wrapped);
      return () => listeners.delete(wrapped);
    },
    async watchView(id, params, callback, options = {}) {
      await ensure();
      const view = findView(getViews(), id);
      if (!view || typeof callback !== 'function') return () => {};
      const tables = (Array.isArray(view.sections) ? view.sections : [{ query: view.query || { from: view.from } }])
        .map(section => String(section && section.query && (section.query.from || section.query.table) || '')).filter(Boolean);
      const refresh = async () => callback(await this.queryView(id, params || {}, options));
      await refresh();
      return this.subscribe({ tables }, () => { refresh(); });
    },
    async applyPatches(patches) {
      await ensure();
      if (typeof deps.applyPatches !== 'function') return { ok: false, persisted: false, error: 'database is read-only' };
      return deps.applyPatches(Array.isArray(patches) ? patches : []);
    },
    async writeRow(table, primaryKey, values) {
      return this.applyPatches([{ op: 'write', table, primaryKey, values }]);
    },
    async deleteRow(table, primaryKey) {
      return this.applyPatches([{ op: 'delete', table, primaryKey }]);
    },
    _queryViewSync: queryViewSync,
    _notify: notify,
  };
}

export { ACU_DATA_EVENT_CHANGED, ACU_DATA_EVENT_READY, createAcuDataApi };
