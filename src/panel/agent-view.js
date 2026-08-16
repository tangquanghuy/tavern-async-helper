// panel/agent-view.js —— 配置助手对话流的纯渲染 / 翻译逻辑（无 DOM、无副作用，node:test 可直接测）。
//
// 从 agent-chat.js 抽出可测的纯函数，供 UI 骨架调用；DOM 事件绑定 / 引擎编排留在 agent-chat.js。
// 设计见 config-assistant-workflow/design.md §对话流模型 / §AskUserTool 与提问暂停 / §UI 选项卡片。
//
// 关键职责：
//  - 把「引擎 / 循环事件产出的 message / step」翻译成人话渲染数据（describeTool 等）。
//  - 生成对话流各类消息的 HTML 片段：旁白 narration、收尾 summary、相位横幅 phase_banner、
//    提问选项卡片 question（需求 14.4/14.5/14.6/14.11）、工具步骤时间线、diff 确认卡、相位闸门控制。
//  - 构造提问工具的应答回灌参数（resumeFromOption / resumeFromFree，需求 14.5/14.6）。
//
// 所有 HTML 生成都接收注入的 esc（HTML 转义）保持与宿主一致；esc 缺省时退化为基础转义。

// ── 配置助手拟人化：特图（《游戏人生》迪斯博德唯一神），头像取自正文美化角色配置 ──
export const AGENT_AVATAR = 'https://rpg.bolt.qzz.io/%E5%A4%B4%E5%83%8F/%E7%89%B9%E5%9B%BE.webp';
export const AGENT_NAME = '特图';

// ── 相位中文名（对话流 / 控制条展示用）──
export const PHASE_LABELS = {
  clarify: '需求澄清',
  design: '方案设计',
  tasks: '任务清单',
  execute: '执行落地',
};

// ── 工具 → 步骤视觉类别（read / write / ok / warn / err）──
export const STEP_KIND = {
  inspect_scheme: 'read',
  list_schemes: 'read', duplicate_scheme: 'write',
  list_units: 'read', get_unit: 'read', get_field_catalog: 'read', list_outputs: 'read',
  get_output: 'read', list_presets: 'read', list_worldbook_profiles: 'read',
  get_worldbook_profile: 'read', upsert_worldbook_profile: 'write', delete_worldbook_profile: 'write',
  set_worldbook_settings: 'write',
  get_format_fix: 'read', set_format_fix: 'write',
  get_review_config: 'read', set_review_config: 'write',
  get_preset: 'read', upsert_preset: 'write', delete_preset: 'write', restore_preset: 'write',
  list_api_profiles: 'read', get_schema_doc: 'read', validate: 'read',
  preview_regex: 'read', preview_format_fix: 'read', preview_select_ejs: 'read',
  list_schema: 'read', view_table: 'read', get_showcase_html: 'read',
  list_worldbooks: 'read', get_char_worldbooks: 'read', list_worldbook_entries: 'read', get_worldbook_entry: 'read',
  list_regexes: 'read', get_regex: 'read', create_regex: 'write', update_regex: 'write', restore_regex: 'write',
  upsert_unit: 'write', delete_unit: 'write', upsert_output: 'write', delete_output: 'write', set_meta: 'write',
  define_table: 'write', upsert_output_module: 'write', set_unit_input_wiring: 'write',
  list_data_views: 'read', get_data_view: 'read', list_data_writes: 'read', upsert_data_view: 'write', delete_data_view: 'write', upsert_data_write: 'write',
  list_worldbook_bindings: 'read', get_worldbook_binding: 'read', upsert_worldbook_binding: 'write', delete_worldbook_binding: 'write',
  set_showcase_html: 'write', replace_in_showcase: 'write',
  ask_user: 'read',
  submit_phase_review: 'read',
  list_tasks: 'read', start_task: 'read', complete_task: 'ok',
  finish: 'ok',
};

// 诊断原因码 → 人话（兼容模式坏工具块 / 只读相位写工具 / 提问工具无应答方式等，需求 10.2/3.1/14.10）。
export const REASON_CODE_LABELS = {
  malformed_block: '工具块结构损坏',
  malformed_attributes: '工具块属性写法有误',
  missing_tool_name: '缺少工具名',
  invalid_tool_name: '工具名非法',
  missing_call_id: '缺少调用 id',
  duplicate_call_id: '调用 id 重复',
  duplicate_readonly_tool_call: '重复的只读查询',
  tool_not_registered: '调用了未注册的工具',
  json_parse_failed: '参数 JSON 解析失败',
  missing_args_field: '缺少必填参数',
  write_disabled_in_phase: '当前相位不允许写操作',
  no_reply_channel: '提问缺少有效应答方式',
  phase_review_disabled: '当前相位不能提交阶段审阅',
  phase_mismatch: '提交相位不匹配',
  phase_review_has_open_questions: '阶段审阅仍有未解决问题',
  phase_review_requirements_incomplete: '需求缺少验收条目',
  no_draft_changes: '没有草稿改动',
  tasks_incomplete: '还有任务没打勾',
  task_not_started: '还没开始当前任务',
  task_not_found: '找不到对应任务',
  task_already_done: '任务已经完成',
  task_already_started: '已有进行中的任务',
  task_out_of_order: '请按任务顺序执行',
  no_task_board: '没有已批准任务清单',
  schema_topic_unknown: '没有这个配置主题',
  legacy_tool_retired: '旧工具已退役',
  finish_summary_overclaims_applied: '摘要把草稿误写成已生效',
  tool_error: '工具执行报错',
  tool_system_error: '工具系统异常',
};

