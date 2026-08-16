import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getNodeTestApi } from '../src/test-api.js';
import {
  enqueueReadyAppend, getReadyAppendQueueLength, invalidate, readStage, runUnit, unmountAcuStageBridge,
} from '../src/runtime/runtime.js';

function preset() {
  return {
    promptStructureVersion: 2,
    head: { role: 'system', content: '你负责处理当前输入。' },
    modules: [
      { id: 'task', name: '任务', enabled: true, kind: 'task', role: 'system', content: '按要求完成任务。' },
      { id: '__body__', name: '待处理内容', enabled: true, kind: 'body', role: 'user', content: '', inputLabel: '待处理内容' },
    ],
    formatPrompt: { role: 'system', content: '严格遵守输出格式。' },
    tail: { role: 'assistant', content: '开始处理。' },
    showWorldbook: false,
  };
}

function unit(mode) {
  const fields = mode === 'text' ? [] : [
    { key: 'result', type: 'string', desc: '结果' },
    { key: 'score', type: 'number', desc: '评分' },
  ];
  return {
    id: `phase3_${mode}`, name: mode, enabled: true, trigger: { type: 'auto', everyN: 1 }, timeoutMs: 5000,
    impl: { type: 'sub', sub: {
      apiId: 'api_primary', presetName: 'P', worldbookProfileId: 'default', contextTurns: 3,
      responseMode: mode, format: { fields },
    } },
    inputs: { worldbookEntries: [], databaseQueries: [] },
  };
}

function configure(api, units, outputs = []) {
  api.setTestConfig({
    units, currentPreset: 'P', presets: { P: preset() },
    apiPool: [{ id: 'api_primary', name: 'API', enabled: true, source: 'custom', url: 'https://example.invalid/v1', key: 'SECRET_KEY', model: 'model' }],
    review: { enabled: true, outputs },
    worldbook: { selectedProfileId: 'default', profiles: { default: { id: 'default', name: '默认', selectedBook: '', activationMode: 'respect_activation', enabledEntries: {} } } },
  });
}

async function withRuntime(rawFactory, fn) {
  const previousWindow = globalThis.window;
  const previousGenerateRaw = globalThis.generateRaw;
  const chat = [{ mes: '<now_plot>当前正文</now_plot>', is_user: false, variables: {} }];
  let saveCount = 0;
  const context = { chat, saveChat: async () => { saveCount += 1; } };
  const win = { SillyTavern: { getContext: () => context } };
  win.window = win; win.parent = win; win.top = win;
  globalThis.window = win;
  let capturedRequest = null;
  globalThis.generateRaw = async request => {
    capturedRequest = structuredClone(request);
    return typeof rawFactory === 'function' ? rawFactory(request) : rawFactory;
  };
  try {
    return await fn({ chat, context, win, get saveCount() { return saveCount; }, get capturedRequest() { return capturedRequest; } });
  } finally {
    try { unmountAcuStageBridge(); } catch {}
    try { invalidate('phase3-v1-cleanup'); } catch {}
    if (previousWindow === undefined) delete globalThis.window; else globalThis.window = previousWindow;
    if (previousGenerateRaw === undefined) delete globalThis.generateRaw; else globalThis.generateRaw = previousGenerateRaw;
  }
}

const validRaw = {
  text: '第一行 "引号"\n第二行 \\ slash\n<patch>[{"op":"replace","path":"/x","value":"值"}]</patch>',
  json: '{"result":"结构化结果","score":9}',
  dual_block: '<content>\n自然语言结果，保留 "引号" 与换行。\n</content>\n\n<unit_output>\n{"result":"混合结果","score":8}\n</unit_output>',
};

