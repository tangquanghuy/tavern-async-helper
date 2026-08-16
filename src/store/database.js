// store/database.js —— Tier 2 关系型数据库纯函数模型（无 IO、无 DOM，可在 node 下直接属性测试）。
//
// 设计见 unit-field-store/design.md §Data Models / §Components。要点：
//  - 数据库 = 若干表；表 = 列定义(name+type) + 主键列 + 按主键索引的行。
//  - 全部纯函数、不可变风格：每个写操作返回「新数据库文档」，不就地改入参。
//  - 引擎对字段名/语义零认知：表名 / 列名 / 主键全部来自调用方（输出映射），本模块只搬运。
//  - 持久化（序列化进永不激活世界书条目）由 db-persistence.js 负责，本模块不接触 IO。

const COLUMN_TYPES = ['string', 'number', 'boolean', 'array', 'object'];
const FALLBACK_PK = '__pk__';

function cloneSafe(obj) {
  try { return structuredClone(obj); } catch (_) { return JSON.parse(JSON.stringify(obj)); }
}

// 无原型索引对象：用作"按名索引"的表集合 / 行集合，使 '__proto__'、'constructor' 等键
// 作为普通键安全存取（杜绝原型污染、避免 rows['__proto__']=... 改写原型导致行丢失）。
function emptyIndex() { return Object.create(null); }

function normType(type) {
  return COLUMN_TYPES.includes(type) ? type : 'string';
}

function inferType(value) {
  if (Array.isArray(value)) return 'array';
  if (value && typeof value === 'object') return 'object';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  return 'string';
}

// 空库。
function createDatabase() {
  return { version: 1, tables: emptyIndex() };
}

// 把任意输入规整为合法数据库文档（损坏/缺字段一律降级为安全结构）。
function normalizeDatabase(db) {
  const out = createDatabase();
  if (!db || typeof db !== 'object') return out;
  out.version = Number.isFinite(Number(db.version)) ? Number(db.version) : 1;
  const isolationChatId = String(db.isolationChatId || '').trim();
  if (isolationChatId && isolationChatId !== 'null' && isolationChatId !== 'undefined') {
    out.isolationChatId = isolationChatId;
  }
  const tipKey = String(db.tipKey || '').trim();
  if (tipKey) out.tipKey = tipKey;
  const contentHash = String(db.contentHash || '').trim();
  if (contentHash) out.contentHash = contentHash;
  const tables = db.tables && typeof db.tables === 'object' ? db.tables : {};
  for (const name of Object.keys(tables)) {
    const t = tables[name] || {};
    const cols = (Array.isArray(t.columns) ? t.columns : [])
      .filter(c => c && String(c.name || '').trim())
      .map(c => ({ name: String(c.name).trim(), type: normType(c.type) }));
    if (!cols.length) cols.push({ name: FALLBACK_PK, type: 'string' });
    const pk = t.primaryKey && cols.find(c => c.name === t.primaryKey) ? t.primaryKey : cols[0].name;
    const rowsIn = t.rows && typeof t.rows === 'object' ? t.rows : {};
    const rows = emptyIndex();
    for (const key of Object.keys(rowsIn)) {
      const r = rowsIn[key];
      if (r && typeof r === 'object' && !Array.isArray(r)) rows[String(key)] = cloneSafe(r);
    }
    out.tables[String(name)] = { name: String(name), primaryKey: pk, columns: cols, rows };
  }
  return out;
}

// 列出表名。
function listTables(db) {
  const d = db && db.tables && typeof db.tables === 'object' ? db.tables : {};
  return Object.keys(d);
}

// 新建/调整表 schema。表已存在则保留其行、只改列与主键（供 defineTable 微调）。
function createTable(db, { name, columns = [], primaryKey } = {}) {
  const next = normalizeDatabase(db);
  const nm = String(name || '').trim();
  if (!nm) return next;
  const cols = (Array.isArray(columns) ? columns : [])
    .filter(c => c && String(c.name || '').trim())
    .map(c => ({ name: String(c.name).trim(), type: normType(c.type) }));
  if (!cols.length) cols.push({ name: FALLBACK_PK, type: 'string' });
  const pk = primaryKey && cols.find(c => c.name === primaryKey) ? primaryKey : cols[0].name;
  const prev = next.tables[nm];
  next.tables[nm] = { name: nm, primaryKey: pk, columns: cols, rows: prev && prev.rows ? prev.rows : emptyIndex() };
  return next;
}

