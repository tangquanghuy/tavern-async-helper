import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const URL = 'http://localhost:8849/异步助手-project/proto/面板原型-dist.html';
async function open(page) {
  let last;
  for (let i = 0; i < 30; i++) {
    try { await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 1200 }); return; }
    catch (error) { last = error; await sleep(100); }
  }
  throw last;
}

test('数据库页分开展示数据写入规则和命名视图，并可新增复制宏', async () => {
  const server = spawn(process.execPath, ['proto/server.mjs'], { stdio: 'ignore', windowsHide: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1680, height: 1024 } });
    const errors = []; page.on('pageerror', error => errors.push(String(error.stack || error))); page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await open(page);
    await page.waitForSelector('#acu_anticliche_agent-frame');
    await page.click('.nav-item[data-tab="db"]');
    await page.waitForSelector('[data-panel="db"].active');
    const db = page.locator('[data-panel="db"]');
    assert.equal(await db.locator('.db-auto-tab[data-auto-tab="writes"]').count(), 1);
    assert.equal(await db.locator('.db-auto-tab[data-auto-tab="views"]').count(), 1);
    assert.equal(await db.locator('[data-role="dbAutoWrites"]').isVisible(), true);
    assert.equal(await db.locator('[data-role="dbAutoViews"]').isVisible(), false);
    const visibleText = await db.innerText();
    assert.doesNotMatch(visibleText, /db_table|worldbook_entry|sourceUnitId|primaryKeyFrom|rowsFrom|__acu_field_db__|Tier 2/);
    await db.locator('.db-auto-tab[data-auto-tab="views"]').click();
    assert.equal(await db.locator('[data-role="dbAutoViews"]').isVisible(), true);
    assert.equal(await db.locator('[data-role="dbAutoWrites"]').isVisible(), false);
    const before = await db.locator('[data-view-id]').count();
    await db.locator('[data-act="addDataView"]').click();
    const actual = await db.locator('[data-view-id]').count();
    assert.equal(actual, before + 1, JSON.stringify(errors));
    assert.equal(await db.locator('[data-view-id] [data-act="copyDataViewMacro"]').last().count(), 1);
    assert.equal(await db.locator('[data-role="dataViewVisual"]').count(), actual);
    const overflow = await db.locator('.sec-body').evaluate(element => element.scrollWidth - element.clientWidth);
    assert.ok(overflow <= 1);
    await page.screenshot({ path: '.playwright-mcp/data-query-panel.png', fullPage: true });
  } finally {
    await browser.close();
    server.kill();
  }
});