const DEFAULT_ESC = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function useEsc(esc) { return typeof esc === 'function' ? esc : DEFAULT_ESC; }

// ── 提问工具应答回灌参数构造（需求 14.5/14.6，纯函数，供点选 / 输入提交调用）──

/**
 * 点选某选项 → 以该选项 label 作为下一轮用户消息回灌（需求 14.5）。
 * @param {string} label 选项标签
 * @returns {{kind:'option', text:string}}
 */
export function resumeFromOption(label, action) {
  const reply = { kind: 'option', text: label == null ? '' : String(label) };
  const a = String(action || '');
  if (a === 'upgrade_to_full' || a === 'cancel_risk' || /^confirm_risk:[A-Za-z0-9_.=:-]+$/.test(a)) reply.action = a;
  return reply;
}

/**
 * 自由输入提交 → 以所输文本作为下一轮用户消息回灌（需求 14.6）。
 * @param {string} text 用户输入文本
 * @returns {{kind:'free', text:string}}
 */
export function resumeFromFree(text) {
  return { kind: 'free', text: text == null ? '' : String(text) };
}

// ── 工具翻译（纯函数，把工具名 / 结构化结果翻译成人话步骤）──

export function toolTitle(name) {
  return {
    list_units: '查看单元', get_unit: '读取单元', get_field_catalog: '确认字段',
    inspect_scheme: '读取方案总览',
    list_schemes: '查看方案列表',
    duplicate_scheme: '备份方案',
    list_outputs: '查看输出模块', get_output: '读取输出模块',
    list_api_profiles: '查看副 API', get_schema_doc: '查配置规则', validate: '校验方案',
    preview_regex: '试跑正则', preview_format_fix: '试跑正文抽取', preview_select_ejs: '试跑世界书脚本',
    list_worldbook_profiles: '查看世界书方案',
    get_worldbook_profile: '读取世界书方案',
    upsert_worldbook_profile: '写入世界书方案',
    delete_worldbook_profile: '删除世界书方案',
    set_worldbook_settings: '设置当前世界书方案',
    get_format_fix: '读取正文抽取',
    set_format_fix: '写入正文抽取',
    get_review_config: '读取输出总开关',
    set_review_config: '写入输出总开关',
    list_worldbooks: '查看世界书列表', get_char_worldbooks: '读取角色卡世界书',
    list_worldbook_entries: '查看世界书目录', get_worldbook_entry: '读取世界书条目',
    list_regexes: '查看正则列表', get_regex: '读取正则', create_regex: '新建正则',
    update_regex: '修改正则', restore_regex: '恢复正则',
    upsert_unit: '写入单元', delete_unit: '删除单元',
    upsert_output: '写入输出', delete_output: '删除输出',
    list_schema: '拉取存储清单', view_table: '查看数据库表', define_table: '定义数据库表',
    upsert_output_module: '旧写入工具', set_unit_input_wiring: '配置输入接线',
    list_data_views: '查看数据视图', get_data_view: '读取数据视图', upsert_data_view: '保存数据视图', delete_data_view: '删除数据视图',
    list_data_writes: '查看数据写入规则', upsert_data_write: '保存数据写入规则',
    list_worldbook_bindings: '查看世界书绑定', get_worldbook_binding: '读取世界书绑定', upsert_worldbook_binding: '保存世界书绑定', delete_worldbook_binding: '删除世界书绑定',
    get_showcase_html: '读取橱窗', set_showcase_html: '写入橱窗', replace_in_showcase: '修改橱窗',
    list_presets: '查看预设', get_preset: '读取预设', upsert_preset: '写入预设', delete_preset: '删除预设', restore_preset: '恢复预设',
    ask_user: '向你提问',
    submit_phase_review: '提交阶段审阅',
    list_tasks: '查看任务清单', start_task: '开始任务', complete_task: '完成任务',
    finish: '完成',
  }[name] || name;
}

export function summarizeArgs(args) {
  if (!args || typeof args !== 'object') return '';
  try {
    const text = JSON.stringify(args);
    return text.length > 180 ? text.slice(0, 180) + '…' : text;
  } catch (_) {
    return '';
  }
}

export function validHint(st) {
  if (st && st.validation && !st.validation.ok) return '⚠ ' + (st.validation.errors || []).map((e) => e.msg).join('；');
  return '';
}

