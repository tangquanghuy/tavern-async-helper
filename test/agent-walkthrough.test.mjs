// Agent 端到端工作流：脚本化 mock LLM，跑通几个产品方向的样板场景。
// 验证 agent 能照工具链拼出反八股按钮、橱窗血条、Tier 1/2 落点、并能从错误中自愈。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runAgentLoop } from '../src/agent/loop.js';
import { createToolset } from '../src/agent/tools.js';
import { validateScheme } from '../src/config/validate-scheme.js';
import { normalizeOutputModule } from '../src/config/scheme-config.js';
import { buildSystemPrompt } from '../src/agent/prompt.js';

// 富一点的 baseScheme：含 rewrite_unit（反八股场景）+ status_unit（血条场景）+ r 单元（兼容已有）
function baseScheme() {
  return {
    id: 's', name: '样板',
    units: [
      { id: 'r', name: '审稿', enabled: true, trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { format: { fields: [{ key: 'comment', type: 'string', desc: '' }] } } } },
      { id: 'rewrite_unit', name: '去八股', enabled: true, trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { format: { fields: [
          { key: 'cliche_count', type: 'number', desc: '检测到八股句数' },
          { key: 'optimized_text', type: 'string', desc: '去八股版正文' },
          { key: 'has_optimization', type: 'boolean', desc: '是否需要应用' },
        ] } } } },
      { id: 'status_unit', name: '状态', enabled: true, trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { format: { fields: [
          { key: 'hp', type: 'number', desc: '' },
          { key: 'mp', type: 'number', desc: '' },
        ] } } } },
      { id: 'affinity_unit', name: '好感更新', enabled: true, trigger: { type: 'auto', everyN: 1 },
        impl: { type: 'sub', sub: { format: { fields: [
          { key: 'name', type: 'string', desc: '' },
          { key: 'delta', type: 'number', desc: '' },
        ] } } } },
    ],
    review: { outputs: [] }, presets: {}, worldbook: { profiles: {} },
  };
}

function mk(draft) {
  return createToolset(draft, { validateScheme, normalizeOutputModule });
}
function scriptLLM(script) {
  let i = 0;
  return async () => script[Math.min(i++, script.length - 1)];
}

