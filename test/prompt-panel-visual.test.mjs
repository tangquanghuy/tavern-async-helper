import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const URL = 'http://localhost:8849/异步助手-project/proto/面板原型-dist.html';

async function waitForServer(page) {
  let last;
  for (let i = 0; i < 30; i++) {
    try { await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 1200 }); return; }
    catch (error) { last = error; await sleep(100); }
  }
  throw last;
}

test('真实 dist 面板：提示词页保持老版头部—任意板块—尾部布局', async () => {
  const server = spawn(process.execPath, ['proto/server.mjs'], { stdio: 'ignore', windowsHide: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1680, height: 1024 } });
    await waitForServer(page);
    await page.waitForSelector('#acu_anticliche_agent-frame', { timeout: 10000 });
    await page.click('.nav-item[data-tab="prompt"]');
    await page.waitForSelector('[data-role="moduleList"] [data-pm="head"]');

    const layout = await page.evaluate(() => {
      const body = document.querySelector('.panel-sec.active .sec-body');
      const list = document.querySelector('[data-role="moduleList"]');
      const editor = list.querySelector('.prompt-preset-v2');
      const children = Array.from(editor.children);
      const addIndex = children.findIndex(element => element.matches('[data-act="addModule"]'));
      const formatIndex = children.findIndex(element => element.matches('[data-pm="formatPrompt"]'));
      const tailIndex = children.findIndex(element => element.matches('[data-pm="tail"]'));
      return {
        flowCount: document.querySelectorAll('.preset-flow').length,
        workspaceCount: document.querySelectorAll('.prompt-workspace').length,
        headCount: editor.querySelectorAll('[data-pm="head"]').length,
        middleCount: editor.querySelectorAll('[data-mid]').length,
        formatCount: editor.querySelectorAll('[data-pm="formatPrompt"]').length,
        tailCount: editor.querySelectorAll('[data-pm="tail"]').length,
        orderedEnding: addIndex >= 0 && formatIndex > addIndex && tailIndex > formatIndex,
        addText: editor.querySelector('[data-act="addModule"]')?.textContent.trim(),
        previewBelow: document.querySelector('.prompt-preview-card')?.previousElementSibling === list,
        previewCollapsed: document.querySelector('.prompt-preview-card')?.classList.contains('pm-collapsed'),
        horizontalOverflow: body.scrollWidth - body.clientWidth,
      };
    });
    assert.deepEqual(layout, {
      flowCount: 0,
      workspaceCount: 0,
      headCount: 1,
      middleCount: 2,
      formatCount: 1,
      tailCount: 1,
      orderedEnding: true,
      addText: '＋ 新增提示词板块',
      previewBelow: true,
      previewCollapsed: true,
      horizontalOverflow: layout.horizontalOverflow,
    });
    assert.ok(layout.horizontalOverflow <= 1, `出现横向滚动：${layout.horizontalOverflow}`);
    assert.equal(await page.locator('[data-role="moduleList"] .pm-body textarea[data-module-content]').count(), 0);
    assert.equal(await page.locator('[data-role="moduleList"] [data-module-input-label]').count(), 0);
    assert.equal(await page.locator('[data-role="moduleList"] .card.pm-collapsed').count() > 0, true);

    await page.click('[data-pm="head"] [data-act="pmToggle"]');
    assert.equal(await page.locator('[data-pm="head"] textarea[data-preset-block-content="head"]').isVisible(), true);

    const beforeAdd = await page.locator('[data-role="moduleList"] [data-mid]').count();
    await page.click('[data-role="moduleList"] [data-act="addModule"]');
    assert.equal(await page.locator('[data-role="moduleList"] [data-mid]').count(), beforeAdd + 1);
    assert.equal(await page.locator('[data-role="moduleList"] .m-name').last().inputValue(), '新模块');
    await page.click('[data-role="moduleList"] [data-mid]:not(.pm-body) [data-act="pmToggle"]');
    assert.equal(await page.locator('[data-role="moduleList"] [data-mid]:not(.pm-body) textarea[data-module-content]').first().isVisible(), true);
  } finally {
    await browser.close();
    server.kill();
  }
});
