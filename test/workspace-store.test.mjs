// workspace-store 属性测试 + 边界单元测试（node:test + fast-check）。
// 对应 config-assistant-workflow design.md 的 Property 14 / 15 / 16 与需求 8.6 边界，
// 每条正确性属性由单独一条 fast-check 测试实现，≥100 次迭代。
//
// node 环境无真实浏览器 IndexedDB，故自建轻量内存 IndexedDB shim 注入替代（不新增依赖）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { SCRIPT_ID } from '../src/core/env.js';
import {
  serializeWorkspace,
  deserializeWorkspace,
  emptyWorkspace,
  createWorkspaceStore,
} from '../src/store/workspace-store.js';

const RUNS = 100;

// =====================================================================
// 轻量内存 IndexedDB shim（仅实现本模块用到的 open / put / get / getAll / delete）。
// 忠实点：异步回调经 microtask 调度（在 onsuccess 等处理器挂上之后再触发）；
//         put/get/getAll 经 structuredClone 存取以模拟结构化克隆语义。
// 观测点：openedNames 记录被 open 的库名，供隔离属性（Property 15）断言。
// =====================================================================
function createMemoryIndexedDB() {
  const dbs = new Map(); // dbName -> { stores: Map<name, {keyPath, data:Map}> }
  const openedNames = [];

  function makeRequest(executor) {
    const req = {};
    Promise.resolve().then(() => {
      try {
        req.result = executor();
        if (typeof req.onsuccess === 'function') req.onsuccess({ target: req });
      } catch (e) {
        req.error = e;
        if (typeof req.onerror === 'function') req.onerror({ target: req });
      }
    });
    return req;
  }

  function makeDbHandle(dbEntry) {
    return {
      objectStoreNames: { contains: (n) => dbEntry.stores.has(n) },
      createObjectStore: (name, opts) => {
        dbEntry.stores.set(name, { keyPath: (opts && opts.keyPath) || null, data: new Map() });
        return {};
      },
      transaction: (storeName) => {
        const store = dbEntry.stores.get(storeName);
        const os = {
          put: (value) => makeRequest(() => {
            const key = store.keyPath ? value[store.keyPath] : undefined;
            store.data.set(String(key), structuredClone(value));
            return key;
          }),
          get: (key) => makeRequest(() => {
            const v = store.data.get(String(key));
            return v === undefined ? undefined : structuredClone(v);
          }),
          getAll: () => makeRequest(() => [...store.data.values()].map((v) => structuredClone(v))),
          delete: (key) => makeRequest(() => { store.data.delete(String(key)); return undefined; }),
        };
        return { objectStore: () => os };
      },
      close: () => {},
    };
  }

  return {
    openedNames,
    open: (name, version) => {
      openedNames.push(name);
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

// ── 生成器：产出「已规整」的合法 SpecWorkspace（其形状与 normalizeWorkspace 输出一致），
// 使往返断言可用 deepStrictEqual 判定「等价」。──
const idArb = fc.string({ minLength: 1, maxLength: 10 }).map((s) => 'ws_' + s.replace(/\s/g, '_'));
const modeArb = fc.constantFrom('lite', 'full');
const phaseArb = fc.constantFrom('clarify', 'design', 'tasks', 'execute');
const statusArb = fc.constantFrom('active', 'paused', 'finished', 'applied', 'discarded');
const gateArb = fc.constantFrom('pending', 'approved');
const roleArb = fc.constantFrom('user', 'assistant', 'system');

function artifactArb(kind) {
  return fc.record({
    kind: fc.constant(kind),
    content: fc.string(),
    revision: fc.nat(20),
    approved: fc.boolean(),
  });
}

// artifacts / gates：仅可能含 requirements/design/tasks 三个已知键（与 normalize 一致）。
const artifactsArb = fc.record(
  { requirements: artifactArb('requirements'), design: artifactArb('design'), tasks: artifactArb('tasks') },
  { requiredKeys: [] },
);
const gatesArb = fc.record(
  { requirements: gateArb, design: gateArb, tasks: gateArb },
  { requiredKeys: [] },
);

const optionArb = fc.record(
  { label: fc.string(), description: fc.string(), action: fc.constant('upgrade_to_full') },
  { requiredKeys: ['label'] },
);

// 普通（非提问）消息：不含 options/allowFreeInput/answered。
const plainMessageArb = fc.record(
  {
    id: fc.string({ maxLength: 8 }),
    seq: fc.nat(1000),
    role: roleArb,
    kind: fc.constantFrom('narration', 'summary', 'artifact', 'diff', 'phase_banner'),
    text: fc.string(),
  },
);

// 提问消息：kind === 'question'，恒含 options/allowFreeInput/answered（与 normalize 输出一致）。
const questionMessageArb = fc.record({
  id: fc.string({ maxLength: 8 }),
  seq: fc.nat(1000),
  role: roleArb,
  kind: fc.constant('question'),
  text: fc.string(),
  options: fc.array(optionArb, { maxLength: 4 }),
  allowFreeInput: fc.boolean(),
  answered: fc.boolean(),
});

const messageArb = fc.oneof(plainMessageArb, questionMessageArb);

const workspaceArb = fc.record({
  id: idArb,
  schemeId: fc.string({ maxLength: 10 }),
  mode: modeArb,
  phase: phaseArb,
  status: statusArb,
  artifacts: artifactsArb,
  gates: gatesArb,
  messages: fc.array(messageArb, { maxLength: 6 }),
  createdAt: fc.nat(),
  updatedAt: fc.nat(),
});

// =====================================================================
// Feature: config-assistant-workflow, Property 14: 工作区往返一致（重中之重）
// Validates: Requirements 8.1, 8.4, 8.5
//   (a) deserializeWorkspace(serializeWorkspace(w)) ≡ w（纯函数往返）；
//   (b) save(w) 后 load(w.id) ≡ w（经 IndexedDB 存储往返）。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 14: 工作区往返一致', async () => {
  // 等价 = 结构化克隆等价（IndexedDB 落盘本就经结构化克隆；且 fast-check 生成的 record
  // 为 null 原型对象，structuredClone 会归一其原型，与 normalize 输出的普通对象一致）。
  const canon = (w) => structuredClone(w);

  // (a) 纯函数序列化 / 反序列化往返。
  fc.assert(
    fc.property(workspaceArb, (w) => {
      const round = deserializeWorkspace(serializeWorkspace(w));
      assert.deepStrictEqual(round, canon(w));
    }),
    { numRuns: RUNS },
  );

  // (b) 经注入的内存 IndexedDB 存储往返。
  await fc.assert(
    fc.asyncProperty(workspaceArb, async (w) => {
      const store = createWorkspaceStore({ indexedDB: createMemoryIndexedDB() });
      const saved = await store.save(w);
      assert.equal(saved, true);
      const loaded = await store.load(w.id);
      assert.deepStrictEqual(loaded, canon(w));
    }),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 15: 工作区存储与世界书隔离
// Validates: Requirements 8.2
//   保存操作只作用于独立库 `${SCRIPT_ID}_specws`，绝不触及任何其它库 / 世界书网关。
//   以 spy indexedDB 断言：所有被 open 的库名都等于该独立库名；且全程未安装 / 调用
//   TavernHelper（世界书网关的宿主入口）。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 15: 工作区存储与世界书隔离', async () => {
  const expectedDbName = `${SCRIPT_ID}_specws`;
  // 安装一个「一旦被碰就失败」的 TavernHelper 哨兵，证明存储从不经世界书网关落盘。
  let worldbookTouched = false;
  const sentinel = new Proxy({}, { get() { worldbookTouched = true; return () => { worldbookTouched = true; }; } });
  globalThis.window = globalThis.window || {};
  const prevWin = globalThis.window.TavernHelper;
  const prevGlobal = globalThis.TavernHelper;
  globalThis.window.TavernHelper = sentinel;
  globalThis.TavernHelper = sentinel;

  try {
    await fc.assert(
      fc.asyncProperty(workspaceArb, async (w) => {
        const idb = createMemoryIndexedDB();
        const store = createWorkspaceStore({ indexedDB: idb });
        await store.save(w);
        await store.load(w.id);
        await store.list();
        await store.remove(w.id);
        // 所有 open 过的库名都必须是该独立库；一个都不能是别的库。
        assert.ok(idb.openedNames.length > 0, '应至少开过一次库');
        for (const name of idb.openedNames) {
          assert.equal(name, expectedDbName, `只应操作独立库 ${expectedDbName}，实际开了 ${name}`);
        }
        assert.equal(store.dbName, expectedDbName);
        assert.equal(worldbookTouched, false, '存储绝不应调用世界书网关（TavernHelper）');
      }),
      { numRuns: RUNS },
    );
  } finally {
    if (prevWin === undefined) delete globalThis.window.TavernHelper; else globalThis.window.TavernHelper = prevWin;
    if (prevGlobal === undefined) delete globalThis.TavernHelper; else globalThis.TavernHelper = prevGlobal;
  }
});

// =====================================================================
// Feature: config-assistant-workflow, Property 16: 显式清除移除工作区
// Validates: Requirements 8.7
//   对任意已保存的工作区，remove(id) 后 load(id) SHALL 返回 null。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 16: 显式清除移除工作区', async () => {
  await fc.assert(
    fc.asyncProperty(workspaceArb, async (w) => {
      const store = createWorkspaceStore({ indexedDB: createMemoryIndexedDB() });
      await store.save(w);
      // 保存后确应能读到。
      assert.notEqual(await store.load(w.id), null);
      const removed = await store.remove(w.id);
      assert.equal(removed, true);
      // 移除后读取返回 null。
      assert.equal(await store.load(w.id), null);
    }),
    { numRuns: RUNS },
  );
});

