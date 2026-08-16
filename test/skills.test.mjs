// SKILL 注册表测试：内置 SKILL 合并进 SCHEMA_DOC / system prompt，用户自带 SKILL 口子可用。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSkillRegistry, builtinSkillRegistry } from '../src/skills/index.js';
import { SCHEMA_DOC, createToolset } from '../src/agent/tools.js';
import { buildSystemPrompt, buildTailPrompt } from '../src/agent/prompt.js';
import { validateScheme } from '../src/config/validate-scheme.js';

test('内置注册表含 storage 与 frontend', () => {
  const ids = builtinSkillRegistry.list().map(s => s.id);
  assert.ok(ids.includes('storage'), '含 storage');
  assert.ok(ids.includes('frontend'), '含 frontend');
  assert.ok(ids.includes('ui-design'), '含 ui-design');
  assert.ok(ids.includes('summary'), '含 summary');
  assert.ok(ids.includes('scheme-design'), '含 scheme-design');
  assert.ok(ids.includes('unit-config'), '含 unit-config');
  assert.ok(ids.includes('tavern-airp'), '含 tavern-airp');
  assert.ok(ids.includes('prompt-engineering'), '含 prompt-engineering');
});

test('SKILL doc 合并进 SCHEMA_DOC，核心契约仍在', () => {
  // 新架构：doc 是字符串
  assert.ok(typeof SCHEMA_DOC.storage === 'string', 'storage 主题来自 SKILL');
  assert.match(SCHEMA_DOC.storage, /Tier/, 'storage 含 Tier 关键字');
  assert.ok(typeof SCHEMA_DOC.frontend === 'string', 'frontend 主题来自 SKILL');
  assert.match(SCHEMA_DOC.frontend, /AcuStage/, 'frontend 含 AcuStage');
  // 核心契约仍在
  assert.ok(SCHEMA_DOC.enums && SCHEMA_DOC.unit, '核心契约 enums/unit 仍在');
});

test('get_schema_doc 能取到 SKILL 主题 frontend', () => {
  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
  const res = tk.execute({ name: 'get_schema_doc', args: { topic: 'frontend' } });
  assert.equal(res.isError, false);
  assert.equal(res.structured.topic, 'frontend');
  // 新架构：doc 是字符串
  assert.ok(typeof res.structured.doc === 'string', 'doc 是字符串');
  assert.match(res.structured.doc, /message\.set/, '含 message.set');
});

test('system prompt 含各 SKILL 短引导段', () => {
  const p = buildSystemPrompt({ schemeName: 'X' });
  assert.match(p, /结果存在哪/, '含 storage SKILL');
  assert.match(p, /橱窗.*按钮|正文.*按钮/i, '含 frontend SKILL');
  assert.match(p, /视觉设计/, '含 ui-design SKILL');
  assert.match(p, /隔若干轮做一次全文总结/, '含 summary SKILL');
  assert.match(p, /配置方案怎么搭/, '含 scheme-design SKILL');
  assert.match(p, /单元配置/, '含 unit SKILL');
  assert.match(p, /酒馆 AIRP/, '含 tavern-airp SKILL');
  assert.match(p, /蓝灯.*绿灯|绿灯.*蓝灯/, '含世界书蓝绿灯指引');
  assert.match(p, /提示词工程/, '含 prompt-engineering SKILL');
});

test('tavern-airp SKILL doc 可通过主题别名获取', () => {
  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
  const res = tk.execute({ name: 'get_schema_doc', args: { topic: 'airp' } });
  assert.equal(res.isError, false);
  assert.equal(res.structured.topic, 'airp');
  assert.match(res.structured.doc, /提示词桶|桶状的长提示词/, '说明 AIRP 提示词桶');
  assert.match(res.structured.doc, /U 形注意力/, '说明 U 形注意力');
  assert.match(res.structured.doc, /世界书/, '说明世界书配置');
});

test('tail prompt 注入当前相位并禁止模型自行猜 phase', () => {
  const p = buildTailPrompt({ schemeName: 'X', phase: 'clarify' });
  assert.match(p, /当前工作流相位：需求澄清（clarify）/);
  assert.match(p, /submit_phase_review 不需要填写 phase/);
  assert.match(p, /不要在本相位展开具体实现方案或任务拆解/);
  assert.match(p, /世界书和正则写入保持敏感/, '要求敏感汇报世界书和正则写入');
  assert.match(p, /运行时写入/, '区分配置运行时写入和当前已写入');
  assert.match(p, /只读取，未写入/, '要求说明只读未写入');
});

