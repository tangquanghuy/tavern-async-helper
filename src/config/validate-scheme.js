import {
  PROMPT_STRUCTURE_VERSION, PROMPT_ROLES, RESPONSE_MODES, FIELD_SCHEMA_TYPES,
  DB_ROW_MODES, DB_QUERY_OPERATIONS, DB_WRITE_STRATEGIES, OUTPUT_SOURCES,
  unitResponseFields,
} from './defaults.js';

// config/validate-scheme.js —— 方案（Scheme）引用完整性 + 枚举校验闸（纯函数，无状态依赖）。
//
// 为什么需要它：底层 normalizeSchemeObject/normalize* 会兜底所有非法/缺失字段、从不抛错，
// 但**不检查引用完整性**——output.sourceUnitId 指向不存在的单元、conditionField/模板{{字段}}/subscribe
// 引用单元没有的字段，都会被静默存盘，运行时表现为「装上了却默默渲染成空」，无法排查。
// 配置助手 agent 最容易在这里翻车，所以产出后必须先过这道闸：不通过就把错误喂回 agent 重试。
//
// 输入：一份「原始」scheme 对象（agent 产出的，未经 normalize）。
// 输出：{ ok, errors:[{path,msg}], warnings:[{path,msg}] }。errors 非空即不可落地。

const TRIGGER_TYPES = ['auto', 'order', 'pre'];
const IMPL_TYPES = ['sub', 'inline'];
const FIELD_TYPES = FIELD_SCHEMA_TYPES;
const CONDITION_MODES = ['always', 'truthy', 'falsy', 'equals', 'not_equals'];
const ROLES = PROMPT_ROLES;
const WORLDBOOK_ACTIVATION_MODES = ['respect_activation', 'force_selected'];
const CONTENT_FORMATS = ['text', 'json', 'yaml'];
const PLACEMENTS = [
  'user_after', 'user_after_input', 'assistant_end', 'depth', 'preflight',
  'anchor_before_persona', 'anchor_after_persona', 'live_panel',
  // Tier 1 / Tier 2 写落点（unit-field-store）。
  'worldbook_entry', 'db_table',
];

// 复刻 getUnitReturnFields 的纯逻辑（不依赖 CONFIG）：sub→format.fields.key；inline→inline.fields.name。
function unitReturnFieldKeys(unit) {
  if (!unit || typeof unit !== 'object' || !unit.impl) return [];
  const impl = unit.impl;
  if (impl.type === 'inline') {
    const fields = impl.inline && Array.isArray(impl.inline.fields) ? impl.inline.fields : [];
    return fields.map(f => f && String(f.name || '').trim()).filter(Boolean);
  }
  const fmt = impl.sub && impl.sub.format;
  const declared = fmt && Array.isArray(fmt.fields) ? fmt.fields : [];
  // json_patch 单元声明的是业务字段树；输出模块能引用的是内置外壳字段。
  return unitResponseFields(declared, impl.sub && impl.sub.responseMode)
    .map(f => f && String(f.key || '').trim())
    .filter(Boolean);
}

// 从模板里抽出引用的字段名：{{字段}} / {{字段|inline}} / {{#if 字段}} / {{#unless 字段}}。
// 排除特殊宏 {{json}}。返回去重后的字段名数组。
function pathRoot(path) {
  return String(path || '').trim().split('.').filter(Boolean)[0] || '';
}

