// AcuStage 桥端到端：补 publish→事件订阅闭环、message 写原语边界场景、bridge 生命周期。
// 现有 unit-field-store.test.mjs 只验了基础 publish 与单次 message.set，这里把"页面侧能不能真订阅"
// 与一组边界情况补齐——这些是 frontend SKILL 范例落地能否跑通的关键。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getNodeTestApi } from '../src/test-api.js';

const api = getNodeTestApi();

// 构造一个自带事件总线的假 window；emitAcuStageEvent 经 dispatchEvent + new w.CustomEvent 派发。
function makeFakeWindow(opts = {}) {
  const listeners = {};
  const win = {
    CustomEvent: class { constructor(type, op) { this.type = type; this.detail = op && op.detail; } },
    addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener(type, fn) {
      const a = listeners[type];
      if (a) listeners[type] = a.filter(f => f !== fn);
    },
    dispatchEvent(e) { (listeners[e.type] || []).slice().forEach(fn => fn(e)); return true; },
  };
  win.top = win; win.parent = win;
  if (opts.context) win.SillyTavern = { getContext: () => opts.context };
  return win;
}

// 同步/async 通吃：sync fn 直接执行+还原；async fn 经 .finally(restore) 等待完成再还原。
function withWindow(win, fn) {
  const prev = globalThis.window;
  globalThis.window = win;
  const restore = () => { if (prev === undefined) delete globalThis.window; else globalThis.window = prev; };
  try {
    const r = fn();
    if (r && typeof r.then === 'function') return r.finally(restore);
    restore();
    return r;
  } catch (e) { restore(); throw e; }
}

// =====================================================================
// 1. 事件订阅闭环：publish → FIELD_UPDATED CustomEvent → 页面侧 listener 收到 detail
// =====================================================================

test('桥事件：publish 触发 FIELD_UPDATED CustomEvent，listener 收到完整 detail', () => {
  const win = makeFakeWindow();
  withWindow(win, () => {
    api.runtimeStage.installAcuStageBridge();
    const received = [];
    win.addEventListener(win.AcuStage.events.FIELD_UPDATED, e => received.push(e.detail));
    api.runtimeStage.publishWorkerFields('status', { hp: 80 }, 'done', { round: 3 });
    api.runtimeStage.publishWorkerFields('status', { hp: 75 }, 'done', { round: 4 });
    assert.equal(received.length, 2, '两次 publish 收两次事件');
    assert.equal(received[0].workerId, 'status');
    assert.equal(received[0].fields.hp, 80);
    assert.equal(received[1].fields.hp, 75);
    assert.equal(received[1].round, 4);
    api.runtimeStage.unmountAcuStageBridge();
  });
});

test('桥事件：同 worker 二次 publish 合并字段后派发完整快照', () => {
  const win = makeFakeWindow();
  withWindow(win, () => {
    api.runtimeStage.installAcuStageBridge();
    let last = null;
    win.addEventListener(win.AcuStage.events.FIELD_UPDATED, e => { last = e.detail; });
    api.runtimeStage.publishWorkerFields('status', { hp: 80 });
    api.runtimeStage.publishWorkerFields('status', { mp: 20 }); // 增量
    assert.equal(last.fields.hp, 80, '老字段保留');
    assert.equal(last.fields.mp, 20, '新字段加入');
    api.runtimeStage.unmountAcuStageBridge();
  });
});

test('桥事件：unsubscribe 后不再收到', () => {
  const win = makeFakeWindow();
  withWindow(win, () => {
    api.runtimeStage.installAcuStageBridge();
    let n = 0;
    const fn = () => { n++; };
    win.addEventListener(win.AcuStage.events.FIELD_UPDATED, fn);
    api.runtimeStage.publishWorkerFields('a', { x: 1 });
    win.removeEventListener(win.AcuStage.events.FIELD_UPDATED, fn);
    api.runtimeStage.publishWorkerFields('a', { x: 2 });
    assert.equal(n, 1, '取消订阅后第二次 publish 不再触发回调');
    api.runtimeStage.unmountAcuStageBridge();
  });
});

// =====================================================================
// 2. 桥生命周期：install/unmount，多次 install 幂等
// =====================================================================

test('桥生命周期：install 后 window.AcuStage 挂载，unmount 后清除', () => {
  const win = makeFakeWindow();
  withWindow(win, () => {
    api.runtimeStage.installAcuStageBridge();
    assert.ok(win.AcuStage, '挂载');
    api.runtimeStage.unmountAcuStageBridge();
    assert.equal(win.AcuStage, undefined, '清除');
  });
});

test('桥生命周期：多次 install 复用同一对象引用', () => {
  const win = makeFakeWindow();
  withWindow(win, () => {
    const a1 = api.runtimeStage.installAcuStageBridge();
    const a2 = api.runtimeStage.installAcuStageBridge();
    assert.equal(a1, a2, '同一引用');
    api.runtimeStage.unmountAcuStageBridge();
  });
});

// =====================================================================
// 3. 读 API：getField 嵌套路径、db 查询
// =====================================================================

test('readApi：getField 支持嵌套路径（单元.字段.子键）', () => {
  const win = makeFakeWindow();
  withWindow(win, () => {
    const a = api.runtimeStage.createAcuStageApi();
    a.publish('status', { meta: { round: 5, by: 'GM' }, hp: 100 });
    assert.equal(a.getField('status.hp'), 100);
    assert.equal(a.getField('status.meta.round'), 5);
    assert.equal(a.getField('status.meta.by'), 'GM');
    assert.equal(a.getField('status.nope'), undefined, '不存在的字段 undefined');
    assert.equal(a.getField('ghost.x'), undefined, '不存在的单元 undefined');
  });
});

