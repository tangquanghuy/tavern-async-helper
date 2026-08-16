// store/output-sink.js —— 输出落点执行器：把一条输出模块的结果分派到「注入 / 写世界书 / 写数据库」。
//
// 设计见 unit-field-store/design.md §Output_Sink / §写入路径。要点：
//  - 写入来源永远是 Tier 0 KV 缓存里的某单元字段（由 sourceUnitId + 相对字段名引用）。
//  - 条件门控与落点无关（Property 9）：先评估 conditionMode，再按 placement 分派。
//  - 单元产出绝不含表名/列/主键/策略；这些只来自输出模块配置（Property 8/10）。
//  - 所有 IO（读字段、条件、模板、世界书写、库读写）经 env 注入，模块本身只做纯编排 +
//    纯函数 database.writeRow，便于 node 属性测试（注入 fake）。
import { parse as parseYaml } from 'yaml';
import { applyDbOutputModules, getPath, resolveDbRows } from './db-batch.js';

// 为条件/模板求值构建 ctx：按 sourceUnitId 铺平字段（与 runtime getCtxPath 同构）。
function buildFieldCtx(unitId, fields, contentText = '') {
  const f = fields && typeof fields === 'object' ? fields : {};
  const ctx = { __defaultUnitId: unitId, __raw: f, content: String(contentText || '') };
  if (unitId) ctx[unitId] = f;
  return ctx;
}

// 解析「写数据库表」输出映射（纯函数）：从同一次单元产出解析行键与各列值。
//  - 行键取 dbTarget.primaryKeyFrom 指向的字段；值取每个 values[].from 指向的字段。
//  - 表名/列名/主键来源只来自模块配置，与字段字面含义无关（Property 8/10）。
function resolveMapping(module, fields) {
  const target = module && module.dbTarget || {};
  const source = fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {};
  const table = String(target.table || '').trim();
  const rowMode = target.rowMode === 'batch' ? 'batch' : 'single';
  const base = rowMode === 'batch' ? ((getPath(source, target.rowsFrom) || [])[0] || {}) : source;
  const primaryKey = getPath(base, target.primaryKeyFrom);
  const values = {};
  for (const mapping of Array.isArray(target.values) ? target.values : []) {
    const column = String(mapping && mapping.column || '').trim();
    const from = String(mapping && mapping.from || '').trim();
    if (column && from) values[column] = getPath(base, from);
  }
  const resolved = resolveDbRows(module, fields);
  return {
    table,
    primaryKey,
    values,
    strategy: target.writeStrategy === 'append' ? 'append' : 'overwrite',
    rowMode,
    rows: resolved.rows,
    ok: resolved.ok,
    errors: resolved.errors,
  };
}

// 分派执行一条输出模块。返回 { placement, ok, skipped, reason }。
// env 注入：readFields(unitId) / conditionPass(mod,ctx) / renderTemplate(tpl,ctx)
//   / upsertEntry(book,{comment,content}) / appendToEntry(book,comment,text)
//   / getDatabase() / setDatabase(db) / saveDatabase(book,db) / dbBookName
function validateRenderedContent(text, contentFormat = 'text') {
  const format = ['json', 'yaml'].includes(contentFormat) ? contentFormat : 'text';
  if (format === 'text') return { ok: true, format };
  const source = String(text == null ? '' : text);
  if (!source.trim()) return { ok: false, format, error: `${format.toUpperCase()} content is empty` };
  try {
    if (format === 'json') JSON.parse(source);
    else parseYaml(source);
    return { ok: true, format };
  } catch (e) {
    return { ok: false, format, error: String(e && e.message || e || `${format.toUpperCase()} parse failed`) };
  }
}

function createDbCommitQueue() {
  let tail = Promise.resolve();
  let pending = 0;
  function enqueue(task) {
    pending += 1;
    const run = tail.then(() => task(), () => task()).finally(() => { pending -= 1; });
    tail = run.catch(() => {});
    return run;
  }
  enqueue.busy = () => pending > 0;
  enqueue.idle = () => tail;
  return enqueue;
}

