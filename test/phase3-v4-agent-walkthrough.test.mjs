import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAgentLoop } from '../src/agent/loop.js';
import { buildSystemPrompt } from '../src/agent/prompt.js';
import { createToolset } from '../src/agent/tools.js';
import { normalizeOutputModule } from '../src/config/scheme-config.js';
import { validateScheme } from '../src/config/validate-scheme.js';
import { BLANK_SCHEME } from '../src/schemes/blank.js';
import { getNodeTestApi } from '../src/test-api.js';

function scriptedLlm(steps) {
  let index = 0;
  return async () => steps[Math.min(index++, steps.length - 1)];
}

function call(id, name, args) { return { id, name, args }; }

test('V4：自然语言需求走完整 preset/dual_block/batch/databaseQueries 配置助手 walkthrough', async () => {
  const draft = structuredClone(BLANK_SCHEME);
  draft.id = 'phase3-v4';
  draft.name = '事件记录方案';
  const toolset = createToolset(draft, { validateScheme, normalizeOutputModule });
  const preset = {
    name: '事件提取预设',
    head: { role: 'system', content: '你负责从本轮可见内容中提取明确发生的事件，并给出简短自然语言摘要。只记录输入中有直接依据的事实。' },
    modules: [
      { id: 'task', name: '事件提取任务', enabled: true, kind: 'task', role: 'system', content: '识别事件的稳定标识、摘要、是否仍在进行、评分、元数据和标签。' },
      { id: '__body__', name: '待处理内容', enabled: true, kind: 'body', role: 'user', content: '', inputLabel: '待处理内容' },
    ],
    formatPrompt: { role: 'system', content: '回复必须严格由两个区块组成，顺序固定且区块外没有文字：\n<content>\n用中文给出不超过 120 字的本轮事件摘要。\n</content>\n\n<unit_output>\n{"records":[{"id":"event_001","summary":"示例事件","active":true,"meta":{"score":8},"tags":["示例"]}]}\n</unit_output>' },
    tail: { role: 'assistant', content: '现在开始处理。' },
    showWorldbook: false,
  };
  const unit = {
    id: 'event_extractor', name: '事件提取', enabled: true, trigger: { type: 'auto', everyN: 1 }, timeoutMs: 120000,
    impl: { type: 'sub', sub: {
      apiId: '', presetName: '事件提取预设', worldbookProfileId: 'default', contextTurns: 6, responseMode: 'dual_block',
      format: { fields: [{
        key: 'records', type: 'array', desc: '本轮事件列表', items: { type: 'object', properties: [
          { key: 'id', type: 'string', desc: '稳定事件标识' },
          { key: 'summary', type: 'string', desc: '事件摘要' },
          { key: 'active', type: 'boolean', desc: '是否仍在进行' },
          { key: 'meta', type: 'object', desc: '事件元数据', properties: [{ key: 'score', type: 'number', desc: '重要度评分' }] },
          { key: 'tags', type: 'array', desc: '标签', items: { type: 'string' } },
        ] },
      }] },
    } },
    inputs: { worldbookEntries: [], databaseQueries: [] },
  };
  const table = {
    name: 'events', primaryKey: 'id', columns: [
      { name: 'id', type: 'string' }, { name: 'summary', type: 'string' }, { name: 'active', type: 'boolean' },
      { name: 'meta', type: 'object' }, { name: 'tags', type: 'array' },
    ],
  };
  const output = {
    id: 'persist_events', name: '保存事件', enabled: true, source: 'render', sourceUnitId: 'event_extractor', placement: 'db_table', conditionMode: 'always',
    dbTarget: { table: 'events', rowMode: 'batch', rowsFrom: 'records', primaryKeyFrom: 'id', values: [
      { column: 'summary', from: 'summary' }, { column: 'active', from: 'active' }, { column: 'meta', from: 'meta' }, { column: 'tags', from: 'tags' },
    ], writeStrategy: 'overwrite' },
  };
  const llm = scriptedLlm([
    { text: '先读取完整配置结构。', toolCalls: [call('1', 'list_schema', {})] },
    { text: '查看现有预设，避免覆盖未知内容。', toolCalls: [call('2', 'list_presets', {})] },
    { text: '创建完整五段预设。', toolCalls: [call('3', 'upsert_preset', { preset })] },
    { text: '创建双区块事件提取单元和递归字段。', toolCalls: [call('4', 'upsert_unit', { unit })] },
    { text: '定义结构化事件表。', toolCalls: [call('5', 'define_table', table)] },
    { text: '读取真实字段目录后再做映射。', toolCalls: [call('6', 'get_field_catalog', { unitId: 'event_extractor' })] },
    { text: '配置对象数组批量写入。', toolCalls: [call('7', 'upsert_data_write', { write: output })] },
    { text: '回读单元后配置历史查询输入。', toolCalls: [call('8', 'get_unit', { id: 'event_extractor' })] },
    { text: '接入活动事件查询。', toolCalls: [call('9', 'set_unit_input_wiring', { unitId: 'event_extractor', worldbookEntries: [], databaseQueries: [
      { table: 'events', op: 'where', label: '仍在进行的历史事件', where: { active: true }, projection: ['id', 'summary', 'meta', 'tags'], limit: 20 },
    ] })] },
    { text: '配置完成并校验。', toolCalls: [call('10', 'finish', { summary: '已创建事件提取预设、双区块单元、批量事件表映射和历史查询输入。' })] },
  ]);

  const result = await runAgentLoop({
    llm, toolset, systemPrompt: buildSystemPrompt(),
    userMessage: '每轮从正文里提取事件：给我一段中文摘要，同时返回结构化事件数组；数组要批量保存到事件表，下轮还要读取仍在进行的历史事件。',
    maxIterations: 14,
  });
  assert.equal(result.status, 'finished', JSON.stringify(result));
  const validation = validateScheme(draft);
  assert.equal(validation.ok, true, JSON.stringify(validation.errors));

  const storedPreset = draft.presets['事件提取预设'];
  const storedUnit = draft.units.find(item => item.id === 'event_extractor');
  const storedOutput = draft.dataWrites.find(item => item.id === 'persist_events');
  assert.equal(storedPreset.promptStructureVersion, 2);
  assert.equal(storedPreset.format, undefined);
  assert.equal(storedUnit.impl.sub.responseMode, 'dual_block');
  assert.equal(storedUnit.impl.sub.format.fields[0].items.properties.find(item => item.key === 'meta').type, 'object');
  assert.equal(storedOutput.dbTarget.rowMode, 'batch');
  assert.equal(storedOutput.dbTarget.rowsFrom, 'records');
  assert.equal(storedUnit.inputs.databaseQueries[0].op, 'where');
  assert.deepEqual(storedUnit.inputs.databaseQueries[0].where, { active: true });
  assert.equal(toolset.draftDb.tables.events.columns.find(item => item.name === 'meta').type, 'object');

  const api = getNodeTestApi();
  api.setTestConfig({
    units: draft.units, presets: draft.presets, currentPreset: '事件提取预设', review: draft.review, worldbook: draft.worldbook,
  });
  const prompts = api.runtimeStage.assembleUnitPrompt(storedUnit, {
    context: '角色完成交涉并开始返程。',
    databaseInputs: '<database_queries>\n<database_query label="仍在进行的历史事件" table="events" op="where">\n[]\n</database_query>\n</database_queries>',
  });
  const visibleText = prompts.map(item => item.content).join('\n\n');
  assert.match(visibleText, /<待处理内容>/);
  assert.match(visibleText, /<content>/);
  assert.match(visibleText, /<unit_output>/);
  assert.match(visibleText, /"records"/);
  assert.doesNotMatch(visibleText, /主 API|副 API|API 调用次数|Tier|db_table|worldbook_entry|__acu_field_db__|源码函数|解析器|事务|落盘/);
});