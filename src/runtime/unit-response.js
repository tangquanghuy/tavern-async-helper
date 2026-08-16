// runtime/unit-response.js — pure response protocol, recursive schema and validation.
import { PATCH_ENVELOPE_PROMPT, RESPONSE_MODE_JSON_PATCH, RESPONSE_MODES, unitResponseFields } from '../config/defaults.js';

function error(code, path, message) {
  return { code, path: path || '', message: String(message || code) };
}

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function ensurePatchValueAny(fields) {
  return (Array.isArray(fields) ? fields : []).map((field) => {
    if (!field || field.type !== 'array' || !field.items || field.items.type !== 'object') return field;
    const props = Array.isArray(field.items.properties) ? field.items.properties : [];
    const keys = new Set(props.map(item => item && item.key));
    if (!keys.has('op') || !keys.has('path')) return field;
    return {
      ...field,
      items: {
        ...field.items,
        properties: props.map(item => (
          item && item.key === 'value' && item.type !== 'any' ? { ...item, type: 'any', required: false } : item
        )),
      },
    };
  });
}

function repairColonKeys(value, repairs, path = '') {
  if (Array.isArray(value)) return value.map((item, index) => repairColonKeys(item, repairs, `${path}[${index}]`));
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    const cleaned = String(key).replace(/[:：]+\s*$/, '').trim();
    const nextKey = cleaned || key;
    if (nextKey !== key) repairs.push(`normalized_key:${path ? `${path}.` : ''}${key}`);
    const repaired = repairColonKeys(child, repairs, path ? `${path}.${nextKey}` : nextKey);
    if (Object.prototype.hasOwnProperty.call(out, nextKey) && nextKey !== key) continue;
    out[nextKey] = repaired;
  }
  return out;
}

function nodeHasAny(node) {
  const type = node && node.type;
  if (type === 'any') return true;
  // map 的键名由剧情决定，schema 只能用 additionalProperties 描述，无法走严格模式。
  if (type === 'map') return true;
  if (type === 'array' && node.items) return nodeHasAny(node.items);
  if (type === 'object') return (Array.isArray(node.properties) ? node.properties : []).some(nodeHasAny);
  return false;
}

function schemaForNode(node = {}) {
  const type = ['string', 'number', 'boolean', 'array', 'object', 'map', 'any'].includes(node.type) ? node.type : 'string';
  if (type === 'any') {
    return {
      anyOf: [
        { type: 'string' },
        { type: 'number' },
        { type: 'boolean' },
        { type: 'array' },
        { type: 'object' },
        { type: 'null' },
      ],
    };
  }
  if (type === 'array') return { type: 'array', items: schemaForNode(node.items || { type: 'string' }) };
  if (type === 'map') return { type: 'object', additionalProperties: schemaForNode(node.values || { type: 'string' }) };
  if (type === 'object') {
    const properties = {};
    const required = [];
    for (const item of Array.isArray(node.properties) ? node.properties : []) {
      const key = String(item && item.key || '').trim();
      if (!key) continue;
      properties[key] = schemaForNode(item);
      if (item.required !== false) required.push(key);
    }
    return { type: 'object', properties, required, additionalProperties: false };
  }
  return { type };
}

function buildUnitJsonSchema(fields = [], options = {}) {
  const normalized = ensurePatchValueAny(unitResponseFields(fields, options.responseMode));
  const properties = {};
  const required = [];
  for (const field of normalized) {
    const key = String(field && field.key || '').trim();
    if (!key) continue;
    properties[key] = schemaForNode(field);
    if (field.required !== false) required.push(key);
  }
  const hasAny = normalized.some(nodeHasAny);
  return {
    name: String(options.name || 'acu_unit_output'),
    strict: !hasAny,
    value: { type: 'object', properties, required, additionalProperties: false },
  };
}

