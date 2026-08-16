// workflow.js 工作流引擎测试（node:test + fast-check）。
// 对应 config-assistant-workflow design.md 的 Property 7/8/9/10/27/28/29 与 11.5 集成用例。
// 每条正确性属性由单独一条 fast-check 测试实现（≥100 次迭代）；集成用例用 mock llm + 内存 store。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';

import {
  createWorkflowEngine,
  resolvePhasePolicy,
  PHASE_POLICY,
  PHASE_ORDER,
} from '../src/agent/workflow.js';
import { runAgentLoop } from '../src/agent/loop.js';
import { createToolset } from '../src/agent/tools.js';
import { buildSystemPrompt } from '../src/agent/prompt.js';
import { classifyRequest } from '../src/agent/mode-router.js';
import { reduceEvent, initialStreamState } from '../src/panel/conversation-stream.js';
import { validateScheme } from '../src/config/validate-scheme.js';

const RUNS = 100;

const ORDER = ['clarify', 'design', 'tasks', 'execute'];
const PRODUCES = { clarify: 'requirements', design: 'design', tasks: 'tasks', execute: null };

function baseScheme() {
  return {
    id: 's1', name: '测试方案',
    units: [
      { id: 'r', name: '审稿', enabled: true, trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string', desc: '' }] } } } },
    ],
    review: { outputs: [] }, presets: { '默认': {} }, worldbook: { profiles: { default: { name: '默认方案' } } },
  };
}

// 内存 store：记录所有 save 调用，供落盘断言（需求 8.3）。
function memStore() {
  const saves = [];
  const map = new Map();
  return {
    saves,
    async save(w) { saves.push(w); map.set(w.id, w); return true; },
    async load(id) { return map.has(id) ? map.get(id) : null; },
    async list() { return [...map.values()]; },
    async remove(id) { map.delete(id); return true; },
  };
}

// ── mock llm 适配器（脚本化返回，忽略 specs / messages）──
// 只回文字、不调工具（模拟只读相位「先聊需求」）。
function textOnlyLLM() {
  return async () => ({ text: '我先跟你聊聊需求，不急着动手。', toolCalls: [] });
}
// 立即调用 finish（模拟执行相位一步落地完成）。
function finishLLM(summary = '已完成改动') {
  let step = 0;
  return async () => {
    step += 1;
    if (step === 1) {
      return { text: '先改方案名。', toolCalls: [{ id: 'w1', name: 'set_meta', args: { name: '测试方案-改' } }] };
    }
    return { text: '这就完成。', toolCalls: [{ id: 'c1', name: 'finish', args: { summary } }] };
  };
}
// 调用 ask_user 主动提问（携带指定 prompt）。
function askUserLLM(prompt) {
  return async () => ({ text: '我需要跟你确认一下。', toolCalls: [{ id: 'q1', name: 'ask_user', args: prompt }] });
}
function phaseReviewLLM(summary = 'REQ-1 每隔固定轮数做全量总结。\n验收：有自动触发单元；写入主世界书蓝灯') {
  return async () => ({
    text: '我已经整理好当前阶段内容，请你确认。',
    toolCalls: [{ id: 'pr1', name: 'submit_phase_review', args: { phase: 'clarify', summary } }],
  });
}

// 纯状态机引擎（不跑循环）：仅注入 reducer / store，供 Property 7-10 播种任意状态后调状态机方法。
function stateEngine(store) {
  return createWorkflowEngine({ reduceEvent, initialStreamState, store: store || memStore() });
}

// 全量引擎（可跑循环）：注入 loop / toolset / prompt / router / mock llm。
function fullEngine(llm, store, extra = {}) {
  return createWorkflowEngine({
    runAgentLoop, createToolset, buildSystemPrompt, classifyRequest,
    reduceEvent, initialStreamState,
    validateScheme,
    draft: baseScheme(),
    store: store || memStore(),
    llm,
    ...extra,
  });
}

// 生成器。fast-check v4 无 hexaString：用 string 映射为不含空白的非空 token（前缀保证非空、可读）。
const token = (prefix, max = 8) => fc.string({ minLength: 1, maxLength: max }).map((s) => prefix + s.replace(/[^0-9a-zA-Z]/g, 'x'));
const idArb = token('ws_');
const phaseArb = fc.constantFrom('clarify', 'design', 'tasks', 'execute');
const gateStateArb = fc.constantFrom('pending', 'approved');
const gatesArb = fc.record(
  { requirements: gateStateArb, design: gateStateArb, tasks: gateStateArb },
  { requiredKeys: [] },
);

// =====================================================================
// Feature: config-assistant-workflow, Property 7: 暂停不自动推进
// Validates: Requirements 3.4, 7.1
// 对任意处于暂停状态的工作区，在未收到用户输入前，推进操作（approveArtifact）SHALL 使
// 相位与批准状态保持不变，且不消耗自主执行轮次。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 7: 暂停不自动推进', () => {
  fc.assert(
    fc.property(idArb, phaseArb, gatesArb, (id, phase, gates) => {
      const engine = stateEngine();
      const before = engine.loadWorkspace({ id, phase, gates, mode: 'full', status: 'paused' });
      // 暂停态下调用推进：应为空操作。
      engine.approveArtifact();
      engine.approveArtifact(phase);
      const after = engine.getState();
      assert.equal(after.phase, before.phase, '暂停态推进不应改变相位');
      assert.deepStrictEqual(after.gates, before.gates, '暂停态推进不应改变批准状态');
      assert.equal(after.status, 'paused', '状态应仍为 paused');
    }),
    { numRuns: RUNS },
  );
});

