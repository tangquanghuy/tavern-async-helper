import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase, createTable, getRow, writeRow } from '../src/store/database.js';
import { applyEntityPatches, requiredKeysFromFields, validatePatchShape } from '../src/runtime/entity-patch.js';
import { applyDbOutputModules } from '../src/store/db-batch.js';

function completeCandidate(name, extra = {}) {
  return {
    name,
    status: 'observe',
    updated_at: '王历312年霜月12日 夜',
    next_update: '次日上午',
    profile: {
      occupation: '店员', age: 22, gender: '女', social_role: '商铺伙计',
      main_location: '南港', livelihood: '站柜', capability_basis: '本地店员',
      appearance: '短发', personality_tags: ['利落'],
    },
    current_state: {
      location: '南港杂货铺', action: '站柜', status: 'working',
      started_at: '', expected_end: '', observable_state: '', related_task: '', related_event: '',
    },
    schedule: [],
    conditions: [],
    relations: [],
    decisions: [],
    observations: [],
    retention: { status_basis: '刚出现', missing_evidence: '', next_observation: '再接触时' },
    ...extra,
  };
}

function seedNpc(db, name) {
  return writeRow(db, 'bg_fixed_npc_state', name, {
    name,
    presence: 'offscreen',
    updated_at: '王历312年霜月12日 晨',
    next_update: '当日夜',
    profile: { occupation: '值班员', age: 28, gender: '女', personality_tags: ['谨慎'] },
    current_state: { location: '公会', action: '核对底单', status: 'working' },
    relations: [{ target_type: 'person', target_name: '信使汤姆', relation_type: 'employment', favorability: 50 }],
    knowledge: [{ fact: '队伍超时未归', source: '底单', source_type: 'record', status: 'confirmed' }],
  });
}

test('补丁形状拒绝非法 op、空对象 add 和非数字 delta', () => {
  const result = validatePatchShape([
    { op: 'merge', path: '/npc/斯黛拉/presence', value: 'nearby' },
    { op: 'add', path: '/candidate/阿兰', value: {} },
    { op: 'delta', path: '/npc/斯黛拉/profile/age', value: '1' },
    { op: 'replace', path: 'npc/斯黛拉' },
  ]);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(item => item.code === 'patch_op_invalid'));
  assert.ok(result.errors.some(item => item.code === 'add_empty_object'));
  assert.ok(result.errors.some(item => item.code === 'type_mismatch'));
  assert.ok(result.errors.some(item => item.code === 'path_invalid'));
});

test('replace 与 delta 只改点到的字段，其余原样保留', () => {
  let db = createTable(createDatabase(), { name: 'bg_fixed_npc_state', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }] });
  db = seedNpc(db, '斯黛拉');
  const applied = applyEntityPatches(db, [
    { op: 'replace', path: '/npc/斯黛拉/current_state/action', value: '等待信使' },
    { op: 'delta', path: '/npc/斯黛拉/relations/target_name=信使汤姆/favorability', value: 2 },
    { op: 'replace', path: '/npc/斯黛拉/updated_at', value: '王历312年霜月12日 夜' },
  ]);
  assert.equal(applied.ok, true, JSON.stringify(applied.errors));
  const row = getRow(applied.database, 'bg_fixed_npc_state', '斯黛拉');
  assert.equal(row.current_state.action, '等待信使');
  assert.equal(row.current_state.location, '公会');
  assert.equal(row.knowledge[0].fact, '队伍超时未归');
  assert.equal(row.relations[0].favorability, 52);
  assert.equal(row.updated_at, '王历312年霜月12日 夜');
});

test('add 撞上已存在的路径直接报错，不会悄悄覆盖旧键', () => {
  let db = createTable(createDatabase(), { name: 'bg_fixed_npc_state', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }] });
  db = seedNpc(db, '斯黛拉');
  const nested = applyEntityPatches(db, [
    { op: 'add', path: '/npc/斯黛拉/profile', value: { occupation: '公会主事' } },
  ]);
  assert.equal(nested.ok, true, JSON.stringify(nested.errors));
  assert.equal(nested.skipped[0].code, 'add_target_exists');
  assert.equal(nested.rowCount, 0);
  // 补丁被丢掉，库里 profile 一个键都没动。
  assert.deepEqual(getRow(nested.database, 'bg_fixed_npc_state', '斯黛拉').profile, {
    occupation: '值班员', age: 28, gender: '女', personality_tags: ['谨慎'],
  });
});

