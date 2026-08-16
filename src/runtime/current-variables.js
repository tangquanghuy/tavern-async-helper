// runtime/current-variables.js — 把库行展成创世回廊式的当前变量树：空字段也列出。
import { stringify as stringifyYaml } from 'yaml';

const TABLE_TO_ROOT = {
  bg_world_meta: 'world',
  bg_fixed_npc_state: 'npc',
  bg_candidate_state: 'candidate',
  bg_faction_state: 'faction',
  bg_task_state: 'task',
  bg_event_state: 'event',
  bg_region_state: 'region',
};

const ROOT_ORDER = ['world', 'npc', 'candidate', 'faction', 'task', 'event', 'region'];

// 每个根的行键列。它就是补丁路径里 /根/<键> 那一段，所以不再重复渲染进行内容。
const ROOT_PRIMARY_KEY = {
  world: 'scope',
  npc: 'name',
  candidate: 'name',
  faction: 'name',
  task: 'name',
  event: 'name',
  region: 'name',
};

const PROFILE = {
  occupation: '',
  age: '',
  gender: '',
  social_role: '',
  main_location: '',
  livelihood: '',
  capability_basis: '',
  appearance: '',
  personality_tags: [],
};

const CURRENT_STATE = {
  location: '',
  action: '',
  status: '',
  started_at: '',
  expected_end: '',
  observable_state: '',
  related_task: '',
  related_event: '',
};

const SCHEDULE_ITEM = {
  start_time: '',
  end_time: '',
  location: '',
  action: '',
  status: '',
  related_task: '',
  related_event: '',
  result: '',
};

const CONDITION_ITEM = {
  category: '',
  fact: '',
  impact: '',
  review_condition: '',
};

const COMMITMENT_ITEM = {
  target: '',
  content: '',
  deadline: '',
  release_condition: '',
};

const DECISION_ITEM = {
  question: '',
  options: [{ choice: '', cost: '' }],
  waiting_for: '',
};

const RELATION_NPC = {
  target_type: '',
  target_name: '',
  relation_type: '',
  current_basis: '',
  favorability: 0,
  favorability_change: 0,
  recent_change: '',
  changed_at: '',
};

const RELATION_FACTION = {
  target_type: '',
  target_name: '',
  relation_type: '',
  current_basis: '',
  recent_change: '',
  changed_at: '',
};

const KNOWLEDGE_ITEM = {
  fact: '',
  source: '',
  source_type: '',
  learned_at: '',
  status: '',
};

const EFFECT_ITEM = {
  time: '',
  location: '',
  effect: '',
  related_event: '',
};

const PARTICIPANT_ITEM = { name: '', type: '', role: '' };

// 骨架不含行键列：键已经在上一层，重复渲染只会让模型以为还要再写一遍。
const SKELETONS = {
  world: {
    world_time: '',
  },
  npc: {
    presence: '',
    updated_at: '',
    next_update: '',
    profile: PROFILE,
    current_state: CURRENT_STATE,
    schedule: [SCHEDULE_ITEM],
    conditions: [CONDITION_ITEM],
    commitments: [COMMITMENT_ITEM],
    decisions: [DECISION_ITEM],
    relations: [RELATION_NPC],
    knowledge: [KNOWLEDGE_ITEM],
    visible_effects: [EFFECT_ITEM],
    scene_entry: { reason: '', earliest_time: '', location: '', condition: '' },
  },
  candidate: {
    status: '',
    updated_at: '',
    next_update: '',
    profile: PROFILE,
    current_state: CURRENT_STATE,
    schedule: [SCHEDULE_ITEM],
    conditions: [CONDITION_ITEM],
    relations: [RELATION_NPC],
    decisions: [DECISION_ITEM],
    observations: [{ time: '', situation: '', action: '', result: '' }],
    retention: { status_basis: '', missing_evidence: '', next_observation: '' },
  },
  faction: {
    status: '',
    updated_at: '',
    next_update: '',
    current_focus: { issue: '', action: '', deferred_items: [] },
    areas: [{ name: '', relation_type: '', current_state: '', recent_change: '' }],
    resources: [{ type: '', quantity: '', current_use: '', constraint: '', recent_change: '' }],
    internal_groups: [{ name: '', position: '', current_action: '', effect: '' }],
    relations: [RELATION_FACTION],
    knowledge: [KNOWLEDGE_ITEM],
    visible_effects: [EFFECT_ITEM],
  },
  task: {
    category: '',
    status: '',
    source: '',
    updated_at: '',
    next_update: '',
    deadline: '',
    objective: '',
    completion_condition: '',
    failure_condition: '',
    outcome: '',
    participants: [PARTICIPANT_ITEM],
    locations: [],
    blockers: [],
    stages: [{ name: '', status: '', time: '', summary: '', parent_stage: '' }],
  },
  event: {
    category: '',
    status: '',
    started_at: '',
    updated_at: '',
    expected_end: '',
    next_update: '',
    locations: [],
    participants: [PARTICIPANT_ITEM],
    trigger: '',
    current_state: '',
    visible_effects: [{ time: '', location: '', effect: '' }],
    related_tasks: [],
    outcome: '',
  },
  region: {
    updated_at: '',
    next_update: '',
    control: { status: '', primary_faction: '', contesting_factions: [] },
    present_factions: [],
    conditions: [{ category: '', fact: '', impact: '' }],
    recent_changes: [{ time: '', fact: '', related_task: '', related_event: '' }],
  },
};

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function fillWith(skeleton, value) {
  if (Array.isArray(skeleton)) {
    const proto = skeleton[0];
    const rows = Array.isArray(value) ? value : [];
    if (!proto || typeof proto !== 'object') return rows.slice();
    return rows.map(item => fillWith(proto, item));
  }
  if (isPlainObject(skeleton)) {
    const src = isPlainObject(value) ? value : {};
    const out = {};
    for (const key of Object.keys(skeleton)) out[key] = fillWith(skeleton[key], src[key]);
    for (const key of Object.keys(src)) {
      if (key === '__pk__' || Object.prototype.hasOwnProperty.call(out, key)) continue;
      out[key] = src[key];
    }
    return out;
  }
  if (value === undefined || value === null) return skeleton;
  return value;
}

