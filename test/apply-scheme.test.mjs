// applySchemeObject 测试：锁定「整体替换当前方案」的正确方向（方案→CONFIG 投影，不被旧投影覆盖）。
// 回归用：之前 importScheme(activate:true) 走 switchScheme→syncConfigToScheme 会用旧投影覆盖新方案，导致 agent 落地丢失。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getNodeTestApi } from '../src/test-api.js';
import { DEFAULT_SCHEME } from '../src/config/defaults.js';

test('applySchemeObject 用新方案整体替换当前方案，单元正确落地', () => {
  const api = getNodeTestApi();
  api.setTestConfig({});
  const before = api.getScheme();
  assert.equal(before.units.length, 0);
  before.units = [
    { id: 'text_note', name: '文本整理示例', enabled: true, trigger: { type: 'auto', everyN: 3 }, impl: { type: 'sub', sub: { format: { fields: [] } } } },
    { id: 'record_extract', name: '结构提取示例', enabled: true, trigger: { type: 'order', keyword: '结构提取' }, impl: { type: 'sub', sub: { format: { fields: [] } } } },
    { id: 'mixed_report', name: '混合结果示例', enabled: true, trigger: { type: 'order', keyword: '混合报告' }, impl: { type: 'sub', sub: { format: { fields: [] } } } },
  ];
  api.applySchemeObject(before, { keepId: true });
  assert.equal(api.getScheme().units.length, 3);

  // 构造一份「草稿」：在默认 3 单元基础上加一个额外单元和输出
  const draft = JSON.parse(JSON.stringify(before));
  draft.units.push({
    id: 'favor', name: '好感度追踪', enabled: true, trigger: { type: 'auto', everyN: 1 },
    impl: { type: 'sub', sub: { format: { fields: [{ key: 'npc_name', type: 'string' }, { key: 'favor', type: 'number' }] } } },
  });
  draft.review = draft.review || {};
  draft.review.outputs = (draft.review.outputs || []).concat([{
    id: 'out_favor', name: '好感度面板', enabled: true, sourceUnitId: 'favor',
    source: 'render', placement: 'live_panel', conditionMode: 'always', template: '{{npc_name}}：{{favor}}',
  }]);

  api.applySchemeObject(draft, { keepId: true });

  const after = api.getScheme();
  const ids = after.units.map(u => u.id);
  assert.ok(ids.includes('favor'), '新单元 favor 应已落地：' + JSON.stringify(ids));
  assert.equal(after.units.length, 4);
  const outIds = (after.review.outputs || []).map(o => o.id);
  assert.ok(outIds.includes('out_favor'), '新输出应已落地');
});

test('applySchemeObject keepId 保留方案 id 与名称', () => {
  const api = getNodeTestApi();
  api.setTestConfig({});
  const before = api.getScheme();
  const draft = JSON.parse(JSON.stringify(before));
  draft.name = ''; // 不给名 → 沿用旧名
  api.applySchemeObject(draft, { keepId: true });
  const after = api.getScheme();
  assert.equal(after.id, before.id);
  assert.equal(after.name, before.name);
});

