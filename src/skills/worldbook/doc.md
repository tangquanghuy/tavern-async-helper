# 世界书查询 - 详细文档

## 概述

世界书是酒馆的原生知识库系统。每个角色卡可绑定一个主世界书(primary) + 多个附加世界书(additional)。

配置助手通过世界书查询工具了解现有条目结构，才能正确配置：
- worldbook_entry 落点：把单元产出写入某个世界书条目。
- set_unit_input_wiring：把某条目内容喂给单元作为输入（读旧 → 产出新版 → 写回）。

## 什么时候要主动查世界书

只要副 API 的任务需要理解正文之外的设定，就应主动查世界书。典型包括：

- 世界观、历史、地理、物种、魔法/科技/战斗规则等底层机制。
- 人物身份、人物关系、势力、组织、阵营、地点、物品、专有名词。
- 当前变量、MVU 状态、剧情阶段、任务状态、故事内日期/时间线。
- 需要判断某个输出应该写入哪个世界书条目，或需要把旧条目内容喂给单元再更新。

通常不需要查世界书的情况：副 API 只是基于最近正文做客观总结、格式化、错字修复、结构化抽取，且不需要补充世界观背景或推断故事内日期。

如果不确定副 API 是否需要设定背景，先问用户，不要擅自把大量世界书内容塞给副 API。

## 条目类型

| 类型 | 图标 | 说明 |
|------|------|------|
| constant | 蓝灯 ⚙ | 常驻激活，每次对话都会注入。适合角色设定、世界观等。 |
| selective | 绿灯 🔑 | 关键词触发，聊天内容命中关键词才注入。适合场景/物品/NPC 描述。 |
| vectorized | — | 向量检索型（较少用）：基于语义相似度激活。 |

## 位置参数

| 参数 | 说明 |
|------|------|
| depth | 注入深度：数字越小越靠前（离当前对话越近）。 |
| order | 同深度内的排序：数字越大越靠前（酒馆显示倒序）。 |
| type | 位置类型：before_char(角色前)、after_char(角色后)、at_depth(指定深度) 等。 |

## 查询工具

| 工具 | 说明 |
|------|------|
| list_worldbooks | 列出酒馆里所有世界书名称。 |
| get_char_worldbooks | 获取当前角色卡的主世界书(primary) + 附加世界书(additional)。 |
| list_worldbook_entries | 列出某世界书的条目摘要：name、type(蓝灯/绿灯)、keys(激活关键词)、enabled、contentLength。 |
| get_worldbook_entry | 读取条目详情：content、position、depth、strategyType、keys。默认 content 截断约 500 字；`full=true` 才回全文。可传 `uid` 读单条，也可传 `uids:[...]` 批量读多条。 |

## 推荐工作流

1. `get_char_worldbooks` → 确认角色卡绑定了哪些世界书，拿到主世界书名。
2. `list_worldbook_entries(bookName)` → 先完整扫主世界书目录，根据名称、蓝灯/绿灯类型、绿灯关键词、启用状态、`contentLength` 判断哪些条目相关。
3. 建立候选清单 → 同一本书内把可能有用的 uid 合并为一组；跨多本书时按 `bookName` 分组。先估算候选条目的总 `contentLength`，再决定读取批次。
4. `get_worldbook_entry(bookName, {uid})` 或 `get_worldbook_entry(bookName, {uids:[...]})` → 读取感兴趣条目的完整内容，了解现有格式。多个相关条目必须合并为一次 `uids` 批量读取。
5. 基于了解的结构，配置 worldbook_entry 落点、set_unit_input_wiring，或决定是否让副 API 看世界书。

## 大世界书/长文本检索策略

`list_worldbook_entries` 返回的 `contentLength` 是正文字符数，不等于精确 token，但足够作为上下文成本的预算指标。读条目前先做一次目录级估算，避免把几万 token 的世界书一次性塞进上下文。

候选排序建议：

- 相关性高优先：条目名、绿灯关键词、蓝灯条目主题直接命中当前任务。
- 当前状态优先：当前变量、MVU、故事时间线、长期摘要、势力状态等条目通常比泛世界观更适合先读。
- 启用条目优先：enabled 正常的条目优先；停用条目只有在名称/关键词强相关时再读。
- 成本低优先：在相关性接近时，先读 `contentLength` 较短的条目，减少上下文占用。

分阶段读取建议：

1. 目录检索：先扫主世界书目录，附加世界书按任务需要再扫。
2. 候选打分：按名称、关键词、蓝灯/绿灯类型、启用状态、`contentLength` 排序。
3. 小批量读取：同一 `bookName` 下用 `uids:[...]` 一次读取最可能有用的一批。
4. 结果复核：读完后判断是否已经足够；若缺信息，再追加下一批 uid。
5. 用户确认：如果候选总字数过大、目录无法判断、或必须读取的大条目会占满上下文，先问用户要优先看哪类条目。

经验阈值：候选总 `contentLength` 超过 12000-20000 字时，应默认采用分阶段读取；达到几万 token 量级时，不要尝试完整读取整本世界书。

## 让副 API 看到世界书的方式

