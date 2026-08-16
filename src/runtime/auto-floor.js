// auto 单元 everyN：按 AI 楼层数计，不按 GENERATION_ENDED 次数。
// 同楼层 swipe / 重新生成不增加楼层数，因此不加一轮。

function countAiFloors(chat) {
  if (!Array.isArray(chat)) return 0;
  let n = 0;
  for (const rec of chat) {
    if (!rec) continue;
    if (rec.is_user || rec.role === 'user') continue;
    n += 1;
  }
  return n;
}

function createAutoFloorState(totalAiFloors = 0) {
  const n = Math.max(0, Math.floor(Number(totalAiFloors)) || 0);
  return { seen: n, lastRun: {} };
}

function normalizeLastRunMap(src) {
  const out = {};
  if (!src || typeof src !== 'object' || Array.isArray(src)) return out;
  for (const [id, raw] of Object.entries(src)) {
    const n = Math.floor(Number(raw));
    if (id && Number.isFinite(n) && n >= 0) out[id] = n;
  }
  return out;
}

function syncAutoFloorTotal(state, totalAiFloors) {
  const total = Math.max(0, Math.floor(Number(totalAiFloors)) || 0);
  const lastRun = normalizeLastRunMap(state && state.lastRun);
  const seenRaw = state && state.seen;
  const seen = Number.isFinite(Number(seenRaw)) ? Math.max(0, Math.floor(Number(seenRaw))) : null;
  if (seen == null) {
    return { grew: false, state: { seen: total, lastRun } };
  }
  if (total < seen) {
    for (const id of Object.keys(lastRun)) lastRun[id] = Math.min(lastRun[id], total);
    return { grew: false, state: { seen: total, lastRun } };
  }
  return { grew: total > seen, state: { seen: total, lastRun } };
}

function collectDueAutoUnits(state, units, totalAiFloors) {
  const prevSeen = state && Number.isFinite(Number(state.seen)) ? Math.max(0, Math.floor(Number(state.seen))) : null;
  const synced = syncAutoFloorTotal(state, totalAiFloors);
  const nextState = { seen: synced.state.seen, lastRun: { ...synced.state.lastRun } };
  const due = [];
  if (!synced.grew) return { due, state: nextState };
  const total = nextState.seen;
  for (const unit of Array.isArray(units) ? units : []) {
    if (!unit || !unit.id) continue;
    const everyN = Math.max(1, Math.floor(Number(unit.trigger && unit.trigger.everyN)) || 1);
    const raw = Number(nextState.lastRun[unit.id]);
    const lastRun = Number.isFinite(raw) ? raw : (prevSeen == null ? Math.max(0, total - 1) : prevSeen);
    if (!Number.isFinite(raw)) nextState.lastRun[unit.id] = lastRun;
    if (total - lastRun >= everyN) {
      due.push(unit);
      nextState.lastRun[unit.id] = total;
    }
  }
  return { due, state: nextState };
}

// 同楼层重新生成 / 新 swipe：楼层数没涨，但本层已经跑过的 auto 要按原间隔再跑一次。
function collectRerunAutoUnits(state, units) {
  const seenRaw = state && state.seen;
  const seen = Number.isFinite(Number(seenRaw)) ? Math.max(0, Math.floor(Number(seenRaw))) : 0;
  const nextState = { seen, lastRun: normalizeLastRunMap(state && state.lastRun) };
  const due = [];
  for (const unit of Array.isArray(units) ? units : []) {
    if (!unit || !unit.id) continue;
    const raw = Number(nextState.lastRun[unit.id]);
    if (Number.isFinite(raw) && raw === seen) due.push(unit);
  }
  return { due, state: nextState };
}

export {
  collectDueAutoUnits,
  collectRerunAutoUnits,
  countAiFloors,
  createAutoFloorState,
  syncAutoFloorTotal,
};