// =====================================================================
// 需求 8.6 边界：损坏数据降级为空工作区、不抛、防原型污染。
// （单元 / 边界测试，不与上面属性测试重复覆盖。）
// =====================================================================
test('deserializeWorkspace 对损坏 JSON / 缺键 / 非对象降级为空工作区且不抛', () => {
  const empty = emptyWorkspace();
  const corrupt = [
    '{ not valid json',
    '',
    'null',
    '42',
    '"a string"',
    '[]',
    null,
    undefined,
    42,
    'true',
    () => {},
  ];
  for (const input of corrupt) {
    let out;
    assert.doesNotThrow(() => { out = deserializeWorkspace(input); });
    assert.deepStrictEqual(out, empty, `损坏输入应降级为空工作区：${String(input)}`);
  }

  // 缺键：部分字段缺失应被补全为默认，越界枚举回退默认。
  const partial = deserializeWorkspace('{"id":"w1","mode":"weird","phase":123}');
  assert.equal(partial.id, 'w1');
  assert.equal(partial.mode, 'full');    // 越界 mode 回退
  assert.equal(partial.phase, 'clarify'); // 非法 phase 回退
  assert.deepStrictEqual(partial.messages, []);
  assert.deepStrictEqual(partial.artifacts, {});
});

test('deserializeWorkspace 对 __proto__ / constructor 特殊键不发生原型污染', () => {
  // 顶层 __proto__ 注入。
  const before = Object.prototype.polluted;
  const out1 = deserializeWorkspace('{"__proto__":{"polluted":"yes"},"id":"x"}');
  assert.equal(out1.id, 'x');
  assert.equal(Object.prototype.polluted, before, 'Object.prototype 不应被污染');
  assert.equal(({}).polluted, undefined);

  // artifacts / messages 内嵌特殊键。
  const nested = deserializeWorkspace(JSON.stringify({
    id: 'y',
    artifacts: { __proto__: { polluted: 'yes' }, constructor: { polluted: 'yes' }, requirements: { kind: 'requirements', content: 'c', revision: 1, approved: true } },
    messages: [{ id: 'm', seq: 0, role: 'user', kind: 'narration', text: 't', __proto__: { polluted: 'yes' } }],
  }));
  assert.equal(nested.id, 'y');
  assert.equal(Object.prototype.polluted, before, 'Object.prototype 仍不应被污染');
  // 只纳入已知键：__proto__ / constructor 不进入 artifacts。
  assert.deepStrictEqual(Object.keys(nested.artifacts), ['requirements']);
  assert.equal(nested.messages.length, 1);
  assert.equal(nested.messages[0].text, 't');
});

