import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  boundUnitContracts, buildPromptPresetEditorModel, promptPresetEditorHtml,
  reorderPresetModules, updatePromptPresetBlock,
} from '../src/panel/prompt-preset-editor.js';

const preset = {
  promptStructureVersion: 2,
  head: { role: 'system', content: 'HEAD' },
  modules: [{ id: 'a', name: 'A', kind: 'task', role: 'system', enabled: true, content: 'A' }, { id: 'b', name: 'B', kind: 'body', role: 'user', enabled: true, content: '', inputLabel: '待处理内容' }],
  formatPrompt: { role: 'system', content: 'FORMAT' },
  tail: { role: 'assistant', content: 'TAIL' },
};
const units = [{ id: 'u1', name: '单元一', impl: { type: 'sub', sub: { presetName: 'P', responseMode: 'dual_block', format: { fields: [{ key: 'result', type: 'object', properties: [{ key: 'text', type: 'string' }] }] } } } }, { id: 'u2', impl: { type: 'sub', sub: { presetName: 'Q', responseMode: 'json', format: { fields: [] } } } }];

test('五段预设模型顺序固定，绑定单元字段契约只读', () => {
  const model = buildPromptPresetEditorModel('P', preset, units);
  assert.deepEqual(model.sections.map(item => item.id), ['head', 'modules', 'formatPrompt', 'unitOutputContract', 'tail']);
  const contract = model.sections[3];
  assert.equal(contract.editable, false);
  assert.equal(contract.contracts.length, 1);
  assert.equal(contract.contracts[0].unitId, 'u1');
  assert.equal(contract.contracts[0].fields[0].properties[0].key, 'text');
});

test('预设 HTML 保持头部—任意提示词板块—尾部布局，并只读展示单元字段', () => {
  const html = promptPresetEditorHtml(buildPromptPresetEditorModel('P', preset, units));
  assert.match(html, /data-pm="head"/);
  assert.match(html, /data-mid="a"/);
  assert.match(html, /data-mid="b"/);
  assert.match(html, /新增提示词板块/);
  assert.match(html, /data-pm="formatPrompt"/);
  assert.match(html, /data-pm="tail"/);
  assert.match(html, /data-preset-block-content="tail"/);
  assert.match(html, /class="pm-unit-contract"/);
  assert.match(html, /data-act="gotoUnit"/);
  assert.doesNotMatch(html, />u1<|dual_block|顶层字段|运行时生成，只读/);
  assert.doesNotMatch(html, /data-field-key|data-field-type|data-module-input-label|任务模块与输入槽/);
});

test('修改预设块不会写入或复制单元字段', () => {
  const next = updatePromptPresetBlock({ ...preset, format: { fields: [{ key: 'legacy', type: 'string' }] } }, 'formatPrompt', { role: 'user', content: 'NEW' });
  assert.deepEqual(next.formatPrompt, { role: 'user', content: 'NEW' });
  assert.equal(Object.hasOwn(next, 'format'), false);
  assert.equal(JSON.stringify(next).includes('result'), false);
});

test('模块排序保持未列出的模块并不改模块内容', () => {
  const next = reorderPresetModules(preset, ['b']);
  assert.deepEqual(next.modules.map(item => item.id), ['b', 'a']);
  assert.equal(next.modules[1].content, 'A');
});

test('boundUnitContracts 只返回绑定指定预设的 sub 单元', () => {
  assert.deepEqual(boundUnitContracts('P', units).map(item => item.unitId), ['u1']);
});
