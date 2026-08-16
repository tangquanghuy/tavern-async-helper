// panel/scheme-diff.js —— 方案结构 diff 计算（纯函数，node 可测）。
//
// 从 agent-chat.js 抽出的可复用纯函数，供对话流 UI 渲染「本次改动」diff、并供工作流引擎在
// 执行相位完成后产出改动概览（config-assistant-workflow 任务 12，需求 6.3）。
// 语义与原 agent-chat.js 内联实现完全一致（提取重构，行为不变）：
//   computeDiff(before, after, validateScheme, opts) => { lines:[{op:'add'|'mod'|'del', name, meta}], valid:boolean }
//   unitMeta(unit) / outMeta(output, scheme) => 供 diff 行展示的人话摘要字符串。
//
// 该模块零外部依赖、无副作用；validateScheme 作为参数注入（原本取自 agent-chat 的 deps.validateScheme）。

/**
 * 计算 before → after 两个方案之间的结构性改动（单元 / 输出模块的增 / 改 / 删）。
 * @param {object} before 改动前方案
 * @param {object} after 改动后方案（草稿）
 * @param {function} [validateScheme] 校验器 (scheme) => { ok }；缺省时 valid 记为 true
 * @param {{beforeDb?:object,afterDb?:object}} [opts] 可选 Tier 2 草稿库快照
 * @returns {{ lines: Array<{op:string,name:string,meta:string}>, valid: boolean }}
 */
export function computeDiff(before, after, validateScheme, opts = {}) {
  const lines = [];
  const bUnits = new Map(((before && before.units) || []).map(u => [u.id, u]));
  const aUnits = new Map(((after && after.units) || []).map(u => [u.id, u]));
  for (const [id, u] of aUnits) {
    if (!bUnits.has(id)) lines.push({ op: 'add', name: `单元 · ${u.name || id}`, meta: unitMeta(u) });
    else if (!sameValue(bUnits.get(id), u)) lines.push({ op: 'mod', name: `单元 · ${u.name || id}`, meta: '已修改' });
  }
  for (const [id, u] of bUnits) if (!aUnits.has(id)) lines.push({ op: 'del', name: `单元 · ${u.name || id}`, meta: '删除' });
  const bOut = new Map((((before && before.review) && before.review.outputs) || []).map(o => [o.id, o]));
  const aOut = new Map((((after && after.review) && after.review.outputs) || []).map(o => [o.id, o]));
  for (const [id, o] of aOut) {
    if (!bOut.has(id)) lines.push({ op: 'add', name: `输出 · ${o.name || id}`, meta: outMeta(o, after) });
    else if (!sameValue(bOut.get(id), o)) lines.push({ op: 'mod', name: `输出 · ${o.name || id}`, meta: '已修改' });
  }
  for (const [id, o] of bOut) if (!aOut.has(id)) lines.push({ op: 'del', name: `输出 · ${o.name || id}`, meta: '删除' });

  if (String(before && before.name || '') !== String(after && after.name || '')) {
    lines.push({ op: 'mod', name: `方案 · ${(after && after.name) || (before && before.name) || '未命名'}`, meta: '名称已修改' });
  }
  if (String(before && before.currentPreset || '') !== String(after && after.currentPreset || '')) {
    lines.push({ op: 'mod', name: '默认预设', meta: String((after && after.currentPreset) || '（空）') });
  }
  if ((before && before.regexEnabled !== false) !== (after && after.regexEnabled !== false)) {
    lines.push({ op: 'mod', name: '正则总开关', meta: (after && after.regexEnabled !== false) ? '开启' : '已关闭' });
  }
  diffReviewGate(lines, before, after);
  diffObjectMap(lines, presetsOf(before), presetsOf(after), '预设', (name) => name, presetMeta);
  diffArrayMap(lines, regexesOf(before), regexesOf(after), '正则', (r, id) => r.scriptName || id, regexMeta);
  diffObjectMap(lines, worldbookProfilesOf(before), worldbookProfilesOf(after), '世界书方案', (id, p) => p.name || id, worldbookProfileMeta);
  diffWorldbookSettings(lines, before, after);
  diffArrayMap(lines, dataWritesOf(before), dataWritesOf(after), '数据写入', (o, id) => o.name || id, dataWriteMeta);
  diffArrayMap(lines, dataViewsOf(before), dataViewsOf(after), '数据视图', (o, id) => o.name || o.id || id, dataViewMeta);
  diffArrayMap(lines, worldbookBindingsOf(before), worldbookBindingsOf(after), '世界书绑定', (o, id) => o.entryComment || o.comment || id, bindingMeta);
  diffValue(lines, before && before.formatFix, after && after.formatFix, '正文抽取', formatFixMeta);
  diffText(lines, before && before.showcaseHtml, after && after.showcaseHtml, '橱窗页面');
  diffObjectMap(lines, schemeTablesOf(before), schemeTablesOf(after), '方案表', (name) => name, tableMeta);
  diffObjectMap(lines, dbTablesOf(opts.beforeDb), dbTablesOf(opts.afterDb), '数据库表', (name) => name, tableMeta);

  return { lines, valid: typeof validateScheme === 'function' ? validateScheme(after).ok : true };
}

