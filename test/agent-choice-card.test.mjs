// 选项卡片交互单元测试（node:test）—— 对应 config-assistant-workflow 任务 15.2。
// Validates: Requirements 14.4, 14.5, 14.6, 14.11
//
// agent-chat.js 强依赖 DOM，不易 node 直接测；故对抽出的纯函数（选项卡片渲染 HTML、
// 应答参数构造）做单元测试，覆盖：点选按钮以 label resume、输入框提交以文本 resume、
// 已应答卡片禁用、空选项 + 允许输入仅渲染输入框、选项按原序呈现。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canShowPhaseControls,
  canShowTaskBoard,
  collectSpecEdits,
  describeTool,
  diffCardHtml,
  phaseControlsHtml,
  taskBoardHtml,
  questionCardHtml,
  resumeFromOption,
  resumeFromFree,
  stepView,
  stepsHtml,
  toolTitle,
} from '../src/panel/agent-view.js';

// 简单 HTML 转义（与宿主 esc 行为一致即可，测试自带以免依赖 DOM）。
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// ── 应答参数构造（14.5 / 14.6）──
test('resumeFromOption：点选 → 以选项 label 构造 option 应答（需求 14.5）', () => {
  assert.deepEqual(resumeFromOption('升级为完整工作流'), { kind: 'option', text: '升级为完整工作流' });
  assert.deepEqual(resumeFromOption('升级为完整工作流', 'upgrade_to_full'), { kind: 'option', text: '升级为完整工作流', action: 'upgrade_to_full' });
  assert.deepEqual(resumeFromOption('普通选项', 'unknown'), { kind: 'option', text: '普通选项' });
  assert.deepEqual(resumeFromOption('确定继续', 'confirm_risk:review.enabled=false'), { kind: 'option', text: '确定继续', action: 'confirm_risk:review.enabled=false' });
  assert.deepEqual(resumeFromOption('取消这次改动', 'cancel_risk'), { kind: 'option', text: '取消这次改动', action: 'cancel_risk' });
  // 归一：null/undefined → 空串，非字符串 → String()。
  assert.deepEqual(resumeFromOption(null), { kind: 'option', text: '' });
  assert.deepEqual(resumeFromOption(42), { kind: 'option', text: '42' });
});

test('resumeFromFree：输入提交 → 以所输文本构造 free 应答（需求 14.6）', () => {
  assert.deepEqual(resumeFromFree('我想再加一个字段'), { kind: 'free', text: '我想再加一个字段' });
  assert.deepEqual(resumeFromFree(undefined), { kind: 'free', text: '' });
});

// ── 选项卡片渲染（14.4 / 14.11）──
test('questionCardHtml：问题 + 按原序选项按钮 + description 副标题（需求 14.4/14.11）', () => {
  const m = {
    id: 'm7', kind: 'question', text: '你想怎么做？',
    options: [
      { label: '选项甲', description: '甲的说明' },
      { label: '选项乙', action: 'upgrade_to_full' },
      { label: '选项丙', description: '丙的说明' },
    ],
    allowFreeInput: true,
    answered: false,
  };
  const html = questionCardHtml(m, esc);

  // 问题文本渲染。
  assert.match(html, /你想怎么做？/);

  // 每个选项都渲染成一个可点按钮，data-act=agResumeOption，data-label 携带 label（供点选回灌）。
  for (const o of m.options) {
    assert.ok(
      html.includes(`data-act="agResumeOption"`) && html.includes(`data-label="${o.label}"`),
      `应为选项「${o.label}」渲染可点按钮并携带 data-label`,
    );
  }
  // description 作副标题呈现（有则渲染，无则不渲染多余项）。
  assert.match(html, /甲的说明/);
  assert.match(html, /丙的说明/);
  assert.match(html, /data-action="upgrade_to_full"/);

  // 选项按模型给定原始顺序呈现（需求 14.11）：甲 → 乙 → 丙 在 HTML 中位置递增。
  const iA = html.indexOf('选项甲');
  const iB = html.indexOf('选项乙');
  const iC = html.indexOf('选项丙');
  assert.ok(iA >= 0 && iB > iA && iC > iB, '选项顺序应与给定一致（甲<乙<丙）');

  // 允许自由输入 → 附输入框与提交按钮。
  assert.match(html, /data-role="agQInput"/);
  assert.match(html, /data-act="agResumeFree"/);
});

test('questionCardHtml：已应答卡片禁用再次点选 / 输入（需求 14 UI 约束）', () => {
  const m = {
    id: 'm8', kind: 'question', text: '确认？',
    options: [{ label: '是' }, { label: '否' }],
    allowFreeInput: true,
    answered: true,
  };
  const html = questionCardHtml(m, esc);
  assert.match(html, /class="ag-question answered"/);
  // 选项按钮与输入框、提交按钮都带 disabled。
  const disabledCount = (html.match(/disabled/g) || []).length;
  assert.ok(disabledCount >= 3, '已应答时选项按钮、输入框、提交按钮均应 disabled');
  assert.match(html, /已回答/);
});

