// data/macros.js —— AcuData/AcuStage 提示词宏的纯解析与渲染。
import { stringify as stringifyYaml } from 'yaml';

function parseMacroArgs(input) {
  if (Array.isArray(input)) return { positional: input.map(String), named: {} };
  if (input && typeof input === 'object') {
    const positional = Array.isArray(input.unnamedArgs) ? input.unnamedArgs.map(item => String(item && item.value !== undefined ? item.value : item)) : [];
    const named = {};
    const rawNamed = input.namedArgs && typeof input.namedArgs === 'object' ? input.namedArgs : {};
    for (const key of Object.keys(rawNamed)) named[key] = String(rawNamed[key] && rawNamed[key].value !== undefined ? rawNamed[key].value : rawNamed[key]);
    return { positional, named };
  }
  return { positional: String(input == null ? '' : input).split('::').map(item => item.trim()).filter(Boolean), named: {} };
}

function splitOptions(args) {
  const positional = [];
  const named = Object.assign({}, args.named || {});
  for (const item of args.positional || []) {
    const index = item.indexOf('=');
    if (index > 0) named[item.slice(0, index).trim()] = item.slice(index + 1).trim();
    else positional.push(item);
  }
  return { positional, named };
}

function serializeMacroValue(value, format = 'yaml') {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (String(format).toLowerCase() === 'json') return JSON.stringify(value, null, 2);
  return stringifyYaml(value, { aliasDuplicateObjects: false, lineWidth: 0 }).trim();
}

function createMacroHandlers(deps = {}) {
  const unitState = (id, scope) => typeof deps.getUnitState === 'function' ? deps.getUnitState(id, scope) : null;
  return {
    acu_view(input) {
      const { positional, named } = splitOptions(parseMacroArgs(input));
      const id = positional.shift() || named.id || '';
      const params = Object.assign({}, named); delete params.id; const format = params.format || 'yaml'; delete params.format;
      if (!id || typeof deps.renderView !== 'function') return '';
      return deps.renderView(id, params, { format }) || '';
    },
    acu_field(input) {
      const { positional, named } = splitOptions(parseMacroArgs(input));
      const path = positional.shift() || named.path || '';
      const dot = path.indexOf('.'); if (dot <= 0) return '';
      const state = unitState(path.slice(0, dot), named.scope || 'current');
      let value = state && state.fields; for (const part of path.slice(dot + 1).split('.').filter(Boolean)) value = value && typeof value === 'object' ? value[part] : undefined;
      return serializeMacroValue(value, named.format || 'yaml');
    },
    acu_unit(input) {
      const { positional, named } = splitOptions(parseMacroArgs(input));
      const state = unitState(positional.shift() || named.id || '', named.scope || 'current');
      return serializeMacroValue(state && state.fields, named.format || 'yaml');
    },
    acu_content(input) {
      const { positional, named } = splitOptions(parseMacroArgs(input));
      const state = unitState(positional.shift() || named.id || '', named.scope || 'current');
      return state ? String(state.contentText || '') : '';
    },
  };
}

/** 匹配 {{acu_view::…}} / {{acu_field::…}} 等（含可选 :: 参数）。 */
const ACU_MACRO_RE = /\{\{\s*(acu_view|acu_field|acu_unit|acu_content)\s*(?:::\s*([^}]*?))?\s*\}\}/gi;

/**
 * 在任意文本中展开异步助手宏。不依赖酒馆实验性宏引擎。
 * 旧版 registerMacro 无法处理 :: 参数；正式路径靠本函数 + 生成事件钩子。
 */
function expandAcuMacroText(text, handlers, options = {}) {
  let out = text == null ? '' : String(text);
  if (!out.includes('{{') || !handlers || typeof handlers !== 'object') return out;
  const maxPasses = Math.max(1, Number(options.maxPasses) || 3);
  for (let pass = 0; pass < maxPasses; pass++) {
    if (!/\{\{\s*acu_(?:view|field|unit|content)/i.test(out)) break;
    let replaced = false;
    out = out.replace(ACU_MACRO_RE, (full, name, args) => {
      const key = String(name || '').toLowerCase();
      const fn = handlers[key];
      if (typeof fn !== 'function') return full;
      try {
        const value = fn(args == null ? '' : String(args));
        replaced = true;
        return value == null ? '' : String(value);
      } catch (_) {
        return full;
      }
    });
    if (!replaced) break;
  }
  return out;
}

function expandAcuMacrosInPromptPayload(payload, handlers) {
  if (!payload || typeof payload !== 'object' || !handlers) return payload;
  const expandContent = (content) => {
    if (typeof content === 'string') return expandAcuMacroText(content, handlers);
    if (Array.isArray(content)) {
      for (const part of content) {
        if (!part || typeof part !== 'object') continue;
        if (typeof part.text === 'string') part.text = expandAcuMacroText(part.text, handlers);
        if (typeof part.content === 'string') part.content = expandAcuMacroText(part.content, handlers);
      }
    }
    return content;
  };
  if (typeof payload.prompt === 'string') payload.prompt = expandAcuMacroText(payload.prompt, handlers);
  else if (Array.isArray(payload.prompt)) {
    for (const msg of payload.prompt) {
      if (msg && typeof msg === 'object' && 'content' in msg) msg.content = expandContent(msg.content);
    }
  }
  for (const key of ['chat', 'messages']) {
    if (!Array.isArray(payload[key])) continue;
    for (const msg of payload[key]) {
      if (msg && typeof msg === 'object' && 'content' in msg) msg.content = expandContent(msg.content);
    }
  }
  return payload;
}

export { createMacroHandlers, parseMacroArgs, serializeMacroValue, splitOptions, expandAcuMacroText, expandAcuMacrosInPromptPayload, ACU_MACRO_RE };
