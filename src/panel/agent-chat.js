// panel/agent-chat.js —— 配置助手对话框（config-assistant-workflow 任务 15：多相位工作流接线）。
//
// 职责：把工作流引擎（workflow.js）、spec 工作区存储（workspace-store.js）、对话流 reducer
// （conversation-stream.js）与请求路由器（mode-router.js）接进配置助手 UI。渲染逻辑（纯部分）
// 抽到 agent-view.js，本文件只负责引擎编排 + DOM 事件绑定 + 忙碌态 + 渲染调度。
//
// 相较旧版的关键变化（修历史吞没、上人在环工作流）：
//  - 对话流不再用可变单字段 botMsg.text 逐轮覆盖：改由引擎内部的 conversation-stream reducer 追加
//    式记录（assistant_text → 追加 narration；finish → 追加 summary），渲染遍历 messages 按 seq
//    拼接（需求 1.1/1.2/1.4）。
//  - send 走引擎 startRequest（内部 classifyRequest 判 lite/full，模式判定结果经相位横幅可见，需求 2.6）；
//    同一会话后续消息走 continueRequest，保留草稿；暂停态下的 send 与提问卡片应答走 engine.resume（需求 7.1/14.5/14.6）。
//  - 相位闸门控制（批准 / 要求修改 / 退回）接 engine.approveArtifact / requestRevision / backToPhase
//    （需求 3.6/4.5/5.3/7.3）；批准后自动跑下一相位产出其产物（需求 4.1/5.1）。
//  - 执行相位 diff 确认接 engine.applyDraft / discardDraft（确认后才落地，需求 6.3/6.5）。
//  - 面板重开时从注入的 IndexedDB 存储恢复上次工作区（需求 8.4）。
//
// 与环境的接缝（全部注入，便于测试 & 避免与 render.js 循环依赖）：
//   deps.getCore() / esc / SCRIPT_ID / toast
//   deps.getScheme / applySchemeObject / getApiPool / buildCustomApiFromProfile / saveConfig
//   deps.validateScheme / createToolset / runAgentLoop / buildSystemPrompt / createLlm / buildTextProtocolPrompt
//   deps.normalizeOutputModule / getAcuDb / persistAcuDb / onApplied
//   （可选）deps.createWorkspaceStore / deps.indexedDB —— 覆盖存储（测试注入内存 shim）

import { computeDiff } from './scheme-diff.js';
import { createWorkflowEngine } from '../agent/workflow.js';
import { createWorkspaceStore } from '../store/workspace-store.js';
import { classifyRequest } from '../agent/mode-router.js';
import { reduceEvent, initialStreamState } from './conversation-stream.js';
import {
  streamHtml,
  canShowPhaseControls,
  phaseControlsHtml,
  taskBoardHtml,
  collectSpecEdits,
  diffCardHtml,
  resumeFromOption,
  resumeFromFree,
  AGENT_AVATAR as TETO_AVATAR,
  AGENT_NAME as TETO_NAME,
} from './agent-view.js';