test('replace 指在对象上会整块替换，指到末级字段才是增量更新', () => {
  let db = createTable(createDatabase(), { name: 'bg_fixed_npc_state', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }] });
  db = seedNpc(db, '斯黛拉');

  const wholeObject = applyEntityPatches(db, [
    { op: 'replace', path: '/npc/斯黛拉/profile', value: { occupation: '公会主事' } },
  ]);
  assert.equal(wholeObject.ok, true, JSON.stringify(wholeObject.errors));
  const clobbered = getRow(wholeObject.database, 'bg_fixed_npc_state', '斯黛拉').profile;
  assert.deepEqual(clobbered, { occupation: '公会主事' });
  assert.equal(Object.hasOwn(clobbered, 'age'), false);

  const leafOnly = applyEntityPatches(db, [
    { op: 'replace', path: '/npc/斯黛拉/profile/occupation', value: '公会主事' },
  ]);
  assert.equal(leafOnly.ok, true, JSON.stringify(leafOnly.errors));
  assert.deepEqual(getRow(leafOnly.database, 'bg_fixed_npc_state', '斯黛拉').profile, {
    occupation: '公会主事', age: 28, gender: '女', personality_tags: ['谨慎'],
  });
});

test('不合法的补丁只作废它所属的那一个实体，同批其他实体照常入库', () => {
  let db = createTable(createDatabase(), { name: 'bg_fixed_npc_state', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }] });
  db = seedNpc(seedNpc(db, '斯黛拉'), '汤姆');
  const applied = applyEntityPatches(db, [
    { op: 'replace', path: '/npc/斯黛拉/current_state/action', value: '等待信使' },
    { op: 'replace', path: '/npc/斯黛拉/profile/height', value: '很高' },
    { op: 'replace', path: '/npc/汤姆/current_state/action', value: '返程' },
  ]);
  assert.equal(applied.ok, true, JSON.stringify(applied.errors));
  assert.equal(applied.skipped.length, 1);
  assert.equal(applied.skipped[0].code, 'path_not_found');
  assert.equal(applied.rowCount, 1);
  // 斯黛拉整行回滚，连同它前面那条合法补丁；汤姆不受影响。
  assert.equal(getRow(applied.database, 'bg_fixed_npc_state', '斯黛拉').current_state.action, '核对底单');
  assert.equal(getRow(applied.database, 'bg_fixed_npc_state', '汤姆').current_state.action, '返程');
});

test('实体被作废后，它后续的补丁也一并跳过并记录', () => {
  let db = createTable(createDatabase(), { name: 'bg_fixed_npc_state', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }] });
  db = seedNpc(db, '斯黛拉');
  const applied = applyEntityPatches(db, [
    { op: 'replace', path: '/npc/斯黛拉/profile/height', value: '很高' },
    { op: 'replace', path: '/npc/斯黛拉/presence', value: 'nearby' },
  ]);
  assert.equal(applied.ok, true, JSON.stringify(applied.errors));
  assert.equal(applied.rowCount, 0);
  assert.deepEqual(applied.skipped.map(item => item.code), ['path_not_found', 'entity_patch_skipped']);
  assert.equal(getRow(applied.database, 'bg_fixed_npc_state', '斯黛拉').presence, 'offscreen');
});

test('同一实体的 remove + add 成对失败时不会只删不建', () => {
  let db = seedNpc(createDatabase(), '斯黛拉');
  db = writeRow(db, 'bg_candidate_state', '阿兰', completeCandidate('阿兰'));
  const applied = applyEntityPatches(db, [
    { op: 'remove', path: '/candidate/阿兰' },
    { op: 'add', path: '/candidate/阿兰', value: { name: '阿兰', status: 'observe' } },
  ]);
  assert.equal(applied.ok, true, JSON.stringify(applied.errors));
  assert.equal(applied.skipped[0].code, 'required_field_missing');
  assert.equal(applied.rowCount, 0);
  assert.equal(getRow(applied.database, 'bg_candidate_state', '阿兰').profile.occupation, '店员');
});

test('形状不合法的补丁按实体作废，不影响同批其他实体', () => {
  let db = createTable(createDatabase(), { name: 'bg_fixed_npc_state', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }] });
  db = seedNpc(seedNpc(db, '斯黛拉'), '汤姆');
  const applied = applyEntityPatches(db, [
    { op: 'frobnicate', path: '/npc/斯黛拉/presence', value: 'nearby' },
    { op: 'replace', path: '/npc/汤姆/current_state/action', value: '返程' },
  ]);
  assert.equal(applied.ok, true, JSON.stringify(applied.errors));
  assert.deepEqual(applied.skipped.map(item => item.code), ['patch_op_invalid']);
  assert.equal(applied.rowCount, 1);
  assert.equal(getRow(applied.database, 'bg_fixed_npc_state', '斯黛拉').presence, 'offscreen');
  assert.equal(getRow(applied.database, 'bg_fixed_npc_state', '汤姆').current_state.action, '返程');
});

