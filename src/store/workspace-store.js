// store/workspace-store.js —— spec 工作区的独立 IndexedDB 持久化容器。
//
// 设计见 config-assistant-workflow/design.md §WorkspaceStore / §数据模型。要点：
//  - 与 Tier 2 库所用的「永不激活世界书条目」（db-persistence.js）物理隔离：本模块
//    绝不 import / 调用 worldbook-gateway 或 db-persistence，绝不写任何世界书条目，
//    只碰自己独立开设的 IndexedDB 库 `${SCRIPT_ID}_specws`（需求 8.2 / Property 15）。
//  - 核心序列化 / 反序列化抽成纯函数 serializeWorkspace / deserializeWorkspace，单独可测；
//    deserialize 对损坏输入（非法 JSON / 缺键 / 非对象）一律降级为空工作区，绝不抛
//    （需求 8.6）。显式按已知字段构造输出，天然杜绝原型污染（借鉴 unit-field-store 的
//    __proto__ 行键 bug 教训）。
//  - createWorkspaceStore(deps) 只做键值存取（put/get/getAll/delete），不含业务逻辑；
//    indexedDB 与 scriptId 均可注入（deps.indexedDB / deps.scriptId），便于 node 测试
//    用内存 shim 替代真实浏览器 IndexedDB。
import { log } from '../core/state.js';
import { SCRIPT_ID } from '../core/env.js';

// 对象存储名（keyPath: 'id'）。
const STORE_NAME = 'workspaces';

// ── 合法枚举集合（损坏 / 越界值一律回退到各自默认）──
const MODES = ['lite', 'full'];
const PHASES = ['clarify', 'design', 'tasks', 'execute'];
const STATUSES = ['active', 'paused', 'finished', 'applied', 'discarded'];
const ARTIFACT_KEYS = ['requirements', 'design', 'tasks'];
const GATE_STATES = ['pending', 'approved'];
const MSG_ROLES = ['user', 'assistant', 'system'];
const MSG_KINDS = ['narration', 'summary', 'artifact', 'diff', 'phase_banner', 'question'];

// ── 基础强制转换（防御式，绝不抛）──
function asStr(v, fallback = '') { return typeof v === 'string' ? v : fallback; }
function asNum(v, fallback = 0) { const n = Number(v); return Number.isFinite(n) ? n : fallback; }
function asEnum(v, allowed, fallback) { return allowed.includes(v) ? v : fallback; }
function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

// JSON 安全深拷贝（用于 steps 等内部结构化数据的原样搬运；不引入原型污染）。
function cloneSafe(obj) {
  try { return structuredClone(obj); }
  catch (_) { try { return JSON.parse(JSON.stringify(obj)); } catch (__) { return null; } }
}

// 空工作区（损坏 / 缺失时的降级目标）。全字段均为可 structuredClone 的纯值。
function emptyWorkspace() {
  return {
    id: '',
    schemeId: '',
    mode: 'full',
    phase: 'clarify',
    status: 'active',
    artifacts: {},
    gates: {},
    messages: [],
    createdAt: 0,
    updatedAt: 0,
  };
}

const TASK_STATUSES = ['pending', 'in_progress', 'done'];

function normalizeArtifactItem(raw, index, kind) {
  if (!isPlainObject(raw)) return null;
  const id = asStr(raw.id) || (kind === 'tasks' ? `T${index + 1}` : `REQ-${index + 1}`);
  const title = asStr(raw.title);
  if (!id && !title) return null;
  const item = { id, title: title || id };
  if (kind === 'requirements') {
    item.acceptance = Array.isArray(raw.acceptance)
      ? raw.acceptance.map((line) => asStr(line)).filter(Boolean)
      : [];
  }
  if (kind === 'tasks') {
    item.status = TASK_STATUSES.includes(raw.status) ? raw.status : 'pending';
    if (typeof raw.tool === 'string' && raw.tool.trim()) item.tool = raw.tool.trim();
  }
  return item;
}

// 规整单条相位产物（SpecArtifact）。
function normalizeArtifact(a, key) {
  if (!isPlainObject(a)) return null;
  const out = {
    kind: asEnum(a.kind, ARTIFACT_KEYS, key),
    content: asStr(a.content),
    revision: asNum(a.revision, 0),
    approved: a.approved === true,
  };
  if (Array.isArray(a.items)) {
    const items = a.items.map((item, i) => normalizeArtifactItem(item, i, key)).filter(Boolean);
    if (items.length) out.items = items;
  }
  return out;
}

// 规整 artifacts 容器：仅纳入 requirements / design / tasks 三个已知键（显式取键 => 防原型污染）。
function normalizeArtifacts(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const key of ARTIFACT_KEYS) {
    const art = normalizeArtifact(raw[key], key);
    if (art) out[key] = art;
  }
  return out;
}