test('readApi：db.select 与 db.get 读出 setAcuDb 注入的快照', async () => {
  const win = makeFakeWindow();
  await withWindow(win, async () => {
    const a = api.runtimeStage.createAcuStageApi();
    const D = api.store.db;
    let db = D.createDatabase();
    db = D.createTable(db, { name: 'affinity', columns: [{ name: 'who', type: 'string' }, { name: 'score', type: 'number' }], primaryKey: 'who' });
    db = D.writeRow(db, 'affinity', 'alice', { who: 'alice', score: 80 });
    db = D.writeRow(db, 'affinity', 'bob', { who: 'bob', score: 30 });
    api.runtimeStage.setAcuDb(db);
    assert.equal(a.db.select('affinity').length, 2);
    assert.equal(a.db.get('affinity', 'alice').score, 80);
    assert.equal(a.db.select('affinity', { who: 'bob' })[0].score, 30);
    assert.deepEqual(a.db.tables().sort(), ['affinity']);
    assert.deepEqual(a.db.select('ghost'), []);
    assert.equal(a.db.get('ghost', 'x'), undefined);
  });
});

// =====================================================================
// 4. 写原语 message.set / append / get 的边界场景
// =====================================================================

test('message.set：rec.mes 为空时改 swipes[swipe_id]，并同步 mes', async () => {
  const chat = [{ is_user: false, mes: '', swipes: ['第一版', '第二版'], swipe_id: 1 }];
  let saved = 0;
  const win = makeFakeWindow({ context: { chat, saveChat: async () => { saved++; } } });
  await withWindow(win, async () => {
    const a = api.runtimeStage.createAcuStageApi();
    assert.equal(a.message.get(0), '第二版', '从 swipes[swipe_id] 读');
    const ok = await a.message.set(0, '修订');
    assert.equal(ok, true);
    assert.equal(chat[0].swipes[1], '修订', '当前 swipe 被改');
    assert.equal(chat[0].mes, '修订', 'mes 也同步');
    assert.equal(saved, 1);
  });
});

test('message.set：连续两次覆盖只保留最早原文（兜底）', async () => {
  const chat = [{ is_user: false, mes: '原始' }];
  const win = makeFakeWindow({ context: { chat, saveChat: async () => {} } });
  await withWindow(win, async () => {
    const a = api.runtimeStage.createAcuStageApi();
    await a.message.set(0, '一版');
    await a.message.set(0, '二版');
    assert.equal(chat[0].mes, '二版');
    assert.equal(chat[0].extra.acu_original_mes, '原始', '只保留第一次覆盖前的原文');
  });
});

test('message.set：saveChat 缺失不抛（降级）', async () => {
  const chat = [{ is_user: false, mes: 'x' }];
  const win = makeFakeWindow({ context: { chat /* 无 saveChat */ } });
  await withWindow(win, async () => {
    const a = api.runtimeStage.createAcuStageApi();
    const ok = await a.message.set(0, 'y');
    assert.equal(ok, true, '无 saveChat 也应成功写内存');
    assert.equal(chat[0].mes, 'y');
  });
});

test('message.append：原文为空时直接写新内容（不加换行前缀）', async () => {
  const chat = [{ is_user: false, mes: '' }];
  const win = makeFakeWindow({ context: { chat, saveChat: async () => {} } });
  await withWindow(win, async () => {
    const a = api.runtimeStage.createAcuStageApi();
    await a.message.append(0, '新内容');
    assert.equal(chat[0].mes, '新内容');
  });
});

test('message.set：按 message_id 定位（不一定等于 index）', async () => {
  const chat = [
    { is_user: true, message_id: 'm-100', mes: '用户' },
    { is_user: false, message_id: 'm-200', mes: '原文' },
  ];
  const win = makeFakeWindow({ context: { chat, saveChat: async () => {} } });
  await withWindow(win, async () => {
    const a = api.runtimeStage.createAcuStageApi();
    // 字符串 message_id：resolveChatTarget 会按 message_id 查找
    const ok = await a.message.set('m-200', '新文');
    assert.equal(ok, true);
    assert.equal(chat[1].mes, '新文', '按 message_id 命中第二条');
    assert.equal(chat[0].mes, '用户', '第一条不被动');
  });
});

test('message.set：mesId 是 null/undefined/空串 → 守卫拒绝，原文不动', async () => {
  const chat = [{ is_user: false, mes: 'x' }];
  const win = makeFakeWindow({ context: { chat, saveChat: async () => {} } });
  await withWindow(win, async () => {
    const a = api.runtimeStage.createAcuStageApi();
    assert.equal(await a.message.set(null, 'y'), false, 'null 拒绝');
    assert.equal(await a.message.set(undefined, 'y'), false, 'undefined 拒绝');
    assert.equal(await a.message.set('', 'y'), false, '空串拒绝');
    assert.equal(chat[0].mes, 'x', '原文不动');
  });
});

test('message.set：mesId 为 0（合法第 0 楼）能正常写入', async () => {
  const chat = [{ is_user: false, mes: '原' }];
  const win = makeFakeWindow({ context: { chat, saveChat: async () => {} } });
  await withWindow(win, async () => {
    const a = api.runtimeStage.createAcuStageApi();
    assert.equal(await a.message.set(0, '新'), true, '数字 0 是合法楼号');
    assert.equal(chat[0].mes, '新');
  });
});

test('message.get：找不到楼层返回空串', () => {
  const chat = [];
  const win = makeFakeWindow({ context: { chat } });
  withWindow(win, () => {
    const a = api.runtimeStage.createAcuStageApi();
    assert.equal(a.message.get(0), '');
    assert.equal(a.message.get('ghost'), '');
  });
});
