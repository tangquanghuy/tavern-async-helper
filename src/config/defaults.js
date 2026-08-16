// config/defaults.js —— 框架级默认配置、枚举常量。
// 方案内容（单元、输出模块、正则、美化模板）已迁移到 src/schemes/。
import { structuredCloneSafe } from '../core/utils.js';

// ============================================================================
// 框架级常量与枚举
// ============================================================================

// 格式修复默认配置
const DEFAULT_FORMAT_FIX_CONFIG = {
  enabled: true,
  bodyTagsText: '<now_plot></now_plot>',
  thinkingTagsText: '<think></think>\n<thinking></thinking>',
  terminalTagsText: '<summary></summary>\n<update></update>',
  actionTagsText: '<action></action>',
  beautifyCardTagsText: [
    '<pic></pic>',
    '<DiceCombat></DiceCombat>',
    '<DiceCheck></DiceCheck>',
    '<EnemyOverview></EnemyOverview>',
    '<SummonOverview></SummonOverview>',
    '<LootLog></LootLog>',
    '<ExperienceLog></ExperienceLog>',
    '<QuestContract></QuestContract>',
    '<MerchantStore></MerchantStore>',
    '<CombatSnapshot></CombatSnapshot>',
  ].join('\n'),
  bodyExcludeTagsText: [
    '<think></think>',
    '<thinking></thinking>',
    '<action></action>',
    '<summary></summary>',
    '<update></update>',
    '<scene_time></scene_time>',
    '<pic></pic>',
    '<DiceCombat></DiceCombat>',
    '<DiceCheck></DiceCheck>',
    '<EnemyOverview></EnemyOverview>',
    '<SummonOverview></SummonOverview>',
    '<LootLog></LootLog>',
    '<ExperienceLog></ExperienceLog>',
    '<QuestContract></QuestContract>',
    '<MerchantStore></MerchantStore>',
    '<CombatSnapshot></CombatSnapshot>',
  ].join('\n'),
  bodyStripOtherTags: true,
};

// 提示词模块特殊 ID
const WAITER_BODY_MODULE_ID = '__body__';
const WAITER_WORLDBOOK_MODULE_ID = '__worldbook__';
const WAITER_TOOL_MODULE_ID = '__tools__';

// 格式要求默认文本
const WAITER_FORMAT_INTRO_DEFAULT = '严格只输出符合给定 JSON schema 的对象，不要代码围栏，不要额外解释。';

// 触发器类型
const PROMPT_STRUCTURE_VERSION = 2;
const PROMPT_ROLES = ['system', 'user', 'assistant'];
const RESPONSE_MODE_TEXT = 'text';
const RESPONSE_MODE_JSON = 'json';
const RESPONSE_MODE_DUAL_BLOCK = 'dual_block';
// json_patch：单元只声明业务字段树，响应外壳（update_analysis + patches）由程序内置。
const RESPONSE_MODE_JSON_PATCH = 'json_patch';
const RESPONSE_MODES = [RESPONSE_MODE_TEXT, RESPONSE_MODE_JSON, RESPONSE_MODE_DUAL_BLOCK, RESPONSE_MODE_JSON_PATCH];

// json_patch 模式的响应外壳，所有单元共用的更新机制，不含任何业务字段名。
// 这个模式下单元 format.fields 声明的是「可被 patch 的业务字段树」，不是响应形状。
const PATCH_ENVELOPE_FIELDS = [
  {
    key: 'update_analysis',
    type: 'string',
    desc: '补丁之前的变量更新分析。按三条写：本轮过了多久；是否允许剧烈更新（yes/no）；按每条 check 对照当前变量逐项分析，只根据本轮、不回顾更早剧情。',
  },
  {
    key: 'patches',
    type: 'array',
    desc: '本轮变化补丁，遵循 JSON Patch (RFC 6902) 的子集。没有变化时填 []。禁止为了继承旧数据而整行重写。',
    items: {
      type: 'object',
      desc: '一条补丁。',
      properties: [
        { key: 'op', type: 'string', desc: '只使用 replace（改已有路径的值）、add 或 insert（只用于插入新项）、remove、delta（数字增减）。' },
        { key: 'path', type: 'string', desc: 'JSON 指针，指向结构定义里的位置。' },
        { key: 'value', type: 'any', required: false, desc: 'replace/add/insert 的新值；delta 时为数字增减量；remove 时省略。add/insert 新建对象时必须覆盖该节点结构定义的全部字段，不得为 {}。' },
      ],
    },
  },
];