function validateNode(value, node, path, errors) {
  const type = ['string', 'number', 'boolean', 'array', 'object', 'map', 'any'].includes(node && node.type) ? node.type : 'string';
  if (type === 'any') return;
  if (type === 'string') {
    if (typeof value !== 'string') errors.push(error('type_mismatch', path, 'Expected string'));
    return;
  }
  if (type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) errors.push(error('type_mismatch', path, 'Expected finite number'));
    return;
  }
  if (type === 'boolean') {
    if (typeof value !== 'boolean') errors.push(error('type_mismatch', path, 'Expected boolean'));
    return;
  }
  if (type === 'array') {
    if (!Array.isArray(value)) { errors.push(error('type_mismatch', path, 'Expected array')); return; }
    const items = node && node.items || { type: 'string' };
    value.forEach((item, index) => validateNode(item, items, `${path}[${index}]`, errors));
    return;
  }
  if (type === 'map') {
    if (!isPlainObject(value)) { errors.push(error('type_mismatch', path, 'Expected object')); return; }
    const values = node && node.values || { type: 'string' };
    for (const [key, child] of Object.entries(value)) {
      validateNode(child, values, path ? `${path}.${key}` : key, errors);
    }
    return;
  }
  if (!isPlainObject(value)) { errors.push(error('type_mismatch', path, 'Expected object')); return; }
  const props = Array.isArray(node && node.properties) ? node.properties : [];
  const allowed = new Set();
  for (const prop of props) {
    const key = String(prop && prop.key || '').trim();
    if (!key) continue;
    allowed.add(key);
    const childPath = path ? `${path}.${key}` : key;
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      if (prop.required !== false) errors.push(error('required_field_missing', childPath, 'Required field is missing'));
      continue;
    }
    validateNode(value[key], prop, childPath, errors);
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) errors.push(error('additional_field', path ? `${path}.${key}` : key, 'Additional field is not allowed'));
  }
}

function validateUnitFields(value, fields = []) {
  const errors = [];
  if (!isPlainObject(value)) return { valid: false, errors: [error('root_not_object', '', 'Unit output root must be an object')] };
  const allowed = new Set();
  for (const field of ensurePatchValueAny(fields)) {
    const key = String(field && field.key || '').trim();
    if (!key) continue;
    allowed.add(key);
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      if (field.required !== false) errors.push(error('required_field_missing', key, 'Required field is missing'));
      continue;
    }
    validateNode(value[key], field, key, errors);
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) errors.push(error('additional_field', key, 'Additional field is not allowed'));
  }
  return { valid: errors.length === 0, errors };
}

function formatUnitResponseErrors(errors = []) {
  return (Array.isArray(errors) ? errors : [])
    .map((item) => {
      const code = String(item && item.code || 'unknown');
      const path = item && item.path ? `(${item.path})` : '';
      const message = item && item.message && item.message !== code ? `: ${item.message}` : '';
      return `${code}${path}${message}`;
    })
    .join(', ');
}

function stringifyGeneratedRaw(raw) {
  if (raw == null) return '';
  if (typeof raw === 'string') return raw;
  try { return JSON.stringify(raw, null, 2); }
  catch (_) { return String(raw); }
}

function textFromContentParts(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === 'string') return part;
      if (!part || typeof part !== 'object') return '';
      if (typeof part.text === 'string') return part.text;
      if (typeof part.content === 'string') return part.content;
      return '';
    }).join('');
  }
  if (content && typeof content === 'object') return stringifyGeneratedRaw(content);
  return '';
}

function extractGeneratedText(raw) {
  if (raw == null) return '';
  if (typeof raw === 'string') return raw;
  if (typeof raw !== 'object') return String(raw);

  if (Array.isArray(raw.choices) && raw.choices.length) {
    const choice = raw.choices[0] || {};
    const message = choice.message || {};
    const fromMessage = textFromContentParts(message.content);
    if (fromMessage) return fromMessage;
    if (typeof choice.text === 'string' && choice.text) return choice.text;
    if (typeof message.reasoning_content === 'string' && message.reasoning_content) return message.reasoning_content;
  }

  if (Object.prototype.hasOwnProperty.call(raw, 'content')) {
    const fromContent = textFromContentParts(raw.content);
    if (fromContent) return fromContent;
  }
  if (typeof raw.text === 'string' && raw.text) return raw.text;
  if (typeof raw.message === 'string' && raw.message) return raw.message;
  if (typeof raw.response === 'string' && raw.response) return raw.response;
  return stringifyGeneratedRaw(raw);
}