test('tasks 相位提示词要求工具/API级可执行任务清单', () => {
  const p = buildTailPrompt({ schemeName: 'X', phase: 'tasks' });
  assert.match(p, /当前工作流相位：任务清单（tasks）/);
  assert.match(p, /写给执行相位使用的落地计划/, '说明任务清单是执行计划');
  assert.match(p, /工具\/API级 checklist/, '要求工具/API级 checklist');
  assert.match(p, /按模块\/目标对象的核对项/, '要求任务清单包含按模块核对');
  assert.match(p, /批量回读本组修改/, '要求批量回读而非逐字段回读');
  assert.match(p, /不要把每个字段都拆成一次写入一次回读/, '禁止过度频繁回读');
  assert.match(p, /改方案名用 inspect_scheme/, '给出改名回读示例');
  assert.match(p, /inspect_scheme/, '举例要求具体工具');
  assert.match(p, /upsert_unit/, '举例要求写工具');
  assert.match(p, /impl\.sub\.trigger|impl\.sub\.format\.fields/, '举例要求配置路径');
  assert.match(p, /完成后的验收方式/, '要求每项有验收方式');
  assert.match(p, /禁止写成“环境侦察/, '禁止泛化任务描述');
});

test('summary SKILL doc 可通过 get_schema_doc 获取', () => {
  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
  const res = tk.execute({ name: 'get_schema_doc', args: { topic: 'summary' } });
  assert.equal(res.isError, false);
  assert.equal(res.structured.topic, 'summary');
  assert.match(res.structured.doc, /contextTurns >= everyN/, '说明间隔与可见楼层匹配');
  assert.match(res.structured.doc, /<summary>/, '说明可选标签包裹');
  assert.match(res.structured.doc, /主世界书|primary/, '说明总结默认落到角色卡主世界书');
  assert.match(res.structured.doc, /worldbook_entry/, '说明用 worldbook_entry 写入总结');
  assert.match(res.structured.doc, /蓝灯|constant/, '说明总结条目通常是蓝灯');
  assert.match(res.structured.doc, /深度 999|depth 999/, '说明总结条目通常深度 999');
  assert.match(res.structured.doc, /通常不需要额外看世界书/, '说明普通总结不需要查世界书');
  assert.match(res.structured.doc, /事件日期|故事时间/, '说明日期推测例外');
  assert.match(res.structured.doc, /当前变量|MVU/, '说明日期推测可查当前变量或 MVU');
  assert.match(res.structured.doc, /直接问用户当前故事时间/, '说明拿不准时问用户');
});

test('prompt-engineering SKILL 是通用提示词写法', () => {
  const p = buildSystemPrompt({ schemeName: 'X' });
  assert.match(p, /标签包 YAML|规则名称当标签/, '短引导讲清默认版式');
  assert.match(p, /<世界真实化>/, '短引导带可套用的规则示例');

  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
  const res = tk.execute({ name: 'get_schema_doc', args: { topic: 'prompt-engineering' } });
  assert.equal(res.isError, false);
  assert.match(res.structured.doc, /蓝灯、绿灯、插入位置/, '详文档覆盖蓝绿灯');
  assert.match(res.structured.doc, /变量怎么设计/, '详文档覆盖变量设计');
  assert.match(res.structured.doc, /用矛盾代替标签/, '详文档覆盖人设矛盾建模');
});

test('用户自带 SKILL 口子：promptSections 与 docTopics 合并', () => {
  const userSkill = {
    id: 'mine', title: '我的技能', topics: ['mine', 'mine-alias'],
    prompt: '## 我的自定义 SKILL\n- 自定义要点',
    doc: '# 自定义文档\n这是我的自定义 doc',
  };
  const reg = buildSkillRegistry([userSkill]);
  assert.ok(reg.list().some(s => s.id === 'mine'), '用户 SKILL 进注册表');
  assert.ok(reg.promptSections().some(s => /我的自定义 SKILL/.test(s)), '短引导被收集');
  assert.equal(reg.docTopics().mine, '# 自定义文档\n这是我的自定义 doc', 'doc 主题被合并');
  assert.equal(reg.docTopics()['mine-alias'], '# 自定义文档\n这是我的自定义 doc', 'doc 主题别名被合并');
  const p = buildSystemPrompt({ userSkills: [userSkill] });
  assert.match(p, /我的自定义 SKILL/, 'system prompt 注入用户 SKILL');
});

test('preset SKILL 约束提示词只使用执行模型可见概念', () => {
  const p = buildSystemPrompt({ schemeName: 'X' });
  assert.match(p, /本轮实际可见、可理解、可完成/, '短引导包含模型可见性原则');
  assert.match(p, /API 调用次数/, '短引导明确排除调用次数实现概念');
  assert.match(p, /dual_block/, '短引导说明双区块模式');
  assert.match(p, /head/, '短引导说明完整预设结构');
  assert.match(p, /tail/, '短引导要求尾部与格式分离');
  assert.match(p, /发给执行模型的那一套提示词/, '短引导先解释预设是什么');

  const doc = SCHEMA_DOC.preset;
  assert.match(doc, /完整 preset v2 形状/, '详细文档给出完整预设结构');
  assert.match(doc, /唯一返回字段所有者/, '详细文档区分单元字段契约');
  assert.match(doc, /<unit_output>/, '详细文档说明结构化字段区块');
});