function iconPath(name, kind, status) {
  if (status === 'error' || kind === 'err') return '<path d="M18 6 6 18M6 6l12 12"/>';
  if (status === 'running') return '<path d="M21 12a9 9 0 0 1-9 9"/><path d="M3 12a9 9 0 0 1 9-9"/>';
  if (kind === 'write') return '<path d="m12 20 8-8-4-4-8 8-2 6 6-2Z"/><path d="m14 6 4 4"/>';
  if (kind === 'ok') return '<path d="M20 6 9 17l-5-5"/>';
  if (kind === 'warn') return '<path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.3 4.4 2.8 17.2A2 2 0 0 0 4.5 20h15a2 2 0 0 0 1.7-2.8L13.7 4.4a2 2 0 0 0-3.4 0Z"/>';
  if (name === 'ask_user') return '<path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v8Z"/><path d="M8 10h.01M12 10h.01M16 10h.01"/>';
  if (name === 'submit_phase_review') return '<path d="M9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>';
  return '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>';
}

function stepIconSvg(name, kind, status) {
  return `<svg class="ag-step-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true">` +
    `<g stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${iconPath(name, kind, status)}</g></svg>`;
}

/**
 * 把一次工具结果翻译成人话步骤 { title, detail, kind, icon }。纯函数。
 * 兼容新工具 ask_user 与结构化状态：错误时优先展示 reasonCode 人话（需求 10.2/11）。
 * @param {string} name 工具名
 * @param {object} st 结构化结果（tool_result.structured）
 * @param {boolean} isError 是否错误
 * @returns {{title:string, detail:string, kind:string, icon:string}}
 */
