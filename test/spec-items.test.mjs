import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseRequirementItems,
  parseTaskItems,
  validateRequirementItems,
  validateTaskItems,
  nextOpenTask,
  applyTaskStatus,
  incompleteTaskIds,
  formatSpecItemsForModel,
} from '../src/agent/spec-items.js';

test('parseRequirementItems：从 REQ-n 和验收拆出条目', () => {
  const items = parseRequirementItems([
    'REQ-1 用户能在面板看到好感',
    '验收：',
    '- 有 affection 字段',
    '- 橱窗能显示当前值',
    'REQ-2 好感变化写入角色库',
    '验收：dataWrites 写入 affection',
  ].join('\n'));
  assert.equal(items.length, 2);
  assert.equal(items[0].id, 'REQ-1');
  assert.deepEqual(items[0].acceptance, ['有 affection 字段', '橱窗能显示当前值']);
  assert.equal(items[1].id, 'REQ-2');
  assert.ok(items[1].acceptance.length >= 1);
  assert.equal(validateRequirementItems(items), null);
});

test('validateRequirementItems：一段叙述不能过', () => {
  const items = parseRequirementItems('需求已整理完成。');
  const check = validateRequirementItems(items);
  assert.equal(check.reasonCode, 'phase_review_requirements_incomplete');
});

test('parseTaskItems：编号任务带工具名即可过', () => {
  const items = parseTaskItems([
    '1. 工具/API：inspect_scheme；目标：读现状；验收：拿到 unitId',
    '2. 工具/API：validate；目标：结构自检；验收：valid=true',
  ].join('\n'));
  assert.equal(items[0].id, 'T1');
  assert.equal(items[0].tool, 'inspect_scheme');
  assert.equal(items[1].tool, 'validate');
  assert.equal(validateTaskItems(items), null);
});

test('任务状态：按顺序消费下一条', () => {
  let items = [
    { id: 'T1', title: 'inspect_scheme', status: 'pending' },
    { id: 'T2', title: 'validate', status: 'pending' },
  ];
  assert.equal(nextOpenTask(items).id, 'T1');
  items = applyTaskStatus(items, 'T1', 'in_progress');
  assert.equal(nextOpenTask(items).id, 'T1');
  items = applyTaskStatus(items, 'T1', 'done');
  assert.equal(nextOpenTask(items).id, 'T2');
  items = applyTaskStatus(items, 'T2', 'done');
  assert.equal(nextOpenTask(items), null);
  assert.deepEqual(incompleteTaskIds(items), []);
  assert.match(formatSpecItemsForModel('tasks', items), /\[x\] T1/);
});