// 规整 gates 容器：仅纳入三个已知键，值域 pending|approved。
function normalizeGates(raw) {
  const out = {};
  if (!isPlainObject(raw)) return out;
  for (const key of ARTIFACT_KEYS) {
    const v = raw[key];
    if (GATE_STATES.includes(v)) out[key] = v;
  }
  return out;
}

// 规整选项卡片的单个选项。
function keptOptionAction(action) {
  const a = String(action || '');
  if (a === 'upgrade_to_full' || a === 'cancel_risk') return a;
  if (/^confirm_risk:[A-Za-z0-9_.=:-]+$/.test(a)) return a;
  return '';
}

function normalizeOption(o) {
  const opt = { label: asStr(o && o.label) };
  if (o && typeof o.description === 'string') opt.description = o.description;
  const action = keptOptionAction(o && o.action);
  if (action) opt.action = action;
  return opt;
}

// 规整一条对话流消息（追加式、永不覆盖的记录）。按已知字段显式构造 => 天然防原型污染。
function normalizeMessage(m) {
  if (!isPlainObject(m)) return null;
  const kind = asEnum(m.kind, MSG_KINDS, 'narration');
  const out = {
    id: asStr(m.id),
    seq: asNum(m.seq, 0),
    role: asEnum(m.role, MSG_ROLES, 'assistant'),
    kind,
    text: asStr(m.text),
  };
  if (typeof m.runId === 'string') out.runId = m.runId;
  if (Array.isArray(m.steps)) out.steps = cloneSafe(m.steps) || [];
  // 提问工具选项卡片专属字段（kind === 'question'）。
  if (kind === 'question') {
    out.options = Array.isArray(m.options) ? m.options.map(normalizeOption) : [];
    out.allowFreeInput = m.allowFreeInput !== false; // 默认允许自由输入
    out.answered = m.answered === true;
  }
  return out;
}

// 把任意输入规整为合法 SpecWorkspace；损坏 / 缺键 / 非对象 → 空工作区（需求 8.6）。
function normalizeWorkspace(raw) {
  if (!isPlainObject(raw)) return emptyWorkspace();
  const ws = emptyWorkspace();
  ws.id = asStr(raw.id);
  ws.schemeId = asStr(raw.schemeId);
  ws.mode = asEnum(raw.mode, MODES, 'full');
  ws.phase = asEnum(raw.phase, PHASES, 'clarify');
  ws.status = asEnum(raw.status, STATUSES, 'active');
  ws.artifacts = normalizeArtifacts(raw.artifacts);
  ws.gates = normalizeGates(raw.gates);
  ws.messages = Array.isArray(raw.messages)
    ? raw.messages.map(normalizeMessage).filter(Boolean)
    : [];
  ws.createdAt = asNum(raw.createdAt, 0);
  ws.updatedAt = asNum(raw.updatedAt, 0);
  if (isPlainObject(raw.draft)) {
    const draft = cloneSafe(raw.draft);
    if (draft) ws.draft = draft;
  }
  if (isPlainObject(raw.draftDb)) {
    const draftDb = cloneSafe(raw.draftDb);
    if (draftDb) ws.draftDb = draftDb;
  }
  if (typeof raw.backupSchemeId === 'string' && raw.backupSchemeId) ws.backupSchemeId = raw.backupSchemeId;
  if (typeof raw.backupSchemeName === 'string' && raw.backupSchemeName) ws.backupSchemeName = raw.backupSchemeName;
  if (Array.isArray(raw.confirmedRisks)) {
    const risks = raw.confirmedRisks.map((k) => asStr(k)).filter(Boolean);
    if (risks.length) ws.confirmedRisks = risks;
  }
  if (isPlainObject(raw.pendingRiskWrite)) {
    const pending = cloneSafe(raw.pendingRiskWrite);
    if (pending && pending.key && pending.tool) ws.pendingRiskWrite = pending;
  }
  return ws;
}

/**
 * 序列化工作区为可存入 IndexedDB 的规整记录（含 keyPath 'id' 的纯 JSON 对象）。
 * 纯函数，无副作用。输出全字段均可 structuredClone。
 * @param {object} workspace
 * @returns {object} 规整后的工作区记录
 */
function serializeWorkspace(workspace) {
  return normalizeWorkspace(workspace);
}

/**
 * 反序列化：接受 IndexedDB 读出的对象或 JSON 字符串，规整为合法工作区。
 * 对损坏输入（非法 JSON / 缺键 / 非对象）一律降级为空工作区，绝不抛（需求 8.6）。
 * @param {object|string} raw
 * @returns {object} 合法 SpecWorkspace（损坏时为空工作区）
 */