test('storage SKILL 同步递归字段、批量映射、查询与组提交契约', () => {
  const p = buildSystemPrompt({ schemeName: 'X' });
  assert.match(p, /本轮字段自动留在内存/, '说明本轮结果先留在内存');
  assert.match(p, /一批行/, '说明批量映射');
  assert.match(p, /一起提交/, '说明数据库组提交');
  assert.match(p, /set_unit_input_wiring/, '说明用接线让模型看见旧行');
  assert.match(p, /不要提这些落点/, '要求执行模型提示词不含后台存储实现');

  const doc = SCHEMA_DOC.storage;
  assert.match(doc, /对象数组按 batch 映射/, '详细文档记录对象数组批量写入');
  assert.match(doc, /同单元数据库组提交/, '详细文档说明原子组提交');
  assert.match(doc, /__acu_field_db__/, '说明数据库持久化内部实现');
  assert.match(doc, /不把该条目直接接给单元或执行模型/, '保持数据库抽象边界');
});
test('scheme-design SKILL 集中记录副 API 提示词与配置方案决策', () => {
  const p = buildSystemPrompt({ schemeName: 'X' });
  assert.match(p, /只写它能看见的标签、资料和要完成的事/, '约束模型可见性');
  assert.match(p, /head[\s\S]*modules[\s\S]*formatPrompt[\s\S]*tail/, '说明四块提示词职责');
  assert.match(p, /<content>[\s\S]*<unit_output>/, '说明双区块协议');
  assert.match(p, /副 API 调用几次/, '禁止把调度实现写给执行模型');

  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
  const res = tk.execute({ name: 'get_schema_doc', args: { topic: 'scheme-design' } });
  assert.equal(res.isError, false);
  assert.match(res.structured.doc, /配置方案动笔前的硬门槛/, '记录配置前置审查');
  assert.match(res.structured.doc, /执行副 API 的认知边界/, '记录执行模型认知边界');
  assert.match(res.structured.doc, /有状态增量任务的通用设计/, '记录通用有状态任务设计');
  assert.match(res.structured.doc, /状态契约[\s\S]*状态转移规则/, '区分状态容器与处理算法');
  assert.match(res.structured.doc, /输入与权威来源/, '要求明确输入职责和权威顺序');
  assert.match(res.structured.doc, /记录选择与处理预算/, '要求明确记录选择和优先级');
  assert.match(res.structured.doc, /单条记录的转移函数/, '要求领域化状态转移规则');
  assert.match(res.structured.doc, /多记录交互与待确认结果/, '记录跨记录待确认边界');
  assert.match(res.structured.doc, /下次检查条件/, '记录下一次处理条件');
  assert.match(res.structured.doc, /具体实体类别[\s\S]*不写入全局 SKILL/, '阻止业务规则污染全局 SKILL');
  assert.match(res.structured.doc, /任务规则未完成/, '阻止只给状态结构的伪增量方案');
  assert.match(res.structured.doc, /最低复杂度|最小结构/, '字段结构以模型稳定输出为优先');
  assert.match(res.structured.doc, /优先扁平顶层字段/, '单次更新不强制嵌套结构');
  assert.match(res.structured.doc, /有状态世界方案检查单/, '记录世界方案全链路检查单');
});

test('unit-config SKILL 记录 json_patch、map 和补丁写入', () => {
  const p = buildSystemPrompt({ schemeName: 'X' });
  assert.match(p, /json_patch/, '短引导提到 json_patch');
  assert.match(p, /世界上有哪几类记录/, '短引导区分记录种类和回复形状');

  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
  const res = tk.execute({ name: 'get_schema_doc', args: { topic: 'unit-config' } });
  assert.equal(res.isError, false);
  assert.match(res.structured.doc, /四种响应模式/, '记录四种模式');
  assert.match(res.structured.doc, /type": "map"|type=map/, '记录 map 字段');
  assert.match(res.structured.doc, /rowMode": "patch"|rowMode=patch/, '记录 patch 写入');
  assert.match(res.structured.doc, /不要再造「字典/, '禁止第二种对象类型名');
  assert.match(res.structured.doc, /formatPrompt/, '禁止手抄信封');
  assert.match(res.structured.doc, /管家单元/, '记录管家调度');
  assert.match(res.structured.doc, /formatFix/, '记录正文抽取');
});

test('worldbook SKILL 要求助手自己写方案勾选', () => {
  const p = buildSystemPrompt({ schemeName: 'X' });
  assert.match(p, /upsert_worldbook_profile/, '短引导要求用工具写世界书方案');
  assert.match(p, /set_worldbook_settings/, '短引导要求设为当前方案');

  const tk = createToolset({ id: 's', name: 'n', units: [], review: { outputs: [] } }, { validateScheme });
  const res = tk.execute({ name: 'get_schema_doc', args: { topic: 'worldbook' } });
  assert.equal(res.isError, false);
  assert.match(res.structured.doc, /upsert_worldbook_profile/, '详文档记录写方案工具');
  assert.match(res.structured.doc, /force_selected/, '详文档记录已勾选整段给');
  assert.doesNotMatch(res.structured.doc, /写不进去/, '不再把勾选推给用户面板');
});


