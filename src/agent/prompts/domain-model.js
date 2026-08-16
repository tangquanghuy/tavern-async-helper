export const domainModelSegment = {
  id: 'domain-model',
  purpose: '让模型快速理解单元、输出、管家等核心概念',
  role: 'system',
  order: 100,
  content: `## 领域模型（速成）
- 单元(unit)：异步助手的最小工作体 = 触发(trigger) × 产出(impl) × 字段。
  - trigger.type：auto（每 N 个新 AI 楼层自动跑；翻看已有 swipe 不计，同楼层重新生成会回滚后再跑）/ order（点单关键字触发）/ pre（正文前同步取数）。
  - impl.type：sub（调副 API）/ inline（固定文本片段）。
  - retry：失败重试，默认开启、再试 3 次（网络/超时/解析失败）；用户停止不重试。inline 不走副 API，不受此项影响。
  - responseMode：text / json / dual_block / json_patch。有状态增量用 json_patch：字段树是业务结构，实际返回内置的 update_analysis / patches。
- 输出模块(output)：把某单元的某字段，按条件渲染到正文的某个落点。框架对字段名零认知——
  「有问题就提醒」这种语义，靠输出模块条件引用某单元的字段（如 has_issue 真/假）来表达。
- 管家(steward)：一个 sub 单元可设为管家，由它决定名下其它单元本轮是否激活。`,
};
