// core/utils.js —— 纯工具函数，无任何共享状态依赖（最底层）。

// 深拷贝：优先 structuredClone，降级 JSON。
export function structuredCloneSafe(obj) {
  try { return structuredClone(obj); } catch (e) { return JSON.parse(JSON.stringify(obj)); }
}

// 深合并：override 为数组则取其副本；为对象则递归合并；否则直接覆盖。
export function deepMerge(base, override) {
  if (Array.isArray(override)) return override.slice();
  if (override && typeof override === 'object') {
    const out = (base && typeof base === 'object' && !Array.isArray(base)) ? { ...base } : {};
    for (const k of Object.keys(override)) {
      out[k] = deepMerge(base ? base[k] : undefined, override[k]);
    }
    return out;
  }
  return override;
}

// HTML 转义（面板渲染拼字符串用）。
export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
