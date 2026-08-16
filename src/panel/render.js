// 由 _split.mjs 自动从单文件 IIFE 拆出（零 dedent，原样保留）。
import { deepMerge, esc, structuredCloneSafe } from '../core/utils.js';
import { SCRIPT_ID, getCore } from '../core/env.js';
import { $panel, CONFIG, log, notify, rt, setConfig, setPanel, toast } from '../core/state.js';
import { ICON } from './icons.js';
import PANEL_CSS from './panel.css';
import { BLANK_SCHEME, DEFAULT_CONFIG, DEFAULT_FORMAT_FIX_CONFIG, DEFAULT_PLACEMENT_BY_TRIGGER, DEFAULT_REGEXES, DEFAULT_SHOWCASE_HTML, OUTPUT_PLACEMENTS, OUTPUT_SOURCES, OUTPUT_SOURCE_FIXED, OUTPUT_SOURCE_RENDER, PLACEMENTS_BY_TRIGGER, SCHEME_FIELDS, STAGE_PERSIST_KEY, TRIGGER_ASYNC, TRIGGER_PREFLIGHT, WAITER_BODY_MODULE_ID, WAITER_FORMAT_INTRO_DEFAULT, WAITER_TOOL_MODULE_ID, WAITER_WORLDBOOK_MODULE_ID } from '../config/defaults.js';
import { buildRecipe, buildStewardTools, applySchemeObject, buildCustomApiFromProfile, deleteCurrentScheme, duplicateScheme, exportScheme, genSchemeId, getApiPool, getApiProfileById, getCurrentPreset, getCurrentWorldbookProfile, getFieldTypeLabel, getDataViews, getDataWrites, getWorldbookBindings, getManagedUnits, getScheme, getSchemeTableDefinitions, getStewards, getUnitById, getUnitDeclaredFields, getUnitReturnFields, getUnits, getWorldbookProfiles, importScheme, isSelfDriven, isWorldbookProjectionEnabled, listSchemes, normalizeApiPoolConfig, normalizeApiProfile, normalizeOutputModule, normalizePlacement, normalizePreflightConfig, normalizePresetModules, normalizeReviewOutputs, normalizeDataViews, normalizeDataWrites, normalizeWorldbookBindings, normalizeSchemes, normalizeStewards, normalizeTrigger, normalizeUnit, normalizeUnitsConfig, normalizeWorldbookProfiles, projectSchemeToConfig, resolveOrders, saveConfig, selectAutoUnits, selectPreUnits, serializeConfig, setWorldbookProjectionEnabled, switchScheme, syncConfigToScheme } from '../config/scheme-config.js';
import { countEnabledWorldbookEntries, getEntryPrimaryKeys, getEntryStrategyType, getWorldbookEntryOrder, hasWorldbookUid, isWorldbookBookEnabled, isWorldbookEntryEnabled, listEnabledWorldbookNames, listWorldbooks, loadEntries, previewWorldbookSelectEjs, sortWorldbookEntries, toggleWorldbookUid } from '../worldbook/worldbook.js';
import { formatSelectCall } from '../worldbook/select-ejs.js';
import { getCharPrimaryBook } from '../store/worldbook-gateway.js';
import { createAgentChat } from './agent-chat.js';
import { FIELD_TYPE_OPTIONS, addChildAtFocus, applyFieldType, getFieldEditorUi, getNodeAtPath, parseFieldPath, parseUnitFieldsJson, removeFieldAtPath, renderUnitFieldTree, retreatFocusIfNeeded, sameDisplayedType, setFieldEditorFocus, setFieldEditorView, stringifyUnitFields } from './unit-field-editor.js';
import { validateScheme } from '../config/validate-scheme.js';
import { createToolset } from '../agent/tools.js';
import { runAgentLoop } from '../agent/loop.js';
import { buildSystemPrompt, buildTailPrompt, buildTextProtocolPrompt } from '../agent/prompt.js';
import { createLlm } from '../agent/llm.js';
import { DEBUG_EMPTY_TEXT, _eventOffs, buildAcuStageTag, buildOutputModulePreview, buildSharedContext, buildSpecialistRequest, buildSpecialistSchema, buildWaiterPromptPreviewData, cancelSyncTimer, cleanupStageVars, clearInjection, collector, completedLiveReviews, consumePreflightCandidate, createDispatchCollector, debugState, ensureDbLoaded, fetchModelList, findRegexCard, fixLatestMessageTags, generateRawWithLiveEvents, getAcuDb, setAcuDb, getAcuStageWindows, getActiveChatId, getCtxPath, getDbBookName, persistAcuDb, rollbackLastDbUpdate, hasDbUndo, getReadyAppendQueueLength, getReadyAppendSource, getRegexes, getReviewOutputs, getStContext, hasPendingAppendState, installAcuStageBridge, invalidate, isBuiltinRegex, liveReviewPatchVersions, liveReviewStateStore, markPreflightCandidate, newRegexCard, normalizePreflightMessageId, normalizeRegexCard, normalizeRole, nowDebugTime, outputConditionPass, parseOrders, parseStewardToolCalls, removeRegexes, renderOutputTemplate, runCalculator, runDebugWorker, runWithConcurrency, sanitizeBySchema, setDebugState, syncRegexes, syncWorldbookBindingKeys, teardownTavernGenerateHook, unmountAcuStageBridge, unmountFormatFixApi, uuid } from '../runtime/runtime.js';
import { buildPromptPresetEditorModel, promptPresetEditorHtml } from './prompt-preset-editor.js';
import { buildOutputEditorModel, outputSummary as outputEditorSummary, placementOptions as outputPlacementOptions } from './output-editor.js';
import { applyTableDefinitions } from '../store/database.js';
import { applyTableSchemaChange, createTableOperation, databaseColumnRowHtml, databaseEditorHtml, databasePersistenceInfo, deleteRowOperation, planTableSchemaChange, previewDbOutputWrite } from './database-editor.js';
import { executeDataView, serializeDataView } from '../data/view-engine.js';
import { dataViewVisualEditorHtml, mutateViewSections, readDataViewFromEditor } from './data-view-editor.js';
import { worldbookBindingCardHtml, readWorldbookBindingFromForm, syncWorldbookBindingFormUi } from './worldbook-binding-editor.js';
  // ==========================================================================
  // 4. 配置面板（注入酒馆主文档）
  // ==========================================================================
  const _cleanupRefs = { docEvents: [] };
  // $panel 已移至 core/state.js（live-binding，赋值走 setPanel）

  async function startAgentDisplayStream({ profile, userMessage, schemeName, signal, onText } = {}) {
    const generateRaw = getCore().win.generateRaw || (typeof globalThis !== 'undefined' ? globalThis.generateRaw : undefined);
    if (typeof generateRaw !== 'function' || typeof generateRawWithLiveEvents !== 'function') return '';
    const prompt = [
      '你是异步助手的配置助手。现在用户刚提出配置需求。',
      '请只输出给用户看的简短自然语言进度说明，1-3句，语气沉稳具体。',
      '你可以说明你将先检查现有方案、确认单元/输出/字段，再生成可确认的改动。',
      '不要输出工具调用、JSON、代码块、清单编号或配置内容。不要承诺已经完成。',
      `当前方案：${schemeName || '当前方案'}`,
      `用户需求：${String(userMessage || '').slice(0, 1200)}`,
    ].join('\n');
    const request = {
      generation_id: `${SCRIPT_ID}_cfg_display_${Date.now()}_${Math.random().toString(16).slice(2)}`,
      should_stream: true,
      should_silence: true,
      custom_api: buildCustomApiFromProfile(profile || {}),
      ordered_prompts: [{ role: 'user', content: prompt }],
    };
    if (signal && signal.aborted) return '';
    try {
      const text = await generateRawWithLiveEvents(request, {
        generateRaw,
        onStream: (t) => {
          if (!signal || !signal.aborted) onText && onText(t);
        },
      });
      if (signal && signal.aborted) return '';
      if (onText) onText(text);
      return text;
    } catch (_) {
      return '';
    }
  }

  // 配置助手对话框（阶段 4）：环境接缝全部注入，避免与本模块循环依赖。
  const agentChat = createAgentChat({
    getCore, esc, SCRIPT_ID,
    getScheme, applySchemeObject, listSchemes, duplicateScheme, getApiPool, buildCustomApiFromProfile, saveConfig,
    validateScheme, createToolset, runAgentLoop, buildSystemPrompt, buildTailPrompt, createLlm, buildTextProtocolPrompt,
    toast,
    // unit-field-store：agent 表定义 / 输出模块规整 / 库快照与落盘。
    normalizeOutputModule, getAcuDb, persistAcuDb,
    startDisplayStream: startAgentDisplayStream,
    previewSelectEjs: (profile, sample) => previewWorldbookSelectEjs(profile, sample),
    getAgentSteering: () => String(CONFIG.agentSteering || ''),
    setAgentSteering: (text) => {
      CONFIG.agentSteering = String(text || '').slice(0, 1600);
      try { saveConfig(); } catch (_) {}
    },
    onApplied: () => { renderAllPanel(); },
  });

  function injectStyles() {
    const { $ } = getCore();
    if ($(`#${SCRIPT_ID}-styles`).length) return;
    const css = PANEL_CSS.split('__SID__').join(SCRIPT_ID);
    $('head', getCore().win.document).append(`<style id="${SCRIPT_ID}-styles">${css}</style>`);
  }

  // ICON 已移至 panel/icons.js

  function cssEscape(s) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(String(s == null ? '' : s));
    return String(s == null ? '' : s).replace(/["\\]/g, '\\$&');
  }

  // toast 已移至 core/state.js

  async function copyTextToClipboard(text) {
    const value = String(text || '');
    if (!value) return false;
    try {
      const { win } = getCore();
      const nav = (win && win.navigator) || navigator;
      if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
        await nav.clipboard.writeText(value);
        return true;
      }
    } catch (_) {}
    try {
      const { win } = getCore();
      const doc = (win && win.document) || document;
      const ta = doc.createElement('textarea');
      ta.value = value;
      ta.setAttribute('readonly', 'readonly');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      doc.body.appendChild(ta);
      ta.select();
      const ok = doc.execCommand && doc.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (_) {
      return false;
    }
  }

  function debugJson(value) {
    if (value === null || value === undefined || value === '') return DEBUG_EMPTY_TEXT;
    try { return JSON.stringify(value, null, 2); }
    catch (_) { return String(value); }
  }

  function debugPre(text, extraClass = '') {
    const s = String(text == null || text === '' ? DEBUG_EMPTY_TEXT : text);
    return `<pre class="debug-pre ${extraClass} ${s === DEBUG_EMPTY_TEXT ? 'empty' : ''}">${esc(s)}</pre>`;
  }

  function debugKv(rows) {
    return `<div class="debug-kv">${rows.map(([k, v]) => `
      <div class="k">${esc(k)}</div><div class="v">${esc(v == null || v === '' ? DEBUG_EMPTY_TEXT : v)}</div>
    `).join('')}</div>`;
  }

  function debugFieldErrorsText(errors) {
    if (!Array.isArray(errors) || !errors.length) return '';
    return errors.map(item => {
      const loc = item && item.path ? ` → ${item.path}` : '';
      const msg = item && item.message && item.message !== item.code ? `：${item.message}` : '';
      return `${item && item.code || 'unknown'}${loc}${msg}`;
    }).join('\n');
  }

  function debugWorkerOptions(selected) {
    const units = getUnits();
    const cur = String(selected || '');
    if (!units.length) return '<option value="">（无单元）</option>';
    return units.map(u => {
      return `<option value="${esc(u.id)}" ${u.id === cur ? 'selected' : ''}>${esc(u.name || u.id)}${u.enabled === false ? '（未启用）' : ''}</option>`;
    }).join('');
  }

  function debugOutputModulesHtml(preview) {
    const modules = preview && Array.isArray(preview.modules)
      ? preview.modules
      : (preview && Array.isArray(preview.outputPreviews) ? preview.outputPreviews.flatMap(p => p.modules || []) : []);
    if (!modules.length) return debugPre('', '');
    return `<div class="debug-output-list">${modules.map(m => `
      <div class="debug-output-item">
        <div class="debug-output-head">
          <span class="debug-output-name">${esc(m.name || m.id || '输出模块')}</span>
          <span>${esc(m.passed ? '命中' : '未命中')} · ${esc(m.placement || '')}</span>
        </div>
        <div class="muted" style="margin-top:4px">条件：${esc(m.conditionMode || 'always')}${m.conditionField ? ' / ' + esc(m.conditionField) : ''}${m.conditionValue ? ' = ' + esc(m.conditionValue) : ''}</div>
        ${m.text ? `<div class="debug-output-text">${esc(m.text)}</div>` : '<div class="muted" style="margin-top:8px">无输出</div>'}
      </div>
    `).join('')}</div>`;
  }

  function debugCombinedOutputHtml(preview) {
    if (!preview) return debugPre('', '');
    return [
      preview.suffix ? `【追加到下轮用户输入】\n${preview.suffix}` : '',
      preview.assistantEnd ? `【追加到上一条助手正文末尾】\n${preview.assistantEnd}` : '',
      Array.isArray(preview.depthItems) && preview.depthItems.length
        ? `【按深度注入】\n${preview.depthItems.map(it => `[depth=${it.depth}, role=${it.role}]\n${it.content}`).join('\n\n')}`
        : '',
      Array.isArray(preview.preflightItems) && preview.preflightItems.length
        ? `【同步前置注入】\n${preview.preflightItems.map(it => `[depth=${it.depth}, role=${it.role}]\n${it.content}`).join('\n\n')}`
        : '',
      preview.livePanel ? `【楼层进度卡片】\n${preview.livePanel}` : '',
    ].filter(Boolean).join('\n\n') || '';
  }

  function renderDebugPanel() {
    const wrap = $panel && $panel.find('[data-role=debugPanel]')[0];
    if (!wrap) return;
    const review = debugState.lastReview || {};
    const append = debugState.lastAppend || {};
    const manual = debugState.manualRun || {};
    const preview = debugState.nextOutputPreview || {};
    const raw = review.raw || '';
    const liveReady = !!getReadyAppendSource();
    const liveQueueLength = getReadyAppendQueueLength();
    const selectedWorkerId = manual.workerId || (getUnits()[0] && getUnits()[0].id || '');
    const activateOutputs = CONFIG.debugActivateOutputs === true;
    const runStatus = manual.phase || '等待调用';
    wrap.innerHTML = `
      <div class="debug-card wide">
        <div class="debug-title">单独调用后台助手</div>
        <div class="debug-call-row">
          <label class="fld debug-worker-field"><span>后台助手</span><select data-role="debugWorkerSelect">${debugWorkerOptions(selectedWorkerId)}</select></label>
          <div class="debug-call-actions">
            <button class="btn primary" data-act="runDebugWorker" ${manual.running ? 'disabled' : ''}>${manual.running ? '调用中…' : '调用一次'}</button>
            <button class="btn" data-act="refreshDebug">刷新</button>
          </div>
        </div>
        <label class="debug-real-check">
          <input type="checkbox" data-cfg="debugActivateOutputs" data-role="debugActivateOutputs" ${activateOutputs ? 'checked' : ''}>
          <span><strong>真实激活输出模块</strong><small>开启后，本次结果会进入与正文相同的输出管线，可能写入世界书/数据库，并在下一次正文生成时应用聊天注入类落点。</small></span>
        </label>
        <div class="debug-run-status ${manual.running ? 'running' : (manual.error ? 'error' : '')}"><span class="debug-status-dot"></span><span>${esc(runStatus)}${manual.activationMessage ? ` · ${esc(manual.activationMessage)}` : ''}</span></div>
        <div class="muted debug-call-note">关闭勾选时只做调试预览，不写入聊天，也不进入下一轮输出缓存。</div>
      </div>
      <div class="debug-card wide ${manual.error ? 'debug-card-error' : ''}">
        <div class="debug-title">手动调试返回</div>
        ${debugKv([
          ['时间', manual.at],
          ['阶段', manual.phase],
          ['助手', manual.workerName || manual.workerId],
          ['真实激活', manual.activateOutputs == null ? '' : (manual.activateOutputs ? '是' : '否')],
          ['进入输出管线', manual.outputActivated == null ? '' : (manual.outputActivated ? '是' : '否')],
          ['基准楼层', Number.isInteger(manual.basisMsgId) ? manual.basisMsgId : ''],
          ['ready队列', manual.readyQueueLength],
          ['原文长度', Number.isFinite(Number(manual.rawLength)) && manual.rawLength !== '' ? manual.rawLength : ''],
          ['字段校验', debugFieldErrorsText(manual.errors)],
          ['错误', manual.error],
        ])}
        <div class="debug-pre-label">副 API 原文</div>
        ${debugPre(manual.rawText, `raw${manual.error ? ' error' : ''}`)}
        ${manual.rawSource && manual.rawSource !== manual.rawText ? `<div class="debug-pre-label">接口原始对象</div>${debugPre(manual.rawSource, 'raw')}` : ''}
        <div class="debug-pre-label">解析后字段</div>
        ${debugPre(manual.parsed ? debugJson(manual.parsed) : '')}
      </div>
      <div class="debug-card wide">
        <div class="debug-title">手动调试输出模块</div>
        ${debugOutputModulesHtml(manual.outputPreview)}
        ${debugPre(debugCombinedOutputHtml(manual.outputPreview))}
      </div>
      <div class="debug-card wide">
        <div class="debug-title">最近自动副 API 返回</div>
        ${debugKv([
          ['时间', review.at],
          ['阶段', review.phase],
          ['模型', review.model],
          ['API URL', review.apiUrl],
          ['生成ID', review.generationId],
          ['上下文长度', review.contextLength],
          ['原文长度', review.rawLength],
          ['错误', review.error],
        ])}
        ${debugPre(review.rawText || raw, 'raw')}
      </div>
      <div class="debug-card wide">
        <div class="debug-title">最近自动解析结果</div>
        ${debugPre(debugJson(review.parsed))}
      </div>
      <div class="debug-card wide">
        <div class="debug-title">下轮将输出</div>
        ${debugKv([
          ['时间', append.at],
          ['阶段', append.phase],
          ['有待追加', hasPendingAppendState() ? '是' : '否'],
          ['ready缓存', liveReady ? '是' : '否'],
          ['ready队列', liveQueueLength],
          ['等待结果', append.waitOutcome],
          ['等待原因', append.waitReason],
          ['等待错误', append.waitError],
          ['写入目标', append.appendResult && append.appendResult.target],
          ['写入成功', append.appendResult ? (append.appendResult.ok ? '是' : '否') : ''],
          ['块数量', Array.isArray(preview.appendBlocks) ? preview.appendBlocks.length : (Array.isArray(append.appendBlocks) ? append.appendBlocks.length : '')],
        ])}
        ${debugOutputModulesHtml(preview)}
        ${debugPre(debugCombinedOutputHtml(preview) || append.suffix)}
      </div>`;
  }

  let _debugRenderTimer = null;
  function requestDebugRender() {
    if (!_panelDebugActive()) return;
    clearTimeout(_debugRenderTimer);
    _debugRenderTimer = setTimeout(() => { renderDebugPanel(); }, 80);
  }

  function _panelDebugActive() {
    return !!($panel && $panel[0] && $panel[0].querySelector('.panel-sec.active[data-panel="debug"]'));
  }

  const LORE_SELECT_EXAMPLES = {
    names: '1️⃣剧情大纲演绎规则\nA2_C1_总览',
    ejs: [
      '<%_',
      "select('1️⃣剧情大纲演绎规则');",
      "const chapter = String((stat_data && stat_data.当前章节) || '');",
      "if (chapter) select(chapter + '_总览');",
      '_%>',
    ].join('\n'),
    api: [
      "select('条目名')",
      "select('书名', '条目名')",
      '书名::条目名',
    ].join('\n'),
  };

  function buildPanelShell() {
    return `
<div id="${SCRIPT_ID}-frame">
  <!-- 顶栏（常驻）：品牌 · 方案下拉 · 主模式分段(橱窗/配置助手) · 高级 · 关闭 -->
  <header class="topbar">
    <div class="tb-brand">
      <div class="logo">A</div>
      <div class="brand-text"><div class="t1">助手 Agent</div><div class="t2">异步助手</div></div>
    </div>
    <div class="tb-scheme">
      <select data-role="schemeSelect" class="scheme-sel" title="配置方案"></select>
      <button class="scheme-ico" data-act="schemeNew" title="新建空白方案">${ICON.plus}</button>
      <div class="scheme-menu-wrap">
        <button class="scheme-ico" data-act="schemeMenu" title="更多操作">⋯</button>
        <div class="scheme-menu" data-role="schemeMenu">
          <button class="scheme-menu-new" data-act="schemeNew">${ICON.plus}<span>新建空白方案</span></button>
          <button data-act="schemeRename">${ICON.edit}<span>重命名</span></button>
          <button data-act="schemeImport">${ICON.imp}<span>导入</span></button>
          <button data-act="schemeExport">${ICON.exp}<span>导出</span></button>
          <button data-act="schemeDelete">${ICON.del}<span>删除</span></button>
        </div>
      </div>
    </div>
    <nav class="tb-tabs">
      <button class="tb-tab" data-tab="showcase"><span class="tb-ico">▦</span>橱窗</button>
      <button class="tb-tab" data-tab="agent"><span class="tb-ico">✦</span>配置助手</button>
    </nav>
    <div class="tb-spacer"></div>
    <button class="tb-adv" data-act="sideDrawer" title="高级配置" aria-label="高级配置">${ICON.grip}<span class="tb-adv-txt">高级</span></button>
    <button class="tb-size" data-act="panelSizeToggle" data-role="panelSizeToggle" title="切换为窗口尺寸">${ICON.compress}</button>
    <button class="acu-close" data-act="close" title="关闭">✕</button>
  </header>

  <div class="body">
  <div class="side-scrim" data-act="sideDrawerClose" aria-hidden="true"></div>
  <aside class="side">
    <div class="side-inner">
    <button class="side-toggle" data-act="sideToggle" title="展开 / 收起侧栏">
      <span class="side-toggle-ico">${ICON.collapse}</span>
      <span class="side-cap-text">高级配置</span>
    </button>
    <nav class="nav">
      <button class="nav-item active" data-tab="api" title="副API配置"><span class="nav-ico">${ICON.api}</span><span class="side-label">副API配置</span></button>
      <button class="nav-item" data-tab="prompt" title="提示词预设"><span class="nav-ico">${ICON.prompt}</span><span class="side-label">提示词预设</span></button>
      <button class="nav-item" data-tab="outputs" title="输出模块"><span class="nav-ico">${ICON.exp}</span><span class="side-label">输出模块</span></button>
      <button class="nav-item" data-tab="units" title="单元"><span class="nav-ico">${ICON.prompt}</span><span class="side-label">单元</span></button>
      <button class="nav-item" data-tab="lore" title="世界书条目"><span class="nav-ico">${ICON.lore}</span><span class="side-label">世界书条目</span></button>
      <button class="nav-item" data-tab="db" title="数据库"><span class="nav-ico">▤</span><span class="side-label">数据库</span></button>
      <button class="nav-item" data-tab="format" title="格式修复"><span class="nav-ico">${ICON.format}</span><span class="side-label">格式修复</span></button>
      <button class="nav-item" data-tab="regex" title="正则管理"><span class="nav-ico">${ICON.regex}</span><span class="side-label">正则管理</span></button>
      <button class="nav-item" data-tab="debug" title="Debug"><span class="nav-ico">${ICON.debug}</span><span class="side-label">Debug</span></button>
    </nav>
    <div class="side-status">方案存脚本变量 · 副 API 连接存本机</div>
    </div>
  </aside>
  <div class="content">

    <!-- API -->
    <section class="panel-sec active" data-panel="api">
      <div class="sec-head"><h1>副 API 池</h1><p>维护最多 3 个后台模型连接，保存在本机浏览器，不写入脚本变量。单元默认使用第一个启用 API，也可在单元卡里单独指定执行 API。</p></div>
      <div class="sec-body"><div class="col">
        <div class="card row" style="justify-content:space-between">
          <div><div style="font-weight:600">启用异步预测</div><div class="muted">关闭后不调用副 API、不注入。</div></div>
          <label class="sw"><input type="checkbox" data-cfg="enabled"><span class="tk"></span><span class="th"></span></label>
        </div>
        <div class="col" data-role="apiPoolList"></div>
        <div class="card">
          <div class="row" style="justify-content:space-between;align-items:flex-start">
            <div><div style="font-weight:600">并发上限</div><div class="muted" style="margin-top:4px">同一轮内最多同时运行多少个副 API 单元（auto + order）。过高可能触发服务商限流。</div></div>
            <label class="fld" style="flex:0 0 auto;width:120px"><input type="number" min="1" max="12" data-cfg="concurrencyLimit"></label>
          </div>
        </div>
      </div></div>
    </section>

    <!-- PROMPT -->
    <section class="panel-sec" data-panel="prompt">
      <div class="sec-head"><h1>提示词预设</h1><p>配置副 API 实际使用的提示词结构，并保存为预设。</p>
        <div class="row" style="margin-top:14px">
          <select data-role="presetSelect" style="width:auto;min-width:160px"></select>
          <button class="btn primary sm" data-act="presetSave">保存</button>
          <button class="btn sm" data-act="presetSaveAs">另存为</button>
          <button class="btn sm" data-act="presetImport">导入</button>
          <button class="btn sm" data-act="presetExport">导出</button>
        </div>
      </div>
      <div class="sec-body">
        <div class="col" data-role="moduleList"></div>
        <div class="card pm-fixed pm-collapsed prompt-preview-card" data-pm="preview" style="max-width:920px">
          <div class="row pm-row" style="flex-wrap:nowrap;align-items:center;gap:8px">
            <span class="pm-lock" title="预览工具">◉</span>
            <button type="button" class="pm-caret" data-act="pmToggle" title="展开/收起">⌄</button>
            <div class="pm-title" data-act="pmToggle">副 API 实际接收的提示词</div>
            <select data-role="promptPreviewUnit" style="width:auto;min-width:160px"></select>
            <button class="btn sm" data-act="refreshPromptPreview">刷新预览</button>
            <button class="btn sm" data-act="copyPromptPreview">复制</button>
          </div>
          <div class="pm-cardbody"><div data-role="promptPreview" class="prompt-preview"></div></div>
        </div>
      </div>
    </section>
    <!-- OUTPUTS -->
    <section class="panel-sec" data-panel="outputs">
      <div class="sec-head"><h1>输出模块</h1><p>决定每个单元的产出字段，最终塞到上下文的哪个位置。</p></div>
      <div class="sec-body">
        <div class="u-hint">先选「来源单元」，再选字段与落点。同一单元可拆多条，放到不同位置。</div>
        <div class="card row" style="justify-content:space-between;margin-bottom:14px">
          <div><div style="font-weight:600">输出总开关</div><div class="muted" style="margin-top:4px">关闭后所有输出模块停止注入与显示。</div></div>
          <label class="sw"><input type="checkbox" data-cfg="review.enabled"><span class="tk"></span><span class="th"></span></label>
        </div>
        <div class="col" data-role="outputList"></div>
      </div>
    </section>

    <!-- UNITS -->
    <section class="panel-sec" data-panel="units">
      <div class="sec-head"><h1>单元</h1><p>每个单元是一个后台小帮手：约定好何时运行、产出什么。</p>
        <div class="row" style="margin-top:14px;justify-content:space-between">
          <span class="muted">不知道从哪开始？点「新增单元」挑个模板。</span>
          <span class="row" style="gap:8px">
            <button class="btn sm" data-act="cleanupStageVars">清理历史数据</button>
            <button class="btn primary sm" data-act="addSpecialist">+ 新增单元</button>
          </span>
        </div>
      </div>
      <div class="sec-body">
        <div class="col" data-role="unitList"></div>
        <div class="card" style="margin-top:14px">
          <div style="font-weight:600;margin-bottom:8px">主 API 菜谱（自动生成）</div>
          <div class="muted" style="margin-bottom:10px">扫描全部启用的「关键字触发」单元生成；主 AI 可用 <code>【点单:关键字】</code> 触发。</div>
          <div data-role="recipeView"></div>
        </div>
      </div>
    </section>

    <!-- SHOWCASE 橱窗：全屏沉浸 + 编辑抽屉。用户页面铺满整个内容区、无卡片无边框，和外壳融为一体。 -->
    <section class="panel-sec sc-sec" data-panel="showcase">
      <div class="sc-stage">
        <!-- 动作浮动小簇：悬于画布右上角，不占整条横带（避免与顶栏叠成两条 bar） -->
        <div class="sc-actions" data-role="showcaseActions">
          <button class="sc-act-btn sc-act-toggle" data-act="showcaseTools" title="页面工具" aria-expanded="false" aria-label="页面工具">⋯</button>
          <div class="sc-act-extra">
            <button class="sc-act-btn" data-act="showcaseEdit" title="编辑页面 HTML">编辑</button>
            <button class="sc-act-btn" data-act="showcaseRefresh" title="重新渲染预览">刷新</button>
            <button class="sc-act-btn" data-act="showcaseReset" title="恢复默认页面">恢复默认</button>
          </div>
        </div>
        <div class="sc-canvas" data-role="showcasePreview"></div>
      </div>
      <!-- 编辑抽屉：默认收起，点「编辑」从右侧滑出 -->
      <div class="sc-drawer" data-role="showcaseDrawer">
        <div class="sc-drawer-head">
          <span class="sc-drawer-title">页面 HTML</span>
          <button class="sc-act-btn" data-act="showcaseEditClose" title="收起">✕</button>
        </div>
        <div class="sc-drawer-hint">整段可替换成助手 AI 为你写的页面。页面里用 <code>window.top.AcuStage</code> 读后台单元产出的字段、用 <code>AcuStage.db</code> 查表。</div>
        <textarea class="sc-drawer-code" data-cfg="showcaseHtml" spellcheck="false"></textarea>
        <div class="sc-drawer-actions">
          <button class="btn primary sm" data-act="showcaseApply">应用并预览</button>
          <button class="btn sm" data-act="showcaseEditClose">取消</button>
        </div>
      </div>
      <div class="sc-drawer-scrim" data-role="showcaseScrim" data-act="showcaseEditClose"></div>
    </section>

    <!-- LORE -->
    <section class="panel-sec" data-panel="lore">
      <div class="sec-head"><h1>世界书条目</h1><p>启用哪几本、勾选哪些条目是两件事。</p>
        <div class="lore-mode-row">
          <label class="fld"><span>勾选条目读取方式</span><select data-role="worldbookActivationMode"><option value="respect_activation">遵循蓝灯 / 绿灯激活</option><option value="force_selected">强制读取全部已勾选条目</option></select></label>
          <div class="lore-select-actions">
            <button type="button" class="lore-select-toggle" data-act="loreSelectToggle" data-role="loreSelectToggle">${ICON.caret}<span data-role="loreSelectToggleLabel">动态选择</span></button>
            <button type="button" class="lore-help-btn" data-act="loreSelectHelp" data-role="loreSelectHelpBtn">${ICON.warn}</button>
          </div>
        </div>
        <div class="row" style="margin-top:10px">
          <span class="fld" style="font-size:13px;font-weight:500">世界书</span>
          <select data-role="bookSelect" style="width:auto;min-width:220px;max-width:min(420px,40vw)"></select>
          <label class="lore-enable" title="打开后，这本已勾选的条目会发给副 API。关闭只停用这本书，不改勾选。">
            <input type="checkbox" class="lore-book-en" data-role="loreBookEnable">启用这本
          </label>
          <button class="btn sm" data-act="loreJumpPrimary" title="切换到角色卡当前绑定的主世界书，不改勾选">主世界书</button>
          <button class="btn sm" data-act="loreRefresh" title="重新读取世界书列表和条目">刷新</button>
          <input type="text" data-role="loreSearch" placeholder="搜索条目…" style="flex:1;min-width:140px">
        </div>
        <div class="row" style="margin-top:10px;justify-content:space-between">
          <span class="muted" data-role="loreCount"></span>
          <span class="row" style="gap:4px">
            <button class="btn sm" data-act="selMatchTavern" title="勾选与酒馆里这本世界书当前启用的条目一致">与酒馆一致</button>
            <button class="btn sm" data-act="selAll">全选</button>
            <button class="btn sm" data-act="selNone">全不选</button>
          </span>
        </div>
      </div>
      <div class="sec-body">
        <div class="lore-select-help" data-role="loreSelectHelp">
          <p>脚本点名的条目额外强制发给副 API，不改勾选。只读。含 <code>&lt;%</code> 需要 ST-Prompt-Template。</p>
          <p>每行一个名字，或 <code>select('条目名')</code> / <code>select('书名', '条目名')</code> / <code>书名::条目名</code>。编辑器展开时点条目名可插入。</p>
          <div class="lore-select-ex-list">
            <div class="lore-select-ex">
              <div class="lore-select-ex-row"><span>纯名字</span><button type="button" class="btn sm" data-act="loreSelectUseExample" data-example="names">填入</button></div>
              <pre>${esc(LORE_SELECT_EXAMPLES.names)}</pre>
            </div>
            <div class="lore-select-ex">
              <div class="lore-select-ex-row"><span>EJS</span><button type="button" class="btn sm" data-act="loreSelectUseExample" data-example="ejs">填入</button></div>
              <pre>${esc(LORE_SELECT_EXAMPLES.ejs)}</pre>
            </div>
            <div class="lore-select-ex">
              <div class="lore-select-ex-row"><span>写法</span><button type="button" class="btn sm" data-act="loreSelectUseExample" data-example="api">填入</button></div>
              <pre>${esc(LORE_SELECT_EXAMPLES.api)}</pre>
            </div>
          </div>
        </div>
        <div class="lore-select" data-role="loreSelectPanel">
          <div class="lore-select-head">
            <button type="button" class="lore-select-fold" data-act="loreSelectToggle">${ICON.caret}<strong>动态选择脚本</strong></button>
            <button type="button" class="btn sm" data-act="loreSelectTrial">试运行</button>
          </div>
          <textarea data-role="loreSelectEjs" class="lore-select-code" spellcheck="false" placeholder="${esc(LORE_SELECT_EXAMPLES.ejs)}"></textarea>
          <div class="lore-select-result muted" data-role="loreSelectResult"></div>
        </div>
        <div class="card" style="padding:0" data-role="entryList"></div>
      </div>
    </section>

    <!-- FORMAT FIX -->
    <section class="panel-sec" data-panel="format">
      <div class="sec-head">
        <div class="row" style="justify-content:space-between;align-items:flex-start">
          <div><h1>格式修复</h1><p>把楼层重新包进指定标签。</p></div>
          <div class="row" style="gap:8px;flex:none">
            <button class="btn sm" data-act="formatFixReset">恢复默认</button>
            <button class="btn sm primary" data-act="formatFixLatest">修复最新楼层</button>
          </div>
        </div>
      </div>
      <div class="sec-body"><div class="col">
        <div class="card row" style="justify-content:space-between">
          <div style="font-weight:600">启用自动格式修复</div>
          <label class="sw"><input type="checkbox" data-cfg="formatFix.enabled"><span class="tk"></span><span class="th"></span></label>
        </div>
        <div class="card" style="display:flex;flex-direction:column;gap:14px">
          <div style="font-weight:600">副 API 正文抽取</div>
          <label class="fld"><span>取正文的标签</span><textarea rows="4" data-cfg="formatFix.bodyTagsText" placeholder="${esc(DEFAULT_FORMAT_FIX_CONFIG.bodyTagsText)}"></textarea></label>
          <label class="fld"><span>排除的标签（留空＝默认整段丢掉思考/终止/美化卡）</span><textarea rows="10" data-cfg="formatFix.bodyExcludeTagsText" placeholder="${esc(DEFAULT_FORMAT_FIX_CONFIG.bodyExcludeTagsText)}"></textarea></label>
          <div class="row" style="justify-content:space-between;align-items:center;gap:16px">
            <div style="font-weight:600">排除后剥掉其余 HTML</div>
            <label class="sw" style="flex:none"><input type="checkbox" data-cfg="formatFix.bodyStripOtherTags"><span class="tk"></span><span class="th"></span></label>
          </div>
        </div>
        <div class="card" style="display:flex;flex-direction:column;gap:14px">
          <label class="fld"><span>指定思考标签</span><textarea rows="3" data-cfg="formatFix.thinkingTagsText" placeholder="<think></think>&#10;<thinking></thinking>"></textarea></label>
          <label class="fld"><span>指定终止标签</span><textarea rows="3" data-cfg="formatFix.terminalTagsText" placeholder="<summary></summary>&#10;<update></update>"></textarea></label>
        </div>
        <div class="card" style="display:flex;flex-direction:column;gap:14px">
          <div style="font-weight:600">高级格式</div>
          <label class="fld"><span>移动到正文后</span><textarea rows="2" data-cfg="formatFix.actionTagsText" placeholder="<action></action>"></textarea></label>
          <label class="fld"><span>重包进正文</span><textarea rows="6" data-cfg="formatFix.beautifyCardTagsText" placeholder="<pic></pic>"></textarea></label>
        </div>
      </div></div>
    </section>

    <!-- REGEX -->
    <section class="panel-sec" data-panel="regex">
      <div class="sec-head">
        <div class="row" style="justify-content:space-between;align-items:flex-start">
          <div><h1>正则管理</h1><p>内置与自定义正则统一管理，自动同步到酒馆全局正则。</p></div>
          <div class="row" style="gap:8px;flex:none">
            <button class="btn sm" data-act="newRegex">+ 新建</button>
            <button class="btn sm" data-act="resetBuiltin">恢复点单标记隐藏</button>
            <button class="btn sm primary" data-act="importRegex">${ICON.imp} 导入正则</button>
          </div>
        </div>
      </div>
      <div class="sec-body"><div class="col">
        <div class="card row" style="justify-content:space-between">
          <div><div style="font-weight:600">启用脚本正则</div><div class="muted">总开关。关闭后下列所有正则（内置 + 自定义）都会从酒馆移除、不再生效。</div></div>
          <label class="sw"><input type="checkbox" data-cfg="regexEnabled"><span class="tk"></span><span class="th"></span></label>
        </div>
        <div class="rx-list card" data-role="regexList" style="padding:0;overflow:hidden"></div>
      </div></div>
    </section>

    <!-- DEBUG -->
    <section class="panel-sec" data-panel="debug">
      <div class="sec-head">
        <div class="row" style="justify-content:space-between;align-items:flex-start">
          <div><h1>Debug</h1><p>查看最近一次触发判定与副 API 完整返回。</p></div>
          <button class="btn sm" data-act="refreshDebug">刷新</button>
        </div>
      </div>
      <div class="sec-body">
        <div data-role="debugPanel" class="debug-grid"></div>
      </div>
    </section>

    <!-- DB 数据库表视图（unit-field-store Req 12）：引擎自管的 Tier 2 数据库结构与数据，仅展示。 -->
    <section class="panel-sec" data-panel="db">
      <div class="sec-head">
        <div class="row" style="justify-content:space-between;align-items:flex-start">
          <div><h1>数据库</h1><p>保存需要跨轮维护、按记录查询的长期数据。展示面板和提示词可以通过命名视图读取。</p></div>
          <div class="row" style="gap:8px;flex:none">
            <button class="btn sm" data-act="dbRollback" data-role="dbRollbackBtn" disabled title="没有可回滚的上次更新">回滚到上次更新</button>
            <button class="btn sm" data-act="dbRefresh">刷新</button>
          </div>
        </div>
      </div>
      <div class="sec-body"><div class="db-page">
        <div class="card db-workspace-card">
          <div data-role="dbTableList"><div class="muted">加载中…</div></div>
        </div>
        <div class="db-auto-panel card">
          <div class="db-auto-tabs" role="tablist">
            <button type="button" class="db-auto-tab on" data-act="dbAutoTab" data-auto-tab="writes" role="tab" aria-selected="true">数据写入规则</button>
            <button type="button" class="db-auto-tab" data-act="dbAutoTab" data-auto-tab="views" role="tab" aria-selected="false">命名数据视图</button>
            <button type="button" class="db-auto-tab" data-act="dbAutoTab" data-auto-tab="bindings" role="tab" aria-selected="false">世界书绑定</button>
          </div>
          <section class="db-automation-card" data-role="dbAutoWrites">
            <div class="db-section-head"><div><strong>规则列表</strong><small>单元完成后，把字段写入数据库或世界书；与展示输出分开。</small></div><button class="btn sm" data-act="addDataWrite">+ 新增规则</button></div>
            <div data-role="dataWriteList"></div>
            <div data-role="dbDryRunPanel"></div>
          </section>
          <section class="db-automation-card" data-role="dbAutoViews" hidden>
            <div class="db-section-head"><div><strong>视图列表</strong><small>把数据库投影成主 API / 橱窗可读的结果。先看摘要，再展开「编辑视图配置」，点「预览」看宏展开内容。</small></div><button class="btn sm" data-act="addDataView">+ 新增视图</button></div>
            <div data-role="dataViewList"></div>
          </section>
          <section class="db-automation-card" data-role="dbAutoBindings" hidden>
            <div class="db-section-head"><div><strong>世界书绑定</strong><small>把视图映射成主世界书条目。开关只改酒馆里这些条目开不开，不删条目；新开空聊天会清掉这些映射条目。总开关可一键停用全部映射条目。</small><small data-role="wbProjectionTarget"></small></div><div class="db-section-tools"><label class="sw" title="酒馆启用这些映射条目"><input type="checkbox" data-role="wbProjectionMaster"><span class="tk"></span><span class="th"></span></label><button class="btn sm" data-act="syncWorldbookBindings">立即同步</button><button class="btn sm" data-act="addWorldbookBinding">+ 新增绑定</button></div></div>
            <div data-role="worldbookBindingList"></div>
          </section>
        </div>
      </div></div>
    </section>

    ${buildRegexModal()}

    ${agentChat.sectionHtml()}

    <div class="acu-toast"></div>
  </div>
</div>`;
  }

  // 正则编辑弹窗（对齐酒馆"正则表达式编辑器"字段）
  function buildRegexModal() {
    return `
<div class="rx-modal" data-role="regexModal">
  <div class="rx-dialog">
    <div class="rx-dialog-head"><h2>正则表达式编辑器</h2><button class="acu-close" data-act="rxCancel" style="position:static">✕</button></div>
    <div class="rx-dialog-body">
      <label class="fld"><span>脚本名称</span><input type="text" class="rx-f" data-f="scriptName"></label>
      <label class="fld"><span>查找正则表达式</span><input type="text" class="rx-f" data-f="findRegex" placeholder="/pattern/flags"></label>
      <label class="fld"><span>替换为</span><textarea class="rx-f" data-f="replaceString" rows="5"></textarea></label>
      <label class="fld"><span>修剪掉（每行一个，替换前移除）</span><textarea class="rx-f" data-f="trimStrings" rows="2"></textarea></label>
      <div class="grid2">
        <div>
          <div class="fld"><span>作用范围</span></div>
          <label class="rx-chk"><input type="checkbox" class="rx-pl" value="1"> 用户输入</label>
          <label class="rx-chk"><input type="checkbox" class="rx-pl" value="2"> AI 输出</label>
          <label class="rx-chk"><input type="checkbox" class="rx-pl" value="3"> 快捷命令</label>
          <label class="rx-chk"><input type="checkbox" class="rx-pl" value="5"> 世界书</label>
          <label class="rx-chk"><input type="checkbox" class="rx-pl" value="6"> 推理</label>
        </div>
        <div>
          <div class="fld"><span>其他选项</span></div>
          <label class="rx-chk"><input type="checkbox" class="rx-f" data-f="disabled"> 已禁用</label>
          <label class="rx-chk"><input type="checkbox" class="rx-f" data-f="runOnEdit"> 在编辑时运行</label>
          <label class="fld" style="margin-top:10px"><span>正则查找时的宏</span>
            <select class="rx-f" data-f="substituteRegex"><option value="0">不替换</option><option value="1">原始</option><option value="2">转义</option></select></label>
          <div class="fld" style="margin-top:10px"><span>表层替换</span></div>
          <label class="rx-chk"><input type="checkbox" class="rx-f" data-f="markdownOnly"> 仅影响显示</label>
          <label class="rx-chk"><input type="checkbox" class="rx-f" data-f="promptOnly"> 仅影响后端提示词</label>
        </div>
      </div>
      <div class="grid2">
        <label class="fld"><span>最小深度</span><input type="number" class="rx-f" data-f="minDepth" placeholder="无限"></label>
        <label class="fld"><span>最大深度</span><input type="number" class="rx-f" data-f="maxDepth" placeholder="无限"></label>
      </div>
    </div>
    <div class="rx-dialog-foot">
      <button class="btn primary" data-act="rxSave">保存</button>
      <button class="btn" data-act="rxCancel">取消</button>
    </div>
  </div>
</div>`;
  }

  // ---- 渲染：API 标签页（把 CONFIG 写进控件） ----
  function syncApiTab() {
    if (!$panel) return;
    renderApiPool();
    $panel.find('[data-cfg]').each(function () {
      const path = this.getAttribute('data-cfg');
      const val = getByPath(CONFIG, path);
      if (this.type === 'checkbox') this.checked = !!val;
      else this.value = val == null ? '' : val;
    });
  }

  function renderApiPoolModelSelect(apiId, models) {
    const sel = $panel && $panel.find(`[data-api-model="${cssEscape(apiId)}"]`)[0];
    if (!sel) return;
    const profile = getApiProfileById(apiId);
    const cur = profile.model || '';
    let list = Array.isArray(models) ? models.slice() : [];
    if (cur && !list.includes(cur)) list.unshift(cur);
    sel.innerHTML = list.length
      ? list.map(m => `<option ${m === cur ? 'selected' : ''}>${esc(m)}</option>`).join('')
      : '<option value="">（点击"拉取模型"获取）</option>';
  }

  function renderApiPool() {
    const wrap = $panel && $panel.find('[data-role=apiPoolList]')[0];
    if (!wrap) return;
    const pool = getApiPool();
    const cards = pool.map((api, index) => `
      <div class="card" data-apiid="${esc(api.id)}">
        <div class="row" style="justify-content:space-between;align-items:center;gap:12px">
          <div style="min-width:0">
            <div class="row" style="gap:8px;align-items:center">
              <input type="text" class="api-name" value="${esc(api.name)}" style="font-weight:600;min-width:160px;max-width:260px">
              ${index === 0 ? '<span class="muted" style="font-size:12px">默认审核 API</span>' : ''}
            </div>
          </div>
          <div class="row" style="gap:8px;flex:none">
            <label class="sw"><input type="checkbox" class="api-en" ${api.enabled !== false ? 'checked' : ''}><span class="tk"></span><span class="th"></span></label>
            <button class="btn sm" data-act="fetchApiModels" style="width:auto">拉取模型</button>
            <button class="btn sm api-del" ${pool.length <= 1 ? 'disabled' : ''} style="width:44px">✕</button>
          </div>
        </div>
        <div class="grid2" style="margin-top:12px">
          <label class="fld"><span>来源</span>
            <select class="api-source">
              <option value="custom" ${api.source === 'custom' ? 'selected' : ''}>自定义</option>
              <option value="openai" ${api.source === 'openai' ? 'selected' : ''}>OpenAI</option>
              <option value="claude" ${api.source === 'claude' ? 'selected' : ''}>Claude</option>
              <option value="makersuite" ${api.source === 'makersuite' ? 'selected' : ''}>Google</option>
            </select></label>
          <label class="fld"><span>模型</span><select class="api-model" data-api-model="${esc(api.id)}"></select></label>
          <label class="fld"><span>API URL</span><input type="text" class="api-url" value="${esc(api.url || '')}"></label>
          <label class="fld"><span>API Key</span><input type="password" class="api-key" value="${esc(api.key || '')}"></label>
        </div>
        <div class="muted api-status" style="margin-top:8px"></div>
      </div>`).join('');
    wrap.innerHTML = cards
      + `<button class="btn" data-act="addApiProfile" ${pool.length >= 3 ? 'disabled' : ''} style="border-style:dashed">+ 添加副 API（${pool.length}/3）</button>`;
    pool.forEach(api => renderApiPoolModelSelect(api.id));
  }

  function getByPath(obj, path) { return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj); }
  function setByPath(obj, path, val) {
    const ks = path.split('.'); const last = ks.pop();
    const tgt = ks.reduce((o, k) => (o[k] = o[k] || {}), obj);
    tgt[last] = val;
  }

  // ---- 渲染：提示词预设 ----
  function renderPresetSelect() {
    const sel = $panel.find('[data-role=presetSelect]')[0];
    if (!sel) return;
    sel.innerHTML = Object.keys(CONFIG.presets)
      .map(n => `<option ${n === CONFIG.currentPreset ? 'selected' : ''}>${esc(n)}</option>`).join('');
  }

  // ---- 渲染：方案选择器（侧栏全局栏）----
  function renderSchemeSelect() {
    const sel = $panel && $panel.find('[data-role=schemeSelect]')[0];
    if (!sel) return;
    normalizeSchemes();
    const list = CONFIG.schemes.list;
    const cur = CONFIG.schemes.currentSchemeId;
    sel.innerHTML = Object.keys(list)
      .map(id => `<option value="${esc(id)}" ${id === cur ? 'selected' : ''}>${esc(list[id].name || id)}</option>`).join('');
  }

  // Scheme changes must rebuild every scheme-bound page, including hidden sections.
  // Otherwise preset/output DOM from the deleted scheme can remain visible until a later refresh.
  function renderAllPanel(opts = {}) {
    if (!$panel) return;
    if (opts.resetAgent && agentChat && typeof agentChat.resetSession === 'function') agentChat.resetSession({ clearHistory: true });

    // Invalidate async work started by the previous scheme and discard its floating select menu.
    clearTimeout(_promptPreviewTimer);
    _promptPreviewTimer = 0;
    _promptPreviewToken++;
    _loreRenderToken++;
    const root = $panel[0];
    if (root) {
      root.querySelectorAll('.acu-sel-menu').forEach(el => el.remove());
      root.querySelectorAll('.acu-sel-open').forEach(el => el.classList.remove('acu-sel-open'));
    }

    renderSchemeSelect();
    syncApiTab();
    renderPresetSelect();
    renderModules(); // Also rebuilds output modules from the newly projected scheme.
    renderUnits();
    renderWorldbookProfileSelect();
    renderBookSelect();
    renderRegexList();
    renderDbPanel();

    const showcaseInput = root && root.querySelector('[data-cfg="showcaseHtml"]');
    if (showcaseInput) showcaseInput.value = (CONFIG && typeof CONFIG.showcaseHtml === 'string') ? CONFIG.showcaseHtml : '';
    setShowcaseEditing(false);
    renderShowcase({ force: true });

    // Run active-page-only work such as prompt preview, lore loading, and Agent restoration.
    refreshPanel(currentPanelName(root));
  }

  function roleSelectHtml(cls, current, extraAttr = '', allowAssistant = false) {
    const valid = allowAssistant ? ['system', 'user', 'assistant'] : ['system', 'user'];
    const labels = { system: '系统消息', user: '用户消息', assistant: '助手消息' };
    const r = valid.includes(current) ? current : (allowAssistant ? 'assistant' : 'system');
    const opt = (v) => `<option value="${v}" ${r === v ? 'selected' : ''}>${labels[v]}</option>`;
    return `<select class="${cls}" ${extraAttr} title="消息角色" style="width:auto;min-width:96px">${valid.map(opt).join('')}</select>`;
  }

  function renderModules() {
    const wrap = $panel.find('[data-role=moduleList]')[0];
    if (!wrap) return;
    const openCards = new Set(Array.from(wrap.querySelectorAll('.card:not(.pm-collapsed)')).map(card =>
      card.getAttribute('data-pm') ? `pm:${card.getAttribute('data-pm')}` : card.getAttribute('data-mid') ? `mid:${card.getAttribute('data-mid')}` : ''
    ).filter(Boolean));
    const preset = getCurrentPreset();
    const model = buildPromptPresetEditorModel(CONFIG.currentPreset, preset, getUnits());
    wrap.innerHTML = promptPresetEditorHtml(model);
    openCards.forEach(key => {
      const [kind, id] = key.split(':');
      const selector = kind === 'pm' ? `[data-pm="${cssEscape(id)}"]` : `[data-mid="${cssEscape(id)}"]`;
      const card = wrap.querySelector(selector);
      if (card) card.classList.remove('pm-collapsed');
    });
    const previewUnit = $panel.find('[data-role=promptPreviewUnit]')[0];
    if (previewUnit) {
      const contracts = model.sections.find(section => section.id === 'unitOutputContract').contracts;
      const previous = previewUnit.value;
      previewUnit.innerHTML = contracts.map(item => `<option value="${esc(item.unitId)}">${esc(item.unitName || item.unitId)}</option>`).join('') || '<option value="">（无绑定单元）</option>';
      if (contracts.some(item => item.unitId === previous)) previewUnit.value = previous;
    }
    renderOutputs();
  }
  const PLACEMENT_LABELS = {
    user_after: '追加至用户输入后',
    user_after_input: '当轮用户发言之后',
    assistant_end: '追加至上一条正文末尾',
    depth: '按深度注入',
    preflight: '同步前置注入',
    anchor_before_persona: '用户设定之前',
    anchor_after_persona: '用户设定之后',
    live_panel: '楼层进度卡片',
  };
  function placementSelectHtml(cur) {
    const options = outputPlacementOptions(cur).filter(item => !['db_table', 'worldbook_entry'].includes(item.id)); return `<select class="out-placement" title="显示位置" style="width:auto;min-width:170px">${options.map(item => `<option value="${esc(item.id)}" ${item.selected ? 'selected' : ''}${item.unknown ? ' data-unknown="true"' : ''}>${esc(item.label)}</option>`).join('')}</select>`;
  }

  function outputSourceSelectHtml(cur) {
    const c = OUTPUT_SOURCES.includes(cur) ? cur : OUTPUT_SOURCE_RENDER;
    return `<select class="out-source" title="内容来源" style="width:auto;min-width:120px">
      <option value="render" ${c === 'render' ? 'selected' : ''}>单元结构化结果</option>
      <option value="fixed" ${c === 'fixed' ? 'selected' : ''}>固定文本</option>
      <option value="content" ${c === 'content' ? 'selected' : ''}>单元自然语言内容</option>
    </select>`;
  }

  function sourceUnitSelectHtml(current) {
    const cur = String(current || '');
    const opts = ['<option value="">（未选择）</option>'].concat(getUnits().map(u =>
      `<option value="${esc(u.id)}" ${u.id === cur ? 'selected' : ''}>${esc(u.name || u.id)}</option>`
    )).join('');
    return `<select class="out-source-unit">${opts}</select>`;
  }

  const OUTPUT_CONDITION_LABELS = {
    always: '总是输出',
    truthy: '字段有内容时',
    falsy: '字段为空或否时',
    equals: '字段等于',
    not_equals: '字段不等于',
  };
  function outputFieldLabel(field) {
    const key = String(field && field.key || '').trim();
    const type = getFieldTypeLabel(field && field.type);
    return key ? `${key} · ${type}` : type;
  }

  function outputFieldOptionsHtml(current, sourceUnitId) {
    const unit = getUnitById(sourceUnitId);
    const fields = unit ? getUnitReturnFields(unit) : [];
    const cur = String(current || '');
    return fields
      .map(f => `<option value="${esc(f.key)}" ${f.key === cur ? 'selected' : ''} title="${esc(f.desc || f.key)}">${esc(outputFieldLabel(f))}</option>`)
      .join('');
  }
  function outputConditionModeHtml(cur) {
    const c = OUTPUT_CONDITION_LABELS[cur] ? cur : 'always';
    return `<select class="out-condition-mode" title="输出条件">${Object.keys(OUTPUT_CONDITION_LABELS).map(k => `<option value="${k}" ${k === c ? 'selected' : ''}>${OUTPUT_CONDITION_LABELS[k]}</option>`).join('')}</select>`;
  }
  function outputConditionFieldHtml(field, mode, sourceUnitId) {
    const visible = mode && mode !== 'always';
    return `<select class="out-condition-field" title="条件字段" style="${visible ? '' : 'display:none'}">${outputFieldOptionsHtml(field, sourceUnitId)}</select>`;
  }

  function outputConditionValueHtml(value, mode) {
    const visible = mode === 'equals' || mode === 'not_equals';
    return `<input type="text" class="out-condition-value" value="${esc(value || '')}" placeholder="比较值" style="${visible ? '' : 'display:none'}">`;
  }

  function attrEsc(s) {
    return esc(s).replace(/\n/g, '&#10;');
  }

  function outputMacroButton(label, macro, title = '') {
    return `<button type="button" class="macro-chip" data-act="copyOutMacro" data-macro="${attrEsc(macro)}" title="${esc(title || macro)}">${esc(label)}</button>`;
  }

  function outputMacroPanelHtml(sourceUnitId) {
    const unit = getUnitById(sourceUnitId);
    const isPatch = !!(unit && unit.impl && unit.impl.sub && unit.impl.sub.responseMode === 'json_patch');
    const fields = unit ? getUnitDeclaredFields(unit) : [];
    const chips = fields.map(f => (
      isPatch
        ? `<span class="chip" title="${esc(f.desc || f.key)}">${esc(outputFieldLabel(f))}</span>`
        : outputMacroButton(outputFieldLabel(f), `{{${f.key}}}`, `复制 {{${f.key}}}。${f.desc || ''}`)
    )).join('');
    const jsonChip = outputMacroButton('json · 整包', '{{json}}', '复制 {{json}}，插入该单元本轮全部产出');
    const emptyHint = unit
      ? '<span class="muted">这个单元还没声明业务字段</span>'
      : '<span class="muted">先选择来源单元</span>';
    const hint = isPatch
      ? '上面列出的是这个单元要维护的数据。往模板里插入本轮结果时，点「json · 整包」即可。'
      : '点字段名，就能把 {{字段名}} 插进模板。字段里面还有一层时，写成 {{人物.好感度}} 这种即可。要从数据库读已经存下来的数据，去数据页。';
    return `
      <div class="macro-panel">
        <div class="macro-head">业务字段</div>
        <div class="macro-chips">${chips || emptyHint}${jsonChip}</div>
        <div class="macro-hint">${hint}</div>
      </div>`;
  }

  function outputSubscribePickerHtml(output) {
    // 只有「固定文本 + 模板留空」才会生成 <acu-stage> 字段卡片。普通模板 / 写库 / 写世界书都不走这里。
    if ((output && output.source) !== OUTPUT_SOURCE_FIXED) return '';
    const selected = new Set(Array.isArray(output && output.subscribe) ? output.subscribe : []);
    const known = new Set();
    const groups = getUnits().map(unit => {
      const isPatch = !!(unit && unit.impl && unit.impl.sub && unit.impl.sub.responseMode === 'json_patch');
      if (isPatch) return '';
      const fields = getUnitDeclaredFields(unit);
      const items = fields.map(field => {
        const path = `${unit.id}.${field.key}`; known.add(path);
        return `<label class="subscribe-option" title="${esc(field.desc || field.key)}"><input type="checkbox" class="out-subscribe-check" value="${attrEsc(path)}" ${selected.has(path) ? 'checked' : ''}><span>${esc(outputFieldLabel(field))}</span></label>`;
      }).join('');
      return items ? `<fieldset class="subscribe-group"><legend>${esc(unit.name || '未命名单元')}</legend>${items}</fieldset>` : '';
    }).filter(Boolean).join('');
    const unknown = Array.from(selected).filter(path => !known.has(path)).map(path => `<input type="hidden" class="out-subscribe-legacy" value="${attrEsc(path)}">`).join('');
    return `<div class="fld out-subscribe-block"><span>空模板时列出这些当轮字段</span>
      <div class="macro-hint">只有「固定文本」且下面模板留空才会用到：在楼层进度卡片里列出勾选字段的最新值。差量单元的数据在数据库里，请用橱窗查看。</div>
      <div class="out-subscribe-picker">${groups || '<span class="muted">没有适合列出的当轮字段。</span>'}${unknown}</div>
    </div>`;
  }

  // ---- 渲染：输出模块 ----
  function outputTargetEditorHtml(output) {
    let tables = {};
    try { tables = getPanelDatabase() && getPanelDatabase().tables || {}; } catch (_) {}
    const model = buildOutputEditorModel(output, { units: getUnits(), tables });
    const errors = model.errors.length ? `<ul class="blocking-errors">${model.errors.map(item => `<li>${esc(item)}</li>`).join('')}</ul>` : '';
    if (model.target && model.target.kind === 'worldbook_entry') return `<div class="out-target" data-target="worldbook_entry"><input class="out-wb-book" value="${esc(model.target.bookName)}" placeholder="目标世界书"><input class="out-wb-comment" value="${esc(model.target.comment)}" placeholder="目标条目名称"><label><input type="checkbox" class="out-wb-disabled" ${model.target.disabled ? 'checked' : ''}> 保存为内部条目</label><select class="out-write-strategy"><option value="overwrite" ${model.target.writeStrategy === 'overwrite' ? 'selected' : ''}>覆盖原内容</option><option value="append" ${model.target.writeStrategy === 'append' ? 'selected' : ''}>追加到末尾</option></select><select class="out-content-format"><option value="text" ${model.target.contentFormat === 'text' ? 'selected' : ''}>普通文本</option><option value="json" ${model.target.contentFormat === 'json' ? 'selected' : ''}>JSON</option><option value="yaml" ${model.target.contentFormat === 'yaml' ? 'selected' : ''}>YAML</option></select>${errors}</div>`;
    if (model.target && model.target.kind === 'db_table') return `<div class="out-target" data-target="db_table"><input class="out-db-table" value="${esc(model.target.table)}" placeholder="目标数据表"><select class="out-row-mode"><option value="single" ${model.target.rowMode === 'single' ? 'selected' : ''}>写入一条记录</option><option value="batch" ${model.target.rowMode === 'batch' ? 'selected' : ''}>批量写入记录</option></select><input class="out-rows-from" value="${esc(model.target.rowsFrom)}" placeholder="记录数组来源"><input class="out-pk-from" value="${esc(model.target.primaryKeyFrom)}" placeholder="每条记录的唯一标识字段"><div class="out-db-mappings">${model.target.values.map((item,index)=>`<div class="out-db-map" data-map-index="${index}"><input class="out-map-column" value="${esc(item.column)}" placeholder="数据表列"><input class="out-map-from" value="${esc(item.from)}" placeholder="来源字段"></div>`).join('')}</div><button class="btn sm" data-act="addDbMapping">+ 添加字段映射</button>${errors}</div>`;
    return errors;
  }

  function renderOutputs() {
    const wrap = $panel && $panel.find('[data-role=outputList]')[0];
    if (!wrap) return;
    const openCards = new Set(Array.from(wrap.querySelectorAll('.card:not(.pm-collapsed)')).map(card =>
      card.getAttribute('data-oid') || ''
    ).filter(Boolean));
    const outs = getReviewOutputs();
    const cards = outs.map(o => {
      const isDepth = o.placement === 'depth' || o.placement === 'preflight';
      const isLiveCard = o.placement === 'live_panel';
      const macroPanel = outputMacroPanelHtml(o.sourceUnitId);
      const subscribeBlock = outputSubscribePickerHtml(o);
      const liveHint = isLiveCard
        ? '<div class="macro-hint" style="margin-bottom:8px">副 API 跑完后，会把下面模板写进<strong>当前聊天楼层</strong>里一张可折叠进度卡片。这不是悬浮橱窗。要做状态栏、论坛或关系图，去橱窗页写页面。</div>'
        : '';
      return `
      <div class="card pm-collapsed" data-oid="${esc(o.id)}">
        <div class="row pm-row" style="flex-wrap:nowrap;align-items:center;gap:8px">
          <span class="m-grip" title="拖动排序">${ICON.grip}</span>
          <button class="pm-caret" data-act="pmToggle" title="展开/收起">${ICON.caret}</button>
          <span style="flex:1;min-width:80px"><input type="text" class="out-name" value="${esc(o.name)}"><small class="muted">${esc(outputEditorSummary(o))}</small></span>
          ${outputSourceSelectHtml(o.source)}
          ${placementSelectHtml(o.placement)}
          <label class="sw"><input type="checkbox" class="out-en" ${o.enabled ? 'checked' : ''}><span class="tk"></span><span class="th"></span></label>
          <button class="m-del out-del" title="删除模块">${ICON.del}</button>
        </div>
        <div class="pm-cardbody">
          ${liveHint}
          <div class="out-setup-row">
            <label class="fld"><span>来源单元</span>${sourceUnitSelectHtml(o.sourceUnitId)}</label>
            <label class="fld"><span>输出条件</span>
              <div class="out-condition-fields">
                ${outputConditionModeHtml(o.conditionMode)}
                ${outputConditionFieldHtml(o.conditionField, o.conditionMode, o.sourceUnitId)}
                ${outputConditionValueHtml(o.conditionValue, o.conditionMode)}
              </div>
            </label>
          </div>
          <div class="row out-depth-row" style="gap:8px;align-items:center;margin-bottom:12px;${isDepth ? '' : 'display:none'}">
            <label class="fld" style="flex:0 0 auto"><span>深度</span><input type="number" class="out-depth" value="${Number(o.depth) || 0}" style="width:90px;margin-top:4px"></label>
            <label class="fld" style="flex:0 0 auto"><span>消息角色</span>${roleSelectHtml('out-role', o.role, '', true)}</label>
          </div>
          ${outputTargetEditorHtml(o)}
          ${macroPanel}
          <label class="fld out-template-fld"><span>模板</span>
            <textarea class="out-template" rows="4" placeholder="点上面的字段插入 {{字段名}}。还有一层就写 {{人物.好感度}}。整份结果用 {{json}}。">${esc(o.template)}</textarea>
          </label>
          ${subscribeBlock}
        </div>
      </div>`;
    }).join('');
    wrap.innerHTML = cards
      + `<button class="btn" data-act="addOutput" style="border-style:dashed">+ 新增输出模块</button>`;
    openCards.forEach(id => {
      const card = wrap.querySelector(`[data-oid="${cssEscape(id)}"]`);
      if (card) card.classList.remove('pm-collapsed');
    });
  }

  let _promptPreviewToken = 0;
  let _promptPreviewTimer = null;

  function buildPromptFinalText(messages) {
    return (messages || [])
      .map(msg => {
        const raw = msg && msg.role;
        const role = (raw === 'user' || raw === 'assistant') ? raw : 'system';
        const text = String((msg && msg.content) || '').trim();
        return text ? `[${role}]\n${text}` : '';
      })
      .filter(Boolean)
      .join('\n\n---\n\n');
  }

  async function renderPromptPreview() {
    const wrap = $panel && $panel.find('[data-role=promptPreview]')[0];
    if (!wrap) return;
    const token = ++_promptPreviewToken;
    wrap.innerHTML = '<div class="muted">正在生成实际请求预览…</div>';
    try {
      const unitSelect = $panel.find('[data-role=promptPreviewUnit]')[0];
      const preview = await buildWaiterPromptPreviewData(unitSelect && unitSelect.value);
      if (token !== _promptPreviewToken || !wrap.isConnected) return;
      const text = buildPromptFinalText(preview.messages);
      wrap.innerHTML = `<div class="prompt-card wide"><div class="prompt-box ${text ? '' : 'empty'}" data-role="promptPreviewText">${esc(text || '（当前没有可预览内容）')}</div></div>`;
    } catch (error) {
      if (token !== _promptPreviewToken || !wrap.isConnected) return;
      wrap.innerHTML = `<div class="muted">预览生成失败：${esc(error && error.message || error)}</div>`;
    }
  }

  function requestPromptPreviewRender() {
    if (!_panelPromptActive()) return;
    clearTimeout(_promptPreviewTimer);
    _promptPreviewTimer = setTimeout(() => { renderPromptPreview(); }, 120);
  }




  function _panelPromptActive() {
    return !!($panel && $panel[0] && $panel[0].querySelector('.panel-sec.active[data-panel="prompt"]'));
  }

  // ---- 渲染：单元（合并工具清单+助手池+内联资料）----
  const TRIGGER_LABELS = { auto: '自动触发', order: '关键字触发', pre: '前置触发' };
  const TRIGGER_HINTS = {
    auto: '异步 · 晚于当轮主API，不阻塞',
    order: '异步 · 主AI点单触发，不阻塞',
    pre: '同步 · 在主AI之前跑，会阻塞',
  };
  function unitFieldRowsHtml(fields, unitId) {
    return renderUnitFieldTree(fields, getFieldEditorUi(unitId));
  }

  function unitInlineRowsHtml(fields) {
    return (Array.isArray(fields) ? fields : []).map((f, i) => `
      <div class="u-inl-row" data-iidx="${i}">
        <input type="text" class="u-i-name" value="${esc(f.name || '')}" placeholder="字段名">
        <textarea class="u-i-content" rows="2" placeholder="固定内容">${esc(f.content || '')}</textarea>
        <button class="btn sm u-i-del" title="删除字段">✕</button>
      </div>`).join('');
  }

  function triggerTagHtml(tType, iType, isSteward) {
    const cls = tType === 'auto' ? 'green' : (tType === 'pre' ? 'amber' : 'blue');
    const parts = [`<span class="tag ${cls}">${TRIGGER_LABELS[tType] || '自动触发'} · ${tType === 'pre' ? '同步' : '异步'}</span>`];
    if (iType === 'inline') parts.push('<span class="tag purple">内联</span>');
    if (isSteward) parts.push('<span class="tag amber">管家</span>');
    return parts.join('');
  }

  // 某单元的「决策来源」下拉：自主 + 可归属的管家（按窗口匹配过滤，inline / 管家自身不可被托管）。
  // pre 单元可归属 pre 管家；auto/order 单元可归属 pre 或 post 管家。
  function decisionSourceSelectHtml(unit) {
    const { pre, post } = getStewards();
    const t = unit.trigger && unit.trigger.type;
    const isSteward = unit.impl && unit.impl.type === 'sub' && unit.impl.sub && unit.impl.sub.steward === true;
    // 候选管家（排除自身）
    const candidates = [];
    if (pre && pre.id !== unit.id) {
      if (t === 'pre' || t === 'auto' || t === 'order') candidates.push(pre);
    }
    if (post && post.id !== unit.id) {
      if (t === 'auto' || t === 'order') candidates.push(post);
    }
    const cur = String(unit.decisionSource || 'self');
    const opts = ['<option value="self"' + (cur === 'self' ? ' selected' : '') + '>自主触发</option>']
      .concat(candidates.map(s => {
        const win = s.trigger.type === 'pre' ? '正文前' : '正文后';
        return `<option value="${esc(s.id)}" ${cur === s.id ? 'selected' : ''}>交给「${esc(s.name || s.id)}」(${win}决策)</option>`;
      }));
    // 管家自身或无候选时，下拉只有「自主」（管家不可被托管）
    const disabled = isSteward ? ' disabled title="管家自身不可被托管"' : '';
    return `<select class="u-decision"${disabled}>${opts.join('')}</select>`;
  }

  function unitReturnChipsHtml(unit) {
    const fields = getUnitDeclaredFields(unit);
    if (!fields.length) return '<span class="muted">（还没声明业务字段）</span>';
    const inline = unit && unit.impl && unit.impl.type === 'inline';
    return fields.map(f => {
      const cls = inline ? 'chip one' : (f.type === 'boolean' ? 'chip bool' : 'chip');
      return `<span class="${cls}">${esc(inline ? f.key : outputFieldLabel(f))}</span>`;
    }).join('');
  }

  // 用一句大白话描述这个单元在做什么（随配置实时生成），降低「看不懂」的门槛。
  function unitSummaryHtml(unit) {
    const trig = unit.trigger || {};
    const impl = unit.impl || {};
    const tType = ['auto', 'order', 'pre'].includes(trig.type) ? trig.type : 'auto';
    const iType = impl.type === 'inline' ? 'inline' : 'sub';
    const isSteward = iType === 'sub' && impl.sub && impl.sub.steward === true;
    // 何时
    let when;
    if (tType === 'auto') {
      const n = Number(trig.everyN) || 1;
      when = n > 1 ? `每 <b>${n}</b> 个 AI 楼层` : `<b>每个 AI 楼层</b>`;
      when += '结束后';
    } else if (tType === 'order') {
      const kw = (trig.keyword || '').trim();
      when = kw ? `主 AI 点单 <b>【${esc(kw)}】</b> 时` : `主 AI 点单时`;
    } else {
      when = `<b>主 AI 开写之前</b>`;
    }
    // 做什么
    const fields = getUnitDeclaredFields(unit);
    const n = fields.length;
    let what;
    if (iType === 'inline') {
      what = n ? `直接返回你写好的 <b>${n}</b> 段固定内容` : `直接返回你写好的固定内容`;
    } else if (impl.sub && impl.sub.responseMode === 'json_patch') {
      what = n ? `让副 AI 按 <b>${n}</b> 个业务字段只提交本轮变化` : `让副 AI 只提交本轮变化`;
    } else {
      what = n ? `让副 AI 在后台读正文，产出 <b>${n}</b> 个字段` : `让副 AI 在后台读正文`;
    }
    const steward = isSteward
      ? ` <span class="u-steward-flag">（管家：由它决定本轮还激活哪些单元）</span>`
      : '';
    return `${when}，${what}。${steward}`;
  }

  // 新增单元的「模板」——让用户从常见玩法挑一个改，而不是面对空白表单。
  // 每个 make() 返回一个 unit 雏形，交给 normalizeUnit 补齐。
  const UNIT_TEMPLATES = [
    {
      id: 'auto-sub', title: '后台自动跑', badge: '每轮 · 副AI',
      desc: '每轮对话结束后，副 AI 在后台读正文产出点评/分析。适合做审稿、情绪分析等。',
      make: () => ({
        name: '后台分析', enabled: true,
        trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { apiId: '', presetName: CONFIG.currentPreset || '默认', worldbookProfileId: 'default',
          format: { intro: WAITER_FORMAT_INTRO_DEFAULT, fields: [{ key: 'comment', type: 'string', desc: '给用户看的点评，1-3 句。' }], advanced: false, customText: '' } } },
        timeoutMs: 120000,
      }),
    },
    {
      id: 'order-sub', title: '关键字召回资料', badge: '点单 · 副AI',
      desc: '主 AI 在正文里点单某个关键字时，副 AI 现写一份资料卡（如 NPC、地点）塞回去。',
      make: () => ({
        name: '资料生成', enabled: true,
        trigger: { type: 'order', keyword: '', situation: '' },
        impl: { type: 'sub', sub: { apiId: '', presetName: CONFIG.currentPreset || '默认', worldbookProfileId: 'default',
          format: { intro: WAITER_FORMAT_INTRO_DEFAULT, fields: [{ key: 'content', type: 'string', desc: '生成的资料正文。' }], advanced: false, customText: '' } } },
        timeoutMs: 60000,
      }),
    },
    {
      id: 'order-inline', title: '固定设定注入', badge: '点单 · 固定',
      desc: '主 AI 点单某关键字时，把你预先写好的固定设定（规则/资料）原样塞回去，不调副 API。',
      make: () => ({
        name: '固定设定', enabled: true,
        trigger: { type: 'order', keyword: '', situation: '' },
        impl: { type: 'inline', inline: { fields: [{ name: '设定', content: '' }] } },
        timeoutMs: 60000,
      }),
    },
    {
      id: 'pre-sub', title: '前置备料', badge: '正文前 · 副AI',
      desc: '主 AI 开写之前先暂停，让副 AI 先判断该补充什么资料并同步注入。实时准确，但每轮要等。',
      make: () => ({
        name: '前置备料', enabled: true,
        trigger: { type: 'pre' },
        impl: { type: 'sub', sub: { apiId: '', presetName: CONFIG.currentPreset || '默认', worldbookProfileId: 'default',
          format: { intro: WAITER_FORMAT_INTRO_DEFAULT, fields: [{ key: 'content', type: 'string', desc: '要提前补充给主 AI 的资料。' }], advanced: false, customText: '' } } },
        timeoutMs: 120000,
      }),
    },
  ];

  let _unitTplOpen = false;

  function unitTemplateChooserHtml() {
    return `
      <div class="card" data-role="unitTplChooser" style="border-color:#cbd5e1">
        <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:4px">
          <div style="font-weight:600">挑一个模板开始</div>
          <button class="btn sm" data-act="unitTplCancel">取消</button>
        </div>
        <div class="muted" style="margin-bottom:8px;font-size:12px">选一个最接近你需求的，创建后可随时改。</div>
        <div class="u-tpl-grid">
          ${UNIT_TEMPLATES.map(t => `
            <button class="u-tpl-card" data-act="unitTplPick" data-tpl="${esc(t.id)}">
              <div class="u-tpl-title">${esc(t.title)}<span class="u-tpl-badge">${esc(t.badge)}</span></div>
              <div class="u-tpl-desc">${esc(t.desc)}</div>
            </button>`).join('')}
        </div>
      </div>`;
  }

  function renderUnits() {
    const wrap = $panel && $panel.find('[data-role=unitList]')[0];
    if (!wrap) return;
    const units = getUnits();
    const chooser = _unitTplOpen ? unitTemplateChooserHtml() : '';
    if (!units.length) {
      wrap.innerHTML = chooser + '<div class="card muted">当前没有单元。点击上方“新增单元”从模板开始。</div>';
      renderRecipe();
      return;
    }
    // 记住当前展开的卡，重渲染后恢复（默认折叠）
    const openIds = new Set(Array.from(wrap.querySelectorAll('.card:not(.pm-collapsed)[data-uid]'))
      .map(c => c.getAttribute('data-uid')));
    const apiPool = getApiPool();
    const presetNames = Object.keys(CONFIG.presets || {});
    wrap.innerHTML = chooser + units.map(u => {
      const trig = u.trigger || {};
      const impl = u.impl || {};
      const tType = ['auto', 'order', 'pre'].includes(trig.type) ? trig.type : 'auto';
      const iType = impl.type === 'inline' ? 'inline' : 'sub';
      const sub = impl.sub || {};
      const inline = impl.inline || {};
      const presetOptions = presetNames.length
        ? presetNames.map(n => `<option value="${esc(n)}" ${n === sub.presetName ? 'selected' : ''}>${esc(n)}</option>`).join('')
        : '<option value="">（无预设）</option>';
      const apiOptions = ['<option value="">默认启用 API</option>'].concat(apiPool.map(api =>
        `<option value="${esc(api.id)}" ${api.id === sub.apiId ? 'selected' : ''}>${esc(api.name || api.id)}${api.enabled === false ? '（停用）' : ''}</option>`
      )).join('');
      const isSteward = iType === 'sub' && sub.steward === true;
      // 管家仅 pre/auto 触发可用（order 无独立决策窗口）
      const stewardEligible = iType === 'sub' && (tType === 'pre' || tType === 'auto');
      const retry = u.retry && typeof u.retry === 'object' ? u.retry : { enabled: true, maxRetries: 3 };
      const retryEnabled = retry.enabled !== false;
      const retryN = Number.isFinite(Number(retry.maxRetries)) ? Math.min(10, Math.max(0, Math.floor(Number(retry.maxRetries)))) : 3;
      return `
      <div class="card pm-collapsed" data-uid="${esc(u.id)}">
        <div class="u-card-head">
          <button class="pm-caret" data-act="unitToggle" title="展开/收起">${ICON.caret}</button>
          <input type="text" class="u-name" value="${esc(u.name || '')}" placeholder="单元名称">
          <span class="u-tags">${triggerTagHtml(tType, iType, isSteward)}</span>
          <label class="sw"><input type="checkbox" class="u-en" ${u.enabled !== false ? 'checked' : ''}><span class="tk"></span><span class="th"></span></label>
          <button class="btn sm u-del" data-act="delSpecialist" title="删除单元">✕</button>
        </div>
        <div class="u-cardbody">
        <div class="u-summary">${unitSummaryHtml(u)}</div>

        <div class="u-group">
          <div class="u-group-label">什么时候运行</div>
          <div class="grid2">
            <label class="fld"><span>触发方式</span>
              <select class="u-trigger">${Object.keys(TRIGGER_LABELS).map(k => `<option value="${k}" ${k === tType ? 'selected' : ''}>${TRIGGER_LABELS[k]}</option>`).join('')}</select>
              <span class="u-trigger-hint">${TRIGGER_HINTS[tType]}</span>
            </label>
            <label class="fld u-everyN" style="${tType === 'auto' ? '' : 'display:none'}"><span>执行频率（每 N 个 AI 楼层运行一次，同楼层重生成/滑动不计）</span>
              <input type="number" min="1" class="u-everyn" value="${Number(trig.everyN) || 1}"></label>
            <label class="fld u-order-kw" style="${tType === 'order' ? '' : 'display:none'}"><span>点单关键字</span>
              <input type="text" class="u-keyword" value="${esc(trig.keyword || '')}" placeholder="如：战斗"></label>
            <label class="fld u-order-kw" style="${tType === 'order' ? 'grid-column:1 / -1' : 'display:none'}"><span>触发情境（告诉主 AI 什么时候该点这道菜）</span>
              <input type="text" class="u-situation" value="${esc(trig.situation || '')}" placeholder="如：出现拔剑、临战等征兆时"></label>
          </div>
        </div>

        <div class="u-group">
          <div class="u-group-label">产出什么<span class="u-group-sub">${sub.responseMode === 'json_patch' ? '声明这个单元要维护的数据结构。副 AI 只提交变化，程序按这棵树写入。' : '这些顶层字段就是本轮产出，输出模块用 {{字段名}} 引用。'}</span></div>
          <label class="fld">
            <select class="u-impl">
              <option value="sub" ${iType === 'sub' ? 'selected' : ''}>让副 AI 在后台现写</option>
              <option value="inline" ${iType === 'inline' ? 'selected' : ''}>用我写好的固定内容</option>
            </select></label>
          <div class="u-sub u-sub-cfg-fields" style="${iType === 'sub' ? '' : 'display:none'};margin-top:12px">
            <div class="row" style="justify-content:space-between;align-items:center">
              <span style="font-size:12px;font-weight:600;color:var(--text-2)">${sub.responseMode === 'json_patch' ? '业务字段树' : '返回字段'}</span>
              <button class="btn sm u-f-add" title="新增字段" style="${getFieldEditorUi(u.id).view === 'json' ? 'display:none' : ''}">${getFieldEditorUi(u.id).focus.length ? '+ 子字段' : '+ 字段'}</button>
            </div>
            <div class="u-fields" style="margin-top:8px">${unitFieldRowsHtml(sub.format && sub.format.fields, u.id)}</div>
          </div>
          <div class="u-sub u-inl-cfg" style="${iType === 'inline' ? '' : 'display:none'};margin-top:12px">
            <div class="u-inl-fields">${unitInlineRowsHtml(inline.fields)}</div>
            <button class="btn sm u-i-add" title="新增字段" style="border-style:dashed;margin-top:8px">+ 新增固定字段</button>
          </div>
        </div>

        <div class="u-adv">
          <button class="u-adv-toggle" data-act="unitAdvToggle">${ICON.caret}<span>高级设置</span></button>
          <div class="u-adv-body">
            <label class="rx-chk u-steward-row" style="${stewardEligible ? '' : 'display:none'};margin-bottom:12px">
              <input type="checkbox" class="u-steward" ${isSteward ? 'checked' : ''}>
              <span>设为管家（由它看上下文决定本轮激活哪些受管单元；${tType === 'pre' ? '正文前' : '正文后'}决策，同窗口至多一个）</span>
            </label>
            <div class="u-sub u-sub-cfg-adv" style="${iType === 'sub' ? '' : 'display:none'}">
              <div class="grid2">
                <label class="fld"><span>执行 API</span><select class="u-api">${apiOptions}</select></label>
                <label class="fld"><span>提示词预设</span><select class="u-preset">${presetOptions}</select></label>
                <label class="fld"><span>响应模式</span><select class="u-response-mode">${['text','json','dual_block','json_patch'].map(mode => `<option value="${mode}" ${sub.responseMode === mode ? 'selected' : ''}>${mode}</option>`).join('')}</select></label>
                <label class="fld"><span>上下文楼层（喂给副 AI 的最近正文轮数）</span><input type="number" min="1" class="u-ctxturns" value="${Number(sub.contextTurns) || 6}"></label>
              </div>
            </div>
            <div class="grid2" style="margin-top:12px">
              <label class="fld u-decision-fld" style="${iType === 'sub' && !isSteward ? '' : 'display:none'}"><span>决策来源（谁决定本轮是否激活它）</span>
                ${decisionSourceSelectHtml(u)}</label>
              <label class="fld"><span>超时(ms)</span><input type="number" min="1000" class="u-timeout" value="${esc(u.timeoutMs || 120000)}"></label>
            </div>
            <div class="grid2 u-retry-row" style="${iType === 'sub' ? 'margin-top:12px' : 'display:none'}">
              <label class="rx-chk" style="align-self:end;margin:0 0 8px">
                <input type="checkbox" class="u-retry-en" ${retryEnabled ? 'checked' : ''}>
                <span>失败重试（网络/超时/解析失败时再试）</span>
              </label>
              <label class="fld"><span>重试次数（首次失败后再试几次）</span>
                <input type="number" min="0" max="10" class="u-retry-n" value="${esc(retryN)}" ${retryEnabled ? '' : 'disabled'}></label>
            </div>
          </div>
        </div>

        <div class="u-sep"></div>
        <div class="muted">业务字段：<span class="u-ret">${unitReturnChipsHtml(u)}</span></div>
        </div>
      </div>`;
    }).join('');
    openIds.forEach(id => {
      const card = wrap.querySelector(`[data-uid="${cssEscape(id)}"]`);
      if (card) card.classList.remove('pm-collapsed');
    });
    renderRecipe();
  }

  // ---- 渲染：主 API 菜谱（只读，自动生成）----
  function renderRecipe() {
    const wrap = $panel && $panel.find('[data-role=recipeView]')[0];
    if (!wrap) return;
    const recipe = buildRecipe();
    if (!recipe.length) {
      wrap.innerHTML = '<div class="muted">暂无可点单的「关键字触发」单元。新增一个「关键字触发」单元后，会自动出现在这里。</div>';
      return;
    }
    wrap.innerHTML = recipe.map(r =>
      `<div class="recipe-item"><span class="recipe-kw">【点单:${esc(r.keyword)}】</span><span class="muted">${esc(r.situation || '（未填触发情境）')}</span></div>`
    ).join('');
  }

  // ---- 渲染：橱窗（自定义 HTML 页面预览） ----
  // 空状态背景使用面板内容区的浅色（--bg: #f4f5f7），与面板整体一致
  const EMPTY_SHOWCASE_HTML = '<!doctype html><html><body style="margin:0;background:#f4f5f7;color:#6b7280;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;text-align:center;padding:24px;box-sizing:border-box">橱窗页面为空。点右上角 ⋯ 再选「编辑」，粘贴你的页面 HTML。</body></html>';
  let _lastShowcaseSrcdoc = null;

  function ensureShowcaseHtml() {
    const html = CONFIG && typeof CONFIG.showcaseHtml === 'string' ? CONFIG.showcaseHtml : '';
    return html;
  }

  function paintShowcase(options = {}) {
    if (!$panel) return;
    const ta = $panel.find('[data-cfg="showcaseHtml"]')[0];
    if (ta && ta.value !== ensureShowcaseHtml()) ta.value = ensureShowcaseHtml();
    const wrap = $panel.find('[data-role=showcasePreview]')[0];
    if (!wrap) return;
    try { installAcuStageBridge(); } catch (_) {}
    const html = ensureShowcaseHtml();
    const srcdoc = html || EMPTY_SHOWCASE_HTML;
    if (!options.force && _lastShowcaseSrcdoc === srcdoc && wrap.querySelector('iframe')) return;
    _lastShowcaseSrcdoc = srcdoc;
    const doc = wrap.ownerDocument || document;
    const frame = doc.createElement('iframe');
    frame.srcdoc = srcdoc;
    wrap.innerHTML = '';
    wrap.appendChild(frame);
  }

  function renderShowcase(options = {}) {
    if (!$panel) return;
    Promise.resolve(ensureDbLoaded({ immediate: true }))
      .catch(() => {})
      .then(() => paintShowcase(options));
  }

  function setShowcaseToolsOpen(open) {
    if (!$panel) return;
    const el = $panel[0].querySelector('[data-role="showcaseActions"]');
    if (!el) return;
    el.classList.toggle('open', !!open);
    const tog = el.querySelector('[data-act="showcaseTools"]');
    if (tog) tog.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  // 橱窗编辑抽屉开合
  function setShowcaseEditing(open) {
    if (!$panel) return;
    const sec = $panel[0].querySelector('.sc-sec');
    if (sec) sec.classList.toggle('editing', !!open);
    setShowcaseToolsOpen(!!open);
    if (open) {
      const ta = $panel[0].querySelector('[data-cfg="showcaseHtml"]');
      if (ta) { ta.value = ensureShowcaseHtml(); ta.focus(); }
    }
  }


  // ---- 渲染：数据库表视图（unit-field-store Req 12）----
  // 纯展示：表列表（表名 + 行数）+ 选表详情（列定义标主键 + 行记录表格）。空库渲染空状态不报错。
  let _dbSelectedTable = '';
  let _dbCreateOpen = null;
  let _dbEditingTable = '';
  let _dbAutoTab = 'writes';
  let _dbDetailTab = 'records';
  let _dbOpenViewEditorId = '';

  function syncDbAutoTab() {
    if (!$panel || !$panel[0]) return;
    const root = $panel[0];
    root.querySelectorAll('.db-auto-tab').forEach(btn => {
      const on = btn.getAttribute('data-auto-tab') === _dbAutoTab;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const writes = root.querySelector('[data-role="dbAutoWrites"]');
    const views = root.querySelector('[data-role="dbAutoViews"]');
    const bindings = root.querySelector('[data-role="dbAutoBindings"]');
    if (writes) writes.hidden = _dbAutoTab !== 'writes';
    if (views) views.hidden = _dbAutoTab !== 'views';
    if (bindings) bindings.hidden = _dbAutoTab !== 'bindings';
  }

  function syncDbDetailTab() {
    if (!$panel || !$panel[0]) return;
    const root = $panel[0];
    const tab = _dbDetailTab === 'fields' ? 'fields' : 'records';
    root.querySelectorAll('.db-detail-tab').forEach(btn => {
      const on = btn.getAttribute('data-detail-tab') === tab;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const records = root.querySelector('[data-role="dbDetailRecords"]');
    const fields = root.querySelector('[data-role="dbDetailFields"]');
    if (records) records.hidden = tab !== 'records';
    if (fields) fields.hidden = tab !== 'fields';
  }

  async function projectWorldbookBindings(options = {}) {
    try { await ensureDbLoaded({ immediate: true }); } catch (_) {}
    const book = String(await (async () => {
      try { return await ensureCharPrimaryBook({ force: true }); }
      catch (_) { return ''; }
    })() || '').trim() || String((() => { try { return getDbBookName(); } catch (_) { return ''; } })() || '').trim();
    const targetEl = $panel && $panel.find('[data-role=wbProjectionTarget]')[0];
    if (targetEl) {
      targetEl.textContent = book
        ? `映射写入：角色卡主世界书「${book}」`
        : '映射写入：当前角色没有主世界书';
    }
    if (!book) {
      if (options.toastResult) toast('当前角色没有主世界书，映射条目写不进去');
      return null;
    }
    try {
      const result = await syncWorldbookBindingKeys({ tables: [], source: options.source || 'manual' });
      if (options.toastResult) {
        const rows = (result && result.results) || [];
        const written = rows.filter(item => item && item.ok && !item.skipped).length;
        if (!isWorldbookProjectionEnabled()) toast('已在酒馆里停用全部映射条目，条目还在');
        else if (rows.some(item => item && item.reason === 'no-book')) toast('同步失败：没有主世界书');
        else toast(written ? `已同步 ${written} 条映射到「${book}」` : `已同步映射到「${book}」`);
      }
      return result;
    } catch (e) {
      if (options.toastResult) toast('同步映射失败：' + (e && e.message || e));
      return null;
    }
  }

  function getPanelDatabase() {
    let db;
    try { db = getAcuDb(); } catch (_) { db = null; }
    try { return applyTableDefinitions(db, getSchemeTableDefinitions(getScheme())); }
    catch (_) { return db; }
  }

  function setSchemeTablePersistLevel(tableName, persistLevel) {
    const name = String(tableName || '').trim();
    const level = persistLevel === 'character' ? 'character' : 'chat';
    if (!name) return;
    const scheme = getScheme();
    if (!scheme.database || typeof scheme.database !== 'object') scheme.database = { tables: [] };
    if (!Array.isArray(scheme.database.tables)) scheme.database.tables = [];
    let def = scheme.database.tables.find(item => item && item.name === name);
    if (!def) {
      const live = getPanelDatabase() && getPanelDatabase().tables && getPanelDatabase().tables[name];
      def = {
        name,
        primaryKey: live && live.primaryKey || 'name',
        columns: live && Array.isArray(live.columns) ? live.columns.map(col => ({ name: col.name, type: col.type })) : [{ name: 'name', type: 'string' }],
        persistLevel: level,
      };
      scheme.database.tables.push(def);
    } else {
      def.persistLevel = level;
    }
    CONFIG.database = scheme.database;
    saveConfig();
  }

  function renderDbPanel() {
    if (!$panel) return;
    const listWrap = $panel.find('[data-role=dbTableList]')[0];
    if (!listWrap) return;
    const db = getPanelDatabase();
    const tables = db && db.tables || {};
    const names = Object.keys(tables);
    if (!_dbSelectedTable || !tables[_dbSelectedTable]) _dbSelectedTable = names[0] || '';
    const primaryBook = String(_charPrimaryBook || '').trim();
    const chatId = (() => { try { return getActiveChatId(); } catch (_) { return ''; } })();
    const persistLevels = Object.fromEntries((() => {
      try { return getSchemeTableDefinitions(getScheme()).map(item => [item.name, item.persistLevel || 'chat']); }
      catch (_) { return []; }
    })());
    const detailHtml = _dbSelectedTable ? dbTableDetailHtml(tables[_dbSelectedTable], persistLevels[_dbSelectedTable] || 'chat') : dbTableDetailHtml(null);
    listWrap.innerHTML = databaseEditorHtml(db, databasePersistenceInfo({ primaryBook, chatId }), {
      selectedTable: _dbSelectedTable,
      createOpen: _dbCreateOpen === null ? !names.length : _dbCreateOpen,
      detailHtml,
      tableDefinition: _dbEditingTable && tables[_dbEditingTable] || null,
      persistLevels,
    });
    syncDbCreateForm(listWrap.querySelector('[data-db-create]'));

    const writes = getDataWrites();
    const writeWrap = $panel.find('[data-role=dataWriteList]')[0];
    if (writeWrap) writeWrap.innerHTML = writes.map(item => {
      const unit = getUnitById(item.sourceUnitId);
      const target = item.placement === 'db_table'
        ? (item.dbTarget && item.dbTarget.rowMode === 'batch' ? '批量写入数据库' : '写入一条数据库记录')
        : '写入世界书条目';
      return `<article class="db-config-card" data-write-id="${attrEsc(item.id)}"><div class="db-config-summary"><span class="db-config-icon">↓</span><span><strong>${esc(item.name || '未命名写入规则')}</strong><small>${esc((unit && unit.name) || '未选择来源单元')} → ${esc(target)}</small></span><button class="btn sm danger" data-act="deleteDataWrite" data-id="${attrEsc(item.id)}">删除</button></div><details><summary>高级 JSON 配置</summary><textarea class="data-write-json" rows="7">${esc(JSON.stringify(item, null, 2))}</textarea><button class="btn sm" data-act="saveDataWrite" data-id="${attrEsc(item.id)}">保存高级配置</button></details></article>`;
    }).join('') || `<div class="db-sub-empty"><span>↓</span><strong>暂无写入规则</strong><small>可以让配置助手建立，或在这里新增高级配置。</small></div>`;

    const dbWrites = writes.filter(item => item && item.placement === 'db_table');
    const dryRunWrap = $panel.find('[data-role=dbDryRunPanel]')[0];
    if (dryRunWrap) dryRunWrap.innerHTML = `<div class="db-dry-run"><div class="db-dry-run-head"><span><strong>写入预演</strong><small>不保存数据，只检查规则将会修改哪些表。</small></span><div class="row"><select data-role="dbDryRunModule" ${dbWrites.length ? '' : 'disabled'}>${dbWrites.map(item => `<option value="${esc(item.id)}">${esc(item.name || item.id)}</option>`).join('') || '<option>暂无数据库写入规则</option>'}</select><button class="btn sm" data-act="dbDryRun" ${dbWrites.length ? '' : 'disabled'}>预览写入</button></div></div><pre data-role="dbDryRunResult" class="debug-pre db-dry-run-result"></pre></div>`;

    const viewWrap = $panel.find('[data-role=dataViewList]')[0];
    if (viewWrap) {
      const views = getDataViews();
      viewWrap.innerHTML = views.map(view => dataViewCardHtml(view)).join('')
        || `<div class="db-sub-empty"><span>◇</span><strong>暂无命名视图</strong><small>将常用查询保存为稳定的读取入口。</small></div>`;
      if (_dbOpenViewEditorId) {
        const openEditor = viewWrap.querySelector(`[data-view-id="${cssEscape(_dbOpenViewEditorId)}"] [data-role="dataViewVisual"]`);
        if (openEditor) openEditor.open = true;
      }
    }

    const bindWrap = $panel.find('[data-role=worldbookBindingList]')[0];
    if (bindWrap) {
      const bindings = getWorldbookBindings();
      let db = null;
      try { db = getAcuDb(); } catch (_) { db = null; }
      const views = getDataViews();
      const persistLevels = Object.fromEntries((() => {
        try { return getSchemeTableDefinitions(getScheme()).map(item => [item.name, item.persistLevel || 'chat']); }
        catch (_) { return []; }
      })());
      bindWrap.innerHTML = bindings.map(item => worldbookBindingCardHtml(item, db, views, { persistLevels })).join('')
        || `<div class="db-sub-empty"><span>🔑</span><strong>暂无世界书绑定</strong><small>点「+ 新增绑定」写入方案；绿灯需指定表与字段。</small></div>`;
    }
    const master = $panel.find('[data-role=wbProjectionMaster]')[0];
    if (master) master.checked = isWorldbookProjectionEnabled();
    const targetEl = $panel.find('[data-role=wbProjectionTarget]')[0];
    if (targetEl) {
      const book = String(_charPrimaryBook || (() => { try { return getDbBookName(); } catch (_) { return ''; } })() || '').trim();
      targetEl.textContent = book ? `映射写入：角色卡主世界书「${book}」` : '映射写入：还没读到角色卡主世界书，点「立即同步」会再探一次';
    }
    syncDbAutoTab();
    syncDbDetailTab();
    const rollbackBtn = $panel.find('[data-role=dbRollbackBtn]')[0];
    if (rollbackBtn) {
      const canUndo = (() => { try { return hasDbUndo(); } catch (_) { return false; } })();
      rollbackBtn.disabled = !canUndo;
      rollbackBtn.title = canUndo ? '恢复到上一次写入前的数据库' : '没有可回滚的上次更新';
    }
  }

  function dataViewCardHtml(view) {
    const id = String(view && view.id || '');
    const name = String(view && view.name || '未命名视图');
    const macro = `{{acu_view::${id}}}`;
    let db = null;
    try { db = getAcuDb(); } catch (_) { db = null; }
    return `<article class="db-config-card db-view-card" data-view-id="${attrEsc(id)}">
      <div class="db-config-summary">
        <span class="db-config-icon">◇</span>
        <span>
          <strong>${esc(name)}</strong>
        </span>
        <div class="db-config-actions">
          <button class="btn sm" data-act="previewDataView" data-role="previewDataViewBtn" data-id="${attrEsc(id)}">预览</button>
          <button class="btn sm" data-act="copyDataViewMacro" data-id="${attrEsc(id)}" title="复制到剪贴板">复制宏</button>
          <button class="btn sm danger" data-act="deleteDataView" data-id="${attrEsc(id)}">删除</button>
        </div>
      </div>
      <div class="db-view-meta">
        <code class="db-view-macro">${esc(macro)}</code>
      </div>
      <div class="db-view-preview-wrap" data-role="dataViewPreviewWrap" hidden>
        <div class="db-view-preview-head">
          <strong>预览结果</strong>
          <span data-role="dataViewPreviewMeta"></span>
          <button type="button" class="btn sm" data-act="copyDataViewPreview" data-id="${attrEsc(id)}">复制</button>
          <button type="button" class="btn sm" data-act="previewDataView" data-id="${attrEsc(id)}">收起</button>
        </div>
        <pre class="db-view-preview" data-role="dataViewPreview" data-id="${attrEsc(id)}"></pre>
      </div>
      ${dataViewVisualEditorHtml(view, db, { open: _dbOpenViewEditorId === id })}
      <details class="db-view-advanced">
        <summary>高级 JSON</summary>
        <textarea class="data-view-json" rows="8">${esc(JSON.stringify(view, null, 2))}</textarea>
        <button class="btn sm" data-act="saveDataView" data-id="${attrEsc(id)}">保存高级配置</button>
      </details>
    </article>`;
  }

  function refreshDvFieldPicker(picker) {
    if (!picker) return;
    const checks = Array.from(picker.querySelectorAll('[data-dv-select]'));
    checks.forEach(el => {
      const row = el.closest('.dv-field-row');
      if (row) row.classList.toggle('is-on', !!el.checked);
    });
  }

  function setDataViewPreviewOpen(card, open) {
    if (!card) return;
    const wrap = card.querySelector('[data-role="dataViewPreviewWrap"]');
    const btn = card.querySelector('[data-role="previewDataViewBtn"]');
    if (wrap) wrap.hidden = !open;
    if (btn) btn.textContent = open ? '收起预览' : '预览';
  }

  function previewDataViewOutput(viewId) {
    const views = getDataViews();
    const saved = views.find(item => item && item.id === viewId);
    const card = $panel && $panel[0] && $panel[0].querySelector(`[data-view-id="${cssEscape(viewId)}"]`);
    const wrap = card && card.querySelector('[data-role="dataViewPreviewWrap"]');
    const target = card && card.querySelector('[data-role="dataViewPreview"]');
    const metaEl = card && card.querySelector('[data-role="dataViewPreviewMeta"]');
    if (!saved) { toast('找不到该视图'); return; }
    if (!target || !wrap) return;
    if (!wrap.hidden) {
      setDataViewPreviewOpen(card, false);
      target.textContent = '';
      if (metaEl) metaEl.textContent = '';
      return;
    }
    const view = card ? readDataViewFromEditor(card, saved) : saved;
    const format = String(view && view.serializer && view.serializer.format || 'yaml');
    let db;
    try { db = getAcuDb(); } catch (_) { db = null; }
    if (!db) {
      setDataViewPreviewOpen(card, true);
      if (metaEl) metaEl.textContent = '';
      target.textContent = '当前没有可用数据库快照。';
      return;
    }
    try {
      const result = executeDataView(db, view, {}, { revision: Number(db.revision) || 0 });
      const text = serializeDataView(result, Object.assign({}, view.serializer || {}, { includeMeta: false }));
      if (metaEl) metaEl.textContent = `${format.toUpperCase()} · 命中 ${result.total || 0} 行 · ${String(text || '').length} 字`;
      target.textContent = text
        ? text
        : '（空结果：当前库没有命中记录，或全部被 omitEmpty 清掉了）';
      setDataViewPreviewOpen(card, true);
      wrap.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (e) {
      setDataViewPreviewOpen(card, true);
      if (metaEl) metaEl.textContent = '失败';
      target.textContent = '预览失败：' + (e && e.message || e);
    }
  }

  function syncDbCreateForm(form) {
    if (!form) return { name: '', primaryKey: '', columns: [] };
    const rows = Array.from(form.querySelectorAll('[data-db-column]'));
    rows.forEach(row => {
      const remove = row.querySelector('[data-act=dbRemoveColumn]');
      if (remove) remove.disabled = rows.length <= 1;
    });
    const columns = rows.map(row => ({
      name: String(row.querySelector('[data-db-column-name]') && row.querySelector('[data-db-column-name]').value || '').trim(),
      type: String(row.querySelector('[data-db-column-type]') && row.querySelector('[data-db-column-type]').value || 'string'),
    }));
    const primaryRow = rows.find(row => row.querySelector('[data-db-column-primary]') && row.querySelector('[data-db-column-primary]').checked) || rows[0];
    const primaryInput = primaryRow && primaryRow.querySelector('[data-db-column-name]');
    const primaryKey = String(primaryInput && primaryInput.value || '').trim();
    const pk = form.querySelector('[data-db-create-pk]');
    const json = form.querySelector('[data-db-create-columns]');
    if (pk) pk.value = primaryKey;
    if (json) json.value = JSON.stringify(columns);
    return {
      name: String(form.querySelector('[data-db-create-name]') && form.querySelector('[data-db-create-name]').value || '').trim(),
      primaryKey,
      columns,
    };
  }

  async function commitDatabaseUi(nextDatabase, successText) {
    const before = structuredCloneSafe(getAcuDb());
    const ok = await persistAcuDb(nextDatabase);
    if (!ok) { setAcuDb(before); toast('\u6570\u636e\u5e93\u6301\u4e45\u5316\u5931\u8d25\uff0c\u5df2\u6062\u590d\u63d0\u4ea4\u524d\u72b6\u6001'); return false; }
    toast(successText); renderDbPanel(); return true;
  }

  function dbTableDetailHtml(table, persistLevel = 'chat') {
    if (!table) return `<div class="db-detail-empty"><div class="db-empty-icon">▦</div><strong>选择一张数据表</strong><span>从左侧选择数据表，即可查看字段和行记录。</span><button class="btn primary" data-act="dbToggleCreate">+ 新建数据表</button></div>`;
    const cols = Array.isArray(table.columns) ? table.columns : [];
    const pk = table.primaryKey || '';
    const rowsObj = table.rows && typeof table.rows === 'object' ? table.rows : {};
    const rowKeys = Object.keys(rowsObj);
    const level = persistLevel === 'character' ? 'character' : 'chat';
    const typeLabels = { string: '文本', number: '数字', boolean: '是 / 否', array: '数组', object: '对象' };
    const schema = cols.map(column => `<button type="button" class="db-schema-chip ${column.name === pk ? 'is-primary' : ''}" data-act="dbOpenColumnInfo" data-table="${esc(table.name)}" data-col="${attrEsc(column.name)}"><b>${esc(column.name)}</b><em>${esc(typeLabels[column.type] || column.type || 'string')}</em>${column.name === pk ? '<i>主键</i>' : ''}</button>`).join('');
    const colHead = cols.map(column => `<th><span>${esc(column.name)}</span><small>${esc(typeLabels[column.type] || column.type || 'string')}</small></th>`).join('');
    const fmtCell = (value, rowKey, column) => {
      const colName = column && column.name || '';
      const openAttrs = `type="button" class="db-cell-open" data-act="dbOpenField" data-table="${esc(table.name)}" data-key="${attrEsc(rowKey)}" data-col="${attrEsc(colName)}"`;
      if (value == null || value === '') return `<span class="db-cell-empty">—</span>`;
      if (typeof value === 'boolean') return `<button ${openAttrs}><span class="db-cell-preview">${value ? '是' : '否'}</span></button>`;
      if (typeof value === 'number') return `<button ${openAttrs}><span class="db-cell-preview">${esc(String(value))}</span></button>`;
      if (typeof value === 'string') {
        const compact = value.length > 36 ? `${value.slice(0, 36)}…` : value;
        const hint = value.length > 36 ? '<em>查看</em>' : '';
        return `<button ${openAttrs}><span class="db-cell-preview">${esc(compact)}</span>${hint}</button>`;
      }
      if (Array.isArray(value)) {
        return `<button ${openAttrs}><span class="db-cell-preview">数组 · ${value.length} 项</span><em>查看</em></button>`;
      }
      const keys = value && typeof value === 'object' ? Object.keys(value).length : 0;
      return `<button ${openAttrs}><span class="db-cell-preview">对象 · ${keys} 键</span><em>查看</em></button>`;
    };
    const bodyRows = rowKeys.length
      ? rowKeys.map(key => `<tr>${cols.map(column => `<td>${fmtCell(rowsObj[key][column.name], key, column)}</td>`).join('')}<td class="db-row-actions"><button class="btn sm danger" data-act="dbDeleteRow" data-table="${esc(table.name)}" data-key="${attrEsc(key)}">删除</button></td></tr>`).join('')
      : `<tr><td colspan="${Math.max(1, cols.length + 1)}"><div class="db-record-empty">这张表还没有记录</div></td></tr>`;
    return `<div class="db-detail-view">
      <div class="db-detail-head">
        <div>
          <h3>${esc(table.name)}</h3>
          <p>${rowKeys.length} 条记录 · ${cols.length} 个字段${pk ? ` · 主键 ${esc(pk)}` : ''}</p>
        </div>
        <div class="db-detail-actions">
          <div class="db-persist-seg" role="radiogroup" aria-label="保存范围">
            <button type="button" class="db-persist-opt ${level === 'chat' ? 'on' : ''}" data-act="dbPersistLevel" data-table="${esc(table.name)}" data-level="chat" aria-pressed="${level === 'chat' ? 'true' : 'false'}" title="写入世界书活库，并在当前聊天楼层留下备份">当前聊天</button>
            <button type="button" class="db-persist-opt ${level === 'character' ? 'on' : ''}" data-act="dbPersistLevel" data-table="${esc(table.name)}" data-level="character" aria-pressed="${level === 'character' ? 'true' : 'false'}" title="写入角色卡主世界书隐藏条目，跨聊天共用">跨聊天</button>
          </div>
          <button class="btn sm" data-act="dbEditSchema" data-table="${esc(table.name)}">修改表结构</button>
        </div>
      </div>
      <div class="db-detail-tabs" role="tablist">
        <button type="button" class="db-detail-tab on" data-act="dbDetailTab" data-detail-tab="records" role="tab" aria-selected="true">行记录</button>
        <button type="button" class="db-detail-tab" data-act="dbDetailTab" data-detail-tab="fields" role="tab" aria-selected="false">字段</button>
      </div>
      <section class="db-detail-pane" data-role="dbDetailRecords">
        <div class="db-records-head"><small>点击单元格可在右侧查看完整内容</small></div>
        <div class="db-record-table-wrap"><table class="db-record-table"><thead><tr>${colHead}<th>操作</th></tr></thead><tbody>${bodyRows}</tbody></table></div>
      </section>
      <section class="db-detail-pane" data-role="dbDetailFields" hidden>
        <div class="db-schema-overview"><div>${schema || '<span class="muted">暂无字段</span>'}</div></div>
      </section>
      <aside class="db-field-drawer" data-role="dbFieldDrawer" hidden>
        <div class="db-field-drawer-head">
          <div>
            <strong data-role="dbFieldDrawerTitle">字段</strong>
            <small data-role="dbFieldDrawerMeta"></small>
          </div>
          <button type="button" class="db-field-drawer-close" data-act="dbCloseFieldDrawer" title="关闭">×</button>
        </div>
        <pre class="db-field-drawer-body" data-role="dbFieldDrawerBody"></pre>
        <div class="db-field-drawer-actions">
          <button type="button" class="btn sm" data-act="dbCopyFieldDrawer">复制</button>
          <button type="button" class="btn sm" data-act="dbCloseFieldDrawer">关闭</button>
        </div>
      </aside>
    </div>`;
  }

  function formatDbFieldValue(value) {
    if (value == null || value === '') return '（空）';
    if (typeof value === 'boolean') return value ? '是' : '否';
    if (typeof value === 'number' || typeof value === 'string') return String(value);
    try { return JSON.stringify(value, null, 2); } catch (_) { return String(value); }
  }

  function openDbFieldDrawer(tableName, rowKey, colName) {
    if (!$panel || !$panel[0]) return;
    const detail = $panel[0].querySelector('[data-role="dbTableDetail"] .db-detail-view')
      || $panel[0].querySelector('.db-detail-view');
    const drawer = detail && detail.querySelector('[data-role="dbFieldDrawer"]');
    if (!drawer) return;
    const db = getPanelDatabase();
    const table = db && db.tables && db.tables[tableName];
    const row = table && table.rows && table.rows[rowKey];
    const value = row ? row[colName] : undefined;
    const col = Array.isArray(table && table.columns)
      ? table.columns.find(item => item && item.name === colName)
      : null;
    const typeLabels = { string: '文本', number: '数字', boolean: '是 / 否', array: '数组', object: '对象' };
    const typeLabel = typeLabels[col && col.type] || (col && col.type) || (Array.isArray(value) ? '数组' : (value && typeof value === 'object' ? '对象' : typeof value || '文本'));
    const title = drawer.querySelector('[data-role="dbFieldDrawerTitle"]');
    const meta = drawer.querySelector('[data-role="dbFieldDrawerMeta"]');
    const body = drawer.querySelector('[data-role="dbFieldDrawerBody"]');
    if (title) title.textContent = colName || '字段';
    if (meta) meta.textContent = `${tableName} / ${rowKey} · ${typeLabel}`;
    if (body) body.textContent = formatDbFieldValue(value);
    drawer.hidden = false;
    detail && detail.classList.add('has-drawer');
  }

  function closeDbFieldDrawer() {
    if (!$panel || !$panel[0]) return;
    const detail = $panel[0].querySelector('.db-detail-view');
    const drawer = detail && detail.querySelector('[data-role="dbFieldDrawer"]');
    if (drawer) {
      drawer.hidden = true;
      const body = drawer.querySelector('[data-role="dbFieldDrawerBody"]');
      if (body) body.textContent = '';
    }
    if (detail) detail.classList.remove('has-drawer');
  }

  function openDbColumnInfo(tableName, colName) {
    if (!$panel || !$panel[0]) return;
    const db = getPanelDatabase();
    const table = db && db.tables && db.tables[tableName];
    const col = Array.isArray(table && table.columns)
      ? table.columns.find(item => item && item.name === colName)
      : null;
    if (!col) return;
    const typeLabels = { string: '文本', number: '数字', boolean: '是 / 否', array: '数组', object: '对象' };
    const isPk = table.primaryKey === colName;
    const detail = $panel[0].querySelector('.db-detail-view');
    const drawer = detail && detail.querySelector('[data-role="dbFieldDrawer"]');
    if (!drawer) return;
    const title = drawer.querySelector('[data-role="dbFieldDrawerTitle"]');
    const meta = drawer.querySelector('[data-role="dbFieldDrawerMeta"]');
    const body = drawer.querySelector('[data-role="dbFieldDrawerBody"]');
    if (title) title.textContent = colName;
    if (meta) meta.textContent = `${tableName} · ${typeLabels[col.type] || col.type || '文本'}${isPk ? ' · 主键' : ''}`;
    if (body) {
      const samples = Object.keys(table.rows || {}).slice(0, 8).map(key => {
        const value = table.rows[key][colName];
        const text = formatDbFieldValue(value);
        const short = text.length > 120 ? `${text.slice(0, 120)}…` : text;
        return `${key}: ${short}`;
      });
      body.textContent = samples.length
        ? `字段说明\n类型：${typeLabels[col.type] || col.type || '文本'}${isPk ? '\n主键：是' : ''}\n\n示例值\n${samples.join('\n\n')}`
        : `字段说明\n类型：${typeLabels[col.type] || col.type || '文本'}${isPk ? '\n主键：是' : ''}\n\n（暂无行数据）`;
    }
    drawer.hidden = false;
    detail && detail.classList.add('has-drawer');
  }

  // ---- 渲染：自定义正则列表 ----
  function renderRegexList() {
    const wrap = $panel && $panel.find('[data-role=regexList]')[0];
    if (!wrap) return;
    const cards = getRegexes();
    if (!cards.length) {
      wrap.innerHTML = `<div class="rx-empty">还没有正则。点击右上角"新建"或"导入正则"添加。</div>`;
      return;
    }
    wrap.innerHTML = cards.map(c => {
      const builtin = isBuiltinRegex(c);
      return `
      <div class="rx-row" data-rid="${esc(c.id)}">
        <span class="rx-grip" title="拖动排序">${ICON.grip}</span>
        <label class="sw" title="启用"><input type="checkbox" class="rx-en" ${c.disabled ? '' : 'checked'}><span class="tk"></span><span class="th"></span></label>
        <div class="rx-name ${c.disabled ? 'off' : ''}">${esc(c.scriptName || '未命名正则')}${builtin ? ' <span class="rx-tag">内置</span>' : ''}</div>
        <div class="rx-acts">
          <button class="rx-ico" data-act="rxExport" title="导出">${ICON.exp}</button>
          <button class="rx-ico" data-act="rxEdit" title="编辑">${ICON.edit}</button>
          ${builtin ? '' : `<button class="rx-ico danger" data-act="rxDel" title="删除">${ICON.del}</button>`}
        </div>
      </div>`;
    }).join('');
  }

  // ---- 正则编辑弹窗 ----
  let _editingRegexId = null;
  function openRegexEditor(id) {
    const modal = $panel && $panel.find('[data-role=regexModal]')[0];
    if (!modal) return;
    const card = findRegexCard(id);
    if (!card) return;
    _editingRegexId = id;
    const setF = (name, val) => {
      const el = modal.querySelector(`.rx-f[data-f="${name}"]`);
      if (!el) return;
      if (el.type === 'checkbox') el.checked = !!val;
      else el.value = (val === null || val === undefined) ? '' : val;
    };
    setF('scriptName', card.scriptName);
    setF('findRegex', card.findRegex);
    setF('replaceString', card.replaceString);
    setF('trimStrings', (card.trimStrings || []).join('\n'));
    setF('disabled', card.disabled);
    setF('runOnEdit', card.runOnEdit);
    setF('substituteRegex', String(card.substituteRegex || 0));
    setF('markdownOnly', card.markdownOnly);
    setF('promptOnly', card.promptOnly);
    setF('minDepth', card.minDepth);
    setF('maxDepth', card.maxDepth);
    const pl = Array.isArray(card.placement) ? card.placement : [];
    modal.querySelectorAll('.rx-pl').forEach(cb => { cb.checked = pl.includes(Number(cb.value)); });
    modal.classList.add('open');
  }
  function closeRegexEditor() {
    const modal = $panel && $panel.find('[data-role=regexModal]')[0];
    if (modal) modal.classList.remove('open');
    _editingRegexId = null;
  }
  function saveRegexEditor() {
    const modal = $panel && $panel.find('[data-role=regexModal]')[0];
    if (!modal) return;
    const getF = (name) => modal.querySelector(`.rx-f[data-f="${name}"]`);
    const card = findRegexCard(_editingRegexId);
    if (!card) { closeRegexEditor(); return; }
    const num = (el) => { const v = el && el.value.trim(); return v === '' ? null : Number(v); };
    card.scriptName = getF('scriptName').value.trim() || '未命名正则';
    card.findRegex = getF('findRegex').value;
    card.replaceString = getF('replaceString').value;
    card.trimStrings = getF('trimStrings').value.split('\n').map(s => s.trim()).filter(Boolean);
    card.disabled = getF('disabled').checked;
    card.runOnEdit = getF('runOnEdit').checked;
    card.substituteRegex = Number(getF('substituteRegex').value) || 0;
    card.markdownOnly = getF('markdownOnly').checked;
    card.promptOnly = getF('promptOnly').checked;
    card.minDepth = num(getF('minDepth'));
    card.maxDepth = num(getF('maxDepth'));
    card.placement = Array.from(modal.querySelectorAll('.rx-pl')).filter(cb => cb.checked).map(cb => Number(cb.value));
    if (!card.placement.length) card.placement = [2];
    saveConfig();
    closeRegexEditor();
    renderRegexList();
    syncRegexes();
    toast('已保存正则');
  }

  // 导出单条正则为酒馆正则卡片 JSON
  function exportRegexCard(id) {
    const card = findRegexCard(id);
    if (!card) return;
    try {
      const out = {
        id: card.id, scriptName: card.scriptName, findRegex: card.findRegex,
        replaceString: card.replaceString, trimStrings: card.trimStrings || [],
        placement: card.placement || [2], disabled: !!card.disabled,
        markdownOnly: !!card.markdownOnly, promptOnly: !!card.promptOnly,
        runOnEdit: !!card.runOnEdit, substituteRegex: Number(card.substituteRegex) || 0,
        minDepth: card.minDepth ?? null, maxDepth: card.maxDepth ?? null,
      };
      const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = getCore().win.document.createElement('a');
      a.href = url; a.download = `${(card.scriptName || 'regex').replace(/[^\w\u4e00-\u9fa5-]+/g, '_')}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { toast('导出失败'); }
  }

  // 导入正则（支持单个对象或数组）
  function importRegexFile() {
    const doc = getCore().win.document;
    const input = doc.createElement('input');
    input.type = 'file'; input.accept = 'application/json'; input.multiple = true;
    input.onchange = () => {
      const files = Array.from(input.files || []);
      if (!files.length) return;
      let imported = 0;
      let pending = files.length;
      files.forEach(file => {
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const obj = JSON.parse(reader.result);
            const arr = Array.isArray(obj) ? obj : [obj];
            arr.forEach(o => {
              const card = normalizeRegexCard(o);
              if (card) {
                card.id = uuid(); // 避免与现有 id 冲突
                getRegexes().push(card);
                imported++;
              }
            });
          } catch (e) { /* 单文件失败忽略 */ }
          if (--pending === 0) {
            saveConfig(); renderRegexList(); syncRegexes();
            toast(imported ? `已导入 ${imported} 条正则` : '导入失败：格式错误');
          }
        };
        reader.readAsText(file);
      });
    };
    input.click();
  }

  async function fillToolEntrySelect(tid, book, selectedUid) {
    const card = $panel && $panel.find(`[data-tid="${tid}"]`)[0];
    if (!card) return;
    const sel = card.querySelector('.t-entry');
    if (!sel) return;
    const entries = await loadEntries(book);
    sel.innerHTML = entries.length
      ? entries.map(e => `<option value="${e.uid}" ${String(e.uid) === String(selectedUid) ? 'selected' : ''}>${esc(e.comment || ('条目 ' + e.uid))}</option>`).join('')
      : '<option value="">（无条目）</option>';
  }

  // ---- 渲染：世界书 ----
  let _charPrimaryBook = '';
  let _charPrimaryBookLoaded = false;

  let _loreSelectOpen = false;
  let _loreSelectHelpOpen = false;
  let _loreSelectPreview = { ran: false, matched: [], unmatched: [], extraCount: 0, error: '', script: '' };

  function loreSelectExampleText(key) {
    return String(LORE_SELECT_EXAMPLES[key] || '');
  }

  function applyLoreSelectExample(text) {
    const textarea = $panel && $panel.find('[data-role=loreSelectEjs]')[0];
    const profile = getCurrentWorldbookProfile();
    const next = String(text || '');
    if (textarea) textarea.value = next;
    profile.selectEjs = next;
    _loreSelectOpen = true;
    if (_loreSelectPreview.ran) _loreSelectPreview = { ran: false, matched: [], unmatched: [], extraCount: 0, error: '', script: '' };
    saveConfig();
    syncLoreSelectUi();
    renderEntryRowsFromCache();
    requestPromptPreviewRender();
  }

  function insertTextAtCursor(textarea, text) {
    if (!textarea) return;
    const start = Number(textarea.selectionStart || 0);
    const end = Number(textarea.selectionEnd || 0);
    const value = String(textarea.value || '');
    const before = value.slice(0, start);
    const prefix = before && !before.endsWith('\n') ? '\n' : '';
    const line = `${prefix}${text}\n`;
    textarea.value = before + line + value.slice(end);
    const pos = (before + line).length;
    textarea.selectionStart = textarea.selectionEnd = pos;
    textarea.focus();
  }

  function renderLoreSelectResult() {
    const resultEl = $panel && $panel.find('[data-role=loreSelectResult]')[0];
    if (!resultEl) return;
    const preview = _loreSelectPreview;
    if (preview.error === 'no-ejs') {
      resultEl.innerHTML = '脚本含 EJS，但当前环境没有 ST-Prompt-Template，已跳过。';
      return;
    }
    if (preview.error) {
      resultEl.innerHTML = `试运行失败：${esc(preview.error)}`;
      return;
    }
    if (!preview.ran) {
      resultEl.textContent = '';
      return;
    }
    const matched = Array.isArray(preview.matched) ? preview.matched : [];
    const unmatched = Array.isArray(preview.unmatched) ? preview.unmatched : [];
    const matchedHtml = matched.length
      ? matched.map(item => `<span class="lore-select-chip">${esc(item.title || item.uid)}</span>`).join('')
      : '<span class="muted">无</span>';
    const unmatchedHtml = unmatched.length
      ? unmatched.map(name => `<span class="lore-select-chip miss">${esc(name)}</span>`).join('')
      : '<span class="muted">无</span>';
    resultEl.innerHTML = `本次将额外发送 ${matchedHtml}<br>未匹配 ${unmatchedHtml}`;
  }

  function syncLoreSelectUi() {
    const current = getCurrentWorldbookProfile();
    const script = String(current.selectEjs || '');
    if (_loreSelectPreview.ran && _loreSelectPreview.script !== script) {
      _loreSelectPreview = { ran: false, matched: [], unmatched: [], extraCount: 0, error: '', script: '' };
    }
    const hasScript = !!script.trim();
    const toggle = $panel && $panel.find('[data-role=loreSelectToggle]')[0];
    const label = $panel && $panel.find('[data-role=loreSelectToggleLabel]')[0];
    const panel = $panel && $panel.find('[data-role=loreSelectPanel]')[0];
    const help = $panel && $panel.find('[data-role=loreSelectHelp]')[0];
    const helpBtn = $panel && $panel.find('[data-role=loreSelectHelpBtn]')[0];
    const textarea = $panel && $panel.find('[data-role=loreSelectEjs]')[0];
    if (toggle) {
      toggle.classList.toggle('open', _loreSelectOpen);
      toggle.classList.toggle('has-script', hasScript);
    }
    if (label) label.textContent = hasScript ? '动态选择 · 已启用' : '动态选择';
    if (panel) panel.classList.toggle('open', _loreSelectOpen);
    if (help) help.classList.toggle('open', _loreSelectHelpOpen);
    if (helpBtn) helpBtn.classList.toggle('open', _loreSelectHelpOpen);
    if (textarea && textarea.value !== String(current.selectEjs || '')) textarea.value = String(current.selectEjs || '');
    renderLoreSelectResult();
  }

  function renderWorldbookActivationMode() {
    const activationModeSelect = $panel && $panel.find('[data-role=worldbookActivationMode]')[0];
    if (!activationModeSelect) return;
    const current = getCurrentWorldbookProfile();
    activationModeSelect.value = current.activationMode === 'force_selected' ? 'force_selected' : 'respect_activation';
    syncLoreSelectUi();
  }

  async function ensureCharPrimaryBook(options = {}) {
    if (_charPrimaryBookLoaded && options.force !== true) return _charPrimaryBook;
    try { _charPrimaryBook = String(await getCharPrimaryBook() || '').trim(); }
    catch (_) { _charPrimaryBook = ''; }
    _charPrimaryBookLoaded = true;
    return _charPrimaryBook;
  }

  function tavernEnabledUids(entries) {
    return (Array.isArray(entries) ? entries : []).filter(isWorldbookEntryEnabled).map(item => item.uid);
  }

  function matchWorldbookName(name, books) {
    const raw = String(name || '').trim();
    if (!raw) return '';
    const list = Array.isArray(books) ? books : [];
    if (list.includes(raw)) return raw;
    const folded = raw.toLowerCase();
    return list.find(item => String(item).trim() === raw || String(item).trim().toLowerCase() === folded) || raw;
  }

  async function selectPrimaryWorldbook() {
    const raw = await ensureCharPrimaryBook({ force: true });
    if (!raw) {
      toast('当前角色没有绑定主世界书');
      return '';
    }
    const books = listWorldbooks();
    const primary = matchWorldbookName(raw, books);
    if (books.length && !books.includes(primary)) {
      toast(`主世界书「${raw}」不在当前列表里`);
      return '';
    }
    await pickWorldbook(primary);
    return primary;
  }

  function bookEnabledUidCount(profile, book) {
    const arr = profile && profile.enabledEntries && profile.enabledEntries[book];
    return Array.isArray(arr) ? arr.length : 0;
  }

  function loreSelectionSummary(profile, book, rows) {
    const total = (rows || []).length;
    const tavernOn = (Array.isArray(rows) ? rows : []).filter(isWorldbookEntryEnabled).length;
    const selected = bookEnabledUidCount(profile, book);
    const parts = [`${total} 条`, `酒馆 ${tavernOn}`, `勾选 ${selected}`];
    if (!isWorldbookBookEnabled(profile, book)) parts.push('未启用');
    const enabledBooks = listEnabledWorldbookNames(profile);
    const allSelected = countEnabledWorldbookEntries(profile);
    if (enabledBooks.length > 1) parts.push(`共 ${enabledBooks.length} 本 ${allSelected} 条`);
    if (_loreSelectPreview.ran && _loreSelectPreview.extraCount) parts.push(`脚本 +${_loreSelectPreview.extraCount}`);
    return parts.join(' · ');
  }

  function bookOptionLabel(book, profile, primary) {
    const n = bookEnabledUidCount(profile, book);
    const mark = primary && book === primary ? '（角色卡）' : '';
    const on = isWorldbookBookEnabled(profile, book);
    const state = ` · ${on ? '已启用' : '未启用'}${n ? ` · 已选 ${n}` : ''}`;
    return `${book}${mark}${state}`;
  }

  function syncBookListMeta() {
    const sel = $panel && $panel.find('[data-role=bookSelect]')[0];
    const enable = $panel && $panel.find('[data-role=loreBookEnable]')[0];
    const profile = getCurrentWorldbookProfile();
    const book = profile.selectedBook;
    if (sel) {
      if (book && sel.value !== book) sel.value = book;
      const primary = _charPrimaryBook;
      Array.from(sel.options).forEach(opt => {
        opt.textContent = bookOptionLabel(opt.value, profile, primary);
      });
    }
    if (enable) enable.checked = isWorldbookBookEnabled(profile, book);
  }

  async function renderBookSelect() {
    const sel = $panel && $panel.find('[data-role=bookSelect]')[0];
    if (!sel) return;
    const books = listWorldbooks();
    const profile = getCurrentWorldbookProfile();
    const primary = await ensureCharPrimaryBook();
    if (!profile.selectedBook) {
      if (primary && books.includes(primary)) profile.selectedBook = primary;
      else if (books.length) profile.selectedBook = books[0];
      if (profile.selectedBook) saveConfig();
    } else if (books.length && !books.includes(profile.selectedBook)) {
      const matched = matchWorldbookName(profile.selectedBook, books);
      if (books.includes(matched)) {
        profile.selectedBook = matched;
        saveConfig();
      }
    }
    sel.innerHTML = books.length
      ? books.map(b => `<option value="${esc(b)}" ${b === profile.selectedBook ? 'selected' : ''}>${esc(bookOptionLabel(b, profile, primary))}</option>`).join('')
      : '<option value="">（无世界书）</option>';
    const enable = $panel.find('[data-role=loreBookEnable]')[0];
    if (enable) enable.checked = isWorldbookBookEnabled(profile, profile.selectedBook);
  }

  async function pickWorldbook(book, { persist = true } = {}) {
    const name = String(book || '').trim();
    if (!name) return '';
    const profile = getCurrentWorldbookProfile();
    if (profile.selectedBook === name) {
      syncBookListMeta();
      return name;
    }
    profile.selectedBook = name;
    if (persist) saveConfig();
    syncBookListMeta();
    await renderEntries();
    requestPromptPreviewRender();
    return name;
  }

  function setWorldbookEnabled(book, enabled) {
    const name = String(book || '').trim();
    if (!name) return;
    const profile = getCurrentWorldbookProfile();
    const list = Array.isArray(profile.enabledBooks) ? profile.enabledBooks : (profile.enabledBooks = []);
    const index = list.indexOf(name);
    if (enabled && index < 0) list.push(name);
    if (!enabled && index >= 0) list.splice(index, 1);
    saveConfig();
    syncBookListMeta();
    requestPromptPreviewRender();
  }

  function renderWorldbookProfileSelect() {
    // 兼容旧调用点：世界书方案 UI 已收束，仅同步读取方式
    renderWorldbookActivationMode();
  }

  const LORE_PAGE_SIZE = 80;
  let _loreRenderToken = 0;
  let _loreVisibleCount = LORE_PAGE_SIZE;
  let _loreRows = [];
  let _loreContentByUid = new Map();

  function worldbookEntryMatches(e, search) {
    if (!search) return true;
    return (e.comment || '').includes(search) || (e.content || '').includes(search);
  }

  // 位置类型映射（新API position.type → 中文）
  const POSITION_TYPE_LABELS = {
    'before_character_definition': '角色前',
    'after_character_definition': '角色后',
    'before_example_messages': '示例前',
    'after_example_messages': '示例后',
    'before_author_note': '作者注释前',
    'after_author_note': '作者注释后',
    'at_depth': '',  // at_depth 用深度数字显示
  };
  // 旧API position 字符串映射
  const LEGACY_POSITION_LABELS = {
    'before_char': '角色前',
    'after_char': '角色后',
    '0': '',  // at_depth
    '1': '角色前',
    '2': '角色后',
    '3': '作者注释前',
    '4': '作者注释后',
  };

  function getEntryPositionType(e) {
    // 新API: e.position.type; 旧API: e.position (字符串)
    if (e.position && typeof e.position === 'object' && e.position.type) {
      return e.position.type;
    }
    if (typeof e.position === 'string') return e.position;
    return null;
  }

  function getEntryDepth(e) {
    // 新API: e.position.depth; 旧API: e.depth
    if (e.position && typeof e.position === 'object' && e.position.depth != null) return e.position.depth;
    if (e.depth != null) return e.depth;
    return null;
  }

  function getEntryPositionOrder(e) {
    // 新API: e.position.order; 旧API: e.order
    if (e.position && typeof e.position === 'object' && e.position.order != null) return e.position.order;
    if (e.order != null) return e.order;
    return null;
  }

  function getEntryTitle(e) {
    // 新API: e.name; 旧API: e.comment
    return e.name || e.comment || ('条目 ' + e.uid);
  }

  function getEntryPositionDisplay(e) {
    const posType = getEntryPositionType(e);
    const depth = getEntryDepth(e);
    // 新API position.type
    if (posType && POSITION_TYPE_LABELS[posType] !== undefined) {
      if (posType === 'at_depth' && depth != null) {
        return `${depth}↓`;
      }
      return POSITION_TYPE_LABELS[posType];
    }
    // 旧API position 字符串或数字
    if (posType && LEGACY_POSITION_LABELS[posType] !== undefined) {
      const label = LEGACY_POSITION_LABELS[posType];
      if (!label && depth != null) return `${depth}↓`;
      return label;
    }
    // fallback：如果有深度就显示
    if (depth != null) return `${depth}↓`;
    return '';
  }

  function renderEntryRow(e, enabledUids) {
    const strategyType = getEntryStrategyType(e);
    const isConst = strategyType === 'constant';
    const isSelective = strategyType === 'selective';
    const wbEnabled = isWorldbookEntryEnabled(e);
    const checked = hasWorldbookUid(enabledUids, e.uid) ? 'checked' : '';
    const order = getEntryPositionOrder(e);
    const orderDisplay = order != null ? `#${order}` : '';
    // 位置显示（角色前/角色后/深度↓）
    const posDisplay = getEntryPositionDisplay(e);
    const len = (e.content || '').length;
    // 类型指示灯：常驻(蓝) / 绿灯(绿) / 手动(灰)
    const lampCls = !wbEnabled ? 'lamp-off' : (isConst ? 'lamp-const' : (isSelective ? 'lamp-key' : 'lamp-manual'));
    const lampTitle = !wbEnabled ? '酒馆已停用' : (isConst ? '常驻激活' : (isSelective ? '关键词激活' : '手动激活'));
    // 图标：常驻用齿轮
    const iconHtml = isConst ? '<span class="entry-icon">⚙</span>' : '';
    // 关键词（绿灯条目才显示，常驻不显示标签）
    const keys = isSelective ? getEntryPrimaryKeys(e) : [];
    const keysHtml = keys.length
      ? `<span class="entry-keys">${keys.slice(0, 4).map(k => `<span class="entry-key">${esc(String(k).trim())}</span>`).join('')}${keys.length > 4 ? `<span class="entry-key entry-key-more">+${keys.length - 4}</span>` : ''}</span>`
      : '';
    const title = getEntryTitle(e);
    const scriptHit = _loreSelectPreview.ran && (_loreSelectPreview.matched || []).some(item => String(item.uid) === String(e.uid) && (!item.book || item.book === getCurrentWorldbookProfile().selectedBook));
    const scriptMark = scriptHit ? '<span class="entry-script-mark" title="动态选择脚本将额外强制发送">脚本</span>' : '';
    return `<div class="entry ${wbEnabled ? '' : 'entry-disabled'}${scriptHit ? ' entry-script' : ''}" data-uid="${e.uid}" data-comment="${attrEsc(title)}">
        <div class="entry-head">
          <input type="checkbox" class="e-chk" ${checked} title="勾选后由助手发送给副API">
          <span class="entry-lamp ${lampCls}" title="${lampTitle}"></span>
          ${iconHtml}
          <button class="entry-btn" title="${_loreSelectOpen ? '插入到动态选择脚本' : ''}">
            <span class="entry-title">${esc(title)}</span>
            ${keysHtml}
          </button>
          ${scriptMark}
          <span class="entry-stat">${orderDisplay} ${posDisplay} ${len}字</span>
          <span class="entry-caret-wrap" data-act="loreEntryToggle" title="展开条目">${ICON.caret}</span>
        </div>
        <div class="entry-body"><div class="entry-content" data-lazy="1"></div></div>
      </div>`;
  }

  function renderEntryRowsFromCache() {
    const wrap = $panel && $panel.find('[data-role=entryList]')[0];
    const countEl = $panel && $panel.find('[data-role=loreCount]')[0];
    if (!wrap) return;
    const profile = getCurrentWorldbookProfile();
    const book = profile.selectedBook;
    const enabledUids = (profile.enabledEntries[book] || []);
    const visibleRows = _loreRows.slice(0, _loreVisibleCount);
    if (!visibleRows.length) {
      wrap.innerHTML = '<div style="padding:16px" class="muted">没有条目</div>';
      if (countEl) countEl.textContent = '';
      return;
    }
    const more = _loreRows.length > visibleRows.length
      ? `<button class="btn" data-act="loreMore" style="width:100%;border-radius:0;border-left:0;border-right:0;border-bottom:0">再显示 ${Math.min(LORE_PAGE_SIZE, _loreRows.length - visibleRows.length)} 条（${visibleRows.length}/${_loreRows.length}）</button>`
      : '';
    wrap.innerHTML = visibleRows.map(e => renderEntryRow(e, enabledUids)).join('') + more;
    if (countEl) countEl.textContent = loreSelectionSummary(profile, book, _loreRows);
  }

  async function renderEntries({ append = false } = {}) {
    const wrap = $panel.find('[data-role=entryList]')[0];
    if (!wrap) return;
    if (append) { renderEntryRowsFromCache(); return; }
    const profile = getCurrentWorldbookProfile();
    const book = profile.selectedBook;
    const token = ++_loreRenderToken;
    _loreVisibleCount = LORE_PAGE_SIZE;
    wrap.innerHTML = '<div style="padding:16px" class="muted">加载中…</div>';
    const entries = sortWorldbookEntries(await loadEntries(book), { orderDesc: true });
    if (token !== _loreRenderToken) return;
    const search = ($panel.find('[data-role=loreSearch]').val() || '').trim();
    _loreRows = entries.filter(e => worldbookEntryMatches(e, search));
    _loreContentByUid = new Map(_loreRows.map(e => [String(e.uid), e.content || '（空）']));
    renderEntryRowsFromCache();
  }

  // ---- 统一下拉组件：拦截面板内所有原生 <select> 的展开，自绘浅色弹层替代 OS 深色弹层 ----
  // 原生 select 仍是真值源；选中后写回 selectedIndex 并派发冒泡 change，既有 onChange 委托原样工作。
  // 菜单挂在 panelRoot（token 作用域内），position:fixed 按 select 视口坐标定位。
  function installSelectDropdown(panelRoot) {
    if (panelRoot.__acuSelDropdown) return;
    panelRoot.__acuSelDropdown = true;
    const doc = panelRoot.ownerDocument || document;
    const hostWin = doc.defaultView || window;
    let menu = null, activeSel = null, hi = -1;

    function close() {
      if (menu) menu.remove();
      if (activeSel) activeSel.classList.remove('acu-sel-open');
      menu = null; activeSel = null; hi = -1;
      doc.removeEventListener('pointerdown', onDocDown, true);
      doc.removeEventListener('mousedown', onDocDown, true);
      hostWin.removeEventListener('resize', close);
      panelRoot.removeEventListener('scroll', onScroll, true);
    }
    function onDocDown(e) {
      if (menu && menu.contains(e.target)) return;
      if (activeSel && activeSel.contains(e.target)) return;
      close();
    }
    // 面板内滚动时关闭菜单——但忽略菜单自身的内部滚动（否则 scrollIntoView 会自关）。
    function onScroll(e) {
      if (menu && e.target && menu.contains(e.target)) return;
      close();
    }
    function commit(sel, idx) {
      const opt = sel.options[idx];
      if (!opt || opt.disabled) return;
      if (sel.selectedIndex !== idx) {
        sel.selectedIndex = idx;
        const EventCtor = (sel.ownerDocument && sel.ownerDocument.defaultView && sel.ownerDocument.defaultView.Event) || Event;
        sel.dispatchEvent(new EventCtor('change', { bubbles: true }));
      }
      close();
    }
    function items() { return menu ? Array.from(menu.querySelectorAll('.acu-sel-item:not(.disabled)')) : []; }
    function highlight(n) {
      const list = items();
      if (!list.length) return;
      hi = (n + list.length) % list.length;
      menu.querySelectorAll('.acu-sel-item').forEach(el => el.classList.remove('hi'));
      list[hi].classList.add('hi');
      list[hi].scrollIntoView({ block: 'nearest' });
    }
    function open(sel) {
      close();
      if (sel.disabled) return;
      activeSel = sel;
      sel.classList.add('acu-sel-open');
      menu = document.createElement('div');
      menu.className = 'acu-sel-menu';
      Array.from(sel.options).forEach((opt, idx) => {
        const item = document.createElement('div');
        item.className = 'acu-sel-item' + (idx === sel.selectedIndex ? ' sel' : '') + (opt.disabled ? ' disabled' : '');
        item.textContent = opt.textContent;
        item.title = opt.textContent;
        item.dataset.idx = String(idx);
        if (!opt.disabled) {
          item.addEventListener('mouseenter', () => {
            const list = items();
            hi = list.indexOf(item);
            menu.querySelectorAll('.acu-sel-item').forEach(el => el.classList.remove('hi'));
            if (hi >= 0) item.classList.add('hi');
          });
          item.addEventListener('click', () => commit(sel, idx));
        }
        menu.appendChild(item);
      });
      panelRoot.appendChild(menu);
      const r = sel.getBoundingClientRect();
      const pr = panelRoot.getBoundingClientRect();
      menu.style.minWidth = r.width + 'px';
      const mw = menu.offsetWidth, mh = menu.offsetHeight;
      const viewportLeft = Math.max(pr.left + 8, Math.min(r.left, pr.right - mw - 8));
      const viewportTop = (pr.bottom - r.bottom < mh + 8 && r.top - pr.top > mh + 8)
        ? (r.top - mh - 4) : (r.bottom + 4);
      menu.style.left = (viewportLeft - pr.left) + 'px';
      menu.style.top = (viewportTop - pr.top) + 'px';
      const selItem = menu.querySelector('.acu-sel-item.sel');
      if (selItem) selItem.scrollIntoView({ block: 'nearest' });
      doc.addEventListener('pointerdown', onDocDown, true);
      doc.addEventListener('mousedown', onDocDown, true);
      hostWin.addEventListener('resize', close);
      panelRoot.addEventListener('scroll', onScroll, true);
    }

    panelRoot.addEventListener('mousedown', (e) => {
      const sel = e.target.closest && e.target.closest('select');
      if (!sel || !panelRoot.contains(sel) || sel.disabled) return;
      e.preventDefault();
      if (activeSel === sel) { close(); return; }
      sel.focus();
      open(sel);
    });
    panelRoot.addEventListener('keydown', (e) => {
      const sel = e.target.closest && e.target.closest('select');
      if (!sel) return;
      if (menu && activeSel === sel) {
        if (e.key === 'Escape') { e.preventDefault(); close(); sel.focus(); }
        else if (e.key === 'ArrowDown') { e.preventDefault(); highlight(hi + 1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(hi - 1); }
        else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          const list = items();
          if (hi >= 0 && list[hi]) commit(sel, Number(list[hi].dataset.idx));
          else close();
        }
      } else if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        open(sel);
      }
    });
  }

  // ---- 事件绑定（委托到面板根） ----
  function wirePanel() {
    const root = $panel[0];
    installSelectDropdown(root);

    // 通用点击
    root.addEventListener('click', async (e) => {
      const actEl = e.target.closest('[data-act]');
      const navEl = e.target.closest('[data-tab]');
      const entryBtn = e.target.closest('.entry-btn');

      // 方案「⋯」菜单：点菜单按钮外的任何地方都收起
      const sMenu = root.querySelector('[data-role=schemeMenu]');
      if (sMenu && sMenu.classList.contains('open') && !e.target.closest('.scheme-menu-wrap')) {
        sMenu.classList.remove('open');
      }
      const scActions = root.querySelector('[data-role="showcaseActions"]');
      if (scActions && scActions.classList.contains('open') && !e.target.closest('[data-role="showcaseActions"]') && !e.target.closest('.sc-drawer')) {
        setShowcaseToolsOpen(false);
      }

      if (navEl) { switchTab(navEl.getAttribute('data-tab')); return; }
      if (entryBtn) {
        const entry = entryBtn.closest('.entry');
        if (_loreSelectOpen && entry) {
          const textarea = $panel.find('[data-role=loreSelectEjs]')[0];
          const title = entry.getAttribute('data-comment') || getEntryTitle({ comment: '', uid: entry.getAttribute('data-uid') });
          insertTextAtCursor(textarea, formatSelectCall(title));
          const profile = getCurrentWorldbookProfile();
          profile.selectEjs = textarea ? textarea.value : profile.selectEjs;
          saveConfig();
          syncLoreSelectUi();
          requestPromptPreviewRender();
          toast(`已插入 ${formatSelectCall(title)}`);
          return;
        }
        const body = entry && entry.querySelector('.entry-content[data-lazy]');
        if (body && !body.dataset.loaded) {
          body.textContent = _loreContentByUid.get(String(entry.getAttribute('data-uid'))) || '（空）';
          body.dataset.loaded = '1';
        }
        if (entry) entry.classList.toggle('open');
        return;
      }
      if (e.target.classList && e.target.classList.contains('rx-modal')) { closeRegexEditor(); return; }
      if (!actEl) return;
      const act = actEl.getAttribute('data-act');
      // 配置助手页签的交互转发给 agentChat 自管
      if (act && act.indexOf('ag') === 0 && agentChat.handleAct(act, actEl)) return;
      // 点击「⋯」菜单内的任何操作后收起菜单
      if (sMenu && actEl.closest('.scheme-menu')) sMenu.classList.remove('open');

      switch (act) {
        case 'gotoUnit': {
          const unitId = String(actEl.getAttribute('data-unit-id') || '');
          switchTab('units');
          setTimeout(() => {
            const card = root.querySelector(`.card[data-uid="${cssEscape(unitId)}"]`);
            if (card) { card.classList.remove('pm-collapsed'); card.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
          }, 60);
          break;
        }
        case 'close': hidePanel(); break;
        case 'panelSizeToggle': {
          setPanelFullscreen(!_panelFullscreen);
          break;
        }
        case 'sideToggle': {
          const frame = root.querySelector(`#${SCRIPT_ID}-frame`) || root.firstElementChild;
          if (!frame) break;
          if (frame.classList.contains('side-open')) { frame.classList.remove('side-open'); break; }
          _sideCollapsed = !frame.classList.contains('side-collapsed');
          frame.classList.toggle('side-collapsed', _sideCollapsed);
          break;
        }
        case 'sideDrawer': {
          const frame = root.querySelector(`#${SCRIPT_ID}-frame`) || root.firstElementChild;
          if (frame) frame.classList.toggle('side-open');
          break;
        }
        case 'sideDrawerClose': {
          const frame = root.querySelector(`#${SCRIPT_ID}-frame`) || root.firstElementChild;
          if (frame) frame.classList.remove('side-open');
          break;
        }
        case 'showcaseTools': {
          const el = root.querySelector('[data-role="showcaseActions"]');
          setShowcaseToolsOpen(!(el && el.classList.contains('open')));
          break;
        }
        case 'showcaseEdit': setShowcaseEditing(true); break;
        case 'showcaseEditClose': setShowcaseEditing(false); break;
        case 'showcaseApply': {
          const ta = root.querySelector('[data-cfg="showcaseHtml"]');
          if (ta) { setByPath(CONFIG, 'showcaseHtml', ta.value); saveConfig(); }
          renderShowcase({ force: true });
          setShowcaseEditing(false);
          toast('已应用并刷新橱窗');
          break;
        }
        case 'showcaseRefresh': {
          const ta = root.querySelector('[data-cfg="showcaseHtml"]');
          if (ta) { setByPath(CONFIG, 'showcaseHtml', ta.value); saveConfig(); }
          renderShowcase({ force: true });
          break;
        }
        case 'showcaseReset': {
          setByPath(CONFIG, 'showcaseHtml', DEFAULT_SHOWCASE_HTML);
          saveConfig();
          const ta = root.querySelector('[data-cfg="showcaseHtml"]');
          if (ta) ta.value = DEFAULT_SHOWCASE_HTML;
          renderShowcase({ force: true });
          toast('已恢复默认橱窗页面');
          break;
        }
        case 'schemeMenu': {
          if (sMenu) sMenu.classList.toggle('open');
          break;
        }
        case 'pmToggle': {
          const card = actEl.closest('.card');
          if (card) card.classList.toggle('pm-collapsed');
          break;
        }
        case 'unitToggle': {
          const card = actEl.closest('.card');
          if (card) card.classList.toggle('pm-collapsed');
          break;
        }
        case 'unitAdvToggle': {
          const adv = actEl.closest('.u-adv');
          if (adv) adv.classList.toggle('open');
          break;
        }
        case 'refreshDebug': renderDebugPanel(); break;
        case 'dbRefresh': {
          renderDbPanel();
          try { Promise.resolve(ensureDbLoaded({ immediate: true })).then(() => renderDbPanel()).catch(() => {}); } catch (_) {}
          break;
        }
        case 'dbRollback': {
          if (!hasDbUndo()) { toast('没有可回滚的上次更新'); break; }
          if (!confirm('把数据库回滚到上次更新之前？这次回滚本身也可以再点一次还原。')) break;
          try {
            const result = await rollbackLastDbUpdate();
            if (result && result.ok) {
              toast('已回滚到上次更新');
              renderDbPanel();
            } else toast(result && result.error ? result.error : '回滚失败');
          } catch (e) {
            toast('回滚失败：' + (e && e.message || e));
          }
          break;
        }
        case 'dbAutoTab': {
          const tab = actEl.getAttribute('data-auto-tab');
          _dbAutoTab = tab === 'views' || tab === 'bindings' ? tab : 'writes';
          syncDbAutoTab();
          break;
        }
        case 'dbDetailTab': {
          _dbDetailTab = actEl.getAttribute('data-detail-tab') === 'fields' ? 'fields' : 'records';
          closeDbFieldDrawer();
          syncDbDetailTab();
          break;
        }
        case 'dvPickFormat': {
          const editor = actEl.closest('[data-role="dataViewVisual"]');
          const format = actEl.getAttribute('data-format') === 'json' || actEl.getAttribute('data-format') === 'text'
            ? actEl.getAttribute('data-format')
            : 'yaml';
          if (editor) {
            const hidden = editor.querySelector('[data-dv-format]');
            if (hidden) hidden.value = format;
            editor.querySelectorAll('.dv-format-btn').forEach(btn => {
              btn.classList.toggle('on', btn.getAttribute('data-format') === format);
            });
          }
          break;
        }
        case 'dvCollapseEditor': {
          const editor = actEl.closest('[data-role="dataViewVisual"]');
          const card = actEl.closest('[data-view-id]');
          if (editor) editor.open = false;
          const id = card && card.getAttribute('data-view-id') || '';
          if (_dbOpenViewEditorId === id) _dbOpenViewEditorId = '';
          if (editor) editor.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          break;
        }
        case 'dvSelectAllFields': {
          const picker = actEl.closest('[data-role="dvFieldPicker"]');
          if (picker) {
            picker.querySelectorAll('[data-dv-select]').forEach(el => { el.checked = true; });
            refreshDvFieldPicker(picker);
          }
          break;
        }
        case 'dvClearFields': {
          const picker = actEl.closest('[data-role="dvFieldPicker"]');
          if (picker) {
            picker.querySelectorAll('[data-dv-select]').forEach(el => { el.checked = false; });
            refreshDvFieldPicker(picker);
          }
          break;
        }
        case 'dbToggleCreate': {
          _dbEditingTable = '';
          _dbCreateOpen = true;
          renderDbPanel();
          const input = root.querySelector('[data-db-create-name]');
          if (input) input.focus();
          break;
        }
        case 'dbCancelCreate': {
          _dbCreateOpen = false;
          _dbEditingTable = '';
          renderDbPanel();
          break;
        }
        case 'dbSelectTable': {
          _dbSelectedTable = actEl.getAttribute('data-table') || '';
          _dbCreateOpen = false;
          _dbEditingTable = '';
          _dbDetailTab = 'records';
          renderDbPanel();
          break;
        }
        case 'dbAddColumn': {
          const form = actEl.closest('[data-db-create]');
          const list = form && form.querySelector('[data-db-column-list]');
          if (!list) break;
          const index = list.querySelectorAll('[data-db-column]').length;
          list.insertAdjacentHTML('beforeend', databaseColumnRowHtml({ name: '', type: 'string' }, index, '__none__'));
          syncDbCreateForm(form);
          const input = list.lastElementChild && list.lastElementChild.querySelector('[data-db-column-name]');
          if (input) input.focus();
          break;
        }
        case 'dbRemoveColumn': {
          const form = actEl.closest('[data-db-create]');
          const row = actEl.closest('[data-db-column]');
          const list = row && row.parentElement;
          if (!form || !row || !list || list.querySelectorAll('[data-db-column]').length <= 1) break;
          const wasPrimary = !!(row.querySelector('[data-db-column-primary]') && row.querySelector('[data-db-column-primary]').checked);
          row.remove();
          const rows = Array.from(list.querySelectorAll('[data-db-column]'));
          rows.forEach((item, index) => {
            const remove = item.querySelector('[data-act=dbRemoveColumn]');
            if (remove) remove.disabled = rows.length <= 1;
          });
          if (wasPrimary && rows[0]) rows[0].querySelector('[data-db-column-primary]').checked = true;
          syncDbCreateForm(form);
          break;
        }
        case 'dbCreateTable': {
          const form = actEl.closest('[data-db-create]');
          const errorBox = form && form.querySelector('[data-role=dbCreateErrors]');
          try {
            const definition = syncDbCreateForm(form);
            const editingTable = String(form.querySelector('[data-db-editing-table]') && form.querySelector('[data-db-editing-table]').value || '');
            const manualErrors = [];
            if (!definition.name) manualErrors.push('请填写数据表名称');
            if (definition.columns.some(column => !column.name)) manualErrors.push('请填写所有字段名');
            if (!definition.primaryKey) manualErrors.push('请选择主键字段');
            const plan = editingTable ? planTableSchemaChange(getAcuDb(), editingTable, definition) : null;
            const result = editingTable
              ? (manualErrors.length || !plan.ok ? { ok: false, errors: manualErrors.concat(plan.errors || []) } : applyTableSchemaChange(getAcuDb(), plan))
              : (manualErrors.length ? { ok: false, errors: manualErrors } : createTableOperation(getAcuDb(), definition));
            if (!result.ok) {
              const message = Array.from(new Set(result.errors)).join('；');
              if (errorBox) errorBox.textContent = message;
              toast(message);
              break;
            }
            if (editingTable && plan.warnings.length && !confirm(plan.warnings.join('\n') + '\n继续？')) break;
            if (errorBox) errorBox.textContent = '';
            _dbSelectedTable = editingTable || definition.name;
            _dbCreateOpen = false;
            _dbEditingTable = '';
            await commitDatabaseUi(result.database, editingTable ? '数据库结构已更新' : '数据表已创建');
          } catch (error) {
            const message = '参数错误：' + (error.message || error);
            if (errorBox) errorBox.textContent = message;
            toast(message);
          }
          break;
        }
        case 'dbPersistLevel': {
          const nextLevel = actEl.getAttribute('data-level') === 'character' ? 'character' : 'chat';
          const tableName = actEl.getAttribute('data-table') || _dbSelectedTable;
          if (actEl.classList.contains('on')) break;
          setSchemeTablePersistLevel(tableName, nextLevel);
          renderDbPanel();
          toast(nextLevel === 'character' ? '已改为跨聊天保存' : '已改为当前聊天保存');
          break;
        }
        case 'dbEditSchema': {
          const tableName = actEl.getAttribute('data-table') || _dbSelectedTable;
          const table = getAcuDb().tables && getAcuDb().tables[tableName];
          if (!table) break;
          _dbSelectedTable = tableName;
          _dbEditingTable = tableName;
          _dbCreateOpen = true;
          renderDbPanel();
          const firstField = root.querySelector('[data-db-create] [data-db-column-name]');
          if (firstField) firstField.focus();
          break;
        }
        case 'addDataWrite': {
          const id = `write_${Date.now()}`; getDataWrites().push({ id, name: '新数据写入规则', enabled: true, sourceUnitId: '', source: 'render', placement: 'db_table', conditionMode: 'always', dbTarget: { table: '', rowMode: 'batch', rowsFrom: '', primaryKeyFrom: 'id', values: [], writeStrategy: 'overwrite' } }); normalizeDataWrites(); saveConfig(); renderDbPanel(); break;
        }
        case 'saveDataWrite': {
          const card = actEl.closest('[data-write-id]'); const text = card && card.querySelector('.data-write-json') && card.querySelector('.data-write-json').value; try { const value = JSON.parse(text); const writes = getDataWrites(); const index = writes.findIndex(item => item.id === actEl.getAttribute('data-id')); if (index >= 0) writes[index] = normalizeOutputModule(value); normalizeDataWrites(); saveConfig(); renderDbPanel(); toast('数据写入规则已保存'); } catch (e) { toast('JSON 错误：' + e.message); } break;
        }
        case 'deleteDataWrite': { const writes = getDataWrites(); const index = writes.findIndex(item => item.id === actEl.getAttribute('data-id')); if (index >= 0) writes.splice(index, 1); saveConfig(); renderDbPanel(); break; }
        case 'addDataView': { const id = `view_${Date.now()}`; getDataViews().push({ id, name: '新数据视图', rootKey: '数据', sections: [{ key: '记录', query: { from: '', select: [], limit: 20 } }], serializer: { format: 'yaml', omitEmpty: true, includeMeta: false } }); normalizeDataViews(); saveConfig(); renderDbPanel(); break; }
        case 'saveDataView': { const card = actEl.closest('[data-view-id]'); const text = card && card.querySelector('.data-view-json') && card.querySelector('.data-view-json').value; try { const value = JSON.parse(text); const views = getDataViews(); const index = views.findIndex(item => item.id === actEl.getAttribute('data-id')); if (index >= 0) views[index] = value; normalizeDataViews(); saveConfig(); renderDbPanel(); toast('数据视图已保存'); } catch (e) { toast('JSON 错误：' + e.message); } break; }
        case 'saveDataViewVisual': {
          const card = actEl.closest('[data-view-id]');
          const views = getDataViews();
          const index = views.findIndex(item => item.id === actEl.getAttribute('data-id'));
          if (index < 0 || !card) { toast('找不到该视图'); break; }
          _dbOpenViewEditorId = actEl.getAttribute('data-id') || '';
          views[index] = readDataViewFromEditor(card, views[index]);
          normalizeDataViews();
          saveConfig();
          renderDbPanel();
          toast('可视化配置已保存');
          break;
        }
        case 'dvSectionAdd': {
          const card = actEl.closest('[data-view-id]');
          const views = getDataViews();
          const id = card && card.getAttribute('data-view-id');
          const index = views.findIndex(item => item.id === id);
          if (index < 0) break;
          _dbOpenViewEditorId = id || '';
          views[index] = mutateViewSections(readDataViewFromEditor(card, views[index]), sections => {
            sections.push({ key: `分段 ${sections.length + 1}`, query: { from: '', select: [], limit: 20 }, fieldAliases: {} });
          });
          normalizeDataViews(); saveConfig(); renderDbPanel();
          break;
        }
        case 'dvSectionRemove': {
          const card = actEl.closest('[data-view-id]');
          const views = getDataViews();
          const id = card && card.getAttribute('data-view-id');
          const index = views.findIndex(item => item.id === id);
          const sectionIndex = Number(actEl.getAttribute('data-index'));
          if (index < 0 || !Number.isInteger(sectionIndex)) break;
          _dbOpenViewEditorId = id || '';
          views[index] = mutateViewSections(readDataViewFromEditor(card, views[index]), sections => {
            sections.splice(sectionIndex, 1);
          });
          normalizeDataViews(); saveConfig(); renderDbPanel();
          break;
        }
        case 'dvSectionUp':
        case 'dvSectionDown': {
          const card = actEl.closest('[data-view-id]');
          const views = getDataViews();
          const id = card && card.getAttribute('data-view-id');
          const index = views.findIndex(item => item.id === id);
          const sectionIndex = Number(actEl.getAttribute('data-index'));
          if (index < 0 || !Number.isInteger(sectionIndex)) break;
          _dbOpenViewEditorId = id || '';
          const delta = act === 'dvSectionUp' ? -1 : 1;
          views[index] = mutateViewSections(readDataViewFromEditor(card, views[index]), sections => {
            const target = sectionIndex + delta;
            if (target < 0 || target >= sections.length) return;
            const tmp = sections[sectionIndex];
            sections[sectionIndex] = sections[target];
            sections[target] = tmp;
          });
          normalizeDataViews(); saveConfig(); renderDbPanel();
          break;
        }
        case 'deleteDataView': { const views = getDataViews(); const index = views.findIndex(item => item.id === actEl.getAttribute('data-id')); if (index >= 0) views.splice(index, 1); saveConfig(); renderDbPanel(); break; }
        case 'syncWorldbookBindings': {
          projectWorldbookBindings({ source: 'manual', toastResult: true });
          break;
        }
        case 'addWorldbookBinding': {
          const id = `wb_bind_${Date.now()}`;
          getWorldbookBindings().push({
            id,
            enabled: true,
            bookName: '',
            entryComment: '新详档条目',
            activation: 'selective',
            content: '{{acu_view::view_id}}',
            keysQuery: { from: '', field: 'name' },
          });
          normalizeWorldbookBindings();
          saveConfig();
          renderDbPanel();
          break;
        }
        case 'saveWorldbookBindingForm': {
          const card = actEl.closest('[data-binding-id]');
          const list = getWorldbookBindings();
          const index = list.findIndex(item => item.id === actEl.getAttribute('data-id'));
          if (index < 0 || !card) { toast('绑定不存在'); break; }
          const next = readWorldbookBindingFromForm(card, list[index]);
          if (!String(next.entryComment || '').trim()) { toast('请填写世界书条目标题'); break; }
          if (!String(next.content || '').trim()) { toast('请选择内容来源视图或填写 content'); break; }
          if (next.activation === 'selective' && !(next.keysQuery && next.keysQuery.from)) {
            toast('绿灯绑定必须选择关键字表');
            break;
          }
          list[index] = next;
          normalizeWorldbookBindings();
          saveConfig();
          renderDbPanel();
          projectWorldbookBindings({ source: 'save-binding', toastResult: true });
          break;
        }
        case 'toggleWorldbookBinding': {
          const card = actEl.closest('[data-binding-id]');
          if (!card) break;
          const form = card.querySelector('[data-role="worldbookBindingForm"]');
          const nextOpen = !(form && !form.hidden);
          card.classList.toggle('is-open', nextOpen);
          if (form) form.hidden = !nextOpen;
          break;
        }
        case 'saveWorldbookBinding': {
          const card = actEl.closest('[data-binding-id]');
          const text = card && card.querySelector('.wb-binding-json') && card.querySelector('.wb-binding-json').value;
          try {
            const value = JSON.parse(text);
            const list = getWorldbookBindings();
            const index = list.findIndex(item => item.id === actEl.getAttribute('data-id'));
            if (index >= 0) list[index] = value;
            normalizeWorldbookBindings();
            saveConfig();
            renderDbPanel();
            toast('世界书绑定已保存');
          } catch (e) { toast('JSON 错误：' + e.message); }
          break;
        }
        case 'deleteWorldbookBinding': {
          const list = getWorldbookBindings();
          const index = list.findIndex(item => item.id === actEl.getAttribute('data-id'));
          if (index >= 0) list.splice(index, 1);
          saveConfig();
          renderDbPanel();
          break;
        }
        case 'copyDataViewMacro': { const text = `{{acu_view::${actEl.getAttribute('data-id')}}}`; try { await navigator.clipboard.writeText(text); toast('宏已复制'); } catch (_) { toast(text); } break; }
        case 'copyDataViewPreview': {
          const card = actEl.closest('[data-view-id]');
          const target = card && card.querySelector('[data-role="dataViewPreview"]');
          const text = String(target && target.textContent || '').trim();
          if (!text) { toast('没有可复制的预览内容'); break; }
          const ok = await copyTextToClipboard(text);
          toast(ok ? '预览已复制' : text);
          break;
        }
        case 'previewDataView': { previewDataViewOutput(actEl.getAttribute('data-id')); break; }
        case 'dbOpenField': {
          openDbFieldDrawer(
            actEl.getAttribute('data-table') || '',
            actEl.getAttribute('data-key') || '',
            actEl.getAttribute('data-col') || '',
          );
          break;
        }
        case 'dbOpenColumnInfo': {
          openDbColumnInfo(actEl.getAttribute('data-table') || '', actEl.getAttribute('data-col') || '');
          break;
        }
        case 'dbCloseFieldDrawer': {
          closeDbFieldDrawer();
          break;
        }
        case 'dbCopyFieldDrawer': {
          const body = root.querySelector('[data-role="dbFieldDrawerBody"]');
          const text = String(body && body.textContent || '').trim();
          if (!text) { toast('没有可复制的内容'); break; }
          const ok = await copyTextToClipboard(text);
          toast(ok ? '已复制字段内容' : text);
          break;
        }
        case 'dbDeleteRow': {
          const table = actEl.getAttribute('data-table');
          const key = actEl.getAttribute('data-key');
          if (!confirm(`删除 ${table}/${key}？`)) break;
          const result = deleteRowOperation(getAcuDb(), table, key);
          if (!result.ok) { toast(result.error); break; }
          await commitDatabaseUi(result.database, '数据库表已创建');
          break;
        }
        case 'dbDryRun': {
          const select = root.querySelector('[data-role="dbDryRunModule"]');
          const output = getReviewOutputs().find(item => item.id === (select && select.value));
          const target = root.querySelector('[data-role="dbDryRunResult"]');
          const stageApi = getAcuStageWindows().map(win => win && win.AcuStage).find(Boolean);
          const states = stageApi && stageApi.all ? stageApi.all() : {};
          const fieldsByUnit = Object.fromEntries(Object.entries(states || {}).map(([id, state]) => [id, state && state.fields || {}]));
          const preview = output ? previewDbOutputWrite(getAcuDb(), [output], fieldsByUnit) : { ok: false, errors: ['no db output selected'] };
          if (target) target.textContent = JSON.stringify(preview, null, 2);
          break;
        }
        case 'addDbMapping': {
          const card = actEl.closest('[data-oid]');
          const output = card && getReviewOutputs().find(item => item.id === card.getAttribute('data-oid'));
          if (output) { output.dbTarget = output.dbTarget || {}; if (!Array.isArray(output.dbTarget.values)) output.dbTarget.values = []; output.dbTarget.values.push({ column: '', from: '' }); saveConfig(); renderOutputs(); }
          break;
        }
        case 'runDebugWorker': {
          const sel = root.querySelector('[data-role="debugWorkerSelect"]');
          const activate = root.querySelector('[data-role="debugActivateOutputs"]');
          const workerId = sel && sel.value || '';
          try {
            await runDebugWorker(workerId, { activateOutputs: !!(activate && activate.checked) });
          } catch (e) {
            setDebugState({
              manualRun: Object.assign({}, debugState.manualRun || {}, {
                at: nowDebugTime(),
                phase: '失败',
                running: false,
                error: e && e.message || String(e),
              }),
            });
            toast('后台助手调用失败：' + (e && e.message || e));
          }
          renderDebugPanel();
          break;
        }
        case 'addApiProfile': {
          const pool = getApiPool();
          if (pool.length >= 3) { toast('最多只能配置 3 个副 API'); break; }
          pool.push(normalizeApiProfile({
            id: 'api_' + Date.now(),
            name: `副API ${pool.length + 1}`,
            enabled: true,
            source: pool[0] && pool[0].source || 'custom',
            url: pool[0] && pool[0].url || '',
            key: '',
            model: pool[0] && pool[0].model || '',
          }, pool.length));
          saveConfig(); renderApiPool(); renderUnits(); toast('已添加副 API');
          break;
        }
        case 'addWorldbookProfile': {
          toast('世界书已收束到当前配置方案，不再单独新建资料包');
          break;
        }
        case 'addSpecialist': {
          _unitTplOpen = true;
          renderUnits();
          // 滚到顶部让模板选择器可见
          {
            const body = actEl.closest('.panel-sec') && actEl.closest('.panel-sec').querySelector('.sec-body');
            if (body) body.scrollTop = 0;
          }
          break;
        }
        case 'unitTplCancel': { _unitTplOpen = false; renderUnits(); break; }
        case 'unitTplPick': {
          const tplId = actEl.getAttribute('data-tpl');
          const tpl = UNIT_TEMPLATES.find(t => t.id === tplId);
          if (!tpl) break;
          if (!Array.isArray(CONFIG.units)) CONFIG.units = [];
          const draft = tpl.make();
          draft.id = 'unit_' + Date.now() + '_' + Math.random().toString(16).slice(2);
          CONFIG.units.push(normalizeUnit(draft, CONFIG.units.length));
          _unitTplOpen = false;
          saveConfig(); renderUnits(); renderOutputs(); requestPromptPreviewRender();
          // 新建的单元默认展开，便于立即配置
          {
            const list = $panel && $panel.find('[data-role=unitList]')[0];
            const last = list && list.querySelector('.card[data-uid]:last-of-type');
            if (last) last.classList.remove('pm-collapsed');
          }
          break;
        }
        case 'cleanupStageVars': {
          const context = getStContext();
          const chat = context && Array.isArray(context.chat) ? context.chat : [];
          const current = Math.max(0, chat.length - 1);
          const removed = cleanupStageVars(current, 50);
          toast(`已清理 ${removed.length} 个历史楼层的面板数据`);
          break;
        }
        case 'fetchApiModels': {
          const card = actEl.closest('[data-apiid]');
          const api = card && getApiPool().find(x => x.id === card.getAttribute('data-apiid'));
          const status = card && card.querySelector('.api-status');
          if (!api || !status) break;
          status.textContent = '拉取中…';
          try {
            const models = await fetchModelList(api);
            renderApiPoolModelSelect(api.id, models);
            if (!api.model && models.length) api.model = models[0];
            saveConfig();
            status.textContent = models.length ? `已拉取 ${models.length} 个模型` : '未返回任何模型';
          } catch (err) { status.textContent = '拉取失败：' + (err.message || err); }
          break;
        }
        case 'addModule': {
          const mods = getCurrentPreset().modules;
          const newMod = { id: 'm_' + Date.now(), name: '新模块', enabled: true, role: 'system', content: '' };
          const bodyIdx = mods.findIndex(m => m && (m.kind === 'body' || m.id === WAITER_BODY_MODULE_ID));
          if (bodyIdx >= 0) mods.splice(bodyIdx, 0, newMod); else mods.push(newMod);
          saveConfig(); renderModules(); renderOutputs(); requestPromptPreviewRender(); break;
        }
        case 'addOutput': {
          if (!CONFIG.review) CONFIG.review = {};
          if (!Array.isArray(CONFIG.review.outputs)) CONFIG.review.outputs = [];
          CONFIG.review.outputs.push({
            id: 'out_' + Date.now(), name: '新输出模块', enabled: true,
            source: OUTPUT_SOURCE_RENDER, workerGroup: ['reviewer'], subscribe: [],
            placement: 'user_after', depth: 0, role: 'system', advanced: false,
            conditionMode: 'always', conditionField: '', template: '',
          });
          saveConfig(); renderOutputs(); requestPromptPreviewRender(); break;
        }
        case 'presetSave': saveConfig(); toast('已保存预设'); break;
        case 'presetSaveAs': {
          const name = prompt('新预设名称：', CONFIG.currentPreset + ' 副本');
          if (name) { CONFIG.presets[name] = structuredCloneSafe(getCurrentPreset()); CONFIG.currentPreset = name; saveConfig(); renderPresetSelect(); renderModules(); requestPromptPreviewRender(); toast('已另存为 ' + name); }
          break;
        }
        case 'presetExport': exportPreset(); break;
        case 'presetImport': importPreset(); break;
        case 'schemeNew': {
          const name = prompt('新方案名称：', '新方案');
          if (name) {
            normalizeSchemes();
            const id = genSchemeId();
            const fresh = structuredCloneSafe(BLANK_SCHEME);
            fresh.id = id; fresh.name = String(name).trim() || id;
            CONFIG.schemes.list[id] = fresh;
            switchScheme(id);
            saveConfig(); renderAllPanel({ resetAgent: true }); toast('已新建方案 ' + fresh.name);
          }
          break;
        }
        case 'schemeRename': {
          const s = getScheme();
          const name = prompt('重命名当前方案：', s.name || s.id);
          if (name) { s.name = String(name).trim() || s.id; saveConfig(); renderSchemeSelect(); toast('已重命名'); }
          break;
        }
        case 'schemeDelete': {
          normalizeSchemes();
          const s = getScheme();
          const isDefault = s.id === 'default';
          const message = isDefault
            ? '确定把默认方案恢复为内置初始内容？当前对默认方案的修改将被清除。'
            : `确定删除方案「${s.name || s.id}」？删除后将切换到内置默认方案。`;
          if (!confirm(message)) break;
          const result = deleteCurrentScheme();
          if (!result.ok) { toast('恢复默认方案失败'); break; }
          saveConfig();
          renderAllPanel({ resetAgent: true });
          toast(result.resetOnly ? '已恢复内置默认方案' : '已删除方案，并恢复内置默认方案');
          break;
        }
        case 'schemeExport': exportSchemeToFile(); break;
        case 'schemeImport': importSchemeFromFile(); break;
        case 'refreshPromptPreview': renderPromptPreview(); break;
        case 'copyPromptPreview': {
          const box = $panel && $panel.find('[data-role=promptPreviewText]')[0];
          let text = String(box && box.textContent || '').trim();
          if (!text || text === '（当前没有可预览内容）') {
            try {
              const unitSelect = $panel.find('[data-role=promptPreviewUnit]')[0];
              const preview = await buildWaiterPromptPreviewData(unitSelect && unitSelect.value);
              text = buildPromptFinalText(preview.messages);
            } catch (error) {
              toast('预览生成失败：' + (error && error.message || error));
              break;
            }
          }
          if (!text) { toast('没有可复制的预览内容'); break; }
          const ok = await copyTextToClipboard(text);
          toast(ok ? '提示词已复制' : text);
          break;
        }
        case 'formatFixLatest': {
          try {
            await fixLatestMessageTags({ notify: true, force: true });
          } catch (_) {}
          break;
        }
        case 'formatFixReset': {
          CONFIG.formatFix = structuredCloneSafe(DEFAULT_FORMAT_FIX_CONFIG);
          saveConfig();
          syncApiTab();
          toast('已恢复格式修复默认规则');
          break;
        }
        case 'newRegex': {
          getRegexes().push(newRegexCard());
          saveConfig(); renderRegexList();
          openRegexEditor(getRegexes()[getRegexes().length - 1].id);
          break;
        }
        case 'importRegex': importRegexFile(); break;
        case 'resetBuiltin': {
          if (!confirm('恢复「点单标记隐藏」这条框架正则？\n审核美化等玩法正则属于具体方案，不会被这条按钮改动。')) break;
          const defaults = structuredCloneSafe(DEFAULT_REGEXES);
          const list = getRegexes();
          defaults.forEach(d => {
            const idx = list.findIndex(c => c && c.id === d.id);
            if (idx >= 0) list[idx] = d; else list.unshift(d);
          });
          saveConfig(); renderRegexList(); syncRegexes();
          toast('已恢复点单标记隐藏');
          break;
        }
        case 'rxExport': { const row = actEl.closest('[data-rid]'); if (row) exportRegexCard(row.getAttribute('data-rid')); break; }
        case 'rxEdit': { const row = actEl.closest('[data-rid]'); if (row) openRegexEditor(row.getAttribute('data-rid')); break; }
        case 'rxDel': {
          const row = actEl.closest('[data-rid]');
          if (row) {
            const id = row.getAttribute('data-rid');
            const card = findRegexCard(id);
            if (card && isBuiltinRegex(card)) { toast('内置正则不可删除（可关闭或编辑）'); break; }
            CONFIG.regexes = getRegexes().filter(c => c.id !== id);
            saveConfig(); renderRegexList(); syncRegexes();
          }
          break;
        }
        case 'rxSave': saveRegexEditor(); break;
        case 'rxCancel': closeRegexEditor(); break;
        case 'selAll': case 'selNone': {
          const profile = getCurrentWorldbookProfile();
          const book = profile.selectedBook;
          const entries = sortWorldbookEntries(await loadEntries(book), { orderDesc: true });
          profile.enabledEntries[book] = act === 'selAll' ? entries.map(x => x.uid) : [];
          saveConfig();
          syncBookListMeta();
          renderEntries();
          requestPromptPreviewRender();
          break;
        }
        case 'selMatchTavern': {
          const profile = getCurrentWorldbookProfile();
          const book = profile.selectedBook;
          if (!book) { toast('还没有选中世界书'); break; }
          const entries = sortWorldbookEntries(await loadEntries(book), { orderDesc: true });
          profile.enabledEntries[book] = tavernEnabledUids(entries);
          saveConfig();
          syncBookListMeta();
          renderEntries();
          requestPromptPreviewRender();
          toast('已按酒馆这本世界书的实际启用状态勾选');
          break;
        }
        case 'loreJumpPrimary': {
          const primary = await selectPrimaryWorldbook();
          if (!primary) break;
          await renderBookSelect();
          toast(`已定位到主世界书：${primary}`);
          break;
        }
        case 'loreRefresh': {
          _charPrimaryBookLoaded = false;
          await renderBookSelect();
          await renderEntries();
          toast('世界书列表已刷新');
          break;
        }
        case 'loreSelectToggle': {
          _loreSelectOpen = !_loreSelectOpen;
          syncLoreSelectUi();
          break;
        }
        case 'loreSelectHelp': {
          _loreSelectHelpOpen = !_loreSelectHelpOpen;
          syncLoreSelectUi();
          break;
        }
        case 'loreSelectUseExample': {
          const text = loreSelectExampleText(actEl.getAttribute('data-example'));
          if (!text) break;
          const current = String(getCurrentWorldbookProfile().selectEjs || '').trim();
          if (current && current !== text && !confirm('当前脚本会被示例覆盖，确定填入？')) break;
          applyLoreSelectExample(text);
          break;
        }
        case 'loreSelectTrial': {
          const profile = getCurrentWorldbookProfile();
          const textarea = $panel.find('[data-role=loreSelectEjs]')[0];
          if (textarea) profile.selectEjs = textarea.value;
          saveConfig();
          const resultEl = $panel.find('[data-role=loreSelectResult]')[0];
          if (resultEl) resultEl.textContent = '试运行中…';
          try {
            const preview = await previewWorldbookSelectEjs(profile);
            _loreSelectPreview = {
              ran: true,
              matched: preview.matched || [],
              unmatched: preview.unmatched || [],
              extraCount: preview.extraCount || 0,
              error: preview.error || '',
              script: String(profile.selectEjs || ''),
            };
          } catch (err) {
            _loreSelectPreview = { ran: true, matched: [], unmatched: [], extraCount: 0, error: err && err.message ? String(err.message) : '试运行失败', script: String(profile.selectEjs || '') };
          }
          syncLoreSelectUi();
          renderEntryRowsFromCache();
          toast(_loreSelectPreview.error ? '试运行未完成' : `试运行完成，额外 ${_loreSelectPreview.extraCount} 条`);
          break;
        }
        case 'loreEntryToggle': {
          const entry = actEl.closest('.entry');
          const body = entry && entry.querySelector('.entry-content[data-lazy]');
          if (body && !body.dataset.loaded) {
            body.textContent = _loreContentByUid.get(String(entry.getAttribute('data-uid'))) || '（空）';
            body.dataset.loaded = '1';
          }
          if (entry) entry.classList.toggle('open');
          break;
        }
        case 'loreMore': {
          _loreVisibleCount += LORE_PAGE_SIZE;
          renderEntries({ append: true });
          break;
        }
      }
    });

    // 删除模块（委托）
    root.addEventListener('click', (e) => {
      const sdel = e.target.closest('[data-act="delSpecialist"]');
      if (sdel) {
        const card = sdel.closest('[data-uid]');
        const id = card && card.getAttribute('data-uid');
        if (id && Array.isArray(CONFIG.units)) {
          CONFIG.units = CONFIG.units.filter(u => u.id !== id);
          saveConfig(); renderUnits(); renderOutputs(); requestPromptPreviewRender();
        }
        return;
      }
      const del = e.target.closest('.m-del, .api-del');
      if (!del) return;
      const apiCard = del.closest('[data-apiid]');
      if (apiCard && del.classList.contains('api-del')) {
        const id = apiCard.getAttribute('data-apiid');
        const pool = getApiPool();
        if (pool.length <= 1) { toast('至少保留 1 个副 API'); return; }
        CONFIG.apiPool = pool.filter(api => api.id !== id);
        for (const u of getUnits()) {
          if (u && u.impl && u.impl.sub && u.impl.sub.apiId === id) u.impl.sub.apiId = '';
        }
        normalizeApiPoolConfig();
        saveConfig(); renderApiPool(); renderUnits();
        toast('已删除副 API');
        return;
      }
      // 输出模块删除
      const ocard = del.closest('[data-oid]');
      if (ocard) {
        const oid = ocard.getAttribute('data-oid');
        if (CONFIG.review && Array.isArray(CONFIG.review.outputs)) {
          CONFIG.review.outputs = CONFIG.review.outputs.filter(o => o.id !== oid);
          saveConfig(); renderOutputs(); requestPromptPreviewRender();
        }
        return;
      }
      // 格式字段删除走 data-act="delField"（在通用 click switch 里处理）
      const card = del.closest('[data-mid]');
      if (!card) return;
      const id = card.getAttribute('data-mid');
      if ([WAITER_BODY_MODULE_ID, WAITER_WORLDBOOK_MODULE_ID, WAITER_TOOL_MODULE_ID].includes(id)) {
        toast('固定提示词模块不可删除');
        return;
      }
      const preset = getCurrentPreset();
      preset.modules = preset.modules.filter(m => m.id !== id);
      saveConfig(); renderModules(); requestPromptPreviewRender();
    });

    // 单元：字段表增删 + 内联字段增删（委托）
    root.addEventListener('click', (e) => {
      const card = e.target.closest('.card[data-uid]');
      if (!card) return;
      const id = card.getAttribute('data-uid');
      const unit = getUnitById(id);
      if (!unit) return;
      if (e.target.closest('.u-f-view')) {
        const next = e.target.closest('.u-f-view').getAttribute('data-view');
        const ui = getFieldEditorUi(id);
        if (next === 'tree' && ui.jsonError) return;
        setFieldEditorView(id, next);
        renderUnits();
        return;
      }
      if (e.target.closest('.u-f-add')) {
        if (!unit.impl.sub) unit.impl.sub = { apiId: '', presetName: CONFIG.currentPreset || '默认', worldbookProfileId: 'default', format: { intro: WAITER_FORMAT_INTRO_DEFAULT, fields: [], advanced: false, customText: '' } };
        if (!unit.impl.sub.format) unit.impl.sub.format = { intro: WAITER_FORMAT_INTRO_DEFAULT, fields: [], advanced: false, customText: '' };
        unit.impl.sub.format.fields = unit.impl.sub.format.fields || [];
        if (addChildAtFocus(unit.impl.sub.format.fields, getFieldEditorUi(id).focus)) {
          saveConfig(); renderUnits(); renderOutputs(); requestPromptPreviewRender();
        }
        return;
      }
      if (e.target.closest('.u-f-enter') || e.target.closest('.u-f-crumb')) {
        const path = parseFieldPath((e.target.closest('.u-f-enter') || e.target.closest('.u-f-crumb')).getAttribute('data-fpath'));
        if (path) {
          setFieldEditorFocus(id, path);
          renderUnits();
        }
        return;
      }
      if (e.target.closest('.u-f-del')) {
        const path = parseFieldPath(e.target.closest('.u-f-del').getAttribute('data-fpath'));
        const fields = unit.impl.sub && unit.impl.sub.format && unit.impl.sub.format.fields;
        if (removeFieldAtPath(fields, path)) {
          saveConfig(); renderUnits(); renderOutputs(); requestPromptPreviewRender();
        }
        return;
      }
      if (e.target.closest('.u-i-add')) {
        if (!unit.impl.inline) unit.impl.inline = { fields: [] };
        unit.impl.inline.fields = unit.impl.inline.fields || [];
        unit.impl.inline.fields.push({ name: '新字段', content: '' });
        saveConfig(); renderUnits(); renderOutputs(); requestPromptPreviewRender();
        return;
      }
      if (e.target.closest('.u-i-del')) {
        const row = e.target.closest('.u-inl-row');
        const idx = row && Number(row.getAttribute('data-iidx'));
        if (unit.impl.inline && Number.isInteger(idx)) {
          unit.impl.inline.fields.splice(idx, 1);
          saveConfig(); renderUnits(); renderOutputs(); requestPromptPreviewRender();
        }
        return;
      }
    });

    // 正则列表：拖拽排序（委托）
    let _dragRid = null;
    const inRegexList = (el) => el && el.closest && el.closest('[data-role=regexList]');
    // 仅从把手 .rx-grip 起拖：按下时临时给该行加 draggable
    root.addEventListener('mousedown', (e) => {
      const grip = e.target.closest && e.target.closest('.rx-grip');
      const row = grip && grip.closest('.rx-row');
      if (row) row.setAttribute('draggable', 'true');
    });
    const clearDraggable = () => root.querySelectorAll('.rx-row[draggable=true]').forEach(r => r.removeAttribute('draggable'));
    root.addEventListener('mouseup', clearDraggable);
    root.addEventListener('dragstart', (e) => {
      const row = e.target.closest && e.target.closest('.rx-row');
      if (!row || !inRegexList(row)) return;
      _dragRid = row.getAttribute('data-rid');
      row.classList.add('rx-dragging');
      try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', _dragRid); } catch (_) {}
    });
    root.addEventListener('dragend', (e) => {
      const row = e.target.closest && e.target.closest('.rx-row');
      if (row) row.classList.remove('rx-dragging');
      root.querySelectorAll('.rx-row.rx-over').forEach(r => r.classList.remove('rx-over'));
      clearDraggable();
      _dragRid = null;
    });
    root.addEventListener('dragover', (e) => {
      if (_dragRid == null || !inRegexList(e.target)) return;
      e.preventDefault();
      const row = e.target.closest('.rx-row');
      root.querySelectorAll('.rx-row.rx-over').forEach(r => { if (r !== row) r.classList.remove('rx-over'); });
      if (row && row.getAttribute('data-rid') !== _dragRid) row.classList.add('rx-over');
    });
    root.addEventListener('drop', (e) => {
      if (_dragRid == null || !inRegexList(e.target)) return;
      e.preventDefault();
      const targetRow = e.target.closest('.rx-row');
      const arr = getRegexes();
      const from = arr.findIndex(c => c.id === _dragRid);
      if (from < 0) { _dragRid = null; return; }
      const [moved] = arr.splice(from, 1);
      const toId = targetRow ? targetRow.getAttribute('data-rid') : null;
      if (toId == null || toId === _dragRid) {
        arr.push(moved);
      } else {
        const to = arr.findIndex(c => c.id === toId);
        arr.splice(to < 0 ? arr.length : to, 0, moved);
      }
      _dragRid = null;
      saveConfig(); renderRegexList(); syncRegexes();
    });

    // 中间模块 / 待审核正文：拖拽排序（委托）。固定块不参与。
    let _dragMid = null;
    const inModuleList = (el) => el && el.closest && el.closest('[data-role=moduleList]');
    const draggableMidCard = (el) => {
      const card = el && el.closest && el.closest('[data-mid]');
      return card && inModuleList(card) ? card : null;
    };
    root.addEventListener('mousedown', (e) => {
      const grip = e.target.closest && e.target.closest('.m-grip');
      const card = grip && grip.closest('[data-mid]');
      if (card && inModuleList(card)) card.setAttribute('draggable', 'true');
    });
    const clearMidDraggable = () => root.querySelectorAll('[data-mid][draggable=true]').forEach(r => r.removeAttribute('draggable'));
    root.addEventListener('mouseup', clearMidDraggable);
    root.addEventListener('dragstart', (e) => {
      const card = draggableMidCard(e.target);
      if (!card) return;
      _dragMid = card.getAttribute('data-mid');
      card.classList.add('m-dragging');
      try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', _dragMid); } catch (_) {}
    });
    root.addEventListener('dragend', (e) => {
      const card = e.target.closest && e.target.closest('[data-mid]');
      if (card) card.classList.remove('m-dragging');
      root.querySelectorAll('[data-mid].m-over').forEach(r => r.classList.remove('m-over'));
      clearMidDraggable();
      _dragMid = null;
    });
    root.addEventListener('dragover', (e) => {
      if (_dragMid == null || !inModuleList(e.target)) return;
      e.preventDefault();
      const card = e.target.closest('[data-mid]');
      root.querySelectorAll('[data-mid].m-over').forEach(r => { if (r !== card) r.classList.remove('m-over'); });
      if (card && card.getAttribute('data-mid') !== _dragMid) card.classList.add('m-over');
    });
    root.addEventListener('drop', (e) => {
      if (_dragMid == null || !inModuleList(e.target)) return;
      e.preventDefault();
      const targetCard = e.target.closest('[data-mid]');
      const arr = getCurrentPreset().modules || [];
      const from = arr.findIndex(m => m.id === _dragMid);
      if (from < 0) { _dragMid = null; return; }
      const [moved] = arr.splice(from, 1);
      const toId = targetCard ? targetCard.getAttribute('data-mid') : null;
      if (toId == null || toId === _dragMid) {
        arr.push(moved);
      } else {
        const to = arr.findIndex(m => m.id === toId);
        arr.splice(to < 0 ? arr.length : to, 0, moved);
      }
      _dragMid = null;
      saveConfig(); renderModules(); requestPromptPreviewRender();
    });

    // 输出模块：拖拽排序（委托）
    let _dragOid = null;
    const inOutputList = (el) => el && el.closest && el.closest('[data-role=outputList]');
    root.addEventListener('mousedown', (e) => {
      const grip = e.target.closest && e.target.closest('.m-grip');
      const card = grip && grip.closest('[data-oid]');
      if (card && inOutputList(card)) card.setAttribute('draggable', 'true');
    });
    const clearOidDraggable = () => root.querySelectorAll('[data-oid][draggable=true]').forEach(r => r.removeAttribute('draggable'));
    root.addEventListener('mouseup', clearOidDraggable);
    root.addEventListener('dragstart', (e) => {
      const card = e.target.closest && e.target.closest('[data-oid]');
      if (!card || !inOutputList(card)) return;
      _dragOid = card.getAttribute('data-oid');
      card.classList.add('m-dragging');
      try { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', _dragOid); } catch (_) {}
    });
    root.addEventListener('dragend', (e) => {
      const card = e.target.closest && e.target.closest('[data-oid]');
      if (card) card.classList.remove('m-dragging');
      root.querySelectorAll('[data-oid].m-over').forEach(r => r.classList.remove('m-over'));
      clearOidDraggable();
      _dragOid = null;
    });
    root.addEventListener('dragover', (e) => {
      if (_dragOid == null || !inOutputList(e.target)) return;
      e.preventDefault();
      const card = e.target.closest('[data-oid]');
      root.querySelectorAll('[data-oid].m-over').forEach(r => { if (r !== card) r.classList.remove('m-over'); });
      if (card && card.getAttribute('data-oid') !== _dragOid) card.classList.add('m-over');
    });
    root.addEventListener('drop', (e) => {
      if (_dragOid == null || !inOutputList(e.target)) return;
      e.preventDefault();
      const targetCard = e.target.closest('[data-oid]');
      const arr = getReviewOutputs();
      const from = arr.findIndex(o => o.id === _dragOid);
      if (from < 0) { _dragOid = null; return; }
      const [moved] = arr.splice(from, 1);
      const toId = targetCard ? targetCard.getAttribute('data-oid') : null;
      if (toId == null || toId === _dragOid) {
        arr.push(moved);
      } else {
        const to = arr.findIndex(o => o.id === toId);
        arr.splice(to < 0 ? arr.length : to, 0, moved);
      }
      _dragOid = null;
      saveConfig(); renderOutputs(); requestPromptPreviewRender();
    });

    // 输入变更（input/change）
    const onChange = async (e) => {
      const t = e.target;
      if (t.matches && t.matches('[data-db-column-name],[data-db-column-type],[data-db-column-primary]')) {
        const form = t.closest('[data-db-create]');
        syncDbCreateForm(form);
        const errorBox = form && form.querySelector('[data-role=dbCreateErrors]');
        if (errorBox) errorBox.textContent = '';
        return;
      }
      const presetRoot = t.closest && t.closest('.prompt-preset-v2');
      if (presetRoot) {
        const preset = getCurrentPreset();
        const blockRole = t.getAttribute && t.getAttribute('data-preset-block-role');
        const blockContent = t.getAttribute && t.getAttribute('data-preset-block-content');
        if (blockRole && preset[blockRole]) preset[blockRole].role = ['system', 'user', 'assistant'].includes(t.value) ? t.value : 'system';
        else if (blockContent && preset[blockContent]) preset[blockContent].content = t.value;
        else {
          const moduleEl = t.closest('[data-module-id]');
          const module = moduleEl && preset.modules.find(item => item.id === moduleEl.getAttribute('data-module-id'));
          if (module && t.matches('[data-module-name]')) module.name = t.value;
          else if (module && t.matches('[data-module-content]')) module.content = t.value;
          else if (module && t.matches('[data-module-input-label]')) module.inputLabel = t.value;
          else if (module && t.matches('[data-module-role]')) module.role = ['system','user','assistant'].includes(t.value) ? t.value : 'system';
          else if (module && t.matches('[data-module-enabled]')) module.enabled = t.checked;
        }
        saveConfig(); requestPromptPreviewRender(); return;
      }
      if (t.matches && t.matches('[data-role=promptPreviewUnit]')) { requestPromptPreviewRender(); return; }
      // API / 高级参数
      if (t.matches('[data-cfg]')) {
        const path = t.getAttribute('data-cfg');
        let val = t.type === 'checkbox' ? t.checked : t.value;
        if (t.type === 'number') val = Number(val);
        setByPath(CONFIG, path, val);
        saveConfig();
        if (path === 'regexEnabled' || path.indexOf('review.') === 0) syncRegexes();
        return;
      }
      // 副 API 池字段
      const apiCard = t.closest('[data-apiid]');
      if (apiCard) {
        const id = apiCard.getAttribute('data-apiid');
        const api = getApiPool().find(x => x.id === id);
        if (api) {
          if (t.classList.contains('api-name')) api.name = t.value;
          else if (t.classList.contains('api-en')) api.enabled = t.checked;
          else if (t.classList.contains('api-source')) api.source = t.value;
          else if (t.classList.contains('api-url')) api.url = t.value;
          else if (t.classList.contains('api-key')) api.key = t.value;
          else if (t.classList.contains('api-model')) api.model = t.value;
          normalizeApiPoolConfig();
          saveConfig();
          renderUnits();
        }
        return;
      }
      // 正则行：启用开关
      if (t.classList.contains('rx-en')) {
        const row = t.closest('[data-rid]');
        if (!row) return;
        const card = findRegexCard(row.getAttribute('data-rid'));
        if (card) {
          card.disabled = !t.checked;
          const nameEl = row.querySelector('.rx-name');
          if (nameEl) nameEl.classList.toggle('off', card.disabled);
          saveConfig(); syncRegexes();
        }
        return;
      }
      const ocard = t.closest('[data-oid]');
      if (ocard) {
        const id = ocard.getAttribute('data-oid');
        const o = getReviewOutputs().find(x => x.id === id);
          if (o) {
            if (t.classList.contains('out-name')) o.name = t.value;
            else if (t.classList.contains('out-en')) o.enabled = t.checked;
            else if (t.classList.contains('out-source')) { o.source = OUTPUT_SOURCES.includes(t.value) ? t.value : OUTPUT_SOURCE_RENDER; saveConfig(); renderOutputs(); requestPromptPreviewRender(); return; }
            else if (t.classList.contains('out-template')) o.template = t.value;
            else if (t.classList.contains('out-subscribe-check')) { o.subscribe = Array.from(ocard.querySelectorAll('.out-subscribe-check:checked,.out-subscribe-legacy')).map(item => item.value).filter(Boolean); }
            else if (t.classList.contains('out-subscribe')) o.subscribe = t.value.split(/\r?\n|,/).map(s => s.trim()).filter(Boolean);
            else if (t.classList.contains('out-source-unit')) { o.sourceUnitId = t.value; saveConfig(); renderOutputs(); requestPromptPreviewRender(); return; }
            else if (t.classList.contains('out-depth')) o.depth = Number(t.value) || 0;
          else if (t.classList.contains('out-role')) o.role = ['user', 'system', 'assistant'].includes(t.value) ? t.value : 'system';
          else if (t.classList.contains('out-condition-mode')) {
            o.conditionMode = ['always', 'truthy', 'falsy', 'equals', 'not_equals'].includes(t.value) ? t.value : 'always';
            if (o.conditionMode !== 'always' && !String(o.conditionField || '').trim()) {
              const unit = getUnitById(o.sourceUnitId);
              const fields = unit ? getUnitReturnFields(unit) : [];
              o.conditionField = (fields[0] && fields[0].key) || '';
            }
            saveConfig(); renderOutputs(); requestPromptPreviewRender(); return;
          }
          else if (t.classList.contains('out-condition-field')) o.conditionField = t.value;
          else if (t.classList.contains('out-condition-value')) o.conditionValue = t.value;
          else if (t.classList.contains('out-wb-book')) { o.wbTarget = o.wbTarget || {}; o.wbTarget.bookName = t.value.trim(); }
          else if (t.classList.contains('out-wb-comment')) { o.wbTarget = o.wbTarget || {}; o.wbTarget.comment = t.value.trim(); }
          else if (t.classList.contains('out-wb-disabled')) { o.wbTarget = o.wbTarget || {}; o.wbTarget.disabled = t.checked; }
          else if (t.classList.contains('out-write-strategy')) o.writeStrategy = t.value === 'append' ? 'append' : 'overwrite';
          else if (t.classList.contains('out-content-format')) o.contentFormat = ['text','json','yaml'].includes(t.value) ? t.value : 'text';
          else if (t.classList.contains('out-db-table')) { o.dbTarget = o.dbTarget || {}; o.dbTarget.table = t.value.trim(); }
          else if (t.classList.contains('out-row-mode')) { o.dbTarget = o.dbTarget || {}; o.dbTarget.rowMode = t.value === 'batch' ? 'batch' : 'single'; }
          else if (t.classList.contains('out-rows-from')) { o.dbTarget = o.dbTarget || {}; o.dbTarget.rowsFrom = t.value.trim(); }
          else if (t.classList.contains('out-pk-from')) { o.dbTarget = o.dbTarget || {}; o.dbTarget.primaryKeyFrom = t.value.trim(); }
          else if (t.classList.contains('out-map-column') || t.classList.contains('out-map-from')) {
            o.dbTarget = o.dbTarget || {}; if (!Array.isArray(o.dbTarget.values)) o.dbTarget.values = [];
            const row = t.closest('[data-map-index]'); const mapping = row && o.dbTarget.values[Number(row.getAttribute('data-map-index'))];
            if (mapping) { if (t.classList.contains('out-map-column')) mapping.column = t.value.trim(); else mapping.from = t.value.trim(); }
          }
          else if (t.classList.contains('out-placement')) {
            o.placement = t.value;
            saveConfig(); renderOutputs(); requestPromptPreviewRender(); return;
          }
          saveConfig();
          requestPromptPreviewRender();
        }
        return;
      }
      // 提示词模块字段
      const card = t.closest('[data-mid]');
      if (card) {
        const id = card.getAttribute('data-mid');
        const m = getCurrentPreset().modules.find(x => x.id === id);
        if (m) {
          if (t.classList.contains('m-name')) m.name = t.value;
          else if (t.classList.contains('m-en')) m.enabled = t.checked;
          else if (t.classList.contains('m-content')) m.content = t.value;
          else if (t.classList.contains('m-role')) m.role = t.value === 'user' ? 'user' : 'system';
          saveConfig();
          requestPromptPreviewRender();
        }
        return;
      }
      // 单元字段。必须限定 .card：世界书条目行也有 data-uid，不能当成单元。
      const ucard = t.closest('.card[data-uid]');
      if (ucard) {
        const id = ucard.getAttribute('data-uid');
        const unit = getUnitById(id);
        if (unit) {
          if (!unit.trigger || typeof unit.trigger !== 'object') unit.trigger = { type: 'auto' };
          if (!unit.impl || typeof unit.impl !== 'object') unit.impl = { type: 'sub' };
          if (!unit.impl.sub || typeof unit.impl.sub !== 'object') unit.impl.sub = { apiId: '', presetName: CONFIG.currentPreset || '默认', worldbookProfileId: 'default', format: { intro: WAITER_FORMAT_INTRO_DEFAULT, fields: [], advanced: false, customText: '' } };
          if (!unit.impl.sub.format || typeof unit.impl.sub.format !== 'object') unit.impl.sub.format = { intro: WAITER_FORMAT_INTRO_DEFAULT, fields: [], advanced: false, customText: '' };
          if (!unit.impl.inline || typeof unit.impl.inline !== 'object') unit.impl.inline = { fields: [] };
          if (!unit.retry || typeof unit.retry !== 'object') unit.retry = { enabled: true, maxRetries: 3 };
          if (t.classList.contains('u-en')) { unit.enabled = t.checked; saveConfig(); renderUnits(); renderOutputs(); requestPromptPreviewRender(); return; }
          else if (t.classList.contains('u-name')) unit.name = t.value;
          else if (t.classList.contains('u-trigger')) { unit.trigger.type = ['auto', 'order', 'pre'].includes(t.value) ? t.value : 'auto'; normalizeStewards(); saveConfig(); renderUnits(); renderOutputs(); requestPromptPreviewRender(); return; }
          else if (t.classList.contains('u-everyn')) unit.trigger.everyN = Math.max(1, Math.floor(Number(t.value)) || 1);
          else if (t.classList.contains('u-keyword')) { unit.trigger.keyword = t.value; saveConfig(); renderRecipe(); requestPromptPreviewRender(); return; }
          else if (t.classList.contains('u-situation')) { unit.trigger.situation = t.value; saveConfig(); renderRecipe(); return; }
          else if (t.classList.contains('u-impl')) { unit.impl.type = t.value === 'inline' ? 'inline' : 'sub'; if (unit.impl.type === 'inline') { unit.impl.sub.steward = false; unit.decisionSource = 'self'; } saveConfig(); renderUnits(); renderOutputs(); requestPromptPreviewRender(); return; }
          else if (t.classList.contains('u-steward')) { unit.impl.sub.steward = t.checked; if (t.checked) unit.decisionSource = 'self'; normalizeStewards(); saveConfig(); renderUnits(); renderOutputs(); requestPromptPreviewRender(); return; }
          else if (t.classList.contains('u-decision')) { unit.decisionSource = String(t.value || 'self'); normalizeStewards(); saveConfig(); renderUnits(); requestPromptPreviewRender(); return; }
          else if (t.classList.contains('u-timeout')) unit.timeoutMs = Math.max(1000, Number(t.value) || 120000);
          else if (t.classList.contains('u-retry-en')) {
            unit.retry.enabled = t.checked;
            const n = ucard.querySelector('.u-retry-n');
            if (n) n.disabled = !t.checked;
          }
          else if (t.classList.contains('u-retry-n')) unit.retry.maxRetries = Math.min(10, Math.max(0, Math.floor(Number(t.value)) || 0));
          else if (t.classList.contains('u-api')) unit.impl.sub.apiId = t.value;
          else if (t.classList.contains('u-preset')) unit.impl.sub.presetName = t.value;
          else if (t.classList.contains('u-response-mode')) {
            unit.impl.sub.responseMode = ['text', 'json', 'dual_block', 'json_patch'].includes(t.value) ? t.value : 'json';
            saveConfig(); renderUnits(); renderOutputs(); requestPromptPreviewRender(); return;
          }
          else if (t.classList.contains('u-ctxturns')) unit.impl.sub.contextTurns = Math.max(1, Math.floor(Number(t.value)) || 6);
          else if (t.classList.contains('u-f-json')) {
            const ui = getFieldEditorUi(id);
            ui.jsonDraft = t.value;
            const parsed = parseUnitFieldsJson(t.value);
            const status = ucard.querySelector('.u-f-json-status');
            if (!parsed.ok) {
              ui.jsonError = parsed.error;
              if (status) { status.className = 'u-f-json-status is-error'; status.textContent = parsed.error; }
              return;
            }
            unit.impl.sub.format.fields = parsed.fields;
            ui.jsonError = '';
            if (e.type !== 'input') {
              ui.jsonDraft = stringifyUnitFields(parsed.fields);
              t.value = ui.jsonDraft;
            }
            if (status) { status.className = 'u-f-json-status'; status.textContent = '已解析并写入字段树。'; }
            const ret = ucard.querySelector('.u-ret');
            if (ret) ret.innerHTML = unitReturnChipsHtml(unit);
            saveConfig(); renderOutputs(); requestPromptPreviewRender(); return;
          }
          else if (t.classList.contains('u-f-key') || t.classList.contains('u-f-type') || t.classList.contains('u-f-desc') || t.classList.contains('u-f-keyname')) {
            const path = parseFieldPath(t.getAttribute('data-fpath'));
            const fld = getNodeAtPath(unit.impl.sub.format.fields, path);
            if (fld) {
              if (t.classList.contains('u-f-key')) fld.key = t.value.trim();
              else if (t.classList.contains('u-f-keyname')) fld.keyName = t.value.trim() || '名称';
              else if (t.classList.contains('u-f-type')) {
                if (!sameDisplayedType(fld.type, t.value)) {
                  applyFieldType(fld, t.value);
                  retreatFocusIfNeeded(id, unit.impl.sub.format.fields);
                  saveConfig(); renderUnits(); renderOutputs(); requestPromptPreviewRender(); return;
                }
              }
              else if (t.classList.contains('u-f-desc')) fld.desc = t.value;
              const ret = ucard.querySelector('.u-ret');
              if (ret) ret.innerHTML = unitReturnChipsHtml(unit);
              saveConfig(); renderOutputs(); requestPromptPreviewRender(); return;
            }
          }
          else if (t.classList.contains('u-i-name') || t.classList.contains('u-i-content')) {
            const row = t.closest('.u-inl-row');
            const fld = row && unit.impl.inline.fields[Number(row.getAttribute('data-iidx'))];
            if (fld) {
              if (t.classList.contains('u-i-name')) fld.name = t.value.trim();
              else if (t.classList.contains('u-i-content')) fld.content = t.value;
              const ret = ucard.querySelector('.u-ret');
              if (ret) ret.innerHTML = unitReturnChipsHtml(unit);
              saveConfig(); renderOutputs(); requestPromptPreviewRender(); return;
            }
          }
          saveConfig();
          renderOutputs();
          requestPromptPreviewRender();
        }
        return;
      }
      // 方案切换
      if (t.matches('[data-role=schemeSelect]')) {
        if (switchScheme(t.value)) { saveConfig(); renderAllPanel({ resetAgent: true }); toast('已切换方案'); }
        return;
      }
      // 预设切换
      if (t.matches('[data-role=presetSelect]')) {
        CONFIG.currentPreset = t.value; saveConfig(); renderModules(); renderOutputs(); requestPromptPreviewRender(); return;
      }
      if (t.matches('[data-role=worldbookActivationMode]')) {
        const profile = getCurrentWorldbookProfile();
        profile.activationMode = t.value === 'force_selected' ? 'force_selected' : 'respect_activation';
        saveConfig(); requestPromptPreviewRender(); return;
      }
      if (t.matches('[data-role=loreSelectEjs]')) {
        const profile = getCurrentWorldbookProfile();
        profile.selectEjs = t.value;
        if (_loreSelectPreview.ran) _loreSelectPreview = { ran: false, matched: [], unmatched: [], extraCount: 0, error: '', script: '' };
        saveConfig();
        syncLoreSelectUi();
        renderEntryRowsFromCache();
        requestPromptPreviewRender();
        return;
      }
      if (t.matches('[data-dv-from]')) {
        const card = t.closest('[data-view-id]');
        const views = getDataViews();
        const id = card && card.getAttribute('data-view-id');
        const index = views.findIndex(item => item.id === id);
        if (index >= 0 && card) {
          _dbOpenViewEditorId = id || '';
          views[index] = readDataViewFromEditor(card, views[index]);
          normalizeDataViews();
          saveConfig();
          renderDbPanel();
        }
        return;
      }
      if (t.matches('[data-role=wbProjectionMaster]')) {
        setWorldbookProjectionEnabled(t.checked);
        saveConfig();
        projectWorldbookBindings({ source: t.checked ? 'master-on' : 'master-off', toastResult: true })
          .then(() => renderDbPanel())
          .catch(() => {});
        return;
      }
      if (t.classList.contains('wb-bind-en')) {
        const list = getWorldbookBindings();
        const id = t.getAttribute('data-id');
        const index = list.findIndex(item => item.id === id);
        if (index >= 0) {
          list[index].enabled = t.checked;
          normalizeWorldbookBindings();
          saveConfig();
          projectWorldbookBindings({ source: 'binding-toggle', toastResult: true })
            .then(() => renderDbPanel())
            .catch(() => {});
        }
        return;
      }
      if (t.matches('[data-wb-activation],[data-wb-view]')) {
        syncWorldbookBindingFormUi(t.closest('[data-binding-id]'));
        return;
      }
      if (t.matches('[data-wb-from]')) {
        const card = t.closest('[data-binding-id]');
        const list = getWorldbookBindings();
        const id = card && card.getAttribute('data-binding-id');
        const index = list.findIndex(item => item.id === id);
        if (index >= 0 && card) {
          list[index] = readWorldbookBindingFromForm(card, list[index]);
          normalizeWorldbookBindings();
          saveConfig();
          renderDbPanel();
        }
        return;
      }
      if (t.matches('[data-dv-select]')) {
        const picker = t.closest('[data-role="dvFieldPicker"]');
        refreshDvFieldPicker(picker);
        return;
      }
      if (t.matches('[data-role=bookSelect]')) {
        await pickWorldbook(t.value);
        return;
      }
      if (t.classList.contains('lore-book-en')) {
        const profile = getCurrentWorldbookProfile();
        const book = profile.selectedBook;
        if (!book) { t.checked = false; toast('还没有选中世界书'); return; }
        setWorldbookEnabled(book, t.checked);
        return;
      }
      // 世界书条目勾选
      if (t.classList.contains('e-chk')) {
        const entryEl = t.closest('.entry');
        if (!entryEl) { t.checked = false; return; }
        const uid = entryEl.getAttribute('data-uid');
        const profile = getCurrentWorldbookProfile();
        const book = profile.selectedBook;
        if (!book) { t.checked = false; toast('还没有选中世界书'); return; }
        profile.enabledEntries[book] = toggleWorldbookUid(profile.enabledEntries[book], uid, t.checked);
        saveConfig();
        syncBookListMeta();
        requestPromptPreviewRender();
        const countEl = $panel.find('[data-role=loreCount]')[0];
        if (countEl) countEl.textContent = loreSelectionSummary(profile, book, _loreRows);
        return;
      }
    };
    root.addEventListener('change', onChange);
    root.addEventListener('input', (e) => { if (e.target.matches('textarea,input,[data-cfg],.m-name,.t-keyword')) onChange(e); });
    root.addEventListener('toggle', (e) => {
      const t = e.target;
      if (!(t instanceof HTMLDetailsElement) || !t.matches('[data-role="dataViewVisual"]')) return;
      const card = t.closest('[data-view-id]');
      const id = card && card.getAttribute('data-view-id') || '';
      if (t.open) _dbOpenViewEditorId = id;
      else if (_dbOpenViewEditorId === id) _dbOpenViewEditorId = '';
    }, true);

    // 搜索
    const searchEl = root.querySelector('[data-role=loreSearch]');
    if (searchEl) searchEl.addEventListener('input', debounce(() => renderEntries(), 250));

    // 点击遮罩关闭
    root.addEventListener('mousedown', (e) => { if (e.target === root) hidePanel(); });
  }

  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

  // 主模式页（顶栏分段）vs 高级页（侧栏）。决定切换后是否显示侧栏。
  let _sideCollapsed = true;  // 左侧常驻图标栏：默认收起成窄 rail（仅图标），点展开钮才铺出文字
  const PANEL_SIZE_KEY = `${SCRIPT_ID}_panel_fullscreen`;
  function readPanelFullscreenPref() {
    try {
      const raw = getCore().win.localStorage.getItem(PANEL_SIZE_KEY);
      if (raw === '0' || raw === 'false') return false;
      if (raw === '1' || raw === 'true') return true;
    } catch (_) {}
    return true; // 默认全屏打开
  }
  let _panelFullscreen = readPanelFullscreenPref();

  function applyPanelSize() {
    if (!$panel || !$panel[0]) return;
    const frame = $panel[0].querySelector(`#${SCRIPT_ID}-frame`) || $panel[0].firstElementChild;
    if (!frame) return;
    frame.classList.toggle('is-fullscreen', !!_panelFullscreen);
    const btn = frame.querySelector('[data-role="panelSizeToggle"]');
    if (btn) {
      btn.innerHTML = _panelFullscreen ? ICON.compress : ICON.expand;
      btn.title = _panelFullscreen ? '切换为窗口尺寸' : '切换为全屏';
    }
  }

  function setPanelFullscreen(next) {
    _panelFullscreen = !!next;
    try { getCore().win.localStorage.setItem(PANEL_SIZE_KEY, _panelFullscreen ? '1' : '0'); } catch (_) {}
    applyPanelSize();
  }
  let _refreshFrame = 0;
  let _refreshName = '';

  function nextFrame(fn) {
    const w = getCore().win || window;
    const raf = w && w.requestAnimationFrame;
    if (typeof raf === 'function') return raf.call(w, fn);
    const timer = (w && w.setTimeout) || setTimeout;
    return timer(fn, 16);
  }

  function currentPanelName(root = $panel && $panel[0]) {
    const activeSec = root && root.querySelector('.panel-sec.active');
    const activeNav = root && root.querySelector('.nav-item.active,.tb-tab.active');
    return (activeSec && activeSec.getAttribute('data-panel')) || (activeNav && activeNav.getAttribute('data-tab')) || 'showcase';
  }

  function refreshPanel(name = currentPanelName()) {
    if (name === 'api') { syncApiTab(); }
    if (name === 'prompt') { renderPresetSelect(); renderModules(); renderPromptPreview(); }
    if (name === 'outputs') { renderOutputs(); }
    if (name === 'lore') { renderWorldbookProfileSelect(); renderBookSelect(); renderEntries(); }
    if (name === 'units') { renderUnits(); }
    if (name === 'agent') { agentChat.onEnter(); }
    if (name === 'showcase') {
      const ta = $panel && $panel[0] && $panel[0].querySelector('[data-cfg="showcaseHtml"]');
      if (ta) ta.value = (CONFIG && typeof CONFIG.showcaseHtml === 'string') ? CONFIG.showcaseHtml : '';
      setShowcaseEditing(false);
      renderShowcase({ force: true });
    }
    if (name === 'format') { syncApiTab(); }
    if (name === 'regex') { renderRegexList(); }
    if (name === 'debug') { renderDebugPanel(); }
    if (name === 'db') {
      renderDbPanel();
      try {
        Promise.all([
          ensureCharPrimaryBook({ force: true }),
          Promise.resolve(ensureDbLoaded({ immediate: true })),
        ]).then(() => renderDbPanel()).catch(() => {});
      } catch (_) {}
    }
  }

  function requestPanelRefresh(name = currentPanelName()) {
    _refreshName = name;
    if (_refreshFrame) return;
    _refreshFrame = nextFrame(() => {
      _refreshFrame = 0;
      refreshPanel(_refreshName || currentPanelName());
      _refreshName = '';
    });
  }

  function switchTab(name) {
    const root = $panel[0];
    const frame = root.querySelector(`#${SCRIPT_ID}-frame`) || root.firstElementChild;
    // 侧栏常驻（CSS 恒显），收/展由 _sideCollapsed 决定，与当前页无关
    if (frame) {
      frame.classList.toggle('side-collapsed', _sideCollapsed);
      frame.classList.remove('side-open');
    }
    applyPanelSize();
    // 顶栏主分段与侧栏 nav 都按 data-tab 高亮（两套导航共用一个真源）
    root.querySelectorAll('.tb-tab').forEach(b => b.classList.toggle('active', b.getAttribute('data-tab') === name));
    root.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('active', b.getAttribute('data-tab') === name));
    root.querySelectorAll('.panel-sec').forEach(s => s.classList.toggle('active', s.getAttribute('data-panel') === name));
    requestPanelRefresh(name);
  }


  // ---- 方案（Scheme）文件导入导出 ----
  function exportSchemeToFile() {
    try {
      const s = getScheme();
      const data = exportScheme();   // 已确保不含 apiPool 连接明文
      const blob = new Blob([data], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = getCore().win.document.createElement('a');
      const safeName = String(s.name || s.id || 'scheme').replace(/[^\w\u4e00-\u9fa5-]+/g, '_');
      a.href = url; a.download = `异步助手_方案_${safeName}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('已导出方案（不含 API 连接）');
    } catch (e) { toast('导出失败'); }
  }

  function importSchemeFromFile() {
    const doc = getCore().win.document;
    const input = doc.createElement('input');
    input.type = 'file'; input.accept = 'application/json';
    input.onchange = () => {
      const file = input.files[0]; if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const id = importScheme(reader.result, { activate: true });
          saveConfig(); renderAllPanel({ resetAgent: true });
          const s = CONFIG.schemes.list[id];
          toast('已导入方案 ' + (s && s.name || id));
        } catch (e) { toast('导入失败：格式错误'); }
      };
      reader.readAsText(file);
    };
    input.click();
  }

  function exportPreset() {
    try {
      const data = JSON.stringify({ name: CONFIG.currentPreset, preset: getCurrentPreset() }, null, 2);
      const blob = new Blob([data], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = getCore().win.document.createElement('a');
      a.href = url; a.download = `异步助手_预设_${CONFIG.currentPreset}.json`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { toast('导出失败'); }
  }

  function importPreset() {
    const doc = getCore().win.document;
    const input = doc.createElement('input');
    input.type = 'file'; input.accept = 'application/json';
    input.onchange = () => {
      const file = input.files[0]; if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const obj = JSON.parse(reader.result);
          const name = obj.name || ('导入预设 ' + Date.now());
          CONFIG.presets[name] = obj.preset || obj;
          CONFIG.currentPreset = name;
          normalizePresetModules();
          saveConfig(); renderPresetSelect(); renderModules(); requestPromptPreviewRender(); toast('已导入 ' + name);
        } catch (e) { toast('导入失败：格式错误'); }
      };
      reader.readAsText(file);
    };
    input.click();
  }

  // 强制移除父文档中本脚本的残留 DOM（防止上一个实例的孤儿元素）
  function forceRemoveExisting() {
    const { $ } = getCore();
    $(`#${SCRIPT_ID}-toggle`).remove();
    $(`#${SCRIPT_ID}-panel`).remove();
    $(`#${SCRIPT_ID}-styles`).remove();
  }

  // ---- 挂载 / 显隐 / 卸载 ----
  function mountPanel() {
    const { $, win } = getCore();
    forceRemoveExisting(); // 先清残留，保证重载时能干净重建

    injectStyles();

    // 悬浮球
    $(win.document.body).append(
      `<div id="${SCRIPT_ID}-toggle" title="异步助手">
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/><circle cx="12" cy="12" r="4"/></svg>
      </div>`
    );
    // 面板
    $(win.document.body).append(`<div id="${SCRIPT_ID}-panel">${buildPanelShell()}</div>`);

    setPanel($(`#${SCRIPT_ID}-panel`));
    wirePanel();
    agentChat.markMounted();
    renderSchemeSelect();
    switchTab('showcase'); // 默认落地页 = 橱窗（用户先看到自己的东西）

    $(`#${SCRIPT_ID}-toggle`).on('click', showPanel);
  }

  function showPanel() {
    if (!$panel) return;
    $panel.addClass('visible');
    applyPanelSize();
    renderSchemeSelect();
    requestPanelRefresh(currentPanelName());
  }
  function hidePanel() {
    if (!$panel) return;
    $panel.removeClass('visible');
    const frame = $panel[0].querySelector(`#${SCRIPT_ID}-frame`) || $panel[0].firstElementChild;
    if (frame) frame.classList.remove('side-open');
  }

  let _unloadBound = false;
  function bindUnload() {
    const { $ } = getCore();
    if (!$ || _unloadBound) return;
    // 关键：绑定在 iframe 自身的 window 上。脚本关闭/重载时 iframe 销毁，
    // 触发 unload/pagehide → 调 cleanup 移除注入到父文档的元素。
    const handler = () => { try { cleanup(); } catch (e) {} };
    $(window).on('unload.' + SCRIPT_ID, handler);
    $(window).on('pagehide.' + SCRIPT_ID, handler);
    _unloadBound = true;
  }

  function cleanup(options = {}) {
    const { $ } = getCore();
    const skipRegex = !!(options && options.skipRegex);
    log.info('清理中…');
    // 取消未触发的正则同步，避免卸载后还触发一次整聊天重载
    cancelSyncTimer();
    invalidate('cleanup');
    // 卸载运行时事件
    _eventOffs.forEach(off => { try { off && off.stop && off.stop(); } catch (e) {} });
    _eventOffs.length = 0;
    // 卸载注入提示词
    clearInjection();
    teardownTavernGenerateHook();
    unmountFormatFixApi();
    unmountAcuStageBridge();
    // 卸载时撤回本脚本注入的正则。这里不 await，避免 iframe unload/pagehide 卡住；
    // updateTavernRegexesWith 自身失败也只记日志，不影响其它清理。
    if (!skipRegex) {
      try { removeRegexes().catch(e => log.warn('卸载时移除正则失败：', e)); } catch (e) {}
    }
    // 移除注入到父文档的 DOM
    $(`#${SCRIPT_ID}-toggle`).remove();
    $(`#${SCRIPT_ID}-panel`).remove();
    $(`#${SCRIPT_ID}-styles`).remove();
    setPanel(null);
    liveReviewStateStore.clear();
    liveReviewPatchVersions.clear();
    completedLiveReviews.clear();
    collector.invalidate();
    if (Array.isArray(rt.readyAppendQueue)) rt.readyAppendQueue = [];
    rt.pending = null;
    rt.pendingRules = null;
    rt.readyAppend = null;
    rt.appendInFlight = null;
    rt.preflight = null;
    rt.activeWaiterGenerationId = '';
    // 解绑 unload 监听
    try { $(window).off('unload.' + SCRIPT_ID).off('pagehide.' + SCRIPT_ID); } catch (e) {}
    _unloadBound = false;
    // 清全局
    const globals = [`${SCRIPT_ID}_cleanup`, `${SCRIPT_ID}_open`, `${SCRIPT_ID}_purgeRegex`];
    for (const w of getAcuStageWindows()) {
      for (const key of globals) {
        try { if (w[key]) delete w[key]; } catch (_) { try { w[key] = undefined; } catch (e) {} }
      }
    }
    log.info('清理完成');
  }

  function getNodeTestApi() {
    return null; // 已迁出至 src/test-api.js（避免 render.js 的 css import 阻塞 node 测试）
  }



export {
  FIELD_TYPE_OPTIONS,
  OUTPUT_CONDITION_LABELS,
  PLACEMENT_LABELS,
  TRIGGER_HINTS,
  TRIGGER_LABELS,
  UNIT_TEMPLATES,
  _cleanupRefs,
  _debugRenderTimer,
  _editingRegexId,
  _panelDebugActive,
  _panelPromptActive,
  _promptPreviewTimer,
  _promptPreviewToken,
  _unitTplOpen,
  _unloadBound,
  attrEsc,
  bindUnload,
  buildPanelShell,
  buildPromptFinalText,
  buildRegexModal,
  cleanup,
  closeRegexEditor,
  copyTextToClipboard,
  cssEscape,
  debounce,
  debugCombinedOutputHtml,
  debugJson,
  debugKv,
  debugOutputModulesHtml,
  debugPre,
  dbTableDetailHtml,
  debugWorkerOptions,
  decisionSourceSelectHtml,
  exportPreset,
  exportRegexCard,
  exportSchemeToFile,
  fillToolEntrySelect,
  forceRemoveExisting,
  getByPath,
  getNodeTestApi,
  hidePanel,
  importPreset,
  importRegexFile,
  importSchemeFromFile,
  injectStyles,
  mountPanel,
  openRegexEditor,
  outputConditionFieldHtml,
  outputConditionModeHtml,
  outputConditionValueHtml,
  outputFieldOptionsHtml,
  outputMacroButton,
  outputMacroPanelHtml,
  outputTargetEditorHtml,
  outputSourceSelectHtml,
  placementSelectHtml,
  renderAllPanel,
  renderApiPool,
  renderApiPoolModelSelect,
  renderBookSelect,
  renderDbPanel,
  renderDebugPanel,
  renderEntries,
  renderModules,
  renderOutputs,
  renderPresetSelect,
  renderPromptPreview,
  renderRecipe,
  renderRegexList,
  renderShowcase,
  renderSchemeSelect,
  renderUnits,
  renderWorldbookProfileSelect,
  requestDebugRender,
  requestPromptPreviewRender,
  roleSelectHtml,
  saveRegexEditor,
  setByPath,
  showPanel,
  sourceUnitSelectHtml,
  switchTab,
  syncApiTab,
  triggerTagHtml,
  unitFieldRowsHtml,
  unitInlineRowsHtml,
  unitReturnChipsHtml,
  unitSummaryHtml,
  unitTemplateChooserHtml,
  wirePanel,
};


