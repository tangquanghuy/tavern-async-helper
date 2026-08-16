import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { getNodeTestApi } from '../src/test-api.js';
import { buildPanelShell, dbTableDetailHtml, outputSourceSelectHtml, placementSelectHtml } from '../src/panel/render.js';

test('IU：窄屏顶栏有高级抽屉入口，侧栏遮罩可关', () => {
  const html = buildPanelShell();
  assert.match(html, /class="tb-adv"/);
  assert.match(html, /data-act="sideDrawer"/);
  assert.match(html, /class="side-scrim"/);
  assert.match(html, /data-act="sideDrawerClose"/);
  assert.match(html, /class="scheme-menu-new"/);
});

test('IU：提示词页保留具体预览单元选择器，默认只展示模型可见提示词', () => {
  const html = buildPanelShell();
  assert.match(html, /data-role="promptPreviewUnit"/);
  assert.match(html, /data-role="promptPreview"/);
  const source = fs.readFileSync(new URL('../src/panel/render.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /Schema、输入摘要与脱敏请求|redacted request/);
});

test('IU：未知 placement 在真实下拉中保留原值，不回退 user_after', () => {
  const html = placementSelectHtml('future_sink');
  assert.match(html, /value="future_sink" selected data-unknown="true"/);
  assert.match(html, /历史配置位置（请重新选择）/);
});

test('IU：真实输出来源下拉包含 content', () => {
  assert.match(outputSourceSelectHtml('content'), /value="content" selected/);
  assert.match(outputSourceSelectHtml('content'), /单元自然语言内容/);
});

test('IU：数据库详情行提供删除操作', () => {
  const html = dbTableDetailHtml({ name: 't', primaryKey: 'id', columns: [{ name: 'id', type: 'string' }], rows: { a: { id: 'a' } } });
  assert.match(html, /data-act="dbDeleteRow"/);
  assert.match(html, /data-key="a"/);
});

test('IU：renderModules 的真实源码不再写 CONFIG.waiter 或 preset.format', () => {
  const source = fs.readFileSync(new URL('../src/panel/render.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /CONFIG\.waiter/);
  assert.doesNotMatch(source, /ensurePresetFormat|getPresetFormat/);
  assert.match(source, /buildPromptPresetEditorModel/);
  assert.match(source, /databaseEditorHtml/);
  assert.match(source, /outputTargetEditorHtml/);
});

test('IU：输出模块字段宏用字段名，不用模型说明当按钮字', () => {
  const source = fs.readFileSync(new URL('../src/panel/render.js', import.meta.url), 'utf8');
  assert.match(source, /function outputFieldLabel/);
  assert.match(source, /outputMacroButton\(outputFieldLabel\(f\)/);
  assert.match(source, /esc\(outputFieldLabel\(field\)\)/);
  assert.match(source, /业务字段/);
  assert.match(source, /acu_view/);
  assert.doesNotMatch(source, /outputMacroButton\(f\.desc/);
});

test('IU：单元 UI 暴露四种 responseMode 和嵌套字段类型', () => {
  const source = fs.readFileSync(new URL('../src/panel/render.js', import.meta.url), 'utf8');
  assert.match(source, /u-response-mode/);
  assert.match(source, /dual_block/);
  assert.match(source, /json_patch/);
  assert.match(source, /renderUnitFieldTree/);
  const editor = fs.readFileSync(new URL('../src/panel/unit-field-editor.js', import.meta.url), 'utf8');
  assert.match(editor, /\['object', '对象'\]/);
  assert.match(editor, /u-f-json/);
  assert.doesNotMatch(editor, /对象（键是名字）/);
  const api = getNodeTestApi();
  assert.ok(api.constants.OUTPUT_PLACEMENTS.includes('db_table'));
});
