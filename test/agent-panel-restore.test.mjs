// 面板恢复工作区集成测试（node:test）—— 对应 config-assistant-workflow 任务 15.1。
// Validates: Requirements 8.4
//
// 复现「关面板 / 刷新后从 IndexedDB 恢复相位 / 产物 / 对话历史」：用注入的内存 IndexedDB shim
// 替代真实浏览器 IndexedDB，走 agent-chat.restoreWorkspace 的同一条链路——
//   store.list() → 过滤当前方案的可续工作区 → store.load(id) → engine.loadWorkspace(full)。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspaceStore } from '../src/store/workspace-store.js';
import { createWorkflowEngine } from '../src/agent/workflow.js';
import { reduceEvent, initialStreamState } from '../src/panel/conversation-stream.js';

// ── 轻量内存 IndexedDB shim（与 workspace-store.test.mjs 同款，仅实现用到的 open/put/get/getAll/delete）。──
function createMemoryIndexedDB() {
  const dbs = new Map();
  function makeRequest(executor) {
    const req = {};
    Promise.resolve().then(() => {
      try { req.result = executor(); if (typeof req.onsuccess === 'function') req.onsuccess({ target: req }); }
      catch (e) { req.error = e; if (typeof req.onerror === 'function') req.onerror({ target: req }); }
    });
    return req;
  }
  function makeDbHandle(dbEntry) {
    return {
      objectStoreNames: { contains: (n) => dbEntry.stores.has(n) },
      createObjectStore: (name, opts) => { dbEntry.stores.set(name, { keyPath: (opts && opts.keyPath) || null, data: new Map() }); return {}; },
      transaction: (storeName) => {
        const store = dbEntry.stores.get(storeName);
        const os = {
          put: (value) => makeRequest(() => { const key = store.keyPath ? value[store.keyPath] : undefined; store.data.set(String(key), structuredClone(value)); return key; }),
          get: (key) => makeRequest(() => { const v = store.data.get(String(key)); return v === undefined ? undefined : structuredClone(v); }),
          getAll: () => makeRequest(() => [...store.data.values()].map((v) => structuredClone(v))),
          delete: (key) => makeRequest(() => { store.data.delete(String(key)); return undefined; }),
        };
        return { objectStore: () => os };
      },
      close: () => {},
    };
  }
  return {
    open: (name, version) => {
      let dbEntry = dbs.get(name);
      const isNew = !dbEntry;
      if (isNew) { dbEntry = { stores: new Map(), version: version || 1 }; dbs.set(name, dbEntry); }
      const req = {};
      Promise.resolve().then(() => {
        req.result = makeDbHandle(dbEntry);
        if (isNew && typeof req.onupgradeneeded === 'function') req.onupgradeneeded({ target: req });
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      });
      return req;
    },
  };
}

// 复刻 agent-chat.restoreWorkspace 的恢复链路（脱离 DOM）：list → 过滤可续 + 当前方案 → load → loadWorkspace。
async function restoreLikePanel(store, engine, curSchemeId) {
  const list = await store.list();
  const candidates = list.filter((w) =>
    (w.status === 'paused' || w.status === 'active' || w.status === 'finished') && (!curSchemeId || w.schemeId === curSchemeId));
  if (!candidates.length) return null;
  candidates.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  const full = await store.load(candidates[0].id);
  if (!full) return null;
  engine.loadWorkspace(full);
  return engine.getState();
}

test('15.1 面板恢复：关面板 / 刷新后从内存 IndexedDB 恢复相位 / 产物 / 对话历史（需求 8.4）', async () => {
  const idb = createMemoryIndexedDB();

  // —— 会话进行到设计相位、已产出需求产物、对话流有若干条消息，落盘到 IndexedDB —— //
  const persisted = {
    id: 'ws_restore_1',
    schemeId: 's-current',
    mode: 'full',
    phase: 'design',
    status: 'paused',
    artifacts: {
      requirements: { kind: 'requirements', content: '# 需求\n追踪好感度', revision: 2, approved: true },
    },
    gates: { requirements: 'approved' },
    messages: [
      { id: 'm1', seq: 1, role: 'user', kind: 'narration', text: '帮我新增一个好感度单元' },
      { id: 'm2', seq: 2, role: 'assistant', kind: 'narration', text: '我先跟你确认几个点。' },
      { id: 'm3', seq: 3, role: 'system', kind: 'phase_banner', text: '已进入「design」相位。' },
      { id: 'm4', seq: 4, role: 'assistant', kind: 'question', text: '面板显示在哪？', options: [{ label: '侧边' }, { label: '正文后' }], allowFreeInput: true, answered: false },
    ],
    createdAt: 100,
    updatedAt: 200,
  };
  const saveStore = createWorkspaceStore({ indexedDB: idb, scriptId: 'testsid' });
  assert.equal(await saveStore.save(persisted), true);

  // 另一个方案的工作区（不应被当前方案恢复选中）+ 一个已终结的（applied，不可续）。
  await saveStore.save({ id: 'ws_other', schemeId: 's-other', mode: 'full', phase: 'clarify', status: 'paused', updatedAt: 999 });
  await saveStore.save({ id: 'ws_done', schemeId: 's-current', mode: 'lite', phase: 'execute', status: 'applied', updatedAt: 1000 });

  // —— 模拟重开面板：新建 store（同一底层 shim）+ 新建引擎，走恢复链路 —— //
  const reopenStore = createWorkspaceStore({ indexedDB: idb, scriptId: 'testsid' });
  const engine = createWorkflowEngine({ reduceEvent, initialStreamState, store: reopenStore });

  const restored = await restoreLikePanel(reopenStore, engine, 's-current');

  assert.ok(restored, '应恢复出一个工作区');
  // 只应选中当前方案的可续工作区，不选别的方案 / 已终结的。
  assert.equal(restored.id, 'ws_restore_1', '应恢复当前方案的可续工作区');
  assert.equal(restored.schemeId, 's-current');
  // 相位恢复。
  assert.equal(restored.phase, 'design', '相位应恢复为 design');
  assert.equal(restored.status, 'paused');
  // 产物恢复（需求文档已批准）。
  assert.equal(restored.artifacts.requirements.content, '# 需求\n追踪好感度');
  assert.equal(restored.artifacts.requirements.approved, true);
  assert.equal(restored.gates.requirements, 'approved');
  // 对话历史恢复（追加式、顺序保持）。
  assert.equal(restored.messages.length, 4);
  assert.equal(restored.messages[0].text, '帮我新增一个好感度单元');
  assert.equal(restored.messages[3].kind, 'question');
  assert.deepEqual(restored.messages[3].options.map((o) => o.label), ['侧边', '正文后']);
});

test('15.1 面板恢复：无可续工作区时返回空（不误恢复已终结 / 他方案）', async () => {
  const idb = createMemoryIndexedDB();
  const store = createWorkspaceStore({ indexedDB: idb, scriptId: 'testsid' });
  await store.save({ id: 'a', schemeId: 's-current', mode: 'lite', phase: 'execute', status: 'discarded', updatedAt: 5 });
  await store.save({ id: 'b', schemeId: 's-other', mode: 'full', phase: 'clarify', status: 'paused', updatedAt: 9 });

  const engine = createWorkflowEngine({ reduceEvent, initialStreamState, store });
  const restored = await restoreLikePanel(store, engine, 's-current');
  assert.equal(restored, null, '当前方案无可续工作区时不应恢复');
});