function validateFieldSchemaNode(field, path, err, { requireKey = true } = {}) {
  if (!field || typeof field !== 'object' || Array.isArray(field)) {
    err(path, 'Field schema must be an object');
    return;
  }
  if (requireKey && !String(field.key || '').trim()) err(`${path}.key`, 'Field key is required');
  if (!FIELD_TYPES.includes(field.type)) err(`${path}.type`, `Field type must be ${FIELD_TYPES.join('/')}`);
  if (field.required !== undefined && typeof field.required !== 'boolean') err(`${path}.required`, 'required must be boolean');
  if (field.type === 'array') {
    if (field.items === undefined) return; // legacy { key, type: 'array', desc } normalizes to string[]
    if (!field.items || typeof field.items !== 'object' || Array.isArray(field.items)) err(`${path}.items`, 'Array items must be a schema object');
    else validateFieldSchemaNode(field.items, `${path}.items`, err, { requireKey: false });
  } else if (field.items !== undefined) err(`${path}.items`, 'items is only valid for array fields');
  if (field.type === 'map') {
    if (field.values === undefined) err(`${path}.values`, 'Map field requires a values schema');
    else if (!field.values || typeof field.values !== 'object' || Array.isArray(field.values)) err(`${path}.values`, 'Map values must be a schema object');
    else validateFieldSchemaNode(field.values, `${path}.values`, err, { requireKey: false });
    if (field.keyName !== undefined && typeof field.keyName !== 'string') err(`${path}.keyName`, 'keyName must be a string');
  } else if (field.values !== undefined) err(`${path}.values`, 'values is only valid for map fields');
  if (field.type === 'object') {
    if (!Array.isArray(field.properties)) err(`${path}.properties`, 'Object field requires a properties array');
    else {
      const keys = new Set();
      field.properties.forEach((item, index) => {
        validateFieldSchemaNode(item, `${path}.properties[${index}]`, err, { requireKey: true });
        const key = item && String(item.key || '').trim();
        if (key && keys.has(key)) err(`${path}.properties[${index}].key`, `Duplicate property key: ${key}`);
        if (key) keys.add(key);
      });
    }
  } else if (field.properties !== undefined) err(`${path}.properties`, 'properties is only valid for object fields');
}

function validatePromptBlock(block, path, err) {
  if (!block || typeof block !== 'object' || Array.isArray(block)) {
    err(path, 'Prompt block must be an object');
    return;
  }
  if (!ROLES.includes(block.role)) err(`${path}.role`, `role must be ${ROLES.join('/')}`);
  if (typeof block.content !== 'string') err(`${path}.content`, 'content must be a string');
}