export function describeTool(name, st, isError) {
  const kind = isError ? 'err' : (STEP_KIND[name] || 'read');
  const icon = isError ? '✕' : kind === 'write' ? '✏️' : kind === 'ok' ? '✓' : '🔍';
  if (name === 'finish' && isError) {
    const fallback = st && st.reasonCode && REASON_CODE_LABELS[st.reasonCode] ? REASON_CODE_LABELS[st.reasonCode] : '';
    return { title: '草稿完成被打回', detail: (st && st.error) || fallback, kind, icon: '⚠' };
  }
  if (isError) {
    const code = st && st.reasonCode;
    const codeLabel = code && REASON_CODE_LABELS[code] ? `（${REASON_CODE_LABELS[code]}）` : '';
    return { title: toolTitle(name) + '：需要修正' + codeLabel, detail: (st && st.error) || '', kind, icon };
  }
  switch (name) {
    case 'inspect_scheme': return { title: '读取方案总览', detail: `单元 ${(st.units || []).length} · 输出 ${(st.outputs || []).length} · 表 ${(st.tables || []).length}`, kind, icon };
    case 'list_schemes': return { title: '查看方案列表', detail: (st.schemes || []).map((s) => s.name || s.id).join('、') || '（暂无方案）', kind, icon };
    case 'duplicate_scheme': return { title: `备份方案「${st.backup && (st.backup.name || st.backup.id) || ''}」`, detail: '已写入方案列表，当前方案未切换', kind, icon: '✏️' };
    case 'list_units': return { title: '查看单元列表', detail: (st.units || []).map((u) => u.name).join('、') || '（暂无单元）', kind, icon };
    case 'get_unit': return { title: `读取单元「${st.unit && st.unit.name || ''}」`, detail: '', kind, icon };
    case 'get_field_catalog': return { title: '确认字段目录', detail: (st.fields || []).map((f) => f.key).join('、') || '（无字段）', kind, icon };
    case 'list_outputs': return { title: '查看输出模块', detail: (st.outputs || []).map((o) => o.name).join('、') || '（暂无）', kind, icon };
    case 'get_output': return { title: `读取输出「${st.output && (st.output.name || st.output.id) || ''}」`, detail: st.output && st.output.placement ? `落点：${st.output.placement}` : '', kind, icon };
    case 'list_worldbook_profiles': return { title: '查看世界书方案', detail: (st.profiles || []).map((p) => p.name || p.id).join('、') || '（暂无方案）', kind, icon };
    case 'get_worldbook_profile': return { title: `读取世界书方案「${st.profile && (st.profile.name || st.profile.id) || ''}」`, detail: st.profile && st.profile.activationMode === 'force_selected' ? '已勾选整段给' : '跟蓝绿灯', kind, icon };
    case 'upsert_worldbook_profile': return { title: `${st.action === 'created' ? '新增' : '修改'}世界书方案「${st.profile && (st.profile.name || st.profile.id) || ''}」`, detail: validHint(st), kind, icon: '✏️' };
    case 'delete_worldbook_profile': return { title: `删除世界书方案「${st.name || st.id || ''}」`, detail: '', kind, icon: '✏️' };
    case 'set_worldbook_settings': return { title: '设置当前世界书方案', detail: st.selectedProfileId ? `当前：${st.selectedProfileId}` : '', kind, icon: '✏️' };
    case 'get_format_fix': return { title: '读取正文抽取', detail: st.formatFix && st.formatFix.enabled === false ? '已关闭' : '已启用', kind, icon };
    case 'set_format_fix': return { title: '写入正文抽取', detail: validHint(st), kind, icon: '✏️' };
    case 'get_review_config': return { title: '读取输出总开关', detail: st.review && st.review.enabled === false ? '输出与落盘已关闭' : '输出与落盘开启', kind, icon };
    case 'set_review_config': return { title: '写入输出总开关', detail: st.review && st.review.enabled === false ? '输出与落盘已关闭' : '输出与落盘开启', kind, icon: '✏️' };
    case 'list_api_profiles': return { title: '查看副 API', detail: `可用 ${(st.apiProfiles || []).length} 个`, kind, icon };
    case 'get_schema_doc': return { title: '查配置规则', detail: st.topic ? `主题：${st.topic}` : `主题清单 ${(st.topics || []).length} 个`, kind, icon };
    case 'preview_regex': return { title: '试跑正则', detail: `命中 ${st.matchCount || 0} 处`, kind, icon };
    case 'preview_format_fix': return { title: '试跑正文抽取', detail: st.matched === false ? '样例没有命中标签' : `${st.length || 0} 字`, kind, icon };
    case 'preview_select_ejs': return { title: '试跑世界书脚本', detail: st.ran ? `额外 ${st.extraCount || 0} 条` : `点名 ${(st.refs || []).length} 条`, kind, icon };
    case 'list_worldbooks': return { title: '查看世界书列表', detail: (st.worldbooks || []).join('、') || '（未发现世界书）', kind, icon };
    case 'get_char_worldbooks': {
      const extra = (st.additional || []).length ? `；附加 ${(st.additional || []).length} 个` : '';
      return { title: '读取角色卡世界书', detail: st.primary ? `主世界书：${st.primary}${extra}` : `未找到主世界书${extra}`, kind, icon };
    }
    case 'list_worldbook_entries': return { title: '查看世界书目录', detail: `${st.bookName || '目标世界书'}：${st.entryCount || 0} 个条目`, kind, icon };
    case 'get_worldbook_entry': {
      if (Array.isArray(st.entries)) {
        const names = st.entries.map((e) => e.name || e.uid).filter(Boolean).join('、');
        const missing = (st.missingUids || []).length ? `；${(st.missingUids || []).length} 个未找到` : '';
        return { title: '读取世界书条目', detail: `${st.entryCount || st.entries.length} 个条目${names ? `：${names}` : ''}${missing}`, kind, icon };
      }
      const entry = st.entry || {};
      const type = entry.strategyType ? ` · ${entry.strategyType}` : '';
      return { title: `读取世界书条目「${entry.name || entry.uid || ''}」`, detail: `${entry.contentLength || 0} 字${type}`, kind, icon };
    }
    case 'list_regexes': return { title: '查看正则列表', detail: `共 ${st.count || 0} 条正则`, kind, icon };
    case 'get_regex': return { title: `读取正则「${st.regex && (st.regex.scriptName || st.regex.id) || ''}」`, detail: st.hasBackup ? '已有可恢复备份' : '', kind, icon };
    case 'create_regex': return { title: `新建正则「${st.regex && st.regex.scriptName || st.id || ''}」`, detail: st.id ? `id：${st.id}` : '', kind, icon: '✏️' };
    case 'update_regex': return { title: `修改正则「${st.regex && st.regex.scriptName || st.id || ''}」`, detail: '已备份修改前状态', kind, icon: '✏️' };
    case 'restore_regex': return { title: `恢复正则「${st.id || ''}」`, detail: '已恢复到修改前状态', kind, icon: '✏️' };
    case 'list_presets': return { title: '查看预设', detail: `共 ${st.count || 0} 个预设`, kind, icon };
    case 'get_preset': return { title: `读取预设「${st.preset && st.preset.name || ''}」`, detail: `指令 ${(st.preset && st.preset.instructions || []).length} 段`, kind, icon };
    case 'upsert_preset': return { title: `${st.action === 'created' ? '新增' : '修改'}预设「${st.name || ''}」`, detail: st.preset && st.preset.showWorldbook ? '会读取世界书' : '', kind, icon: '✏️' };
    case 'delete_preset': return { title: `删除预设「${st.name || ''}」`, detail: (st.boundUnitsAffected || []).length ? `影响 ${(st.boundUnitsAffected || []).length} 个单元` : '已备份，可恢复', kind, icon: '✏️' };
    case 'restore_preset': return { title: `恢复预设「${st.name || ''}」`, detail: '已恢复到修改前状态', kind, icon: '✏️' };
    case 'upsert_unit': return { title: `${st.action === 'created' ? '新增' : '修改'}单元「${st.name || '未命名单元'}」`, detail: validHint(st), kind, icon: '✏️' };
    case 'upsert_output': return { title: `${st.action === 'created' ? '新增' : '修改'}输出「${st.name || '未命名输出'}」`, detail: validHint(st), kind, icon: '✏️' };
    case 'delete_unit': return { title: `删除单元「${st.name || '未命名单元'}」`, detail: '', kind, icon: '✏️' };
    case 'delete_output': return { title: `删除输出「${st.name || '未命名输出'}」`, detail: '', kind, icon: '✏️' };
    case 'set_meta': {
      const bits = [];
      if (st.name) bits.push(`名称：${st.name}`);
      if (st.currentPreset) bits.push(`默认预设：${st.currentPreset}`);
      if (st.regexEnabled === false) bits.push('正则关闭');
      return { title: '更新方案信息', detail: bits.join(' · '), kind, icon: '✏️' };
    }
    case 'list_schema': return { title: '拉取配置清单', detail: `单元 ${(st.units || []).length} · 表 ${(st.tables || []).length}`, kind, icon };
    case 'view_table': return { title: `查看表「${st.name || ''}」`, detail: `${(st.columns || []).length} 列 · ${(st.rows || []).length} 行`, kind, icon };
    case 'define_table': return { title: `${st.action === 'created' ? '建表' : '调整表'}「${st.name || ''}」`, detail: (st.columns || []).map((c) => c.name).join('、'), kind, icon: '✏️' };
    case 'upsert_output_module': return { title: '旧写入工具已退役', detail: '请改用 upsert_output 或 upsert_data_write', kind, icon: '✏️' };
    case 'set_unit_input_wiring': return { title: '配置单元输入资料', detail: `引用 ${(st.worldbookEntries || []).length} 个世界书条目`, kind, icon: '✏️' };
    case 'list_data_views': return { title: '查看数据视图', detail: `共 ${(st.views || []).length} 个`, kind, icon };
    case 'get_data_view': return { title: `读取数据视图「${st.view && st.view.name || '未命名视图'}」`, detail: '', kind, icon };
    case 'upsert_data_view': return { title: `${st.action === 'created' ? '新增' : '修改'}数据视图「${st.view && st.view.name || '未命名视图'}」`, detail: '已生成可复制的视图宏', kind, icon: '✏️' };
    case 'delete_data_view': return { title: '删除数据视图', detail: '', kind, icon: '✏️' };
    case 'list_data_writes': return { title: '查看数据写入规则', detail: `共 ${(st.dataWrites || []).length} 条`, kind, icon };
    case 'upsert_data_write': return { title: `${st.action === 'created' ? '新增' : '修改'}数据写入规则「${st.write && st.write.name || '未命名规则'}」`, detail: validHint(st), kind, icon: '✏️' };
    case 'list_worldbook_bindings': return { title: '查看世界书绑定', detail: `共 ${(st.bindings || []).length} 条`, kind, icon };
    case 'get_worldbook_binding': return { title: `读取世界书绑定「${st.binding && st.binding.entryComment || st.binding && st.binding.id || ''}」`, detail: '', kind, icon };
    case 'upsert_worldbook_binding': return { title: `${st.action === 'created' ? '新增' : '修改'}世界书绑定「${st.binding && st.binding.entryComment || '未命名'}」`, detail: validHint(st), kind, icon: '✏️' };
    case 'delete_worldbook_binding': return { title: '删除世界书绑定', detail: st.id || '', kind, icon: '✏️' };
    case 'get_showcase_html': return { title: '读取橱窗页面', detail: `当前 ${st.length || 0} 字`, kind, icon };
    case 'set_showcase_html': return { title: st.action === 'created' ? '新建橱窗页面' : '重写橱窗页面', detail: `${st.length || 0} 字`, kind, icon: '✏️' };
    case 'replace_in_showcase': return { title: '增量修改橱窗页面', detail: `当前 ${st.length || 0} 字`, kind, icon: '✏️' };
    case 'ask_user': return { title: '向你提问', detail: '等待你的回答', kind: 'read', icon: '💬' };
    case 'submit_phase_review': return { title: '提交阶段审阅', detail: '等待你的批准', kind: 'read', icon: '✓' };
    case 'list_tasks': return { title: '查看任务清单', detail: st.currentTaskId ? `当前：${st.currentTaskId}` : `剩余 ${st.remaining || 0} 条`, kind, icon };
    case 'start_task': return { title: `开始任务 ${st.taskId || ''}`, detail: '按清单逐条落地', kind, icon };
    case 'complete_task': return { title: `完成任务 ${st.taskId || ''}`, detail: st.nextTaskId ? `下一项：${st.nextTaskId}` : '清单已全部打勾', kind: 'ok', icon: '✓' };
    case 'validate': return { title: st.valid ? '校验通过' : '校验发现问题', detail: st.valid ? '引用完整' : (st.errors || []).map((e) => e.msg).join('；'), kind: st.valid ? 'ok' : 'warn', icon: st.valid ? '✓' : '⚠' };
    case 'finish': return isError
      ? { title: '草稿完成被打回', detail: st.error || REASON_CODE_LABELS[st.reasonCode] || '', kind, icon: '⚠' }
      : { title: '草稿完成，待确认', detail: st.summary || '', kind: 'ok', icon: '✓' };
    default: return { title: toolTitle(name), detail: '', kind, icon };
  }
}

