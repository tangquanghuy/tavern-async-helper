// test-api.js —— 纯函数测试 API（ESM，替代旧 CJS getNodeTestApi）。
// 只从不触达 DOM/css 的模块导入，可在 node 下直接 import 跑属性测试。
import { structuredCloneSafe, deepMerge } from './core/utils.js';
import { CONFIG, setConfig } from './core/state.js';
import {
  TRIGGER_PREFLIGHT, TRIGGER_ASYNC, OUTPUT_SOURCE_RENDER, OUTPUT_SOURCE_FIXED,
  OUTPUT_PLACEMENTS, PLACEMENTS_BY_TRIGGER, DEFAULT_PLACEMENT_BY_TRIGGER,
  STAGE_PERSIST_KEY, DEFAULT_CONFIG, SCHEME_FIELDS, DEFAULT_REGEXES,
} from './config/defaults.js';
import {
  normalizeSchemes, projectSchemeToConfig, syncConfigToScheme, serializeConfig,
  loadConfig, saveConfig, API_CACHE_KEY, API_CACHE_FIELDS,
  normalizeApiPoolConfig, normalizePreflightConfig, normalizeWorldbookProfiles,
  normalizeUnitsConfig, normalizeReviewOutputs, normalizeDataWrites, normalizeDataViews, getDataWrites, getDataViews, normalizePresetModules,
  normalizeTrigger, normalizePlacement, normalizeOutputModule,
  normalizeUnit, normalizeUnitRetry, getUnits, getUnitById, getUnitReturnFields, getFieldTypeLabel,
  selectAutoUnits, selectPreUnits, resolveOrders, buildRecipe,
  getScheme, exportScheme, importScheme, switchScheme, applySchemeObject, listSchemes, duplicateScheme,
  normalizeSchemeObject, getSchemeTableDefinitions,
  normalizeStewards, getStewards, getManagedUnits, buildStewardTools, deleteCurrentScheme, isSelfDriven,
} from './config/scheme-config.js';
import {
  buildSpecialistRequest, buildSpecialistSchema, sanitizeBySchema, runCalculator,
  parseOrders, runWithConcurrency, buildSharedContext, getCtxPath, outputConditionPass,
  renderOutputTemplate, buildOutputModulePreview, buildAcuStageTag,
  installAcuStageBridge, unmountAcuStageBridge, normalizePreflightMessageId,
  markPreflightCandidate, consumePreflightCandidate, createDispatchCollector,
  cleanupStageVars, parseStewardToolCalls, getCleanNowPlotText, stripNarrativeNoise,
} from './runtime/runtime.js';
import { collectDueAutoUnits, collectRerunAutoUnits, countAiFloors, createAutoFloorState, syncAutoFloorTotal } from './runtime/auto-floor.js';
import { validateScheme } from './config/validate-scheme.js';
import { createToolset, ToolSystemError, SCHEMA_DOC } from './agent/tools.js';
import { runAgentLoop } from './agent/loop.js';
import { buildSystemPrompt, driftReminder, buildTextProtocolPrompt } from './agent/prompt.js';
import { createLlm, parseLlmResponse, messagesToOrderedPrompts } from './agent/llm.js';
// unit-field-store: 分档存储模块（纯函数 / 可注入 fake）。
import {
  createDatabase, normalizeDatabase, listTables, createTable, applyTableDefinitions, ensureTableFromFields,
  applyStrategy, selectRows, getRow, writeRow, deleteRow, serializeDatabase, deserializeDatabase,
  pickTables, mergeDatabases,
} from './store/database.js';
import {
  isWorldbookApiAvailable, getEntries, findEntryByComment, upsertEntry, appendToEntry, deleteEntryByComment, getCharPrimaryBook,
} from './store/worldbook-gateway.js';
import {
  getWorldbookEntryOrder, hasWorldbookUid, isWorldbookBookEnabled, isWorldbookEntryEnabled, listEnabledWorldbookNames, orderEnabledWorldbookNames, runWorldbookSelectEjs, shouldActivateWorldbookEntry, shouldIncludeSelectedWorldbookEntry, sortWorldbookEntries, toggleWorldbookUid, worldbookUidKey,
} from './worldbook/worldbook.js';
import {
  collectSelectBooksToLoad, entryMatchesSelectRef, formatSelectCall, mergeSelectRefs, normalizeSelectCall, parseWorldbookSelectOutput, parseWorldbookSelectRef, resolveWorldbookSelectRefs,
} from './worldbook/select-ejs.js';
import {
  DB_ENTRY_COMMENT, DB_CHAT_FIELD, DB_CHAT_OWNER_FIELD,
  loadDatabase, saveDatabase, loadWorkingDatabase, applyChatIsolation, applyChatIsolationToWorldbook, saveWorkingDatabase,
  splitDatabaseByPersistLevel, assembleWorkingDatabase, readChatDatabaseFromMetadata, readChatDatabaseFromMessages,
  applyChatDatabaseToMessage, applyChatDatabaseToMetadata, normalizePersistLevel, isolationShouldWaitForMessages,
} from './store/db-persistence.js';
import { buildFieldCtx, resolveMapping, validateRenderedContent, runOutputModule } from './store/output-sink.js';
import { buildSchemaCatalog, API_SHAPES } from './store/catalog.js';
import { queryDatabase, matchCondition, getPath as getDataPath } from './data/query-engine.js';
import { compactValue, executeDataView, findView, normalizeCompact, serializeDataView } from './data/view-engine.js';
import { createAcuDataApi, ACU_DATA_EVENT_CHANGED, ACU_DATA_EVENT_READY } from './data/public-api.js';
import { createMacroHandlers, parseMacroArgs, serializeMacroValue, expandAcuMacroText, expandAcuMacrosInPromptPayload } from './data/macros.js';
import {
  createAcuStageApi as rtCreateAcuStageApi, publishWorkerFields, emitAcuStageEvent,
  getAcuDb, setAcuDb, getDbBookName, assembleUnitPrompt, buildUnitRequest, buildUnitExecutionPlan, buildUnitDatabaseInputs, buildWaiterPromptPreviewData, getResultContent, outputConditionPass as rtOutputConditionPass,
  renderOutputTemplate as rtRenderOutputTemplate, installAcuStageBridge as rtInstallBridge, unmountAcuStageBridge as rtUnmountBridge,
} from './runtime/runtime.js';

