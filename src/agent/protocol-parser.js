// 文本协议解析器（Protocol_Parser）—— 纯函数、零依赖。
//
// 移植 TavernHeadless `tool-call-parser.ts` 的「扫描器 + depth 配对」思路（见
// 资料/TavernHeadless-main/.../text-protocol/tool-call-parser.ts），用扫描 + 括号配对
// 处理嵌套与相邻 <tool_call> 块的边界，而非单条非贪婪正则（后者会在嵌套/相邻块上错配）。
//
// 对外导出：
//   parseToolCalls(text, allowedToolNames)
//     -> { calls:[{callId,toolName,args}], diagnostics:[{callId,toolName,reason,excerpt}],
//          stats:{blockCount,acceptedCount,rejectedCount} }
//   stripToolCallBlocks(text) -> string（剥离所有已识别的 <tool_call> 块，返回纯旁白）
//   serializeToolCalls(calls) -> string（把 calls 序列化为文本协议字符串，与 parseToolCalls 构成往返对）
//
// 需求追溯：Requirements 10.1, 10.2, 10.4, 10.5, 10.6

// ── 常量（移植自 text-protocol/constants.ts）──
const TOOL_CALL_OPEN = '<tool_call';
const TOOL_CALL_CLOSE = '</tool_call>';
const DIAGNOSTIC_EXCERPT_LIMIT = 240;

// 固定诊断原因码集合（移植 + 单点收拢，回灌给模型以助自纠正）。
export const DIAGNOSTIC_CODES = Object.freeze([
  'malformed_block',
  'malformed_attributes',
  'missing_tool_name',
  'invalid_tool_name',
  'missing_call_id',
  'duplicate_call_id',
  'tool_not_registered',
  'json_parse_failed',
  'missing_args_field',
]);

// ── 小工具 ──
function isPlainRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function truncateExcerpt(value) {
  const trimmed = String(value).trim();
  if (trimmed.length <= DIAGNOSTIC_EXCERPT_LIMIT) return trimmed;
  return `${trimmed.slice(0, DIAGNOSTIC_EXCERPT_LIMIT - 1)}…`;
}

// 允许工具名集合归一：数组 / Set / 空 => Set；null/undefined => null（表示不做注册校验，放行全部）。
function toNameSet(allowedToolNames) {
  if (allowedToolNames == null) return null;
  if (allowedToolNames instanceof Set) return allowedToolNames;
  if (Array.isArray(allowedToolNames)) return new Set(allowedToolNames);
  return new Set();
}

// 解析属性文本 `id="..." name="..."`，返回属性表与 malformed 标志。
// malformed 表示属性区出现无法识别的残留（如未加引号、重复键、无法解析的碎片）。
function parseAttributes(attributeText) {
  const attributes = {};
  const pattern = /([a-z][a-z0-9_-]*)\s*=\s*"([^"]*)"/g;
  let match;
  let cursor = 0;
  let malformed = false;

  while ((match = pattern.exec(attributeText)) !== null) {
    const leading = attributeText.slice(cursor, match.index).trim();
    if (leading.length > 0) malformed = true;

    const key = match[1];
    if (!key || Object.prototype.hasOwnProperty.call(attributes, key)) {
      malformed = true;
    } else {
      attributes[key] = match[2] != null ? match[2] : '';
    }
    cursor = pattern.lastIndex;
  }

  if (attributeText.slice(cursor).trim().length > 0) malformed = true;

  return { attributes, malformed };
}

// 工具名合法性：字母/下划线开头，其后可含字母数字及 _ . : -，长度上限 128。
function isValidToolName(value) {
  return /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(value);
}

// 找到从 startIndex 起下一个「真正的」<tool_call 起始位置（其后须为 >、空白或结束，
// 以避免把 <tool_callable> 之类误当作起始）。找不到返回 -1。
function findNextToolCallStart(text, startIndex) {
  let cursor = startIndex;
  while (cursor < text.length) {
    const candidate = text.indexOf(TOOL_CALL_OPEN, cursor);
    if (candidate === -1) return -1;

    const after = text[candidate + TOOL_CALL_OPEN.length];
    if (after === undefined || after === '>' || /\s/.test(after)) {
      return candidate;
    }
    cursor = candidate + TOOL_CALL_OPEN.length;
  }
  return -1;
}