/**
 * 把一个对话流 step（reducer 记录）翻译成渲染数据。纯函数。
 * 融合 describeTool 结果 + 运行状态（running/done/error）+ 结构化 reasonCode。
 * @param {object} step { name, args, status, isError, structured, executionStatus }
 * @returns {{title:string, detail:string, kind:string, icon:string, status:string}}
 */
export function stepView(step) {
  const s = step || {};
  if (s.status === 'running' || (!s.status && s.isError == null && !s.structured)) {
    // 尚未结算：展示「调用工具」占位。
    return { name: s.name, title: `调用工具：${toolTitle(s.name)}`, detail: summarizeArgs(s.args), kind: STEP_KIND[s.name] || 'read', icon: '…', status: 'running' };
  }
  const desc = describeTool(s.name, s.structured, !!s.isError);
  return { ...desc, name: s.name, status: s.isError ? 'error' : 'done' };
}

function compactStepViews(steps) {
  const out = [];
  for (const step of Array.isArray(steps) ? steps : []) {
    const view = stepView(step);
    const prev = out[out.length - 1];
    if (prev
      && prev.view.title === view.title
      && prev.view.detail === view.detail
      && prev.view.kind === view.kind
      && prev.view.status === view.status) {
      prev.count += 1;
    } else {
      out.push({ view, count: 1 });
    }
  }
  return out;
}

