// runtime/unit-request-plan.js — dependency-injected execution plan shared by run and preview.
function clone(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function redactSecrets(value) {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    if (/^(?:key|apiKey|api_key|authorization|secret|token)$/i.test(key)) out[key] = item ? '[REDACTED]' : item;
    else out[key] = redactSecrets(item);
  }
  return out;
}

function summarizeWiring(unit) {
  const inputs = unit && unit.inputs && typeof unit.inputs === 'object' ? unit.inputs : {};
  return {
    worldbookEntries: (Array.isArray(inputs.worldbookEntries) ? inputs.worldbookEntries : []).map(item => ({
      bookName: String(item && item.bookName || ''), comment: String(item && item.comment || ''), label: String(item && item.label || ''),
    })),
    databaseQueries: (Array.isArray(inputs.databaseQueries) ? inputs.databaseQueries : []).map(item => ({
      table: String(item && item.table || ''), op: String(item && item.op || ''), label: String(item && item.label || ''),
      projection: Array.isArray(item && item.projection) ? item.projection.slice() : [], limit: item && item.limit,
    })),
  };
}

async function buildUnitExecutionPlan(unit, ctx = {}, deps = {}) {
  if (!unit || typeof unit !== 'object') throw new TypeError('unit is required');
  if (typeof deps.assembleUnitPrompt !== 'function') throw new TypeError('assembleUnitPrompt dependency is required');
  if (typeof deps.buildUnitRequest !== 'function') throw new TypeError('buildUnitRequest dependency is required');
  const sub = unit.impl && unit.impl.sub || {};
  const context = ctx.context !== undefined
    ? ctx.context
    : (typeof deps.buildContext === 'function' ? await deps.buildContext(unit, ctx) : '');
  const worldbookPlan = typeof deps.buildWorldbook === 'function'
    ? await deps.buildWorldbook(unit, { ...ctx, context })
    : { text: ctx.worldbook || '', profileId: sub.worldbookProfileId || 'default', selectedBook: '', activationMode: 'respect_activation' };
  const fixedInputs = typeof deps.buildFixedInputs === 'function'
    ? await deps.buildFixedInputs(unit, { ...ctx, context })
    : { text: ctx.inputEntries || '', worldbookEntries: [] };
  const databaseInputs = typeof deps.buildDatabaseInputs === 'function'
    ? await deps.buildDatabaseInputs(unit, { ...ctx, context })
    : { text: ctx.databaseInputs || '', queries: [] };
  const promptOptions = {
    context,
    worldbook: worldbookPlan && worldbookPlan.text || '',
    inputEntries: fixedInputs && fixedInputs.text || '',
    databaseInputs: databaseInputs && databaseInputs.text || '',
    keyword: ctx.keyword,
    args: ctx.args,
  };
  const orderedPrompts = await deps.assembleUnitPrompt(unit, promptOptions);
  const request = await deps.buildUnitRequest(unit, orderedPrompts, ctx.token || null, ctx.apiId || sub.apiId);
  return {
    unitId: String(unit.id || ''),
    responseMode: sub.responseMode || 'json',
    orderedPrompts,
    request,
    contextTurns: Number(sub.contextTurns || 0),
    apiProfileId: String(ctx.apiId || sub.apiId || ''),
    worldbook: {
      profileId: String(worldbookPlan && worldbookPlan.profileId || sub.worldbookProfileId || 'default'),
      selectedBook: String(worldbookPlan && worldbookPlan.selectedBook || ''),
      activationMode: String(worldbookPlan && worldbookPlan.activationMode || 'respect_activation'),
      entries: clone(worldbookPlan && worldbookPlan.entries || []),
    },
    inputs: {
      configured: summarizeWiring(unit),
      worldbookEntries: clone(fixedInputs && fixedInputs.worldbookEntries || []),
      databaseQueries: clone(databaseInputs && databaseInputs.queries || []),
    },
  };
}

function buildUnitRequestPreview(plan) {
  const request = redactSecrets(clone(plan && plan.request || {}));
  return {
    unitId: String(plan && plan.unitId || ''),
    responseMode: String(plan && plan.responseMode || 'json'),
    ordered_prompts: clone(plan && plan.orderedPrompts || []),
    json_schema: request && request.json_schema ? clone(request.json_schema) : null,
    worldbookProfileId: String(plan && plan.worldbook && plan.worldbook.profileId || ''),
    selectedBook: String(plan && plan.worldbook && plan.worldbook.selectedBook || ''),
    activationMode: String(plan && plan.worldbook && plan.worldbook.activationMode || ''),
    worldbookEntries: clone(plan && plan.inputs && plan.inputs.worldbookEntries || []),
    databaseQueries: clone(plan && plan.inputs && plan.inputs.databaseQueries || []),
    configuredInputs: clone(plan && plan.inputs && plan.inputs.configured || { worldbookEntries: [], databaseQueries: [] }),
    contextTurns: Number(plan && plan.contextTurns || 0),
    apiProfileId: String(plan && plan.apiProfileId || ''),
    request,
  };
}

export { buildUnitExecutionPlan, buildUnitRequestPreview, redactSecrets, summarizeWiring };