test('questionCardHtml：选项为空 + 允许自由输入 → 仅渲染输入框（需求 14.9）', () => {
  const m = { id: 'm9', kind: 'question', text: '随便说', options: [], allowFreeInput: true, answered: false };
  const html = questionCardHtml(m, esc);
  // 无任何选项按钮。
  assert.ok(!html.includes('data-act="agResumeOption"'), '空选项不应渲染任何选项按钮');
  // 仍渲染输入框与提交按钮。
  assert.match(html, /data-role="agQInput"/);
  assert.match(html, /data-act="agResumeFree"/);
});

test('questionCardHtml：不允许自由输入 → 不渲染输入框', () => {
  const m = {
    id: 'm10', kind: 'question', text: '二选一', options: [{ label: 'A' }, { label: 'B' }],
    allowFreeInput: false, answered: false,
  };
  const html = questionCardHtml(m, esc);
  assert.ok(html.includes('data-label="A"') && html.includes('data-label="B"'));
  assert.ok(!html.includes('data-role="agQInput"'), 'allowFreeInput=false 时不应渲染输入框');
});

test('questionCardHtml：label / description 经 esc 转义，防注入', () => {
  const m = {
    id: 'm11', kind: 'question', text: '<b>hi</b>',
    options: [{ label: '<script>x</script>', description: '"quote"' }],
    allowFreeInput: false, answered: false,
  };
  const html = questionCardHtml(m, esc);
  assert.ok(!html.includes('<script>x</script>'), 'label 中的标签应被转义');
  assert.match(html, /&lt;script&gt;/);
});

test('describeTool：ask_user 步骤不重复显示问题正文', () => {
  const question = '这个问题应该只出现在提问卡里';
  const view = describeTool('ask_user', { prompt: { question, options: [{ label: '确认' }] } }, false);
  assert.equal(view.title, '向你提问');
  assert.ok(!view.detail.includes(question), '工具步骤详情不应重复提问卡正文');
  assert.match(view.detail, /等待你的回答/);
});

test('describeTool：submit_phase_review 步骤不承载阶段正文', () => {
  const summary = '需求已经明确：配置目标是自动剧情总结。';
  const view = describeTool('submit_phase_review', { summary }, false);
  assert.equal(view.title, '提交阶段审阅');
  assert.equal(view.detail, '等待你的批准');
  assert.ok(!view.detail.includes(summary), '阶段正文应显示为助手消息，而不是工具步骤详情');
});

test('describeTool：finish 明确只是草稿完成，错误时显示打回原因', () => {
  const ok = describeTool('finish', { summary: '已写入草稿：新增总结单元' }, false);
  assert.equal(ok.title, '草稿完成，待确认');
  assert.match(ok.detail, /已写入草稿/);

  const bad = describeTool('finish', { reasonCode: 'finish_summary_overclaims_applied' }, true);
  assert.equal(bad.title, '草稿完成被打回');
  assert.match(bad.detail, /已生效/);
});

test('toolTitle：配置助手工具显示中文名称', () => {
  const names = [
    'list_api_profiles',
    'get_char_worldbooks',
    'list_worldbook_entries',
    'get_worldbook_entry',
    'list_regexes',
    'update_regex',
    'restore_preset',
    'submit_phase_review',
    'get_worldbook_profile',
    'upsert_worldbook_profile',
    'set_worldbook_settings',
    'set_format_fix',
    'set_review_config',
    'list_schemes',
    'duplicate_scheme',
  ];
  for (const name of names) {
    const title = toolTitle(name);
    assert.notEqual(title, name, `${name} 不应直接显示英文函数名`);
    assert.ok(!title.includes('_'), `${name} 的标题不应含下划线`);
  }
});

test('diffCardHtml：执行改动卡说明这是草稿并需确认应用', () => {
  const html = diffCardHtml({ valid: true, lines: [{ op: 'add', name: '单元：summary', meta: 'auto' }] }, {}, esc);
  assert.match(html, /本次草稿改动/);
  assert.match(html, /确认应用到方案/);
});

test('stepView：运行中动态工具也显示中文作用', () => {
  const v = stepView({ name: 'get_char_worldbooks', args: {}, status: 'running' });
  assert.equal(v.title, '调用工具：读取角色卡世界书');
  assert.match(v.detail, /\{\}/);
});