test('V1：真实 runUnit 跑通 text/json/dual_block，并持久化统一结果状态', async () => {
  for (const mode of ['text', 'json', 'dual_block']) {
    const api = getNodeTestApi();
    const current = unit(mode);
    configure(api, [current]);
    await withRuntime({ content: validRaw[mode] }, async env => {
      const result = await runUnit(current, { context: '本轮输入', messageId: 0 }, `token_${mode}`);
      assert.equal(result.valid, true, mode);
      assert.equal(result.responseMode, mode);
      assert.equal(result.rawText, validRaw[mode]);
      if (mode === 'text') {
        assert.equal(result.contentText, validRaw.text);
        assert.deepEqual(result.unitFields, {});
      } else if (mode === 'json') {
        assert.equal(result.contentText, '');
        assert.deepEqual(result.unitFields, { result: '结构化结果', score: 9 });
      } else {
        assert.equal(result.contentText, '自然语言结果，保留 "引号" 与换行。');
        assert.deepEqual(result.unitFields, { result: '混合结果', score: 8 });
      }
      const stored = readStage(0).workers[current.id];
      assert.equal(stored.status, 'done');
      assert.equal(stored.valid, true);
      assert.equal(stored.contentText, result.contentText);
      assert.deepEqual(stored.fields, result.unitFields);
      assert.equal(env.saveCount, 1);
      assert.equal(env.win.AcuStage.get(current.id).status, 'done');
    });
  }
});

test('V1：真实请求预览与 runUnit 实际请求一致，差异仅限运行标识和密钥脱敏', async () => {
  const api = getNodeTestApi();
  const current = unit('json');
  configure(api, [current]);
  await withRuntime({ content: validRaw.json }, async env => {
    const preview = await api.runtimeStage.buildWaiterPromptPreviewData(current.id);
    const result = await runUnit(current, {}, 'actual_token');
    assert.equal(result.valid, true);
    assert.deepEqual(env.capturedRequest.ordered_prompts, preview.request.ordered_prompts);
    assert.deepEqual(env.capturedRequest.json_schema, preview.request.json_schema);
    assert.equal(env.capturedRequest.custom_api.key, 'SECRET_KEY');
    assert.equal(preview.request.custom_api.key, '[REDACTED]');
    assert.equal(JSON.stringify(preview).includes('SECRET_KEY'), false);
    assert.notEqual(env.capturedRequest.generation_id, preview.request.generation_id);
  });
});

test('V1：解析或字段校验失败写入 failed，且不会进入 sink/追加队列', async () => {
  const api = getNodeTestApi();
  const current = unit('dual_block');
  const outputs = [{
    id: 'dangerous_sink', name: '不应执行', enabled: true, source: 'render', sourceUnitId: current.id,
    placement: 'worldbook_entry', conditionMode: 'always', template: '{{result}}',
    wbTarget: { bookName: 'Book', comment: 'Entry', disabled: true }, writeStrategy: 'overwrite', contentFormat: 'text',
  }];
  configure(api, [current], outputs);
  await withRuntime({ content: '<content>只有正文，没有字段区块</content>' }, async env => {
    const result = await runUnit(current, { context: '输入', messageId: 0 }, 'invalid_token');
    assert.equal(result.valid, false);
    assert.ok(result.errors.length > 0);
    const stored = readStage(0).workers[current.id];
    assert.equal(stored.status, 'failed');
    assert.equal(stored.valid, false);
    assert.deepEqual(stored.fields, {});
    assert.equal(env.win.AcuStage.get(current.id).status, 'failed');

    const before = getReadyAppendQueueLength();
    enqueueReadyAppend({ id: 'invalid_record', token: 'invalid_token', specialistId: current.id, result });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(getReadyAppendQueueLength(), before);
    assert.equal(env.win.TavernHelper, undefined);
  });
});

test('V1：generateRaw 直接返回 JSON 对象时仍能解析，非法文本则保留原文', async () => {
  const api = getNodeTestApi();
  const current = unit('json');
  configure(api, [current]);
  await withRuntime({ result: '结构化结果', score: 9 }, async () => {
    const result = await runUnit(current, { context: '本轮输入' }, 'object_token');
    assert.equal(result.valid, true);
    assert.deepEqual(result.unitFields, { result: '结构化结果', score: 9 });
    assert.equal(result.rawText.includes('"result"'), true);
  });
  await withRuntime('这不是 JSON，只是模型随口说的话', async () => {
    const result = await runUnit(current, { context: '本轮输入' }, 'invalid_json_token');
    assert.equal(result.valid, false);
    assert.equal(result.rawText, '这不是 JSON，只是模型随口说的话');
    assert.ok(result.errors.some(item => item.code === 'invalid_json'));
    assert.equal(result.rawSource, '这不是 JSON，只是模型随口说的话');
  });
});