test('无法归属到实体的补丁只丢自己', () => {
  let db = createTable(createDatabase(), { name: 'bg_fixed_npc_state', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }] });
  db = seedNpc(db, '斯黛拉');
  const applied = applyEntityPatches(db, [
    { op: 'replace', path: '/unknown_root/某物/字段', value: 1 },
    { op: 'replace', path: '不是指针', value: 1 },
    { op: 'replace', path: '/npc/斯黛拉/presence', value: 'nearby' },
  ]);
  assert.equal(applied.ok, true, JSON.stringify(applied.errors));
  assert.equal(applied.skipped.length, 2);
  assert.equal(applied.rowCount, 1);
  assert.equal(getRow(applied.database, 'bg_fixed_npc_state', '斯黛拉').presence, 'nearby');
});

test('add 候选必须给全字段；方案关掉 allowAdd 时才禁止新建；可用 /- 追加关系', () => {
  let db = createTable(createDatabase(), { name: 'bg_fixed_npc_state', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }] });
  db = seedNpc(db, '斯黛拉');
  const noNpcAdd = { npc: { table: 'bg_fixed_npc_state', primaryKey: 'name', allowAdd: false, allowRemoveRoot: false } };
  const forbidden = applyEntityPatches(db, [{ op: 'add', path: '/npc/新人', value: completeCandidate('新人') }], { tables: noNpcAdd });
  assert.equal(forbidden.rowCount, 0);
  assert.ok(forbidden.skipped.some(item => item.code === 'patch_add_forbidden'));

  const incomplete = applyEntityPatches(db, [{ op: 'add', path: '/candidate/阿兰', value: { name: '阿兰', status: 'observe' } }]);
  assert.equal(incomplete.rowCount, 0);
  assert.ok(incomplete.skipped.some(item => item.code === 'required_field_missing'));

  const added = applyEntityPatches(db, [
    { op: 'add', path: '/candidate/阿兰', value: completeCandidate('阿兰') },
    { op: 'add', path: '/npc/斯黛拉/relations/-', value: { target_type: 'person', target_name: '阿兰', relation_type: 'contact', favorability: 50 } },
  ]);
  assert.equal(added.ok, true, JSON.stringify(added.errors));
  assert.equal(getRow(added.database, 'bg_candidate_state', '阿兰').profile.occupation, '店员');
  assert.equal(getRow(added.database, 'bg_fixed_npc_state', '斯黛拉').relations.length, 2);
});

test('remove 可删候选整行和数组项，但不能删固定人物根路径', () => {
  let db = seedNpc(createDatabase(), '斯黛拉');
  db = writeRow(db, 'bg_candidate_state', '阿兰', completeCandidate('阿兰'));
  const blocked = applyEntityPatches(db, [{ op: 'remove', path: '/npc/斯黛拉' }]);
  assert.equal(blocked.rowCount, 0);
  assert.ok(blocked.skipped.some(item => item.code === 'patch_remove_forbidden'));
  assert.ok(getRow(blocked.database, 'bg_fixed_npc_state', '斯黛拉'));

  const applied = applyEntityPatches(db, [
    { op: 'remove', path: '/candidate/阿兰' },
    { op: 'remove', path: '/npc/斯黛拉/relations/target_name=信使汤姆' },
  ]);
  assert.equal(applied.ok, true, JSON.stringify(applied.errors));
  assert.equal(getRow(applied.database, 'bg_candidate_state', '阿兰'), undefined);
  assert.deepEqual(getRow(applied.database, 'bg_fixed_npc_state', '斯黛拉').relations, []);
});

test('db_table patch 模式合进库行，被丢掉的补丁记在 droppedPatches 里而不拖垮整组', () => {
  let db = seedNpc(createDatabase(), '斯黛拉');
  const module = {
    id: 'bg_write_patches_v09', enabled: true, sourceUnitId: 'u', placement: 'db_table',
    dbTarget: { rowMode: 'patch', rowsFrom: 'patches', writeStrategy: 'overwrite' },
  };
  const ok = applyDbOutputModules(db, [module], {
    u: { patches: [{ op: 'replace', path: '/npc/斯黛拉/presence', value: 'nearby' }] },
  });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(getRow(ok.database, 'bg_fixed_npc_state', '斯黛拉').presence, 'nearby');

  const noAdd = {
    id: 'bg_write_patches_v09', enabled: true, sourceUnitId: 'u', placement: 'db_table',
    dbTarget: {
      rowMode: 'patch', rowsFrom: 'patches', writeStrategy: 'overwrite',
      patchTables: { npc: { table: 'bg_fixed_npc_state', primaryKey: 'name', allowAdd: false } },
    },
  };
  const partial = applyDbOutputModules(db, [noAdd], {
    u: {
      patches: [
        { op: 'add', path: '/npc/新人', value: completeCandidate('新人') },
        { op: 'replace', path: '/npc/斯黛拉/presence', value: 'nearby' },
      ],
    },
  });
  assert.equal(partial.ok, true, JSON.stringify(partial.errors));
  assert.equal(getRow(partial.database, 'bg_fixed_npc_state', '斯黛拉').presence, 'nearby');
  assert.equal(getRow(partial.database, 'bg_fixed_npc_state', '新人'), undefined);
  assert.deepEqual(partial.results[0].droppedPatches.map(item => item.code), ['patch_add_forbidden']);
});