// 发给模型的机制说明。用 rule + format 填空模板，让每个 op 直接配上它适用的路径形状；
// PATCH_ENVELOPE_FIELDS 只负责 JSON Schema 与校验，不参与这段文案。
const PATCH_ENVELOPE_PROMPT = `变量输出格式:
  rule:
    - you should output the update analysis and the actual update commands in one JSON object
    - the update commands follow the **JSON Patch (RFC 6902)** path syntax, and can only use the following operations: \`replace\` (replace the value of an existing path), \`add\` (create a new node, the value must cover every field the node's type declares), \`insert\` (append a new item to an array or a new key to an object), \`delta\` (apply a numeric increment or decrement to a number field, the value must be a finite number, not a string), \`remove\` (delete the node at the path); that is, patches must be a valid JSON array containing operation objects
  format: |-
    <world_update>
    {
      "update_analysis": "- \${calculate time passed: ...}\\n- \${decide whether dramatic updates are allowed as it's in a special case or the time passed is more than usual: yes/no}\\n- \${analyze every variable based on its corresponding check, according only to current reply instead of previous plots: ...}",
      "patches": [
        { "op": "replace", "path": "\${/path/to/variable}", "value": "\${new_value}" },
        { "op": "delta", "path": "\${/path/to/number/variable}", "value": \${positive_or_negative_delta} },
        { "op": "insert", "path": "\${/path/to/object/new_key}", "value": "\${new_value}" },
        { "op": "remove", "path": "\${/path/to/array/0}" }
      ]
    }
    </world_update>`

// 单元真正要输出的字段契约：json_patch 用内置外壳，其余模式用单元自己声明的字段。
function unitResponseFields(fields, responseMode) {
  if (responseMode === RESPONSE_MODE_JSON_PATCH) return PATCH_ENVELOPE_FIELDS;
  return Array.isArray(fields) ? fields : [];
}
const UNIT_RESPONSE_RESULT_KEYS = ['unitId', 'responseMode', 'contentText', 'unitFields', 'rawText', 'valid', 'errors'];
// map = 按名索引的集合（{[名称]: 节点}），供 JSON Patch 用 /根/名称/... 定位业务实体。
const FIELD_SCHEMA_TYPES = ['string', 'number', 'boolean', 'array', 'object', 'map', 'any'];
const DB_ROW_MODES = ['single', 'batch', 'patch'];
const DB_QUERY_OPERATIONS = ['all', 'get', 'where'];
const DB_WRITE_STRATEGIES = ['overwrite', 'append'];
const DB_GROUP_COMMIT_STATUSES = ['committed', 'skipped', 'failed'];
const DEFAULT_PROMPT_HEAD = { role: 'system', content: '' };
const DEFAULT_FORMAT_PROMPT = { role: 'system', content: '' };
const DEFAULT_PROMPT_TAIL = { role: 'assistant', content: '' };

const TRIGGER_PREFLIGHT = '同步前置';
const TRIGGER_ASYNC = '异步追加';
const WORKER_TRIGGERS = [TRIGGER_PREFLIGHT, TRIGGER_ASYNC];

