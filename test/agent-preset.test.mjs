// 提示词预设 v2 工具测试：完整五段 CRUD、read-before-edit、字段契约只读。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolset } from '../src/agent/tools.js';
import { validateScheme } from '../src/config/validate-scheme.js';

function fullPreset(name = '默认', overrides = {}) {
  return {
    name,
    head: { role: 'system', content: 'HEAD' },
    modules: [{ id: 'task', name: '任务', enabled: true, kind: 'task', role: 'system', content: '只处理实际输入。' }],
    formatPrompt: { role: 'system', content: 'FORMAT' },
    tail: { role: 'assistant', content: 'TAIL' },
    showWorldbook: false,
    ...overrides,
  };
}

function baseScheme() {
  const p = fullPreset(); delete p.name;
  return {
    id: 's1', name: '测试方案', currentPreset: '默认',
    units: [{
      id: 'r', name: '审稿', enabled: true, trigger: { type: 'auto', everyN: 1 },
      impl: { type: 'sub', sub: { presetName: '默认', responseMode: 'dual_block', format: { fields: [{ key: 'comment', type: 'string', desc: '点评' }] } } },
      inputs: { worldbookEntries: [], databaseQueries: [] },
    }],
    review: { outputs: [] },
    presets: { '默认': { promptStructureVersion: 2, ...p } },
    worldbook: { profiles: { default: { name: '默认方案' } } },
  };
}

function mk(draft) { return createToolset(draft, { validateScheme, apiProfiles: [{ id: 'api_primary', name: '副API 1' }] }); }
const call = (tk, name, args) => tk.execute({ id: 't', name, args }).structured;

test('list_presets 返回 v2 摘要、绑定单元 responseMode 和字段数量', () => {
  const r = call(mk(baseScheme()), 'list_presets', {});
  const def = r.presets.find(item => item.name === '默认');
  assert.equal(def.promptStructureVersion, 2);
  assert.deepEqual(def.boundUnits, [{ id: 'r', name: '审稿', responseMode: 'dual_block', fieldCount: 1 }]);
});

test('upsert_preset 新建完整 head/modules/formatPrompt/tail', () => {
  const draft = baseScheme();
  const result = call(mk(draft), 'upsert_preset', { preset: fullPreset('P') });
  assert.equal(result.ok, true);
  const stored = draft.presets.P;
  assert.equal(stored.promptStructureVersion, 2);
  assert.equal(stored.head.content, 'HEAD');
  assert.equal(stored.formatPrompt.content, 'FORMAT');
  assert.equal(stored.tail.role, 'assistant');
  assert.ok(stored.modules.some(item => item.kind === 'body' && item.inputLabel === '待处理内容'));
  assert.equal(Object.hasOwn(stored, 'format'), false);
});

test('showWorldbook 控制世界书槽且保留有序任务模块', () => {
  const draft = baseScheme();
  call(mk(draft), 'upsert_preset', { preset: fullPreset('P', { showWorldbook: true, modules: [
    { id: 'a', name: 'A', kind: 'task', role: 'system', content: 'A' },
    { id: 'b', name: 'B', kind: 'task', role: 'user', content: 'B' },
  ] }) });
  const modules = draft.presets.P.modules;
  assert.equal(modules.find(item => item.kind === 'worldbook').enabled, true);
  assert.deepEqual(modules.filter(item => item.kind === 'task').map(item => item.id), ['a', 'b']);
});

test('get_preset 返回完整结构和绑定单元只读字段契约', () => {
  const draft = baseScheme();
  const result = call(mk(draft), 'get_preset', { name: '默认' });
  assert.equal(result.preset.head.content, 'HEAD');
  assert.equal(result.preset.formatPrompt.content, 'FORMAT');
  assert.equal(result.preset.tail.content, 'TAIL');
  assert.equal(result.preset.boundUnits[0].fields[0].key, 'comment');
  assert.equal(result.preset.fieldOwnership, 'unit.impl.sub.format.fields');
});

test('覆盖已存在预设需先 get_preset，preset.format 被阻断', () => {
  const draft = baseScheme();
  const tk = mk(draft);
  assert.equal(call(tk, 'upsert_preset', { preset: fullPreset('默认') }).ok, false);
  call(tk, 'get_preset', { name: '默认' });
  const illegal = fullPreset('默认'); illegal.format = { fields: [] };
  assert.match(call(tk, 'upsert_preset', { preset: illegal }).error, /不保存返回字段/);
  const ok = call(tk, 'upsert_preset', { preset: fullPreset('默认', { tail: { role: 'user', content: 'NEW TAIL' } }) });
  assert.equal(ok.ok, true);
  assert.equal(draft.presets['默认'].tail.content, 'NEW TAIL');
  assert.equal(draft.units[0].impl.sub.format.fields[0].key, 'comment');
});

test('delete_preset 同样执行 read-before-edit，并可恢复完整结构', () => {
  const draft = baseScheme();
  const temp = fullPreset('临时'); delete temp.name;
  draft.presets['临时'] = { promptStructureVersion: 2, ...temp };
  const tk = mk(draft);
  assert.equal(call(tk, 'delete_preset', { name: '临时' }).ok, false);
  call(tk, 'get_preset', { name: '临时' });
  assert.equal(call(tk, 'delete_preset', { name: '临时' }).ok, true);
  assert.equal(draft.presets['临时'], undefined);
  const restored = call(tk, 'restore_preset', { name: '临时' });
  assert.equal(restored.ok, true);
  assert.equal(draft.presets['临时'].head.content, 'HEAD');
  assert.equal(call(tk, 'delete_preset', { name: '默认' }).ok, false);
});
