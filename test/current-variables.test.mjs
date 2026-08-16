import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  fillWith,
  formatDatabaseQueryBlocks,
  formatStatusCurrentVariables,
  materializeRoot,
  SKELETONS,
} from '../src/runtime/current-variables.js';

test('空表展开为 {}，且列出全部空字段', () => {
  const npc = materializeRoot('npc', []);
  assert.deepEqual(npc, {});
  // world 与其他根同构：按 scope 索引，行内不再重复渲染行键列。
  const world = materializeRoot('world', [{ scope: 'current', world_time: '' }]);
  assert.deepEqual(world, { current: { world_time: '' } });
});

test('已有行会补齐缺失的空字段，不丢已有值', () => {
  const filled = materializeRoot('candidate', [{
    name: '斯黛拉',
    status: 'observe',
    profile: { occupation: '虚拟主播', gender: '女' },
    current_state: { action: '直播' },
    schedule: [{ action: '推箱子', status: 'current' }],
    __pk__: '斯黛拉',
  }]);
  const row = filled['斯黛拉'];
  // 行键只出现在上层键上，不再作为行内字段渲染。
  assert.equal(Object.hasOwn(row, 'name'), false);
  assert.equal(row.profile.occupation, '虚拟主播');
  assert.equal(row.profile.age, '');
  assert.deepEqual(row.profile.personality_tags, []);
  assert.equal(row.current_state.action, '直播');
  assert.equal(row.current_state.location, '');
  assert.equal(row.schedule[0].action, '推箱子');
  assert.equal(row.schedule[0].result, '');
  assert.deepEqual(row.observations, []);
  assert.equal(row.retention.status_basis, '');
  assert.equal(Object.hasOwn(row, '__pk__'), false);
});

test('世界引擎查询渲染成 status_current_variables，空类别保留为 {}', () => {
  const text = formatStatusCurrentVariables([
    { label: '当前世界时间记录', table: 'bg_world_meta', op: 'get', rows: [{ scope: 'current', world_time: '晚间' }] },
    { label: '固定人物动态记录', table: 'bg_fixed_npc_state', op: 'all', rows: [] },
    { label: '候选人物池', table: 'bg_candidate_state', op: 'all', rows: [{ name: '斯黛拉', status: 'observe' }] },
    { label: '势力动态记录', table: 'bg_faction_state', op: 'all', rows: [] },
  ]);
  assert.match(text, /<status_current_variables>/);
  assert.match(text, /npc: \{\}/);
  assert.match(text, /faction: \{\}/);
  assert.match(text, /斯黛拉:/);
  assert.match(text, /occupation: ""/);
  assert.match(text, /world:\n\s+current:\n\s+world_time: 晚间/);
  assert.doesNotMatch(text, /__pk__/);
  assert.doesNotMatch(text, /<database_queries>/);
});

test('未知表仍走原来的 database_queries JSON 块', () => {
  const text = formatDatabaseQueryBlocks([
    { label: '活动事件', table: 'events', op: 'where', rows: [{ summary: 'A' }] },
  ]);
  assert.match(text, /<database_queries>/);
  assert.match(text, /活动事件/);
  assert.match(text, /"summary": "A"/);
  assert.doesNotMatch(text, /status_current_variables/);
});

test('fillWith 对数组原型只用于补齐已有项，空数组保持空', () => {
  const out = fillWith(SKELETONS.npc.schedule, []);
  assert.deepEqual(out, []);
});