function stableStringify(value) {
  const normalize = (v) => {
    if (v === undefined) return null;
    if (v == null || typeof v !== 'object') {
      return (typeof v === 'number' && !Number.isFinite(v)) ? null : v;
    }
    if (Array.isArray(v)) return v.map(normalize);
    return Object.keys(v).sort().reduce((out, key) => {
      out[key] = normalize(v[key]);
      return out;
    }, {});
  };
  return JSON.stringify(normalize(value));
}

function sameValue(a, b) {
  return stableStringify(a) === stableStringify(b);
}

function presetsOf(scheme) {
  const presets = scheme && scheme.presets;
  return presets && typeof presets === 'object' && !Array.isArray(presets) ? presets : {};
}

function regexesOf(scheme) {
  return Array.isArray(scheme && scheme.regexes) ? scheme.regexes : [];
}

function worldbookProfilesOf(scheme) {
  const profiles = scheme && scheme.worldbook && scheme.worldbook.profiles;
  return profiles && typeof profiles === 'object' && !Array.isArray(profiles) ? profiles : {};
}

function dbTablesOf(db) {
  const tables = db && db.tables;
  return tables && typeof tables === 'object' && !Array.isArray(tables) ? tables : {};
}

function schemeTablesOf(scheme) {
  const tables = scheme && scheme.database && scheme.database.tables;
  if (Array.isArray(tables)) {
    const out = {};
    for (const t of tables) {
      const name = t && String(t.name || '').trim();
      if (name) out[name] = t;
    }
    return out;
  }
  return tables && typeof tables === 'object' ? tables : {};
}

function dataWritesOf(scheme) {
  return Array.isArray(scheme && scheme.dataWrites) ? scheme.dataWrites : [];
}

function dataViewsOf(scheme) {
  return Array.isArray(scheme && scheme.dataViews) ? scheme.dataViews : [];
}

function worldbookBindingsOf(scheme) {
  return Array.isArray(scheme && scheme.worldbookBindings) ? scheme.worldbookBindings : [];
}

function reviewGateOf(scheme) {
  const r = scheme && scheme.review && typeof scheme.review === 'object' ? scheme.review : {};
  return {
    enabled: r.enabled !== false,
    appendWaitTimeoutMs: r.appendWaitTimeoutMs,
    waiterTimeoutMs: r.waiterTimeoutMs,
    streamIdleFinalizeMs: r.streamIdleFinalizeMs,
  };
}

