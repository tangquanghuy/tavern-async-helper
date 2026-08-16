import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUnitJsonSchema,
  buildUnitOutputContract,
  extractGeneratedText,
  formatUnitResponseErrors,
  parseUnitResponse,
  stringifyGeneratedRaw,
  validateUnitFields,
} from '../src/runtime/unit-response.js';

const fields = [
  { key: 'ok', type: 'boolean' },
  { key: 'records', type: 'array', items: { type: 'object', properties: [
    { key: 'id', type: 'string' },
    { key: 'score', type: 'number', required: false },
  ] } },
];

test('text 模式原样保留引号、换行、反斜杠、XML 和 JSON Patch', () => {
  const raw = '他说"好"\nC:\\tmp\n<patch>[{"op":"replace","path":"/x","value":1}]</patch>';
  const result = parseUnitResponse({ unitId: 'u', responseMode: 'text', rawText: raw, fields });
  assert.equal(result.valid, true);
  assert.equal(result.contentText, raw);
  assert.deepEqual(result.unitFields, {});
});

test('json 模式严格解析并递归校验对象数组', () => {
  const result = parseUnitResponse({
    unitId: 'u', responseMode: 'json', fields,
    rawText: JSON.stringify({ ok: true, records: [{ id: 'a', score: 2 }, { id: 'b' }] }),
  });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.contentText, '');
  assert.equal(result.unitFields.records.length, 2);
});

test('json 模式阻断缺字段、错类型和额外字段', () => {
  const result = parseUnitResponse({
    responseMode: 'json', fields,
    rawText: JSON.stringify({ ok: 'yes', records: [{ score: 'bad', extra: 1 }], extraRoot: true }),
  });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(e => e.code === 'type_mismatch' && e.path === 'ok'));
  assert.ok(result.errors.some(e => e.code === 'required_field_missing' && e.path === 'records[0].id'));
  assert.ok(result.errors.some(e => e.code === 'additional_field' && e.path === 'records[0].extra'));
  assert.ok(result.errors.some(e => e.code === 'additional_field' && e.path === 'extraRoot'));
});

test('校验错误摘要带上字段路径，避免只剩错误码无法定位', () => {
  const result = parseUnitResponse({
    responseMode: 'json', fields,
    rawText: JSON.stringify({ ok: true, records: [{ id: 'a', extra: 1 }], extraRoot: true }),
  });
  const text = formatUnitResponseErrors(result.errors);
  assert.ok(text.includes('additional_field(records[0].extra)'), text);
  assert.ok(text.includes('additional_field(extraRoot)'), text);
  assert.equal(formatUnitResponseErrors([]), '');
  assert.equal(formatUnitResponseErrors([{ code: 'root_not_object', path: '' }]), 'root_not_object');
  assert.match(
    formatUnitResponseErrors([{ code: 'invalid_json', path: '', message: 'Unexpected token x' }]),
    /invalid_json: Unexpected token x/,
  );
});

test('dual_block 分离 contentText 与 unitFields', () => {
  const raw = '<content>\n自然语言 "无需转义"\n第二行\\path\n</content>\n\n<unit_output>\n{"ok":true,"records":[{"id":"a"}]}\n</unit_output>';
  const result = parseUnitResponse({ unitId: 'u', responseMode: 'dual_block', rawText: raw, fields });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.contentText, '自然语言 "无需转义"\n第二行\\path');
  assert.deepEqual(result.unitFields, { ok: true, records: [{ id: 'a' }] });
});

test('dual_block 阻断标签缺失、重复、乱序和区块外文字', () => {
  const cases = [
    '<content>x</content>',
    '<content>x</content><content>y</content><unit_output>{"ok":true,"records":[]}</unit_output>',
    '<unit_output>{"ok":true,"records":[]}</unit_output><content>x</content>',
    'outside<content>x</content><unit_output>{"ok":true,"records":[]}</unit_output>',
    '<content>x</content><unit_output>{"ok":true,"records":[]}</unit_output>outside',
  ];
  for (const rawText of cases) assert.equal(parseUnitResponse({ responseMode: 'dual_block', rawText, fields }).valid, false, rawText);
});

test('确定性修复只移除单层 JSON 围栏，不修补缺失标签', () => {
  const json = parseUnitResponse({ responseMode: 'json', fields, rawText: '```json\n{"ok":true,"records":[]}\n```' });
  assert.equal(json.valid, true);
  assert.deepEqual(json.repairs, ['removed_json_fence']);

  const dual = parseUnitResponse({
    responseMode: 'dual_block', fields,
    rawText: '<content>x</content><unit_output>```json\n{"ok":true,"records":[]}\n```</unit_output>',
  });
  assert.equal(dual.valid, true);
  assert.deepEqual(dual.repairs, ['removed_json_fence']);

  const noRepair = parseUnitResponse({ responseMode: 'json', fields, allowRepair: false, rawText: '```json\n{"ok":true,"records":[]}\n```' });
  assert.equal(noRepair.valid, false);
});

