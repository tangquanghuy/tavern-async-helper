import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getNodeTestApi } from '../src/test-api.js';
import { createDatabase, createTable, writeRow } from '../src/store/database.js';

function unit(mode = 'json') {
  return {
    id: `u_${mode}`, name: mode, enabled: true, trigger: { type: 'auto', everyN: 1 },
    impl: { type: 'sub', sub: {
      apiId: 'api_primary', presetName: 'P', worldbookProfileId: 'default', contextTurns: 3,
      responseMode: mode,
      format: { fields: mode === 'text' ? [] : [{ key: 'result', type: 'string', desc: '结果' }] },
    } },
    inputs: { worldbookEntries: [], databaseQueries: [] },
  };
}

function preset() {
  return {
    promptStructureVersion: 2,
    head: { role: 'system', content: 'HEAD' },
    modules: [
      { id: 'task', name: 'TASK', enabled: true, kind: 'task', role: 'system', content: 'TASK' },
      { id: '__body__', name: '待处理内容', enabled: true, kind: 'body', role: 'user', content: '', inputLabel: '待处理内容' },
    ],
    formatPrompt: { role: 'system', content: 'FORMAT' },
    tail: { role: 'assistant', content: 'TAIL' },
    showWorldbook: false,
  };
}

function configure(api, units) {
  api.setTestConfig({
    units, currentPreset: 'P', presets: { P: preset() },
    apiPool: [{ id: 'api_primary', name: 'API', enabled: true, source: 'custom', url: 'https://example.invalid/v1', key: 'SECRET_KEY', model: 'm' }],
    review: { enabled: true, outputs: [] },
    worldbook: { selectedProfileId: 'default', profiles: { default: { id: 'default', name: '默认', selectedBook: '', activationMode: 'respect_activation', enabledEntries: {} } } },
  });
}

test('真实 assembleUnitPrompt 将格式协议和只读字段合并后再放置独立 tail', () => {
  const api = getNodeTestApi();
  const u = unit('dual_block'); configure(api, [u]);
  const prompts = api.runtimeStage.assembleUnitPrompt(u, { context: '正文', databaseInputs: '<database_queries>x</database_queries>' });
  const text = prompts.map(item => item.content);
  const headAt = text.indexOf('HEAD');
  const taskAt = text.indexOf('TASK');
  const bodyAt = text.findIndex(item => /<待处理内容>\n正文/.test(item));
  const dbAt = text.findIndex(item => /database_queries/.test(item));
  const formatAt = text.findIndex(item => item.startsWith('FORMAT') && /返回字段/.test(item));
  const tailAt = text.indexOf('TAIL');
  assert.ok(headAt < taskAt && taskAt < formatAt && bodyAt < formatAt && dbAt < formatAt && formatAt < tailAt, JSON.stringify(text));
  assert.equal(text.filter(item => /返回字段/.test(item)).length, 1);
  assert.doesNotMatch(text[formatAt], /Return exactly|Natural-language task result/);
  assert.equal(prompts[tailAt].role, 'assistant');
});

test('变量更新规则留在历史故事之下，格式契约紧跟其后', () => {
  const api = getNodeTestApi();
  const u = unit('json_patch');
  u.impl.sub.format.fields = [{
    key: 'npc', type: 'map', keyName: '正式名', desc: '固定人物。',
    values: { type: 'object', properties: [{ key: 'presence', type: 'string', desc: '在场状态。' }] },
  }];
  const p = preset();
  p.modules[1].inputLabel = '历史故事';
  p.modules.splice(2, 0, {
    id: 'macro_variable_rules', name: '变量更新规则', enabled: true, kind: 'task', role: 'system',
    content: '<变量更新规则>\n只改真正变化的字段\n</变量更新规则>',
  });
  api.setTestConfig({
    units: [u], currentPreset: 'P', presets: { P: p },
    apiPool: [{ id: 'api_primary', name: 'API', enabled: true, source: 'custom', url: 'https://example.invalid/v1', key: 'k', model: 'm' }],
    review: { enabled: true, outputs: [] },
    worldbook: { selectedProfileId: 'default', profiles: { default: { id: 'default', name: '默认', selectedBook: '', activationMode: 'respect_activation', enabledEntries: {} } } },
  });
  const prompts = api.runtimeStage.assembleUnitPrompt(u, { context: '正文', databaseInputs: '<status_current_variables>\n{}\n</status_current_variables>' });
  const text = prompts.map(item => item.content);
  const bodyAt = text.findIndex(item => /<历史故事>\n正文/.test(item));
  const rulesAt = text.findIndex(item => item.includes('<变量更新规则>') && item.includes('只改真正变化的字段'));
  const treeAt = text.findIndex(item => item.includes('结构定义:') && item.includes('presence:'));
  const dbAt = text.findIndex(item => item.includes('<status_current_variables>'));
  const envelopeAt = text.findIndex(item => item.includes('变量输出格式:'));
  assert.ok(bodyAt >= 0 && rulesAt === bodyAt + 1 && treeAt === rulesAt + 1, JSON.stringify(text));
  assert.ok(dbAt === treeAt + 1 && envelopeAt === dbAt + 1, JSON.stringify(text));
  assert.match(text[treeAt], /在场状态/);
  assert.match(text[envelopeAt], /<world_update>/);
  assert.equal(text.includes('TASK'), true);
  assert.ok(text.indexOf('TASK') < bodyAt);
});