function countLiteral(text, literal) {
  let count = 0;
  let offset = 0;
  while ((offset = text.indexOf(literal, offset)) >= 0) { count += 1; offset += literal.length; }
  return count;
}

function stripSingleJsonFence(text) {
  const match = String(text || '').trim().match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i);
  return match ? match[1].trim() : null;
}

function extractTaggedBlock(text, name) {
  const re = new RegExp(`<\\s*${name}\\s*>([\\s\\S]*?)<\\s*/\\s*${name}\\s*>`, 'i');
  const match = String(text || '').match(re);
  return match ? match[1] : null;
}

function extractAllTaggedBlocks(text, name) {
  const re = new RegExp(`<\\s*${name}\\s*>([\\s\\S]*?)<\\s*/\\s*${name}\\s*>`, 'gi');
  const out = [];
  let match;
  while ((match = re.exec(String(text || ''))) !== null) out.push(match[1]);
  return out;
}

function extractJsonTaggedBlock(text, name) {
  const src = String(text || '');
  const blocks = extractAllTaggedBlocks(src, name);
  const jsonLike = blocks.filter(block => /^\s*\{/.test(block));
  if (jsonLike.length) return jsonLike[jsonLike.length - 1];
  const openRe = new RegExp(`<\\s*${name}\\s*>`, 'gi');
  const closeRe = new RegExp(`<\\s*/\\s*${name}\\s*>`, 'gi');
  let lastOpen = -1;
  let match;
  while ((match = openRe.exec(src)) !== null) lastOpen = match.index + match[0].length;
  let lastClose = -1;
  while ((match = closeRe.exec(src)) !== null) lastClose = match.index;
  if (lastOpen >= 0 && lastClose > lastOpen) {
    const slice = src.slice(lastOpen, lastClose);
    if (/^\s*\{/.test(slice)) return slice;
  }
  return blocks.length ? blocks[blocks.length - 1] : null;
}

function stripThinkingBlocks(text) {
  return String(text || '').replace(/<\s*(?:thinking|think)\s*>[\s\S]*?<\s*\/\s*(?:thinking|think)\s*>/gi, '');
}

// json_patch 约定：可选 <thinking>，JSON 包在 <world_update> 里。也兼容裸 JSON / 代码围栏。
// 思考区常会复述「不可出现于 <world_update> 区域」，必须先剥思考再取块，否则会把说明文字当成 JSON。
function unwrapJsonCandidate(text) {
  const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  const thinking = String(extractTaggedBlock(raw, 'thinking') || extractTaggedBlock(raw, 'think') || '').trim();
  const withoutThinking = stripThinkingBlocks(raw);
  const update = extractJsonTaggedBlock(withoutThinking, 'world_update')
    || extractJsonTaggedBlock(raw, 'world_update');
  const candidate = update != null ? update.trim() : withoutThinking.trim();
  return { candidate, thinking, wrapped: update != null };
}

function parseJsonObject(text, { allowRepair = true } = {}) {
  const unwrapped = unwrapJsonCandidate(text);
  let candidate = unwrapped.candidate;
  const repairs = [];
  if (unwrapped.wrapped) repairs.push('unwrapped_world_update');
  if (unwrapped.thinking) repairs.push('stripped_thinking');
  if (allowRepair) {
    const unfenced = stripSingleJsonFence(candidate);
    if (unfenced !== null) { candidate = unfenced; repairs.push('removed_json_fence'); }
  }
  let value;
  try { value = JSON.parse(candidate); }
  catch (cause) { return { ok: false, errors: [error('invalid_json', '', cause && cause.message || 'Invalid JSON')], repairs }; }
  if (!isPlainObject(value)) return { ok: false, errors: [error('root_not_object', '', 'JSON root must be an object')], repairs };
  if (allowRepair) {
    const repaired = repairColonKeys(value, repairs);
    return { ok: true, value: repaired, errors: [], repairs };
  }
  return { ok: true, value, errors: [], repairs };
}

function trimProtocolNewlines(text) {
  let out = String(text == null ? '' : text);
  if (out.startsWith('\r\n')) out = out.slice(2);
  else if (out.startsWith('\n')) out = out.slice(1);
  if (out.endsWith('\r\n')) out = out.slice(0, -2);
  else if (out.endsWith('\n')) out = out.slice(0, -1);
  return out;
}

function parseDualBlock(text, options = {}) {
  const raw = String(text == null ? '' : text).replace(/^\uFEFF/, '');
  const tags = ['<content>', '</content>', '<unit_output>', '</unit_output>'];
  for (const tag of tags) {
    if (countLiteral(raw, tag) !== 1) return { ok: false, errors: [error('tag_count_invalid', '', `Expected exactly one ${tag}`)], repairs: [] };
  }
  const match = raw.match(/^\s*<content>([\s\S]*?)<\/content>\s*<unit_output>([\s\S]*?)<\/unit_output>\s*$/);
  if (!match) return { ok: false, errors: [error('dual_block_structure_invalid', '', 'Expected content block followed by final unit_output block with only whitespace outside')], repairs: [] };
  const parsed = parseJsonObject(match[2], options);
  if (!parsed.ok) return { ok: false, errors: parsed.errors.map(item => ({ ...item, path: item.path ? `unit_output.${item.path}` : 'unit_output' })), repairs: parsed.repairs };
  return { ok: true, contentText: trimProtocolNewlines(match[1]), unitFields: parsed.value, errors: [], repairs: parsed.repairs };
}

function parseUnitResponse(input = {}) {
  const unitId = String(input.unitId || '');
  const responseMode = RESPONSE_MODES.includes(input.responseMode) ? input.responseMode : 'json';
  const rawText = typeof input.rawText === 'string' ? input.rawText : String(input.rawText == null ? '' : input.rawText);
  const fields = Array.isArray(input.fields) ? input.fields : [];
  const result = { unitId, responseMode, contentText: '', unitFields: {}, rawText, valid: false, errors: [], repairs: [] };

  if (responseMode === 'text') {
    result.contentText = rawText;
    result.valid = true;
    return result;
  }

  const parsed = responseMode === 'dual_block'
    ? parseDualBlock(rawText, { allowRepair: input.allowRepair !== false })
    : parseJsonObject(rawText, { allowRepair: input.allowRepair !== false });
  if (!parsed.ok) {
    result.errors = parsed.errors;
    result.repairs = parsed.repairs || [];
    return result;
  }
  result.contentText = responseMode === 'dual_block' ? parsed.contentText : unwrapJsonCandidate(rawText).thinking;
  result.unitFields = responseMode === 'dual_block' ? parsed.unitFields : parsed.value;
  result.repairs = parsed.repairs || [];
  const checked = validateUnitFields(result.unitFields, unitResponseFields(fields, responseMode));
  result.valid = checked.valid;
  result.errors = checked.errors;
  return result;
}

function fieldNote(field) {
  const required = field && field.required === false ? '可空' : '必填';
  const desc = String(field && field.desc || '').trim();
  return desc ? `${required}。${desc}` : required;
}

function padComment(code, note, indent) {
  const prefix = `${indent}${code}`;
  if (!note) return prefix;
  const minCol = Math.max(34, indent.length + 18);
  const spaces = prefix.length >= minCol ? '  ' : ' '.repeat(minCol - prefix.length);
  return `${prefix}${spaces}${note}`;
}

function describeField(field, indent = '', options = {}) {
  const key = String(field && field.key || '').trim();
  const type = ['string', 'number', 'boolean', 'array', 'object', 'map', 'any'].includes(field && field.type) ? field.type : 'string';
  // map 的取值节点说明已经写在 map 那一行上，占位行再挂一遍只是噪音。
  const note = options.hideNote ? '' : fieldNote(field);
  const comment = (text) => (note ? text : '');
  if (type === 'any') return padComment(`${key}: any`, comment(`任意JSON，${note}`), indent);

  if (type === 'map') {
    const keyName = String(field && field.keyName || '').trim() || '名称';
    const values = field.values || { type: 'string' };
    return [
      padComment(`${key}: {`, comment(`按 ${keyName} 索引的集合，${note}`), indent),
      describeField({ ...values, key: `[${keyName}]` }, `${indent}  `, { hideNote: true }),
      `${indent}}`,
    ].join('\n');
  }

  if (type === 'object') {
    const props = Array.isArray(field.properties) ? field.properties : [];
    const lines = [padComment(`${key}: {`, comment(`对象，${note}`), indent)];
    for (const item of props) lines.push(describeField(item, `${indent}  `));
    lines.push(`${indent}}`);
    return lines.join('\n');
  }

  if (type === 'array') {
    const items = field.items || { type: 'string' };
    const itemType = ['string', 'number', 'boolean', 'array', 'object'].includes(items.type) ? items.type : 'string';
    if (itemType === 'object') {
      const props = Array.isArray(items.properties) ? items.properties : [];
      const lines = [padComment(`${key}: [`, comment(`对象数组，${note}`), indent)];
      lines.push(`${indent}  {`);
      for (const item of props) lines.push(describeField(item, `${indent}    `));
      lines.push(`${indent}  }`);
      lines.push(`${indent}]`);
      return lines.join('\n');
    }
    return padComment(`${key}: [${itemType}]`, comment(`数组，${note}`), indent);
  }

  return padComment(`${key}: ${type}`, note, indent);
}

const BRACKET_LEGEND = '花括号 {} 是对象，方括号 [] 是数组，{[名称]: …} 是按名索引的集合，标 any 的字段可写任意 JSON。';

// 树内先按 0 缩进排版，再整体缩进，这样注释列不会被外层 YAML 的缩进推歪。
function renderFieldTree(fields, indent = '') {
  const tree = ['{', fields.map(item => describeField(item, '  ')).join('\n'), '}'].join('\n');
  if (!indent) return tree;
  return tree.split('\n').map(line => (line ? `${indent}${line}` : line)).join('\n');
}

function compactTypeExpr(field) {
  const type = ['string', 'number', 'boolean', 'array', 'object', 'map', 'any'].includes(field && field.type) ? field.type : 'string';
  if (type === 'map') {
    const keyName = String(field && field.keyName || '').trim() || '名称';
    return `{[${keyName}]:${compactTypeExpr(field.values || { type: 'string' })}}`;
  }
  if (type === 'object') {
    const props = Array.isArray(field && field.properties) ? field.properties : [];
    return `{${props.map(item => {
      const key = String(item && item.key || '').trim();
      if (!key) return '';
      const inner = compactTypeExpr(item);
      return inner === 'str' ? key : `${key}:${inner}`;
    }).filter(Boolean).join(';')}}`;
  }
  if (type === 'array') {
    const items = (field && field.items) || { type: 'string' };
    if (items.type === 'object') return `[${compactTypeExpr(items)}]`;
    if (items.type === 'number') return 'num[]';
    if (items.type === 'boolean') return 'bool[]';
    return 'str[]';
  }
  if (type === 'number') return 'num';
  if (type === 'boolean') return 'bool';
  if (type === 'any') return 'any';
  return 'str';
}

function renderCheckItems(text, indent) {
  const desc = String(text || '').trim();
  if (!desc) return [];
  return desc.split(/[。；;\n]/).map(item => item.trim()).filter(Boolean).map(item => `${indent}- ${item}`);
}

function renderPathChecks(field, indent = '', keyOverride = '', options = {}) {
  const key = String(keyOverride || (field && field.key) || '').trim();
  if (!key) return '';
  const type = ['string', 'number', 'boolean', 'array', 'object', 'map', 'any'].includes(field && field.type) ? field.type : 'string';
  const lines = [`${indent}${key}:`];
  if (!options.skipType) {
    if (options.alias) lines.push(`${indent}  type: *${options.alias}`);
    else if (type === 'map' || type === 'object' || type === 'array') lines.push(`${indent}  type: "${compactTypeExpr(field)}"`);
    else lines.push(`${indent}  type: ${compactTypeExpr(field)}`);
  }
  const checks = renderCheckItems(field && field.desc, `${indent}    `);
  if (checks.length) {
    lines.push(`${indent}  check:`);
    lines.push(...checks);
  }
  if (type === 'map') {
    const keyName = String(field && field.keyName || '').trim() || '名称';
    const values = field.values || { type: 'string' };
    const valueType = ['string', 'number', 'boolean', 'array', 'object', 'map', 'any'].includes(values.type) ? values.type : 'string';
    const child = renderPathChecks(values, `${indent}  `, `"{${keyName}}"`, {
      skipType: valueType === 'object' || valueType === 'map',
    });
    if (child) lines.push(child);
  }
  if (type === 'object') {
    for (const item of Array.isArray(field.properties) ? field.properties : []) {
      const child = renderPathChecks(item, `${indent}  `);
      if (child) lines.push(child);
    }
  }
  if (type === 'array' && field.items && field.items.type === 'object') {
    for (const item of Array.isArray(field.items.properties) ? field.items.properties : []) {
      const child = renderPathChecks(item, `${indent}  `);
      if (child) lines.push(child);
    }
  }
  return lines.join('\n');
}

// 结构定义：照创世回廊，先给压缩 type 别名，再给每条路径的 check。
function renderBusinessFieldBlock(fields) {
  const list = Array.isArray(fields) ? fields : [];
  const aliases = [];
  const trees = [];
  for (const field of list) {
    const key = String(field && field.key || '').trim();
    if (!key) continue;
    const alias = `S_${key}`;
    aliases.push(`  ${key}: &${alias} "${compactTypeExpr(field)}"`);
    trees.push(renderPathChecks(field, '  ', '', { alias }));
  }
  return ['结构定义:', ...aliases, '', ...trees].join('\n');
}

function buildUnitOutputContract(unitOrFields, responseMode) {
  const sub = unitOrFields && unitOrFields.impl && unitOrFields.impl.sub;
  const declared = ensurePatchValueAny(Array.isArray(unitOrFields) ? unitOrFields : (sub && sub.format && sub.format.fields) || []);
  const mode = RESPONSE_MODES.includes(responseMode) ? responseMode : (sub && sub.responseMode) || 'json';
  if (mode === 'text') return '';

  if (mode === RESPONSE_MODE_JSON_PATCH) {
    const blocks = [];
    if (declared.length) blocks.push(renderBusinessFieldBlock(declared));
    blocks.push(PATCH_ENVELOPE_PROMPT);
    return blocks.join('\n\n');
  }

  if (!declared.length) return '';
  return [
    `返回字段结构如下。${BRACKET_LEGEND}没有更新的数组填 []。不要输出未列出的字段，也不要输出 __pk__。`,
    renderFieldTree(declared),
  ].join('\n');
}

export {
  buildUnitJsonSchema,
  buildUnitOutputContract,
  extractGeneratedText,
  formatUnitResponseErrors,
  parseDualBlock,
  parseJsonObject,
  parseUnitResponse,
  schemaForNode,
  stringifyGeneratedRaw,
  validateUnitFields,
};
