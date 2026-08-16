// SKILL 契约一致性测试
// 新架构：skill 的 doc 是 markdown 字符串，通过字符串匹配验证关键内容
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtinSkillRegistry } from '../src/skills/index.js';
import { SCHEMA_DOC, createToolset } from '../src/agent/tools.js';
import { validateScheme } from '../src/config/validate-scheme.js';
import { getNodeTestApi } from '../src/test-api.js';

const api = getNodeTestApi();

function makeStage() { return api.runtimeStage.createAcuStageApi(); }
function getNested(obj, path) {
  return path.split('.').reduce((cur, k) => (cur && typeof cur === 'object') ? cur[k] : undefined, obj);
}

// =====================================================================
// frontend SKILL：doc 中宣称的 API 必须在 AcuStage 上真实存在
// =====================================================================

test('frontend SKILL：doc 中的读 API 对应到 AcuStage 上的真实函数', () => {
  const stage = makeStage();
  const doc = SCHEMA_DOC.frontend;
  assert.ok(typeof doc === 'string', 'frontend doc 是字符串');
  // 文档中提到的核心读 API
  const readApis = ['getField', 'get', 'all', 'list', 'db.select', 'db.get', 'db.tables'];
  for (const api of readApis) {
    assert.match(doc, new RegExp(api.replace('.', '\\.')), `doc 提到 ${api}`);
    // 检查 AcuStage 上是否真实存在
    const fn = getNested(stage, api);
    assert.equal(typeof fn, 'function', `AcuStage.${api} 必须是函数`);
  }
});

test('frontend SKILL：doc 中的写 API 对应到 AcuStage.message 上的真实函数', () => {
  const stage = makeStage();
  const doc = SCHEMA_DOC.frontend;
  // 文档中提到的写 API
  const writeApis = ['message.get', 'message.set', 'message.append'];
  for (const api of writeApis) {
    assert.match(doc, new RegExp(api.replace('.', '\\.')), `doc 提到 ${api}`);
    const fn = getNested(stage, api);
    assert.equal(typeof fn, 'function', `AcuStage.${api} 必须是函数`);
  }
});

test('frontend SKILL：doc 提到 FIELD_UPDATED 事件', () => {
  const stage = makeStage();
  const doc = SCHEMA_DOC.frontend;
  assert.match(doc, /FIELD_UPDATED/, 'doc 提到 FIELD_UPDATED');
  assert.equal(typeof stage.events.FIELD_UPDATED, 'string');
});

test('frontend SKILL：doc 含完整范例代码', () => {
  const doc = SCHEMA_DOC.frontend;
  // 检查关键代码片段
  assert.match(doc, /window\.top\.AcuStage/, '范例含 window.top.AcuStage');
  assert.match(doc, /FIELD_UPDATED/, '范例含 FIELD_UPDATED');
  assert.match(doc, /closest\(['"]\.mes['"]\)/, '范例含 closest 取 mesId');
  assert.match(doc, /message\.set/, '范例含 message.set');
  assert.match(doc, /db\.select/, '范例含 db.select');
});

test('frontend SKILL：doc 列出关键陷阱', () => {
  const doc = SCHEMA_DOC.frontend;
  assert.match(doc, /localStorage/, '提到 localStorage 禁用');
  assert.match(doc, /内联|inline/i, '提到不要内联文本');
  assert.match(doc, /setInterval/, '提到不要 setInterval');
});


test('data-query SKILL：文档、公共 API、宏和配置工具契约齐全', () => {
  const doc = SCHEMA_DOC['data-query'];
  assert.equal(typeof doc, 'string');
  for (const token of ['AcuData', 'queryView', 'watchView', 'writeRow', 'deleteRow', 'applyPatches', 'acu_view', 'acu_field', 'dataWrites', 'dataViews', 'worldbookBindings']) assert.match(doc, new RegExp(token));
  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] }, dataWrites: [], dataViews: [], worldbookBindings: [] }, { validateScheme });
  const names = tk.specs.map(item => item.function && item.function.name);
  for (const name of ['list_data_views', 'get_data_view', 'upsert_data_view', 'delete_data_view', 'list_data_writes', 'upsert_data_write', 'list_worldbook_bindings', 'get_worldbook_binding', 'upsert_worldbook_binding', 'delete_worldbook_binding']) assert.ok(names.includes(name), `缺少 ${name}`);
});

