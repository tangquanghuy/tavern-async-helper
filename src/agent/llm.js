// agent/llm.js —— 把副 API 调用包装成循环引擎需要的 llm 适配器。
//
// 设计见《异步助手-配置Agent设计.md》§3.2。要点：
//  - 复用项目既有的 generateRaw（酒馆 iframe 全局）+ custom_api（由副 API profile 构建）。
//  - 把 canonical 对话历史(messages) 转成 ordered_prompts；把工具定义转成 request.tools。
//  - 把副 API 原生返回归一为 canonical { text, toolCalls:[{id,name,args}] }。
//  - 兼容多种返回形状：字符串 / {content,tool_calls} / OpenAI choices 结构。
//
// 注入依赖（便于 node 测试，不强依赖全局）：
//   deps.generateRaw(request) => Promise<string|object>
//   deps.buildCustomApi(profile) => custom_api 配置
//   deps.scriptId（generation_id 前缀，可选）

import { parseToolCalls, stripToolCallBlocks } from './protocol-parser.js';

// canonical messages → ordered_prompts（酒馆 role/content 形态）。
// 注意：不把 assistant 的 toolCalls 序列化成「[调用工具] name(json)」文本回灌——那会被模型当成
// 可模仿的语法，导致它后续用纯文本假装调用工具（既不触发原生函数调用，又把 JSON 漏给用户看）。
// 原生函数调用由 request.tools 承载；助手历史只保留其自然语言旁白，工具结果单独作为数据回灌。
export function messagesToOrderedPrompts(messages) {
  const out = [];
  for (const m of (Array.isArray(messages) ? messages : [])) {
    if (!m) continue;
    if (m.role === 'tool') {
      // 工具结果回灌：作为 user/system 可读片段（OpenAI tool role 在反代里不一定被识别，统一降级为文本）。
      out.push({ role: 'user', content: `【工具结果 ${m.name || ''}】\n${typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}` });
      continue;
    }
    const role = ['system', 'user', 'assistant'].includes(m.role) ? m.role : 'user';
    const content = m.content == null ? '' : String(m.content);
    // assistant 仅保留其文本旁白；toolCalls 不转成文本（避免模型模仿文本语法调用工具）。
    // 纯工具调用、无旁白的 assistant 轮次 → 无文本，跳过（其效果由随后的工具结果体现）。
    if (role === 'assistant' && !content.trim()) continue;
    out.push({ role, content });
  }
  // 相邻同 role 合并（酒馆惯例）。
  const merged = [];
  for (const p of out) {
    const last = merged[merged.length - 1];
    if (last && last.role === p.role) last.content += '\n' + p.content;
    else merged.push({ role: p.role, content: p.content });
  }
  return merged;
}

// 解析原生返回为 canonical { text, toolCalls, diagnostics }。
// 双轨：原生 tool_calls 优先；若为空，回退用 protocol-parser 扫描文本里的 <tool_call> 块
// （弱模型/反代兜底）。兜底路径会把解析诊断（坏块原因码）透出，供循环层回灌给模型自纠正。
// @param {string|object} raw provider 原生返回
// @param {Set<string>|string[]|null} [allowedToolNames] 已注册工具名集合，用于兜底路径的注册校验；
//        省略时不做注册校验（放行全部合法块）。
export function parseLlmResponse(raw, allowedToolNames) {
  let text = '';
  let calls = null;
  if (typeof raw === 'string') {
    text = raw;
  } else if (raw && typeof raw === 'object') {
    if (raw.choices && raw.choices[0] && raw.choices[0].message) {
      const msg = raw.choices[0].message;
      text = msg.content || '';
      if (Array.isArray(msg.tool_calls)) calls = msg.tool_calls;
    } else {
      text = raw.content != null ? String(raw.content) : '';
      if (Array.isArray(raw.tool_calls)) calls = raw.tool_calls;
    }
  }
  let toolCalls = normalizeToolCalls(calls);
  let diagnostics = [];
  // 兜底：无原生工具调用时，用 protocol-parser 扫描文本协议 <tool_call> 块。
  // 解析器产出 {callId,toolName,args}，此处归一为循环层期望的 {id,name,args}。
  if (!toolCalls.length) {
    const parsed = parseToolCalls(text, allowedToolNames);
    if (parsed.calls.length) {
      toolCalls = parsed.calls.map((c) => ({ id: c.callId, name: c.toolName, args: c.args }));
    }
    diagnostics = parsed.diagnostics;
    // 剥离所有已识别的工具块，留下纯旁白文本给用户看（需求 10.5）。
    text = stripToolCallBlocks(text);
  }
  return { text, toolCalls, diagnostics };
}

function normalizeToolCalls(calls) {
  if (!Array.isArray(calls)) return [];
  const out = [];
  calls.forEach((c, i) => {
    if (!c) return;
    let name, args, id;
    if (c.function && c.function.name) {
      name = c.function.name;
      args = c.function.arguments;
      id = c.id;
    } else if (c.name) {
      name = c.name;
      args = c.arguments != null ? c.arguments : c.args;
      id = c.id;
    } else return;
    out.push({ id: id || `call_${i}`, name: String(name), args: parseArgs(args) });
  });
  return out;
}