function worldbookSettingsOf(scheme) {
  const wb = scheme && scheme.worldbook && typeof scheme.worldbook === 'object' ? scheme.worldbook : {};
  return {
    selectedProfileId: String(wb.selectedProfileId || ''),
    projectionEnabled: wb.projectionEnabled !== false,
  };
}

function diffValue(lines, beforeVal, afterVal, label, meta) {
  const beforeEmpty = beforeVal == null || (typeof beforeVal === 'object' && !Object.keys(beforeVal).length);
  const afterEmpty = afterVal == null || (typeof afterVal === 'object' && !Object.keys(afterVal).length);
  if (beforeEmpty && afterEmpty) return;
  if (sameValue(beforeVal || null, afterVal || null)) return;
  const op = afterEmpty ? 'del' : (beforeEmpty ? 'add' : 'mod');
  lines.push({ op, name: label, meta: typeof meta === 'function' ? meta(afterVal, beforeVal) : (afterEmpty ? '删除' : '已修改') });
}

function diffReviewGate(lines, before, after) {
  const b = reviewGateOf(before);
  const a = reviewGateOf(after);
  if (sameValue(b, a)) return;
  if (b.enabled !== a.enabled) {
    lines.push({ op: 'mod', name: '输出总开关', meta: a.enabled ? '开启' : '已关闭' });
    return;
  }
  lines.push({ op: 'mod', name: '输出总开关 · 超时', meta: '已修改' });
}

function diffWorldbookSettings(lines, before, after) {
  const b = worldbookSettingsOf(before);
  const a = worldbookSettingsOf(after);
  if (sameValue(b, a)) return;
  const bits = [];
  if (b.selectedProfileId !== a.selectedProfileId) bits.push(`当前 ${a.selectedProfileId || '（空）'}`);
  if (b.projectionEnabled !== a.projectionEnabled) bits.push(a.projectionEnabled ? '投影开启' : '投影关闭');
  lines.push({ op: 'mod', name: '世界书方案设置', meta: bits.join(' · ') || '已修改' });
}

function diffObjectMap(lines, beforeObj, afterObj, label, displayName, meta) {
  const names = new Set([...Object.keys(beforeObj || {}), ...Object.keys(afterObj || {})]);
  for (const key of [...names].sort()) {
    const beforeVal = beforeObj && beforeObj[key];
    const afterVal = afterObj && afterObj[key];
    if (afterVal !== undefined && beforeVal === undefined) lines.push({ op: 'add', name: `${label} · ${displayName(key, afterVal)}`, meta: meta(afterVal) });
    else if (afterVal === undefined && beforeVal !== undefined) lines.push({ op: 'del', name: `${label} · ${displayName(key, beforeVal)}`, meta: '删除' });
    else if (!sameValue(beforeVal, afterVal)) lines.push({ op: 'mod', name: `${label} · ${displayName(key, afterVal)}`, meta: '已修改' });
  }
}

function diffArrayMap(lines, beforeArr, afterArr, label, displayName, meta) {
  const toMap = (arr) => new Map((Array.isArray(arr) ? arr : []).filter(x => x && x.id).map(x => [x.id, x]));
  const beforeMap = toMap(beforeArr);
  const afterMap = toMap(afterArr);
  const ids = new Set([...beforeMap.keys(), ...afterMap.keys()]);
  for (const id of [...ids].sort()) {
    const beforeVal = beforeMap.get(id);
    const afterVal = afterMap.get(id);
    if (afterVal && !beforeVal) lines.push({ op: 'add', name: `${label} · ${displayName(afterVal, id)}`, meta: meta(afterVal) });
    else if (!afterVal && beforeVal) lines.push({ op: 'del', name: `${label} · ${displayName(beforeVal, id)}`, meta: '删除' });
    else if (!sameValue(beforeVal, afterVal)) lines.push({ op: 'mod', name: `${label} · ${displayName(afterVal, id)}`, meta: '已修改' });
  }
}