test('upsert_worldbook_binding：绿灯缺 keysQuery 被拒绝，配齐后写入方案', () => {
  const draft = { id: 's', name: 'n', units: [], review: { outputs: [] }, dataViews: [], worldbookBindings: [] };
  const tk = createToolset(draft, { validateScheme });
  const bad = tk.execute({
    name: 'upsert_worldbook_binding',
    args: { binding: { id: 'npc', entryComment: '人物详档', activation: 'selective', content: '{{acu_view::v}}' } },
  });
  assert.equal(bad.isError, true);
  const ok = tk.execute({
    name: 'upsert_worldbook_binding',
    args: {
      binding: {
        id: 'npc',
        entryComment: '人物详档',
        activation: 'selective',
        content: '{{acu_view::v}}',
        keysQuery: { from: 'npcs', field: 'name' },
      },
    },
  });
  assert.equal(ok.isError, false);
  assert.equal(draft.worldbookBindings.length, 1);
  assert.equal(draft.worldbookBindings[0].keysQuery.from, 'npcs');
  const listed = tk.execute({ name: 'list_worldbook_bindings', args: {} });
  assert.equal(listed.structured.bindings.length, 1);
});

// =====================================================================
// storage SKILL：三档定义齐全 + 判定阶梯
// =====================================================================

test('storage SKILL：doc 含三档定义', () => {
  const doc = SCHEMA_DOC.storage;
  assert.ok(typeof doc === 'string', 'storage doc 是字符串');
  assert.match(doc, /Tier 0/, '含 Tier 0');
  assert.match(doc, /Tier 1/, '含 Tier 1');
  assert.match(doc, /Tier 2/, '含 Tier 2');
  assert.match(doc, /KV|缓存/, '提到 KV 缓存');
  assert.match(doc, /世界书|worldbook/i, '提到世界书');
  assert.match(doc, /数据库|db/i, '提到数据库');
});

// =====================================================================
// ui-design SKILL：设计系统关键模块
// =====================================================================

test('ui-design SKILL：doc 含设计系统关键模块', () => {
  const doc = SCHEMA_DOC['ui-design'];
  assert.ok(typeof doc === 'string', 'ui-design doc 是字符串');
  assert.match(doc, /调色板|palette/i, '含调色板');
  assert.match(doc, /间距|spacing/i, '含间距');
  assert.match(doc, /排版|typography/i, '含排版');
  assert.match(doc, /组件|component/i, '含组件');
  assert.match(doc, /--ink|--accent/, '含 CSS token');
});

test('ui-design SKILL：doc 含 4/8 点间距说明', () => {
  const doc = SCHEMA_DOC['ui-design'];
  assert.match(doc, /4.*点|8.*点|4px|8px/, '提到 4/8 点间距');
});

// =====================================================================
// tavern-airp SKILL：酒馆 AIRP 心智模型 + 世界书配置策略
// =====================================================================

test('tavern-airp SKILL：doc 含 AIRP 与世界书关键概念', () => {
  const doc = SCHEMA_DOC['tavern-airp'];
  assert.ok(typeof doc === 'string', 'tavern-airp doc 是字符串');
  assert.match(doc, /酒馆 AIRP/, '提到酒馆 AIRP');
  assert.match(doc, /提示词桶|桶状的长提示词/, '提到提示词桶');
  assert.match(doc, /头部.*尾部|尾部.*头部/, '提到头尾结构');
  assert.match(doc, /U 形注意力/, '提到 U 形注意力');
  assert.match(doc, /预设/, '提到预设');
  assert.match(doc, /世界书/, '提到世界书');
  assert.match(doc, /蓝灯|constant/, '提到蓝灯/constant');
  assert.match(doc, /绿灯|selective/, '提到绿灯/selective');
  assert.match(doc, /关键词/, '提到关键词触发');
  assert.match(doc, /D0/, '提到 D0');
  assert.match(doc, /D1/, '提到 D1');
  assert.match(doc, /深度/, '提到深度');
  assert.match(doc, /顺序/, '提到顺序');
  assert.match(doc, /MVU|当前变量/, '提到 MVU/当前变量');
  assert.match(doc, /金发兽耳娘/, '保留绿灯滞后的典型例子');
  assert.match(doc, /物价标尺|炼金|制造规则/, '保留规则类条目例子');
});

// =====================================================================
// 注册表 / SCHEMA_DOC 一致性
// =====================================================================