test('删除当前自定义方案后切回默认方案，且不会用已删除方案覆盖默认配置', () => {
  const api = getNodeTestApi();
  api.setTestConfig({});
  const defaultScheme = structuredClone(api.getScheme());
  defaultScheme.id = 'default';
  defaultScheme.name = '默认方案';
  defaultScheme.showcaseHtml = '<div>DEFAULT_SCHEME_CONTENT</div>';
  defaultScheme.currentPreset = 'DEFAULT_PRESET';
  defaultScheme.presets = {
    DEFAULT_PRESET: {
      head: { role: 'system', content: 'DEFAULT_PROMPT_CONTENT' },
      modules: [{ id: 'default_module', name: 'default module', enabled: true, role: 'system', content: 'DEFAULT_MODULE_CONTENT' }],
      formatPrompt: { role: 'system', content: '' }, tail: { role: 'assistant', content: '' },
    },
  };
  defaultScheme.units = [{
    id: 'default_unit', name: 'default unit', enabled: true, trigger: { type: 'auto', everyN: 1 },
    impl: { type: 'inline', inline: { fields: [{ name: 'content', content: 'DEFAULT_UNIT_CONTENT' }] } },
  }];
  defaultScheme.review = { enabled: true, outputs: [{
    id: 'default_output', name: 'default output', enabled: true, source: 'fixed', sourceUnitId: '',
    placement: 'user_after', conditionMode: 'always', template: 'DEFAULT_OUTPUT_CONTENT',
  }] };

  const customScheme = structuredClone(defaultScheme);
  customScheme.id = 'custom_delete_me';
  customScheme.name = '待删除方案';
  customScheme.showcaseHtml = '<div>DELETED_SCHEME_CONTENT</div>';
  customScheme.currentPreset = 'DELETED_PRESET';
  customScheme.presets = {
    DELETED_PRESET: {
      head: { role: 'system', content: 'DELETED_PROMPT_CONTENT' },
      modules: [{ id: 'deleted_module', name: 'deleted module', enabled: true, role: 'system', content: 'DELETED_MODULE_CONTENT' }],
      formatPrompt: { role: 'system', content: '' }, tail: { role: 'assistant', content: '' },
    },
  };
  customScheme.units = [{
    id: 'deleted_unit', name: 'deleted unit', enabled: true, trigger: { type: 'auto', everyN: 1 },
    impl: { type: 'inline', inline: { fields: [{ name: 'content', content: 'DELETED_UNIT_CONTENT' }] } },
  }];
  customScheme.review = { enabled: true, outputs: [{
    id: 'deleted_output', name: 'deleted output', enabled: true, source: 'fixed', sourceUnitId: '',
    placement: 'user_after', conditionMode: 'always', template: 'DELETED_OUTPUT_CONTENT',
  }] };

  api.setTestConfig({
    schemes: {
      currentSchemeId: customScheme.id,
      list: {
        default: defaultScheme,
        [customScheme.id]: customScheme,
      },
    },
  });
  assert.equal(api.getTestConfig().showcaseHtml, customScheme.showcaseHtml, '删除前应投影自定义方案');

  const result = api.deleteCurrentScheme();
  const after = api.getTestConfig();
  assert.equal(result.ok, true);
  assert.equal(result.deletedId, customScheme.id);
  assert.equal(after.schemes.currentSchemeId, 'default');
  assert.equal(result.resetOnly, false);
  assert.equal(after.showcaseHtml, DEFAULT_SCHEME.showcaseHtml, 'showcase should reset to the source-defined default');
  assert.equal(after.currentPreset, DEFAULT_SCHEME.currentPreset);
  assert.equal(after.presets.DEFAULT_PRESET, undefined, 'polluted default preset should be removed');
  assert.equal(after.presets.DELETED_PRESET, undefined, 'deleted scheme preset should not remain');
  assert.deepEqual(after.units.map(unit => unit.id), DEFAULT_SCHEME.units.map(unit => unit.id), 'units should reset to the source-defined default');
  assert.deepEqual(after.review.outputs.map(output => output.id), DEFAULT_SCHEME.review.outputs.map(output => output.id), 'outputs should reset to the source-defined default');
  assert.equal(after.schemes.list.default.currentPreset, DEFAULT_SCHEME.currentPreset);
  assert.equal(after.schemes.list.default.presets.DEFAULT_PRESET, undefined, 'persisted default should not retain the polluted preset');
  assert.equal(after.schemes.list[customScheme.id], undefined);
});


test('deleting the sole default scheme resets it to the source-defined default', () => {
  const api = getNodeTestApi();
  const polluted = structuredClone(DEFAULT_SCHEME);
  polluted.id = 'default';
  polluted.name = 'Default scheme';
  polluted.currentPreset = 'BACKGROUND_EVOLUTION';
  polluted.presets = {
    BACKGROUND_EVOLUTION: {
      head: { role: 'system', content: 'polluted' },
      modules: [{ id: 'background_module', name: 'background', enabled: true, role: 'system', content: 'polluted' }],
      formatPrompt: { role: 'system', content: '' }, tail: { role: 'assistant', content: '' },
    },
  };
  polluted.units = [];
  polluted.review = { enabled: true, outputs: [] };

  api.setTestConfig({ schemes: { currentSchemeId: 'default', list: { default: polluted } } });
  const result = api.deleteCurrentScheme();
  const after = api.getTestConfig();

  assert.equal(result.ok, true);
  assert.equal(result.resetOnly, true);
  assert.equal(after.schemes.currentSchemeId, 'default');
  assert.equal(after.currentPreset, DEFAULT_SCHEME.currentPreset);
  assert.equal(after.presets.BACKGROUND_EVOLUTION, undefined);
  assert.deepEqual(after.units.map(unit => unit.id), DEFAULT_SCHEME.units.map(unit => unit.id));
  assert.deepEqual(after.review.outputs.map(output => output.id), DEFAULT_SCHEME.review.outputs.map(output => output.id));
});

test('duplicateScheme 复制进列表且不切换当前方案', () => {
  const api = getNodeTestApi();
  api.setTestConfig({});
  const before = api.getScheme();
  const listed = api.listSchemes();
  assert.ok(listed.some(s => s.id === before.id));
  const backup = api.duplicateScheme(before.id, { name: `${before.name}-备份-测试` });
  assert.ok(backup.id);
  assert.notEqual(backup.id, before.id);
  assert.equal(backup.name, `${before.name}-备份-测试`);
  assert.equal(api.getScheme().id, before.id, '备份后仍停留在原方案');
  const afterList = api.listSchemes();
  assert.ok(afterList.some(s => s.id === backup.id && s.name === backup.name));
});

test('duplicateScheme 可用传入快照备份，即使 live 方案已被改名', () => {
  const api = getNodeTestApi();
  api.setTestConfig({});
  const snap = JSON.parse(JSON.stringify(api.getScheme()));
  snap.name = '会话起点';
  const live = api.getScheme();
  live.name = '已经被改过';
  const backup = api.duplicateScheme(snap.id, { scheme: snap });
  assert.match(backup.name, /会话起点-备份-/);
  assert.equal(api.getScheme().id, snap.id);
});