export function getNodeTestApi() {
  return {
    constants: {
      TRIGGER_PREFLIGHT, TRIGGER_ASYNC, OUTPUT_SOURCE_RENDER, OUTPUT_SOURCE_FIXED,
      OUTPUT_PLACEMENTS: OUTPUT_PLACEMENTS.slice(),
      PLACEMENTS_BY_TRIGGER: structuredCloneSafe(PLACEMENTS_BY_TRIGGER),
      DEFAULT_PLACEMENT_BY_TRIGGER: structuredCloneSafe(DEFAULT_PLACEMENT_BY_TRIGGER),
      STAGE_PERSIST_KEY,
    },
    getTestConfig: () => structuredCloneSafe(CONFIG),
    setTestConfig: patch => {
      setConfig(deepMerge(structuredCloneSafe(DEFAULT_CONFIG), patch && typeof patch === 'object' ? patch : {}));
      normalizeSchemes();
      const scheme = CONFIG.schemes.list[CONFIG.schemes.currentSchemeId];
      for (const f of SCHEME_FIELDS) {
        if (patch && typeof patch === 'object' && Object.prototype.hasOwnProperty.call(patch, f)) scheme[f] = CONFIG[f];
      }
      projectSchemeToConfig();
      normalizeApiPoolConfig();
      normalizePreflightConfig();
      normalizeWorldbookProfiles();
      normalizeUnitsConfig();
      normalizeReviewOutputs();
      normalizePresetModules();
      syncConfigToScheme();
      return structuredCloneSafe(CONFIG);
    },
    normalizeTrigger, normalizePlacement, normalizeOutputModule,
    buildSpecialistRequest, buildSpecialistSchema, sanitizeBySchema, runCalculator,
    parseOrders, resolveOrders, selectAutoUnits, selectPreUnits, buildRecipe,
    runWithConcurrency, buildSharedContext, getCtxPath, outputConditionPass,
    renderOutputTemplate, buildOutputModulePreview, buildAcuStageTag,
    defaultRegexCards: () => structuredCloneSafe(DEFAULT_REGEXES), // 兼容：返回 DEFAULT_REGEXES 的克隆
    installAcuStageBridge, unmountAcuStageBridge, normalizePreflightMessageId,
    markPreflightCandidate, consumePreflightCandidate, createDispatchCollector,
    cleanupStageVars, normalizeUnit, normalizeUnitRetry, normalizeUnitsConfig, normalizeDataWrites, normalizeDataViews, getDataWrites, getDataViews, getUnits, getUnitById,
    getUnitReturnFields, getFieldTypeLabel, getScheme, normalizeSchemes, normalizeSchemeObject, getSchemeTableDefinitions,
    exportScheme, importScheme, switchScheme, applySchemeObject, listSchemes, duplicateScheme, serializeConfig, syncConfigToScheme,
    loadConfig, saveConfig, API_CACHE_KEY, API_CACHE_FIELDS,
    normalizeStewards, getStewards, getManagedUnits, buildStewardTools, deleteCurrentScheme,
    parseStewardToolCalls, isSelfDriven,
    getCleanNowPlotText, stripNarrativeNoise,
    collectDueAutoUnits, collectRerunAutoUnits, countAiFloors, createAutoFloorState, syncAutoFloorTotal,
    validateScheme,
    worldbook: {
      getWorldbookEntryOrder, hasWorldbookUid, isWorldbookBookEnabled, isWorldbookEntryEnabled, listEnabledWorldbookNames, orderEnabledWorldbookNames, runWorldbookSelectEjs, shouldActivateWorldbookEntry, shouldIncludeSelectedWorldbookEntry, sortWorldbookEntries, toggleWorldbookUid, worldbookUidKey,
      collectSelectBooksToLoad, entryMatchesSelectRef, formatSelectCall, mergeSelectRefs, normalizeSelectCall, parseWorldbookSelectOutput, parseWorldbookSelectRef, resolveWorldbookSelectRefs,
    },
    createToolset, ToolSystemError, SCHEMA_DOC,
    runAgentLoop, buildSystemPrompt, driftReminder, buildTextProtocolPrompt,
    createLlm, parseLlmResponse, messagesToOrderedPrompts,
    // unit-field-store
    store: {
      db: {
        createDatabase, normalizeDatabase, listTables, createTable, applyTableDefinitions, ensureTableFromFields,
        pickTables, mergeDatabases,
        applyStrategy, selectRows, getRow, writeRow, deleteRow, serializeDatabase, deserializeDatabase,
      },
      gateway: { isWorldbookApiAvailable, getEntries, findEntryByComment, upsertEntry, appendToEntry, deleteEntryByComment, getCharPrimaryBook },
      persistence: {
        DB_ENTRY_COMMENT, DB_CHAT_FIELD, DB_CHAT_OWNER_FIELD,
        loadDatabase, saveDatabase, loadWorkingDatabase, applyChatIsolation, applyChatIsolationToWorldbook, saveWorkingDatabase,
        splitDatabaseByPersistLevel, assembleWorkingDatabase,
        readChatDatabaseFromMetadata, readChatDatabaseFromMessages, applyChatDatabaseToMessage, applyChatDatabaseToMetadata, normalizePersistLevel, isolationShouldWaitForMessages,
      },
      sink: { buildFieldCtx, resolveMapping, validateRenderedContent, runOutputModule },
      catalog: { buildSchemaCatalog, API_SHAPES },
      data: { queryDatabase, matchCondition, getDataPath, compactValue, normalizeCompact, executeDataView, findView, serializeDataView, createAcuDataApi, ACU_DATA_EVENT_CHANGED, ACU_DATA_EVENT_READY, createMacroHandlers, parseMacroArgs, serializeMacroValue, expandAcuMacroText, expandAcuMacrosInPromptPayload },
    },
    runtimeStage: {
      createAcuStageApi: rtCreateAcuStageApi, publishWorkerFields, emitAcuStageEvent, getAcuDb, setAcuDb, getDbBookName,
      assembleUnitPrompt, buildUnitRequest, buildUnitExecutionPlan, buildUnitDatabaseInputs, buildWaiterPromptPreviewData, getResultContent, outputConditionPass: rtOutputConditionPass, renderOutputTemplate: rtRenderOutputTemplate,
      installAcuStageBridge: rtInstallBridge, unmountAcuStageBridge: rtUnmountBridge,
    },
  };
}

