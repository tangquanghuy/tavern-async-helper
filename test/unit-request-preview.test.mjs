import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildUnitExecutionPlan, buildUnitRequestPreview, redactSecrets } from '../src/runtime/unit-request-plan.js';

function unit() {
  return {
    id: 'u',
    impl: { type: 'sub', sub: { apiId: 'api_1', presetName: 'p', worldbookProfileId: 'wbp', contextTurns: 8, responseMode: 'json', format: { fields: [{ key: 'result', type: 'string' }] } } },
    inputs: {
      worldbookEntries: [{ bookName: 'B', comment: 'state', label: '当前状态' }],
      databaseQueries: [{ table: 'events', op: 'all', label: '历史事件', projection: ['id'], limit: 5 }],
    },
  };
}

test('真实运行与预览共用 buildUnitExecutionPlan 的 prompts/request', async () => {
  const calls = [];
  const deps = {
    async buildContext(u, ctx) { calls.push('context'); return `CTX:${ctx.messageId}`; },
    async buildWorldbook() { calls.push('worldbook'); return { text: 'WB', profileId: 'wbp', selectedBook: 'Book', activationMode: 'force_selected', entries: [{ uid: 1 }] }; },
    async buildFixedInputs() { calls.push('fixed'); return { text: 'FIXED', worldbookEntries: [{ label: '当前状态', found: true }] }; },
    async buildDatabaseInputs() { calls.push('db'); return { text: 'DB', queries: [{ label: '历史事件', rowCount: 2 }] }; },
    assembleUnitPrompt(u, opts) { calls.push('prompt'); return [{ role: 'system', content: [opts.context, opts.worldbook, opts.inputEntries, opts.databaseInputs].join('|') }]; },
    buildUnitRequest(u, prompts, token, apiId) { calls.push('request'); return { ordered_prompts: prompts, json_schema: { name: 'schema' }, custom_api: { id: apiId, key: 'SECRET' }, token }; },
  };
  const plan = await buildUnitExecutionPlan(unit(), { messageId: 42, token: 'TOKEN' }, deps);
  const preview = buildUnitRequestPreview(plan);
  assert.deepEqual(calls, ['context', 'worldbook', 'fixed', 'db', 'prompt', 'request']);
  assert.deepEqual(preview.ordered_prompts, plan.orderedPrompts);
  assert.deepEqual(preview.json_schema, plan.request.json_schema);
  assert.equal(preview.request.custom_api.key, '[REDACTED]');
  assert.equal(preview.request.token, '[REDACTED]');
  assert.equal(preview.selectedBook, 'Book');
  assert.equal(preview.activationMode, 'force_selected');
  assert.equal(preview.databaseQueries[0].rowCount, 2);
  assert.equal(preview.contextTurns, 8);
  assert.equal(preview.apiProfileId, 'api_1');
});

test('预览输入摘要同时包含配置接线与实际解析结果', async () => {
  const deps = {
    assembleUnitPrompt: () => [],
    buildUnitRequest: () => ({ ordered_prompts: [], custom_api: { key: '' } }),
  };
  const plan = await buildUnitExecutionPlan(unit(), { context: 'CTX', worldbook: 'WB', inputEntries: 'FIXED', databaseInputs: 'DB' }, deps);
  const preview = buildUnitRequestPreview(plan);
  assert.equal(preview.configuredInputs.worldbookEntries[0].comment, 'state');
  assert.equal(preview.configuredInputs.databaseQueries[0].table, 'events');
  assert.deepEqual(preview.worldbookEntries, []);
  assert.deepEqual(preview.databaseQueries, []);
});

test('redactSecrets 递归脱敏但保留非敏感元信息', () => {
  assert.deepEqual(redactSecrets({ key: 'x', nested: { apiKey: 'y', model: 'm' }, list: [{ authorization: 'z', id: 1 }] }), {
    key: '[REDACTED]', nested: { apiKey: '[REDACTED]', model: 'm' }, list: [{ authorization: '[REDACTED]', id: 1 }],
  });
});

test('执行计划缺少真实组装依赖时显式报错', async () => {
  await assert.rejects(() => buildUnitExecutionPlan(unit(), {}, {}), /assembleUnitPrompt/);
  await assert.rejects(() => buildUnitExecutionPlan(unit(), {}, { assembleUnitPrompt: () => [] }), /buildUnitRequest/);
});
