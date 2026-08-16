import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEFAULT_SCHEME } from '../src/schemes/default.js';
import { validateScheme } from '../src/config/validate-scheme.js';

test('阶段 4：框架默认方案是空白的，不含审核或示例玩法', () => {
  const result = validateScheme(DEFAULT_SCHEME);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(DEFAULT_SCHEME.units, []);
  assert.deepEqual(DEFAULT_SCHEME.review.outputs, []);
  assert.deepEqual(DEFAULT_SCHEME.dataWrites, []);
  assert.equal(DEFAULT_SCHEME.regexes.length, 1);
  assert.equal(DEFAULT_SCHEME.regexes[0].scriptName, '点单标记隐藏');
});

test('阶段 4：通用示例方案覆盖三种响应模式', () => {
  const scheme = JSON.parse(fs.readFileSync(new URL('../示例方案/通用示例.json', import.meta.url), 'utf8'));
  const result = validateScheme(scheme);
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  assert.deepEqual(scheme.units.map(unit => unit.impl.sub.responseMode).sort(), ['dual_block', 'json', 'text']);
  assert.equal(scheme.dataWrites.some(item => item.placement === 'db_table' && item.dbTarget.rowMode === 'batch'), true);
  assert.equal(scheme.units.some(item => item.inputs.databaseQueries.length > 0), true);
  for (const preset of Object.values(scheme.presets)) {
    assert.equal(preset.promptStructureVersion, 2);
    assert.equal(preset.format, undefined);
    const visible = [preset.head, ...(preset.modules || []), preset.formatPrompt, preset.tail].map(item => item && item.content || '').join('\n');
    assert.doesNotMatch(visible, /主 API|副 API|API 调用次数|Tier|db_table|worldbook_entry|__acu_field_db__|源码函数|解析器|事务|落盘/);
  }
});