function rowName(row, primaryKey) {
  for (const key of [primaryKey, '__pk__', 'name']) {
    if (!key) continue;
    const value = row && row[key] != null ? String(row[key]).trim() : '';
    if (value) return value;
  }
  return '';
}

function materializeRoot(root, rows) {
  const skeleton = SKELETONS[root];
  const primaryKey = ROOT_PRIMARY_KEY[root] || 'name';
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return {};
  const out = {};
  for (const row of list) {
    const key = rowName(row, primaryKey);
    if (!key) continue;
    const values = fillWith(skeleton, row);
    delete values[primaryKey];
    out[key] = values;
  }
  return out;
}

function attr(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;');
}

function formatQueryBlock(item) {
  const label = attr(item && item.label);
  const table = attr(item && item.table);
  const op = attr(item && item.op || 'all');
  return `<database_query label="${label}" table="${table}" op="${op}">\n${JSON.stringify(item.rows || [], null, 2)}\n</database_query>`;
}

function formatStatusCurrentVariables(results = []) {
  const known = [];
  const unknown = [];
  for (const item of Array.isArray(results) ? results : []) {
    const table = String(item && item.table || '').trim();
    const root = TABLE_TO_ROOT[table];
    if (root) known.push({ ...item, root, table });
    else unknown.push(item);
  }
  if (!known.length) return '';

  const byRoot = Object.create(null);
  for (const item of known) byRoot[item.root] = item;
  const tree = {};
  for (const root of ROOT_ORDER) {
    if (!byRoot[root]) continue;
    tree[root] = materializeRoot(root, byRoot[root].rows);
  }

  const yaml = stringifyYaml(tree, { lineWidth: 0, indent: 2 }).trim();
  const header = '# 当前世界变量。{} 表示该类别尚无记录；空字符串与空数组表示字段存在但尚未填写。未列出的字段视为结构缺口。';
  let text = `<status_current_variables>\n${header}\n${yaml}\n</status_current_variables>`;
  if (unknown.length) {
    text += `\n<database_queries>\n${unknown.map(formatQueryBlock).join('\n')}\n</database_queries>`;
  }
  return text;
}

function formatDatabaseQueryBlocks(results = []) {
  const snapshot = formatStatusCurrentVariables(results);
  if (snapshot) return snapshot;
  const blocks = (Array.isArray(results) ? results : []).map(formatQueryBlock);
  return blocks.length ? `<database_queries>\n${blocks.join('\n')}\n</database_queries>` : '';
}

export {
  ROOT_PRIMARY_KEY,
  TABLE_TO_ROOT,
  SKELETONS,
  fillWith,
  formatDatabaseQueryBlocks,
  formatStatusCurrentVariables,
  materializeRoot,
};
