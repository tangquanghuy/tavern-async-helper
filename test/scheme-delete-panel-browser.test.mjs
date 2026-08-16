import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';
import { DEFAULT_SCHEME } from '../src/config/defaults.js';

const URL = 'http://localhost:8849/%E5%BC%82%E6%AD%A5%E5%8A%A9%E6%89%8B-project/proto/%E9%9D%A2%E6%9D%BF%E5%8E%9F%E5%9E%8B-dist.html';
const SCRIPT_ID = 'acu_anticliche_agent';

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function makePreset(moduleId, marker) {
  return {
    promptStructureVersion: 2,
    head: { role: 'system', content: marker + '_HEAD' },
    modules: [{ id: moduleId, name: marker, enabled: true, kind: 'task', role: 'system', content: marker + '_CONTENT' }],
    formatPrompt: { role: 'system', content: '' },
    tail: { role: 'assistant', content: '' },
    showWorldbook: false,
  };
}

function makeUnit(id, name) {
  return {
    id, name, enabled: true,
    trigger: { type: 'auto', everyN: 1 },
    impl: { type: 'inline', inline: { fields: [{ name: 'content', content: name }] } },
    inputs: { worldbookEntries: [], databaseQueries: [] },
    timeoutMs: 120000,
  };
}

function makeOutput(id, name) {
  return {
    id, name, enabled: true, source: 'fixed', sourceUnitId: '',
    placement: 'user_after', conditionMode: 'always', conditionField: '', template: name,
  };
}

async function waitForServer(page) {
  let last;
  for (let i = 0; i < 30; i++) {
    try { await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 1200 }); return; }
    catch (error) { last = error; await sleep(100); }
  }
  throw last;
}

test('deleting the active scheme immediately rebuilds hidden preset/output/unit DOM from default', async () => {
  const defaultScheme = clone(DEFAULT_SCHEME);
  defaultScheme.id = 'default';
  defaultScheme.name = 'Default scheme';
  defaultScheme.currentPreset = 'DEFAULT_PRESET';
  defaultScheme.presets = { DEFAULT_PRESET: makePreset('default_module', 'DEFAULT_MARKER') };
  defaultScheme.units = [makeUnit('default_unit', 'DEFAULT_UNIT')];
  defaultScheme.review = { enabled: true, outputs: [makeOutput('default_output', 'DEFAULT_OUTPUT')] };

  const deletedScheme = clone(defaultScheme);
  deletedScheme.id = 'delete_me';
  deletedScheme.name = 'Delete me';
  deletedScheme.currentPreset = 'DELETED_PRESET';
  deletedScheme.presets = { DELETED_PRESET: makePreset('deleted_module', 'DELETED_MARKER') };
  deletedScheme.units = [makeUnit('deleted_unit', 'DELETED_UNIT')];
  deletedScheme.review = { enabled: true, outputs: [makeOutput('deleted_output', 'DELETED_OUTPUT')] };

  const saved = {
    schemes: {
      currentSchemeId: deletedScheme.id,
      list: { default: defaultScheme, [deletedScheme.id]: deletedScheme },
    },
  };
  const varsLiteral = JSON.stringify({ script: { [SCRIPT_ID]: saved } }).replace(/</g, '\\u003c');
  const factoryPreset = DEFAULT_SCHEME.currentPreset;

  const server = spawn(process.execPath, ['proto/server.mjs'], { stdio: 'ignore', windowsHide: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1680, height: 1024 } });
    await page.route(URL, async route => {
      const response = await route.fetch();
      const html = await response.text();
      const patched = html
        .replace('const VARS = { script: {} };', `const VARS = ${varsLiteral};`)
        .replace(/src="\.\.\/dist\/[^"]+\.js"/, 'src="/%E5%BC%82%E6%AD%A5%E5%8A%A9%E6%89%8B-project/dist/%E5%BC%82%E6%AD%A5%E5%8A%A9%E6%89%8B.js"');
      await route.fulfill({ response, body: patched, headers: { ...response.headers(), 'content-type': 'text/html; charset=utf-8' } });
    });
    await waitForServer(page);
    await page.waitForSelector('#acu_anticliche_agent-frame', { timeout: 10000 });

    // Legacy saved configs have no schemeDefaultsVersion: switching to default must reveal the repaired factory preset.
    await page.evaluate(() => {
      const select = document.querySelector('[data-role="schemeSelect"]');
      select.value = 'default';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction(expected => document.querySelector('[data-role="presetSelect"]')?.value === expected, factoryPreset);
    await page.evaluate(() => {
      const select = document.querySelector('[data-role="schemeSelect"]');
      select.value = 'delete_me';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction(() => document.querySelector('[data-role="schemeSelect"]')?.value === 'delete_me');

    // Prime hidden pages with the soon-to-be-deleted scheme, then delete from Showcase.
    await page.click('.nav-item[data-tab="prompt"]');
    await page.waitForSelector('[data-role="moduleList"] [data-mid="deleted_module"]');
    await page.click('.nav-item[data-tab="outputs"]');
    await page.waitForSelector('[data-role="outputList"] [data-oid="deleted_output"]');
    await page.click('.tb-tab[data-tab="showcase"]');

    page.once('dialog', dialog => dialog.accept());
    await page.click('[data-act="schemeMenu"]');
    await page.click('[data-act="schemeDelete"]');
    await page.waitForFunction(() => document.querySelector('[data-role="schemeSelect"]')?.value === 'default');

    const state = await page.evaluate(() => ({
      presetValue: document.querySelector('[data-role="presetSelect"]')?.value,
      moduleIds: Array.from(document.querySelectorAll('[data-role="moduleList"] [data-mid]')).map(element => element.getAttribute('data-mid')),
      outputIds: Array.from(document.querySelectorAll('[data-role="outputList"] [data-oid]')).map(element => element.getAttribute('data-oid')),
      unitIds: Array.from(document.querySelectorAll('[data-role="unitList"] [data-uid]')).map(element => element.getAttribute('data-uid')),
    }));

    assert.equal(state.presetValue, factoryPreset);
    assert.equal(state.moduleIds.includes('deleted_module'), false);
    assert.equal(state.outputIds.includes('deleted_output'), false);
    assert.equal(state.unitIds.includes('deleted_unit'), false);
    assert.deepEqual(state.outputIds, []);
    assert.deepEqual(state.unitIds, []);
  } finally {
    await browser.close();
    server.kill();
  }
});
