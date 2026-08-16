// agent/spec-items.js —— 需求 / 任务清单的结构化解析与状态（纯函数，无 DOM）。
//
// P2：相位产物不再只是一段 summary。clarify 拆成带 ID 的验收条目，tasks 拆成可打勾任务。
// execute 按 status 消费下一条未完成任务。用户可在批准前改条目正文。

export const TASK_STATUSES = ['pending', 'in_progress', 'done'];

export const TASKS_TECHNICAL_MARKERS = [
  'inspect_scheme', 'get_schema_doc',
  'get_char_worldbooks', 'list_worldbooks', 'list_worldbook_entries', 'get_worldbook_entry',
  'list_presets', 'get_preset', 'upsert_preset', 'restore_preset',
  'list_units', 'get_unit', 'get_field_catalog', 'upsert_unit', 'delete_unit',
  'set_unit_input_wiring', 'upsert_output_module', 'upsert_output', 'delete_output',
  'list_regexes', 'get_regex', 'create_regex', 'update_regex', 'restore_regex',
  'define_table', 'view_table', 'set_showcase_html', 'replace_in_showcase',
  'get_worldbook_profile', 'upsert_worldbook_profile', 'delete_worldbook_profile', 'set_worldbook_settings',
  'get_format_fix', 'set_format_fix', 'get_review_config', 'set_review_config',
  'list_schemes', 'duplicate_scheme',
  'preview_regex', 'preview_format_fix', 'preview_select_ejs',
  'list_data_views', 'get_data_view', 'upsert_data_view', 'delete_data_view',
  'list_data_writes', 'upsert_data_write',
  'list_worldbook_bindings', 'get_worldbook_binding', 'upsert_worldbook_binding', 'delete_worldbook_binding',
  'validate', 'finish',
  'impl.sub', 'trigger', 'everyN', 'contextTurns', 'format.fields', 'presetName',
  'worldbookProfileId', 'review.outputs', 'wbTarget', 'dbTarget', 'writeStrategy',
  'sourceUnitId', 'template', 'conditionField', 'regexes', 'findRegex', 'replaceString',
  'dataWrites', 'dataViews', 'worldbook.profiles', 'formatFix',
  'AcuStage', 'TavernHelper',
];

const BLOCK_LEAD_RE = /^\s*(?:REQ-\d+\b|T\d+\b|\d+[.、)]|[（(]\d+[）)])/gim;

export function extractNumberedBlocks(text) {
  const src = String(text || '');
  const matches = [...src.matchAll(BLOCK_LEAD_RE)];
  if (!matches.length) {
    const trimmed = src.trim();
    return trimmed ? [trimmed] : [];
  }
  return matches.map((m, i) => {
    const start = m.index;
    const end = i + 1 < matches.length ? matches[i + 1].index : src.length;
    return src.slice(start, end).trim();
  }).filter(Boolean);
}

function asStr(v) {
  return String(v == null ? '' : v).trim();
}

function firstTechnicalMarker(text) {
  const s = String(text || '');
  return TASKS_TECHNICAL_MARKERS.find((marker) => s.includes(marker)) || '';
}

function splitAcceptance(body) {
  const s = asStr(body);
  const accIdx = s.search(/验收(?:标准)?\s*[:：]/);
  if (accIdx >= 0) {
    const title = s.slice(0, accIdx).trim();
    const rest = s.slice(accIdx).replace(/^[\s\S]*?验收(?:标准)?\s*[:：]\s*/, '');
    const acceptance = rest.split(/\n+/).map((line) => line.replace(/^\s*[-*•、]\s*/, '').trim()).filter(Boolean);
    return { title, acceptance };
  }
  const lines = s.split(/\n+/).map((line) => line.trim()).filter(Boolean);
  if (lines.length <= 1) return { title: s, acceptance: [] };
  const hasBullets = lines.slice(1).some((line) => /^[-*•]/.test(line) || /验收/.test(line));
  if (hasBullets) {
    return {
      title: lines[0].replace(/^验收(?:标准)?\s*[:：]\s*/, '').trim(),
      acceptance: lines.slice(1).map((line) => line.replace(/^\s*[-*•、]\s*/, '').replace(/^验收(?:标准)?\s*[:：]\s*/, '').trim()).filter(Boolean),
    };
  }
  return { title: lines[0], acceptance: lines.slice(1) };
}

function requirementIdFrom(block, index) {
  const m = String(block || '').match(/REQ-(\d+)/i);
  return m ? `REQ-${Number(m[1])}` : `REQ-${index + 1}`;
}

function taskIdFrom(block, index) {
  const m = String(block || '').match(/\bT(\d+)\b/i);
  return m ? `T${Number(m[1])}` : `T${index + 1}`;
}

function stripRequirementLead(block) {
  return asStr(block).replace(/^\s*(?:REQ-\d+\b[:：.\s]*|\d+[.、)]\s*(?:\[REQ-\d+\]\s*)?|[（(]\d+[）)]\s*)/i, '');
}

function stripTaskLead(block) {
  return asStr(block).replace(/^\s*(?:T\d+\b[:：.\s]*|\d+[.、)]\s*(?:\[T\d+\]\s*)?|[（(]\d+[）)]\s*)/i, '');
}

export function normalizeRequirementItem(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const id = asStr(raw.id) || `REQ-${index + 1}`;
  const title = asStr(raw.title);
  const acceptance = Array.isArray(raw.acceptance)
    ? raw.acceptance.map((line) => asStr(line)).filter(Boolean)
    : [];
  if (!title && !acceptance.length) return null;
  return { id, title: title || id, acceptance };
}