test('rowsFrom 指向的不是数组时仍然整组失败', () => {
  const db = seedNpc(createDatabase(), '斯黛拉');
  const module = {
    id: 'bg_write_patches_v09', enabled: true, sourceUnitId: 'u', placement: 'db_table',
    dbTarget: { rowMode: 'patch', rowsFrom: 'patches', writeStrategy: 'overwrite' },
  };
  const failed = applyDbOutputModules(db, [module], { u: { patches: '一堆补丁' } });
  assert.equal(failed.ok, false);
  assert.equal(failed.errors[0].code, 'rows_source_not_array');
});

test('add 必须给全的键从单元声明的 map 字段树派生，且不含行键列', () => {
  const fields = [
    {
      key: 'npc',
      type: 'map',
      keyName: '正式名',
      values: {
        type: 'object',
        properties: [
          { key: 'name', type: 'string' },
          { key: 'presence', type: 'string' },
          { key: 'profile', type: 'object', properties: [{ key: 'occupation', type: 'string' }] },
        ],
      },
    },
    { key: 'update_analysis', type: 'string' },
  ];
  const derived = requiredKeysFromFields(fields, { npc: { table: 'bg_fixed_npc_state', primaryKey: 'name' } });
  // 行键由程序按 map 的键回填，所以 name 不进必填清单；非 map 的字段不算实体根。
  assert.deepEqual(derived, { npc: ['presence', 'profile'] });
  assert.equal(Object.hasOwn(derived, 'update_analysis'), false);
});

test('patchTables 里带 requiredKeys 时以它为准，而不是内置兜底清单', () => {
  const db = createTable(createDatabase(), { name: 'bg_candidate_state', primaryKey: 'name', columns: [{ name: 'name', type: 'string' }] });
  const tables = { candidate: { table: 'bg_candidate_state', primaryKey: 'name', allowAdd: true, requiredKeys: ['status', 'profile'] } };
  const applied = applyEntityPatches(db, [
    { op: 'add', path: '/candidate/阿兰', value: { status: 'observe', profile: { occupation: '店员' } } },
  ], { tables });
  assert.equal(applied.rowCount, 1, JSON.stringify(applied.skipped));
  const row = getRow(applied.database, 'bg_candidate_state', '阿兰');
  assert.equal(row.status, 'observe');
  // 行键列由程序回填，模型不需要在 value 里重复写一遍。
  assert.equal(row.name, '阿兰');

  const short = applyEntityPatches(db, [{ op: 'add', path: '/candidate/阿兰', value: { status: 'observe' } }], { tables });
  assert.equal(short.rowCount, 0);
  assert.match(short.skipped[0].message, /profile/);
});

test('world 与 change_log 走同一套补丁机制', () => {
  let db = createTable(createDatabase(), { name: 'bg_world_meta', primaryKey: 'scope', columns: [{ name: 'scope', type: 'string' }] });
  db = createTable(db, { name: 'bg_world_change_log', primaryKey: 'change_key', columns: [{ name: 'change_key', type: 'string' }] });
  const tables = {
    world: { table: 'bg_world_meta', primaryKey: 'scope', allowAdd: true, allowRemoveRoot: false, requiredKeys: ['world_time'] },
    change_log: { table: 'bg_world_change_log', primaryKey: 'change_key', allowAdd: true, allowRemoveRoot: false, requiredKeys: ['time', 'summary'] },
  };
  const applied = applyEntityPatches(db, [
    { op: 'add', path: '/world/current', value: { world_time: '霜月13日 晨' } },
    { op: 'add', path: '/change_log/霜月12日夜|task|npc|斯黛拉|', value: { time: '霜月12日 夜', summary: '送信任务交付' } },
  ], { tables });
  assert.equal(applied.rowCount, 2, JSON.stringify(applied.skipped));
  assert.equal(getRow(applied.database, 'bg_world_meta', 'current').world_time, '霜月13日 晨');
  assert.equal(getRow(applied.database, 'bg_world_change_log', '霜月12日夜|task|npc|斯黛拉|').summary, '送信任务交付');

  // 历史只增不删。
  const removal = applyEntityPatches(applied.database, [{ op: 'remove', path: '/change_log/霜月12日夜|task|npc|斯黛拉|' }], { tables });
  assert.equal(removal.rowCount, 0);
  assert.equal(removal.skipped[0].code, 'patch_remove_forbidden');
});