// 从 bodyStart 起用 depth 配对找到与当前块匹配的 </tool_call> 结束位置。
// 遇到嵌套的 <tool_call 起始则 depth+1（并标记 sawNested），遇到 </tool_call> 则 depth-1。
// depth 归零时返回结束位置；若始终配不平返回文本末尾并标 malformed。
function findMatchingToolCallEnd(text, bodyStart) {
  let depth = 1;
  let cursor = bodyStart;
  let sawNested = false;

  while (cursor < text.length) {
    const nextStart = findNextToolCallStart(text, cursor);
    const nextClose = text.indexOf(TOOL_CALL_CLOSE, cursor);

    if (nextClose === -1) return { end: text.length, malformed: true };

    if (nextStart !== -1 && nextStart < nextClose) {
      sawNested = true;
      depth += 1;
      cursor = nextStart + TOOL_CALL_OPEN.length;
      continue;
    }

    depth -= 1;
    cursor = nextClose + TOOL_CALL_CLOSE.length;
    if (depth === 0) return { end: cursor, malformed: sawNested };
  }

  return { end: text.length, malformed: true };
}

// 扫描全文，返回所有顶层 <tool_call> 块（含起止、属性文本、正文、摘录与 malformed 标志）。
function scanToolCallBlocks(text) {
  const blocks = [];
  let cursor = 0;

  while (cursor < text.length) {
    const start = findNextToolCallStart(text, cursor);
    if (start === -1) break;

    const openEnd = text.indexOf('>', start);
    if (openEnd === -1) {
      // 起始标签未闭合 => 整块 malformed，扫描到此结束。
      blocks.push({
        start,
        end: text.length,
        attributeText: '',
        bodyText: '',
        excerpt: truncateExcerpt(text.slice(start)),
        malformed: true,
      });
      break;
    }

    const matched = findMatchingToolCallEnd(text, openEnd + 1);
    const end = matched.end;
    const closeStart = end - TOOL_CALL_CLOSE.length;

    blocks.push({
      start,
      end,
      attributeText: text.slice(start + TOOL_CALL_OPEN.length, openEnd),
      bodyText: text.slice(openEnd + 1, Math.max(openEnd + 1, closeStart)),
      excerpt: truncateExcerpt(text.slice(start, end)),
      malformed: matched.malformed,
    });
    cursor = end;
  }

  return blocks;
}

// 从扫描到的块构建 calls 与 diagnostics。合法块进 calls，非法块单独记诊断，互不影响
// （满足需求 10.4：混合块不整体丢弃）。
function buildParsingResult(blocks, nameSet) {
  const calls = [];
  const diagnostics = [];
  const seenCallIds = new Set();

  for (const block of blocks) {
    const parsedAttributes = parseAttributes(block.attributeText);
    const attributes = parsedAttributes.attributes;
    const rawCallId = attributes.id ? attributes.id.trim() : '';
    const toolName = (attributes.name ? attributes.name.trim() : '') || null;
    const callIdOrNull = rawCallId.length > 0 ? rawCallId : null;

    if (block.malformed) {
      diagnostics.push({ callId: callIdOrNull, toolName, reason: 'malformed_block', excerpt: block.excerpt });
      continue;
    }
    if (parsedAttributes.malformed) {
      diagnostics.push({ callId: callIdOrNull, toolName, reason: 'malformed_attributes', excerpt: block.excerpt });
      continue;
    }
    if (!toolName) {
      diagnostics.push({ callId: callIdOrNull, toolName: null, reason: 'missing_tool_name', excerpt: block.excerpt });
      continue;
    }
    if (!isValidToolName(toolName)) {
      diagnostics.push({ callId: callIdOrNull, toolName, reason: 'invalid_tool_name', excerpt: block.excerpt });
      continue;
    }
    if (!rawCallId || rawCallId.length === 0) {
      diagnostics.push({ callId: null, toolName, reason: 'missing_call_id', excerpt: block.excerpt });
      continue;
    }

    const callId = rawCallId;

    if (seenCallIds.has(callId)) {
      diagnostics.push({ callId, toolName, reason: 'duplicate_call_id', excerpt: block.excerpt });
      continue;
    }
    if (nameSet && !nameSet.has(toolName)) {
      diagnostics.push({ callId, toolName, reason: 'tool_not_registered', excerpt: block.excerpt });
      continue;
    }

    let parsedBody;
    try {
      parsedBody = JSON.parse(block.bodyText.trim());
    } catch (_) {
      diagnostics.push({ callId, toolName, reason: 'json_parse_failed', excerpt: block.excerpt });
      continue;
    }

    // ── body 向后兼容宽松规则（单点处理）──
    // 现有文本协议正文是「裸 JSON」：<tool_call ...>{参数对象}</tool_call> 直接就是参数对象；
    // 而 TavernHeadless 要求 {args:{...}} 包一层。为兼容既有 prompt 与弱模型习惯，这里统一采用宽松规则：
    //   - 顶层含对象 args（parsedBody.args 为普通对象）=> 取 parsedBody.args（TavernHeadless 风格）；
    //   - 否则整个对象当作 args（裸 JSON 向后兼容）。
    // 仅当 body 根本不是普通对象（数组 / 字符串 / 数字 / null）时才判 missing_args_field。
    if (!isPlainRecord(parsedBody)) {
      diagnostics.push({ callId, toolName, reason: 'missing_args_field', excerpt: block.excerpt });
      continue;
    }
    const args = isPlainRecord(parsedBody.args) ? parsedBody.args : parsedBody;

    seenCallIds.add(callId);
    calls.push({ callId, toolName, args });
  }

  return { calls, diagnostics };
}

