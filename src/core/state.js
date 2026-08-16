// core/state.js —— 跨模块共享的运行时状态与状态相关基础设施。
//
// 设计：CONFIG 是会被整体重新赋值的（loadConfig/switchScheme/测试桩），ESM 导入是 live-binding，
// 只要「重新赋值」始终发生在本模块内（走 setConfig），其它模块 import { CONFIG } 就能读到最新值。
// rt 是原地 mutate 的对象，直接共享引用即可。$panel 走 getter/setter。

import { SCRIPT_ID } from './env.js';
import { getCore } from './env.js';
import { structuredCloneSafe } from './utils.js';
import { DEFAULT_CONFIG } from '../config/defaults.js';

// ---- CONFIG：全局配置单例（机器级 + 当前方案投影）----
export let CONFIG = structuredCloneSafe(DEFAULT_CONFIG);
export function setConfig(next) { CONFIG = next; }

// ---- rt：Agent 运行时状态（原地 mutate，跨模块共享同一引用）----
export const rt = {
  pending: null,
  isRunning: false,
  token: 0,
  pendingRules: null,
  readyAppend: null,
  readyAppendQueue: [],
  appendInFlight: null,
  activeWaiterGenerationId: '',
  currentChatFileName: '',
  preflight: null,
  preflightCandidates: new Map(),
  preflightObservedChatLength: -1,
  autoCounters: {},
  autoFloor: { seen: null, lastRun: {} },
  autoRerunSameFloor: false,
};

// ---- $panel：面板根 jQuery 对象（mountPanel 时设置）----
// 用 live-binding：导出 let $panel，重新赋值走 setPanel，使其它模块 import { $panel } 读到最新引用，
// 无需把 200+ 处 `$panel` 调用点改成 getter。
export let $panel = null;
export function setPanel(p) { $panel = p; }

// ---- 日志：debug 级别受 CONFIG.debug 控制 ----
export const log = {
  info: (...a) => console.info(`[${SCRIPT_ID}]`, ...a),
  warn: (...a) => console.warn(`[${SCRIPT_ID}]`, ...a),
  error: (...a) => console.error(`[${SCRIPT_ID}]`, ...a),
  debug: (...a) => CONFIG.debug && console.debug(`[${SCRIPT_ID}]`, ...a),
};

// ---- toast 提示（取酒馆 toastr，降级 console）----
export function notify(type, msg, title = '异步助手') {
  try {
    const { win } = getCore();
    const tr = (win && win.toastr)
      || (typeof toastr !== 'undefined' ? toastr : null)
      || (window.top && window.top.toastr);
    if (tr && typeof tr[type] === 'function') { tr[type](msg, title); return; }
  } catch (_) {}
  (log[type] || log.info)(msg);
}

// 面板内的轻提示条（依赖已挂载的 $panel）。
export function toast(msg) {
  if (!$panel) return;
  const t = $panel.find('.acu-toast')[0];
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.remove('show'), 1800);
}