// 输出来源类型
const OUTPUT_SOURCE_RENDER = 'render';
const OUTPUT_SOURCE_FIXED = 'fixed';
const OUTPUT_SOURCE_CONTENT = 'content';
const OUTPUT_SOURCES = [OUTPUT_SOURCE_RENDER, OUTPUT_SOURCE_FIXED, OUTPUT_SOURCE_CONTENT];

// AcuStage 事件与持久化键
const STAGE_PERSIST_KEY = '__acu_stage__';
const ACU_STAGE_EVENT_FIELD_UPDATED = 'acu-stage:field-updated';
const ACU_DATA_EVENT_CHANGED = 'acu-data:changed';
const ACU_DATA_EVENT_READY = 'acu-data:ready';

// 输出落点枚举
const OUTPUT_PLACEMENTS = [
  'user_after', 'user_after_input',
  'assistant_end',
  'depth', 'preflight',
  'anchor_before_persona', 'anchor_after_persona',
  'live_panel',
  // Tier 1 / Tier 2 写落点
  'worldbook_entry', 'db_table',
];

// 写落点（side-effect placement）
const SINK_PLACEMENTS = ['worldbook_entry', 'db_table'];

// 落点别名（兼容旧配置）
const LEGACY_PLACEMENT_ALIASES = {
  user_after_input: 'user_after',
  assistant_end: 'assistant_end',
  depth: 'depth',
  preflight: 'preflight',
  live_panel: 'live_panel',
  anchor_before_persona: 'depth',
  anchor_after_persona: 'depth',
  worldbook_entry: 'worldbook_entry',
  db_table: 'db_table',
};

// 按触发器的可用落点
const PLACEMENTS_BY_TRIGGER = {
  [TRIGGER_PREFLIGHT]: ['depth', 'preflight', 'user_after', 'user_after_input', 'live_panel'],
  [TRIGGER_ASYNC]: ['depth', 'anchor_before_persona', 'anchor_after_persona', 'assistant_end', 'user_after', 'user_after_input', 'live_panel'],
};

// 按触发器的默认落点
const DEFAULT_PLACEMENT_BY_TRIGGER = {
  [TRIGGER_PREFLIGHT]: 'preflight',
  [TRIGGER_ASYNC]: 'assistant_end',
};

// 工具处理模式
const TOOL_HANDLING_INLINE = 'inline';
const TOOL_HANDLING_DELEGATE = 'delegate';

// 默认 API 配置
const DEFAULT_API_PROFILE = {
  id: 'api_primary',
  name: '副API 1',
  enabled: true,
  source: 'custom',
  url: 'https://api.openai.com/v1',
  key: '',
  model: 'gpt-4o-mini',
};

// 方案级字段名清单
const SCHEME_FIELDS = ['units', 'currentPreset', 'presets', 'review', 'database', 'dataWrites', 'dataViews', 'worldbookBindings', 'regexEnabled', 'regexes', 'worldbook', 'formatFix', 'showcaseHtml'];

// ============================================================================
// 机器级默认配置（不含方案内容）
// ============================================================================
// 方案内容从 src/schemes/ 导入
import { DEFAULT_SCHEME } from '../schemes/index.js';

const DEFAULT_CONFIG = {
  schemeDefaultsVersion: 2,
  enabled: true,
  debug: false,
  debugActivateOutputs: false,
  api: {
    source: 'custom',
    url: 'https://api.openai.com/v1',
    key: '',
    model: 'gpt-4o-mini',
  },
  apiPool: [structuredCloneSafe(DEFAULT_API_PROFILE)],
  concurrencyLimit: 3,
  agentSteering: '',
  preflight: {
    enabled: false,
    timeoutMs: 120000,
    depth: 0,
    role: 'system',
  },
  schemes: {
    currentSchemeId: 'default',
    list: { default: structuredCloneSafe(DEFAULT_SCHEME) },
  },
};