function stepStatusLabel(status) {
  if (status === 'running') return '进行中';
  if (status === 'error') return '需修正';
  return '完成';
}

function stepSummary(steps) {
  const list = Array.isArray(steps) ? steps : [];
  const errors = list.filter(s => s && (s.status === 'error' || s.isError)).length;
  const running = list.filter(s => s && s.status === 'running').length;
  const status = errors ? 'error' : (running ? 'running' : 'done');
  return { total: list.length, errors, running, status };
}

// ── HTML 片段生成（接收注入 esc）──

/** 工具步骤时间线 HTML（挂在 assistant 旁白下）。 */
export function stepsHtml(steps, esc) {
  const e = useEsc(esc);
  const list = Array.isArray(steps) ? steps : [];
  if (!list.length) return '';
  const summary = stepSummary(list);
  const compact = compactStepViews(list);
  const rows = compact.map((item) => {
    const v = item.view;
    const detail = v.detail ? `<div class="ag-det">${e(v.detail)}</div>` : '';
    const count = item.count > 1 ? `<span class="ag-count">×${item.count}</span>` : '';
    return `<div class="ag-step ${e(v.kind)} ${e(v.status)}">` +
      `<div class="ag-si ${e(v.kind)} ${e(v.status)}"><span class="ag-mark">${stepIconSvg(v.name, v.kind, v.status)}</span></div>` +
      `<div class="ag-st"><div class="ag-step-main"><b>${e(v.title)}</b>${count}</div>${detail}</div>` +
      `<div class="ag-status">${e(stepStatusLabel(v.status))}</div></div>`;
  }).join('');
  const metaParts = [`${summary.total} 步`];
  if (compact.length < summary.total) metaParts.push(`合并 ${summary.total - compact.length} 项`);
  if (summary.errors) metaParts.push(`${summary.errors} 个需修正`);
  else if (summary.running) metaParts.push(`${summary.running} 个进行中`);
  const head = `<summary class="ag-steps-head">` +
    `<span class="ag-steps-kicker"><span class="ag-steps-dot ${e(summary.status)}"></span>工具调用</span>` +
    `<span class="ag-steps-spacer"></span>` +
    `<span class="ag-steps-meta">${e(metaParts.join(' · '))}</span>` +
    `<span class="ag-steps-chev" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none"><path d="m9 6 6 6-6 6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span></summary>`;
  return `<details class="ag-steps ${e(summary.status)}">${head}<div class="ag-steps-body">${rows}</div></details>`;
}

/** 相位横幅（模式判定 / 相位推进 / 回退 / 升级）。 */
export function phaseBannerHtml(m, esc) {
  const e = useEsc(esc);
  return `<div class="ag-banner">${e(m.text)}</div>`;
}

/** 提问选项卡片（需求 14.4/14.5/14.6/14.9/14.11）：问题 + 按原序选项按钮 + 可选自由输入框。 */
export function questionCardHtml(m, esc) {
  const e = useEsc(esc);
  const options = Array.isArray(m.options) ? m.options : [];
  const allowFree = m.allowFreeInput !== false;
  const answered = m.answered === true;
  const dis = answered ? 'disabled' : '';
  const mid = e(m.id);

  // 选项按钮：按模型给定原始顺序渲染（需求 14.11），description 作副标题。
  let optsHtml = '';
  if (options.length) {
    optsHtml = '<div class="ag-q-opts">' + options.map((o) => {
      const label = (o && o.label != null) ? String(o.label) : '';
      const desc = o && o.description ? `<span class="ag-q-desc">${e(o.description)}</span>` : '';
      const rawAction = o && o.action ? String(o.action) : '';
      const action = (rawAction === 'upgrade_to_full' || rawAction === 'cancel_risk' || /^confirm_risk:[A-Za-z0-9_.=:-]+$/.test(rawAction)) ? rawAction : '';
      return `<button class="ag-q-opt" data-act="agResumeOption" data-mid="${mid}" data-label="${e(label)}" data-action="${e(action)}" ${dis}>` +
        `<span class="ag-q-lbl">${e(label)}</span>${desc}</button>`;
    }).join('') + '</div>';
  }

  // 自由输入框（allowFreeInput 时渲染；选项为空且允许输入 → 仅渲染输入框，需求 14.9）。
  let freeHtml = '';
  if (allowFree) {
    freeHtml = `<div class="ag-q-free">` +
      `<textarea class="ag-q-input" data-role="agQInput" data-mid="${mid}" rows="1" placeholder="输入你的回答…" ${dis}></textarea>` +
      `<button class="ag-q-submit btn primary sm" data-act="agResumeFree" data-mid="${mid}" ${dis}>发送</button>` +
      `</div>`;
  }

  const tag = answered ? '<div class="ag-q-answered">已回答</div>' : '';
  return `<div class="ag-question ${answered ? 'answered' : ''}" data-role="agQuestion" data-mid="${mid}">` +
    `<div class="ag-q-text">${e(m.text)}</div>${optsHtml}${freeHtml}${tag}</div>`;
}

