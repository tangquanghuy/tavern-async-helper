// 由 _split.mjs 自动从单文件 IIFE 拆出（零 dedent，原样保留）。
import { deepMerge, structuredCloneSafe } from '../core/utils.js';
import { SCRIPT_ID, getCore } from '../core/env.js';
import { CONFIG, log, rt, setConfig } from '../core/state.js';
import { BEAUTIFY_LIVE_REVIEW_HTML, BEAUTIFY_OMEN_HTML, BEAUTIFY_SEAL_HTML, DEFAULT_API_PROFILE, DEFAULT_CONFIG, DEFAULT_OUTPUTS, DEFAULT_PLACEMENT_BY_TRIGGER, DEFAULT_REGEXES, DEFAULT_SCHEME, DEFAULT_UNITS, LEGACY_OMEN_DETAILS_HTML, LEGACY_PLACEMENT_ALIASES, LEGACY_SEAL_DETAILS_HTML, LIVE_REVIEW_BEAUTIFY_REGEX_NAME, NOTE_BEAUTIFY_REGEX_NAME, ORDER_REGEX_NAME, OUTPUT_PLACEMENTS, OUTPUT_SOURCES, OUTPUT_SOURCE_RENDER, PLACEMENTS_BY_TRIGGER, REVIEW_BEAUTIFY_REGEX_NAME, SCHEME_FIELDS, SINK_PLACEMENTS, PROMPT_STRUCTURE_VERSION, PROMPT_ROLES, RESPONSE_MODES, FIELD_SCHEMA_TYPES, DB_ROW_MODES, DB_QUERY_OPERATIONS, DB_WRITE_STRATEGIES, DEFAULT_PROMPT_HEAD, DEFAULT_FORMAT_PROMPT, DEFAULT_PROMPT_TAIL, TRIGGER_ASYNC, TRIGGER_PREFLIGHT, WAITER_BODY_MODULE_ID, WAITER_WORLDBOOK_MODULE_ID, WORKER_TRIGGERS, unitResponseFields } from './defaults.js';
import { LEGACY_REVIEW_REGEX_IDS, getOrderArgs, getOrderKeyword, normalizeRegexCard, parseWaiterJson } from '../runtime/runtime.js';

  // ---- 配置方案（Scheme）访问层（design 增补 B.2）----
  // 策略：真相存于 CONFIG.schemes.list[currentSchemeId]；加载/切换后把当前方案各字段「投影」到 CONFIG 顶层
  // （对象按引用共享、标量按值），使现有大量直接读写 CONFIG.units/review/... 的代码透明命中当前方案；
  // 保存/切换/导出前调用 syncConfigToScheme() 把顶层回写方案，序列化时丢弃顶层投影副本只持久化机器级 + schemes。

  function normalizeSchemes() {
    if (!CONFIG.schemes || typeof CONFIG.schemes !== 'object') CONFIG.schemes = {};
    if (!CONFIG.schemes.list || typeof CONFIG.schemes.list !== 'object') CONFIG.schemes.list = {};
    const list = CONFIG.schemes.list;
    if (!Object.keys(list).length) list.default = structuredCloneSafe(DEFAULT_SCHEME);
    for (const key of Object.keys(list)) {
      const s = list[key];
      if (!s || typeof s !== 'object') { delete list[key]; continue; }
      s.id = String(s.id || key).trim() || key;
      s.name = String(s.name || s.id).trim() || s.id;
      for (const f of SCHEME_FIELDS) {
        if (!(f in s)) s[f] = structuredCloneSafe(DEFAULT_SCHEME[f]);
      }
    }
    if (!Object.keys(list).length) list.default = structuredCloneSafe(DEFAULT_SCHEME);
    let cur = String(CONFIG.schemes.currentSchemeId || '').trim();
    if (!list[cur]) cur = list.default ? 'default' : Object.keys(list)[0];
    CONFIG.schemes.currentSchemeId = cur;
  }

  function getScheme() {
    normalizeSchemes();
    return CONFIG.schemes.list[CONFIG.schemes.currentSchemeId];
  }

  // 把当前方案各字段投影到 CONFIG 顶层（对上层调用点透明）。
  function projectSchemeToConfig() {
    const s = getScheme();
    for (const f of SCHEME_FIELDS) CONFIG[f] = s[f];
  }

  // 把 CONFIG 顶层（运行时/面板可能已重新赋值）回写到当前方案，作为序列化/切换/导出前的收口。
  function syncConfigToScheme() {
    const s = getScheme();
    for (const f of SCHEME_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(CONFIG, f)) s[f] = CONFIG[f];
    }
  }

  // 副 API 连接只进本机浏览器缓存，不进脚本变量（避免随角色卡/脚本导出泄露 key）。
  const API_CACHE_KEY = `${SCRIPT_ID}_api`;
  const API_CACHE_FIELDS = ['api', 'apiPool'];

  function getBrowserStorage() {
    try {
      const { win } = getCore();
      if (win && win.localStorage) return win.localStorage;
    } catch (_) {}
    try {
      const store = globalThis.localStorage;
      if (store && typeof store.getItem === 'function' && typeof store.setItem === 'function') return store;
    } catch (_) {}
    return null;
  }

  function callTavern(name, ...args) {
    const fn = typeof globalThis[name] === 'function' ? globalThis[name] : null;
    if (!fn) throw new Error(`${name} 不可用`);
    return fn(...args);
  }

  function readApiCache() {
    try {
      const store = getBrowserStorage();
      if (!store) return null;
      const raw = store.getItem(API_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function writeApiCache() {
    try {
      const store = getBrowserStorage();
      if (!store) return false;
      store.setItem(API_CACHE_KEY, JSON.stringify({
        apiPool: structuredCloneSafe(CONFIG.apiPool),
        api: structuredCloneSafe(CONFIG.api),
      }));
      return true;
    } catch (_) {
      return false;
    }
  }

  function applyApiCache(cache) {
    if (!cache || typeof cache !== 'object') return false;
    let applied = false;
    if (Array.isArray(cache.apiPool)) {
      CONFIG.apiPool = cache.apiPool;
      applied = true;
    }
    if (cache.api && typeof cache.api === 'object') {
      CONFIG.api = cache.api;
      applied = true;
    }
    return applied;
  }

  function scriptHasApiFields(saved) {
    if (!saved || typeof saved !== 'object') return false;
    return API_CACHE_FIELDS.some(key => Object.prototype.hasOwnProperty.call(saved, key));
  }

  // 序列化进脚本变量：丢弃顶层投影副本和副 API 连接（连接走浏览器缓存）。
  function serializeConfig() {
    const out = {};
    for (const k of Object.keys(CONFIG)) {
      if (SCHEME_FIELDS.includes(k)) continue;
      if (API_CACHE_FIELDS.includes(k)) continue;
      out[k] = CONFIG[k];
    }
    return out;
  }

  // ---- 方案管理：导出 / 导入 / 切换（design 增补 B.3/B.4，Req 13.3/13.4/13.5/13.6/13.7）----

  // 规整单个方案对象（导入用，不依赖当前投影）：补齐字段 + 走各 normalize* 的等价校验。
  function normalizeSchemeObject(scheme, idHint) {
    const s = scheme && typeof scheme === 'object' ? scheme : {};
    const out = { id: String(s.id || idHint || '').trim(), name: String(s.name || '').trim() };
    for (const f of SCHEME_FIELDS) {
      out[f] = (f in s) ? s[f] : structuredCloneSafe(DEFAULT_SCHEME[f]);
    }
    if (!out.id) out.id = `scheme_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    if (!out.name) out.name = out.id;
    // units 规整
    if (!Array.isArray(out.units)) out.units = structuredCloneSafe(DEFAULT_UNITS);
    out.units = out.units.map(normalizeUnit);
    const presetSource = out.presets && typeof out.presets === 'object' && !Array.isArray(out.presets) ? out.presets : {};
    out.presets = Object.fromEntries(Object.entries(presetSource).map(([name, preset]) => [name, normalizePresetObject(preset)]));
    if (!Object.keys(out.presets).length) out.presets.default = normalizePresetObject({});
    if (!out.presets[out.currentPreset]) out.currentPreset = Object.keys(out.presets)[0];
    const review = out.review && typeof out.review === 'object' ? out.review : {};
    const outputs = Array.isArray(review.outputs) ? review.outputs : [];
    out.review = Object.assign({}, review, { outputs: outputs.map((item, i) => normalizeOutputModule(item, item && item.placement === 'preflight' ? TRIGGER_PREFLIGHT : TRIGGER_ASYNC, i)) });
    out.database = normalizeDatabaseScheme(out.database);
    if (!out.database.tables.length) out.database.tables = deriveTablesFromScheme(out);
    return out;
  }

  function genSchemeId() {
    return `scheme_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  }

  // 导出当前（或指定）方案为 JSON 字符串；不含 apiPool 连接明文（方案本就不存连接，apiId 仅字符串引用）。
  // 采用严格字段白名单投影（config-assistant-workflow Req 9.1/9.2/9.4）：方案只承载最终落地配置，
  // 即 id/name + SCHEME_FIELDS，天然不含任何 spec 工作区状态（当前相位/需求·设计·任务清单产物/闸门/
  // 对话历史/mode/status 等）。spec 工作区存于独立 IndexedDB（workspace-store），本就不在方案对象里；
  // 此处的白名单投影再加一道保险：即便 specWorkspace / __workspace__ / messages / artifacts / gates /
  // phase 之类的键被误挂到方案对象上，也一律被剔除，不会随导出泄露。同时也天然剔除机器级连接字段
  // （apiPool / concurrencyLimit 不在 SCHEME_FIELDS 内）。
  function exportScheme(id) {
    syncConfigToScheme();
    normalizeSchemes();
    const sid = String(id || CONFIG.schemes.currentSchemeId || 'default').trim();
    const scheme = CONFIG.schemes.list[sid] || CONFIG.schemes.list[CONFIG.schemes.currentSchemeId];
    const copy = { id: String(scheme.id || sid), name: String(scheme.name || scheme.id || sid) };
    for (const f of SCHEME_FIELDS) {
      copy[f] = structuredCloneSafe(scheme[f]);
    }
    return JSON.stringify(copy, null, 2);
  }

  // 导入方案 JSON：解析→规整→存入 list。overwriteByName=true 时按同名覆盖，否则始终新 id。
  // 返回新方案 id（失败抛错）。
  function importScheme(json, { overwriteByName = false, activate = false } = {}) {
    const parsed = typeof json === 'string' ? JSON.parse(json) : json;
    if (!parsed || typeof parsed !== 'object') throw new Error('方案 JSON 无效');
    normalizeSchemes();
    const list = CONFIG.schemes.list;
    let targetId = '';
    if (overwriteByName) {
      const wantName = String(parsed.name || '').trim();
      const hit = Object.keys(list).find(k => list[k] && list[k].name === wantName);
      if (hit) targetId = hit;
    }
    if (!targetId) targetId = genSchemeId();
    const normalized = normalizeSchemeObject(parsed, targetId);
    normalized.id = targetId;
    list[targetId] = normalized;
    if (activate) switchScheme(targetId);
    return targetId;
  }

  // 用一份「新方案对象」整体替换当前方案并激活（配置助手 Agent 落地草稿用）。
  // 关键：方向是「方案 → CONFIG 投影」（向下），绝不调 syncConfigToScheme（那会用旧投影覆盖新方案）。
  // 返回当前方案 id。
  function applySchemeObject(schemeObj, { keepId = true } = {}) {
    normalizeSchemes();
    const curId = CONFIG.schemes.currentSchemeId;
    const targetId = keepId ? curId : genSchemeId();
    const normalized = normalizeSchemeObject(schemeObj, targetId);
    normalized.id = targetId;
    if (keepId && CONFIG.schemes.list[curId]) {
      // 保名优先：沿用旧方案名，除非新对象显式给了非空名
      normalized.name = String(schemeObj && schemeObj.name || '').trim() || CONFIG.schemes.list[curId].name || normalized.name;
    }
    CONFIG.schemes.list[targetId] = normalized;
    CONFIG.schemes.currentSchemeId = targetId;
    projectSchemeToConfig();
    // 方案级重规整（机器级不动）
    normalizeWorldbookProfiles();
    normalizeUnitsConfig();
    normalizeReviewOutputs();
    normalizeDataWrites();
    normalizeDataViews();
    normalizeWorldbookBindings();
    migrateRegexes();
    normalizePresetModules();
    syncConfigToScheme();
    rt.autoCounters = {};
    if (rt.autoFloor && typeof rt.autoFloor === 'object') rt.autoFloor.lastRun = {};
    else rt.autoFloor = { seen: null, lastRun: {} };
    return targetId;
  }

  function formatBackupStamp(d = new Date()) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  }

  // 列出本机方案（只读 id/名称，不含正文）。配置助手备份前先看有哪些方案。
  function listSchemes() {
    normalizeSchemes();
    return Object.keys(CONFIG.schemes.list).map((id) => {
      const s = CONFIG.schemes.list[id];
      return { id, name: String((s && s.name) || id) };
    });
  }

  // 把指定方案复制进 list，不切换当前方案。scheme 可传入会话起点快照，避免备份已被面板改过的 live 对象。
  function duplicateScheme(sourceId, { name, scheme } = {}) {
    normalizeSchemes();
    const sid = String(sourceId || CONFIG.schemes.currentSchemeId || '').trim();
    const src = (scheme && typeof scheme === 'object') ? scheme : CONFIG.schemes.list[sid];
    if (!src || typeof src !== 'object') throw new Error(sid ? `找不到方案：${sid}` : '找不到要备份的方案');
    const newId = genSchemeId();
    const normalized = normalizeSchemeObject(src, newId);
    normalized.id = newId;
    const srcName = String(
      (scheme && scheme.name) || (CONFIG.schemes.list[sid] && CONFIG.schemes.list[sid].name) || src.name || sid || '方案',
    ).trim() || '方案';
    const want = String(name || '').trim();
    normalized.name = want || `${srcName}-备份-${formatBackupStamp()}`;
    CONFIG.schemes.list[newId] = normalized;
    return { id: newId, name: normalized.name };
  }

  // 切换当前方案：回写旧方案→设新 id→重投影→重规整→清运行时态。面板重渲染由调用方负责（保持纯函数可测）。
  function switchScheme(id, options = {}) {
    if (!(options && options.skipCurrentSync === true)) syncConfigToScheme();
    normalizeSchemes();
    const sid = String(id || '').trim();
    if (!CONFIG.schemes.list[sid]) return false;
    CONFIG.schemes.currentSchemeId = sid;
    projectSchemeToConfig();
    // 方案级重规整（apiPool/concurrencyLimit 等机器级不动，满足 Req 13.6）
    normalizeWorldbookProfiles();
    normalizeUnitsConfig();
    normalizeReviewOutputs();
    normalizeDataWrites();
    normalizeDataViews();
    normalizeWorldbookBindings();
    migrateRegexes();
    normalizePresetModules();
    syncConfigToScheme();
    // 清运行时态：auto 楼层锚点随方案重置（seen 保留，避免把当前聊天历史当成新楼层）
    rt.autoCounters = {};
    if (rt.autoFloor && typeof rt.autoFloor === 'object') rt.autoFloor.lastRun = {};
    else rt.autoFloor = { seen: null, lastRun: {} };
    return true;
  }

  // Rebuild the source-defined default before projecting it; never sync the deleted projection back.
  function deleteCurrentScheme() {
    normalizeSchemes();
    const list = CONFIG.schemes.list;
    const deletedId = CONFIG.schemes.currentSchemeId;
    const resetOnly = deletedId === 'default';
    if (!resetOnly) delete list[deletedId];
    list.default = structuredCloneSafe(DEFAULT_SCHEME);
    list.default.id = 'default';
    list.default.name = String(list.default.name || '默认方案');
    const ok = switchScheme('default', { skipCurrentSync: true });
    return { ok, reason: ok ? '' : 'switch_failed', resetOnly, deletedId, currentSchemeId: CONFIG.schemes.currentSchemeId };
  }

  function loadConfig() {
    let repairedDefault = false;
    let scriptHadApi = false;
    try {
      const vars = callTavern('getVariables', { type: 'script' }) || {};
      const saved = vars[SCRIPT_ID];
      if (saved && typeof saved === 'object') {
        scriptHadApi = scriptHasApiFields(saved);
        const next = deepMerge(structuredCloneSafe(DEFAULT_CONFIG), saved);
        const savedDefaultsVersion = Math.max(0, Math.floor(Number(saved.schemeDefaultsVersion) || 0));
        const currentDefaultsVersion = Math.max(1, Math.floor(Number(DEFAULT_CONFIG.schemeDefaultsVersion) || 1));
        if (savedDefaultsVersion < currentDefaultsVersion) {
          if (!next.schemes || typeof next.schemes !== 'object') next.schemes = {};
          if (!next.schemes.list || typeof next.schemes.list !== 'object') next.schemes.list = {};
          next.schemes.list.default = structuredCloneSafe(DEFAULT_SCHEME);
          next.schemeDefaultsVersion = currentDefaultsVersion;
          repairedDefault = true;
        }
        setConfig(next);
      }
    } catch (e) {
      log.warn('读取配置失败，使用默认配置：', e);
    }
    const apiCache = readApiCache();
    if (apiCache) applyApiCache(apiCache);
    // Normalize the current storage model after the one-time default repair.
    normalizeSchemes();
    projectSchemeToConfig();
    // 机器级规整
    normalizeApiPoolConfig();
    normalizePreflightConfig();
    // 方案级规整（操作投影到 CONFIG 顶层的当前方案字段）
    normalizeWorldbookProfiles();
    normalizeUnitsConfig();
    normalizeReviewOutputs();
    normalizeDataWrites();
    normalizeDataViews();
    normalizeWorldbookBindings();
    migrateRegexes();
    normalizePresetModules();
    syncConfigToScheme();
    // 默认方案修复，或把旧脚本变量里的连接迁到本机缓存。
    if (repairedDefault || scriptHadApi) saveConfig();
  }

  function normalizeApiProfile(profile, index = 0) {
    const legacy = CONFIG && CONFIG.api && typeof CONFIG.api === 'object' ? CONFIG.api : {};
    const src = profile && typeof profile === 'object' ? profile : {};
    const out = Object.assign({}, DEFAULT_API_PROFILE, src);
    out.id = String(out.id || `api_${index + 1}`).trim() || `api_${index + 1}`;
    out.name = String(out.name || `副API ${index + 1}`).trim() || `副API ${index + 1}`;
    out.enabled = out.enabled !== false;
    const has = key => Object.prototype.hasOwnProperty.call(src, key);
    out.source = String(has('source') ? src.source : (legacy.source || 'custom')).trim() || 'custom';
    out.url = String(has('url') ? src.url : (legacy.url || DEFAULT_API_PROFILE.url || '')).trim();
    out.key = String(has('key') ? src.key : (legacy.key || ''));
    out.model = String(has('model') ? src.model : (legacy.model || DEFAULT_API_PROFILE.model || '')).trim();
    return out;
  }

  function normalizeApiPoolConfig() {
    let pool = Array.isArray(CONFIG.apiPool) ? CONFIG.apiPool.slice(0, 3) : [];
    if (!pool.length) {
      const legacy = CONFIG.api && typeof CONFIG.api === 'object' ? CONFIG.api : DEFAULT_API_PROFILE;
      pool = [Object.assign({}, DEFAULT_API_PROFILE, legacy, { id: 'api_primary', name: '副API 1', enabled: true })];
    }
    const seen = new Set();
    pool = pool.map((p, i) => {
      const out = normalizeApiProfile(p, i);
      if (seen.has(out.id)) out.id = `api_${Date.now()}_${i}`;
      seen.add(out.id);
      return out;
    });
    CONFIG.apiPool = pool.length ? pool : [normalizeApiProfile(DEFAULT_API_PROFILE, 0)];
    CONFIG.api = Object.assign({}, CONFIG.api || {}, CONFIG.apiPool[0]);
  }

  function getApiPool() {
    normalizeApiPoolConfig();
    return CONFIG.apiPool;
  }

  function getApiProfileById(id) {
    const pool = getApiPool();
    const key = String(id || '').trim();
    return pool.find(p => p.id === key && p.enabled !== false) || pool.find(p => p.enabled !== false) || pool[0] || DEFAULT_API_PROFILE;
  }

  function normalizePreflightConfig() {
    const src = CONFIG.preflight && typeof CONFIG.preflight === 'object' ? CONFIG.preflight : {};
    const timeoutMs = Number(src.timeoutMs);
    const depth = Number(src.depth);
    CONFIG.preflight = {
      enabled: !!src.enabled,
      timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 120000,
      depth: Number.isFinite(depth) ? depth : 0,
      role: ['system', 'user', 'assistant'].includes(src.role) ? src.role : 'system',
    };
  }

  function buildCustomApiFromProfile(profile) {
    const a = profile || {};
    const cfg = {};
    if (a.url) cfg.apiurl = a.url;
    if (a.key) cfg.key = a.key;
    if (a.model) cfg.model = a.model;
    if (a.source) cfg.source = a.source;
    return cfg;
  }

  // ---- 单元（unit）规整层（design §1.2）----
  // 把任意输入规整为合法 unit；保留未激活分支（sub/inline）数据，运行时才按 impl.type 取分支。
  function normalizePromptBlock(block, fallback) {
    const src = block && typeof block === 'object' && !Array.isArray(block) ? block : {};
    const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_PROMPT_HEAD;
    return {
      role: PROMPT_ROLES.includes(src.role) ? src.role : base.role,
      content: typeof src.content === 'string' ? src.content : String(base.content || ''),
    };
  }

  function normalizeFieldSchemaNode(field, { requireKey = true } = {}) {
    const src = field && typeof field === 'object' && !Array.isArray(field) ? field : {};
    const type = FIELD_SCHEMA_TYPES.includes(src.type) ? src.type : 'string';
    const out = { type, desc: String(src.desc || ''), required: src.required !== false };
    if (requireKey) out.key = String(src.key || '').trim();
    if (type === 'array') {
      const itemSource = src.items && typeof src.items === 'object' ? src.items : { type: 'string' };
      out.items = normalizeFieldSchemaNode(itemSource, { requireKey: false });
    }
    if (type === 'map') {
      const valueSource = src.values && typeof src.values === 'object' ? src.values : { type: 'string' };
      out.keyName = String(src.keyName || '').trim() || '名称';
      out.values = normalizeFieldSchemaNode(valueSource, { requireKey: false });
    }
    if (type === 'object') {
      out.properties = (Array.isArray(src.properties) ? src.properties : [])
        .map(item => normalizeFieldSchemaNode(item, { requireKey: true }))
        .filter(item => item.key);
      const keys = new Set(out.properties.map(item => item.key));
      if (keys.has('op') && keys.has('path')) {
        out.properties = out.properties.map(item => (
          item.key === 'value' ? { ...item, type: 'any', required: false } : item
        ));
      }
    }
    return out;
  }

  function normalizeUnitFields(fields, fallbackFields = []) {
    const normalized = (Array.isArray(fields) ? fields : [])
      .map(item => normalizeFieldSchemaNode(item, { requireKey: true }))
      .filter(item => item.key);
    if (normalized.length) return normalized;
    return (Array.isArray(fallbackFields) ? fallbackFields : [])
      .map(item => normalizeFieldSchemaNode(item, { requireKey: true }))
      .filter(item => item.key);
  }

  function normalizeUnitFormat(format, fallbackFields = []) {
    const src = format && typeof format === 'object' && !Array.isArray(format) ? format : {};
    return { fields: normalizeUnitFields(src.fields, fallbackFields) };
  }

  function normalizePresetObject(preset) {
    const src = preset && typeof preset === 'object' && !Array.isArray(preset) ? preset : {};
    const modules = (Array.isArray(src.modules) ? src.modules : [])
      .map((item, index) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
        const kind = ['body', 'worldbook', 'tools', 'task'].includes(item.kind) ? item.kind : 'task';
        const defaultRole = kind === 'body' ? 'user' : 'system';
        return {
          id: String(item.id || `module_${index + 1}`).trim() || `module_${index + 1}`,
          name: String(item.name || '').trim() || `Task module ${index + 1}`,
          enabled: item.enabled !== false,
          kind,
          role: PROMPT_ROLES.includes(item.role) ? item.role : defaultRole,
          content: typeof item.content === 'string' ? item.content : '',
          inputLabel: typeof item.inputLabel === 'string' ? item.inputLabel.trim() : '',
        };
      })
      .filter(Boolean);
    return {
      promptStructureVersion: PROMPT_STRUCTURE_VERSION,
      head: normalizePromptBlock(src.head, DEFAULT_PROMPT_HEAD),
      modules,
      formatPrompt: normalizePromptBlock(src.formatPrompt, DEFAULT_FORMAT_PROMPT),
      tail: normalizePromptBlock(src.tail, DEFAULT_PROMPT_TAIL),
      showWorldbook: src.showWorldbook === true,
    };
  }

  function normalizeDatabaseQuery(query, index = 0) {
    const src = query && typeof query === 'object' && !Array.isArray(query) ? query : {};
    const op = DB_QUERY_OPERATIONS.includes(src.op) ? src.op : 'all';
    const projection = (Array.isArray(src.projection) ? src.projection : [])
      .map(value => String(value || '').trim()).filter(Boolean);
    const limitValue = Math.floor(Number(src.limit));
    const out = {
      table: String(src.table || '').trim(),
      op,
      label: String(src.label || '').trim() || `Database query ${index + 1}`,
      projection,
    };
    if (op === 'get') out.primaryKey = structuredCloneSafe(src.primaryKey);
    if (op === 'where') {
      const where = src.where && typeof src.where === 'object' && !Array.isArray(src.where) ? src.where : {};
      out.where = structuredCloneSafe(where);
    }
    if (Number.isFinite(limitValue) && limitValue >= 1) out.limit = limitValue;
    return out;
  }

  function columnTypeFromField(type) {
    if (type === 'map') return 'object';
    if (['string', 'number', 'boolean', 'array', 'object'].includes(type)) return type;
    return 'string';
  }

  function normalizeTableDefinition(table) {
    const src = table && typeof table === 'object' && !Array.isArray(table) ? table : {};
    const name = String(src.name || '').trim();
    const columns = (Array.isArray(src.columns) ? src.columns : [])
      .filter(c => c && String(c.name || '').trim())
      .map(c => {
        const col = { name: String(c.name).trim(), type: columnTypeFromField(c.type) };
        const desc = String(c.desc || '').trim();
        if (desc) col.desc = desc;
        return col;
      });
    const primaryKey = String(src.primaryKey || '').trim() || (columns[0] && columns[0].name) || '';
    if (primaryKey && !columns.some(c => c.name === primaryKey)) {
      columns.unshift({ name: primaryKey, type: 'string' });
    }
    const persistLevel = String(src.persistLevel || '').trim().toLowerCase();
    const out = {
      name,
      primaryKey,
      columns,
      persistLevel: (persistLevel === 'character' || persistLevel === 'worldbook' || persistLevel === 'cross_chat' || persistLevel === 'cross-chat')
        ? 'character'
        : 'chat',
    };
    const desc = String(src.desc || '').trim();
    if (desc) out.desc = desc;
    return out;
  }

  function normalizeDatabaseScheme(database) {
    const src = database && typeof database === 'object' && !Array.isArray(database) ? database : {};
    let rawTables = [];
    if (Array.isArray(src.tables)) rawTables = src.tables;
    else if (src.tables && typeof src.tables === 'object') {
      rawTables = Object.keys(src.tables).map(name => Object.assign({ name }, src.tables[name]));
    }
    return { tables: rawTables.map(normalizeTableDefinition).filter(t => t.name) };
  }

  function collectUnitFieldMap(scheme) {
    const map = Object.create(null);
    const units = Array.isArray(scheme && scheme.units) ? scheme.units : [];
    for (const unit of units) {
      const fields = unit && unit.impl && unit.impl.sub && unit.impl.sub.format && unit.impl.sub.format.fields;
      if (!Array.isArray(fields)) continue;
      for (const field of fields) {
        const key = field && String(field.key || '').trim();
        if (key) map[key] = field;
      }
    }
    return map;
  }

  function deriveTablesFromScheme(scheme) {
    const fieldMap = collectUnitFieldMap(scheme);
    const writes = Array.isArray(scheme && scheme.dataWrites) ? scheme.dataWrites : [];
    const tables = [];
    const seen = new Set();
    for (const write of writes) {
      const patchTables = write && write.dbTarget && write.dbTarget.patchTables;
      if (!patchTables || typeof patchTables !== 'object' || Array.isArray(patchTables)) continue;
      for (const root of Object.keys(patchTables)) {
        const spec = patchTables[root];
        const tableName = typeof spec === 'string' ? spec.trim() : String(spec && spec.table || '').trim();
        const primaryKey = typeof spec === 'string' ? 'name' : (String(spec && spec.primaryKey || 'name').trim() || 'name');
        if (!tableName || seen.has(tableName)) continue;
        seen.add(tableName);
        const field = fieldMap[root];
        const props = field && field.values && Array.isArray(field.values.properties) ? field.values.properties : [];
        const columns = [{ name: primaryKey, type: 'string' }];
        for (const prop of props) {
          const key = prop && String(prop.key || '').trim();
          if (!key || key === primaryKey) continue;
          const col = { name: key, type: columnTypeFromField(prop.type) };
          const desc = String(prop.desc || '').trim();
          if (desc) col.desc = desc;
          columns.push(col);
        }
        const table = { name: tableName, primaryKey, columns, persistLevel: 'chat' };
        const desc = String(field && field.desc || '').trim();
        if (desc) table.desc = desc;
        tables.push(table);
      }
    }
    return tables;
  }

  function getSchemeTableDefinitions(scheme) {
    const declared = normalizeDatabaseScheme(scheme && scheme.database).tables;
    if (declared.length) return declared;
    return deriveTablesFromScheme(scheme || getScheme());
  }

  function normalizeUnit(unit, index = 0) {
    const src = unit && typeof unit === 'object' ? unit : {};
    const out = {};
    out.id = String(src.id || '').trim() || `unit_${index}_${Math.random().toString(16).slice(2)}`;
    out.name = String(src.name || '').trim() || '单元';
    out.enabled = src.enabled !== false;

    // trigger
    const trg = src.trigger && typeof src.trigger === 'object' ? src.trigger : {};
    const type = ['auto', 'order', 'pre'].includes(trg.type) ? trg.type : 'auto';
    const trigger = { type };
    if (type === 'auto') {
      const n = Math.floor(Number(trg.everyN));
      trigger.everyN = Number.isFinite(n) && n >= 1 ? n : 1;
    }
    trigger.keyword = String(trg.keyword || '').trim();
    trigger.situation = String(trg.situation || '').trim();
    out.trigger = trigger;

    // impl（保留未激活分支数据）
    const implSrc = src.impl && typeof src.impl === 'object' ? src.impl : {};
    const implType = ['sub', 'inline'].includes(implSrc.type) ? implSrc.type : 'sub';
    const subSrc = implSrc.sub && typeof implSrc.sub === 'object' ? implSrc.sub : {};
    const inlineSrc = implSrc.inline && typeof implSrc.inline === 'object' ? implSrc.inline : {};
    const sub = {
      apiId: String(subSrc.apiId || '').trim(),
      presetName: String(subSrc.presetName || CONFIG.currentPreset || '默认'),
      worldbookProfileId: String(subSrc.worldbookProfileId || 'default'),
      contextTurns: (() => { const n = Math.floor(Number(subSrc.contextTurns)); return Number.isFinite(n) && n >= 1 ? n : 6; })(),
      steward: subSrc.steward === true,
      responseMode: RESPONSE_MODES.includes(subSrc.responseMode) ? subSrc.responseMode : 'json',
      format: normalizeUnitFormat(subSrc.format, []),
    };
    const inlineFields = (Array.isArray(inlineSrc.fields) ? inlineSrc.fields : [])
      .map(x => x && typeof x === 'object' ? { name: String(x.name || '').trim(), content: String(x.content == null ? '' : x.content) } : null)
      .filter(x => x && x.name);
    out.impl = { type: implType, sub, inline: { fields: inlineFields } };

    // 决策来源（design 增补 A.3）：'self' 自主触发，或某管家单元 id 代为决定本轮激活。
    // inline 单元恒为 self（不可被托管，自身也不能当管家）；非字符串一律 'self'。
    out.decisionSource = (implType === 'sub' && typeof src.decisionSource === 'string' && src.decisionSource.trim())
      ? src.decisionSource.trim()
      : 'self';

    // 输入接线（unit-field-store Req 4）：引用世界书条目作为单元输入，由冷代码读取并拼入提示词。
    // 接线完全由配置驱动，单元内不写死条目标识；缺省为空数组（无接线）。
    const inputsSrc = src.inputs && typeof src.inputs === 'object' ? src.inputs : {};
    const wbEntries = (Array.isArray(inputsSrc.worldbookEntries) ? inputsSrc.worldbookEntries : [])
      .map(e => e && typeof e === 'object' ? {
        bookName: String(e.bookName || '').trim(),
        comment: String(e.comment || '').trim(),
        label: String(e.label || '').trim(),
      } : null)
      .filter(e => e && e.bookName && e.comment);
    const databaseQueries = (Array.isArray(inputsSrc.databaseQueries) ? inputsSrc.databaseQueries : [])
      .map(normalizeDatabaseQuery)
      .filter(query => query.table);
    out.inputs = { worldbookEntries: wbEntries, databaseQueries };

    const timeout = Number(src.timeoutMs);
    out.timeoutMs = Number.isFinite(timeout) && timeout > 0 ? timeout : 120000;
    out.retry = normalizeUnitRetry(src.retry);
    return out;
  }

  // 失败重试：默认开启，首次失败后再试 3 次。maxRetries=0 表示开着但不重试（只跑 1 次）。
  function normalizeUnitRetry(src) {
    const raw = src && typeof src === 'object' && !Array.isArray(src) ? src : {};
    const n = Math.floor(Number(raw.maxRetries));
    return {
      enabled: raw.enabled !== false,
      maxRetries: Number.isFinite(n) ? Math.min(10, Math.max(0, n)) : 3,
    };
  }

  function normalizeUnitsConfig() {
    if (!Array.isArray(CONFIG.units)) CONFIG.units = structuredCloneSafe(DEFAULT_UNITS);
    CONFIG.units = CONFIG.units.map(normalizeUnit);
    normalizeStewards();
  }

  // 管家后置校验（design 增补 A.3，Req 12.2/12.9）：
  // 1) steward 角色按 trigger 分 pre/post，各窗口至多一个，多余清 steward=false。
  // 2) 每个 decisionSource!=='self' 的单元，其归属管家须存在、是 sub steward、且窗口匹配单元触发，否则回退 'self'。
  //    窗口匹配：pre 管家可管 pre 受管单元（同步取数）+ auto/order 受管单元（排程）；post(=auto) 管家只能管 auto/order 受管单元。
  function normalizeStewards() {
    const units = Array.isArray(CONFIG.units) ? CONFIG.units : [];
    // 第一步：确定 pre/post 管家各一
    let preSteward = null, postSteward = null;
    for (const u of units) {
      if (!u || u.impl.type !== 'sub' || u.impl.sub.steward !== true) continue;
      const win = u.trigger.type === 'pre' ? 'pre' : (u.trigger.type === 'auto' ? 'post' : null);
      if (win === 'pre') {
        if (!preSteward) preSteward = u; else u.impl.sub.steward = false;
      } else if (win === 'post') {
        if (!postSteward) postSteward = u; else u.impl.sub.steward = false;
      } else {
        // order 触发的单元不能当管家（无独立决策窗口）
        u.impl.sub.steward = false;
      }
    }
    // 第二步：校验每个受管单元的归属
    const stewardWindow = (id) => {
      if (preSteward && preSteward.id === id) return 'pre';
      if (postSteward && postSteward.id === id) return 'post';
      return null;
    };
    for (const u of units) {
      if (!u || u.decisionSource === 'self') continue;
      const win = stewardWindow(u.decisionSource);
      if (!win) { u.decisionSource = 'self'; continue; }
      // 管家不能托管自己
      if (u.decisionSource === u.id) { u.decisionSource = 'self'; continue; }
      const t = u.trigger.type;
      // pre 管家可管 pre / auto / order；post 管家只可管 auto / order
      const ok = win === 'pre' ? ['pre', 'auto', 'order'].includes(t) : ['auto', 'order'].includes(t);
      if (!ok) u.decisionSource = 'self';
    }
  }

  // 输出模块规整：保留 sourceUnitId（design §1.4），其余沿用 normalizeOutputModule。
  function normalizeDataViews() {
    if (!Array.isArray(CONFIG.dataViews)) CONFIG.dataViews = [];
    const seen = new Set();
    CONFIG.dataViews = CONFIG.dataViews.filter(view => {
      if (!view || typeof view !== 'object') return false;
      view.id = String(view.id || '').trim();
      if (!view.id || seen.has(view.id)) return false;
      seen.add(view.id);
      view.name = String(view.name || view.id).trim() || view.id;
      delete view.access;
      if (!view.serializer || typeof view.serializer !== 'object') view.serializer = { format: 'yaml', omitEmpty: true, includeMeta: false };
      return true;
    });
    return CONFIG.dataViews;
  }

  function normalizeWorldbookBindings() {
    if (!Array.isArray(CONFIG.worldbookBindings)) CONFIG.worldbookBindings = [];
    const seen = new Set();
    CONFIG.worldbookBindings = CONFIG.worldbookBindings.map((item, index) => {
      if (!item || typeof item !== 'object') return null;
      const id = String(item.id || '').trim() || `wb_bind_${index + 1}`;
      if (seen.has(id)) return null;
      seen.add(id);
      const keysQuery = item.keysQuery && typeof item.keysQuery === 'object' ? item.keysQuery : null;
      const from = String(keysQuery && (keysQuery.from || keysQuery.table) || '').trim();
      const field = String(keysQuery && keysQuery.field || 'name').trim() || 'name';
      const entryComment = String(item.entryComment || item.comment || '').trim();
      const content = String(item.content || (item.entry && item.entry.content) || '').trim();
      const activationRaw = String(item.activation || (item.entry && item.entry.activation) || '').trim().toLowerCase();
      let activation = 'constant';
      if (activationRaw === 'selective' || activationRaw === 'green' || activationRaw === '绿灯') activation = 'selective';
      else if (activationRaw === 'constant' || activationRaw === 'blue' || activationRaw === '蓝灯') activation = 'constant';
      else activation = from ? 'selective' : 'constant';
      if (!entryComment) return null;
      if (!content && !from) return null;
      const orderNum = Number(item.order);
      const positionRaw = String(item.positionType || item.position || '').trim();
      let positionType = 'after_character_definition';
      if (positionRaw === 'before_character_definition' || positionRaw === 'before_char' || positionRaw === '角色前') {
        positionType = 'before_character_definition';
      } else if (positionRaw === 'after_character_definition' || positionRaw === 'after_char' || positionRaw === '角色后' || !positionRaw) {
        positionType = 'after_character_definition';
      } else {
        positionType = positionRaw;
      }
      return {
        id,
        enabled: item.enabled !== false,
        bookName: String(item.bookName || '').trim(),
        entryComment,
        commentPrefix: item.commentPrefix === null ? null : (item.commentPrefix !== undefined ? String(item.commentPrefix) : undefined),
        mode: 'ensure',
        content,
        activation,
        depth: item.depth,
        order: Number.isFinite(orderNum) ? orderNum : undefined,
        positionType,
        keysQuery: from
          ? {
            from,
            field,
            where: keysQuery.where,
            orderBy: keysQuery.orderBy,
            limit: keysQuery.limit,
          }
          : undefined,
      };
    }).filter(Boolean);
    // 未写 order 的绑定按数组顺序从 800 起编号（与运行时 normalize 一致）
    let autoOrder = 800;
    CONFIG.worldbookBindings.forEach((item) => {
      if (item.order == null) {
        item.order = autoOrder;
        autoOrder += 1;
      } else {
        autoOrder = Math.max(autoOrder, Number(item.order) + 1);
      }
    });
    return CONFIG.worldbookBindings;
  }

  function normalizeDataWrites() {
    if (!Array.isArray(CONFIG.dataWrites)) CONFIG.dataWrites = [];
    if (!CONFIG.review || typeof CONFIG.review !== 'object') CONFIG.review = {};
    if (!Array.isArray(CONFIG.review.outputs)) CONFIG.review.outputs = [];
    const legacy = CONFIG.review.outputs.filter(item => item && SINK_PLACEMENTS.includes(item.placement));
    CONFIG.review.outputs = CONFIG.review.outputs.filter(item => !(item && SINK_PLACEMENTS.includes(item.placement)));
    const ids = new Set(CONFIG.dataWrites.map(item => String(item && item.id || '')));
    for (const item of legacy) if (!ids.has(String(item.id || ''))) { CONFIG.dataWrites.push(item); ids.add(String(item.id || '')); }
    CONFIG.dataWrites = CONFIG.dataWrites.map(normalizeOutputModule).filter(item => SINK_PLACEMENTS.includes(item.placement));
    return CONFIG.dataWrites;
  }

  function getDataWrites() { normalizeDataWrites(); return CONFIG.dataWrites; }
  function getDataViews() { normalizeDataViews(); return CONFIG.dataViews; }
  function getWorldbookBindings() { normalizeWorldbookBindings(); return CONFIG.worldbookBindings; }
  function isWorldbookProjectionEnabled() {
    if (!CONFIG.worldbook || typeof CONFIG.worldbook !== 'object') return true;
    return CONFIG.worldbook.projectionEnabled !== false;
  }
  function setWorldbookProjectionEnabled(enabled) {
    if (!CONFIG.worldbook || typeof CONFIG.worldbook !== 'object') CONFIG.worldbook = {};
    CONFIG.worldbook.projectionEnabled = enabled !== false;
    return CONFIG.worldbook.projectionEnabled;
  }

  function normalizeReviewOutputs() {
    if (!CONFIG.review || typeof CONFIG.review !== 'object') CONFIG.review = {};
    // 仅在 outputs「缺失/不是数组」时回填默认；空数组视为「刻意留空」（空白方案），不回填
    // ——否则新建的空白方案会被塞回默认输出模块（未竟之篇/预见）。与 units 的空数组处理保持一致。
    if (!Array.isArray(CONFIG.review.outputs)) {
      CONFIG.review.outputs = structuredCloneSafe(DEFAULT_OUTPUTS);
    }
    CONFIG.review.outputs = CONFIG.review.outputs.map((o, i) => {
      const trigger = o && o.placement === 'preflight' ? TRIGGER_PREFLIGHT : TRIGGER_ASYNC;
      const mod = normalizeOutputModule(o, trigger, i);
      mod.sourceUnitId = String((o && o.sourceUnitId) || '').trim();
      return mod;
    });
  }

  // 预设 modules 规整：补齐 worldbook/body 占位块与 role（预设系统仍需要）。
  function normalizePresetModules() {
    if (!CONFIG.presets || typeof CONFIG.presets !== 'object' || Array.isArray(CONFIG.presets)) CONFIG.presets = {};
    if (!Object.keys(CONFIG.presets).length) CONFIG.presets['default'] = normalizePresetObject({});
    for (const key of Object.keys(CONFIG.presets)) {
      const preset = normalizePresetObject(CONFIG.presets[key]);
      const ensureSpecialModule = (id, kind, name, defaultRole) => {
        let idx = preset.modules.findIndex(m => m && (m.kind === kind || m.id === id));
        if (idx < 0) {
          const bodyAt = preset.modules.findIndex(m => m && m.kind === 'body');
          const insertAt = bodyAt >= 0 ? bodyAt : preset.modules.length;
          preset.modules.splice(insertAt, 0, {
            id, name, enabled: true, kind, role: defaultRole, content: '', inputLabel: '',
          });
          idx = insertAt;
        }
        const mod = preset.modules[idx];
        mod.id = id;
        mod.kind = kind;
        mod.name = name;
        mod.role = defaultRole;
        mod.enabled = true;
        if (kind === 'body' && !mod.inputLabel) mod.inputLabel = '\u5f85\u5904\u7406\u5185\u5bb9';
        preset.modules = preset.modules.filter((m, i) => i === idx || (m.kind !== kind && m.id !== id));
      };
      ensureSpecialModule(WAITER_WORLDBOOK_MODULE_ID, 'worldbook', '\u4e16\u754c\u4e66\u8d44\u6599', 'system');
      ensureSpecialModule(WAITER_BODY_MODULE_ID, 'body', '\u5f85\u5904\u7406\u5185\u5bb9', 'user');
      CONFIG.presets[key] = preset;
    }
    if (!CONFIG.presets[CONFIG.currentPreset]) CONFIG.currentPreset = Object.keys(CONFIG.presets)[0];
  }

  // ---- unit accessors ----
  function getUnits() {
    if (!Array.isArray(CONFIG.units)) CONFIG.units = structuredCloneSafe(DEFAULT_UNITS);
    return CONFIG.units;
  }

  function getUnitById(id) {
    const key = String(id || '').trim();
    if (!key) return null;
    return getUnits().find(u => u && u.id === key) || null;
  }

  // 单元自己声明的业务字段（面板展示用）。json_patch 也返回业务树，不换成内部信封。
  function getUnitDeclaredFields(unit) {
    if (!unit || typeof unit !== 'object' || !unit.impl) return [];
    const impl = unit.impl;
    if (impl.type === 'inline') {
      const fields = impl.inline && Array.isArray(impl.inline.fields) ? impl.inline.fields : [];
      return fields
        .filter(f => f && String(f.name || '').trim())
        .map(f => ({ key: String(f.name).trim(), type: 'string', desc: '' }));
    }
    const fmt = impl.sub && impl.sub.format;
    const declared = fmt && Array.isArray(fmt.fields) ? fmt.fields : [];
    return declared
      .filter(f => f && String(f.key || '').trim())
      .map(f => ({ key: String(f.key).trim(), type: String(f.type || 'string'), desc: String(f.desc || '') }));
  }

  // 返回字段（Req 3.4/3.5）：sub→format.fields；inline→fields.name 映射为 {key,type,desc}
  function getUnitReturnFields(unit) {
    if (!unit || typeof unit !== 'object' || !unit.impl) return [];
    const impl = unit.impl;
    if (impl.type === 'inline') return getUnitDeclaredFields(unit);
    const declared = getUnitDeclaredFields(unit);
    // json_patch 单元声明的是业务字段树；运行时校验/模板顶层引用的是内置外壳字段。
    const fields = unitResponseFields(declared, impl.sub && impl.sub.responseMode);
    return fields
      .filter(f => f && String(f.key || '').trim())
      .map(f => ({ key: String(f.key).trim(), type: ['string', 'boolean', 'array', 'number'].includes(f.type) ? f.type : 'string', desc: String(f.desc || '') }));
  }

  function getFieldTypeLabel(type) {
    switch (type) {
      case 'boolean': return '是否';
      case 'array': return '数组';
      case 'number': return '数字';
      case 'object': return '对象';
      case 'map': return '对象';
      case 'any': return '任意';
      case 'string': return '文本';
      default: return '文本';
    }
  }

  // ---- 触发调度纯函数（design §2.2）----
  function selectUnitsByTrigger(type) {
    return getUnits().filter(u => u && u.enabled !== false && u.trigger && u.trigger.type === type);
  }

  // 自主单元判定（design 增补 A.4，Req 12.3/12.4）：仅 decisionSource==='self' 的单元走自主触发路径；
  // 受管单元（decisionSource 指向某管家）从 auto/order/pre 自主选择中剔除，只在管家激活时运行。
  function isSelfDriven(u) {
    return !u || u.decisionSource === 'self' || u.decisionSource == null;
  }

  // auto：每 N 轮命中一次（Req 2.2 / 2.5，默认 1）。turnCounter 为该单元自上次运行起累计的轮数。
  function selectAutoUnits(turnCounter) {
    const counter = Number(turnCounter);
    const n0 = Number.isFinite(counter) ? counter : 0;
    return selectUnitsByTrigger('auto').filter(u => {
      if (!isSelfDriven(u)) return false;
      const n = Math.max(1, Math.floor(Number(u.trigger && u.trigger.everyN)) || 1);
      return n0 % n === 0;
    });
  }

  // pre：前置同步单元（Req 2.4）。仅自主单元（受管 pre 单元由 pre 管家在前置窗口决定）。
  function selectPreUnits() {
    return selectUnitsByTrigger('pre').filter(isSelfDriven);
  }

  // order：按点单关键字匹配启用的 order 单元（Req 2.3），返回执行计划。仅自主单元。
  function resolveOrders(orders) {
    const plan = [];
    const seen = new Set();
    for (const order of (Array.isArray(orders) ? orders : [])) {
      const kw = getOrderKeyword(order);
      if (!kw) continue;
      const unit = getUnits().find(u => u && u.enabled !== false && isSelfDriven(u) && u.trigger && u.trigger.type === 'order' && u.trigger.keyword === kw);
      if (!unit) continue;
      const args = getOrderArgs(order);
      const dedupeKey = `${unit.id}\u0000${kw}\u0000${args}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      plan.push({ unit, keyword: kw, args });
    }
    return plan;
  }

  // 菜谱：启用 order 单元的纯投影（Req 5 / design §3.6）。
  function buildRecipe() {
    return getUnits()
      .filter(u => u && u.enabled !== false && u.trigger && u.trigger.type === 'order' && u.trigger.keyword)
      .map(u => ({ keyword: u.trigger.keyword, situation: u.trigger.situation || '' }));
  }

  // ---- 管家访问层（design 增补 A.4，Req 12.5–12.8）----

  // 当前方案的 pre/post 管家（各至多一个；normalizeStewards 已保证唯一性）。
  function getStewards() {
    const units = getUnits();
    let pre = null, post = null;
    for (const u of units) {
      if (!u || u.impl.type !== 'sub' || u.impl.sub.steward !== true) continue;
      if (u.trigger.type === 'pre' && !pre) pre = u;
      else if (u.trigger.type === 'auto' && !post) post = u;
    }
    return { pre, post };
  }

  // 某管家名下受管单元，按时序动作分类（Req 12.7/12.8）：
  // syncFetch = pre 受管单元（真 TC 同步取数）；schedule = auto/order 受管单元（排程激活、不回产出）。
  function getManagedUnits(stewardId) {
    const id = String(stewardId || '').trim();
    const syncFetch = [], schedule = [];
    if (!id) return { syncFetch, schedule };
    for (const u of getUnits()) {
      if (!u || u.enabled === false || u.decisionSource !== id) continue;
      if (u.trigger.type === 'pre') syncFetch.push(u);
      else if (u.trigger.type === 'auto' || u.trigger.type === 'order') schedule.push(u);
    }
    return { syncFetch, schedule };
  }

  // 把受管单元生成 TC function 声明（OpenAI function-calling 形态，Req 12.7/12.8/12.12）。
  // function name = 单元 id；description 标注同步取数/排程激活语义 + 返回字段；不含任何非受管单元。
  function buildStewardTools(steward) {
    if (!steward || steward.impl.type !== 'sub' || steward.impl.sub.steward !== true) return [];
    const { syncFetch, schedule } = getManagedUnits(steward.id);
    const tools = [];
    const fieldsDesc = (u) => {
      const fs = getUnitReturnFields(u).map(f => f.key);
      return fs.length ? `返回字段：${fs.join('、')}` : '无显式返回字段';
    };
    for (const u of syncFetch) {
      tools.push({
        type: 'function',
        function: {
          name: u.id,
          description: `[同步取数] ${u.name}：调用后会立即同步运行该单元并把真实产出作为结果返回供你参考。${fieldsDesc(u)}。`,
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
        __stewardAction: 'syncFetch',
      });
    }
    for (const u of schedule) {
      tools.push({
        type: 'function',
        function: {
          name: u.id,
          description: `[排程激活] ${u.name}：调用只表示决定在本轮正文之后触发该单元，不会返回任何内容。`,
          parameters: { type: 'object', properties: {}, additionalProperties: false },
        },
        __stewardAction: 'schedule',
      });
    }
    return tools;
  }

  // 解析副 API 返回的 JSON：失败返回空对象（design Error Handling），整体原样作为字段。
  function parseUnitJson(raw) {
    const text = typeof raw === 'string' ? raw : (raw && raw.content) || '';
    try {
      return parseWaiterJson(text);
    } catch (_) {
      return {};
    }
  }

  // 运行时调度并发上限（机器级，可在副 API 页配置）。
  function getConcurrencyLimit() {
    const n = Math.floor(Number(CONFIG.concurrencyLimit));
    return Number.isFinite(n) && n >= 1 ? Math.min(n, 12) : 3;
  }

  function normalizeTrigger(trigger, fallback = TRIGGER_ASYNC) {
    const s = String(trigger || '').trim();
    return WORKER_TRIGGERS.includes(s) ? s : fallback;
  }

  function normalizePlacement(placement, trigger, options = {}) {
    let p = String(placement || '').trim();
    if (p === 'user_after_input') p = 'user_after';
    // 写落点（worldbook_entry / db_table）与 trigger 窗口无关，原样保留（unit-field-store）。
    if (SINK_PLACEMENTS.includes(p)) return p;
    const t = normalizeTrigger(trigger);
    const allowed = PLACEMENTS_BY_TRIGGER[t] || PLACEMENTS_BY_TRIGGER[TRIGGER_ASYNC];
    const allowPanel = options.allowPanel === true;
    if (p === 'live_panel' && allowPanel) return p;
    if (!OUTPUT_PLACEMENTS.includes(p) || !allowed.includes(p)) return DEFAULT_PLACEMENT_BY_TRIGGER[t] || 'user_after';
    if (t === TRIGGER_PREFLIGHT && p === 'assistant_end') return DEFAULT_PLACEMENT_BY_TRIGGER[t];
    return p;
  }

  function runtimePlacement(placement) {
    const p = String(placement || '').trim();
    return LEGACY_PLACEMENT_ALIASES[p] || (OUTPUT_PLACEMENTS.includes(p) ? p : 'user_after');
  }

  function normalizeOutputModule(mod, trigger = TRIGGER_ASYNC, index = 0) {
    const src = mod && typeof mod === 'object' ? mod : {};
    const out = Object.assign({}, src);
    out.id = String(out.id || ('out_' + index + '_' + Date.now()));
    out.name = String(out.name || '输出模块');
    out.enabled = out.enabled !== false;
    out.source = OUTPUT_SOURCES.includes(out.source) ? out.source : OUTPUT_SOURCE_RENDER;
    out.sourceUnitId = String(out.sourceUnitId || '').trim();
    if (out.workerGroup == null) out.workerGroup = out.workerId || out.specialistId || '';
    if (Array.isArray(out.workerGroup)) out.workerGroup = out.workerGroup.map(x => String(x || '').trim()).filter(Boolean);
    else out.workerGroup = String(out.workerGroup || '').trim();
    out.placement = normalizePlacement(out.placement, trigger, { allowPanel: true });
    out.depth = Number.isFinite(Number(out.depth)) ? Number(out.depth) : 0;
    out.role = ['system', 'user', 'assistant'].includes(out.role) ? out.role : 'system';
    out.advanced = !!out.advanced;
    out.conditionMode = ['always', 'truthy', 'falsy', 'equals', 'not_equals'].includes(out.conditionMode) ? out.conditionMode : 'always';
    out.conditionField = String(out.conditionField || '');
    out.conditionValue = String(out.conditionValue || '');
    out.template = String(out.template || '');
    // Tier 1「写世界书条目」落点配置（unit-field-store Req 3.1）：目标条目 + 写策略。
    if (out.placement === 'worldbook_entry') {
      const wb = out.wbTarget && typeof out.wbTarget === 'object' ? out.wbTarget : {};
      out.wbTarget = { bookName: String(wb.bookName || '').trim(), comment: String(wb.comment || '').trim() };
      if (wb.disabled === true || wb.disabled === false) out.wbTarget.disabled = wb.disabled;
      out.writeStrategy = out.writeStrategy === 'append' ? 'append' : 'overwrite';
      out.contentFormat = ['json', 'yaml'].includes(out.contentFormat) ? out.contentFormat : 'text';
    } else {
      delete out.wbTarget;
      delete out.contentFormat;
    }
    // Tier 2「写数据库表」落点配置（unit-field-store Req 9.1）：表 + 行键来源 + 列值映射 + 写策略。
    if (out.placement === 'db_table') {
      const dt = out.dbTarget && typeof out.dbTarget === 'object' ? out.dbTarget : {};
      const values = (Array.isArray(dt.values) ? dt.values : [])
        .filter(v => v && String(v.column || '').trim() && String(v.from || '').trim())
        .map(v => ({ column: String(v.column).trim(), from: String(v.from).trim() }));
      out.dbTarget = {
        table: String(dt.table || '').trim(),
        rowMode: DB_ROW_MODES.includes(dt.rowMode) ? dt.rowMode : 'single',
        rowsFrom: String(dt.rowsFrom || '').trim(),
        primaryKeyFrom: String(dt.primaryKeyFrom || '').trim(),
        values,
        writeStrategy: DB_WRITE_STRATEGIES.includes(dt.writeStrategy) ? dt.writeStrategy : 'overwrite',
      };
      if (out.dbTarget.rowMode === 'patch' && dt.patchTables && typeof dt.patchTables === 'object' && !Array.isArray(dt.patchTables)) {
        const patchTables = {};
        for (const key of Object.keys(dt.patchTables)) {
          const spec = dt.patchTables[key];
          if (typeof spec === 'string' && spec.trim()) patchTables[key] = spec.trim();
          else if (spec && typeof spec === 'object') {
            const row = { table: String(spec.table || '').trim(), primaryKey: String(spec.primaryKey || 'name').trim() || 'name' };
            if (spec.allowAdd === true || spec.allowAdd === false) row.allowAdd = spec.allowAdd;
            if (spec.allowRemoveRoot === true || spec.allowRemoveRoot === false) row.allowRemoveRoot = spec.allowRemoveRoot;
            if (row.table) patchTables[key] = row;
          }
        }
        out.dbTarget.patchTables = patchTables;
      }
    } else {
      delete out.dbTarget;
    }
    return out;
  }

  function getSpecialistLimit() {
    return getConcurrencyLimit();
  }

  function normalizeWorldbookProfiles() {
    if (!CONFIG.worldbook || typeof CONFIG.worldbook !== 'object') CONFIG.worldbook = {};
    CONFIG.worldbook.projectionEnabled = CONFIG.worldbook.projectionEnabled !== false;
    if (!CONFIG.worldbook.profiles || typeof CONFIG.worldbook.profiles !== 'object') CONFIG.worldbook.profiles = {};
    if (!CONFIG.worldbook.profiles.default) {
      CONFIG.worldbook.profiles.default = { id: 'default', name: '默认', selectedBook: '', activationMode: 'respect_activation', enabledBooks: [], enabledEntries: {} };
    }
    for (const id of Object.keys(CONFIG.worldbook.profiles)) {
      const p = CONFIG.worldbook.profiles[id];
      if (!p || typeof p !== 'object') {
        delete CONFIG.worldbook.profiles[id];
        continue;
      }
      p.id = String(p.id || id);
      p.name = String(p.name || p.id);
      p.selectedBook = String(p.selectedBook || '');
      p.activationMode = p.activationMode === 'force_selected' ? 'force_selected' : 'respect_activation';
      p.selectEjs = String(p.selectEjs || '');
      if (!p.enabledEntries || typeof p.enabledEntries !== 'object') p.enabledEntries = {};
      if (!Array.isArray(p.enabledBooks)) {
        p.enabledBooks = Object.keys(p.enabledEntries).filter(name => String(name || '').trim() && Array.isArray(p.enabledEntries[name]) && p.enabledEntries[name].length > 0);
      } else {
        const seen = new Set();
        p.enabledBooks = p.enabledBooks.map(name => String(name || '').trim()).filter(name => {
          if (!name || seen.has(name)) return false;
          seen.add(name);
          return true;
        });
      }
    }
    if (!CONFIG.worldbook.profiles.default) {
      CONFIG.worldbook.profiles.default = { id: 'default', name: '默认', selectedBook: '', activationMode: 'respect_activation', enabledBooks: [], enabledEntries: {} };
    }
    const canonicalId = resolveCanonicalWorldbookProfileId();
    CONFIG.worldbook.selectedProfileId = canonicalId;
    // 单元统一指向方案内唯一世界书配置，不再各自选资料包
    for (const unit of Array.isArray(CONFIG.units) ? CONFIG.units : []) {
      if (unit && unit.impl && unit.impl.sub && typeof unit.impl.sub === 'object') {
        unit.impl.sub.worldbookProfileId = canonicalId;
      }
    }
  }

  function resolveCanonicalWorldbookProfileId() {
    if (!CONFIG.worldbook || typeof CONFIG.worldbook !== 'object') return 'default';
    if (!CONFIG.worldbook.profiles || typeof CONFIG.worldbook.profiles !== 'object') return 'default';
    const profiles = CONFIG.worldbook.profiles;
    const selected = String(CONFIG.worldbook.selectedProfileId || '').trim();
    if (selected && profiles[selected]) return selected;
    let fallback = '';
    for (const unit of Array.isArray(CONFIG.units) ? CONFIG.units : []) {
      const id = String(unit && unit.impl && unit.impl.sub && unit.impl.sub.worldbookProfileId || '').trim();
      if (!id || !profiles[id]) continue;
      if (id !== 'default') return id;
      if (!fallback) fallback = id;
    }
    if (fallback) return fallback;
    if (profiles.default) return 'default';
    const first = Object.keys(profiles)[0];
    return first || 'default';
  }

  function getWorldbookProfiles() {
    normalizeWorldbookProfiles();
    return CONFIG.worldbook.profiles;
  }

  function getCurrentWorldbookProfile() {
    const profiles = getWorldbookProfiles();
    const id = resolveCanonicalWorldbookProfileId();
    CONFIG.worldbook.selectedProfileId = id;
    return profiles[id] || profiles.default;
  }

  function getWorldbookProfileById(_id) {
    // 方案内唯一世界书配置：忽略单元上残留的 profileId
    return getCurrentWorldbookProfile();
  }

  // 统一正则存储：内置 + 自定义同在 CONFIG.regexes（有序）。迁移旧版 customRegexes，补齐缺失的内置项。
  function migrateRegexes() {
    if (!Array.isArray(CONFIG.regexes)) CONFIG.regexes = [];
    // 旧版 customRegexes → 并入 regexes（一次性）
    if (Array.isArray(CONFIG.customRegexes) && CONFIG.customRegexes.length) {
      CONFIG.regexes = CONFIG.regexes.concat(CONFIG.customRegexes.map(normalizeRegexCard).filter(Boolean));
    }
    delete CONFIG.customRegexes;
    // 补齐缺失的内置项：只回填「所有方案通用」的点单标记隐藏（防止 【点单：…】 污染显示/提示词）。
    // 其余内置正则（各类美化/隐藏）都绑定特定输出类型，属于「方案内容」——由携带对应输出的方案
    // （如默认方案）自行存储，不再强行灌入每个方案（空白/新方案保持干净）。
    const UNIVERSAL_BUILTIN_REGEX_IDS = new Set([ORDER_REGEX_NAME]);
    const have = new Set(CONFIG.regexes.map(c => c && c.id));
    const missing = structuredCloneSafe(DEFAULT_REGEXES)
      .filter(d => UNIVERSAL_BUILTIN_REGEX_IDS.has(d.id) && !have.has(d.id));
    if (missing.length) CONFIG.regexes = missing.concat(CONFIG.regexes);
    // 旧版 prompt hide/strip 规则已废弃。审核美化不再是框架内置，只存在于「正文审核」方案。
    CONFIG.regexes = CONFIG.regexes.filter(c => !(c && LEGACY_REVIEW_REGEX_IDS.has(c.id)));
    CONFIG.regexes.forEach(c => {
      if (c && c.id !== ORDER_REGEX_NAME) c.builtin = false;
    });
    upgradeBuiltinBeautify();
  }

  // 一次性升级：内置美化卡的替换串若仍是「历史默认值」（用户没手改），刷成当前默认样式；手改过的不动。
  const LEGACY_BEAUTIFY = new Set([
    '<div class="acu-review-card">💡 审核意见<br>$1</div>',
    '<div class="acu-review-card">$1</div>',
    LEGACY_SEAL_DETAILS_HTML,
  ]);
  const LEGACY_NOTE_BEAUTIFY = new Set([
    '<div class="acu-review-note">✅ 本轮审查通过<br>$1</div>',
    '<div class="acu-review-note">$1</div>',
    LEGACY_OMEN_DETAILS_HTML,
  ]);
  const LEGACY_LIVE_REVIEW_BEAUTIFY = new Set([
    '',
    '<acu-review-slot id="$1"></acu-review-slot>',
  ]);
  function upgradeBuiltinBeautify() {
    let touched = false;
    CONFIG.regexes.forEach(c => {
      if (!c) return;
      if (c.id === REVIEW_BEAUTIFY_REGEX_NAME && LEGACY_BEAUTIFY.has(c.replaceString)) {
        c.replaceString = BEAUTIFY_SEAL_HTML; touched = true;
      } else if (c.id === NOTE_BEAUTIFY_REGEX_NAME && LEGACY_NOTE_BEAUTIFY.has(c.replaceString)) {
        c.replaceString = BEAUTIFY_OMEN_HTML; touched = true;
      } else if (
        c.id === LIVE_REVIEW_BEAUTIFY_REGEX_NAME
        && (
          LEGACY_LIVE_REVIEW_BEAUTIFY.has(c.replaceString)
          || (!String(c.replaceString || '').startsWith('```html\n') && /acu-live-review-frame|acu-live-review-embed|acu-live-review|acu-review-shell/.test(String(c.replaceString || '')))
        )
      ) {
        c.replaceString = BEAUTIFY_LIVE_REVIEW_HTML; touched = true;
      }
    });
    // 同步 CONFIG.review 里的模板默认值（仍是历史值时）
    if (CONFIG.review) {
      if (LEGACY_BEAUTIFY.has(CONFIG.review.beautify)) { CONFIG.review.beautify = BEAUTIFY_SEAL_HTML; touched = true; }
      if (LEGACY_NOTE_BEAUTIFY.has(CONFIG.review.noteBeautify)) { CONFIG.review.noteBeautify = BEAUTIFY_OMEN_HTML; touched = true; }
    }
    if (touched) { try { saveConfig(); } catch (_) {} }
  }

  function saveConfig() {
    try {
      syncConfigToScheme();
      const cacheOk = writeApiCache();
      const vars = callTavern('getVariables', { type: 'script' }) || {};
      const serialized = serializeConfig();
      if (!cacheOk) {
        serialized.api = structuredCloneSafe(CONFIG.api);
        serialized.apiPool = structuredCloneSafe(CONFIG.apiPool);
        log.warn('浏览器缓存不可用，副 API 连接仍写入脚本变量');
      }
      vars[SCRIPT_ID] = serialized;
      callTavern('replaceVariables', vars, { type: 'script' });
      log.debug('配置已保存');
    } catch (e) {
      log.warn('保存配置失败：', e);
    }
  }

  function getCurrentPreset(name) {
    const wanted = String(name || CONFIG.currentPreset || '').trim();
    const p = CONFIG.presets[wanted];
    if (p) return p;
    const first = Object.keys(CONFIG.presets)[0];
    if (!name) CONFIG.currentPreset = first;
    return CONFIG.presets[first];
  }