test('非法 JSON 或根非对象时结果无成功字段', () => {
  for (const rawText of ['{bad', '[]', '"text"']) {
    const result = parseUnitResponse({ responseMode: 'json', fields, rawText });
    assert.equal(result.valid, false);
    assert.deepEqual(result.unitFields, {});
    assert.equal(result.rawText, rawText);
  }
});

test('extractGeneratedText 能从对象/OpenAI/内容块中取出原文，避免变成 [object Object]', () => {
  assert.equal(extractGeneratedText('纯文本'), '纯文本');
  assert.equal(extractGeneratedText({ content: '{"ok":true}' }), '{"ok":true}');
  assert.equal(extractGeneratedText({
    choices: [{ message: { content: '[{"a":1}]' } }],
  }), '[{"a":1}]');
  assert.equal(extractGeneratedText({
    choices: [{ message: { content: [{ type: 'text', text: '{"ok":true}' }] } }],
  }), '{"ok":true}');
  const parsedObject = { ok: true, records: [] };
  assert.equal(extractGeneratedText(parsedObject), JSON.stringify(parsedObject, null, 2));
  assert.equal(stringifyGeneratedRaw({ content: 'x' }), '{\n  "content": "x"\n}');
});

test('递归 JSON Schema 与字段校验使用同一字段契约', () => {
  const schema = buildUnitJsonSchema(fields);
  assert.deepEqual(schema.value.required, ['ok', 'records']);
  assert.equal(schema.value.properties.records.items.type, 'object');
  assert.deepEqual(schema.value.properties.records.items.required, ['id']);
  assert.equal(validateUnitFields({ ok: true, records: [{ id: 'x' }] }, fields).valid, true);
});