test('SCHEMA_DOC 含所有内置 SKILL 的主题键', () => {
  const ids = builtinSkillRegistry.list().map(s => s.id);
  for (const id of ids) {
    assert.ok(SCHEMA_DOC[id] !== undefined, `SCHEMA_DOC 缺主题 ${id}`);
  }
});

test('get_schema_doc 能逐个取每个 SKILL 主题', () => {
  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
  for (const s of builtinSkillRegistry.list()) {
    for (const topic of s.topics) {
      const res = tk.execute({ name: 'get_schema_doc', args: { topic } });
      assert.equal(res.isError, false, `get_schema_doc(${topic}) 不应报错`);
      assert.equal(res.structured.topic, topic);
      assert.ok(res.structured.doc, `${topic} 必须有 doc`);
    }
  }
});

test('内置 SKILL 结构齐全：id/title/topics/prompt/doc 都在', () => {
  for (const s of builtinSkillRegistry.skills) {
    assert.equal(typeof s.id, 'string', '有 id');
    assert.equal(typeof s.title, 'string', '有 title');
    assert.ok(Array.isArray(s.topics), 'topics 是数组');
    // 新架构：prompt 是字符串（或 promptLines 是数组）
    const hasPrompt = typeof s.prompt === 'string' || (Array.isArray(s.promptLines) && s.promptLines.length);
    assert.ok(hasPrompt, 'prompt 或 promptLines 存在');
    // 新架构：doc 是字符串
    assert.equal(typeof s.doc, 'string', 'doc 是字符串');
  }
});

test('用户 SKILL 通过 buildSkillRegistry 注入后 promptSections 含其内容', async () => {
  const { buildSkillRegistry } = await import('../src/skills/index.js');
  const userSkill = {
    id: 'team', title: '团队约定',
    prompt: '## 团队约定\n- 字段名用 snake_case',
    doc: '# 团队规范文档',
    topics: ['team'],
  };
  const reg = buildSkillRegistry([userSkill]);
  const sections = reg.promptSections().join('\n');
  assert.match(sections, /团队约定/);
  assert.equal(reg.docTopics().team, '# 团队规范文档');
});

// =====================================================================
// worldbook SKILL：世界书查询文档 + 工具定义
// =====================================================================

test('worldbook SKILL：doc 含关键内容', () => {
  const doc = SCHEMA_DOC.worldbook;
  assert.ok(typeof doc === 'string', 'worldbook doc 是字符串');
  assert.match(doc, /概述|overview/i, '含概述');
  assert.match(doc, /蓝灯|constant/i, '含蓝灯/constant');
  assert.match(doc, /绿灯|selective/i, '含绿灯/selective');
  assert.match(doc, /list_worldbooks/, '提到 list_worldbooks');
  assert.match(doc, /get_char_worldbooks/, '提到 get_char_worldbooks');
  assert.match(doc, /list_worldbook_entries/, '提到 list_worldbook_entries');
  assert.match(doc, /get_worldbook_entry/, '提到 get_worldbook_entry');
  assert.match(doc, /uids/, '说明 get_worldbook_entry 支持批量 uids');
  assert.match(doc, /contentLength/, '说明按 contentLength 估算条目总字数');
  assert.match(doc, /分阶段|小批量|12000-20000/, '说明大世界书需要分阶段小批量读取');
  assert.match(doc, /工作流|workflow/i, '含工作流说明');
  assert.match(doc, /当前变量|MVU|故事内日期|故事时间/, '说明需要当前变量/MVU/故事时间时应查世界书');
  assert.match(doc, /绿灯.*关键词|关键词.*推测/, '说明按绿灯关键词推测相关条目');
  assert.match(doc, /世界书写入汇报/, '说明世界书写入要具体汇报');
  assert.match(doc, /运行时写入/, '区分运行时写入配置和当前写入');
  assert.match(doc, /bookName/, '汇报目标 bookName');
  assert.match(doc, /comment/, '汇报目标 comment');
  assert.match(doc, /writeStrategy/, '汇报写入策略');
  assert.match(doc, /只读取，未写入世界书/, '说明只读未写入');
});

