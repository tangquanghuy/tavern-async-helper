// 配置 Agent 工具集测试（阶段 1）：直接喂工具调用序列，断言草稿变化、错误三分类、read-before-edit、自校验闭环。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createToolset, ToolSystemError } from '../src/agent/tools.js';
import { validateScheme } from '../src/config/validate-scheme.js';

function baseScheme() {
  return {
    id: 's1', name: '测试方案',
    units: [
      {
        id: 'r', name: '审稿', enabled: true, trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string', desc: '点评' }] } } },
      },
    ],
    review: { outputs: [] },
    presets: { '默认': {} }, worldbook: { profiles: { default: { name: '默认方案' } } },
  };
}

function mk(draft) {
  return createToolset(draft, { validateScheme, apiProfiles: [{ id: 'api_primary', name: '副API 1', key: 'SECRET' }] });
}

test('createToolset 缺 validateScheme → 抛 ToolSystemError', () => {
  assert.throws(() => createToolset({}, {}), ToolSystemError);
});

test('specs 暴露全部工具，包含 read/write/finish', () => {
  const tk = mk(baseScheme());
  const names = tk.specs.map(s => s.function.name);
  for (const n of [
    'inspect_scheme', 'list_schemes', 'duplicate_scheme', 'list_units', 'get_unit', 'get_field_catalog', 'upsert_unit', 'upsert_output', 'validate', 'finish',
    'get_worldbook_profile', 'upsert_worldbook_profile', 'set_worldbook_settings',
    'get_format_fix', 'set_format_fix', 'get_review_config', 'set_review_config',
  ]) {
    assert.ok(names.includes(n), `缺工具 ${n}`);
  }
  const finish = tk.specs.find(s => s.function.name === 'finish');
  assert.match(finish.function.description, /世界书或正则写入/, 'finish 描述要求汇报敏感写入');
  assert.match(finish.function.description, /按模块\/目标对象.*批量回读|不要每写一个字段就回读/, 'finish 描述要求按模块批量回读核对');
  assert.match(finish.function.parameters.properties.summary.description, /目标位置/, 'finish.summary 描述要求目标位置');
});

test('list_units 返回摘要，含字段名', () => {
  const tk = mk(baseScheme());
  const res = tk.execute({ name: 'list_units' });
  assert.equal(res.isError, false);
  assert.equal(res.structured.units.length, 1);
  assert.deepEqual(res.structured.units[0].fields, ['comment']);
});

test('inspect_scheme 一次返回总览，但不把 list/inspect 当作已读', () => {
  const draft = baseScheme();
  const tk = mk(draft);
  const overview = tk.execute({ name: 'inspect_scheme' });
  assert.equal(overview.isError, false);
  assert.equal(overview.structured.units.length, 1);
  assert.equal(overview.structured.outputs.length, 0);
  assert.deepEqual(overview.structured.units[0].fields.map(f => f.key), ['comment']);
  tk.execute({ name: 'list_units' });
  tk.execute({ name: 'list_schema' });
  const blockedOut = tk.execute({ name: 'upsert_output', args: { output: { id: 'o1', name: '面板', enabled: true, sourceUnitId: 'r', source: 'render', placement: 'live_panel', conditionMode: 'always', template: '{{comment}}' } } });
  assert.equal(blockedOut.isError, true, 'inspect/list 不能放行字段引用');
  assert.match(blockedOut.structured.error, /get_field_catalog/);
  const blockedUnit = tk.execute({ name: 'upsert_unit', args: { unit: draft.units[0] } });
  assert.equal(blockedUnit.isError, true, 'inspect/list 不能放行覆盖单元');
  assert.match(blockedUnit.structured.error, /get_unit/);
  tk.execute({ name: 'get_field_catalog', args: { unitId: 'r' } });
  const res = tk.execute({ name: 'upsert_output', args: { output: { id: 'o1', name: '面板', enabled: true, sourceUnitId: 'r', source: 'render', placement: 'live_panel', conditionMode: 'always', template: '{{comment}}' } } });
  assert.equal(res.isError, false, 'get_field_catalog 后才允许配字段引用');
});