- 预设层：`upsert_preset` 设置 `showWorldbook=true`，表示副 API 提示词里会有世界书槽。
- 方案层：`upsert_worldbook_profile` 写勾选、读取方式、`selectEjs`；`set_worldbook_settings` 设为当前方案。落地后单元的 `worldbookProfileId` 会指向当前方案，不必再让用户去面板勾。
- 方案读取方式：`activationMode='respect_activation'`（默认）继续遵循蓝灯/绿灯；`activationMode='force_selected'` 会把该方案中明确勾选的所有非空条目发送给副 API，适合后台演进、离场 NPC 等正文关键词不会出现但资料必须读取的任务。
- 可选高级字段 `selectEjs`：一段 EJS / 纯文本名字管道，运行时按变量或最近正文算出条目名，与勾选结果并集后强制发给副 API。不改勾选，也不写酒馆世界书。一般用不到；章节大纲、外部脚本按变量开关时才写。
- 固定输入：如果某些条目必须作为单元输入出现，用 `set_unit_input_wiring` 指定 `bookName/comment/label`。这适合当前变量、MVU 状态、长期摘要、势力状态这类“要读旧内容再更新或参考”的条目。

不要仅因为“有世界书”就默认打开 showWorldbook。先根据任务判断是否需要设定背景；再根据目录名、蓝灯/绿灯关键词推测需要哪些条目。

## 世界书方案：助手自己写

副 API 读哪几条世界书，全部用工具配，不要让用户去面板勾选。

| 工具 | 作用 |
|---|---|
| `list_worldbook_profiles` | 看现有方案摘要（读取方式、勾选数量） |
| `get_worldbook_profile` | 读完整勾选 / `selectEjs`。覆盖已有方案前必须先调 |
| `upsert_worldbook_profile` | 新建或覆盖：`selectedBook`、`activationMode`、`enabledBooks`、`enabledEntries`（书名 → uid 列表）、`selectEjs` |
| `set_worldbook_settings` | 指定当前方案 `selectedProfileId`，以及是否启用库→世界书投影 `projectionEnabled` |
| `delete_worldbook_profile` | 删除方案。不能删 `default`，也不能删当前正在用的那套 |

推荐顺序：

1. `get_char_worldbooks` → `list_worldbook_entries`，从目录挑 uid。
2. `upsert_worldbook_profile` 写入勾选。后台推演用 `force_selected`。
3. `set_worldbook_settings({ selectedProfileId })` 设为当前方案。
4. 需要固定几条当输入时再 `set_unit_input_wiring`。

`enabledEntries` 的 uid 写成字符串即可，从 `list_worldbook_entries` 抄。

`selectEjs` 里读变量，用和世界书 EJS 相同的来源：`getMessageVar('stat_data', { defaults: {} })`，不要假定有一个全局 `stat_data`。取条目用 `getWorldInfo('条目名')` 或 `getWorldInfo('书名', '条目名')`。第二参不要传 `null` 当「空世界书」。

给主 API 的「库 → 世界书条目」是 `worldbookBindings`，和这里的「副 API 读哪几条」不是同一条路。

手写世界书规则正文时，用规则名标签包一层简要 YAML，见 `prompt-engineering`。

## 世界书写入汇报

世界书写入影响用户的角色卡长期记忆，助手必须敏感处理，不能用模糊话术带过。

配置 `placement='worldbook_entry'` 的输出模块时，要向用户说明这是“运行时写入”配置：当前只是让单元未来触发后把字段内容写到世界书，并不代表此刻已经把正文写进世界书。收尾汇报至少包含：

- 来源：`sourceUnitId`、字段名或 `template` 使用的字段。
- 目标：`wbTarget.bookName`、`wbTarget.comment`；若已知道条目 uid，也一并说明。
- 策略：`writeStrategy` 是 overwrite 还是 append。
- 内容：`template` 或写入内容摘要；长内容只摘关键字段/结构。
- 触发：该来源单元的触发方式和频率，避免用户误以为只会手动写一次。

实际改动世界书条目内容时，也要列出世界书名、条目名/comment 或 uid、写入策略和内容摘要。若只是查询世界书目录或读取条目，没有写入，收尾应明确说“只读取，未写入世界书”。

## 使用提示

- 蓝灯条目适合作为输出落点（常驻注入的状态/摘要）。
- 绿灯条目若要被单元引用，需确保聊天内容会触发其关键词。
- 绿灯关键词可用来推测条目主题：例如关键词含“时间”“日期”“当前变量”“MVU”“状态”时，常与故事时间、当前状态或变量相关。
- `get_char_worldbooks` 和同一本书的 `list_worldbook_entries(bookName)` 通常只需要各查一次；已拿到目录后不要重复扫。
- 需要查看多个条目时使用 `get_worldbook_entry({bookName, uids:[...]})` 批量读取，不要每次只查一个世界书条目。
- 批量读取前先根据目录里的 `contentLength` 估算总字数；候选太大时先读最相关的小批量，再逐步扩大。
- 配 worldbook_entry 落点时，bookName 和 uid 都要指定。
- set_unit_input_wiring 可让单元读取条目现有内容，实现"增量更新"而非全覆盖。



### 内部状态条目的写入保护

- `wbTarget.disabled=true` 会把目标条目创建/更新为禁用状态，适合不应自动进入主 API 的内部状态。
- `contentFormat='yaml'` 或 `'json'` 会在覆盖前解析完整渲染结果；解析失败时保留旧条目并记录写入错误。普通叙事文本使用 `contentFormat='text'`。
- JSON/YAML 结构化校验与 `writeStrategy='overwrite'` 配套；追加结构化片段会破坏整份文档。