function deserializeWorkspace(raw) {
  if (typeof raw === 'string') {
    try { return normalizeWorkspace(JSON.parse(raw)); }
    catch (_) { return emptyWorkspace(); }
  }
  return normalizeWorkspace(raw);
}

// 从规整工作区提取「续跑选择用」的轻量摘要（不含对话历史 / 产物正文）。
function summarizeWorkspace(ws) {
  return {
    id: ws.id,
    schemeId: ws.schemeId,
    mode: ws.mode,
    phase: ws.phase,
    status: ws.status,
    createdAt: ws.createdAt,
    updatedAt: ws.updatedAt,
  };
}

/**
 * 创建 spec 工作区存储（独立 IndexedDB 库，与世界书 / Tier2 库物理隔离）。
 * 副作用（IndexedDB）经 deps 注入，node 测试可用内存 shim 替代。
 * @param {object} [deps]
 * @param {IDBFactory} [deps.indexedDB] 可注入的 IndexedDB 工厂（默认取全局）
 * @param {string} [deps.scriptId] 库名前缀（默认取 env 的 SCRIPT_ID）
 * @returns {{ save:Function, load:Function, list:Function, remove:Function, dbName:string }}
 */
function createWorkspaceStore(deps = {}) {
  const scriptId = typeof deps.scriptId === 'string' && deps.scriptId ? deps.scriptId : SCRIPT_ID;
  const dbName = `${scriptId}_specws`;
  const idbFactory = deps.indexedDB || (typeof indexedDB !== 'undefined' ? indexedDB : null);

  // 打开（并按需初始化）本模块专属的独立库。绝不触及世界书 / 其它库。
  function openDb() {
    return new Promise((resolve, reject) => {
      if (!idbFactory) { reject(new Error('IndexedDB 不可用')); return; }
      let req;
      try { req = idbFactory.open(dbName, 1); }
      catch (e) { reject(e); return; }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('打开 IndexedDB 失败'));
    });
  }

  // 把一个 IDBRequest 包成 Promise。
  function reqToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('IndexedDB 请求失败'));
    });
  }

  function objectStore(db, mode) {
    return db.transaction(STORE_NAME, mode).objectStore(STORE_NAME);
  }

  function closeDb(db) { try { if (db && typeof db.close === 'function') db.close(); } catch (_) {} }

  return {
    dbName,

    // 落盘：序列化前规整快照，按 id upsert（put）。缺 id 拒绝。返回是否成功。
    async save(workspace) {
      const record = serializeWorkspace(workspace);
      if (!record.id) { log.warn('[workspace-store] 工作区缺少 id，save 跳过'); return false; }
      let db = null;
      try {
        db = await openDb();
        await reqToPromise(objectStore(db, 'readwrite').put(record));
        return true;
      } catch (e) {
        log.warn(`[workspace-store] 保存工作区失败 (${record.id})：`, e);
        return false;
      } finally { closeDb(db); }
    },

    // 读取：缺失 → null；记录损坏 → deserializeWorkspace 降级为空工作区（需求 8.6）；
    // 读失败（打开 / 事务异常）→ null + 告警，不抛、不中断面板。
    async load(id) {
      const key = asStr(id) || String(id == null ? '' : id);
      if (!key) return null;
      let db = null;
      try {
        db = await openDb();
        const raw = await reqToPromise(objectStore(db, 'readonly').get(key));
        if (raw == null) return null;
        return deserializeWorkspace(raw);
      } catch (e) {
        log.warn(`[workspace-store] 装载工作区失败 (${key})，降级为空：`, e);
        return null;
      } finally { closeDb(db); }
    },

    // 列出所有工作区摘要（续跑选择用）。读失败 → []。
    async list() {
      let db = null;
      try {
        db = await openDb();
        const all = await reqToPromise(objectStore(db, 'readonly').getAll());
        return (Array.isArray(all) ? all : []).map(r => summarizeWorkspace(deserializeWorkspace(r)));
      } catch (e) {
        log.warn('[workspace-store] 列举工作区失败：', e);
        return [];
      } finally { closeDb(db); }
    },

    // 显式移除某工作区（需求 8.7）。返回是否成功。
    async remove(id) {
      const key = asStr(id) || String(id == null ? '' : id);
      if (!key) return false;
      let db = null;
      try {
        db = await openDb();
        await reqToPromise(objectStore(db, 'readwrite').delete(key));
        return true;
      } catch (e) {
        log.warn(`[workspace-store] 移除工作区失败 (${key})：`, e);
        return false;
      } finally { closeDb(db); }
    },
  };
}

export {
  STORE_NAME,
  emptyWorkspace,
  normalizeWorkspace,
  serializeWorkspace,
  deserializeWorkspace,
  summarizeWorkspace,
  createWorkspaceStore,
};