// =====================================================================
// 场景 1：反八股按钮——assistant_end 落点 + 含 AcuStage 调用的按钮 HTML
// =====================================================================
test('场景 1：反八股按钮端到端（list → catalog → upsert_output → finish）', async () => {
  const draft = baseScheme();
  const tk = mk(draft);
  const buttonTpl = [
    '<div class="acu-act" style="margin-top:12px">',
    '  <button onclick="(function(b){',
    '    var id=b.closest(\'.mes\').getAttribute(\'mesid\');',
    '    var t=window.top.AcuStage.getField(\'rewrite_unit.optimized_text\');',
    '    if(t)window.top.AcuStage.message.set(id,t);',
    '  })(this)">应用优化版</button>',
    '  <span>检测到 {{cliche_count}} 句八股</span>',
    '</div>',
  ].join('\n');
  const llm = scriptLLM([
    { text: '先看现有单元', toolCalls: [{ id: '1', name: 'list_units', args: {} }] },
    { text: '看 rewrite_unit 字段', toolCalls: [{ id: '2', name: 'get_field_catalog', args: { unitId: 'rewrite_unit' } }] },
    { text: '加个按钮输出', toolCalls: [{ id: '3', name: 'upsert_output', args: { output: {
      id: 'rewrite_button', name: '反八股按钮', enabled: true,
      sourceUnitId: 'rewrite_unit', source: 'render', placement: 'assistant_end',
      conditionMode: 'truthy', conditionField: 'has_optimization',
      template: buttonTpl,
    } } }] },
    { text: '完成', toolCalls: [{ id: '4', name: 'finish', args: { summary: '加了反八股按钮' } }] },
  ]);
  const r = await runAgentLoop({ llm, toolset: tk, systemPrompt: buildSystemPrompt(), userMessage: '加个反八股按钮' });
  assert.equal(r.status, 'finished');
  assert.equal(draft.review.outputs.length, 1);
  const out = draft.review.outputs[0];
  assert.equal(out.placement, 'assistant_end');
  assert.equal(out.sourceUnitId, 'rewrite_unit');
  assert.equal(out.conditionMode, 'truthy');
  assert.equal(out.conditionField, 'has_optimization');
  assert.match(out.template, /AcuStage\.message\.set/, '模板里写了真实的写原语调用');
  assert.match(out.template, /closest\(['"]\.mes['"]\)/, '模板里实时取 mesid');
});

// =====================================================================
// 场景 2：橱窗血条——空橱窗→ set_showcase_html 整页新建
// =====================================================================
test('场景 2：橱窗血条端到端（get → set_showcase_html → finish）', async () => {
  const draft = baseScheme();
  const tk = mk(draft);
  const hpbarHtml = [
    '<!DOCTYPE html><html><body>',
    '<div class="card"><div class="num" id="hp">--</div><div class="bar"><i id="bar"></i></div></div>',
    '<script>',
    '(function(){',
    '  const A = window.top.AcuStage;',
    '  function render(){ const hp = Number(A.getField("status_unit.hp")||0); document.getElementById("hp").textContent=hp; document.getElementById("bar").style.width=hp+"%"; }',
    '  render();',
    '  window.addEventListener(A.events.FIELD_UPDATED, render);',
    '})();',
    '</script></body></html>',
  ].join('\n');
  const llm = scriptLLM([
    { text: '先看橱窗现状', toolCalls: [{ id: '1', name: 'get_showcase_html', args: {} }] },
    { text: '写血条页面', toolCalls: [{ id: '2', name: 'set_showcase_html', args: { html: hpbarHtml } }] },
    { text: '完成', toolCalls: [{ id: '3', name: 'finish', args: { summary: '加了血条橱窗' } }] },
  ]);
  const r = await runAgentLoop({ llm, toolset: tk, systemPrompt: buildSystemPrompt(), userMessage: '做个血条橱窗' });
  assert.equal(r.status, 'finished');
  assert.match(draft.showcaseHtml, /status_unit\.hp/);
  assert.match(draft.showcaseHtml, /FIELD_UPDATED/);
});

// =====================================================================
// 场景 3：增量改橱窗——既有页面里把"血"改成"魔"
// =====================================================================
test('场景 3：橱窗增量改（get → replace_in → finish）', async () => {
  const draft = baseScheme();
  draft.showcaseHtml = '<div>血量: <span id="hp">--</span></div>';
  const tk = mk(draft);
  const llm = scriptLLM([
    { text: '读现状', toolCalls: [{ id: '1', name: 'get_showcase_html', args: {} }] },
    { text: '改文字', toolCalls: [{ id: '2', name: 'replace_in_showcase', args: { oldStr: '血量', newStr: '魔力' } }] },
    { text: '完成', toolCalls: [{ id: '3', name: 'finish', args: { summary: '改了标签' } }] },
  ]);
  const r = await runAgentLoop({ llm, toolset: tk, systemPrompt: buildSystemPrompt(), userMessage: '把血改成魔' });
  assert.equal(r.status, 'finished');
  assert.equal(draft.showcaseHtml, '<div>魔力: <span id="hp">--</span></div>');
});

// =====================================================================
// 场景 4：Tier 2 数据库表——建表 + 写库落点
// =====================================================================
test('场景 4：Tier 2 数据库表（list_schema → define_table → catalog → upsert_data_write）', async () => {
  const draft = baseScheme();
  const tk = mk(draft);
  const llm = scriptLLM([
    { text: '看清单', toolCalls: [{ id: '1', name: 'list_schema', args: {} }] },
    { text: '建表', toolCalls: [{ id: '2', name: 'define_table', args: { name: 'affinity', primaryKey: 'name', columns: [
      { name: 'name', type: 'string' }, { name: 'score', type: 'number' },
    ] } }] },
    { text: '读字段', toolCalls: [{ id: '3', name: 'get_field_catalog', args: { unitId: 'affinity_unit' } }] },
    { text: '配写库输出', toolCalls: [{ id: '4', name: 'upsert_data_write', args: { write: {
      id: 'aff_write', name: '写好感', enabled: true,
      sourceUnitId: 'affinity_unit', placement: 'db_table',
      dbTarget: { table: 'affinity', primaryKeyFrom: 'name', values: [{ column: 'score', from: 'delta' }], writeStrategy: 'append' },
    } } }] },
    { text: '完成', toolCalls: [{ id: '5', name: 'finish', args: { summary: '建表+写库' } }] },
  ]);
  const r = await runAgentLoop({ llm, toolset: tk, systemPrompt: buildSystemPrompt(), userMessage: '做个好感累计表' });
  assert.equal(r.status, 'finished', r.summary || JSON.stringify(r));
  assert.ok(tk.draftDb.tables.affinity, '草稿库里有 affinity 表');
  assert.equal(tk.draftDb.tables.affinity.primaryKey, 'name');
  const mod = draft.dataWrites.find(o => o.id === 'aff_write');
  assert.ok(mod, '输出模块写入');
  assert.equal(mod.placement, 'db_table');
});

// =====================================================================
// 场景 5：Tier 1 写世界书条目
// =====================================================================
test('场景 5：Tier 1 写世界书条目（catalog → upsert_data_write worldbook_entry）', async () => {
  const draft = baseScheme();
  const tk = mk(draft);
  const llm = scriptLLM([
    { text: '读字段', toolCalls: [{ id: '1', name: 'get_field_catalog', args: { unitId: 'r' } }] },
    { text: '配写条目', toolCalls: [{ id: '2', name: 'upsert_data_write', args: { write: {
      id: 'narr_write', name: '剧情概要', enabled: true,
      sourceUnitId: 'r', placement: 'worldbook_entry',
      template: '{{comment}}',
      wbTarget: { bookName: '主世界书', comment: '剧情概要' },
      writeStrategy: 'overwrite',
    } } }] },
    { text: '完成', toolCalls: [{ id: '3', name: 'finish', args: { summary: '加了 Tier 1 写条目' } }] },
  ]);
  const r = await runAgentLoop({ llm, toolset: tk, systemPrompt: buildSystemPrompt(), userMessage: '把审稿写进世界书' });
  assert.equal(r.status, 'finished', r.summary || '');
  const mod = draft.dataWrites.find(o => o.id === 'narr_write');
  assert.ok(mod, '模块写入');
  assert.equal(mod.placement, 'worldbook_entry');
  assert.equal(mod.wbTarget.comment, '剧情概要');
});

// =====================================================================
// 场景 6：错误自愈——漏读字段目录 → 被打回 → 补读 → 重试 → finish
// =====================================================================
test('场景 6：错误自愈（漏 catalog → 错误回灌 → 补 → 重试 → finish）', async () => {
  const draft = baseScheme();
  const tk = mk(draft);
  let attempts = 0;
  const llm = async () => {
    attempts++;
    if (attempts === 1) {
      // 第一轮：直接跳过 catalog 配带字段引用的输出 → 应被 read-before-edit 闸打回
      return { text: '直接配', toolCalls: [{ id: '1', name: 'upsert_data_write', args: { write: {
        id: 'x', name: 'x', enabled: true, sourceUnitId: 'rewrite_unit', placement: 'worldbook_entry',
        template: '{{optimized_text}}', wbTarget: { bookName: 'b', comment: 'c' },
      } } }] };
    }
    if (attempts === 2) {
      // 错误已回灌，agent 反应过来要补 catalog
      return { text: '补字段目录', toolCalls: [{ id: '2', name: 'get_field_catalog', args: { unitId: 'rewrite_unit' } }] };
    }
    if (attempts === 3) {
      // 重试同一个 upsert
      return { text: '重试', toolCalls: [{ id: '3', name: 'upsert_data_write', args: { write: {
        id: 'x', name: 'x', enabled: true, sourceUnitId: 'rewrite_unit', placement: 'worldbook_entry',
        template: '{{optimized_text}}', wbTarget: { bookName: 'b', comment: 'c' },
      } } }] };
    }
    return { text: '完成', toolCalls: [{ id: '4', name: 'finish', args: { summary: '自愈完成' } }] };
  };
  const r = await runAgentLoop({ llm, toolset: tk, systemPrompt: buildSystemPrompt(), userMessage: 'x' });
  assert.equal(r.status, 'finished');
  const mod = draft.dataWrites.find(o => o.id === 'x');
  assert.ok(mod, '最终模块成功写入');
  assert.ok(r.events.some(e => e.type === 'tool_result' && e.isError), '中间至少有一次错误回灌');
});