async function runDatabaseOutputGroup(modules, env = {}) {
  const startedChatId = typeof env.getChatId === 'function' ? String(env.getChatId() || '') : '';
  const execute = async () => {
    const current = typeof env.getDatabase === 'function' ? env.getDatabase() : null;
    const applied = applyDbOutputModules(current, modules, unitId => (
      typeof env.readFields === 'function' ? env.readFields(unitId) : {}
    ), {
      conditionPass: (module, fields) => {
        if (typeof env.conditionPass !== 'function') return true;
        const contentText = typeof env.readContent === 'function' ? env.readContent(module.sourceUnitId) : '';
        return !!env.conditionPass(module, buildFieldCtx(module.sourceUnitId, fields, contentText));
      },
      tableDefinitions: typeof env.getTableDefinitions === 'function' ? env.getTableDefinitions() : env.tableDefinitions,
    });
    if (!applied.ok) return { ...applied, placement: 'db_table', ok: false, skipped: false, reason: 'mapping-invalid' };
    if (applied.status === 'skipped') return { ...applied, placement: 'db_table', ok: true, skipped: true, reason: 'condition' };
    const currentChatId = typeof env.getChatId === 'function' ? String(env.getChatId() || '') : startedChatId;
    const chatChanged = !!(startedChatId && currentChatId && startedChatId !== currentChatId);
    let persisted = true;
    if (typeof env.saveDatabase === 'function') {
      persisted = await env.saveDatabase(env.dbBookName, applied.database, { characterOnly: chatChanged, expectedChatId: startedChatId });
    }
    if (chatChanged) return { ...applied, placement: 'db_table', ok: !!persisted, skipped: false, reason: 'chat-changed' };
    if (!persisted) return { ...applied, placement: 'db_table', ok: false, skipped: false, reason: 'persist-failed' };
    if (typeof env.setDatabase === 'function') env.setDatabase(applied.database);
    return { ...applied, placement: 'db_table', ok: true, skipped: false, reason: 'written' };
  };
  return typeof env.enqueueDbCommit === 'function' ? env.enqueueDbCommit(execute) : execute();
}

async function runOutputModule(mod, env = {}) {
  const placement = mod && mod.placement;
  if (!mod || mod.enabled === false) return { placement, ok: true, skipped: true, reason: 'disabled' };
  // 仅处理 Tier 1/Tier 2 写落点；既有注入落点由 runtime 既有路径处理（design §写入路径）。
  if (placement !== 'worldbook_entry' && placement !== 'db_table') {
    return { placement, ok: true, skipped: true, reason: 'not-a-sink-placement' };
  }
  const unitId = String(mod.sourceUnitId || '').trim();
  const fields = (typeof env.readFields === 'function' ? env.readFields(unitId) : null) || {};
  const contentText = typeof env.readContent === 'function' ? String(env.readContent(unitId) || '') : '';
  const ctx = buildFieldCtx(unitId, fields, contentText);

  // 条件门控（与落点无关，Property 9）。
  const passed = typeof env.conditionPass === 'function' ? !!env.conditionPass(mod, ctx) : true;
  if (!passed) return { placement, ok: true, skipped: true, reason: 'condition' };

  try {
    if (placement === 'worldbook_entry') {
      const wb = (mod.wbTarget) || {};
      const bookName = String(wb.bookName || '').trim();
      const comment = String(wb.comment || '').trim();
      if (!bookName || !comment) return { placement, ok: false, skipped: true, reason: 'no-wb-target' };
      const text = mod.source === 'content' && !String(mod.template || '').trim()
        ? contentText
        : (typeof env.renderTemplate === 'function'
          ? String(env.renderTemplate(mod.template, ctx).text || '')
          : String(mod.template || ''));
      const strategy = mod.writeStrategy === 'append' ? 'append' : 'overwrite';
      const validation = validateRenderedContent(text, mod.contentFormat);
      if (!validation.ok) {
        return { placement, ok: false, skipped: true, reason: 'invalid-content', error: validation.error, contentFormat: validation.format };
      }
      const disabled = wb.disabled === true || wb.disabled === false ? wb.disabled : undefined;
      let ok;
      if (strategy === 'append' && typeof env.appendToEntry === 'function') {
        ok = await env.appendToEntry(bookName, comment, text, '\n', { disabled });
      } else if (typeof env.upsertEntry === 'function') {
        ok = await env.upsertEntry(bookName, { comment, content: text, disabled });
      } else ok = false;
      return { placement, ok: !!ok, skipped: false, reason: ok ? 'written' : 'write-failed' };
    }

    // placement === 'db_table' ? one-module compatibility path delegates to the atomic group executor.
    return await runDatabaseOutputGroup([mod], env);
  } catch (e) {
    return { placement, ok: false, skipped: false, reason: 'error:' + (e && e.message || e) };
  }
}

export {
  buildFieldCtx,
  resolveMapping,
  createDbCommitQueue,
  runDatabaseOutputGroup,
  validateRenderedContent,
  runOutputModule,
};