export {
  DEFAULT_FORMAT_FIX_CONFIG,
  WAITER_BODY_MODULE_ID,
  WAITER_WORLDBOOK_MODULE_ID,
  WAITER_TOOL_MODULE_ID,
  WAITER_FORMAT_INTRO_DEFAULT,
  PROMPT_STRUCTURE_VERSION,
  PROMPT_ROLES,
  RESPONSE_MODE_TEXT,
  RESPONSE_MODE_JSON,
  RESPONSE_MODE_DUAL_BLOCK,
  RESPONSE_MODE_JSON_PATCH,
  RESPONSE_MODES,
  PATCH_ENVELOPE_FIELDS,
  PATCH_ENVELOPE_PROMPT,
  unitResponseFields,
  UNIT_RESPONSE_RESULT_KEYS,
  FIELD_SCHEMA_TYPES,
  DB_ROW_MODES,
  DB_QUERY_OPERATIONS,
  DB_WRITE_STRATEGIES,
  DB_GROUP_COMMIT_STATUSES,
  DEFAULT_PROMPT_HEAD,
  DEFAULT_FORMAT_PROMPT,
  DEFAULT_PROMPT_TAIL,
  TRIGGER_PREFLIGHT,
  TRIGGER_ASYNC,
  WORKER_TRIGGERS,
  OUTPUT_SOURCE_RENDER,
  OUTPUT_SOURCE_FIXED,
  OUTPUT_SOURCE_CONTENT,
  OUTPUT_SOURCES,
  STAGE_PERSIST_KEY,
  ACU_STAGE_EVENT_FIELD_UPDATED,
  ACU_DATA_EVENT_CHANGED,
  ACU_DATA_EVENT_READY,
  OUTPUT_PLACEMENTS,
  SINK_PLACEMENTS,
  LEGACY_PLACEMENT_ALIASES,
  PLACEMENTS_BY_TRIGGER,
  DEFAULT_PLACEMENT_BY_TRIGGER,
  TOOL_HANDLING_INLINE,
  TOOL_HANDLING_DELEGATE,
  DEFAULT_API_PROFILE,
  SCHEME_FIELDS,
  DEFAULT_CONFIG,
};

// 从 schemes 重导出（保持向后兼容）
export {
  DEFAULT_UNITS,
  DEFAULT_OUTPUTS,
  DEFAULT_REGEXES,
  DEFAULT_SCHEME,
  BLANK_SCHEME,
  BEAUTIFY_SEAL_HTML,
  BEAUTIFY_OMEN_HTML,
  BEAUTIFY_LIVE_REVIEW_HTML,
  BEAUTIFY_ACU_STAGE_HTML,
  LEGACY_SEAL_DETAILS_HTML,
  LEGACY_OMEN_DETAILS_HTML,
  NPC_DESIGNER_DEFAULT_FIELDS,
  REVIEW_BODY_TEXT,
  PREFLIGHT_BODY_TEXT,
  DEFAULT_SHOWCASE_HTML,
  // 正则名称常量（原在 runtime.js 的 defaultRegexCards 里）
  ORDER_REGEX_NAME,
  REVIEW_BEAUTIFY_REGEX_NAME,
  NOTE_BEAUTIFY_REGEX_NAME,
  LIVE_REVIEW_PROMPT_STRIP_REGEX_NAME,
  LIVE_REVIEW_BEAUTIFY_REGEX_NAME,
  ACU_STAGE_PROMPT_STRIP_REGEX_NAME,
  ACU_STAGE_BEAUTIFY_REGEX_NAME,
  // 正则查找模式常量
  REVIEW_FIND_CAP,
  NOTE_FIND_CAP,
  LIVE_REVIEW_FIND,
  LIVE_REVIEW_FIND_CAP,
  ACU_STAGE_FIND,
  ACU_STAGE_FIND_CAP,
  // 标签名常量
  REVIEW_TAG,
  NOTE_TAG,
  LIVE_REVIEW_SHELL_TAG,
  ACU_STAGE_TAG,
} from '../schemes/index.js';