test('相位闸门：用户显式批准可从无提问的暂停态推进', () => {
  const engine = stateEngine();
  engine.loadWorkspace({
    id: 'ws_gate_paused',
    phase: 'clarify',
    mode: 'full',
    status: 'paused',
    artifacts: {
      requirements: { kind: 'requirements', content: '需求已整理完成', revision: 1, approved: false },
    },
    gates: { requirements: 'pending' },
    messages: [
      { id: 'm1', seq: 1, role: 'assistant', kind: 'narration', text: '我已整理好需求，请确认。' },
    ],
  });

  const after = engine.approveArtifact(undefined, { userInitiated: true });
  assert.equal(after.phase, 'design', '显式批准应推进到下一相位');
  assert.equal(after.gates.requirements, 'approved', '需求 gate 应置为 approved');
  assert.equal(after.status, 'paused', '推进后仍等待 UI 续跑下一相位');
});

test('相位闸门：没有 AI 提交的待审批产物时显式批准也不推进', () => {
  const engine = stateEngine();
  engine.loadWorkspace({
    id: 'ws_no_artifact',
    phase: 'clarify',
    mode: 'full',
    status: 'paused',
    gates: {},
    messages: [
      { id: 'm1', seq: 1, role: 'assistant', kind: 'narration', text: '我还在整理需求。' },
    ],
  });

  const after = engine.approveArtifact(undefined, { userInitiated: true });
  assert.equal(after.phase, 'clarify', '没有 pending artifact 时不应推进');
  assert.deepEqual(after.gates, {}, '没有 pending artifact 时不应改 gate');
});

test('相位闸门：未回答 ask_user 问题时显式批准也不应绕过暂停', () => {
  const engine = stateEngine();
  const before = engine.loadWorkspace({
    id: 'ws_pending_question',
    phase: 'clarify',
    mode: 'full',
    status: 'paused',
    gates: {},
    messages: [
      {
        id: 'm1',
        seq: 1,
        role: 'assistant',
        kind: 'question',
        text: '面板显示在哪里？',
        options: [{ label: '侧边' }],
        allowFreeInput: true,
        answered: false,
      },
    ],
  });

  const after = engine.approveArtifact(undefined, { userInitiated: true });
  assert.equal(after.phase, before.phase, '未回答问题时不应推进相位');
  assert.deepEqual(after.gates, before.gates, '未回答问题时不应改 gate');
  assert.equal(after.status, 'paused');
});

