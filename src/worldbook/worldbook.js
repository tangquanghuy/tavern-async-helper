// 由 _split.mjs 自动从单文件 IIFE 拆出（零 dedent，原样保留）。
import { getCore } from '../core/env.js';
import { log } from '../core/state.js';
import { getCurrentWorldbookProfile } from '../config/scheme-config.js';
import {
  collectSelectBooksToLoad,
  formatSelectRefLabel,
  mergeSelectRefs,
  normalizeSelectCall,
  parseWorldbookSelectOutput,
  resolveWorldbookSelectRefs,
  summarizeWorldbookEntry,
  worldbookSelectEntryKey,
} from './select-ejs.js';
  // ==========================================================================
  // 2. 世界书数据接入
  // ==========================================================================
  function listWorldbooks() {
    try { return (getLorebooks() || []).filter(Boolean); }
    catch (e) { log.warn('获取世界书列表失败：', e); return []; }
  }

  async function loadEntries(bookName) {
    if (!bookName) return [];
    try { return (await getLorebookEntries(bookName)) || []; }
    catch (e) { log.warn(`读取世界书条目失败 (${bookName}):`, e); return []; }
  }

  const PROMPT_TEMPLATE_KNOWN_DECORATORS = [
    '@@activate',
    '@@dont_activate',
    '@@message_formatting',
    '@@generate_before',
    '@@generate_after',
    '@@render_before',
    '@@render_after',
    '@@dont_preload',
    '@@initial_variables',
    '@@always_enabled',
    '@@only_preload',
    '@@iframe',
    '@@preprocessing',
    '@@if',
    '@@private',
  ];

  function getWindowCandidates() {
    const wins = [];
    const add = (w) => {
      if (w && !wins.includes(w)) wins.push(w);
    };
    try { add(window); } catch (_) {}
    try { add(getCore().win); } catch (_) {}
    try { add(window.parent); } catch (_) {}
    try { add(window.top); } catch (_) {}
    try { add(globalThis); } catch (_) {}
    return wins;
  }

  function getPromptTemplateApi() {
    for (const w of getWindowCandidates()) {
      try {
        const api = w && w.EjsTemplate;
        if (api && typeof api.evalTemplate === 'function') return api;
      } catch (_) {}
    }
    return null;
  }

  function applyNativePromptMacros(text) {
    let out = String(text || '');
    for (const w of getWindowCandidates()) {
      try {
        if (w && typeof w.substitudeMacros === 'function') {
          const next = w.substitudeMacros(out);
          if (typeof next === 'string') out = next;
        }
        if (w && typeof w.substituteParams === 'function') {
          const next = w.substituteParams(out);
          if (typeof next === 'string') out = next;
          break;
        }
      } catch (e) {
        log.debug('酒馆原生宏替换失败：', e);
      }
    }
    for (const w of getWindowCandidates()) {
      try {
        const expand = w && w.AcuData && typeof w.AcuData.expandMacros === 'function' ? w.AcuData.expandMacros : null;
        if (expand) {
          const next = expand(out);
          if (typeof next === 'string') out = next;
          break;
        }
      } catch (_) {}
    }
    return out;
  }

  function getMvuApi() {
    for (const w of getWindowCandidates()) {
      try {
        const api = (w && w.Mvu) || (w && w.parent && w.parent.Mvu);
        if (api && typeof api.getMvuData === 'function') return api;
      } catch (_) {}
    }
    return null;
  }

  function getMvuSnapshot() {
    const api = getMvuApi();
    if (!api) return null;
    let data;
    try { data = api.getMvuData({ type: 'message', message_id: 'latest' }); } catch (_) {}
    if (!data || typeof data !== 'object') {
      try { data = api.getMvuData({ type: 'chat' }); } catch (_) {}
    }
    return data && typeof data === 'object' ? data : null;
  }

  function getLodash() {
    for (const w of getWindowCandidates()) {
      try {
        if (w && w._ && typeof w._.get === 'function') return w._;
      } catch (_) {}
    }
    return undefined;
  }

  function getChatMessagesFn() {
    for (const w of getWindowCandidates()) {
      try {
        const th = w && w.TavernHelper;
        if (th && typeof th.getChatMessages === 'function') return th.getChatMessages.bind(th);
        if (w && typeof w.getChatMessages === 'function') return w.getChatMessages.bind(w);
      } catch (_) {}
    }
    return null;
  }

  function readRecentChatScanText(floors = 5) {
    const fn = getChatMessagesFn();
    if (!fn) return '';
    try {
      const raw = fn(-Math.max(1, Number(floors) || 5)) || [];
      const arr = Array.isArray(raw) ? raw : [raw];
      return arr.map((message) => {
        if (typeof message === 'string') return message;
        return String((message && (message.mes || message.message || message.content)) || '');
      }).join('\n');
    } catch (_) {
      return '';
    }
  }

  function getByPathSafe(obj, path) {
    if (!obj || !path) return undefined;
    if (Object.prototype.hasOwnProperty.call(obj, path)) return obj[path];
    try {
      if (typeof _ !== 'undefined' && _ && typeof _.get === 'function') {
        return _.get(obj, path);
      }
    } catch (_) {}
    const parts = String(path)
      .replace(/\[(?:"([^"]+)"|'([^']+)'|([^\]]+))\]/g, (_, a, b, c) => `.${a || b || c}`)
      .split('.')
      .map(s => s.trim())
      .filter(Boolean);
    let cur = obj;
    for (const part of parts) {
      if (cur == null) return undefined;
      cur = cur[part];
    }
    return cur;
  }

  function stringifyMacroValue(value) {
    if (value == null) return '';
    if (Array.isArray(value) && value.length === 2 && typeof value[1] === 'string') return stringifyMacroValue(value[0]);
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try { return JSON.stringify(value, null, 2); } catch (_) { return String(value); }
  }

  function resolveMvuMacroValue(expr) {
    const key = String(expr || '').trim();
    if (!key || /[{}<>]/.test(key)) return undefined;
    const api = getMvuApi();
    if (!api) return undefined;
    let data;
    try {
      data = api.getMvuData({ type: 'message', message_id: 'latest' });
    } catch (_) {}
    if (!data || typeof data !== 'object') {
      try { data = api.getMvuData({ type: 'chat' }); } catch (_) {}
    }
    if (!data || typeof data !== 'object') return undefined;

    const candidates = key.startsWith('stat_data.') || key.startsWith('display_data.') || key.startsWith('delta_data.')
      ? [key]
      : [`stat_data.${key}`, `display_data.${key}`, `delta_data.${key}`, key];
    for (const path of candidates) {
      const value = getByPathSafe(data, path);
      if (value !== undefined) return value;
    }
    return undefined;
  }

  function applyMvuPromptMacros(text) {
    return String(text || '').replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (full, expr) => {
      const value = resolveMvuMacroValue(expr);
      return value === undefined ? full : stringifyMacroValue(value);
    });
  }

  function applyPromptMacros(text) {
    return applyMvuPromptMacros(applyNativePromptMacros(text));
  }

  function makePromptTemplateReadOnlyContext(context) {
    if (!context || typeof context !== 'object') return context;
    const noop = async () => '';
    [
      'execute',
      'injectPrompt',
      'activateRegex',
      'activewi',
      'activateWorldInfo',
      'activateWorldInfoByKeywords',
      'setvar',
      'setLocalVar',
      'setGlobalVar',
      'setMessageVar',
      'incvar',
      'incLocalVar',
      'incGlobalVar',
      'incMessageVar',
      'decvar',
      'decLocalVar',
      'decGlobalVar',
      'decMessageVar',
      'delvar',
      'delLocalVar',
      'delGlobalVar',
      'delMessageVar',
      'insvar',
      'insertLocalVar',
      'insertGlobalVar',
      'insertMessageVar',
      'patchVariables',
      'setVariableSchema',
    ].forEach((name) => { context[name] = noop; });
    return context;
  }

  function parsePromptTemplateDecoratedContent(content) {
    const source = String(content || '');
    if (!source.startsWith('@@')) return { decorators: [], args: [], cleanContent: source };
    const lines = source.split('\n');
    const decorators = [];
    const args = [];
    let contentStartIndex = 0;
    let fallbacked = false;

    const getBaseDecorator = (line) => {
      let candidate = line.startsWith('@@@') ? line.slice(1) : line;
      const firstSpaceIndex = candidate.indexOf(' ');
      if (firstSpaceIndex >= 0) candidate = candidate.slice(0, firstSpaceIndex);
      return candidate;
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('@@')) {
        if (line.startsWith('@@@') && !fallbacked) {
          contentStartIndex = i;
          break;
        }
        const base = getBaseDecorator(line);
        if (PROMPT_TEMPLATE_KNOWN_DECORATORS.includes(base)) {
          const normalized = line.startsWith('@@@') ? line.slice(1) : line;
          decorators.push(base);
          args.push(normalized.includes(' ') ? normalized.slice(normalized.indexOf(' ') + 1) : '');
          fallbacked = false;
        } else {
          fallbacked = true;
        }
      } else {
        contentStartIndex = i;
        break;
      }
    }

    return {
      decorators,
      args,
      cleanContent: lines.slice(contentStartIndex).join('\n'),
    };
  }

  async function evalPromptTemplateText(text, extraContext = {}, options = {}) {
    const source = applyPromptMacros(text);
    if (!source.includes('<%')) return source;
    const api = getPromptTemplateApi();
    if (!api) {
      log.warn('检测到 EJS 提示词语法，但未找到 ST-Prompt-Template 的 EjsTemplate，全量原文发送。');
      return source;
    }
    try {
      const context = typeof api.prepareContext === 'function'
        ? await api.prepareContext(extraContext, -1)
        : extraContext;
      return applyPromptMacros(await api.evalTemplate(source, makePromptTemplateReadOnlyContext(context), options));
    } catch (e) {
      log.warn('提示词模板渲染失败，保留原文：', e);
      return source;
    }
  }

  async function promptTemplateConditionPass(expression, extraContext = {}, options = {}) {
    const expr = String(expression || '').trim();
    if (!expr) return true;
    const result = String(await evalPromptTemplateText(`<%- !!(${expr}) %>`, extraContext, options)).trim();
    return result !== 'false';
  }

  async function renderWorldbookEntryContent(entry, bookName = '') {
    if (!entry) return '';
    const parsed = parsePromptTemplateDecoratedContent(entry.content || '');
    if (parsed.decorators.includes('@@dont_activate')) return '';
    const worldInfo = {
      ...entry,
      world: entry.world || bookName || '',
      content: parsed.cleanContent,
      raw_content: entry.content || '',
      decorators: parsed.decorators,
    };
    const conditionIndex = parsed.decorators.indexOf('@@if');
    if (conditionIndex >= 0) {
      const pass = await promptTemplateConditionPass(
        parsed.args[conditionIndex],
        { world_info: worldInfo },
        { filename: `worldinfo/${worldInfo.world}/${worldInfo.uid || 'entry'}-${worldInfo.comment || ''}/condition` }
      );
      if (!pass) return '';
    }
    return await evalPromptTemplateText(
      parsed.cleanContent,
      { world_info: worldInfo },
      { filename: `worldinfo/${worldInfo.world}/${worldInfo.uid || 'entry'}-${worldInfo.comment || ''}` }
    );
  }

  function normalizeKeyList(value) {
    if (!value) return [];
    if (Array.isArray(value)) return value.filter(v => v !== undefined && v !== null && String(v).trim() !== '');
    if (typeof value === 'string') return value.split(/\n|,/).map(s => s.trim()).filter(Boolean);
    return [value];
  }

  function getEntryStrategyType(entry) {
    // 新API: entry.strategy.type; 旧API: entry.type
    const s = entry && entry.strategy;
    return String((s && s.type) || (entry && entry.type) || '').trim();
  }

  function isWorldbookEntryEnabled(entry) {
    if (!entry) return false;
    return entry.enabled !== false && entry.disabled !== true && entry.disable !== true;
  }

  function worldbookUidKey(value) {
    if (value == null || value === '') return '';
    return String(value);
  }

  function hasWorldbookUid(list, uid) {
    const key = worldbookUidKey(uid);
    if (!key) return false;
    return (Array.isArray(list) ? list : []).some(item => worldbookUidKey(item) === key);
  }

  function toggleWorldbookUid(list, uid, enabled) {
    const arr = Array.isArray(list) ? list.slice() : [];
    const key = worldbookUidKey(uid);
    if (!key) return arr;
    const index = arr.findIndex(item => worldbookUidKey(item) === key);
    if (enabled && index < 0) arr.push(uid);
    if (!enabled && index >= 0) arr.splice(index, 1);
    return arr;
  }

  function getWorldbookEntryOrder(entry) {
    // 新API: entry.position.order; 旧API: entry.order
    const p = entry && entry.position;
    const n = Number((p && p.order != null) ? p.order : (entry && entry.order));
    return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
  }

  function sortWorldbookEntries(entries, { enabledFirst = true, constantFirst = true, orderDesc = false } = {}) {
    return (Array.isArray(entries) ? entries : [])
      .map((entry, index) => ({ entry, index }))
      .sort((a, b) => {
        // 1. 酒馆启用优先
        if (enabledFirst) {
          const ea = isWorldbookEntryEnabled(a.entry) ? 0 : 1;
          const eb = isWorldbookEntryEnabled(b.entry) ? 0 : 1;
          if (ea !== eb) return ea - eb;
        }
        // 2. 蓝灯(constant)在绿灯(selective)前面
        if (constantFirst) {
          const ta = getEntryStrategyType(a.entry) === 'constant' ? 0 : 1;
          const tb = getEntryStrategyType(b.entry) === 'constant' ? 0 : 1;
          if (ta !== tb) return ta - tb;
        }
        // 3. 按 order 排序（默认升序，orderDesc=true 则倒序：大的在前）
        const oa = getWorldbookEntryOrder(a.entry);
        const ob = getWorldbookEntryOrder(b.entry);
        if (oa !== ob) return orderDesc ? (ob - oa) : (oa - ob);
        return a.index - b.index;
      })
      .map(x => x.entry);
  }

  function getEntryPrimaryKeys(entry) {
    const s = entry && entry.strategy || {};
    return normalizeKeyList(s.keys || entry.keys || entry.key || entry.primary_keys);
  }

  function getEntrySecondaryConfig(entry) {
    const s = entry && entry.strategy || {};
    const secondary = s.keys_secondary || entry.keys_secondary || entry.secondary_keys;
    if (!secondary) return { keys: [], logic: '' };
    if (Array.isArray(secondary) || typeof secondary === 'string') return { keys: normalizeKeyList(secondary), logic: 'and_any' };
    return {
      keys: normalizeKeyList(secondary.keys || secondary.key),
      logic: String(secondary.logic || '').trim(),
    };
  }

  function keyMatchesText(key, text) {
    const source = String(text || '');
    if (!source) return false;
    try {
      if (key instanceof RegExp) {
        key.lastIndex = 0;
        return key.test(source);
      }
    } catch (_) {}
    if (key && typeof key === 'object') {
      const pattern = key.pattern || key.source || key.regex;
      if (pattern) {
        try {
          const re = new RegExp(String(pattern), key.flags || '');
          return re.test(source);
        } catch (_) {}
      }
    }
    const needle = String(key || '').trim();
    return !!needle && source.includes(needle);
  }

  function secondaryKeysPass(secondary, scanText) {
    const keys = secondary && secondary.keys || [];
    if (!keys.length) return true;
    const matches = keys.map(key => keyMatchesText(key, scanText));
    switch (secondary.logic) {
      case 'and_all':
        return matches.every(Boolean);
      case 'not_all':
        return !matches.every(Boolean);
      case 'not_any':
        return !matches.some(Boolean);
      case 'and_any':
      default:
        return matches.some(Boolean);
    }
  }

  function shouldActivateWorldbookEntry(entry, scanText) {
    if (!entry || !String(entry.content || '').trim()) return false;
    const type = getEntryStrategyType(entry);
    if (type === 'constant') return true;
    if (type === 'selective') {
      const keys = getEntryPrimaryKeys(entry);
      if (!keys.length) return false;
      return keys.some(key => keyMatchesText(key, scanText)) && secondaryKeysPass(getEntrySecondaryConfig(entry), scanText);
    }
    // 兼容旧/未知结构：用户手动勾选但无蓝绿灯信息时仍作为普通参考资料发送。
    return true;
  }

  // 方案读取模式：默认遵循酒馆蓝灯/绿灯激活；force_selected 则把用户明确勾选的非空条目全部发送给副 API。
  function shouldIncludeSelectedWorldbookEntry(entry, scanText, activationMode = 'respect_activation') {
    if (!entry || !String(entry.content || '').trim()) return false;
    if (activationMode === 'force_selected') return true;
    return shouldActivateWorldbookEntry(entry, scanText);
  }

  function uniqueBookNames(names) {
    const out = [];
    const seen = new Set();
    for (const raw of Array.isArray(names) ? names : []) {
      const name = String(raw || '').trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      out.push(name);
    }
    return out;
  }

  function legacyEnabledWorldbookNames(worldbookConfig) {
    const map = worldbookConfig && worldbookConfig.enabledEntries;
    if (!map || typeof map !== 'object') return [];
    return Object.keys(map).filter(name => String(name || '').trim() && Array.isArray(map[name]) && map[name].length > 0);
  }

  function isWorldbookBookEnabled(worldbookConfig, bookName) {
    const name = String(bookName || '').trim();
    if (!name) return false;
    return listEnabledWorldbookNames(worldbookConfig).includes(name);
  }

  function listEnabledWorldbookNames(worldbookConfig) {
    if (!worldbookConfig || typeof worldbookConfig !== 'object') return [];
    if (Array.isArray(worldbookConfig.enabledBooks)) return uniqueBookNames(worldbookConfig.enabledBooks);
    return legacyEnabledWorldbookNames(worldbookConfig);
  }

  function countEnabledWorldbookEntries(worldbookConfig) {
    const map = worldbookConfig && worldbookConfig.enabledEntries || {};
    return listEnabledWorldbookNames(worldbookConfig).reduce((sum, name) => {
      return sum + (Array.isArray(map[name]) ? map[name].length : 0);
    }, 0);
  }

  function orderEnabledWorldbookNames(worldbookConfig) {
    const names = listEnabledWorldbookNames(worldbookConfig);
    const current = String(worldbookConfig && worldbookConfig.selectedBook || '').trim();
    if (!current || !names.includes(current)) return names;
    return [current, ...names.filter(name => name !== current)];
  }

  async function loadWorldbookCatalogs(bookNames) {
    const catalogs = [];
    for (const book of uniqueBookNames(bookNames)) {
      catalogs.push({ book, entries: sortWorldbookEntries(await loadEntries(book)) });
    }
    return catalogs;
  }

  async function ensureSelectCatalogs(catalogs, refs) {
    const loaded = (Array.isArray(catalogs) ? catalogs : []).map(item => item && item.book);
    const extra = collectSelectBooksToLoad(refs, loaded);
    if (!extra.length) return catalogs;
    catalogs.push(...await loadWorldbookCatalogs(extra));
    return catalogs;
  }

  function createWorldbookSelectContext({ scanText = '', catalogs = [], enabledBooks = [], selectedRefs }) {
    const mvu = getMvuSnapshot();
    const stat_data = mvu && mvu.stat_data && typeof mvu.stat_data === 'object' ? mvu.stat_data : {};
    const chatFn = getChatMessagesFn();
    const listEntries = async (bookName) => {
      const name = String(bookName || '').trim();
      if (name) {
        let catalog = catalogs.find(item => item && item.book === name);
        if (!catalog) {
          catalog = { book: name, entries: sortWorldbookEntries(await loadEntries(name)) };
          catalogs.push(catalog);
        }
        return (catalog.entries || []).map(entry => summarizeWorldbookEntry(entry, name));
      }
      return catalogs.flatMap(item => (item.entries || []).map(entry => summarizeWorldbookEntry(entry, item.book)));
    };
    const select = (a, b) => {
      const ref = normalizeSelectCall(a, b);
      if (ref && ref.name) selectedRefs.push(ref);
      return '';
    };
    const context = {
      scanText: String(scanText || ''),
      stat_data,
      display_data: mvu && mvu.display_data && typeof mvu.display_data === 'object' ? mvu.display_data : {},
      delta_data: mvu && mvu.delta_data && typeof mvu.delta_data === 'object' ? mvu.delta_data : {},
      mvu,
      enabledBooks: Array.isArray(enabledBooks) ? enabledBooks.slice() : [],
      select,
      listEntries,
    };
    const lodash = getLodash();
    if (lodash) context._ = lodash;
    if (chatFn) context.getChatMessages = chatFn;
    return context;
  }

  async function evalWorldbookSelectEjs(source, extraContext) {
    const withMacros = applyPromptMacros(source);
    if (!withMacros.includes('<%')) return withMacros;
    const api = getPromptTemplateApi();
    if (!api) {
      log.warn('动态选择脚本含 EJS，但未找到 ST-Prompt-Template，已跳过脚本。');
      throw new Error('no-ejs');
    }
    const prepared = typeof api.prepareContext === 'function'
      ? await api.prepareContext({}, -1)
      : {};
    const context = makePromptTemplateReadOnlyContext(Object.assign({}, prepared && typeof prepared === 'object' ? prepared : {}, extraContext));
    return applyPromptMacros(await api.evalTemplate(withMacros, context, { filename: 'worldbook/select-ejs' }));
  }

  async function runWorldbookSelectEjs(script, options = {}) {
    const source = String(script || '');
    if (!source.trim()) return { refs: [], printed: '', error: '' };
    if (source.includes('<%') && !getPromptTemplateApi()) {
      log.warn('动态选择脚本含 EJS，但未找到 ST-Prompt-Template，已跳过脚本。');
      return { refs: [], printed: '', error: 'no-ejs' };
    }
    const selectedRefs = [];
    const catalogs = Array.isArray(options.catalogs) ? options.catalogs : [];
    const extraContext = createWorldbookSelectContext({
      scanText: options.scanText || '',
      catalogs,
      enabledBooks: options.enabledBooks || [],
      selectedRefs,
    });
    let printed = '';
    try {
      printed = String(await evalWorldbookSelectEjs(source, extraContext) || '');
    } catch (e) {
      const code = e && e.message === 'no-ejs' ? 'no-ejs' : (e && e.message ? String(e.message) : 'select-ejs-failed');
      if (code !== 'no-ejs') log.warn('动态选择脚本执行失败：', e);
      return { refs: mergeSelectRefs(selectedRefs, []), printed: '', error: code };
    }
    return {
      refs: mergeSelectRefs(selectedRefs, parseWorldbookSelectOutput(printed)),
      printed,
      error: '',
    };
  }

  async function previewWorldbookSelectEjs(worldbookConfig = null, scanText = '') {
    const cfg = worldbookConfig && typeof worldbookConfig === 'object' ? worldbookConfig : getCurrentWorldbookProfile();
    const script = String(cfg && cfg.selectEjs || '');
    const books = orderEnabledWorldbookNames(cfg);
    const catalogs = await loadWorldbookCatalogs(books);
    const scan = String(scanText || '') || readRecentChatScanText(5);
    const ran = await runWorldbookSelectEjs(script, { scanText: scan, catalogs, enabledBooks: books });
    await ensureSelectCatalogs(catalogs, ran.refs);
    const resolved = resolveWorldbookSelectRefs(ran.refs, catalogs, { enabledBookSet: new Set(books) });
    return {
      matched: resolved.matched.map(item => ({
        book: item.book,
        uid: item.entry && item.entry.uid,
        title: (item.entry && (item.entry.comment || item.entry.name)) || String(item.entry && item.entry.uid || ''),
      })),
      unmatched: resolved.unmatched.map(formatSelectRefLabel).filter(Boolean),
      printed: ran.printed,
      error: ran.error,
      extraCount: resolved.matched.length,
    };
  }

  // 取出"勾选要发给副 AI"的条目正文；可同时启用多本，按书合并注入。
  // 默认按蓝灯/绿灯规则，亦可由方案强制读取全部勾选条目。
  // 方案上的 selectEjs 再额外按名字强制并入，不改勾选。
  async function buildSelectedWorldbookText(scanText = '', worldbookConfig = null) {
    const cfg = worldbookConfig && typeof worldbookConfig === 'object' ? worldbookConfig : getCurrentWorldbookProfile();
    const books = orderEnabledWorldbookNames(cfg);
    const activationMode = cfg && cfg.activationMode === 'force_selected' ? 'force_selected' : 'respect_activation';
    const catalogs = await loadWorldbookCatalogs(books);
    const selectRun = await runWorldbookSelectEjs(cfg && cfg.selectEjs, {
      scanText,
      catalogs,
      enabledBooks: books,
    });
    await ensureSelectCatalogs(catalogs, selectRun.refs);
    const enabledBookSet = new Set(books);
    const resolved = resolveWorldbookSelectRefs(selectRun.refs, catalogs, { enabledBookSet });
    if (resolved.unmatched.length) {
      log.warn('动态选择脚本有未匹配条目：', resolved.unmatched.map(formatSelectRefLabel).join('、'));
    }
    const scriptKeys = new Set(resolved.matched.map(item => worldbookSelectEntryKey(item.book, item.entry && item.entry.uid)));
    const bookOrder = uniqueBookNames([...books, ...catalogs.map(item => item && item.book)]);
    if (!bookOrder.length) return '';
    const multi = bookOrder.length > 1;
    const blocks = [];
    for (const book of bookOrder) {
      const catalog = catalogs.find(item => item && item.book === book);
      if (!catalog) continue;
      const enabledUids = (cfg.enabledEntries || {})[book] || [];
      const bookEnabled = enabledBookSet.has(book);
      const picked = (catalog.entries || []).filter((e) => {
        if (scriptKeys.has(worldbookSelectEntryKey(book, e && e.uid))) return true;
        if (!bookEnabled) return false;
        return hasWorldbookUid(enabledUids, e.uid) && shouldIncludeSelectedWorldbookEntry(e, scanText, activationMode);
      });
      const parts = await Promise.all(picked.map(async (e) => {
        const content = String(await renderWorldbookEntryContent(e, book) || '').trim();
        if (!content) return '';
        const title = e.comment || e.name || ('条目' + e.uid);
        return `【${multi ? `${book} · ${title}` : title}】\n${content}`;
      }));
      blocks.push(...parts.filter(Boolean));
    }
    return blocks.join('\n\n');
  }