test('字段契约用花括号和方括号展示嵌套，不重复声明响应结构', () => {
  assert.equal(buildUnitOutputContract(fields, 'text'), '');
  const json = buildUnitOutputContract(fields, 'json');
  const dual = buildUnitOutputContract(fields, 'dual_block');
  assert.match(json, /返回字段结构如下/);
  assert.match(dual, /records: \[/);
  assert.match(dual, /id: string/);
  assert.match(dual, /score: number/);
  assert.match(dual, /可空/);
  assert.doesNotMatch(dual, /<content>|<unit_output>|Return exactly|Natural-language/i);
  assert.doesNotMatch(dual, /Tier|database|parser|API/i);
  assert.doesNotMatch(json, /\(required\)|\(optional\)/);
});

test('字段契约把对象数组和字符串数组写成不同的括号结构', () => {
  const contract = buildUnitOutputContract([
    { key: 'npc_updates', type: 'array', desc: '固定人物更新', items: { type: 'object', properties: [
      { key: 'name', type: 'string', desc: '正式名称' },
      { key: 'profile', type: 'object', desc: '稳定资料', properties: [
        { key: 'occupation', type: 'string' },
        { key: 'personality_tags', type: 'array', items: { type: 'string' } },
      ] },
    ] } },
    { key: 'locations', type: 'array', items: { type: 'string' } },
  ], 'json');
  assert.match(contract, /npc_updates: \[/);
  assert.match(contract, /profile: \{/);
  assert.match(contract, /personality_tags: \[string\]/);
  assert.match(contract, /locations: \[string\]/);
  assert.match(contract, /对象数组/);
});

test('补丁 value 即使契约落成 string，对象型 add 也不报 type_mismatch', () => {
  const stalePatchFields = [
    { key: 'update_analysis', type: 'string' },
    { key: 'patches', type: 'array', items: { type: 'object', properties: [
      { key: 'op', type: 'string' },
      { key: 'path', type: 'string' },
      { key: 'value', type: 'string', required: false },
    ] } },
  ];
  const result = parseUnitResponse({
    responseMode: 'json',
    fields: stalePatchFields,
    rawText: JSON.stringify({
      update_analysis: '推进一小时',
      patches: [{
        op: 'add',
        path: '/task/像素解谜游戏直播/stages/-',
        value: { name: '挑战第九章', status: 'current', time: '晚间 20:45', summary: '新谜题', parent_stage: '攻克死胡同关卡' },
      }],
    }),
  });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  const schema = buildUnitJsonSchema(stalePatchFields);
  assert.ok(schema.value.properties.patches.items.properties.value.anyOf);
  assert.equal(schema.strict, false);
});

test('确定性修复会去掉对象键末尾的冒号和空格', () => {
  const changeFields = [
    { key: 'change_updates', type: 'array', items: { type: 'object', properties: [
      { key: 'change_key', type: 'string' },
      { key: 'time', type: 'string' },
      { key: 'kind', type: 'string' },
      { key: 'source_type', type: 'string' },
      { key: 'source_name', type: 'string' },
      { key: 'target_name', type: 'string' },
      { key: 'summary', type: 'string' },
    ] } },
  ];
  const raw = JSON.stringify({
    change_updates: [{
      change_key: '晚间 20:45|task|task|像素解谜游戏直播|',
      time: '晚间 20:45',
      kind: 'task',
      'source_type: ': 'task',
      source_name: '像素解谜游戏直播',
      target_name: '',
      summary: '任务推进到第九章。',
    }],
  });
  const result = parseUnitResponse({ responseMode: 'json', fields: changeFields, rawText: raw });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.unitFields.change_updates[0].source_type, 'task');
  assert.equal(Object.hasOwn(result.unitFields.change_updates[0], 'source_type: '), false);
  assert.ok(result.repairs.some(item => item.startsWith('normalized_key:')));

  const noRepair = parseUnitResponse({
    responseMode: 'json',
    fields: changeFields,
    allowRepair: false,
    rawText: raw,
  });
  assert.equal(noRepair.valid, false);
  assert.ok(noRepair.errors.some(e => e.code === 'required_field_missing' && e.path === 'change_updates[0].source_type'));
  assert.ok(noRepair.errors.some(e => e.code === 'additional_field' && e.path === 'change_updates[0].source_type: '));
});

test('复现：对象型 add 补丁 + 键名 source_type: 的副 API 原文应通过校验', () => {
  const staleFields = [
    { key: 'world_state', type: 'object', properties: [
      { key: 'scope', type: 'string' },
      { key: 'world_time', type: 'string' },
    ] },
    { key: 'update_analysis', type: 'string' },
    { key: 'patches', type: 'array', items: { type: 'object', properties: [
      { key: 'op', type: 'string' },
      { key: 'path', type: 'string' },
      { key: 'value', type: 'string', required: false },
    ] } },
    { key: 'change_updates', type: 'array', items: { type: 'object', properties: [
      { key: 'change_key', type: 'string' },
      { key: 'time', type: 'string' },
      { key: 'kind', type: 'string' },
      { key: 'source_type', type: 'string' },
      { key: 'source_name', type: 'string' },
      { key: 'target_name', type: 'string' },
      { key: 'summary', type: 'string' },
    ] } },
  ];
  const rawText = JSON.stringify({
    world_state: { scope: 'current', world_time: '当前日期 晚间 21:15' },
    update_analysis: '直播推进约1.5小时。',
    patches: [
      { op: 'replace', path: '/candidate/斯黛拉/current_state/action', value: '揉了揉发酸的眼角' },
      { op: 'add', path: '/task/像素解谜游戏直播/stages/-', value: {
        name: '挑战第九章：齿轮陷阱', status: 'current', time: '晚间 20:45',
        summary: '全新的动态谜题', parent_stage: '攻克死胡同关卡',
      } },
    ],
    change_updates: [{
      change_key: '晚间 20:45|task|task|像素解谜游戏直播|',
      time: '晚间 20:45',
      kind: 'task',
      'source_type: ': 'task',
      source_name: '像素解谜游戏直播',
      target_name: '',
      summary: '任务进度抵达第九章。',
    }],
  });
  const result = parseUnitResponse({ responseMode: 'json', fields: staleFields, rawText });
  assert.equal(result.valid, true, JSON.stringify(result.errors));
  assert.equal(result.unitFields.change_updates[0].source_type, 'task');
  assert.equal(typeof result.unitFields.patches[1].value, 'object');
});

test('any 字段跳过嵌套校验，并让 json_schema 关闭 strict', () => {
  const patchFields = [
    { key: 'update_analysis', type: 'string' },
    { key: 'patches', type: 'array', items: { type: 'object', properties: [
      { key: 'op', type: 'string' },
      { key: 'path', type: 'string' },
      { key: 'value', type: 'any', required: false },
    ] } },
  ];
  const schema = buildUnitJsonSchema(patchFields);
  assert.equal(schema.strict, false);
  assert.ok(schema.value.properties.patches.items.properties.value.anyOf);
  assert.deepEqual(schema.value.properties.patches.items.required, ['op', 'path']);
  const ok = validateUnitFields({
    update_analysis: '半天',
    patches: [
      { op: 'replace', path: '/npc/斯黛拉/current_state/action', value: '核对底单' },
      { op: 'remove', path: '/task/送信' },
      { op: 'delta', path: '/npc/斯黛拉/relations/0/favorability', value: 2 },
    ],
  }, patchFields);
  assert.equal(ok.valid, true, JSON.stringify(ok.errors));
  const contract = buildUnitOutputContract(patchFields, 'json');
  assert.match(contract, /value: any/);
  assert.match(contract, /任意JSON/);
});

const npcMapFields = [
  {
    key: 'npc', type: 'map', keyName: '正式名', desc: '固定人物。',
    values: { type: 'object', properties: [
      { key: 'name', type: 'string', desc: '正式名。' },
      { key: 'next_update', type: 'string', desc: '下次进展的绝对剧情时刻。' },
      { key: 'relations', type: 'array', required: false, items: { type: 'object', properties: [
        { key: 'target_name', type: 'string' },
        { key: 'favorability', type: 'number' },
      ] } },
    ] },
  },
];

test('map 字段契约渲染成按名索引的集合，键名占位不当成真字段', () => {
  const contract = buildUnitOutputContract(npcMapFields, 'json');
  assert.match(contract, /npc: \{/);
  assert.match(contract, /按 正式名 索引的集合/);
  assert.match(contract, /\[正式名\]: \{/);
  assert.match(contract, /next_update: string/);
});

test('map 字段 schema 走 additionalProperties 并关闭 strict', () => {
  const schema = buildUnitJsonSchema(npcMapFields);
  assert.equal(schema.strict, false);
  const npc = schema.value.properties.npc;
  assert.equal(npc.type, 'object');
  assert.equal(npc.additionalProperties.type, 'object');
  assert.deepEqual(npc.additionalProperties.required, ['name', 'next_update']);
});

test('map 字段按任意键名逐个校验取值，键名本身不受约束', () => {
  const ok = validateUnitFields({
    npc: {
      斯黛拉: { name: '斯黛拉', next_update: '王历312年霜月13日 上午' },
      汤姆: { name: '汤姆', next_update: '王历312年霜月14日 清晨', relations: [{ target_name: '斯黛拉', favorability: 3 }] },
    },
  }, npcMapFields);
  assert.equal(ok.valid, true, JSON.stringify(ok.errors));

  const bad = validateUnitFields({ npc: { 斯黛拉: { name: '斯黛拉' } } }, npcMapFields);
  assert.equal(bad.valid, false);
  assert.equal(bad.errors[0].code, 'required_field_missing');
  assert.equal(bad.errors[0].path, 'npc.斯黛拉.next_update');

  const notObject = validateUnitFields({ npc: [] }, npcMapFields);
  assert.equal(notObject.valid, false);
  assert.equal(notObject.errors[0].code, 'type_mismatch');
});

test('空的 map 字段合法，代表该类别当前没有记录', () => {
  const ok = validateUnitFields({ npc: {} }, npcMapFields);
  assert.equal(ok.valid, true, JSON.stringify(ok.errors));
});

test('json_patch 的响应形状是内置外壳，与单元声明的业务字段树无关', () => {
  const schema = buildUnitJsonSchema(npcMapFields, { name: 'demo', responseMode: 'json_patch' });
  assert.deepEqual(Object.keys(schema.value.properties), ['update_analysis', 'patches']);
  assert.deepEqual(schema.value.required, ['update_analysis', 'patches']);
  assert.equal(schema.strict, false);

  const parsed = parseUnitResponse({
    unitId: 'u',
    responseMode: 'json_patch',
    fields: npcMapFields,
    rawText: JSON.stringify({
      update_analysis: '半天过去，斯黛拉换班。',
      patches: [{ op: 'replace', path: '/npc/斯黛拉/next_update', value: '王历312年霜月13日 上午' }],
    }),
  });
  assert.equal(parsed.valid, true, JSON.stringify(parsed.errors));
  assert.deepEqual(Object.keys(parsed.unitFields), ['update_analysis', 'patches']);
});

test('json_patch 能从 thinking + world_update 里取出 JSON，思考不进补丁', () => {
  const parsed = parseUnitResponse({
    unitId: 'u',
    responseMode: 'json_patch',
    fields: npcMapFields,
    rawText: [
      '<thinking>',
      '- 1. 世界时间推进: 晚间 -> 次日清晨',
      '</thinking>',
      '<world_update>',
      JSON.stringify({
        update_analysis: '一夜过去，北区仓管对完到货单。',
        patches: [{ op: 'replace', path: '/world/current/world_time', value: '三月十三日清晨' }],
      }, null, 2),
      '</world_update>',
    ].join('\n'),
  });
  assert.equal(parsed.valid, true, JSON.stringify(parsed.errors));
  assert.match(parsed.contentText, /世界时间推进/);
  assert.equal(parsed.unitFields.update_analysis, '一夜过去，北区仓管对完到货单。');
  assert.equal(parsed.unitFields.patches[0].path, '/world/current/world_time');
  assert.ok(parsed.repairs.includes('unwrapped_world_update'));
  assert.ok(parsed.repairs.includes('stripped_thinking'));
});

test('json_patch 忽略思考区里提到的 world_update 字样', () => {
  const parsed = parseUnitResponse({
    unitId: 'u',
    responseMode: 'json_patch',
    fields: npcMapFields,
    rawText: [
      '<thinking>',
      '<!-- NOTE: 以上思考不可出现于 <world_update> 区域，<world_update> 内只写最终 JSON !',
      '</thinking>',
      '<world_update>',
      '{"update_analysis":"一夜过去。","patches":[{"op":"replace","path":"/world/current/world_time","value":"三月十三日清晨"}]}',
      '</world_update>',
    ].join('\n'),
  });
  assert.equal(parsed.valid, true, JSON.stringify(parsed.errors));
  assert.equal(parsed.unitFields.update_analysis, '一夜过去。');
  assert.equal(parsed.unitFields.patches[0].path, '/world/current/world_time');
});

test('json_patch 容忍思考区多写一个闭合标签', () => {
  const parsed = parseUnitResponse({
    unitId: 'u',
    responseMode: 'json_patch',
    fields: npcMapFields,
    rawText: [
      '<thinking>',
      '时间推进到晚间。',
      '</thinking>',
      '</thinking>',
      '<world_update>',
      '{"update_analysis":"一夜过去。","patches":[{"op":"replace","path":"/world/current/world_time","value":"三月十三日清晨"}]}',
      '</world_update>',
    ].join('\n'),
  });
  assert.equal(parsed.valid, true, JSON.stringify(parsed.errors));
  assert.equal(parsed.unitFields.update_analysis, '一夜过去。');
});

test('json_patch 直接输出业务字段树会被判为额外字段', () => {
  const parsed = parseUnitResponse({
    unitId: 'u',
    responseMode: 'json_patch',
    fields: npcMapFields,
    rawText: JSON.stringify({ update_analysis: '无', patches: [], npc: { 斯黛拉: { name: '斯黛拉' } } }),
  });
  assert.equal(parsed.valid, false);
  assert.deepEqual(parsed.errors.map(item => item.code), ['additional_field']);
  assert.equal(parsed.errors[0].path, 'npc');
});

test('json_patch 契约先给结构定义，再给 JSON 版变量输出格式', () => {
  const contract = buildUnitOutputContract(npcMapFields, 'json_patch');
  const structureAt = contract.indexOf('结构定义:');
  const envelopeAt = contract.indexOf('变量输出格式:');
  assert.ok(structureAt >= 0 && envelopeAt > structureAt);

  const envelope = contract.slice(envelopeAt);
  assert.match(envelope, /^\s{2}rule:$/m);
  assert.match(envelope, /^\s{2}format: \|-$/m);
  assert.match(envelope, /JSON Patch \(RFC 6902\)/);
  assert.match(envelope, /"op": "replace"/);
  assert.match(envelope, /"op": "delta"/);
  assert.match(envelope, /"op": "insert"/);
  assert.match(envelope, /"op": "remove"/);
  assert.match(envelope, /calculate time passed/);
  assert.match(envelope, /dramatic updates are allowed/);
  assert.match(envelope, /corresponding check/);
  assert.equal(envelope.includes('npc'), false);
  assert.match(envelope, /<world_update>/);
  assert.equal(envelope.includes('<update>'), false);
  assert.equal(envelope.includes('<json_patch>'), false);

  const business = contract.slice(structureAt, envelopeAt);
  assert.match(business, /npc: &S_npc "/);
  assert.match(business, /\{\[正式名\]:/);
  assert.match(business, /type: \*S_npc/);
  assert.match(business, /"\{正式名\}":/);
  assert.match(business, /next_update:/);
  assert.match(business, /绝对剧情时刻/);
});

test('json_patch 单元没声明业务字段时只剩通用外壳', () => {
  const contract = buildUnitOutputContract([], 'json_patch');
  assert.match(contract, /变量输出格式:/);
  assert.equal(contract.includes('结构定义:'), false);
  assert.equal(contract.includes('业务字段结构:'), false);
});