test('stepsHtml：工具步骤现代面板合并重复项且不泄露 raw 工具名', () => {
  const html = stepsHtml([
    { name: 'get_char_worldbooks', args: {}, status: 'running' },
    { name: 'get_char_worldbooks', args: {}, status: 'running' },
    { name: 'get_char_worldbooks', args: {}, status: 'running' },
  ], esc);
  assert.match(html, /<details class="ag-steps running">/);
  assert.ok(!html.includes('<details class="ag-steps running" open'), '工具调用面板默认应收起');
  assert.match(html, /ag-steps-head/);
  assert.match(html, /ag-step-svg/);
  assert.match(html, /工具调用/);
  assert.match(html, /调用工具：读取角色卡世界书/);
  assert.match(html, /×3/);
  assert.ok(!html.includes('get_char_worldbooks'), '渲染给用户看的工具步骤不应出现 raw 函数名');
});

test('phaseControlsHtml：没有显式阶段产物时不显示批准进入下一步', () => {
  const ws = {
    mode: 'full',
    phase: 'clarify',
    status: 'paused',
    messages: [{
      id: 'm1',
      seq: 1,
      role: 'assistant',
      kind: 'narration',
      text: '我有几个细节想先和你确认一下：\n1. 你希望每隔多少轮自动总结一次呢？\n2. 总结要写到哪里？',
    }],
  };
  assert.equal(canShowPhaseControls(ws), false);
  assert.equal(phaseControlsHtml(ws, esc), '');
});

test('phaseControlsHtml：助手产出可确认内容时显示相位闸门', () => {
  const ws = {
    mode: 'full',
    phase: 'clarify',
    status: 'paused',
    artifacts: {
      requirements: { kind: 'requirements', content: '需求已整理完成', revision: 1, approved: false },
    },
    gates: { requirements: 'pending' },
    messages: [{
      id: 'm1',
      seq: 1,
      role: 'assistant',
      kind: 'narration',
      text: '我已整理好需求，请确认。',
    }],
  };
  assert.equal(canShowPhaseControls(ws), true);
  assert.match(phaseControlsHtml(ws, esc), /批准并进入下一步/);
});

test('phaseControlsHtml：需求条目可编辑后再收集', () => {
  const ws = {
    mode: 'full',
    phase: 'clarify',
    status: 'paused',
    artifacts: {
      requirements: {
        kind: 'requirements',
        content: 'REQ-1 好感可见',
        revision: 1,
        approved: false,
        items: [{ id: 'REQ-1', title: '好感可见', acceptance: ['有 affection 字段'] }],
      },
    },
    gates: { requirements: 'pending' },
    messages: [],
  };
  const html = phaseControlsHtml(ws, esc);
  assert.match(html, /data-role="agSpecItem"/);
  assert.match(html, /REQ-1/);
  assert.match(html, /好感可见/);
  assert.match(html, /有 affection 字段/);

  const edits = collectSpecEdits({
    querySelectorAll: () => [{
      getAttribute: (name) => (name === 'data-item-id' ? 'REQ-1' : ''),
      querySelector: (sel) => {
        if (sel === '[data-role="agSpecTitle"]') return { value: '好感变化写进面板' };
        if (sel === '[data-role="agSpecAccept"]') return { value: '橱窗显示当前值\n写库有 affection' };
        return null;
      },
    }],
    querySelector: () => null,
  });
  assert.deepEqual(edits.items, [{
    id: 'REQ-1',
    title: '好感变化写进面板',
    acceptance: ['橱窗显示当前值', '写库有 affection'],
  }]);
});

test('taskBoardHtml：执行相位展示已批准任务进度', () => {
  const ws = {
    phase: 'execute',
    status: 'active',
    artifacts: {
      tasks: {
        kind: 'tasks',
        approved: true,
        items: [
          { id: 'T1', title: 'inspect_scheme 读现状', status: 'done' },
          { id: 'T2', title: 'upsert_unit 写单元', status: 'in_progress' },
        ],
      },
    },
  };
  assert.equal(canShowTaskBoard(ws), true);
  const html = taskBoardHtml(ws, esc);
  assert.match(html, /任务进度/);
  assert.match(html, /T1/);
  assert.match(html, /ag-task-row current/);
});

test('describeTool：世界书与副 API 工具显示中文详情', () => {
  assert.deepEqual(
    describeTool('list_api_profiles', { apiProfiles: [{ id: 'a', name: '副API' }] }, false),
    { title: '查看副 API', detail: '可用 1 个', kind: 'read', icon: '🔍' },
  );
  const wb = describeTool('get_char_worldbooks', { primary: '主世界书', additional: ['附加'] }, false);
  assert.equal(wb.title, '读取角色卡世界书');
  assert.match(wb.detail, /主世界书：主世界书/);
  const entries = describeTool('list_worldbook_entries', { bookName: '主世界书', entryCount: 3 }, false);
  assert.equal(entries.title, '查看世界书目录');
  assert.match(entries.detail, /3 个条目/);
  const batch = describeTool('get_worldbook_entry', { entryCount: 2, entries: [{ uid: 1, name: '当前变量' }, { uid: 2, name: '长期总结' }] }, false);
  assert.equal(batch.title, '读取世界书条目');
  assert.match(batch.detail, /2 个条目/);
  assert.match(batch.detail, /当前变量/);
});