export {
  PROMPT_TEMPLATE_KNOWN_DECORATORS,
  applyMvuPromptMacros,
  applyNativePromptMacros,
  applyPromptMacros,
  buildSelectedWorldbookText,
  countEnabledWorldbookEntries,
  evalPromptTemplateText,
  getByPathSafe,
  getEntryPrimaryKeys,
  getEntrySecondaryConfig,
  getEntryStrategyType,
  getWorldbookEntryOrder,
  hasWorldbookUid,
  getMvuApi,
  getPromptTemplateApi,
  getWindowCandidates,
  isWorldbookBookEnabled,
  isWorldbookEntryEnabled,
  keyMatchesText,
  listEnabledWorldbookNames,
  listWorldbooks,
  loadEntries,
  orderEnabledWorldbookNames,
  makePromptTemplateReadOnlyContext,
  normalizeKeyList,
  parsePromptTemplateDecoratedContent,
  previewWorldbookSelectEjs,
  promptTemplateConditionPass,
  renderWorldbookEntryContent,
  resolveMvuMacroValue,
  runWorldbookSelectEjs,
  secondaryKeysPass,
  shouldActivateWorldbookEntry,
  shouldIncludeSelectedWorldbookEntry,
  sortWorldbookEntries,
  toggleWorldbookUid,
  worldbookUidKey,
  stringifyMacroValue,
};