function templateFieldRefs(template) {
  const text = String(template || '');
  const refs = new Set();
  const macro = /\{\{\s*(?:#if\s+|#unless\s+)?([^\s{}|/#][^\s{}|]*?)(?:\|[a-zA-Z]+)?\s*\}\}/g;
  let m;
  while ((m = macro.exec(text)) !== null) {
    const key = m[1].trim();
    if (key && key !== 'json' && !key.startsWith('/')) refs.add(key);
  }
  return [...refs];
}

export function validateScheme(scheme) {
  const errors = [];
  const warnings = [];
  const err = (path, msg) => errors.push({ path, msg });
  const warn = (path, msg) => warnings.push({ path, msg });

  if (!scheme || typeof scheme !== 'object' || Array.isArray(scheme)) {
    return { ok: false, errors: [{ path: '', msg: '方案必须是一个对象' }], warnings };
  }

  // ---- units ----
  const units = Array.isArray(scheme.units) ? scheme.units : [];
  if (!Array.isArray(scheme.units)) warn('units', 'units 缺失或不是数组，将回退为默认单元');
  const unitIds = new Set();
  const unitFieldMap = {};   // id -> Set(返回字段名)
  const stewardWindows = {}; // id -> 'pre'|'post'（用于决策来源校验）

  units.forEach((u, i) => {
    const at = `units[${i}]`;
    if (!u || typeof u !== 'object') { err(at, '单元必须是对象'); return; }
    const id = String(u.id || '').trim();
    if (!id) { err(at, '单元缺少 id'); }
    else if (unitIds.has(id)) { err(at, `单元 id 重复：${id}`); }
    else unitIds.add(id);

    const trig = u.trigger || {};
    if (!TRIGGER_TYPES.includes(trig.type)) err(`${at}.trigger.type`, `触发方式必须是 ${TRIGGER_TYPES.join('/')}，当前：${trig.type}`);
    if (trig.type === 'order' && !String(trig.keyword || '').trim()) warn(`${at}.trigger.keyword`, 'order（关键字触发）单元建议填 keyword，否则无法被点单');

    const impl = u.impl || {};
    if (!IMPL_TYPES.includes(impl.type)) err(`${at}.impl.type`, `实现类型必须是 ${IMPL_TYPES.join('/')}，当前：${impl.type}`);

    if (impl.type === 'sub') {
      const sub = impl.sub && typeof impl.sub === 'object' ? impl.sub : {};
      if (sub.responseMode === undefined) warn(`${at}.impl.sub.responseMode`, 'responseMode is omitted and will normalize to json');
      else if (!RESPONSE_MODES.includes(sub.responseMode)) err(`${at}.impl.sub.responseMode`, `responseMode must be ${RESPONSE_MODES.join('/')}`);
      const fmt = sub.format || {};
      if (!fmt || typeof fmt !== 'object' || Array.isArray(fmt)) err(`${at}.impl.sub.format`, 'format must be an object');
      const fields = Array.isArray(fmt.fields) ? fmt.fields : [];
      if (!fields.length && sub.responseMode !== 'text') warn(`${at}.impl.sub.format.fields`, 'This response mode has no return fields');
      const fieldKeys = new Set();
      fields.forEach((field, fi) => {
        validateFieldSchemaNode(field, `${at}.impl.sub.format.fields[${fi}]`, err);
        const key = field && String(field.key || '').trim();
        if (key && fieldKeys.has(key)) err(`${at}.impl.sub.format.fields[${fi}].key`, `Duplicate field key: ${key}`);
        if (key) fieldKeys.add(key);
      });
      const inputs = u.inputs && typeof u.inputs === 'object' ? u.inputs : {};
      if (inputs.databaseQueries !== undefined && !Array.isArray(inputs.databaseQueries)) err(`${at}.inputs.databaseQueries`, 'databaseQueries must be an array');
      (Array.isArray(inputs.databaseQueries) ? inputs.databaseQueries : []).forEach((query, qi) => {
        const qat = `${at}.inputs.databaseQueries[${qi}]`;
        if (!query || typeof query !== 'object' || Array.isArray(query)) { err(qat, 'Database query must be an object'); return; }
        if (!String(query.table || '').trim()) err(`${qat}.table`, 'Database query requires table');
        if (!DB_QUERY_OPERATIONS.includes(query.op)) err(`${qat}.op`, `op must be ${DB_QUERY_OPERATIONS.join('/')}`);
        if (!String(query.label || '').trim()) err(`${qat}.label`, 'Database query requires a visible label');
        if (query.projection !== undefined && (!Array.isArray(query.projection) || query.projection.some(x => !String(x || '').trim()))) err(`${qat}.projection`, 'projection must contain non-empty column names');
        if (query.limit !== undefined && (!Number.isInteger(Number(query.limit)) || Number(query.limit) < 1)) err(`${qat}.limit`, 'limit must be a positive integer');
        if (query.op === 'get' && query.primaryKey === undefined) err(`${qat}.primaryKey`, 'get query requires primaryKey');
        if (query.op === 'where' && (!query.where || typeof query.where !== 'object' || Array.isArray(query.where))) err(`${qat}.where`, 'where query requires a where object');
      });
      if (sub.steward === true) {
        stewardWindows[id] = trig.type === 'pre' ? 'pre' : (trig.type === 'auto' ? 'post' : null);
        if (trig.type === 'order') err(`${at}`, 'order trigger units cannot be stewards');
      }
    } else if (impl.type === 'inline') {
      const fields = (impl.inline && Array.isArray(impl.inline.fields)) ? impl.inline.fields : [];
      if (!fields.length) warn(`${at}.impl.inline.fields`, 'inline 单元没有字段，产出将为空');
      fields.forEach((f, fi) => {
        if (!f || !String(f.name || '').trim()) err(`${at}.impl.inline.fields[${fi}].name`, '内联字段缺少 name');
      });
    }

    if (u.retry !== undefined) {
      if (!u.retry || typeof u.retry !== 'object' || Array.isArray(u.retry)) err(`${at}.retry`, 'retry 必须是对象');
      else {
        if (u.retry.enabled !== undefined && typeof u.retry.enabled !== 'boolean') err(`${at}.retry.enabled`, 'enabled 必须是布尔');
        if (u.retry.maxRetries !== undefined) {
          const n = Number(u.retry.maxRetries);
          if (!Number.isInteger(n) || n < 0 || n > 10) err(`${at}.retry.maxRetries`, 'maxRetries 必须是 0–10 的整数');
        }
      }
    }

    if (id) unitFieldMap[id] = new Set(unitReturnFieldKeys(u));
  });

  // 管家各窗口至多一个
  const preStewards = Object.keys(stewardWindows).filter(k => stewardWindows[k] === 'pre');
  const postStewards = Object.keys(stewardWindows).filter(k => stewardWindows[k] === 'post');
  if (preStewards.length > 1) err('units', `前置（pre）管家至多一个，当前有 ${preStewards.length} 个：${preStewards.join(', ')}`);
  if (postStewards.length > 1) err('units', `正文后（auto）管家至多一个，当前有 ${postStewards.length} 个：${postStewards.join(', ')}`);

  // decisionSource 引用校验
  units.forEach((u, i) => {
    if (!u || typeof u !== 'object') return;
    const ds = String(u.decisionSource || 'self').trim();
    if (ds && ds !== 'self') {
      if (!unitIds.has(ds)) err(`units[${i}].decisionSource`, `决策来源指向不存在的单元：${ds}`);
      else if (!stewardWindows[ds]) err(`units[${i}].decisionSource`, `决策来源 ${ds} 不是管家单元`);
    }
  });

  // ---- review.outputs（输出模块）----
  // ---- prompt presets ----
  const presets = scheme.presets && typeof scheme.presets === 'object' && !Array.isArray(scheme.presets) ? scheme.presets : {};
  if (!scheme.presets || typeof scheme.presets !== 'object' || Array.isArray(scheme.presets)) err('presets', 'presets must be an object');
  for (const [name, preset] of Object.entries(presets)) {
    const at = `presets.${name}`;
    if (!preset || typeof preset !== 'object' || Array.isArray(preset)) { err(at, 'Preset must be an object'); continue; }
    const isV2 = preset.promptStructureVersion === PROMPT_STRUCTURE_VERSION;
    if (preset.promptStructureVersion === undefined) warn(`${at}.promptStructureVersion`, `Legacy preset will normalize to promptStructureVersion ${PROMPT_STRUCTURE_VERSION}`);
    else if (!isV2) err(`${at}.promptStructureVersion`, `promptStructureVersion must be ${PROMPT_STRUCTURE_VERSION}`);
    if (Object.prototype.hasOwnProperty.call(preset, 'format')) err(`${at}.format`, 'Preset must not own return fields');
    if (isV2 || preset.head !== undefined) validatePromptBlock(preset.head, `${at}.head`, err);
    if (isV2 || preset.formatPrompt !== undefined) validatePromptBlock(preset.formatPrompt, `${at}.formatPrompt`, err);
    if (isV2 || preset.tail !== undefined) validatePromptBlock(preset.tail, `${at}.tail`, err);
    if (preset.modules !== undefined && !Array.isArray(preset.modules)) err(`${at}.modules`, 'modules must be an array');
    else (Array.isArray(preset.modules) ? preset.modules : []).forEach((module, mi) => {
      const mat = `${at}.modules[${mi}]`;
      if (!module || typeof module !== 'object' || Array.isArray(module)) { err(mat, 'Module must be an object'); return; }
      if (!['body', 'worldbook', 'tools', 'task'].includes(module.kind)) err(`${mat}.kind`, 'kind must be body/worldbook/tools/task');
      if (!ROLES.includes(module.role)) err(`${mat}.role`, `role must be ${ROLES.join('/')}`);
      if (module.content !== undefined && typeof module.content !== 'string') err(`${mat}.content`, 'content must be a string');
      if (module.inputLabel !== undefined && typeof module.inputLabel !== 'string') err(`${mat}.inputLabel`, 'inputLabel must be a string');
    });
  }

  const review = scheme.review || {};
  const outputs = Array.isArray(review.outputs) ? review.outputs : [];
  const dataWrites = Array.isArray(scheme.dataWrites) ? scheme.dataWrites : [];
  if (review && review.outputs !== undefined && !Array.isArray(review.outputs)) warn('review.outputs', 'review.outputs 不是数组');
  if (scheme.database !== undefined && (typeof scheme.database !== 'object' || Array.isArray(scheme.database))) {
    err('database', 'database must be an object');
  }
  const schemeTables = scheme.database && Array.isArray(scheme.database.tables) ? scheme.database.tables : [];
  if (scheme.database && scheme.database.tables !== undefined && !Array.isArray(scheme.database.tables)) {
    err('database.tables', 'database.tables must be an array');
  }
  schemeTables.forEach((table, index) => {
    const at = `database.tables[${index}]`;
    if (!table || typeof table !== 'object' || Array.isArray(table)) { err(at, 'table must be an object'); return; }
    if (!String(table.name || '').trim()) err(`${at}.name`, 'table name is required');
    if (table.columns !== undefined && !Array.isArray(table.columns)) err(`${at}.columns`, 'columns must be an array');
    const columns = Array.isArray(table.columns) ? table.columns : [];
    const pk = String(table.primaryKey || '').trim();
    if (pk && columns.length && !columns.some(col => col && col.name === pk)) err(`${at}.primaryKey`, `primaryKey ${pk} is not a column`);
    if (table.persistLevel !== undefined) {
      const level = String(table.persistLevel || '').trim().toLowerCase();
      if (!['chat', 'character', 'worldbook', 'cross_chat', 'cross-chat'].includes(level)) {
        err(`${at}.persistLevel`, 'persistLevel must be chat or character');
      }
    }
  });
  if (scheme.dataWrites !== undefined && !Array.isArray(scheme.dataWrites)) err('dataWrites', 'dataWrites must be an array');
  if (scheme.worldbookBindings !== undefined && !Array.isArray(scheme.worldbookBindings)) err('worldbookBindings', 'worldbookBindings must be an array');
  (Array.isArray(scheme.worldbookBindings) ? scheme.worldbookBindings : []).forEach((item, index) => {
    const at = `worldbookBindings[${index}]`;
    if (!item || typeof item !== 'object') { err(at, 'binding must be an object'); return; }
    if (!String(item.entryComment || item.comment || '').trim()) err(`${at}.entryComment`, 'entryComment is required');
    const content = String(item.content || (item.entry && item.entry.content) || '').trim();
    const q = item.keysQuery && typeof item.keysQuery === 'object' ? item.keysQuery : null;
    const from = q ? String(q.from || q.table || '').trim() : '';
    if (!content && !from) err(`${at}`, 'content or keysQuery.from is required');
    if (from && !String(q.field || 'name').trim()) err(`${at}.keysQuery.field`, 'keysQuery.field is required');
  });
  const outputEntries = outputs.map((item, index) => ({ item, at: `review.outputs[${index}]` }))
    .concat(dataWrites.map((item, index) => ({ item, at: `dataWrites[${index}]` })));
  outputEntries.forEach(({ item: o, at }) => {
    if (!o || typeof o !== 'object') { err(at, '输出模块必须是对象'); return; }
    if (o.source !== undefined && !OUTPUT_SOURCES.includes(o.source)) err(`${at}.source`, `source 必须是 ${OUTPUT_SOURCES.join('/')}`);
    if (o.placement !== undefined && !PLACEMENTS.includes(o.placement)) err(`${at}.placement`, `落点不合法：${o.placement}`);
    if (o.role !== undefined && !ROLES.includes(o.role)) err(`${at}.role`, `role 必须是 ${ROLES.join('/')}`);
    if (o.conditionMode !== undefined && !CONDITION_MODES.includes(o.conditionMode)) err(`${at}.conditionMode`, `条件模式不合法：${o.conditionMode}`);

    // 引用完整性：sourceUnitId 必须存在
    const src = String(o.sourceUnitId || '').trim();
    const isRender = (o.source || 'render') === 'render';
    const needsUnitSource = isRender || o.source === 'content';
    if (needsUnitSource) {
      if (!src) err(`${at}.sourceUnitId`, 'render 类输出必须指定来源单元 sourceUnitId');
      else if (!unitIds.has(src)) err(`${at}.sourceUnitId`, `来源单元不存在：${src}`);
    }
    const fieldSet = src && unitFieldMap[src] ? unitFieldMap[src] : null;

    // conditionField 必须是来源单元的字段
    const cf = String(o.conditionField || '').trim();
    if (cf && ['truthy', 'falsy', 'equals', 'not_equals'].includes(o.conditionMode)) {
      if (fieldSet && !fieldSet.has(pathRoot(cf))) err(`${at}.conditionField`, `条件字段 ${cf} 不是单元 ${src} 的返回字段`);
    }
    // 模板 {{字段}} 引用必须落在来源单元的顶层返回字段上；嵌套用 顶层.子键。
    if (isRender && fieldSet) {
      for (const ref of templateFieldRefs(o.template)) {
        if (!fieldSet.has(pathRoot(ref))) err(`${at}.template`, `模板引用了单元 ${src} 没有的字段：{{${ref}}}`);
      }
    }
    // subscribe 路径 unitId.字段 校验
    const subs = Array.isArray(o.subscribe) ? o.subscribe : [];
    subs.forEach((path, si) => {
      const parts = String(path || '').split('.').map(s => s.trim()).filter(Boolean);
      if (parts.length < 2) { warn(`${at}.subscribe[${si}]`, `订阅路径应为 unitId.字段：${path}`); return; }
      const [uid, field] = parts;
      if (!unitIds.has(uid)) err(`${at}.subscribe[${si}]`, `订阅指向不存在的单元：${uid}`);
      else if (unitFieldMap[uid] && !unitFieldMap[uid].has(field)) err(`${at}.subscribe[${si}]`, `订阅字段 ${field} 不是单元 ${uid} 的返回字段`);
    });

    // Tier 1「写世界书条目」落点（unit-field-store）：目标条目必填、写策略合法。
    if (o.placement === 'worldbook_entry') {
      const wb = o.wbTarget && typeof o.wbTarget === 'object' ? o.wbTarget : {};
      if (!String(wb.bookName || '').trim()) err(`${at}.wbTarget.bookName`, '写世界书条目落点必须指定目标世界书 bookName');
      if (!String(wb.comment || '').trim()) err(`${at}.wbTarget.comment`, '写世界书条目落点必须指定目标条目 comment');
      if (o.writeStrategy !== undefined && !['overwrite', 'append'].includes(o.writeStrategy)) err(`${at}.writeStrategy`, `写策略不合法：${o.writeStrategy}`);
      if (wb.disabled !== undefined && typeof wb.disabled !== 'boolean') err(`${at}.wbTarget.disabled`, 'disabled must be boolean');
      if (o.contentFormat !== undefined && !CONTENT_FORMATS.includes(o.contentFormat)) err(`${at}.contentFormat`, `contentFormat must be ${CONTENT_FORMATS.join('/')}`);
      if (o.writeStrategy === 'append' && ['json', 'yaml'].includes(o.contentFormat)) {
        err(`${at}.contentFormat`, 'JSON/YAML validation requires overwrite because append can corrupt the full document');
      }
    }
    // Tier 2「写数据库表」落点：表名必填、行键/列值来源必须是来源单元字段、写策略合法。
    if (o.placement === 'db_table') {
      const dt = o.dbTarget && typeof o.dbTarget === 'object' ? o.dbTarget : {};
      if (o.source === 'content') err(`${at}.source`, 'content source cannot be written to db_table');
      if (!DB_ROW_MODES.includes(dt.rowMode)) err(`${at}.dbTarget.rowMode`, `rowMode must be ${DB_ROW_MODES.join('/')}`);
      const rowsFrom = String(dt.rowsFrom || '').trim();
      if (dt.rowMode === 'patch') {
        if (!rowsFrom) err(`${at}.dbTarget.rowsFrom`, 'patch mode requires rowsFrom');
        else if (fieldSet && !fieldSet.has(pathRoot(rowsFrom))) err(`${at}.dbTarget.rowsFrom`, `rowsFrom root ${pathRoot(rowsFrom)} is not a return field of unit ${src}`);
        if (dt.patchTables !== undefined && (typeof dt.patchTables !== 'object' || Array.isArray(dt.patchTables))) {
          err(`${at}.dbTarget.patchTables`, 'patchTables must be an object');
        }
      } else {
        if (!String(dt.table || '').trim()) err(`${at}.dbTarget.table`, 'Database target requires table');
        if (dt.rowMode === 'batch') {
          if (!rowsFrom) err(`${at}.dbTarget.rowsFrom`, 'batch mode requires rowsFrom');
          else if (fieldSet && !fieldSet.has(pathRoot(rowsFrom))) err(`${at}.dbTarget.rowsFrom`, `rowsFrom root ${pathRoot(rowsFrom)} is not a return field of unit ${src}`);
        } else if (rowsFrom) err(`${at}.dbTarget.rowsFrom`, 'rowsFrom is only valid in batch or patch mode');
        const pkFrom = String(dt.primaryKeyFrom || '').trim();
        if (!pkFrom) err(`${at}.dbTarget.primaryKeyFrom`, 'Database target requires primaryKeyFrom');
        else if (dt.rowMode !== 'batch' && fieldSet && !fieldSet.has(pathRoot(pkFrom))) err(`${at}.dbTarget.primaryKeyFrom`, `primaryKeyFrom root ${pathRoot(pkFrom)} is not a return field of unit ${src}`);
        const vals = Array.isArray(dt.values) ? dt.values : [];
        if (!vals.length) err(`${at}.dbTarget.values`, 'Database target requires at least one value mapping');
        vals.forEach((value, vi) => {
          if (!value || !String(value.column || '').trim()) err(`${at}.dbTarget.values[${vi}].column`, 'Value mapping requires column');
          const from = String(value && value.from || '').trim();
          if (!from) err(`${at}.dbTarget.values[${vi}].from`, 'Value mapping requires from');
          else if (dt.rowMode !== 'batch' && fieldSet && !fieldSet.has(pathRoot(from))) err(`${at}.dbTarget.values[${vi}].from`, `Mapping root ${pathRoot(from)} is not a return field of unit ${src}`);
        });
      }
      if (!DB_WRITE_STRATEGIES.includes(dt.writeStrategy)) err(`${at}.dbTarget.writeStrategy`, `writeStrategy must be ${DB_WRITE_STRATEGIES.join('/')}`);
    }
  });

  // ---- 世界书资料方案 ----
  const wbProfiles = (scheme.worldbook && scheme.worldbook.profiles && typeof scheme.worldbook.profiles === 'object')
    ? scheme.worldbook.profiles
    : {};
  for (const id of Object.keys(wbProfiles)) {
    const profile = wbProfiles[id];
    if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
      err(`worldbook.profiles.${id}`, '世界书方案必须是对象');
      continue;
    }
    if (profile.activationMode !== undefined && !WORLDBOOK_ACTIVATION_MODES.includes(profile.activationMode)) {
      err(`worldbook.profiles.${id}.activationMode`, `读取方式必须是 ${WORLDBOOK_ACTIVATION_MODES.join('/')}，当前：${profile.activationMode}`);
    }
    if (profile.selectEjs !== undefined && typeof profile.selectEjs !== 'string') {
      err(`worldbook.profiles.${id}.selectEjs`, '动态选择脚本必须是字符串');
    }
  }
  // ---- 单元里 apiId / presetName / worldbookProfileId 的软引用（缺失只告警，运行时有回退）----
  const presetNames = new Set(Object.keys((scheme.presets && typeof scheme.presets === 'object') ? scheme.presets : {}));
  const wbProfileIds = new Set(Object.keys((scheme.worldbook && scheme.worldbook.profiles) || {}));
  units.forEach((u, i) => {
    const sub = u && u.impl && u.impl.sub;
    if (!sub) return;
    if (sub.presetName && presetNames.size && !presetNames.has(sub.presetName)) warn(`units[${i}].impl.sub.presetName`, `提示词预设 ${sub.presetName} 不在 presets 中（运行时回退默认）`);
    if (sub.worldbookProfileId && sub.worldbookProfileId !== 'default' && wbProfileIds.size && !wbProfileIds.has(sub.worldbookProfileId)) warn(`units[${i}].impl.sub.worldbookProfileId`, `世界书方案 ${sub.worldbookProfileId} 不存在（运行时回退 default）`);
  });

  return { ok: errors.length === 0, errors, warnings };
}