// 按方案声明的表定义建表/补列。已有表保留行；缺表才新建；已有行时不改主键。
function applyTableDefinitions(db, tables) {
  let next = normalizeDatabase(db);
  const list = Array.isArray(tables) ? tables : [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const name = String(raw.name || '').trim();
    if (!name) continue;
    const columns = (Array.isArray(raw.columns) ? raw.columns : [])
      .filter(c => c && String(c.name || '').trim())
      .map(c => ({ name: String(c.name).trim(), type: normType(c.type) }));
    const primaryKey = String(raw.primaryKey || '').trim();
    if (!next.tables[name]) {
      next = createTable(next, { name, columns, primaryKey });
      continue;
    }
    const table = next.tables[name];
    for (const col of columns) {
      if (!table.columns.find(c => c.name === col.name)) table.columns.push(col);
    }
    const empty = !table.rows || !Object.keys(table.rows).length;
    if (empty && primaryKey && table.columns.find(c => c.name === primaryKey)) {
      table.primaryKey = primaryKey;
    }
  }
  return next;
}

function databaseSchemaFingerprint(db) {
  const d = normalizeDatabase(db);
  return listTables(d).sort().map(name => {
    const t = d.tables[name];
    const cols = (t.columns || []).map(c => `${c.name}:${c.type}`).join(',');
    return `${name}|${t.primaryKey}|${cols}`;
  }).join(';');
}

// 以单元返回字段（getUnitReturnFields 输出）为蓝本预填初始列；表已存在则原样返回（不覆盖）。
function ensureTableFromFields(db, name, returnFields) {
  const next = normalizeDatabase(db);
  const nm = String(name || '').trim();
  if (!nm || next.tables[nm]) return next;
  const fields = Array.isArray(returnFields) ? returnFields.filter(f => f && String(f.key || '').trim()) : [];
  const columns = fields.map(f => ({ name: String(f.key).trim(), type: normType(f.type) }));
  return createTable(next, { name: nm, columns });
}

// 写策略：overwrite 用新值替换；append 在旧值基础上追加（数组拼接 / 字符串换行接 / 标量装箱）。
// 未指定策略按 overwrite（Req 6.4）。overwrite 幂等：连写同一值 ≡ 写一次（Req 6.5）。
function applyStrategy(oldVal, newVal, strategy) {
  if (strategy !== 'append') return newVal; // overwrite（默认）
  if (oldVal === undefined || oldVal === null || oldVal === '') return newVal;
  if (Array.isArray(oldVal) || Array.isArray(newVal)) {
    const a = Array.isArray(oldVal) ? oldVal.slice() : [oldVal];
    const b = Array.isArray(newVal) ? newVal : [newVal];
    return a.concat(b);
  }
  if (typeof oldVal === 'string' || typeof newVal === 'string') {
    return String(oldVal) + '\n' + String(newVal);
  }
  return [oldVal, newVal];
}

// 只读查询：返回行数组（可选 where 等值过滤，宽松字符串比较）。表/无命中返回 []。
function selectRows(db, tableName, { where } = {}) {
  const t = db && db.tables && db.tables[String(tableName || '').trim()];
  if (!t || !t.rows) return [];
  let rows = Object.keys(t.rows).map(k => cloneSafe(t.rows[k]));
  if (where && typeof where === 'object') {
    rows = rows.filter(r => Object.keys(where).every(col => {
      const actual = r[col];
      const want = where[col];
      const a = Array.isArray(actual) ? actual.join('、') : String(actual == null ? '' : actual);
      return a === String(want == null ? '' : want);
    }));
  }
  return rows;
}

// 按主键取行；表/行不存在返回 undefined。
function getRow(db, tableName, primaryKey) {
  const t = db && db.tables && db.tables[String(tableName || '').trim()];
  if (!t || !t.rows) return undefined;
  const row = t.rows[String(primaryKey)];
  return row ? cloneSafe(row) : undefined;
}