export {
  LEGACY_BEAUTIFY,
  LEGACY_LIVE_REVIEW_BEAUTIFY,
  LEGACY_NOTE_BEAUTIFY,
  applySchemeObject,
  buildCustomApiFromProfile,
  buildRecipe,
  buildStewardTools,
  deleteCurrentScheme,
  duplicateScheme,
  exportScheme,
  genSchemeId,
  getApiPool,
  getApiProfileById,
  getConcurrencyLimit,
  getCurrentPreset,
  getCurrentWorldbookProfile,
  getFieldTypeLabel,
  getManagedUnits,
  getScheme,
  getSpecialistLimit,
  getStewards,
  getUnitById,
  getUnitDeclaredFields,
  getUnitReturnFields,
  getUnits,
  getWorldbookProfileById,
  getWorldbookProfiles,
  resolveCanonicalWorldbookProfileId,
  importScheme,
  isSelfDriven,
  API_CACHE_FIELDS,
  API_CACHE_KEY,
  listSchemes,
  loadConfig,
  migrateRegexes,
  normalizeApiPoolConfig,
  normalizeApiProfile,
  normalizeOutputModule,
  normalizePromptBlock,
  normalizeFieldSchemaNode,
  normalizeUnitFields,
  normalizeUnitFormat,
  normalizePresetObject,
  normalizeDatabaseQuery,
  normalizeDatabaseScheme,
  getSchemeTableDefinitions,
  deriveTablesFromScheme,
  normalizePlacement,
  normalizePreflightConfig,
  normalizePresetModules,
  normalizeReviewOutputs,
  normalizeDataWrites,
  normalizeDataViews,
  normalizeWorldbookBindings,
  getDataWrites,
  getDataViews,
  getWorldbookBindings,
  isWorldbookProjectionEnabled,
  setWorldbookProjectionEnabled,
  normalizeSchemeObject,
  normalizeSchemes,
  normalizeStewards,
  normalizeTrigger,
  normalizeUnit,
  normalizeUnitRetry,
  normalizeUnitsConfig,
  normalizeWorldbookProfiles,
  parseUnitJson,
  projectSchemeToConfig,
  resolveOrders,
  runtimePlacement,
  saveConfig,
  selectAutoUnits,
  selectPreUnits,
  selectUnitsByTrigger,
  serializeConfig,
  switchScheme,
  syncConfigToScheme,
  upgradeBuiltinBeautify,
};

