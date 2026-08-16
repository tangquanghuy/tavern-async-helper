import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getNodeTestApi } from './node-test-api.mjs';

const api = getNodeTestApi();

test('Debug 真实输出开关默认为关闭并作为机器级配置持久化', () => {
  const initial = api.setTestConfig({});
  assert.equal(initial.debugActivateOutputs, false);

  const enabled = api.setTestConfig({ debugActivateOutputs: true });
  assert.equal(enabled.debugActivateOutputs, true);
  assert.equal(api.serializeConfig().debugActivateOutputs, true);

  api.setTestConfig({ debugActivateOutputs: false });
});

test('Debug 调用按钮接线到真实输出管线并与下拉框保持同高', async () => {
  const [renderSource, runtimeSource, cssSource] = await Promise.all([
    readFile(new URL('../src/panel/render.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/runtime/runtime.js', import.meta.url), 'utf8'),
    readFile(new URL('../src/panel/panel.css', import.meta.url), 'utf8'),
  ]);

  assert.match(renderSource, /data-role="debugActivateOutputs"/);
  assert.match(renderSource, /await runDebugWorker\(workerId, \{ activateOutputs:/);
  assert.match(renderSource, /class="btn primary" data-act="runDebugWorker"/);
  assert.match(runtimeSource, /async function runDebugWorker\(workerId, options = \{\}\)/);
  assert.match(runtimeSource, /if \(activateOutputs\) \{[\s\S]*?enqueueReadyAppend\(/);
  assert.match(runtimeSource, /副 API 返回无法解析为 JSON，请查看「副 API 原文」/);
  assert.match(renderSource, /<div class="debug-pre-label">副 API 原文<\/div>/);
  const manualIdx = renderSource.indexOf('手动调试返回');
  const autoIdx = renderSource.indexOf('最近自动副 API 返回');
  assert.ok(manualIdx > 0 && autoIdx > 0 && manualIdx < autoIdx, '手动调试返回应排在自动返回之前');
  assert.match(cssSource, /\.debug-call-actions \.btn\{height:44px;\}/);
  assert.match(cssSource, /\.debug-pre\.raw\.error/);
});

test('自动副 API 即使不入聊天追加队列也会立刻派发库/世界书落点', async () => {
  const runtimeSource = await readFile(new URL('../src/runtime/runtime.js', import.meta.url), 'utf8');
  assert.match(runtimeSource, /enqueue !== false[\s\S]*enqueueReadyAppend\([\s\S]*else \{[\s\S]*await scheduleSinkOutputs\(unit\.id\)/);
  assert.match(runtimeSource, /dispatchUnitPlan[\s\S]*await scheduleSinkOutputs\(result\.unitId \|\| item\.unit\.id\)/);
});

test('后台单元成功通知在楼层写入之前弹出，重生成会回滚并重跑', async () => {
  const runtimeSource = await readFile(new URL('../src/runtime/runtime.js', import.meta.url), 'utf8');
  const successAt = runtimeSource.indexOf('notify(\'success\', `「${unitLabel}」调用完成`)');
  const persistAt = runtimeSource.indexOf('await persistLiveReviewShell(liveReview.messageId, liveReview.reviewId, \'note\', finalStatusText)');
  assert.ok(successAt > 0 && persistAt > successAt, '成功弹窗应在 persistLiveReviewShell 之前');
  assert.match(runtimeSource, /String\(type \|\| ''\) === 'regenerate'/);
  assert.match(runtimeSource, /rollbackRegeneratingFloor\(\)/);
  assert.match(runtimeSource, /collectRerunAutoUnits\(/);
});