test('get_unit 不存在 → 可恢复错误（不抛）', () => {
  const tk = mk(baseScheme());
  const res = tk.execute({ name: 'get_unit', args: { id: 'nope' } });
  assert.equal(res.isError, true);
  assert.match(res.structured.error, /不存在/);
});

test('list_api_profiles 永不含 key', () => {
  const tk = mk(baseScheme());
  const res = tk.execute({ name: 'list_api_profiles' });
  const json = JSON.stringify(res.structured);
  assert.ok(!/SECRET/.test(json), '不能泄露 key');
  assert.equal(res.structured.apiProfiles[0].id, 'api_primary');
});

test('read-before-edit：未读就覆盖已存在单元 → 可恢复错误', () => {
  const draft = baseScheme();
  const tk = mk(draft);
  const res = tk.execute({ name: 'upsert_unit', args: { unit: { id: 'r', name: '改名', trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string' }] } } } } } });
  assert.equal(res.isError, true);
  assert.match(res.structured.error, /read-before-edit|还没读过/);
  assert.equal(draft.units[0].name, '审稿', '草稿不应被改');
});

test('先 get_unit 再覆盖 → 成功且自带校验', () => {
  const draft = baseScheme();
  const tk = mk(draft);
  tk.execute({ name: 'get_unit', args: { id: 'r' } });
  const res = tk.execute({ name: 'upsert_unit', args: { unit: { id: 'r', name: '改名', enabled: true, trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string' }] } } } } } });
  assert.equal(res.isError, false);
  assert.equal(res.structured.action, 'updated');
  assert.equal(draft.units[0].name, '改名');
  assert.equal(res.structured.validation.ok, true);
});

test('新增单元（id 不存在）无需先读', () => {
  const draft = baseScheme();
  const tk = mk(draft);
  const res = tk.execute({ name: 'upsert_unit', args: { unit: { id: 'new1', name: '新', enabled: true, trigger: { type: 'order', keyword: 'k' }, impl: { type: 'inline', inline: { fields: [{ name: 'a', content: 'x' }] } } } } });
  assert.equal(res.isError, false);
  assert.equal(res.structured.action, 'created');
  assert.equal(draft.units.length, 2);
});

test('upsert_output 引用字段但没读字段目录 → 可恢复错误', () => {
  const draft = baseScheme();
  const tk = mk(draft);
  const res = tk.execute({ name: 'upsert_output', args: { output: { id: 'o1', sourceUnitId: 'r', source: 'render', placement: 'live_panel', conditionMode: 'always', template: '{{comment}}' } } });
  assert.equal(res.isError, true);
  assert.match(res.structured.error, /字段目录|get_field_catalog/);
});

test('先 get_field_catalog 再配输出 → 成功，校验通过', () => {
  const draft = baseScheme();
  const tk = mk(draft);
  tk.execute({ name: 'get_field_catalog', args: { unitId: 'r' } });
  const res = tk.execute({ name: 'upsert_output', args: { output: { id: 'o1', name: '面板', enabled: true, sourceUnitId: 'r', source: 'render', placement: 'live_panel', conditionMode: 'always', template: '{{comment}}' } } });
  assert.equal(res.isError, false);
  assert.equal(res.structured.validation.ok, true);
  assert.equal(draft.review.outputs.length, 1);
});

test('配错字段：validateScheme 在写工具结果里回灌 error（自校验闭环）', () => {
  const draft = baseScheme();
  const tk = mk(draft);
  tk.execute({ name: 'get_field_catalog', args: { unitId: 'r' } });
  const res = tk.execute({ name: 'upsert_output', args: { output: { id: 'o1', name: '面板', enabled: true, sourceUnitId: 'r', source: 'render', placement: 'live_panel', conditionMode: 'always', template: '{{wrong_field}}' } } });
  assert.equal(res.isError, false, '写入本身成功（允许中间态非法）');
  assert.equal(res.structured.validation.ok, false, '但校验应报引用错误');
  assert.ok(res.structured.validation.errors.some(e => /没有的字段/.test(e.msg)));
});

test('delete_unit 报告失效的输出与决策来源', () => {
  const draft = baseScheme();
  draft.review.outputs.push({ id: 'o1', sourceUnitId: 'r', source: 'render', placement: 'live_panel', conditionMode: 'always', template: '{{comment}}' });
  const tk = mk(draft);
  const res = tk.execute({ name: 'delete_unit', args: { id: 'r' } });
  assert.equal(res.isError, false);
  assert.deepEqual(res.structured.orphanOutputs, ['o1']);
  assert.equal(draft.units.length, 0);
});

test('finish 在草稿非法时被打回', () => {
  const draft = baseScheme();
  draft.review.outputs.push({ id: 'bad', sourceUnitId: 'ghost', source: 'render', placement: 'user_after', conditionMode: 'always', template: 'x' });
  const tk = mk(draft);
  const res = tk.execute({ name: 'finish', args: { summary: '完成' } });
  assert.equal(res.isError, true);
  assert.equal(tk.finished, null);
});

test('finish 在草稿合法时成功，记录摘要', () => {
  const draft = baseScheme();
  const tk = mk(draft);
  const res = tk.execute({ name: 'finish', args: { summary: '加了一个面板' } });
  assert.equal(res.isError, false);
  assert.equal(res.structured.finished, true);
  assert.equal(res.structured.draftOnly, true);
  assert.equal(res.structured.requiresUserConfirmation, true);
  assert.equal(tk.finished.summary, '加了一个面板');
});

test('完整工作流执行相位：没有真实草稿改动时 finish 会被打回', () => {
  const draft = baseScheme();
  const tk = createToolset(draft, {
    validateScheme,
    phasePolicy: { phase: 'execute', writeToolsEnabled: true, requireDraftChange: true },
  });
  const res = tk.execute({ name: 'finish', args: { summary: '已配置完成' } });
  assert.equal(res.isError, true);
  assert.equal(res.structured.reasonCode, 'no_draft_changes');
  assert.equal(tk.finished, null);
});

test('完整工作流执行相位：只有元信息改动也允许进入草稿确认', () => {
  const draft = baseScheme();
  const tk = createToolset(draft, {
    validateScheme,
    phasePolicy: { phase: 'execute', writeToolsEnabled: true, requireDraftChange: true },
  });
  tk.execute({ name: 'set_meta', args: { name: '改名后的方案' } });
  const check = tk.execute({ name: 'inspect_scheme' });
  assert.equal(check.structured.name, '改名后的方案');
  const res = tk.execute({ name: 'finish', args: { summary: '已写入草稿：方案名改为「改名后的方案」；待用户确认应用' } });
  assert.equal(res.isError, false);
  assert.equal(tk.finished.summary, '已写入草稿：方案名改为「改名后的方案」；待用户确认应用');
});

test('完整工作流执行相位：普通草稿配置改动后 finish 可以通过', () => {
  const draft = baseScheme();
  const tk = createToolset(draft, {
    validateScheme,
    phasePolicy: { phase: 'execute', writeToolsEnabled: true, requireDraftChange: true },
  });
  tk.execute({ name: 'set_showcase_html', args: { html: '<div>配置面板</div>' } });
  const res = tk.execute({ name: 'finish', args: { summary: '已写入草稿：新增橱窗页面；待用户确认应用' } });
  assert.equal(res.isError, false);
  assert.equal(tk.finished.summary, '已写入草稿：新增橱窗页面；待用户确认应用');
});

test('完整工作流执行相位：finish 摘要不能把草稿说成已应用', () => {
  const draft = baseScheme();
  const tk = createToolset(draft, {
    validateScheme,
    phasePolicy: { phase: 'execute', writeToolsEnabled: true, requireDraftChange: true },
  });
  tk.execute({ name: 'set_showcase_html', args: { html: '<div>配置面板</div>' } });
  const bad = tk.execute({ name: 'finish', args: { summary: '已应用到方案，配置成功' } });
  assert.equal(bad.isError, true);
  assert.equal(bad.structured.reasonCode, 'finish_summary_overclaims_applied');
  assert.equal(tk.finished, null);

  const ok = tk.execute({ name: 'finish', args: { summary: '已写入草稿：新增橱窗页面；待用户确认应用' } });
  assert.equal(ok.isError, false);
  assert.equal(tk.finished.summary, '已写入草稿：新增橱窗页面；待用户确认应用');
});

test('完整工作流执行相位：空壳单元不能算配置成功', () => {
  const draft = baseScheme();
  const tk = createToolset(draft, {
    validateScheme,
    phasePolicy: { phase: 'execute', writeToolsEnabled: true, requireDraftChange: true },
  });
  tk.execute({ name: 'upsert_unit', args: { unit: { id: 'empty', name: '空壳', enabled: true, trigger: { type: 'auto', everyN: 1 }, impl: { type: 'sub', sub: { format: { fields: [] } } } } } });
  const res = tk.execute({ name: 'finish', args: { summary: '配置成功，新增单元已生效' } });
  assert.equal(res.isError, true);
  assert.equal(res.structured.reasonCode, 'finish_summary_overclaims_applied');
  assert.match(res.structured.error, /草稿|确认应用/);
  assert.equal(tk.finished, null);
});

test('完整工作流执行相位：只改草稿数据库也算真实改动', () => {
  const draft = baseScheme();
  const tk = createToolset(draft, {
    validateScheme,
    phasePolicy: { phase: 'execute', writeToolsEnabled: true, requireDraftChange: true },
  });
  tk.execute({ name: 'define_table', args: { name: 'memory', primaryKey: 'id', columns: [{ name: 'id', type: 'string' }, { name: 'text', type: 'string' }] } });
  const res = tk.execute({ name: 'finish', args: { summary: '已定义数据库表' } });
  assert.equal(res.isError, false);
  assert.ok(tk.draftDb.tables.memory);
});

test('完整工作流执行相位：已存在的会话草稿改动允许后续轮次 finish', () => {
  const baseline = baseScheme();
  const draft = JSON.parse(JSON.stringify(baseline));
  draft.showcaseHtml = '<div>上一轮草稿页面</div>';
  const tk = createToolset(draft, {
    validateScheme,
    phasePolicy: { phase: 'execute', writeToolsEnabled: true, requireDraftChange: true },
    changeBaselineDraft: baseline,
  });
  const res = tk.execute({ name: 'finish', args: { summary: '已写入草稿：沿用上一轮橱窗草稿改动；待用户确认应用' } });
  assert.equal(res.isError, false);
  assert.equal(tk.finished.summary, '已写入草稿：沿用上一轮橱窗草稿改动；待用户确认应用');
});

test('未知工具名 → 可恢复错误（不抛）', () => {
  const tk = mk(baseScheme());
  const res = tk.execute({ name: 'no_such_tool' });
  assert.equal(res.isError, true);
  assert.match(res.structured.error, /未知工具/);
});

test('get_schema_doc 按 topic 返回，省略只给主题清单', () => {
  const tk = mk(baseScheme());
  assert.equal(tk.execute({ name: 'get_schema_doc', args: { topic: 'enums' } }).structured.topic, 'enums');
  const listed = tk.execute({ name: 'get_schema_doc' });
  assert.equal(listed.structured.topic, '');
  assert.ok(Array.isArray(listed.structured.topics) && listed.structured.topics.includes('unit'));
  assert.equal(listed.structured.doc, undefined);
  const unknown = tk.execute({ name: 'get_schema_doc', args: { topic: 'not-a-topic' } });
  assert.equal(unknown.reasonCode, 'schema_topic_unknown');
});

test('canonical ToolResult 形状：callId/name/content/isError/structured', () => {
  const tk = mk(baseScheme());
  const res = tk.execute({ id: 'c1', name: 'list_units' });
  assert.equal(res.callId, 'c1');
  assert.equal(res.name, 'list_units');
  assert.equal(typeof res.content, 'string');
  assert.equal(res.isError, false);
  assert.ok(res.structured);
});

// ===== 橱窗页面工具 =====

test('showcase 工具暴露在 specs', () => {
  const names = mk(baseScheme()).specs.map(s => s.function.name);
  for (const n of ['get_showcase_html', 'set_showcase_html', 'replace_in_showcase']) {
    assert.ok(names.includes(n), `缺工具 ${n}`);
  }
});

test('set_showcase_html：空页面可直接新建（无需先读）', () => {
  const draft = baseScheme();
  const tk = mk(draft);
  const res = tk.execute({ name: 'set_showcase_html', args: { html: '<div>hi</div>' } });
  assert.equal(res.isError, false);
  assert.equal(res.structured.action, 'created');
  assert.equal(draft.showcaseHtml, '<div>hi</div>');
});

test('set_showcase_html：覆盖已有页面前必须先 get（read-before-edit）', () => {
  const draft = baseScheme();
  draft.showcaseHtml = '<div>old</div>';
  const tk = mk(draft);
  const res = tk.execute({ name: 'set_showcase_html', args: { html: '<div>new</div>' } });
  assert.equal(res.isError, true);
  assert.match(res.structured.error, /get_showcase_html|read-before-edit/);
  assert.equal(draft.showcaseHtml, '<div>old</div>', '草稿不应被改');
});

test('get → set_showcase_html：先读后覆盖成功', () => {
  const draft = baseScheme();
  draft.showcaseHtml = '<div>old</div>';
  const tk = mk(draft);
  tk.execute({ name: 'get_showcase_html' });
  const res = tk.execute({ name: 'set_showcase_html', args: { html: '<div>new</div>' } });
  assert.equal(res.isError, false);
  assert.equal(res.structured.action, 'overwritten');
  assert.equal(draft.showcaseHtml, '<div>new</div>');
});

test('replace_in_showcase：唯一命中则增量替换', () => {
  const draft = baseScheme();
  draft.showcaseHtml = '<div class="bar" style="width:0%"></div>';
  const tk = mk(draft);
  tk.execute({ name: 'get_showcase_html' });
  const res = tk.execute({ name: 'replace_in_showcase', args: { oldStr: 'width:0%', newStr: 'width:80%' } });
  assert.equal(res.isError, false);
  assert.equal(draft.showcaseHtml, '<div class="bar" style="width:80%"></div>');
});

test('replace_in_showcase：未读先改 → 报错；命中多处 → 报错', () => {
  const draft = baseScheme();
  draft.showcaseHtml = '<span>x</span><span>x</span>';
  const tk = mk(draft);
  const noRead = tk.execute({ name: 'replace_in_showcase', args: { oldStr: 'x', newStr: 'y' } });
  assert.equal(noRead.isError, true);
  assert.match(noRead.structured.error, /get_showcase_html/);
  tk.execute({ name: 'get_showcase_html' });
  const multi = tk.execute({ name: 'replace_in_showcase', args: { oldStr: '<span>x</span>', newStr: '<b>y</b>' } });
  assert.equal(multi.isError, true);
  assert.match(multi.structured.error, /多处|唯一/);
});

test('inspect_scheme 含世界书方案、正文抽取、审阅和默认预设', () => {
  const draft = baseScheme();
  draft.currentPreset = '默认';
  draft.formatFix = { enabled: true, bodyTagsText: '<now_plot></now_plot>' };
  draft.review.enabled = true;
  draft.review.appendWaitTimeoutMs = 8000;
  const tk = mk(draft);
  const res = tk.execute({ name: 'inspect_scheme' });
  assert.equal(res.isError, false);
  assert.equal(res.structured.currentPreset, '默认');
  assert.equal(res.structured.worldbook.selectedProfileId, 'default');
  assert.ok(res.structured.worldbook.profiles.some(p => p.id === 'default'));
  assert.equal(res.structured.formatFix.bodyTagsText, '<now_plot></now_plot>');
  assert.equal(res.structured.outputGate.enabled, true);
});

test('世界书方案：未读就覆盖已有方案 → 可恢复错误', () => {
  const draft = baseScheme();
  const tk = mk(draft);
  const res = tk.execute({
    name: 'upsert_worldbook_profile',
    args: { id: 'default', name: '改名', activationMode: 'force_selected' },
  });
  assert.equal(res.isError, true);
  assert.match(res.structured.error, /get_worldbook_profile/);
});

test('世界书方案：新建、设为当前、回读勾选', () => {
  const draft = baseScheme();
  const tk = createToolset(draft, {
    validateScheme,
    apiProfiles: [{ id: 'api_primary', name: '副API 1' }],
    confirmedRisks: ['worldbook.force_selected', 'worldbook.selectEjs', 'worldbook.settings'],
  });
  const created = tk.execute({
    name: 'upsert_worldbook_profile',
    args: {
      id: 'lore',
      name: '后台世界正式资料',
      selectedBook: '创世回廊5.1',
      activationMode: 'force_selected',
      enabledEntries: { '创世回廊5.1': ['4', '607'] },
      selectEjs: "<%_ select('当前变量') _%>",
    },
  });
  assert.equal(created.isError, false, created.structured && created.structured.error);
  assert.equal(created.structured.action, 'created');
  assert.deepEqual(draft.worldbook.profiles.lore.enabledEntries['创世回廊5.1'], ['4', '607']);
  const set = tk.execute({ name: 'set_worldbook_settings', args: { selectedProfileId: 'lore' } });
  assert.equal(set.isError, false);
  assert.equal(draft.worldbook.selectedProfileId, 'lore');
  assert.equal(draft.units[0].impl.sub.worldbookProfileId, 'lore');
  const got = tk.execute({ name: 'get_worldbook_profile', args: { id: 'lore' } });
  assert.equal(got.structured.profile.activationMode, 'force_selected');
  assert.equal(got.structured.profile.hasSelectEjs, undefined);
  assert.match(got.structured.profile.selectEjs, /当前变量/);
});

test('世界书方案：不能删 default，也不能删当前方案', () => {
  const draft = baseScheme();
  const tk = createToolset(draft, {
    validateScheme,
    apiProfiles: [{ id: 'api_primary', name: '副API 1' }],
    confirmedRisks: ['worldbook.settings'],
  });
  tk.execute({ name: 'upsert_worldbook_profile', args: { id: 'lore', name: '资料' } });
  tk.execute({ name: 'set_worldbook_settings', args: { selectedProfileId: 'lore' } });
  const delDefault = tk.execute({ name: 'delete_worldbook_profile', args: { id: 'default' } });
  assert.equal(delDefault.isError, true);
  const delCurrent = tk.execute({ name: 'delete_worldbook_profile', args: { id: 'lore' } });
  assert.equal(delCurrent.isError, true);
  tk.execute({ name: 'set_worldbook_settings', args: { selectedProfileId: 'default' } });
  const delLore = tk.execute({ name: 'delete_worldbook_profile', args: { id: 'lore' } });
  assert.equal(delLore.isError, false);
  assert.ok(!draft.worldbook.profiles.lore);
});

test('set_format_fix：已有规则未读先改 → 报错；先读后改成功', () => {
  const draft = baseScheme();
  draft.formatFix = { enabled: true, bodyTagsText: '<old></old>' };
  const tk = mk(draft);
  const noRead = tk.execute({ name: 'set_format_fix', args: { bodyTagsText: '<now_plot></now_plot>' } });
  assert.equal(noRead.isError, true);
  tk.execute({ name: 'get_format_fix' });
  const ok = tk.execute({ name: 'set_format_fix', args: { bodyTagsText: '<now_plot></now_plot>', bodyStripOtherTags: true } });
  assert.equal(ok.isError, false);
  assert.equal(draft.formatFix.bodyTagsText, '<now_plot></now_plot>');
});

test('set_meta 可写 currentPreset 与 regexEnabled；不存在的预设会报错', () => {
  const draft = baseScheme();
  const tk = mk(draft);
  const bad = tk.execute({ name: 'set_meta', args: { currentPreset: '没有这个' } });
  assert.equal(bad.isError, true);
  const ok = tk.execute({ name: 'set_meta', args: { currentPreset: '默认', regexEnabled: false } });
  assert.equal(ok.isError, false);
  assert.equal(draft.currentPreset, '默认');
  assert.equal(draft.regexEnabled, false);
});

test('set_review_config 写开关和超时，不碰 outputs', () => {
  const draft = baseScheme();
  draft.review.outputs = [{ id: 'o1', placement: 'live_panel' }];
  const tk = mk(draft);
  const res = tk.execute({
    name: 'set_review_config',
    args: { enabled: true, appendWaitTimeoutMs: 8000, waiterTimeoutMs: 120000 },
  });
  assert.equal(res.isError, false);
  assert.equal(draft.review.enabled, true);
  assert.equal(draft.review.appendWaitTimeoutMs, 8000);
  assert.equal(draft.review.outputs[0].id, 'o1');
});

test('define_table 写入 desc 与 persistLevel 到方案表定义', () => {
  const draft = baseScheme();
  const tk = createToolset(draft, {
    validateScheme,
    apiProfiles: [{ id: 'api_primary', name: '副API 1' }],
    confirmedRisks: ['table.persistLevel=character'],
  });
  const res = tk.execute({
    name: 'define_table',
    args: {
      name: 'bg_world_meta',
      primaryKey: 'scope',
      desc: '世界时间锚点',
      persistLevel: 'character',
      columns: [
        { name: 'scope', type: 'string', desc: '固定 current' },
        { name: 'clock', type: 'string' },
      ],
    },
  });
  assert.equal(res.isError, false, res.structured && res.structured.error);
  assert.equal(res.structured.persistLevel, 'character');
  assert.equal(draft.database.tables[0].persistLevel, 'character');
  assert.equal(draft.database.tables[0].desc, '世界时间锚点');
  assert.equal(draft.database.tables[0].columns[0].desc, '固定 current');
  const listed = tk.execute({ name: 'list_schema' });
  const table = listed.structured.tables.find(t => t.name === 'bg_world_meta');
  assert.equal(table.persistLevel, 'character');
});

test('list_schemes / duplicate_scheme 经注入回调读写本机方案列表', () => {
  const schemes = [{ id: 's1', name: '测试方案' }];
  const tk = createToolset(baseScheme(), {
    validateScheme,
    listSchemes: () => schemes.slice(),
    duplicateScheme: (sourceId, opts = {}) => {
      const src = schemes.find(s => s.id === (sourceId || 's1')) || schemes[0];
      const backup = { id: 's1_bak', name: opts.name || `${src.name}-备份-x` };
      schemes.push(backup);
      return backup;
    },
  });
  const listed = tk.execute({ name: 'list_schemes' });
  assert.equal(listed.isError, false);
  assert.equal(listed.structured.schemes.length, 1);
  const dup = tk.execute({ name: 'duplicate_scheme', args: { name: '测试方案-备份-手工' } });
  assert.equal(dup.isError, false);
  assert.equal(dup.structured.backup.id, 's1_bak');
  assert.equal(schemes.length, 2);
});

test('upsert_output_module 已退役，必须改用新写工具', () => {
  const tk = mk(baseScheme());
  const res = tk.execute({
    name: 'upsert_output_module',
    args: { module: { id: 'x', placement: 'live_panel', sourceUnitId: 'r', template: '{{comment}}' } },
  });
  assert.equal(res.isError, true);
  assert.equal(res.structured.reasonCode, 'legacy_tool_retired');
  assert.match(res.structured.error, /upsert_output|upsert_data_write/);
});

test('高危写入未确认时不改草稿，只暂停询问', () => {
  const draft = baseScheme();
  const pending = [];
  const tk = createToolset(draft, {
    validateScheme,
    onPendingRiskWrite: (item) => pending.push(item),
  });
  const res = tk.execute({ name: 'set_review_config', args: { enabled: false } });
  assert.equal(res.structured.control, 'await_user');
  assert.equal(draft.review.enabled, undefined);
  assert.equal(pending[0].key, 'review.enabled=false');
  const confirmed = createToolset(draft, {
    validateScheme,
    confirmedRisks: ['review.enabled=false'],
  });
  const ok = confirmed.execute({ name: 'set_review_config', args: { enabled: false } });
  assert.equal(ok.isError, false);
  assert.equal(draft.review.enabled, false);
});

test('lite 执行相位没有草稿改动时 finish 也会被打回', () => {
  const draft = baseScheme();
  const tk = createToolset(draft, {
    validateScheme,
    phasePolicy: { phase: 'execute', writeToolsEnabled: true, requireDraftChange: true },
  });
  const res = tk.execute({ name: 'finish', args: { summary: '已写入草稿，待确认应用' } });
  assert.equal(res.isError, true);
  assert.equal(res.structured.reasonCode, 'no_draft_changes');
});