/** 渲染一条对话流消息。纯函数：按 role/kind 分派。 */
export function messageHtml(m, esc) {
  const e = useEsc(esc);
  if (!m) return '';
  if (m.kind === 'phase_banner') return phaseBannerHtml(m, esc);
  if (m.kind === 'question') return questionCardHtml(m, esc);
  if (m.role === 'user') {
    return `<div class="ag-msg user"><div class="ag-bubble">${e(m.text)}</div></div>`;
  }
  // assistant / system 旁白与摘要。
  const cls = m.kind === 'summary' ? 'ag-bot-text ag-summary' : 'ag-bot-text';
  const avatar = `<div class="ag-bot-avatar"><img src="${AGENT_AVATAR}" alt="${AGENT_NAME}" onerror="this.style.display='none';this.parentNode.classList.add('noimg');"></div>`;
  let body = '<div class="ag-bot-body">';
  if (m.text) body += `<div class="${cls}">${e(m.text)}</div>`;
  if (m.steps && m.steps.length) body += stepsHtml(m.steps, esc);
  body += '</div>';
  return `<div class="ag-msg bot">${avatar}${body}</div>`;
}

/** 渲染整条对话流（按 seq 顺序，reducer 已保证追加顺序）。 */
export function streamHtml(messages, esc) {
  const list = Array.isArray(messages) ? messages : [];
  return list.map((m) => messageHtml(m, esc)).join('');
}

function hasPendingQuestionCard(messages) {
  const list = Array.isArray(messages) ? messages : [];
  return list.some(m => m && m.kind === 'question' && m.answered !== true);
}

function phaseArtifactKey(phase) {
  return { clarify: 'requirements', design: 'design', tasks: 'tasks' }[phase] || null;
}

export function canShowPhaseControls(ws) {
  if (!ws || ws.mode !== 'full') return false;
  const phase = ws.phase;
  if (phase !== 'clarify' && phase !== 'design' && phase !== 'tasks') return false;
  if (ws.status !== 'paused') return false;
  const messages = Array.isArray(ws.messages) ? ws.messages : [];
  if (hasPendingQuestionCard(messages)) return false;
  const key = phaseArtifactKey(phase);
  const artifact = key && ws.artifacts && ws.artifacts[key];
  return !!(artifact && artifact.approved !== true && ws.gates && ws.gates[key] === 'pending');
}

/**
 * diff 确认卡（执行相位改动预览，需求 6.3/6.5）。
 * @param {object} diff computeDiff 结果 { lines, valid }
 * @param {object} state { applied, discarded }
 * @param {function} esc
 */
export function diffCardHtml(diff, state, esc) {
  const e = useEsc(esc);
  const st = state || {};
  const ok = diff && diff.valid;
  const badge = ok ? '<span class="ag-badge ok">校验通过</span>' : '<span class="ag-badge bad">有错误</span>';
  const lines = ((diff && diff.lines) || []).map((l) => {
    const sign = l.op === 'add' ? '+' : l.op === 'del' ? '−' : '~';
    return `<div class="ag-diff-line"><span class="ag-op ${e(l.op)}">${sign}</span>` +
      `<span class="ag-nm">${e(l.name)}</span><span class="ag-meta">${e(l.meta || '')}</span></div>`;
  }).join('') || '<div class="ag-diff-line"><span class="ag-nm" style="color:#6b7280">没有结构性改动</span></div>';
  let actions;
  if (st.applied) actions = '<div class="ag-diff-actions"><button class="btn" disabled style="flex:1">已应用 ✓</button></div>';
  else if (st.discarded) actions = '<div class="ag-diff-actions"><button class="btn" disabled style="flex:1">已放弃</button></div>';
  else actions = `<div class="ag-diff-actions">` +
    `<button class="btn primary" data-act="agApply" style="flex:1" ${ok ? '' : 'disabled'}>确认应用到方案</button>` +
    `<button class="btn" data-act="agDiscard">放弃</button></div>`;
  return `<div class="ag-diff"><div class="ag-diff-head">本次草稿改动 ${badge}</div>` +
    `<div class="ag-diff-body">${lines}</div>${actions}</div>`;
}