test('load 对缺失 id 返回 null；save 拒绝缺 id 的工作区', async () => {
  const store = createWorkspaceStore({ indexedDB: createMemoryIndexedDB() });
  assert.equal(await store.load('does-not-exist'), null);
  assert.equal(await store.save({ mode: 'full' }), false); // 无 id
});

test('无可用 IndexedDB 时 save/load/list/remove 降级不抛', async () => {
  const store = createWorkspaceStore({ indexedDB: null });
  assert.equal(await store.save({ id: 'z' }), false);
  assert.equal(await store.load('z'), null);
  assert.deepStrictEqual(await store.list(), []);
  assert.equal(await store.remove('z'), false);
});

test('工作区往返保留 finished 状态与草稿 / 备份字段', () => {
  const raw = {
    id: 'ws_draft',
    schemeId: 's1',
    mode: 'lite',
    phase: 'execute',
    status: 'finished',
    artifacts: {},
    gates: {},
    messages: [],
    createdAt: 1,
    updatedAt: 2,
    draft: { id: 's1', name: '改过的草稿', units: [] },
    draftDb: { tables: { memory: { primaryKey: 'id', columns: [], rows: {} } } },
    backupSchemeId: 's1_bak',
    backupSchemeName: '测试方案-备份-1',
  };
  const round = deserializeWorkspace(serializeWorkspace(raw));
  assert.equal(round.status, 'finished');
  assert.equal(round.draft.name, '改过的草稿');
  assert.ok(round.draftDb.tables.memory);
  assert.equal(round.backupSchemeId, 's1_bak');
  assert.equal(round.backupSchemeName, '测试方案-备份-1');
});

test('list 返回工作区摘要（不含对话历史 / 产物正文）', async () => {
  const idb = createMemoryIndexedDB();
  const store = createWorkspaceStore({ indexedDB: idb });
  await store.save({ id: 'a', schemeId: 's1', mode: 'full', phase: 'design', status: 'paused', messages: [{ id: 'm', seq: 0, role: 'user', kind: 'narration', text: 'hi' }], updatedAt: 5, createdAt: 1 });
  await store.save({ id: 'b', schemeId: 's2', mode: 'lite', phase: 'execute', status: 'active' });
  const summaries = await store.list();
  assert.equal(summaries.length, 2);
  for (const s of summaries) {
    assert.deepStrictEqual(Object.keys(s).sort(), ['createdAt', 'id', 'mode', 'phase', 'schemeId', 'status', 'updatedAt']);
    assert.ok(!('messages' in s));
    assert.ok(!('artifacts' in s));
  }
});