test('worldbook SKILL：toolDefs 定义 4 个只读工具', () => {
  const allDefs = builtinSkillRegistry.allToolDefs();
  const wbTools = ['list_worldbooks', 'get_char_worldbooks', 'list_worldbook_entries', 'get_worldbook_entry'];
  for (const name of wbTools) {
    assert.ok(allDefs[name], `toolDefs 含 ${name}`);
    assert.equal(allDefs[name].readOnly, true, `${name} 必须是只读`);
    assert.equal(allDefs[name].sideEffectLevel, 'none', `${name} sideEffectLevel=none`);
  }
  const schema = allDefs.get_worldbook_entry.parameters;
  assert.ok(schema.properties.uid, 'get_worldbook_entry 支持单条 uid');
  assert.ok(schema.properties.uids, 'get_worldbook_entry 支持批量 uids');
  assert.ok(schema.properties.full, 'get_worldbook_entry 可用 full 取全文');
});

test('worldbook SKILL：工具已注册到配置助手 specs', () => {
  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
  const names = tk.specs.map(s => s.function.name);
  assert.ok(names.includes('list_worldbooks'), 'specs 含 list_worldbooks');
  assert.ok(names.includes('get_char_worldbooks'), 'specs 含 get_char_worldbooks');
  assert.ok(names.includes('list_worldbook_entries'), 'specs 含 list_worldbook_entries');
  assert.ok(names.includes('get_worldbook_entry'), 'specs 含 get_worldbook_entry');
});

test('worldbook SKILL：list_worldbook_entries 缺 bookName 返回可恢复错误', async () => {
  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
  const res = await tk.execute({ name: 'list_worldbook_entries', args: {} });
  assert.equal(res.isError, true);
  assert.match(res.content, /bookName/);
});

test('worldbook SKILL：get_worldbook_entry 支持 uids 批量读取', async () => {
  const prevWindow = globalThis.window;
  const prevTH = globalThis.TavernHelper;
  const entries = [
    { uid: 1, comment: '当前变量', content: '今天是七月二日', strategy: { type: 'constant' }, position: { type: 'at_depth', depth: 999, order: 10 } },
    { uid: 2, comment: '长期总结', content: '已完成开场事件', strategy: { type: 'constant' }, position: { type: 'at_depth', depth: 999, order: 9 } },
  ];
  try {
    const th = { getLorebookEntries: async (bookName) => bookName === '主世界书' ? entries : [] };
    globalThis.TavernHelper = th;
    globalThis.window = { TavernHelper: th };
    const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
    const res = await tk.execute({ name: 'get_worldbook_entry', args: { bookName: '主世界书', uids: [1, 2] } });

    assert.equal(res.isError, false);
    assert.equal(res.structured.entryCount, 2);
    assert.deepEqual(res.structured.entries.map(e => e.uid), [1, 2]);
    assert.match(res.structured.entries[0].content, /七月二日/);
  } finally {
    if (prevWindow === undefined) delete globalThis.window; else globalThis.window = prevWindow;
    if (prevTH === undefined) delete globalThis.TavernHelper; else globalThis.TavernHelper = prevTH;
  }
});


// =====================================================================
// regex SKILL：正则渲染文档 + 工具定义
// =====================================================================

test('regex SKILL：doc 含关键内容', () => {
  const doc = SCHEMA_DOC.regex;
  assert.ok(typeof doc === 'string', 'regex doc 是字符串');
  assert.match(doc, /概述|overview/i, '含概述');
  assert.match(doc, /findRegex/, '含 findRegex');
  assert.match(doc, /replaceString/, '含 replaceString');
  assert.match(doc, /placement/, '含 placement');
  assert.match(doc, /追加|append/i, '含追加用法说明');
  assert.match(doc, /正则写入汇报/, '说明正则写入要具体汇报');
  assert.match(doc, /markdownOnly/, '汇报 markdownOnly');
  assert.match(doc, /promptOnly/, '汇报 promptOnly');
  assert.match(doc, /只读取，未改动正则/, '说明只读未改动');
});

test('regex SKILL：toolDefs 定义 5 个工具（2 只读 + 3 写）', () => {
  const allDefs = builtinSkillRegistry.allToolDefs();
  const names = ['list_regexes', 'get_regex', 'create_regex', 'update_regex', 'restore_regex'];
  for (const name of names) {
    assert.ok(allDefs[name], `toolDefs 含 ${name}`);
  }
  // 只读工具
  assert.equal(allDefs.list_regexes.readOnly, true, 'list_regexes 是只读');
  assert.equal(allDefs.get_regex.readOnly, true, 'get_regex 是只读');
  // 写工具
  assert.equal(allDefs.create_regex.readOnly, false, 'create_regex 是写工具');
  assert.equal(allDefs.update_regex.readOnly, false, 'update_regex 是写工具');
  assert.equal(allDefs.restore_regex.readOnly, false, 'restore_regex 是写工具');
  assert.match(allDefs.create_regex.description, /完成汇报/, 'create_regex 描述要求完成汇报');
  assert.match(allDefs.update_regex.description, /写入内容摘要/, 'update_regex 描述要求写入内容摘要');
});