export function normalizeTaskItem(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null;
  const id = asStr(raw.id) || `T${index + 1}`;
  const title = asStr(raw.title);
  if (!title) return null;
  const status = TASK_STATUSES.includes(raw.status) ? raw.status : 'pending';
  const item = { id, title, status };
  const tool = asStr(raw.tool);
  if (tool) item.tool = tool;
  return item;
}

export function parseRequirementItems(summary, rawItems) {
  if (Array.isArray(rawItems) && rawItems.length) {
    return rawItems.map((item, i) => normalizeRequirementItem(item, i)).filter(Boolean);
  }
  const blocks = extractNumberedBlocks(summary);
  return blocks.map((block, i) => {
    const split = splitAcceptance(stripRequirementLead(block));
    return normalizeRequirementItem({
      id: requirementIdFrom(block, i),
      title: split.title,
      acceptance: split.acceptance,
    }, i);
  }).filter(Boolean);
}

export function parseTaskItems(summary, rawItems) {
  if (Array.isArray(rawItems) && rawItems.length) {
    return rawItems.map((item, i) => normalizeTaskItem(item, i)).filter(Boolean);
  }
  const blocks = extractNumberedBlocks(summary);
  return blocks.map((block, i) => normalizeTaskItem({
    id: taskIdFrom(block, i),
    title: stripTaskLead(block) || block,
    tool: firstTechnicalMarker(block),
    status: 'pending',
  }, i)).filter(Boolean);
}

export function validateRequirementItems(items) {
  const list = Array.isArray(items) ? items : [];
  const missingAcceptance = list
    .map((item, i) => (!item || !item.acceptance || !item.acceptance.length) ? (item && item.id) || `REQ-${i + 1}` : null)
    .filter(Boolean);
  if (list.length >= 1 && missingAcceptance.length === 0) return null;
  return {
    ok: false,
    isError: true,
    error: '需求澄清必须写成带 ID 的验收条目：至少一条 REQ-n；每条都要有可勾选的验收标准（验收：…）。不要只写一段叙述。',
    reasonCode: 'phase_review_requirements_incomplete',
    retryable: true,
    requirementCount: list.length,
    missingAcceptance,
  };
}

export function validateTaskItems(items) {
  const list = Array.isArray(items) ? items : [];
  const missingTech = list
    .map((item, i) => {
      const text = `${item && item.title || ''} ${item && item.tool || ''}`;
      return firstTechnicalMarker(text) ? null : (item && item.id) || `T${i + 1}`;
    })
    .filter(Boolean);
  const hasValidateStep = list.some((item) => /\bvalidate\b|validate\s*自检|validate\s*校验/.test(`${item && item.title || ''} ${item && item.tool || ''}`));
  if (list.length >= 2 && missingTech.length === 0 && hasValidateStep) return null;
  return {
    ok: false,
    isError: true,
    error: '任务清单相位的产物太泛，必须是执行相位可直接照做的工具/API级 checklist：至少两条编号任务；每条任务都要写明工具/API或配置路径（如 inspect_scheme、get_preset、upsert_preset、upsert_unit、upsert_output、upsert_data_write、create_regex、impl.sub.format.fields、wbTarget 等）；并包含 validate 自检步骤。请重写任务清单后再提交阶段审阅。',
    reasonCode: 'phase_review_tasks_not_executable',
    retryable: true,
    taskCount: list.length,
    missingTechnicalMarkerTasks: missingTech,
    hasValidateStep,
  };
}

export function rebuildContentFromItems(kind, items) {
  const list = Array.isArray(items) ? items : [];
  if (kind === 'requirements') {
    return list.map((item) => {
      const acc = (item.acceptance || []).map((line) => `- ${line}`).join('\n');
      return `${item.id} ${item.title}${acc ? `\n验收：\n${acc}` : ''}`;
    }).join('\n\n');
  }
  if (kind === 'tasks') {
    return list.map((item, i) => `${i + 1}. ${item.tool ? `工具/API：${item.tool}；` : ''}${item.title}`).join('\n');
  }
  return list.map((item, i) => `${i + 1}. ${item.title}`).join('\n');
}

export function formatSpecItemsForModel(kind, items) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return '';
  if (kind === 'requirements') {
    return list.map((item) => {
      const acc = (item.acceptance || []).map((line) => `- ${line}`).join('\n');
      return `${item.id} ${item.title}${acc ? `\n验收：\n${acc}` : ''}`;
    }).join('\n\n');
  }
  if (kind === 'tasks') {
    return list.map((item) => {
      const mark = item.status === 'done' ? '[x]' : item.status === 'in_progress' ? '[>]' : '[ ]';
      const tool = item.tool ? ` 工具/API：${item.tool}` : '';
      return `${mark} ${item.id}${tool} ${item.title}`;
    }).join('\n');
  }
  return list.map((item, i) => `${i + 1}. ${item.title}`).join('\n');
}

export function nextOpenTask(items) {
  const list = Array.isArray(items) ? items : [];
  return list.find((item) => item && item.status === 'in_progress')
    || list.find((item) => item && item.status !== 'done')
    || null;
}

export function applyTaskStatus(items, id, status) {
  const list = Array.isArray(items) ? items.map((item) => ({ ...item })) : [];
  const targetId = asStr(id);
  if (!TASK_STATUSES.includes(status) || !targetId) return list;
  return list.map((item) => {
    if (item.id !== targetId) {
      if (status === 'in_progress' && item.status === 'in_progress') return { ...item, status: 'pending' };
      return item;
    }
    return { ...item, status };
  });
}

export function incompleteTaskIds(items) {
  return (Array.isArray(items) ? items : [])
    .filter((item) => item && item.status !== 'done')
    .map((item) => item.id);
}