function diffText(lines, beforeText, afterText, label) {
  const beforeStr = String(beforeText || '');
  const afterStr = String(afterText || '');
  if (beforeStr === afterStr) return;
  const op = beforeStr && afterStr ? 'mod' : (afterStr ? 'add' : 'del');
  lines.push({ op, name: label, meta: afterStr ? `${afterStr.length} 字` : '删除' });
}

function presetMeta(preset) {
  const modules = preset && Array.isArray(preset.modules) ? preset.modules : [];
  const instructionCount = modules.filter(m => m && !['body', 'worldbook', 'tools'].includes(m.kind)).length;
  const showWorldbook = modules.some(m => m && m.kind === 'worldbook' && m.enabled !== false);
  return `${instructionCount} 段指令${showWorldbook ? ' · 看世界书' : ''}`;
}

function regexMeta(regex) {
  const placement = Array.isArray(regex && regex.placement) ? regex.placement.join(',') : '默认位置';
  return `${regex && regex.disabled ? '禁用' : '启用'} · 位置 ${placement}`;
}

function worldbookProfileMeta(profile) {
  const entries = profile && profile.enabledEntries && typeof profile.enabledEntries === 'object' ? profile.enabledEntries : {};
  const enabledCount = Object.keys(entries).reduce((n, book) => n + (Array.isArray(entries[book]) ? entries[book].length : 0), 0);
  if (enabledCount) return `${enabledCount} 个条目`;
  const items = profile && Array.isArray(profile.items) ? profile.items.length : 0;
  return items ? `${items} 个条目` : '已配置';
}

function tableMeta(table) {
  const columns = table && Array.isArray(table.columns) ? table.columns : [];
  const pk = table && table.primaryKey ? ` · 主键 ${table.primaryKey}` : '';
  const persist = table && table.persistLevel === 'character' ? ' · 角色级' : (table && table.persistLevel === 'chat' ? ' · 聊天级' : '');
  return `${columns.length} 列${pk}${persist}`;
}

function formatFixMeta(ff) {
  if (!ff || typeof ff !== 'object') return '删除';
  return ff.enabled === false ? '已关闭' : '已启用';
}

function dataWriteMeta(item) {
  const place = item && (item.placement || item.target || '');
  return place ? String(place) : '已配置';
}

function dataViewMeta(item) {
  const sections = item && Array.isArray(item.sections) ? item.sections.length : 0;
  return sections ? `${sections} 段` : '已配置';
}

function bindingMeta(item) {
  const book = item && item.bookName ? String(item.bookName) : '';
  return book ? `书 ${book}` : '已配置';
}

/**
 * 单元的一行人话摘要（触发方式 · 字段数）。
 * @param {object} u 单元
 * @returns {string}
 */
export function unitMeta(u) {
  const t = u.trigger && u.trigger.type;
  const tl = t === 'auto' ? `auto / 每 ${u.trigger.everyN || 1} 个 AI 楼层` : t === 'order' ? `点单「${u.trigger.keyword || ''}」` : t === 'pre' ? '前置同步' : t;
  const fields = (u.impl && u.impl.type === 'inline')
    ? ((u.impl.inline && u.impl.inline.fields) || []).length
    : ((u.impl && u.impl.sub && u.impl.sub.format && u.impl.sub.format.fields) || []).length;
  return `${tl} · ${fields} 字段`;
}

/**
 * 输出模块的一行人话摘要（来源单元 · 落点）。
 * @param {object} o 输出模块
 * @param {object} scheme 输出所属方案（用于反查来源单元名）
 * @returns {string}
 */
export function outMeta(o, scheme) {
  const src = ((scheme && scheme.units) || []).find(u => u.id === o.sourceUnitId);
  const place = { live_panel: '楼层进度卡片', user_after: '正文后', assistant_end: '回复末尾', depth: '指定深度', preflight: '前置' }[o.placement] || o.placement;
  return `来源 ${src ? (src.name || src.id) : o.sourceUnitId || '—'} · ${place}`;
}