test('buildUnitRequest 仅 json 模式携带顶层 json_schema', () => {
  const api = getNodeTestApi();
  for (const mode of ['text', 'json', 'dual_block']) {
    const u = unit(mode); configure(api, [u]);
    const request = api.runtimeStage.buildUnitRequest(u, [{ role: 'user', content: 'x' }], 't', 'api_primary');
    assert.equal(Object.hasOwn(request, 'json_schema'), mode === 'json', mode);
    if (mode === 'json') assert.equal(request.json_schema.value.properties.result.type, 'string');
  }
});

test('databaseQueries 从当前数据库执行并生成明确标签输入', async () => {
  const api = getNodeTestApi();
  const u = unit('json');
  u.inputs.databaseQueries = [{ table: 'events', op: 'where', label: '活动事件', where: { active: true }, projection: ['summary'], limit: 5 }];
  configure(api, [u]);
  let db = createTable(createDatabase(), { name: 'events', primaryKey: 'id', columns: [{ name: 'id', type: 'string' }, { name: 'active', type: 'boolean' }, { name: 'summary', type: 'string' }] });
  db = writeRow(db, 'events', 'e1', { active: true, summary: 'A' });
  db = writeRow(db, 'events', 'e2', { active: false, summary: 'B' });
  api.runtimeStage.setAcuDb(db);
  const result = await api.runtimeStage.buildUnitDatabaseInputs(u);
  assert.match(result.text, /database_queries/);
  assert.match(result.text, /活动事件/);
  assert.match(result.text, /"summary": "A"/);
  assert.doesNotMatch(result.text, /"summary": "B"/);
  assert.deepEqual(result.queries, [{ label: '活动事件', table: 'events', op: 'where', rowCount: 1 }]);
});

test('真实请求预览按具体单元返回同一 ordered_prompts/schema 并脱敏', async () => {
  const api = getNodeTestApi();
  const u = unit('json'); configure(api, [u]);
  const preview = await api.runtimeStage.buildWaiterPromptPreviewData(u.id);
  assert.equal(preview.unitId, u.id);
  assert.equal(preview.responseMode, 'json');
  assert.ok(Array.isArray(preview.ordered_prompts));
  assert.deepEqual(preview.messages, preview.ordered_prompts);
  assert.ok(preview.json_schema);
  assert.equal(preview.request.custom_api.key, '[REDACTED]');
  assert.equal(JSON.stringify(preview).includes('SECRET_KEY'), false);
});

test('AcuStage 分开保存 contentText 与 fields', () => {
  const api = getNodeTestApi();
  globalThis.window = globalThis;
  const bridge = api.runtimeStage.installAcuStageBridge();
  api.runtimeStage.publishWorkerFields('u', { score: 2 }, 'done', { contentText: '自然语言', responseMode: 'dual_block', valid: true, rawText: '<content>...</content>' });
  const state = bridge.get('u');
  assert.deepEqual(state.fields, { score: 2 });
  assert.equal(state.contentText, '自然语言');
  assert.equal(bridge.getContent('u'), '自然语言');
  api.runtimeStage.unmountAcuStageBridge();
  delete globalThis.window;
});