const ICONS = {
  send: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M5 12h14M13 6l6 6-6 6" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  stop: '<svg width="14" height="14" viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>',
  newChat: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  history: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  trash: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none"><path d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  close: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M6 18L18 6M6 6l12 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  debug: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M8 3h8M12 3v4m-5 4h10M6 11a6 6 0 0112 0v3a6 6 0 01-12 0v-3zM3 13h3m12 0h3M4 8l2 1m14-1l-2 1M4 18l2-1m14 1l-2-1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

const PHASE_ORDER = ['clarify', 'design', 'tasks', 'execute'];

const SAMPLE_CHIPS = [
  { icon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M12 20.5l-1.45-1.32C5.4 14.5 2 11.4 2 7.6 2 5.1 3.98 3.1 6.5 3.1c1.54 0 3.04.74 4 1.9.96-1.16 2.46-1.9 4-1.9C21.02 3.1 23 5.1 23 7.6c0 3.8-3.4 6.9-8.55 11.58L12 20.5z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>', text: '每轮追踪 NPC 好感度，显示在侧边面板' },
  { icon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M14.5 4l5 0 0 5M19 4l-9 9M8 8H5a1 1 0 00-1 1v10a1 1 0 001 1h10a1 1 0 001-1v-3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>', text: '战斗时自动生成回合提示' },
  { icon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="1.7"/><path d="M20 20l-3.2-3.2M8 11l2 2 3.5-3.5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>', text: '看看我现在的配置有没有问题' },
];

export function createAgentChat(deps) {
  const { getCore, esc, SCRIPT_ID } = deps;
  const toast = deps.toast || (() => {});

  let mounted = false;
  let busy = false;
  let engine = null;        // 当前会话的工作流引擎
  let store = null;         // spec 工作区存储（懒建，单例）
  let draft = null;         // 当前会话草稿方案（写工具就地修改，与引擎共享引用）
  let sessionBase = null;   // 会话起点方案快照（diff 基准）
  let sessionBaseDb = null; // 会话起点 Tier 2 库快照（diff 基准）
  let lastToolset = null;   // 最近一次构建的工具集（含 draftDb，供落盘 Tier 2 表定义）
  let renderFrame = 0;      // 合并高频事件渲染
  let restoreAttempted = false; // 面板恢复只在首次进入尝试一次
  let historyOpen = false;  // 历史对话面板是否打开
  let historyList = [];     // 缓存的历史对话列表
  let currentWorkspaceId = null; // 当前加载的工作区 ID
  let lastLlmRequest = null; // 最近一次发送给模型的 payload（调试用）
  let lastRunFailed = false; // 最近一次相位运行是否失败（LLM 报错/空回复）

  function root() { const r = getCore(); return r.$(`#${SCRIPT_ID}-panel`)[0]; }
  function streamEl() { const r = root(); return r && r.querySelector('[data-role="agStream"]'); }
  function inputEl() { const r = root(); return r && r.querySelector('[data-role="agInput"]'); }
  function historyEl() { const r = root(); return r && r.querySelector('[data-role="agHistory"]'); }

  // ---- 页签骨架（插入 render.js 的 section 容器）----
  function sectionHtml() {
    return `
<section class="panel-sec" data-panel="agent">
  <div class="ag-wrap">
    <div class="ag-head">
      <div class="ag-head-id">
        <div class="ag-head-avatar">
          <img src="${TETO_AVATAR}" alt="${TETO_NAME}" onerror="this.style.display='none';this.parentNode.classList.add('noimg');">
        </div>
        <div class="ag-head-txt">
          <h1><span class="ag-head-name">${TETO_NAME}</span> <span class="ag-head-badge">配置助手</span></h1>
          <p>向盟约宣誓——你的构想，由我来化为现实。</p>
        </div>
      </div>
      <div class="ag-head-tools">
        <button class="ag-icon-btn" data-act="agNewChat" title="新建对话">${ICONS.newChat}</button>
        <button class="ag-icon-btn" data-act="agToggleHistory" title="历史记录">${ICONS.history}</button>
        <button class="ag-icon-btn" data-act="agViewPrompt" title="查看最终提示词（调试）">${ICONS.debug}</button>
        <label class="ag-toggle" title="弱模型/反代不支持函数调用时打开"><input type="checkbox" data-role="agCompat"><span>兼容模式</span></label>
        <label class="ag-model" title="选择执行配置的模型">模型 <select data-role="agModel"></select></label>
      </div>
    </div>
    <div class="ag-history" data-role="agHistory"></div>
    <div class="ag-stream" data-role="agStream"></div>
    <div class="ag-input-wrap">
      <div class="ag-input" data-role="agInputBox">
        <textarea rows="1" data-role="agInput" placeholder="直接说你想要的效果，比如「战斗时显示回合提示」…"></textarea>
        <button class="ag-send" data-role="agSendBtn" data-act="agSend" title="发送">${ICONS.send}</button>
      </div>
      <div class="ag-hint">改动都先落在草稿里，你点确认才会真正生效</div>
      <label class="ag-steer"><span>固定要求</span><textarea data-role="agSteering" rows="2" placeholder="给配置助手的短规则，例如：不要改正则；世界书只用主书…"></textarea></label>
    </div>
  </div>
  <div class="ag-prompt-overlay" data-role="agPromptOverlay" style="display:none;"></div>
</section>`;
  }

  function emptyHtml() {
    const chips = SAMPLE_CHIPS.map(c => `<button class="ag-chip" data-act="agChip" data-text="${esc(c.text)}"><span class="ag-chip-ico">${c.icon}</span><span class="ag-chip-tx">${esc(c.text)}</span></button>`).join('');
    return `<div class="ag-empty">
      <div class="ag-orb ag-orb-teto">
        <img src="${TETO_AVATAR}" alt="${TETO_NAME}" onerror="this.style.display='none';this.parentNode.classList.add('noimg');">
      </div>
      <h2>呀哈啦～我是特图！</h2>
      <p>准备好创造新的世界了吗？告诉我你想要的效果，由我来为你编写“游戏规则”。<br>不知道第一步该下在哪？试试这几个：</p>
      <div class="ag-chips">${chips}</div>
    </div>`;
  }

  // ---- 存储 / 引擎 / llm 装配 ----
  function ensureStore() {
    if (store) return store;
    const make = typeof deps.createWorkspaceStore === 'function' ? deps.createWorkspaceStore : createWorkspaceStore;
    store = make({ scriptId: SCRIPT_ID, indexedDB: deps.indexedDB });
    return store;
  }

  // 依当前 DOM（模型选择 + 兼容模式勾选）实时构建 llm 适配器；每次运行前解析，支持中途改模型 / 切兼容。
  function makeLlm() {
    const r = root();
    const pool = (deps.getApiPool() || []).filter(p => p.enabled !== false);
    const modelSel = r && r.querySelector('[data-role="agModel"]');
    const apiId = modelSel && modelSel.value;
    const profile = pool.find(p => p.id === apiId) || pool[0] || {};
    const compat = !!(r && r.querySelector('[data-role="agCompat"]') && r.querySelector('[data-role="agCompat"]').checked);
    return deps.createLlm(profile, {
      generateRaw: getCore().win.generateRaw || (typeof generateRaw !== 'undefined' ? generateRaw : undefined),
      buildCustomApi: deps.buildCustomApiFromProfile,
      scriptId: SCRIPT_ID,
      textProtocol: compat,
      buildTextProtocolPrompt: deps.buildTextProtocolPrompt,
      onRequest: (payload) => { lastLlmRequest = payload; },
    });
  }

  // 包裹注入的 createToolset：捕获工具集（供 apply 落盘 draftDb），并注入 Tier 2 库快照 initialDb。
  function currentDraftDb() {
    if (lastToolset && lastToolset.draftDb) return lastToolset.draftDb;
    const state = engine && engine.getState();
    return (state && state.draftDb) || null;
  }

  function wrappedCreateToolset(d, opts) {
    const incomingDb = opts && opts.initialDb;
    const tk = deps.createToolset(d, {
      ...opts,
      initialDb: incomingDb != null
        ? incomingDb
        : (typeof deps.getAcuDb === 'function' ? deps.getAcuDb() : undefined),
      changeBaselineDraft: sessionBase,
      changeBaselineDb: sessionBaseDb,
      listSchemes: deps.listSchemes,
      duplicateScheme: deps.duplicateScheme,
      previewSelectEjs: deps.previewSelectEjs,
      onSchemeDuplicated: (result) => {
        if (engine && typeof engine.markBackup === 'function') engine.markBackup(result);
      },
    });
    lastToolset = tk;
    return tk;
  }

  function ensureSessionBackup() {
    const state = engine && engine.getState();
    if (state && state.backupSchemeId) {
      return { id: state.backupSchemeId, name: state.backupSchemeName || '' };
    }
    if (typeof deps.duplicateScheme !== 'function' || !sessionBase) return null;
    const result = deps.duplicateScheme(sessionBase.id, { scheme: sessionBase });
    if (result && engine && typeof engine.markBackup === 'function') engine.markBackup(result);
    return result;
  }

  // 草稿落地为生效方案（引擎 applyDraft 确认后回调）。落地前先把会话起点方案写入列表，避免覆盖不可回退。
  function doApplyScheme(landed) {
    try { ensureSessionBackup(); } catch (_) { /* 备份失败不阻断落地，仍覆盖当前方案 */ }
    deps.applySchemeObject(landed, { keepId: true });
    if (typeof deps.saveConfig === 'function') deps.saveConfig();
    const db = currentDraftDb();
    if (db && typeof deps.persistAcuDb === 'function') {
      try { Promise.resolve(deps.persistAcuDb(db)).catch(() => {}); } catch (_) {}
    }
    if (typeof deps.onApplied === 'function') deps.onApplied();
  }

  // 新建会话引擎：草稿 / 基准 = 当前方案深拷贝；副作用全部注入。
  function buildEngine() {
    draft = clone(deps.getScheme());
    sessionBase = clone(deps.getScheme());
    sessionBaseDb = typeof deps.getAcuDb === 'function' ? clone(deps.getAcuDb()) : null;
    lastToolset = null;
    const pool = (deps.getApiPool() || []).filter(p => p.enabled !== false);
    engine = createWorkflowEngine({
      runAgentLoop: deps.runAgentLoop,
      createToolset: wrappedCreateToolset,
      buildSystemPrompt: deps.buildSystemPrompt,
      buildTailPrompt: deps.buildTailPrompt,
      classifyRequest,
      reduceEvent,
      initialStreamState,
      validateScheme: deps.validateScheme,
      draft,
      initialDb: sessionBaseDb,
      listSchemes: deps.listSchemes,
      duplicateScheme: deps.duplicateScheme,
      getAgentSteering: () => {
        const el = root() && root().querySelector('[data-role="agSteering"]');
        if (el) return String(el.value || '');
        return typeof deps.getAgentSteering === 'function' ? deps.getAgentSteering() : '';
      },
      apiProfiles: pool.map(p => ({ id: p.id, name: p.name })),
      normalizeOutputModule: deps.normalizeOutputModule,
      store: ensureStore(),
      schemeId: draft && draft.id,
      maxRounds: 14,
      // 运行前实时解析当前模型 / 兼容模式，避免在引擎创建期就固化选择。
      llm: (messages, specs, opts) => makeLlm()(messages, specs, opts),
      applyScheme: (landed) => doApplyScheme(landed),
      onEvent: (ev) => {
        // 捕获运行失败（LLM 报错）；有助手文字产出则清除失败标记。
        if (ev && ev.type === 'run_error') lastRunFailed = true;
        else if (ev && ev.type === 'assistant_text') lastRunFailed = false;
        render();
      },
    });
    return engine;
  }

  // ---- 渲染 ----
  function renderModelSelect() {
    const r = root(); if (!r) return;
    const sel = r.querySelector('[data-role="agModel"]');
    if (!sel) return;
    const pool = (deps.getApiPool() || []).filter(p => p.enabled !== false);
    sel.innerHTML = pool.map(p => `<option value="${esc(p.id)}">${esc(p.name)}${p.model ? '（' + esc(p.model) + '）' : ''}</option>`).join('')
      || '<option value="">未配置副 API</option>';
  }

  function syncCurrentWorkspaceId() {
    if (!engine) return;
    const state = engine.getState();
    if (state && state.id) currentWorkspaceId = state.id;
  }

  function requestFrame(fn) {
    const w = getCore().win || window;
    const raf = w && w.requestAnimationFrame;
    if (typeof raf === 'function') return raf.call(w, fn);
    const timer = (w && w.setTimeout) || setTimeout;
    return timer(fn, 16);
  }

  function busyRowHtml() {
    return '<div class="ag-msg bot"><div class="ag-busy"><span class="ag-spin"></span><span class="ag-lbl">正在处理…</span></div></div>';
  }

  // 是否展示执行相位 diff 确认卡：仅执行相位、非忙碌、有改动或已落地 / 放弃。
  function currentDiff() {
    return computeDiff(sessionBase, draft, deps.validateScheme, {
      beforeDb: sessionBaseDb,
      afterDb: currentDraftDb(),
    });
  }

  function shouldShowDiff(state) {
    if (!engine || !draft || busy) return false;
    if (!state || state.phase !== 'execute') return false;
    if (state.status === 'applied' || state.status === 'discarded') return true;
    const diff = currentDiff();
    return diff.lines.length > 0 || state.status === 'finished';
  }

  function hasPendingQuestion(state) {
    const msgs = Array.isArray(state && state.messages) ? state.messages : [];
    return msgs.some(m => m && m.kind === 'question' && m.answered !== true);
  }

  // 是否显示相位闸门面板：仅当本相位助手确实产出了内容（有可供批准的产物）、且最近一次运行未失败。
  // 失败 / 空回复（最后一条仍是 user 消息）时不显示，避免"没东西可批准却弹下一步"。
  function shouldShowPhaseControls(state) {
    return !!state && !lastRunFailed && !hasPendingQuestion(state) && canShowPhaseControls(state);
  }

  function renderNow() {
    const stream = streamEl(); if (!stream) return;
    const state = engine ? engine.getState() : null;
    const hasMessages = !!(state && state.messages && state.messages.length);
    if (!hasMessages && !busy) { stream.innerHTML = emptyHtml(); return; }

    let html = state ? streamHtml(state.messages, esc) : '';
    if (busy) html += busyRowHtml();
    if (lastRunFailed && !busy) {
      html += `<div class="ag-msg bot"><div class="ag-run-error">回复失败了，请重试或换个模型。</div></div>`;
    }
    if (state && !busy) {
      if (shouldShowPhaseControls(state)) html += phaseControlsHtml(state, esc);
      html += taskBoardHtml(state, esc);
      if (shouldShowDiff(state)) {
        const diff = currentDiff();
        html += diffCardHtml(diff, { applied: state.status === 'applied', discarded: state.status === 'discarded' }, esc);
      }
    }
    stream.innerHTML = html;
    stream.scrollTop = stream.scrollHeight;
  }

  function render() {
    if (renderFrame) return;
    renderFrame = requestFrame(() => { renderFrame = 0; renderNow(); });
  }

  // ---- 运行一次配置会话 ----
  function send(text) {
    text = String(text || '').trim();
    if (!text || busy) return false;
    const pool = (deps.getApiPool() || []).filter(p => p.enabled !== false);
    if (!pool.length) { toast('请先在「副API配置」里配置并启用一个 API'); return false; }
    runSend(text);
    return true;
  }

  function shouldStartNewSession(state) {
    if (!engine || !state) return true;
    if (state.status === 'applied' || state.status === 'discarded') return true;
    const hasMessages = !!(state.messages && state.messages.length);
    return !hasMessages;
  }

  async function runSend(text) {
    const state = engine && engine.getState();
    const paused = !!(state && state.status === 'paused');
    busy = true; setBusy(true); lastRunFailed = false; render();
    try {
      if (paused) {
        // 暂停态：把自由输入作为应答回灌并续跑（需求 7.1 / 14.6）。
        await engine.resume(resumeFromFree(text));
        syncCurrentWorkspaceId();
      } else if (shouldStartNewSession(state)) {
        // 新一轮顶层请求：新建会话引擎，判定 lite/full 并进入相应相位（需求 2.1/2.6）。
        buildEngine();
        await engine.startRequest(text);
        syncCurrentWorkspaceId();
      } else {
        // 同一会话续跑：保留草稿与相位产物（finish 后补改、full 中途只说话都走这里）。
        await engine.continueRequest(text);
        syncCurrentWorkspaceId();
      }
    } catch (e) {
      toast('出错了：' + (e && e.message || e));
    } finally {
      busy = false; setBusy(false); render();
    }
  }

  // 提问卡片 / 相位闸门通用续跑：把 reply 回灌并跑当前相位。
  async function resumeReply(reply) {
    if (!engine || busy) return;
    busy = true; setBusy(true); lastRunFailed = false; render();
    try {
      await engine.resume(reply);
      syncCurrentWorkspaceId();
    } catch (e) {
      toast('出错了：' + (e && e.message || e));
    } finally {
      busy = false; setBusy(false); render();
    }
  }

  // ---- 相位闸门操作 ----
  function phaseKickPrompt(phase) {
    if (phase === 'design') return '需求已确认，请产出设计方案。';
    if (phase === 'tasks') return '设计已确认，请把方案拆解为任务清单。';
    if (phase === 'execute') return '任务清单已确认，请 start_task 下一项未完成任务并按清单落地。缺信息先 ask_user。';
    return '请继续。';
  }

  // 批准当前相位产物 → 推进下一相位；进入新相位后自动跑一轮产出其产物（需求 3.6/4.1/5.1）。
  async function onApprove() {
    if (!engine || busy) return;
    const edits = collectSpecEdits(streamEl());
    if (edits && typeof engine.updateArtifact === 'function') engine.updateArtifact(undefined, edits);
    const before = engine.getState().phase;
    engine.approveArtifact(undefined, { userInitiated: true });
    const after = engine.getState().phase;
    render();
    if (after !== before) {
      await resumeReply(resumeFromFree(phaseKickPrompt(after)));
    }
  }

  // 要求修改：递增修订、保持未批准、停留本相位；提示用户在输入框补充意见后发送（需求 3.7/4.6/5.4）。
  function onRevise() {
    if (!engine || busy) return;
    const phase = engine.getState().phase;
    engine.requestRevision(phase);
    render();
    toast('请在下方输入框写下修改意见并发送，我会据此修订');
    const ta = inputEl(); if (ta) ta.focus();
  }

  // 退回上一相位（需求 7.3/7.4）。
  function onBack() {
    if (!engine || busy) return;
    const phase = engine.getState().phase;
    const idx = PHASE_ORDER.indexOf(phase);
    if (idx <= 0) return;
    engine.backToPhase(PHASE_ORDER[idx - 1]);
    render();
  }

  // ---- 应用 / 放弃草稿（执行相位 diff 确认，需求 6.3/6.5）----
  function apply() {
    if (!engine || !draft) return;
    if (!deps.validateScheme(draft).ok) { toast('草稿还有错误，无法应用'); return; }
    try {
      engine.applyDraft('已应用改动到方案。');
      const after = engine.getState();
      const backupName = after && after.backupSchemeName;
      toast(backupName ? `已应用到方案（已备份「${backupName}」）` : '已应用到方案');
      render();
    } catch (e) { toast('应用失败：' + (e && e.message || e)); }
  }

  function discard() {
    if (!engine) return;
    engine.discardDraft();
    render();
    toast('已放弃草稿');
  }

  function setBusy(b) {
    const r = root(); if (!r) return;
    const box = r.querySelector('[data-role="agInputBox"]');
    const sendBtn = r.querySelector('[data-role="agSendBtn"]');
    if (box) box.classList.toggle('busy', b);
    if (sendBtn) {
      sendBtn.innerHTML = b ? ICONS.stop : ICONS.send;
      sendBtn.classList.toggle('ag-stop', b);
      sendBtn.classList.toggle('ag-send', !b);
      sendBtn.setAttribute('data-act', b ? 'agStop' : 'agSend');
    }
  }

  // ---- 面板恢复（需求 8.4）：从存储读回当前方案的可续工作区 ----
  async function restoreWorkspace() {
    try {
      const s = ensureStore();
      const list = await s.list();
      if (!Array.isArray(list) || !list.length) return;
      const curId = (deps.getScheme() || {}).id;
      const candidates = list.filter(w =>
        (w.status === 'paused' || w.status === 'active' || w.status === 'finished') && (!curId || w.schemeId === curId));
      if (!candidates.length) return;
      candidates.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      const full = await s.load(candidates[0].id);
      if (!full || engine) return; // 期间用户已开新会话则放弃恢复
      currentWorkspaceId = full.id;
      buildEngine();
      engine.loadWorkspace(full);
      render();
    } catch (_) { /* 恢复失败静默降级为空白（需求 8.6 语义） */ }
  }

  // ---- 对话管理 ----
  // 新建空白对话
  function startNewChat() {
    if (busy) return;
    if (engine) { try { engine.abort(); } catch (_) {} }
    engine = null;
    draft = null;
    sessionBase = null;
    lastToolset = null;
    currentWorkspaceId = null;
    historyOpen = false;
    render();
    renderHistory();
    toast('已开启新对话');
  }

  // 加载历史对话
  async function loadHistoryChat(workspaceId) {
    if (busy || !workspaceId) return;
    try {
      const s = ensureStore();
      const full = await s.load(workspaceId);
      if (!full) { toast('对话不存在或已被删除'); return; }
      if (engine) { try { engine.abort(); } catch (_) {} }
      currentWorkspaceId = full.id;
      buildEngine();
      engine.loadWorkspace(full);
      historyOpen = false;
      render();
      renderHistory();
      toast('已加载历史对话');
    } catch (e) {
      toast('加载失败：' + (e && e.message || e));
    }
  }

  // 删除历史对话
  async function deleteHistoryChat(workspaceId) {
    if (!workspaceId) return;
    try {
      const s = ensureStore();
      await s.remove(workspaceId);
      // 如果删的是当前对话，清空当前状态
      if (currentWorkspaceId === workspaceId) {
        engine = null;
        draft = null;
        sessionBase = null;
        lastToolset = null;
        currentWorkspaceId = null;
        render();
      }
      await refreshHistoryList();
      renderHistory();
      toast('已删除');
    } catch (e) {
      toast('删除失败：' + (e && e.message || e));
    }
  }

  // 刷新历史列表缓存
  async function refreshHistoryList() {
    try {
      const s = ensureStore();
      const list = await s.list();
      historyList = Array.isArray(list) ? list.slice() : [];
      historyList.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    } catch (_) {
      historyList = [];
    }
  }

  // 切换历史面板显示
  async function toggleHistory() {
    historyOpen = !historyOpen;
    if (historyOpen) {
      await refreshHistoryList();
    }
    renderHistory();
  }

  // 渲染历史面板
  function renderHistory() {
    const el = historyEl();
    if (!el) return;
    if (!historyOpen) {
      el.innerHTML = '';
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    if (!historyList.length) {
      el.innerHTML = `<div class="ag-history-empty">暂无历史对话</div>`;
      return;
    }
    const items = historyList.map(w => {
      const date = w.updatedAt ? new Date(w.updatedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
      const statusLabel = w.status === 'applied' ? '✓ 已应用' : w.status === 'discarded' ? '✗ 已放弃' : w.status === 'paused' ? '⏸ 暂停' : w.status === 'finished' ? '待确认' : '';
      const preview = (w.messages && w.messages[0] && w.messages[0].text) || '（空对话）';
      const previewShort = preview.length > 30 ? preview.slice(0, 30) + '…' : preview;
      const isCurrent = currentWorkspaceId === w.id;
      return `<div class="ag-history-item${isCurrent ? ' current' : ''}" data-wsid="${esc(w.id)}">
        <div class="ag-history-main" data-act="agLoadHistory" data-wsid="${esc(w.id)}">
          <div class="ag-history-preview">${esc(previewShort)}</div>
          <div class="ag-history-meta"><span class="ag-history-date">${esc(date)}</span>${statusLabel ? `<span class="ag-history-status">${esc(statusLabel)}</span>` : ''}</div>
        </div>
        <button class="ag-history-del" data-act="agDeleteHistory" data-wsid="${esc(w.id)}" title="删除">${ICONS.trash}</button>
      </div>`;
    }).join('');
    el.innerHTML = `<div class="ag-history-head"><span>历史对话</span><button class="ag-history-close" data-act="agToggleHistory">${ICONS.close}</button></div><div class="ag-history-list">${items}</div>`;
  }

  // ---- 查看最终提示词（调试）----
  function promptOverlayEl() { const r = root(); return r && r.querySelector('[data-role="agPromptOverlay"]'); }

  function viewPrompt() {
    const el = promptOverlayEl();
    if (!el) return;
    if (!lastLlmRequest) {
      toast('还没有发送过请求，先发一条消息再查看');
      return;
    }
    el.innerHTML = promptOverlayHtml(lastLlmRequest);
    el.style.display = 'flex';
  }

  function closePrompt() {
    const el = promptOverlayEl();
    if (!el) return;
    el.style.display = 'none';
    el.innerHTML = '';
  }

  // 把 payload 渲染成可读的提示词结构（角色分块 + 工具清单）。
  function promptOverlayHtml(payload) {
    const prompts = Array.isArray(payload.ordered_prompts) ? payload.ordered_prompts : [];
    const roleLabel = { system: 'SYSTEM', user: 'USER', assistant: 'ASSISTANT', tool: 'TOOL' };
    const blocks = prompts.map((p, i) => {
      const role = p.role || 'user';
      const label = roleLabel[role] || role.toUpperCase();
      const content = p.content == null ? '' : String(p.content);
      const body = content.trim() ? esc(content) : '<span class="ag-pp-empty">（空内容）</span>';
      return `<div class="ag-pp-block ${esc(role)}">
        <div class="ag-pp-role">#${i + 1} ${esc(label)} <span class="ag-pp-len">${content.length} 字</span></div>
        <pre class="ag-pp-content">${body}</pre>
      </div>`;
    }).join('');

    // 工具清单（原生 tools 轨道时有；兼容模式为 null，工具说明已在 system 段里）
    let toolsBlock = '';
    if (Array.isArray(payload.tools) && payload.tools.length) {
      const toolNames = payload.tools.map(t => (t.function && t.function.name) || '?').join('、');
      toolsBlock = `<div class="ag-pp-block tools">
        <div class="ag-pp-role">TOOLS（${payload.tools.length} 个，原生函数调用轨道）</div>
        <pre class="ag-pp-content">${esc(toolNames)}\n\n${esc(JSON.stringify(payload.tools, null, 2))}</pre>
      </div>`;
    }

    const meta = [
      `模型：${payload.model || '(未知)'}`,
      `轨道：${payload.textProtocol ? '兼容模式（文本协议）' : '原生函数调用'}`,
      `消息段：${prompts.length}`,
      payload.tools ? `工具：${payload.tools.length}` : '工具：内联在文本协议里',
    ].join(' · ');

    return `<div class="ag-pp-panel">
      <div class="ag-pp-head">
        <div>
          <div class="ag-pp-title">最终发送的提示词</div>
          <div class="ag-pp-meta">${esc(meta)}</div>
        </div>
        <div class="ag-pp-actions">
          <button class="btn sm" data-act="agCopyPrompt">复制全部</button>
          <button class="ag-icon-btn" data-act="agClosePrompt" title="关闭">${ICONS.close}</button>
        </div>
      </div>
      <div class="ag-pp-body">${blocks}${toolsBlock}</div>
    </div>`;
  }

  // 复制提示词全文（角色分块拼接）到剪贴板。
  function copyPrompt() {
    if (!lastLlmRequest) return;
    const prompts = Array.isArray(lastLlmRequest.ordered_prompts) ? lastLlmRequest.ordered_prompts : [];
    const text = prompts.map(p => `===== ${(p.role || 'user').toUpperCase()} =====\n${p.content || ''}`).join('\n\n');
    const w = getCore().win || window;
    const nav = (w && w.navigator) || (typeof navigator !== 'undefined' ? navigator : null);
    if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
      nav.clipboard.writeText(text).then(() => toast('已复制到剪贴板')).catch(() => toast('复制失败'));
    } else {
      toast('当前环境不支持剪贴板');
    }
  }

  // ---- 事件（由 render.js 的委托转发，或自绑）----
  function handleAct(act, el) {
    switch (act) {
      case 'agSend': {
        const ta = inputEl();
        if (ta) {
          const value = ta.value;
          const started = send(value);
          if (started) { ta.value = ''; autoGrow(ta); }
        }
        return true;
      }
      case 'agStop': if (engine) { try { engine.abort(); } catch (_) {} } return true;
      case 'agChip': { const t = el.getAttribute('data-text'); send(t); return true; }
      case 'agApprove': onApprove(); return true;
      case 'agRevise': onRevise(); return true;
      case 'agBack': onBack(); return true;
      case 'agApply': apply(); return true;
      case 'agDiscard': discard(); return true;
      case 'agResumeOption': {
        const label = el.getAttribute('data-label') || '';
        const action = el.getAttribute('data-action') || '';
        resumeReply(resumeFromOption(label, action));
        return true;
      }
      case 'agResumeFree': {
        const card = el.closest('.ag-question');
        const input = card && card.querySelector('[data-role="agQInput"]');
        const text = input ? String(input.value || '').trim() : '';
        if (!text) { toast('请输入你的回答'); return true; }
        resumeReply(resumeFromFree(text));
        return true;
      }
      case 'agNewChat': startNewChat(); return true;
      case 'agToggleHistory': toggleHistory(); return true;
      case 'agViewPrompt': viewPrompt(); return true;
      case 'agClosePrompt': closePrompt(); return true;
      case 'agCopyPrompt': copyPrompt(); return true;
      case 'agLoadHistory': {
        const wsid = el.getAttribute('data-wsid');
        if (wsid) loadHistoryChat(wsid);
        return true;
      }
      case 'agDeleteHistory': {
        const wsid = el.getAttribute('data-wsid');
        if (wsid) deleteHistoryChat(wsid);
        return true;
      }
      default: return false;
    }
  }

  function autoGrow(ta) { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; }

  // 进入页签时调用。
  function onEnter() {
    if (!mounted) return;
    renderModelSelect();
    if (!engine && !restoreAttempted) {
      restoreAttempted = true;
      restoreWorkspace();
    }
    render();
    const steer = root() && root().querySelector('[data-role="agSteering"]');
    if (steer && !steer._agBound) {
      steer._agBound = true;
      if (typeof deps.getAgentSteering === 'function') steer.value = String(deps.getAgentSteering() || '');
      steer.addEventListener('change', () => {
        if (typeof deps.setAgentSteering === 'function') deps.setAgentSteering(steer.value);
      });
    }
    const ta = inputEl();
    if (ta && !ta._agBound) {
      ta._agBound = true;
      ta.addEventListener('input', () => autoGrow(ta));
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          const value = ta.value;
          const started = send(value);
          if (started) { ta.value = ''; autoGrow(ta); }
        }
      });
    }
  }

  function markMounted() { mounted = true; }

  function resetSession({ clearHistory = false } = {}) {
    if (engine) { try { engine.abort(); } catch (_) {} }
    busy = false;
    if (clearHistory) {
      engine = null;
      draft = null;
      sessionBase = null;
      lastToolset = null;
      currentWorkspaceId = null;
      historyOpen = false;
      historyList = [];
      restoreAttempted = false; // 允许在新方案下重新尝试恢复
    }
    setBusy(false);
    render();
    renderHistory();
  }

  return { sectionHtml, onEnter, handleAct, markMounted, renderModelSelect, resetSession };
}

function clone(x) {
  if (x === undefined) return undefined;
  try { return structuredClone(x); } catch (_) { return JSON.parse(JSON.stringify(x)); }
}