/**
 * 相位闸门控制条（需求 3.6/4.5/5.3/7.3）：在 full 模式的 clarify/design/tasks 相位且暂停时，
 * 展示「批准并进入下一步 / 要求修改 / 退回上一步」。lite 或 execute 相位不展示。
 * @param {object} ws SpecWorkspace 快照
 * @param {function} esc
 * @returns {string} HTML（不适用时返回空串）
 */
function specItemsHtml(ws, esc) {
  const e = useEsc(esc);
  const key = phaseArtifactKey(ws && ws.phase);
  const artifact = key && ws.artifacts && ws.artifacts[key];
  const items = artifact && Array.isArray(artifact.items) ? artifact.items : [];
  if (items.length) {
    const rows = items.map((item) => {
      const id = e(item.id || '');
      const title = e(item.title || '');
      if (key === 'requirements') {
        const accept = e((item.acceptance || []).join('\n'));
        return `<div class="ag-spec-item" data-role="agSpecItem" data-item-id="${id}">` +
          `<div class="ag-spec-id">${id}</div>` +
          `<input class="ag-spec-title" data-role="agSpecTitle" value="${title}" />` +
          `<textarea class="ag-spec-accept" data-role="agSpecAccept" rows="2" placeholder="每行一条验收">${accept}</textarea>` +
          `</div>`;
      }
      return `<div class="ag-spec-item" data-role="agSpecItem" data-item-id="${id}">` +
        `<div class="ag-spec-id">${id}</div>` +
        `<input class="ag-spec-title" data-role="agSpecTitle" value="${title}" />` +
        `</div>`;
    }).join('');
    return `<div class="ag-spec-list" data-role="agSpecList">${rows}</div>`;
  }
  const content = artifact && artifact.content ? e(artifact.content) : '';
  if (!content) return '';
  return `<textarea class="ag-spec-blob" data-role="agSpecContent" rows="6">${content}</textarea>`;
}

export function collectSpecEdits(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return null;
  const nodes = root.querySelectorAll('[data-role="agSpecItem"]');
  if (nodes && nodes.length) {
    const items = [];
    nodes.forEach((node) => {
      const id = String(node.getAttribute('data-item-id') || '').trim();
      const titleEl = node.querySelector('[data-role="agSpecTitle"]');
      const acceptEl = node.querySelector('[data-role="agSpecAccept"]');
      const title = titleEl ? String(titleEl.value || '').trim() : '';
      const item = { id, title };
      if (acceptEl) {
        item.acceptance = String(acceptEl.value || '').split(/\n+/).map((line) => line.trim()).filter(Boolean);
      }
      items.push(item);
    });
    return { items };
  }
  const blob = root.querySelector('[data-role="agSpecContent"]');
  if (blob) return { content: String(blob.value || '') };
  return null;
}

export function canShowTaskBoard(ws) {
  if (!ws || ws.phase !== 'execute') return false;
  if (ws.status === 'applied' || ws.status === 'discarded') return false;
  const tasks = ws.artifacts && ws.artifacts.tasks;
  return !!(tasks && tasks.approved && Array.isArray(tasks.items) && tasks.items.length);
}

export function taskBoardHtml(ws, esc) {
  const e = useEsc(esc);
  if (!canShowTaskBoard(ws)) return '';
  const items = ws.artifacts.tasks.items;
  const rows = items.map((item) => {
    const st = item.status === 'done' ? 'done' : item.status === 'in_progress' ? 'current' : 'pending';
    const mark = st === 'done' ? '✓' : st === 'current' ? '→' : '○';
    return `<div class="ag-task-row ${st}"><span class="ag-task-mark">${mark}</span>` +
      `<span class="ag-task-id">${e(item.id)}</span>` +
      `<span class="ag-task-title">${e(item.title)}</span></div>`;
  }).join('');
  return `<div class="ag-task-board" data-role="agTaskBoard">` +
    `<div class="ag-task-head">任务进度</div>${rows}</div>`;
}

export function phaseControlsHtml(ws, esc) {
  const e = useEsc(esc);
  if (!canShowPhaseControls(ws)) return '';
  const phase = ws.phase;
  const label = PHASE_LABELS[phase] || phase;
  const back = phase !== 'clarify'
    ? `<button class="btn sm" data-act="agBack">退回上一步</button>`
    : '';
  const spec = specItemsHtml(ws, esc);
  const tip = spec
    ? `当前处于「${e(label)}」相位。可以直接改下面的条目再批准，或要求助手重写。`
    : `当前处于「${e(label)}」相位。确认无误可进入下一步，或要求修改。`;
  return `<div class="ag-phase-ctrl" data-role="agPhaseCtrl">` +
    `<div class="ag-phase-tip">${tip}</div>${spec}` +
    `<div class="ag-phase-btns">` +
    `<button class="btn primary sm" data-act="agApprove">批准并进入下一步</button>` +
    `<button class="btn sm" data-act="agRevise">要求修改</button>${back}</div></div>`;
}