function parseArgs(args) {
  if (args == null) return {};
  if (typeof args === 'object') return args;
  if (typeof args === 'string') {
    try { return JSON.parse(args); } catch (_) { return {}; }
  }
  return {};
}

/**
 * 创建 llm 适配器。
 * @param {object} profile 副 API profile（含 url/key/model/source）
 * @param {object} deps { generateRaw, buildCustomApi, scriptId, textProtocol, buildTextProtocolPrompt }
 *   - textProtocol: true 时走文本协议轨道（不发原生 tools，注入 <tool> 格式说明）
 * @returns {(messages, toolSpecs, opts) => Promise<{text, toolCalls}>}
 */
export function createLlm(profile, deps = {}) {
  const generateRaw = deps.generateRaw || (typeof globalThis !== 'undefined' ? globalThis.generateRaw : undefined);
  if (typeof generateRaw !== 'function') throw new Error('createLlm 缺少 generateRaw');
  const buildCustomApi = deps.buildCustomApi || (() => ({}));
  const scriptId = deps.scriptId || 'acu_agent';
  const textProtocol = !!deps.textProtocol;
  const protoPromptFn = deps.buildTextProtocolPrompt;
  // 超时保护：API / 反代卡住时避免无限等待。默认 300s；传 0 或负数关闭超时。
  const timeoutMs = Number.isFinite(deps.timeoutMs) ? deps.timeoutMs : 300000;

  return async function llm(messages, toolSpecs, opts = {}) {
    const signal = opts && opts.signal;
    const tailPrompt = opts && opts.tailPrompt;
    let prompts = messagesToOrderedPrompts(messages);
    // 文本协议轨道：把工具清单/格式作为系统提示插到最前，不发原生 tools。
    if (textProtocol && typeof protoPromptFn === 'function' && Array.isArray(toolSpecs) && toolSpecs.length) {
      prompts = [{ role: 'system', content: protoPromptFn(toolSpecs) }].concat(prompts);
    }
    // 尾部提醒（格式铁律 / 使用政策等）：追加到历史+用户输入之后，作为"最后指令"（遵循度更高）。
    if (typeof tailPrompt === 'string' && tailPrompt.trim()) {
      prompts = prompts.concat([{ role: 'system', content: tailPrompt }]);
    }
    const request = {
      generation_id: `${scriptId}_cfg_${Date.now()}_${Math.random().toString(16).slice(2)}`,
      should_stream: false,
      should_silence: true,
      custom_api: buildCustomApi(profile),
      ordered_prompts: prompts,
    };
    if (signal) request.signal = signal;
    if (!textProtocol && Array.isArray(toolSpecs) && toolSpecs.length) {
      request.tools = toolSpecs.map(t => ({ type: t.type, function: t.function }));
      request.tool_choice = 'auto';
    }
    // 调试钩子：把最终发送的 payload（ordered_prompts + tools）透出，供 UI「查看提示词」用。
    // 不含 signal / custom_api 密钥等敏感字段，只快照可读的提示词结构。
    if (typeof deps.onRequest === 'function') {
      try {
        deps.onRequest({
          ordered_prompts: prompts,
          tools: request.tools || null,
          tool_choice: request.tool_choice || null,
          textProtocol,
          model: profile && profile.model,
        });
      } catch (_) { /* 调试钩子异常不影响主流程 */ }
    }
    if (signal && signal.aborted) throw createAbortError();
    let rawPromise;
    try {
      rawPromise = Promise.resolve(generateRaw(request));
    } catch (e) {
      rawPromise = Promise.reject(e);
    }
    // 竞速：正常返回 / 用户中断(signal) / 超时。任一先到即结束，避免无限等待。
    const racers = [rawPromise];
    if (signal) racers.push(abortPromise(signal));
    let timer = null;
    if (timeoutMs > 0) {
      racers.push(new Promise((_, reject) => {
        timer = setTimeout(() => reject(createTimeoutError(timeoutMs)), timeoutMs);
      }));
    }
    let raw;
    try {
      raw = await Promise.race(racers);
    } finally {
      if (timer) clearTimeout(timer);
    }
    // 从传入的 toolSpecs 推导已注册工具名集合，供文本协议兜底路径做注册校验（tool_not_registered）。
    const allowedToolNames = Array.isArray(toolSpecs)
      ? toolSpecs.map((t) => t && t.function && t.function.name).filter(Boolean)
      : null;
    return parseLlmResponse(raw, allowedToolNames);
  };
}

function abortPromise(signal) {
  return new Promise((_, reject) => {
    if (!signal) return;
    if (signal.aborted) { reject(createAbortError()); return; }
    signal.addEventListener('abort', () => reject(createAbortError()), { once: true });
  });
}

function createAbortError() {
  const error = new Error('generation aborted');
  error.name = 'AbortError';
  return error;
}

function createTimeoutError(ms) {
  const error = new Error(`请求超时（${Math.round(ms / 1000)}s 无响应），请检查 API / 反代或重试。`);
  error.name = 'TimeoutError';
  return error;
}