// 按主键写行：不存在则插入、存在则按策略逐列合并（主键列恒为该键，不被策略改写）。
// 返回新数据库文档；表不存在则以 values 的键为列、首列为主键自动建表。
function writeRow(db, tableName, primaryKey, values, strategy = 'overwrite') {
  const next = normalizeDatabase(db);
  const nm = String(tableName || '').trim();
  if (!nm) return next;
  const vals = values && typeof values === 'object' && !Array.isArray(values) ? values : {};
  if (!next.tables[nm]) {
    const columns = Object.keys(vals).map(k => ({ name: k, type: inferType(vals[k]) }));
    next.tables[nm] = createTable(next, { name: nm, columns }).tables[nm];
  }
  const table = next.tables[nm];
  const pkCol = table.primaryKey;
  const pkValue = String(primaryKey);
  // 补齐列定义：values 里出现的新列追加进 schema（引擎零认知，列由数据驱动）。
  for (const col of Object.keys(vals)) {
    if (!table.columns.find(c => c.name === col)) table.columns.push({ name: col, type: inferType(vals[col]) });
  }
  const prev = table.rows[pkValue];
  const row = prev && typeof prev === 'object' ? cloneSafe(prev) : {};
  for (const col of Object.keys(vals)) {
    if (col === '__proto__') continue; // 列名 '__proto__' 跳过（避免行对象原型污染；表/行索引已用无原型对象）
    row[col] = applyStrategy(prev ? prev[col] : undefined, vals[col], strategy);
  }
  row[pkCol] = pkValue; // 主键列恒等于行键，永不被策略合并
  table.rows[pkValue] = row;
  return next;
}

// 按主键删除行；表/行不存在则无操作。返回新数据库文档。
function deleteRow(db, tableName, primaryKey) {
  const next = normalizeDatabase(db);
  const t = next.tables[String(tableName || '').trim()];
  if (t && t.rows) delete t.rows[String(primaryKey)];
  return next;
}

// 序列化 / 反序列化（持久化层用）。反序列化损坏 JSON 降级为空库。
function serializeDatabase(db) {
  return JSON.stringify(normalizeDatabase(db));
}

function deserializeDatabase(json) {
  if (!json || typeof json !== 'string') return createDatabase();
  try { return normalizeDatabase(JSON.parse(json)); }
  catch (_) { return createDatabase(); }
}

function coerceDatabase(value) {
  if (value == null) return createDatabase();
  if (typeof value === 'string') return deserializeDatabase(value);
  if (typeof value === 'object' && !Array.isArray(value)) return normalizeDatabase(value);
  return createDatabase();
}

function pickTables(db, names) {
  const src = normalizeDatabase(db);
  const next = createDatabase();
  const want = new Set((Array.isArray(names) ? names : []).map(name => String(name || '').trim()).filter(Boolean));
  for (const name of listTables(src)) {
    if (want.has(name)) next.tables[name] = src.tables[name];
  }
  return next;
}

function omitTables(db, names) {
  const src = normalizeDatabase(db);
  const skip = new Set((Array.isArray(names) ? names : []).map(name => String(name || '').trim()).filter(Boolean));
  const next = createDatabase();
  for (const name of listTables(src)) {
    if (!skip.has(name)) next.tables[name] = src.tables[name];
  }
  return next;
}

function mergeDatabases(base, overlay) {
  const next = normalizeDatabase(base);
  const extra = normalizeDatabase(overlay);
  for (const name of listTables(extra)) next.tables[name] = extra.tables[name];
  return next;
}

function databaseHasTables(db) {
  return listTables(db).length > 0;
}

function databaseHasRows(db) {
  const src = db && db.tables && typeof db.tables === 'object' ? db.tables : {};
  for (const name of Object.keys(src)) {
    const rows = src[name] && src[name].rows;
    if (rows && typeof rows === 'object' && Object.keys(rows).length) return true;
  }
  return false;
}

export {
  COLUMN_TYPES,
  createDatabase,
  normalizeDatabase,
  listTables,
  createTable,
  applyTableDefinitions,
  databaseSchemaFingerprint,
  ensureTableFromFields,
  applyStrategy,
  selectRows,
  getRow,
  writeRow,
  deleteRow,
  serializeDatabase,
  deserializeDatabase,
  coerceDatabase,
  pickTables,
  omitTables,
  mergeDatabases,
  databaseHasTables,
  databaseHasRows,
};
