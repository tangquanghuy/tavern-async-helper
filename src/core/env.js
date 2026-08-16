// core/env.js —— 运行环境与脚本身份（最底层，无状态依赖）。

export const SCRIPT_ID = 'acu_anticliche_agent';
export const SCRIPT_BUILD = 'now-plot-gated-2026-06-25';

// 取父窗口与 jQuery：面板要注入酒馆主界面，故优先取 parent。
export const getCore = () => {
  try {
    const win = window.parent && window.parent !== window ? window.parent : window;
    const $ = window.jQuery || win.jQuery;
    return { win, $ };
  } catch (e) {
    return { win: window, $: window.jQuery };
  }
};