// =====================================================================
// Feature: config-assistant-workflow, Property 8: 相位闸门只在显式批准后推进
// Validates: Requirements 3.6, 4.5, 5.3
// 对任意处于 clarify/design/tasks 相位且产物尚未批准的工作区，未批准前相位不变；
// 仅当调用 approveArtifact(phase) 后，相位 SHALL 推进到其后继相位。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 8: 相位闸门只在显式批准后推进', () => {
  fc.assert(
    fc.property(idArb, fc.constantFrom('clarify', 'design', 'tasks'), (id, phase) => {
      const key = PRODUCES[phase];
      const engine = stateEngine();
      engine.loadWorkspace({
        id,
        phase,
        mode: 'full',
        status: 'active',
        artifacts: { [key]: { kind: key, content: 'pending artifact', revision: 1, approved: false } },
        gates: { [key]: 'pending' },
      });
      // 未批准：相位停在原地。
      assert.equal(engine.getState().phase, phase, '未批准时相位不应推进');
      // 显式批准当前相位 → 推进到后继相位，且该相位 gate 置 approved。
      engine.approveArtifact(phase);
      const after = engine.getState();
      const idx = ORDER.indexOf(phase);
      assert.equal(after.phase, ORDER[idx + 1], '批准后应推进到后继相位');
      assert.equal(after.gates[key], 'approved', '被批准相位的 gate 应为 approved');
    }),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 9: 修订停留本相位
// Validates: Requirements 3.7, 4.6, 5.4
// 对任意相位与任意用户修改反馈，requestRevision(phase, feedback) SHALL 使该相位产物
// revision 递增、approved 保持 false，且相位保持不变。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 9: 修订停留本相位', () => {
  fc.assert(
    fc.property(
      idArb,
      fc.constantFrom('clarify', 'design', 'tasks'),
      fc.nat(20),          // 既有 revision
      fc.boolean(),        // 既有 approved
      fc.string(),         // feedback
      (id, phase, revision, approved, feedback) => {
        const key = PRODUCES[phase];
        const engine = stateEngine();
        engine.loadWorkspace({
          id, phase, mode: 'full', status: 'active',
          artifacts: { [key]: { kind: key, content: '旧内容', revision, approved } },
          gates: { [key]: approved ? 'approved' : 'pending' },
        });
        engine.requestRevision(phase, feedback);
        const after = engine.getState();
        assert.equal(after.phase, phase, '修订不应改变相位');
        assert.equal(after.artifacts[key].revision, revision + 1, 'revision 应递增');
        assert.equal(after.artifacts[key].approved, false, 'approved 应保持 false');
        assert.equal(after.gates[key], 'pending', 'gate 应回到 pending');
      },
    ),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 10: 相位回退重置后继批准
// Validates: Requirements 4.7, 5.5, 7.3, 7.4
// 对任意工作区，backToPhase(target) SHALL 把相位设回 target，并把 target 之后所有相位的
// 批准状态重置为 pending。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 10: 相位回退重置后继批准', () => {
  fc.assert(
    fc.property(idArb, phaseArb, phaseArb, (id, phase, target) => {
      const engine = stateEngine();
      engine.loadWorkspace({
        id, phase, mode: 'full', status: 'active',
        artifacts: {
          requirements: { kind: 'requirements', content: 'a', revision: 1, approved: true },
          design: { kind: 'design', content: 'b', revision: 1, approved: true },
          tasks: { kind: 'tasks', content: 'c', revision: 1, approved: true },
        },
        gates: { requirements: 'approved', design: 'approved', tasks: 'approved' },
      });
      engine.backToPhase(target);
      const after = engine.getState();
      assert.equal(after.phase, target, '相位应设回 target');
      const tIdx = ORDER.indexOf(target);
      for (let i = tIdx + 1; i < ORDER.length; i += 1) {
        const key = PRODUCES[ORDER[i]];
        if (!key) continue;
        assert.equal(after.gates[key], 'pending', `${ORDER[i]} 的批准应重置为 pending`);
        assert.equal(after.artifacts[key].approved, false, `${ORDER[i]} 产物 approved 应重置为 false`);
      }
    }),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 27: 提问工具调用触发暂停并追加有序问题卡片
// Validates: Requirements 14.3, 14.4, 14.11
// 对任意合法 ask_user 调用，处理后 SHALL：status 变 paused、phase 与各闸门批准不变、
// 对话流新追加一条 kind==='question' 消息（不覆盖既有），其 options 顺序与给定顺序一致。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 27: 提问工具调用触发暂停并追加有序问题卡片', async () => {
  const labelArb = token('opt_', 6);
  const optionArb = fc.record({ label: labelArb, description: fc.option(fc.string(), { nil: undefined }) });
  await fc.assert(
    fc.asyncProperty(
      token('Q_', 10),
      fc.array(optionArb, { maxLength: 5 }),
      async (question, options) => {
        const store = memStore();
        // 固定 full 触发文本（含结构新增意图 → 走 clarify，ask_user 暴露）；ask_user 调用随机变化。
        const engine = fullEngine(askUserLLM({ question, options, allowFreeInput: true }), store);
        const state = await engine.startRequest('新增一个统计单元');

        // 暂停、相位与闸门不变。
        assert.equal(state.status, 'paused', 'ask_user 后应进入暂停');
        assert.equal(state.phase, 'clarify', '相位应保持 clarify 不变');
        assert.deepStrictEqual(state.gates, {}, '闸门批准状态应保持不变');

        // 新追加一条 question 卡片，选项顺序与给定一致。
        const qMsgs = state.messages.filter((m) => m.kind === 'question');
        assert.equal(qMsgs.length, 1, '应恰好追加一条 question 卡片');
        const q = qMsgs[0];
        assert.equal(q.text, question);
        assert.equal(q.options.length, options.length, '选项数量应一致（合法 label 不被过滤）');
        q.options.forEach((o, i) => assert.equal(o.label, options[i].label, '选项顺序应原样保留'));

        // 不覆盖既有条目：请求文本仍在对话流中。
        assert.ok(state.messages.some((m) => m.role === 'user' && m.text === '新增一个统计单元'), '既有用户消息不应被覆盖');
        assert.ok(store.saves.length > 0, '状态变化应落盘');
      },
    ),
    { numRuns: RUNS },
  );
});

test('阶段审阅：AI 调用 submit_phase_review 后生成 pending 产物并暂停等待批准', async () => {
  const store = memStore();
  const summary = 'REQ-1 每隔固定轮数触发副 API 全量总结，并写入主世界书蓝灯条目。\n验收：有自动触发单元；写入主世界书蓝灯';
  const engine = fullEngine(phaseReviewLLM(summary), store);
  const state = await engine.startRequest('帮我新增一个总结 SKILL');

  assert.equal(state.status, 'paused', '提交阶段审阅后应暂停等待用户批准');
  assert.equal(state.phase, 'clarify', '提交审阅不会自动进入下一相位');
  assert.equal(state.gates.requirements, 'pending', '需求 gate 应进入 pending');
  assert.equal(state.artifacts.requirements.kind, 'requirements');
  assert.equal(state.artifacts.requirements.content, summary);
  assert.equal(state.artifacts.requirements.approved, false);
  assert.equal(state.artifacts.requirements.items[0].id, 'REQ-1');
  assert.ok(state.artifacts.requirements.items[0].acceptance.length >= 1);
  assert.ok(state.messages.some(m => m.role === 'assistant' && m.kind === 'artifact' && m.text === summary), '阶段审阅正文应作为助手消息显示');
  assert.ok(state.messages.some(m => m.steps && m.steps.some(s => s.name === 'submit_phase_review')), '对话流应记录 submit_phase_review 工具步骤');
  assert.ok(store.saves.length > 0, '阶段审阅状态应落盘');
});

test('阶段续跑：模型私有上下文承接已批准产物、最近工具记忆和方案概要', async () => {
  const calls = [];
  const phaseKick = '需求已确认，请产出设计方案。';
  const requirements = '需求：总结 SKILL 每 12 轮触发副 API 全量总结，写入主世界书蓝灯条目，事件需尽量写明日期。';
  const runAgentLoopMock = async (opts) => {
    calls.push(opts);
    return { status: 'awaiting_user', rounds: 1, summary: '', messages: [], events: [] };
  };
  const engine = createWorkflowEngine({
    runAgentLoop: runAgentLoopMock,
    createToolset,
    buildSystemPrompt,
    classifyRequest,
    reduceEvent,
    initialStreamState,
    validateScheme,
    draft: baseScheme(),
    store: memStore(),
    llm: async () => ({ text: '', toolCalls: [] }),
  });

  engine.loadWorkspace({
    id: 'ws_context',
    schemeId: 's1',
    mode: 'full',
    phase: 'clarify',
    status: 'paused',
    artifacts: {
      requirements: { kind: 'requirements', content: requirements, revision: 1, approved: false },
    },
    gates: { requirements: 'pending' },
    messages: [
      { id: 'm1', seq: 1, role: 'user', kind: 'narration', text: '帮我新增一个总结 SKILL' },
      {
        id: 'm2',
        seq: 2,
        role: 'assistant',
        kind: 'narration',
        text: '我先确认世界书里的当前变量。',
        steps: [{
          callId: 'wb1',
          name: 'get_worldbook_entry',
          args: { bookName: '主世界书', uids: [9, 12] },
          status: 'done',
          structured: {
            ok: true,
            entries: [{ uid: 9, comment: '当前变量', content: '当前故事时间：三月初七。' }],
          },
        }],
      },
      { id: 'm3', seq: 3, role: 'assistant', kind: 'artifact', text: requirements },
    ],
  });

  engine.approveArtifact(undefined, { userInitiated: true });
  const state = await engine.resume({ kind: 'free', text: phaseKick });

  assert.equal(calls.length, 1, '批准后续跑应调用一次模型循环');
  const modelMessage = calls[0].userMessage;
  assert.match(modelMessage, /## 工作区上下文/);
  assert.match(modelMessage, /### 已批准需求/);
  assert.ok(modelMessage.includes(requirements), '模型应看到已批准需求正文');
  assert.match(modelMessage, /### 最近对话与工具记忆/);
  assert.match(modelMessage, /get_worldbook_entry/);
  assert.match(modelMessage, /当前故事时间：三月初七/);
  assert.match(modelMessage, /### 当前方案概要/);
  assert.match(modelMessage, /## 本轮指令/);
  assert.ok(modelMessage.endsWith(`## 本轮指令\n${phaseKick}`), '阶段提示应仍作为本轮指令放在最后');

  const userMessages = state.messages.filter((m) => m.role === 'user');
  assert.equal(userMessages[userMessages.length - 1].text, phaseKick, 'UI 对话流只追加真实阶段提示');
  assert.ok(!state.messages.some((m) => m.role === 'user' && String(m.text || '').includes('## 工作区上下文')), '模型私有上下文不应污染 UI 可见用户消息');
});

test('运行达到 maxRounds 时应暂停并追加可见提示', async () => {
  const engine = createWorkflowEngine({
    runAgentLoop: async () => ({ status: 'maxRounds', rounds: 14, summary: '', messages: [], events: [] }),
    createToolset,
    buildSystemPrompt,
    classifyRequest: () => ({ mode: 'full', reason: '', confidence: 'high' }),
    reduceEvent,
    initialStreamState,
    validateScheme,
    draft: baseScheme(),
    store: memStore(),
    llm: async () => ({ text: '', toolCalls: [] }),
  });

  const state = await engine.startRequest('帮我新增一个总结 SKILL');
  assert.equal(state.status, 'paused', 'maxRounds 不应伪装成 active 正常完成');
  assert.ok(state.messages.some(m => m.kind === 'summary' && String(m.text).includes('自主操作上限')), '应追加用户可见的暂停原因');
});

test('abort 不应把 applied/discarded 终态工作区改回 paused', () => {
  const engine = stateEngine();
  engine.loadWorkspace({ id: 'ws_applied', mode: 'full', phase: 'execute', status: 'applied' });
  assert.equal(engine.abort().status, 'applied');

  engine.loadWorkspace({ id: 'ws_discarded', mode: 'full', phase: 'execute', status: 'discarded' });
  assert.equal(engine.abort().status, 'discarded');
});

// =====================================================================
// Feature: config-assistant-workflow, Property 28: 应答回灌为用户消息并恢复
// Validates: Requirements 14.5, 14.6
// 对任意处于提问暂停态的工作区与任意用户应答 {kind,text}，resume(reply) SHALL 向对话流追加
// 一条 role==='user' 且内容等于 reply.text 的消息，并把工作区 status 恢复为 active。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 28: 应答回灌为用户消息并恢复', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom('option', 'free'),
      fc.string({ maxLength: 30 }),
      async (kind, text) => {
        // lite/execute 提问暂停态：resume 后跑一轮 finish → 收尾 finished（execute 相位 finish 可用）。
        const engine = fullEngine(finishLLM(), memStore());
        engine.loadWorkspace({
          id: 'ws1', schemeId: 's1', mode: 'lite', phase: 'execute', status: 'paused',
          messages: [{ id: 'm1', seq: 1, role: 'assistant', kind: 'question', text: '要怎么办？', options: [{ label: 'A' }], allowFreeInput: true, answered: false }],
        });
        const state = await engine.resume({ kind, text });

        // 应答作为一条 role:'user' 消息进入对话流。
        assert.ok(state.messages.some((m) => m.role === 'user' && m.text === text), '应答应回灌为一条 user 消息');
        // 本轮 finish 收尾为 finished，下一句用户输入走 continueRequest。
        assert.equal(state.status, 'finished', 'resume 后 finish 应收尾为 finished');
        // 对应 question 卡片被标记已应答。
        assert.equal(state.messages.find((m) => m.kind === 'question').answered, true, 'question 卡片应标记 answered');
      },
    ),
    { numRuns: RUNS },
  );
});

// =====================================================================
// Feature: config-assistant-workflow, Property 29: 提问工具暴露随相位 / 模式
// Validates: Requirements 14.7；P2 覆盖 14.8（执行缺信息必须能暂停）
// 对任意 (phase, mode)，ask_user 出现在构建出的工具集中当且仅当 resolvePhasePolicy(phase,mode)
// .askUserEnabled === true。clarify / design / tasks / execute 均暴露。
// =====================================================================
test('// Feature: config-assistant-workflow, Property 29: 提问工具暴露随相位 / 模式', () => {
  fc.assert(
    fc.property(phaseArb, fc.constantFrom('lite', 'full'), (phase, mode) => {
      const policy = resolvePhasePolicy(phase, mode);
      const tk = createToolset(baseScheme(), { validateScheme, phasePolicy: policy });
      const hasAskUser = tk.specs.some((s) => s.function.name === 'ask_user');
      const hasPhaseReview = tk.specs.some((s) => s.function.name === 'submit_phase_review');
      // P2：缺信息必须能暂停，ask_user 在 clarify/design/tasks/execute 都暴露。
      const expected = phase === 'clarify' || phase === 'design' || phase === 'tasks' || phase === 'execute';
      const expectedPhaseReview = phase === 'clarify' || phase === 'design' || phase === 'tasks';
      assert.equal(policy.askUserEnabled, expected, 'resolvePhasePolicy.askUserEnabled 应符合相位 / 模式规则');
      assert.equal(hasAskUser, expected, 'ask_user 暴露应与 askUserEnabled 一致');
      assert.equal(policy.phaseReviewEnabled, expectedPhaseReview, 'resolvePhasePolicy.phaseReviewEnabled 应符合相位规则');
      assert.equal(hasPhaseReview, expectedPhaseReview, 'submit_phase_review 暴露应与 phaseReviewEnabled 一致');
      if (mode === 'full' && phase === 'execute') assert.equal(hasAskUser, true);
    }),
    { numRuns: RUNS },
  );
});

// =====================================================================
// 11.5 集成用例：lite/full 路由与升级（mock llm + 内存 store）。
// Validates: Requirements 2.4, 2.5, 8.3
// =====================================================================
test('finish 后 continueRequest 保留草稿；loadWorkspace 装回草稿', async () => {
  const draft = baseScheme();
  const store = memStore();
  let mode = 'write';
  const llm = async () => {
    if (mode === 'write') {
      mode = 'finish';
      return { text: '先改方案名。', toolCalls: [{ id: 'w1', name: 'set_meta', args: { name: '测试方案-改' } }] };
    }
    if (mode === 'finish') {
      mode = 'text';
      return { text: '这就完成。', toolCalls: [{ id: 'c1', name: 'finish', args: { summary: '已写入草稿，待确认应用' } }] };
    }
    return { text: '还在这份草稿上继续。', toolCalls: [] };
  };
  const engine = fullEngine(llm, store, { draft });
  const finished = await engine.startRequest('帮我看看配置有没有问题，顺便改关键词');
  assert.equal(finished.status, 'finished');
  assert.equal(draft.name, '测试方案-改');
  assert.equal(finished.draft.name, '测试方案-改');

  const continued = await engine.continueRequest('再确认一下');
  assert.equal(draft.name, '测试方案-改', '续跑不应重建草稿');
  assert.ok(continued.messages.some((m) => m.role === 'user' && m.text === '再确认一下'));

  const restored = baseScheme();
  const engine2 = fullEngine(textOnlyLLM(), memStore(), { draft: restored });
  engine2.loadWorkspace(finished);
  assert.equal(restored.name, '测试方案-改', '装回工作区应覆盖引擎草稿');
});

test('高危写入先问用户，确认后才写入草稿', async () => {
  const draft = baseScheme();
  let mode = 'write';
  const llm = async () => {
    if (mode === 'write') {
      mode = 'done';
      return { text: '关掉总开关。', toolCalls: [{ id: 'w1', name: 'set_review_config', args: { enabled: false } }] };
    }
    return { text: '已按你的确认继续。', toolCalls: [] };
  };
  const engine = fullEngine(llm, memStore(), { draft });
  const paused = await engine.startRequest('帮我看看配置有没有问题，顺便改关键词');
  assert.equal(paused.status, 'paused');
  assert.ok(paused.messages.some((m) => m.kind === 'question' && /输出总开关/.test(String(m.text || ''))));
  assert.notEqual(draft.review && draft.review.enabled, false);

  const confirmed = await engine.resume({ kind: 'option', text: '确定继续', action: 'confirm_risk:review.enabled=false' });
  assert.equal(draft.review.enabled, false, '确认后才应写入');
  assert.ok(confirmed.confirmedRisks.includes('review.enabled=false'));
});

test('11.5 集成：lite 请求直接进执行相位并落盘', async () => {
  const store = memStore();
  const engine = fullEngine(finishLLM('改了个关键词'), store);
  const state = await engine.startRequest('帮我看看配置有没有问题，顺便改关键词');
  assert.equal(state.mode, 'lite', '只读 / 微调请求应判为 lite');
  assert.equal(state.phase, 'execute', 'lite 应直接进入执行相位');
  assert.ok(
    state.messages.some(m => m.kind === 'summary' && /已写入草稿：改了个关键词/.test(String(m.text || ''))),
    '执行相位 finish 摘要应明确这是草稿，需用户确认后才应用',
  );
  assert.ok(store.saves.length > 0, '状态变化应落盘（需求 8.3）');
});

test('11.5 集成：full 请求从需求澄清相位开始', async () => {
  const store = memStore();
  const engine = fullEngine(textOnlyLLM(), store);
  const state = await engine.startRequest('帮我新增一个追踪好感度的单元');
  assert.equal(state.mode, 'full', '净新增功能应判为 full');
  assert.equal(state.phase, 'clarify', 'full 应从需求澄清相位开始');
  // 澄清相位只回文字不调工具 → 进入暂停等用户。
  assert.equal(state.status, 'paused', '澄清相位 0 工具调用应进入暂停');
  assert.ok(store.saves.length > 0, '状态变化应落盘');
});

test('11.5 集成：lite 仅在经提问工具确认后才升级为 full 并转入 clarify', async () => {
  const store = memStore();
  // lite 请求，但模型经 ask_user 征询「是否升级为完整工作流」。
  const engine = fullEngine(
    askUserLLM({ question: '这看起来要新增结构，升级为完整工作流吗？', options: [{ label: '升级为完整工作流' }, { label: '保持轻量单发' }], allowFreeInput: false }),
    store,
  );
  const paused = await engine.startRequest('帮我调整一下阈值');
  assert.equal(paused.mode, 'lite', '起始为 lite');
  assert.equal(paused.status, 'paused', '提问后进入暂停等用户确认');
  // 未经确认前不应擅自升级（需求 2.5）。
  assert.equal(paused.phase, 'execute', '确认前相位仍是 execute');

  // 用户点选「升级为完整工作流」→ UI 调 upgradeToFull（引擎不特判应答文本）。
  const upgraded = engine.upgradeToFull();
  assert.equal(upgraded.mode, 'full', '确认后升级为 full');
  assert.equal(upgraded.phase, 'clarify', '升级后转入需求澄清相位');
});

test('11.5 集成：ask_user 选项 action=upgrade_to_full 会在 resume 时升级并续跑澄清相位', async () => {
  const calls = [];
  let n = 0;
  const llm = async (messages, specs) => {
    calls.push({ messages, specs });
    n += 1;
    if (n === 1) {
      return {
        text: '这看起来可能要新增结构，我先问你。',
        toolCalls: [{
          id: 'q1',
          name: 'ask_user',
          args: {
            question: '升级为完整工作流吗？',
            options: [
              { label: '升级为完整工作流', action: 'upgrade_to_full' },
              { label: '保持轻量单发' },
            ],
            allowFreeInput: false,
          },
        }],
      };
    }
    return { text: '已进入需求澄清，我需要确认目标边界。', toolCalls: [] };
  };
  const engine = fullEngine(llm, memStore());
  const paused = await engine.startRequest('帮我调整一下阈值');
  assert.equal(paused.mode, 'lite');
  assert.equal(paused.phase, 'execute');
  assert.equal(paused.status, 'paused');
  assert.equal(paused.messages.find(m => m.kind === 'question').options[0].action, 'upgrade_to_full');

  const upgraded = await engine.resume({ kind: 'option', text: '升级为完整工作流', action: 'upgrade_to_full' });
  assert.equal(upgraded.mode, 'full', '显式 action 应切换为 full');
  assert.equal(upgraded.phase, 'clarify', '显式 action 应进入 clarify');
  assert.equal(upgraded.status, 'paused', '澄清相位只输出文字后应暂停等用户');
  assert.ok(upgraded.messages.some(m => m.role === 'user' && m.text === '升级为完整工作流'), 'UI 对话流应保留用户点选文本');
  assert.ok(upgraded.messages.some(m => m.kind === 'phase_banner' && String(m.text).includes('已升级为完整工作流')));
  assert.ok(calls[1].messages.some(m => m.role === 'user' && String(m.content).includes('用户已选择升级为完整工作流')), '模型私有指令应说明升级动作');
  assert.ok(calls[1].specs.some(s => s.function.name === 'submit_phase_review'), '升级后应使用澄清相位工具集');
});

// =====================================================================
// 单元：PHASE_POLICY / resolvePhasePolicy 结构自检。
// =====================================================================
test('resolvePhasePolicy 保持 Phase 枚举不变，lite 的 execute 叠加 askUserEnabled 并关闭 drift', () => {
  // 基础策略：clarify/design 关写工具开提问，execute 开写工具关提问。
  assert.equal(PHASE_POLICY.clarify.writeToolsEnabled, false);
  assert.equal(PHASE_POLICY.clarify.phaseReviewEnabled, true);
  assert.equal(PHASE_POLICY.tasks.phaseReviewEnabled, true);
  assert.equal(PHASE_POLICY.tasks.askUserEnabled, true);
  assert.equal(PHASE_POLICY.execute.askUserEnabled, false);
  assert.equal(PHASE_POLICY.execute.phaseReviewEnabled, false);
  // lite 的 execute 叠加 askUserEnabled=true、关闭 drift（闲聊/问答文字回答完即止），写工具保持开。
  const lite = resolvePhasePolicy('execute', 'lite');
  assert.equal(lite.askUserEnabled, true);
  assert.equal(lite.phaseReviewEnabled, false);
  assert.equal(lite.writeToolsEnabled, true);
  assert.equal(lite.driftEnabled, false);
  // full 的 execute 也要能提问（缺信息暂停），并保持 drift 开。
  assert.equal(resolvePhasePolicy('execute', 'full').askUserEnabled, true);
  assert.equal(resolvePhasePolicy('execute', 'full').driftEnabled, true);
  assert.equal(lite.requireDraftChange, true);
  assert.equal(resolvePhasePolicy('execute', 'full').requireDraftChange, true);
  // 相位枚举不变。
  assert.deepEqual(PHASE_ORDER, ['clarify', 'design', 'tasks', 'execute']);
});

test('updateArtifact 可改验收条目；批准任务后 execute 按条打勾', async () => {
  const engine = stateEngine();
  engine.loadWorkspace({
    id: 'ws_spec',
    mode: 'full',
    phase: 'clarify',
    status: 'paused',
    artifacts: {
      requirements: {
        kind: 'requirements',
        content: 'REQ-1 好感可见',
        revision: 1,
        approved: false,
        items: [{ id: 'REQ-1', title: '好感可见', acceptance: ['有字段'] }],
      },
    },
    gates: { requirements: 'pending' },
  });
  engine.updateArtifact('clarify', {
    items: [{ id: 'REQ-1', title: '好感变化写进面板', acceptance: ['橱窗显示当前值'] }],
  });
  assert.equal(engine.getState().artifacts.requirements.items[0].title, '好感变化写进面板');

  engine.loadWorkspace({
    id: 'ws_tasks',
    mode: 'full',
    phase: 'tasks',
    status: 'paused',
    artifacts: {
      tasks: {
        kind: 'tasks',
        content: '1. inspect_scheme\n2. validate',
        revision: 1,
        approved: false,
        items: [
          { id: 'T1', title: 'inspect_scheme 读现状', tool: 'inspect_scheme', status: 'pending' },
          { id: 'T2', title: 'validate 自检', tool: 'validate', status: 'pending' },
        ],
      },
    },
    gates: { tasks: 'pending' },
  });
  const after = engine.approveArtifact(undefined, { userInitiated: true });
  assert.equal(after.phase, 'execute');
  assert.equal(after.artifacts.tasks.items[0].status, 'pending');

  const tk = createToolset(baseScheme(), {
    validateScheme,
    phasePolicy: resolvePhasePolicy('execute', 'full'),
    getTaskBoard: () => engine.getState().artifacts.tasks.items,
    updateTask: (id, status) => {
      const items = engine.getState().artifacts.tasks.items;
      const next = items.map((item) => (item.id === id ? { ...item, status } : item));
      engine.updateArtifact('tasks', { items: next });
      return next;
    },
  });
  const blocked = tk.execute({ name: 'set_meta', args: { name: '不该直接写' } });
  assert.equal(blocked.reasonCode, 'task_not_started');
  const started = tk.execute({ name: 'start_task', args: {} });
  assert.equal(started.structured.taskId, 'T1');
  assert.equal(started.structured.status, 'in_progress');
  const wrote = tk.execute({ name: 'set_meta', args: { name: '测试方案-改' } });
  assert.equal(wrote.isError, false);
  tk.execute({ name: 'complete_task', args: { id: 'T1' } });
  tk.execute({ name: 'start_task', args: {} });
  tk.execute({ name: 'complete_task', args: { id: 'T2' } });
  const done = tk.execute({ name: 'finish', args: { summary: '已写入草稿：方案名已改；待用户确认应用' } });
  assert.equal(done.isError, false, done.structured && done.structured.error);
});