test('regex SKILL：工具已注册到配置助手 specs', () => {
  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
  const names = tk.specs.map(s => s.function.name);
  assert.ok(names.includes('list_regexes'), 'specs 含 list_regexes');
  assert.ok(names.includes('get_regex'), 'specs 含 get_regex');
  assert.ok(names.includes('create_regex'), 'specs 含 create_regex');
  assert.ok(names.includes('update_regex'), 'specs 含 update_regex');
  assert.ok(names.includes('restore_regex'), 'specs 含 restore_regex');
});

test('regex SKILL：create_regex 新建正则', () => {
  const draft = { id: 's', name: 'n', units: [], review: { outputs: [] }, regexes: [] };
  const tk = createToolset(draft, { validateScheme });
  const res = tk.execute({
    name: 'create_regex',
    args: {
      regex: {
        scriptName: '测试追加',
        findRegex: '/(<\\/p>)(?=[^<]*$)/g',
        replaceString: '$1<div>追加内容</div>',
        placement: [2],
        markdownOnly: true,
      },
    },
  });
  assert.equal(res.isError, false);
  assert.equal(res.structured.action, 'created');
  assert.ok(res.structured.id);
  assert.equal(draft.regexes.length, 1);
  assert.equal(draft.regexes[0].scriptName, '测试追加');
});

test('regex SKILL：list_regexes 不能代替 get_regex', () => {
  const draft = {
    id: 's', name: 'n', units: [], review: { outputs: [] },
    regexes: [{ id: 'rx1', scriptName: '原名', findRegex: '/test/g', replaceString: '' }],
  };
  const tk = createToolset(draft, { validateScheme });
  tk.execute({ name: 'list_regexes' });
  const res = tk.execute({ name: 'update_regex', args: { id: 'rx1', regex: { scriptName: '新名' } } });
  assert.equal(res.isError, true);
  assert.match(res.content, /get_regex|read-before-edit/);
});

test('regex SKILL：update_regex 必须先读（read-before-edit）', () => {
  const draft = {
    id: 's', name: 'n', units: [], review: { outputs: [] },
    regexes: [{ id: 'rx1', scriptName: '原名', findRegex: '/test/g', replaceString: '' }],
  };
  const tk = createToolset(draft, { validateScheme });
  // 未读就改 → 报错
  const res1 = tk.execute({ name: 'update_regex', args: { id: 'rx1', regex: { scriptName: '新名' } } });
  assert.equal(res1.isError, true);
  assert.match(res1.content, /read-before-edit/);
  // 先读再改 → 成功
  tk.execute({ name: 'get_regex', args: { id: 'rx1' } });
  const res2 = tk.execute({ name: 'update_regex', args: { id: 'rx1', regex: { scriptName: '新名' } } });
  assert.equal(res2.isError, false);
  assert.equal(draft.regexes[0].scriptName, '新名');
});

test('regex SKILL：update_regex 自动备份 + restore_regex 恢复', () => {
  const draft = {
    id: 's', name: 'n', units: [], review: { outputs: [] },
    regexes: [{ id: 'rx1', scriptName: '原名', findRegex: '/test/g', replaceString: '原替换' }],
  };
  const tk = createToolset(draft, { validateScheme });
  // 读 → 改
  tk.execute({ name: 'get_regex', args: { id: 'rx1' } });
  tk.execute({ name: 'update_regex', args: { id: 'rx1', regex: { scriptName: '新名', replaceString: '新替换' } } });
  assert.equal(draft.regexes[0].scriptName, '新名');
  assert.equal(draft.regexes[0].replaceString, '新替换');
  // 恢复
  const res = tk.execute({ name: 'restore_regex', args: { id: 'rx1' } });
  assert.equal(res.isError, false);
  assert.equal(res.structured.action, 'restored');
  assert.equal(draft.regexes[0].scriptName, '原名');
  assert.equal(draft.regexes[0].replaceString, '原替换');
});

test('regex SKILL：不提供删除 API', () => {
  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
  const names = tk.specs.map(s => s.function.name);
  assert.ok(!names.includes('delete_regex'), 'specs 不含 delete_regex');
});
