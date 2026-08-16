// 配置 Agent LLM 适配器测试（阶段 3）：mock generateRaw，验证 provider→canonical 归一与历史转换。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLlm, parseLlmResponse, messagesToOrderedPrompts } from '../src/agent/llm.js';
import { buildTextProtocolPrompt } from '../src/agent/prompt.js';

test('parseLlmResponse：纯字符串', () => {
  const r = parseLlmResponse('你好');
  assert.equal(r.text, '你好');
  assert.deepEqual(r.toolCalls, []);
});

test('parseLlmResponse：{content, tool_calls} 形态', () => {
  const r = parseLlmResponse({ content: '调工具', tool_calls: [{ id: 'a', function: { name: 'list_units', arguments: '{}' } }] });
  assert.equal(r.text, '调工具');
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].name, 'list_units');
  assert.deepEqual(r.toolCalls[0].args, {});
});

test('parseLlmResponse：OpenAI choices 结构 + JSON 字符串 args', () => {
  const raw = { choices: [{ message: { content: '', tool_calls: [{ id: 'x', function: { name: 'get_unit', arguments: '{"id":"r"}' } }] } }] };
  const r = parseLlmResponse(raw);
  assert.equal(r.toolCalls[0].name, 'get_unit');
  assert.deepEqual(r.toolCalls[0].args, { id: 'r' });
});

test('parseLlmResponse：args 已是对象 / 非法 JSON 兜底为 {}', () => {
  assert.deepEqual(parseLlmResponse({ tool_calls: [{ name: 'f', args: { a: 1 } }] }).toolCalls[0].args, { a: 1 });
  assert.deepEqual(parseLlmResponse({ tool_calls: [{ name: 'f', arguments: '不是json' }] }).toolCalls[0].args, {});
});

test('parseLlmResponse：缺 id 自动补', () => {
  const r = parseLlmResponse({ tool_calls: [{ function: { name: 'a' } }, { function: { name: 'b' } }] });
  assert.equal(r.toolCalls[0].id, 'call_0');
  assert.equal(r.toolCalls[1].id, 'call_1');
});

test('messagesToOrderedPrompts：tool 角色降级为可读 user 片段；assistant 工具调用不序列化成文本', () => {
  const ps = messagesToOrderedPrompts([
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: '好', toolCalls: [{ name: 'list_units', args: {} }] },
    { role: 'tool', name: 'list_units', content: '{"ok":true}' },
  ]);
  assert.equal(ps[0].role, 'system');
  // assistant 只保留自然语言旁白，不把 toolCalls 拼成「[调用工具] ...」（防止模型模仿文本调用工具）
  assert.equal(ps[2].role, 'assistant');
  assert.equal(ps[2].content, '好');
  assert.ok(!/\[调用工具\]/.test(ps[2].content), '不应出现 [调用工具] 文本');
  // tool 结果降级为 user，数据保留供模型参考
  assert.equal(ps[3].role, 'user');
  assert.ok(/工具结果 list_units/.test(ps[3].content));
});

test('messagesToOrderedPrompts：无旁白的纯工具调用 assistant 轮次被跳过', () => {
  const ps = messagesToOrderedPrompts([
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: '', toolCalls: [{ name: 'inspect_scheme', args: {} }] },
    { role: 'tool', name: 'inspect_scheme', content: '{}' },
  ]);
  // 空旁白的 assistant 被跳过；只剩 user + 工具结果(降级为 user) → 合并为 1 条
  assert.ok(!ps.some(p => p.role === 'assistant'), '空旁白 assistant 轮次应被跳过');
});

test('messagesToOrderedPrompts：相邻同 role 合并', () => {
  const ps = messagesToOrderedPrompts([
    { role: 'user', content: 'a' },
    { role: 'user', content: 'b' },
  ]);
  assert.equal(ps.length, 1);
  assert.equal(ps[0].content, 'a\nb');
});

test('createLlm：把 specs 转 request.tools 并调 generateRaw', async () => {
  let captured = null;
  const generateRaw = async (req) => { captured = req; return { content: 'ok', tool_calls: [{ function: { name: 'finish', arguments: '{"summary":"s"}' } }] }; };
  const llm = createLlm({ url: 'u', key: 'k', model: 'm' }, { generateRaw, buildCustomApi: p => ({ apiurl: p.url, key: p.key, model: p.model }) });
  const r = await llm([{ role: 'user', content: 'x' }], [{ type: 'function', function: { name: 'finish', description: 'd', parameters: {} } }]);
  assert.equal(captured.tools.length, 1);
  assert.equal(captured.tool_choice, 'auto');
  assert.equal(captured.custom_api.model, 'm');
  assert.equal(r.toolCalls[0].name, 'finish');
  assert.deepEqual(r.toolCalls[0].args, { summary: 's' });
});

test('createLlm：无工具时不带 tools 字段', async () => {
  let captured = null;
  const generateRaw = async (req) => { captured = req; return 'hi'; };
  const llm = createLlm({}, { generateRaw });
  await llm([{ role: 'user', content: 'x' }], []);
  assert.equal(captured.tools, undefined);
});

test('createLlm：把 AbortSignal 传给 generateRaw，并在 abort 后立即结束等待', async () => {
  let captured = null;
  const ac = new AbortController();
  const generateRaw = async (req) => {
    captured = req;
    return new Promise(() => {});
  };
  const llm = createLlm({}, { generateRaw });
  const p = llm([{ role: 'user', content: 'x' }], [], { signal: ac.signal });
  assert.equal(captured.signal, ac.signal);
  ac.abort();
  await assert.rejects(p, /generation aborted/);
});