/**
 * 解析文本里的 <tool_call> 块为归一工具调用。
 * @param {string} text 模型输出文本
 * @param {Set<string>|string[]|null} [allowedToolNames] 已注册工具名集合；省略/为 null 时不做注册校验
 * @returns {{calls:Array<{callId:string,toolName:string,args:object}>,
 *            diagnostics:Array<{callId:string|null,toolName:string|null,reason:string,excerpt:string}>,
 *            stats:{blockCount:number,acceptedCount:number,rejectedCount:number}}}
 */
export function parseToolCalls(text, allowedToolNames) {
  const source = typeof text === 'string' ? text : '';
  const nameSet = toNameSet(allowedToolNames);
  const blocks = scanToolCallBlocks(source);
  const { calls, diagnostics } = buildParsingResult(blocks, nameSet);
  return {
    calls,
    diagnostics,
    stats: {
      blockCount: blocks.length,
      acceptedCount: calls.length,
      rejectedCount: blocks.length - calls.length,
    },
  };
}

/**
 * 剥离所有已识别的 <tool_call> 块，返回供用户展示的纯旁白文本。
 * 块之外的文本原样保留（仅整体首尾 trim）。
 * @param {string} text
 * @returns {string}
 */
export function stripToolCallBlocks(text) {
  const source = typeof text === 'string' ? text : '';
  const blocks = scanToolCallBlocks(source);
  if (blocks.length === 0) return source.trim();

  let cursor = 0;
  let output = '';
  for (const block of blocks) {
    output += source.slice(cursor, block.start);
    cursor = block.end;
  }
  output += source.slice(cursor);
  return output.trim();
}

/**
 * 把工具调用集合序列化为文本协议字符串，与 parseToolCalls 构成往返对（需求 10.6）。
 * 序列化侧统一用 {args:{...}} 包一层：这样无论 args 本身是否含名为 `args` 的键，
 * parseToolCalls 的宽松规则都能无损取回原 args（避免裸 JSON 在 args 恰含对象型 args 键时错取）。
 * @param {Array<{callId:string,toolName:string,args?:object}>} calls
 * @returns {string}
 */
export function serializeToolCalls(calls) {
  if (!Array.isArray(calls)) return '';
  return calls
    .map((call) => {
      const callId = call && call.callId != null ? String(call.callId) : '';
      const toolName = call && call.toolName != null ? String(call.toolName) : '';
      const args = call && isPlainRecord(call.args) ? call.args : {};
      const body = JSON.stringify({ args });
      return `${TOOL_CALL_OPEN} id="${callId}" name="${toolName}">${body}${TOOL_CALL_CLOSE}`;
    })
    .join('\n');
}
