// agent/prompt.js —— 配置 Agent 的提示词组装。
// 采用分段式结构：每段都有 id、作用说明、内容、角色（system/user）、优先级。
// 可独立调整顺序、启用/禁用、切换 system/user。
import { buildSkillRegistry, builtinSkillRegistry } from '../skills/index.js';
import { BUILTIN_SEGMENTS } from './prompts/index.js';

/**
 * 提示词片段定义。
 * @typedef {Object} PromptSegment
 * @property {string} id - 唯一标识（用于引用/覆盖）
 * @property {string} purpose - 这段提示词的作用说明（给维护者看）
 * @property {string} content - 提示词内容
 * @property {'system'|'user'} role - 角色：system=系统提示词，user=作为用户消息注入
 * @property {'head'|'tail'} [position] - 注入位置：head=历史对话之前（默认）；tail=历史对话+用户本轮输入之后（末尾提醒）
 * @property {number} order - 排序优先级（越小越靠前）
 * @property {boolean} [enabled] - 是否启用（默认 true）
 */


/**
 * 从 SKILL 注册表生成能力引导片段（order 200-299）。
 */
function buildSkillSegments(registry) {
  const sections = registry.promptSections();
  return sections.map((content, i) => ({
    id: `skill-${i}`,
    purpose: 'SKILL 能力引导（自动从 skills/*.js 的 promptLines 生成）',
    role: 'system',
    order: 200 + i,
    content,
  }));
}

/**
 * 组装完整的提示词片段列表。
 * @param {Object} opts
 * @param {string} [opts.schemeName] - 当前方案名
 * @param {Object} [opts.skillRegistry] - SKILL 注册表
 * @param {Array} [opts.userSkills] - 用户自带 SKILL
 * @param {Array} [opts.overrides] - 覆盖/追加的片段 [{id, ...}]
 * @param {string[]} [opts.disabled] - 要禁用的片段 id 列表
 * @returns {PromptSegment[]} 排序后的片段列表
 */
export function assembleSegments(opts = {}) {
  const phaseLabels = { clarify: '需求澄清', design: '方案设计', tasks: '任务清单', execute: '执行落地' };
  const ctx = {
    schemeName: opts.schemeName || '当前方案',
    phase: typeof opts.phase === 'string' ? opts.phase : '',
    phaseLabel: phaseLabels[opts.phase] || '',
    steering: typeof opts.steering === 'string' ? opts.steering : '',
  };
  const registry = opts.skillRegistry
    || (Array.isArray(opts.userSkills) && opts.userSkills.length
      ? buildSkillRegistry(opts.userSkills)
      : builtinSkillRegistry);

  // 1. 收集所有片段
  const segments = [...BUILTIN_SEGMENTS];

  // 2. 添加 SKILL 片段
  segments.push(...buildSkillSegments(registry));

  // 3. 应用覆盖/追加
  if (Array.isArray(opts.overrides)) {
    for (const override of opts.overrides) {
      if (!override || !override.id) continue;
      const idx = segments.findIndex(s => s.id === override.id);
      if (idx >= 0) {
        segments[idx] = { ...segments[idx], ...override };
      } else {
        segments.push(override);
      }
    }
  }

  // 4. 处理动态模板
  for (const seg of segments) {
    if (typeof seg.contentTemplate === 'function') {
      seg.content = seg.contentTemplate(ctx);
    }
  }

  // 5. 禁用指定片段
  const disabled = new Set(opts.disabled || []);
  const enabled = segments.filter(s => s.enabled !== false && !disabled.has(s.id));

  // 6. 按 order 排序
  enabled.sort((a, b) => (a.order || 0) - (b.order || 0));

  return enabled;
}

/**
 * 构建头部 system prompt（历史对话之前）。
 * 取 role='system' 且 position!=='tail' 的片段拼接（创作身份 / 领域模型 / SKILL 能力引导）。
 */
export function buildSystemPrompt(opts = {}) {
  const segments = assembleSegments(opts);
  return segments
    .filter(s => s.role === 'system' && s.position !== 'tail' && String(s.content || '').trim())
    .map(s => s.content)
    .join('\n\n');
}

/**
 * 构建尾部 prompt（历史对话 + 用户本轮输入之后的末尾提醒）。
 * 取 role='system' 且 position==='tail' 的片段拼接（格式铁律 / 工作流 / 风格 / 使用政策）。
 * 由 loop 在每轮 llm 调用时追加到消息末尾，保证始终是"最后指令"。
 */
export function buildTailPrompt(opts = {}) {
  const segments = assembleSegments(opts);
  return segments
    .filter(s => s.role === 'system' && s.position === 'tail')
    .map(s => s.content)
    .join('\n\n');
}

/**
 * 获取所有片段的元信息（用于调试/文档）。
 */
export function listSegmentMeta(opts = {}) {
  const segments = assembleSegments(opts);
  return segments.map(s => ({
    id: s.id,
    purpose: s.purpose,
    role: s.role,
    position: s.position || 'head',
    order: s.order,
    contentLength: (s.content || '').length,
  }));
}

/**
 * drift 软纠正时追加的合成 user 提醒。
 */
export function driftReminder(endTool = 'finish') {
  return `你刚才只回复了文本但没有调用任何工具，配置没有发生任何改变。请用工具实际执行修改；全部完成后调用 ${endTool}。`;
}

/**
 * 文本协议附加说明（弱模型/不支持 function calling 的反代用）。
 */
export function buildTextProtocolPrompt(toolSpecs) {
  const list = (Array.isArray(toolSpecs) ? toolSpecs : []).map(t => {
    const f = t.function || t;
    const params = f.parameters && f.parameters.properties ? Object.keys(f.parameters.properties) : [];
    const req = (f.parameters && f.parameters.required) || [];
    const paramStr = params.length ? params.map(p => req.includes(p) ? `${p}*` : p).join(', ') : '无参数';
    return `- ${f.name}(${paramStr})：${f.description || ''}`;
  }).join('\n');
  return [
    '## 工具调用格式（重要）',
    '你所在的环境不支持原生函数调用。需要调用工具时，请在回复里输出工具块，格式严格如下（可一次输出多个）：',
    '<tool_call id="call_1" name="工具名">{参数对象}</tool_call>',
    '例如：<tool_call id="call_1" name="inspect_scheme">{}</tool_call>',
    '规则：',
    '- 工具块正文必须是合法 JSON 对象（无参数填 {}）。',
    '- 每个工具块的 id 必须唯一，可用 call_1、call_2 递增。',
    '- 工具块之外可以写简短的思考文本给用户看。',
    '- 不要编造工具名或参数名；只用下面清单里的工具。',
    '',
    '## 可用工具（带*为必填参数）',
    list,
  ].join('\n');
}

// 导出内置片段供测试/文档用
export { BUILTIN_SEGMENTS };