test('createLlm 缺 generateRaw → 抛错', () => {
  assert.throws(() => createLlm({}, {}), /generateRaw/);
});

// ===== 任务 2：文本协议兜底轨道改用 protocol-parser（parseToolCalls）接入 =====
// 说明：解析器本身的属性/边界测试见 test/protocol-parser.test.mjs；
//      这里只验证 llm.js 的集成契约——原生优先、无原生时走 parseToolCalls、诊断透出、字段归一。

test('parseLlmResponse：无原生 tool_calls 时回退 parseToolCalls（<tool_call> 块）', () => {
  const r = parseLlmResponse({ content: '动手了 <tool_call id="c1" name="list_units">{}</tool_call>' });
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].id, 'c1');
  assert.equal(r.toolCalls[0].name, 'list_units');
  assert.deepEqual(r.toolCalls[0].args, {});
  assert.equal(r.text, '动手了');
  assert.deepEqual(r.diagnostics, []);
});

test('parseLlmResponse：兜底把 callId/toolName/args 归一为循环层的 id/name/args', () => {
  const r = parseLlmResponse('先读 <tool_call id="c9" name="get_unit">{"id":"r"}</tool_call>');
  assert.deepEqual(r.toolCalls, [{ id: 'c9', name: 'get_unit', args: { id: 'r' } }]);
});

test('parseLlmResponse：坏块透出 diagnostics（缺 callId）', () => {
  const r = parseLlmResponse('<tool_call name="list_units">{}</tool_call>正常文本');
  assert.equal(r.toolCalls.length, 0);
  assert.equal(r.diagnostics.length, 1);
  assert.equal(r.diagnostics[0].reason, 'missing_call_id');
  assert.equal(r.text, '正常文本'); // 已识别块被剥离
});

test('parseLlmResponse：非法 JSON 块透出 json_parse_failed 诊断', () => {
  const r = parseLlmResponse('<tool_call id="c1" name="inspect_scheme">不是json</tool_call>正常文本');
  assert.equal(r.toolCalls.length, 0);
  assert.equal(r.diagnostics[0].reason, 'json_parse_failed');
  assert.equal(r.text, '正常文本');
});

test('parseLlmResponse：allowedToolNames 命中未注册工具 → tool_not_registered 诊断', () => {
  const r = parseLlmResponse('<tool_call id="c1" name="unknown_tool">{}</tool_call>', ['list_units']);
  assert.equal(r.toolCalls.length, 0);
  assert.equal(r.diagnostics[0].reason, 'tool_not_registered');
});

test('parseLlmResponse：混合合法/非法块，合法入 calls、非法记 diagnostics', () => {
  const r = parseLlmResponse('<tool_call id="c1" name="list_units">{}</tool_call><tool_call id="c1" name="get_unit">{}</tool_call>');
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].id, 'c1');
  assert.equal(r.diagnostics.length, 1);
  assert.equal(r.diagnostics[0].reason, 'duplicate_call_id');
});

test('parseLlmResponse：多个合法块 + args 带参', () => {
  const r = parseLlmResponse('<tool_call id="c1" name="get_unit">{"id":"r"}</tool_call><tool_call id="c2" name="validate">{}</tool_call>');
  assert.equal(r.toolCalls.length, 2);
  assert.deepEqual(r.toolCalls[0].args, { id: 'r' });
  assert.equal(r.toolCalls[1].name, 'validate');
});

test('parseLlmResponse：原生 tool_calls 优先于文本块，diagnostics 为空', () => {
  const r = parseLlmResponse({ content: '<tool_call id="c1" name="x">{}</tool_call>', tool_calls: [{ function: { name: 'list_units', arguments: '{}' } }] });
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].name, 'list_units'); // 用原生的，不解析文本块
  assert.deepEqual(r.diagnostics, []);
});

test('buildTextProtocolPrompt：列出工具与格式说明', () => {
  const specs = [
    { type: 'function', function: { name: 'list_units', description: '列出单元', parameters: { type: 'object', properties: {} } } },
    { type: 'function', function: { name: 'get_unit', description: '读单元', parameters: { type: 'object', properties: { id: {} }, required: ['id'] } } },
  ];
  const p = buildTextProtocolPrompt(specs);
  assert.match(p, /<tool_call/);
  assert.match(p, /list_units/);
  assert.match(p, /get_unit\(id\*\)/); // 必填参数带 *
});

test('createLlm textProtocol：不发原生 tools，注入格式系统提示', async () => {
  let captured = null;
  const generateRaw = async (req) => { captured = req; return { content: '<tool_call id="c1" name="finish">{"summary":"s"}</tool_call>' }; };
  const llm = createLlm({ model: 'weak' }, { generateRaw, textProtocol: true, buildTextProtocolPrompt });
  const r = await llm([{ role: 'user', content: 'x' }], [{ type: 'function', function: { name: 'finish', description: 'd', parameters: { type: 'object', properties: {} } } }]);
  assert.equal(captured.tools, undefined, '文本协议不应发原生 tools');
  assert.equal(captured.ordered_prompts[0].role, 'system');
  assert.match(captured.ordered_prompts[0].content, /工具调用格式/);
  assert.equal(r.toolCalls[0].name, 'finish');
});
