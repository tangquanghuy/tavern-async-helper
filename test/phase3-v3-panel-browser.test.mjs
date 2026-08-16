import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createDatabase, createTable, serializeDatabase } from '../src/store/database.js';
import { buildPromptPresetEditorModel, promptPresetEditorHtml } from '../src/panel/prompt-preset-editor.js';
import { buildOutputEditorModel, outputEditorHtml } from '../src/panel/output-editor.js';
import { databaseEditorHtml, databasePersistenceInfo, previewDbOutputWrite } from '../src/panel/database-editor.js';

function sourceUnit() {
  return {
    id: 'event_unit', name: '事件提取', impl: { type: 'sub', sub: {
      presetName: '事件预设', responseMode: 'dual_block',
      format: { fields: [{ key: 'records', type: 'array', items: { type: 'object', properties: [
        { key: 'id', type: 'string' }, { key: 'summary', type: 'string' },
      ] } }] },
    } },
  };
}

test('V3：纯组件在真实 Chromium 中保留五段契约、未知落点和持久化目标编辑事件', async () => {
  const unit = sourceUnit();
  const presetModel = buildPromptPresetEditorModel('事件预设', {
    promptStructureVersion: 2,
    head: { role: 'system', content: 'HEAD' },
    modules: [{ id: 'task', name: '任务', enabled: true, kind: 'task', role: 'system', content: 'TASK' }],
    formatPrompt: { role: 'system', content: 'FORMAT' },
    tail: { role: 'assistant', content: 'TAIL' },
  }, [unit]);
  const unknown = buildOutputEditorModel({ id: 'legacy', name: '未知落点', source: 'render', sourceUnitId: unit.id, placement: 'legacy_anchor' }, { units: [unit], tables: {} });
  const worldbook = buildOutputEditorModel({
    id: 'wb', name: '世界书', source: 'content', sourceUnitId: unit.id, placement: 'worldbook_entry',
    wbTarget: { bookName: 'Book', comment: 'EventLog', disabled: true }, writeStrategy: 'append', contentFormat: 'text',
  }, { units: [unit], tables: {} });
  const db = buildOutputEditorModel({
    id: 'db', name: '数据库', source: 'render', sourceUnitId: unit.id, placement: 'db_table',
    dbTarget: { table: 'events', rowMode: 'batch', rowsFrom: 'records', primaryKeyFrom: 'id', values: [{ column: 'summary', from: 'summary' }], writeStrategy: 'overwrite' },
  }, { units: [unit], tables: { events: { name: 'events' } } });
  const dbHtml = databaseEditorHtml(createTable(createDatabase(), { name: 'events', primaryKey: 'id', columns: [{ name: 'id', type: 'string' }, { name: 'summary', type: 'string' }] }), databasePersistenceInfo({ selectedBook: 'Book' }));

  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`<!doctype html><html><body>
      <main id="preset">${promptPresetEditorHtml(presetModel)}</main>
      <main id="unknown">${outputEditorHtml(unknown)}</main>
      <main id="worldbook">${outputEditorHtml(worldbook)}</main>
      <main id="db-output">${outputEditorHtml(db)}</main>
      <main id="database">${dbHtml}</main>
      <script>
        window.eventLog = [];
        for (const type of ['input','change','click']) document.addEventListener(type, event => {
          const el = event.target;
          window.eventLog.push({ type, act: el.dataset && el.dataset.act || '', key: el.getAttribute && (el.getAttribute('data-preset-block-content') || el.getAttribute('data-output-placement') || el.getAttribute('data-wb-comment') || el.getAttribute('data-row-mode') || el.getAttribute('data-rows-from')) || '', value: el.value || '' });
        }, true);
      </script>
    </body></html>`);

    await assert.doesNotReject(async () => {
      assert.equal(await page.locator('#preset [data-pm="head"]').count(), 1);
      assert.equal(await page.locator('#preset [data-mid]').count(), 1);
      assert.equal(await page.locator('#preset [data-pm="formatPrompt"]').count(), 1);
      assert.equal(await page.locator('#preset [data-pm="tail"]').count(), 1);
      assert.equal(await page.locator('#preset [data-module-input-label]').count(), 0);
      assert.equal(await page.locator('#preset .pm-unit-contract[data-unit-id="event_unit"]').count(), 1);
      assert.equal(await page.locator('#preset .pm-body textarea[data-module-content]').count(), 0);
      await page.locator('#preset textarea[data-preset-block-content="head"]').fill('新的主提示词');
      await page.locator('#preset select[data-preset-block-role="head"]').selectOption('user');
      await page.locator('#preset .pm-unit-contract').evaluate(element => { element.open = true; });
      await page.locator('#preset button[data-act="gotoUnit"]').click();

      const unknownSelect = page.locator('#unknown select[data-output-placement]');
      assert.equal(await unknownSelect.inputValue(), 'legacy_anchor');
      assert.equal(await unknownSelect.locator('option:checked').getAttribute('data-unknown'), 'true');

      await page.locator('#worldbook input[data-wb-comment]').fill('EventLogV2');
      assert.equal(await page.locator('#worldbook [data-target="worldbook_entry"]').count(), 1);
      assert.equal(await page.locator('#db-output [data-target="db_table"]').count(), 1);
      await page.locator('#db-output select[data-row-mode]').selectOption('single');
      await page.locator('#db-output input[data-rows-from]').fill('records.next');
      await page.locator('#database button[data-act="dbCreateTable"]').click();
    });

    const events = await page.evaluate(() => window.eventLog);
    assert.ok(events.some(item => item.type === 'input' && item.key === 'head' && item.value === '新的主提示词'));
    assert.ok(events.some(item => item.type === 'change' && item.value === 'user'));
    assert.ok(events.some(item => item.type === 'click' && item.act === 'gotoUnit'));
    assert.ok(events.some(item => item.type === 'input' && item.value === 'EventLogV2'));
    assert.ok(events.some(item => item.type === 'change' && item.value === 'single'));
    assert.ok(events.some(item => item.type === 'click' && item.act === 'dbCreateTable'));
  } finally {
    await browser.close();
  }
});

test('V3：数据库 dry-run 展示批量变更但不修改原快照', () => {
  const original = createTable(createDatabase(), {
    name: 'events', primaryKey: 'id', columns: [{ name: 'id', type: 'string' }, { name: 'summary', type: 'string' }],
  });
  const before = serializeDatabase(original);
  const module = {
    id: 'db', enabled: true, source: 'render', sourceUnitId: 'event_unit', placement: 'db_table', conditionMode: 'always',
    dbTarget: { table: 'events', rowMode: 'batch', rowsFrom: 'records', primaryKeyFrom: 'id', values: [{ column: 'summary', from: 'summary' }], writeStrategy: 'overwrite' },
  };
  const preview = previewDbOutputWrite(original, [module], { event_unit: { records: [{ id: 'e1', summary: '事件一' }, { id: 'e2', summary: '事件二' }] } });
  assert.equal(preview.ok, true, JSON.stringify(preview.errors));
  assert.equal(preview.dryRun, true);
  assert.deepEqual(preview.changedTables, [{ moduleId: 'db', table: 'events', rowCount: 2 }]);
  assert.equal(Object.keys(preview.database.tables.events.rows).length, 2);
  assert.equal(serializeDatabase(original), before);
});