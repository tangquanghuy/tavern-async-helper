import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const URL = 'http://localhost:8849/%E5%BC%82%E6%AD%A5%E5%8A%A9%E6%89%8B-project/proto/%E9%9D%A2%E6%9D%BF%E5%8E%9F%E5%9E%8B-dist.html';

async function waitForServer(page) {
  let last;
  for (let i = 0; i < 30; i++) {
    try { await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 1200 }); return; }
    catch (error) { last = error; await sleep(100); }
  }
  throw last;
}

test('database page uses a visual table builder with stable primary-key interactions', async () => {
  const server = spawn(process.execPath, ['proto/server.mjs'], { stdio: 'ignore', windowsHide: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1680, height: 1024 } });
    await waitForServer(page);
    await page.waitForSelector('#acu_anticliche_agent-frame', { timeout: 10000 });
    await page.click('.nav-item[data-tab="db"]');
    await page.waitForSelector('.database-editor');

    assert.equal(await page.locator('.db-create-panel.is-open').count(), 1);
    assert.equal(await page.locator('[data-db-create-columns]').isHidden(), true);
    assert.equal(await page.locator('[data-db-column]').count(), 1);
    assert.equal(await page.locator('[data-db-create-pk]').inputValue(), 'id');

    await page.click('[data-act="dbCancelCreate"]');
    assert.equal(await page.locator('.db-create-panel.is-open').count(), 0);
    await page.click('[data-act="dbToggleCreate"]');
    assert.equal(await page.locator('.db-create-panel.is-open').count(), 1);

    await page.fill('[data-db-create-name]', 'npc_relations');
    await page.click('[data-act="dbAddColumn"]');
    const rows = page.locator('[data-db-column]');
    assert.equal(await rows.count(), 2);
    assert.equal(await page.locator('[data-db-create-pk]').inputValue(), 'id');

    await rows.nth(1).locator('[data-db-column-name]').fill('favor');
    await rows.nth(1).locator('[data-db-column-type]').selectOption('number');
    assert.equal(await page.locator('[data-db-create-columns]').inputValue(), '[{"name":"id","type":"string"},{"name":"favor","type":"number"}]');

    await rows.nth(1).locator('[data-db-column-primary]').check();
    assert.equal(await page.locator('[data-db-create-pk]').inputValue(), 'favor');
    await rows.nth(1).locator('[data-act="dbRemoveColumn"]').click();
    assert.equal(await page.locator('[data-db-column]').count(), 1);
    assert.equal(await page.locator('[data-db-create-pk]').inputValue(), 'id');

    await page.click('[data-act="dbAddColumn"]');
    await page.click('[data-act="dbCreateTable"]');
    await page.waitForFunction(() => document.querySelector('[data-role="dbCreateErrors"]')?.textContent.length > 0);
    assert.match(await page.locator('[data-role="dbCreateErrors"]').textContent(), /\u5b57\u6bb5\u540d/);

    const layout = await page.evaluate(() => {
      const body = document.querySelector('.panel-sec.active .sec-body');
      const dryRun = document.querySelector('[data-role="dbDryRunPanel"]');
      const workspace = document.querySelector('.db-workspace-card');
      return {
        overflow: body.scrollWidth - body.clientWidth,
        dryRunOutsideWorkspace: !!(dryRun && workspace && !workspace.contains(dryRun)),
        visualRows: document.querySelectorAll('[data-db-column]').length,
      };
    });
    assert.ok(layout.overflow <= 1, `horizontal overflow: ${layout.overflow}`);
    assert.equal(layout.dryRunOutsideWorkspace, true);
    assert.equal(layout.visualRows, 2);
  } finally {
    await browser.close();
    server.kill();
  }
});
