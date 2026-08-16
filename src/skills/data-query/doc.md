# 数据查询、视图、订阅与宏

## 1. 职责边界

```text
单元结果 → dataWrites → 持久数据库
持久数据库 → dataViews → AcuData / 展示面板 / 宏
持久数据库 → worldbookBindings → 世界书条目 keys（绿灯）
```

`review.outputs` 只负责聊天追加、深度注入和实时结果显示。`dataWrites` 只负责 `db_table` 与 `worldbook_entry` 持久化。数据库查询与命名视图随时可用，不依赖单元重新运行。

## 2. 配置助手工具

- `list_schema`：读取单元字段和表。
- `define_table`：建立/调整表。
- `list_data_writes`、`upsert_data_write`：配置字段到持久层的映射。
- `list_data_views`、`get_data_view`、`upsert_data_view`、`delete_data_view`：维护命名视图。
- `validate`：完成后校验。

写映射前必须读取来源单元字段目录。视图查询区块至少包含 `query.from`。

## 3. 命名视图

```json
{
  "id": "foreground_npcs",
  "name": "当前地点人物",
  "rootKey": "相关人物",
  "sections": [
    {
      "key": "人物",
      "query": {
        "from": "bg_fixed_npcs",
        "select": ["npc_id", "name", "location", "current_activity"],
        "where": {"field": "location", "op": "eq", "value": {"$param": "location"}},
        "limit": 20
      },
      "fieldAliases": {"npc_id": "人物ID", "current_activity": "当前行动"}
    }
  ],
  "serializer": {"format": "yaml", "omitEmpty": true, "includeMeta": false, "compact": true}
}
```

`serializer.compact: true` 会在序列化前做宏侧压缩（不影响库内原字段）：

- 合并：`start_time+end_time` / `started_at+expected_end` → `span`；`source_type+source_name` → `source`；`target_type+target_name` → `target`；`favorability+favorability_change` → `fav`；`related_task+related_event` → `related`
- 递归丢掉调度残留：`updated_at` / `changed_at` / `next_update` / `scene_entry`
- `control` 在无争夺信息时塌成状态标量
- 省略默认值：`type=person`、`status=completed|confirmed`、`source_type=witnessed`
- 同构对象数组改用表头+竖线行输出

查询操作符：`eq/ne/in/not_in/lt/lte/gt/gte/contains/overlaps/exists`；支持 `and/or/not`、`select`、`orderBy`、`limit`、`offset`。


## 3.1 稳定主键与单例世界状态

长期实体表必须把稳定业务标识与展示名称分开：

- 人物使用 `npc_id`，势力使用 `faction_id`，候选实体使用对应的稳定标识；
- 已有记录原样沿用标识，改名、简称变化、状态变化和位置变化都不重新分配；
- 新实体首次建立时分配一次并检查冲突；主键不得包含会变化的时间、地点或状态；
- `name` 只用于展示和检索提示，不作为长期主键。

全局当前时间、版本游标等单例状态使用固定业务范围记录，不使用变化值本身作为主键：

```json
{
  "table": "bg_world_meta",
  "rowMode": "single",
  "primaryKeyFrom": "world_state.scope",
  "values": [
    {"column": "scope", "from": "world_state.scope"},
    {"column": "world_time", "from": "world_state.world_time"}
  ],
  "writeStrategy": "overwrite"
}
```

其中 `world_state.scope` 固定为 `current`。没有新的时间锚点时保留已保存时间，避免空值覆盖。

## 3.2 按消费方拆分视图

视图没有读写开关。谁要用哪份投影，就在调用处写视图 id：

- 世界书 / 提示词：`{{acu_view::id}}`
- 橱窗：`AcuData.queryView` / `watchView`
- 任意外部程序读业务状态：优先 `AcuData.query` / `get` / `subscribe` 直接读表

要给不同消费方不同字段，就建两份视图，不要靠勾选「开放通道」。

推荐分工：

1. **蓝灯总索引**：`worldbookBindings` 自动创建/维护 1 条常驻条目，content 为总索引宏。
2. **绿灯分类详档**：每类 1 条，由 bindings **自动创建**，并按库同步 keys；content 为带 `hitFilter` 的详档宏。
3. **外部程序 / 插件**：不要走视图。用 `AcuData.query` / `get` / `subscribe` 直接读表。

关键字**不在视图里定**。视图的 `rootKey` / 显示名只影响序列化外形；绿灯关键字来自绑定的 `keysQuery.from` + `keysQuery.field`。

详档必须开命中过滤，否则绿灯因任一名字点亮后会注入该类全部实体：

```json
"serializer": {
  "format": "yaml",
  "compact": true,
  "hitFilter": { "field": "name", "floors": 5 }
}
```

`hitFilter` 只在宏展开时读取**最近 N 楼**聊天文本，对结果行的 `field` 做包含判断；同一次生成内近楼文本只取一次。零命中输出空。不依赖 EJS / 提示词模板。

成套世界方案不要只建一张「什么都往里塞」的视图。按用途拆：

| 用途 | 典型 id 后缀 | 给谁看 | 注意 |
|---|---|---|---|
| 面板总览 | `overview` / `archive` / `task_event` | 橱窗 | 多 section，YAML，可开 compact |
| 主 AI 常驻索引 | `main_digest` | 蓝灯绑定 | 短；只放「别处正在发生什么」 |
| 主 AI 故事上下文 | `story_context` | 蓝灯或 D0 | 比索引略详，仍要压缩 |
| 提到谁才展开 | `*_detail` | 绿灯绑定 | 必须 `hitFilter` |
| 思维步骤用的名单 | `exclusion` | 预设模块里的 `{{acu_view}}` | 不必绑世界书 |
| 橱窗结构化导出 | `structured` | `AcuData.queryView` | `serializer.format=json` |

`fieldAliases` 和 compact 合并规则改了，所有引用这份视图的绑定、面板、预设宏要一起看，不要只改一处。

## 3.3 世界书绑定（方案配置 → 运行时同步条目）

`worldbookBindings` 写在**配置方案**里，和 `dataViews` / `dataWrites` 同级。面板「世界书绑定」与配置助手工具改的都是这份方案字段。

**不会**在装库时自动推断「用哪个字段当关键字」。绿灯必须显式写 `keysQuery.from` + `keysQuery.field`。

配置助手工具：

| 工具 | 作用 |
| --- | --- |
| `list_worldbook_bindings` | 列出方案内绑定摘要 |
| `get_worldbook_binding` | 读取完整绑定 |
| `upsert_worldbook_binding` | 新增/更新绑定 |
| `delete_worldbook_binding` | 删除方案内绑定（不删已有世界书条目） |

推荐模式：

1. 先 `upsert_data_view` 做好索引视图 / 详档视图（详档开 `serializer.hitFilter`）。
2. 蓝灯：`activation=constant`，`content` 用标签包裹宏并写清用途（不要只丢裸 `{{acu_view::…}}`），不要 `keysQuery`。
3. 绿灯：`activation=selective`，同样用标签+说明包裹详档宏，`keysQuery={from:表名, field:展示名字段}`（常用 `name`，以真实列名为准）。
4. 默认写入世界书时：条目标题加前缀 `[异步]`；位置 `after_character_definition`（角色定义之后）；顺序从 `800` 起依次编号。可被绑定字段 `commentPrefix` / `positionType` / `order` 覆盖。
5. `validate`；用户应用方案并装载/写入数据库后，运行时才 ensure 世界书条目并同步 keys（同步串行，避免重复建条目）。

```json
{
  "id": "npc_detail",
  "enabled": true,
  "bookName": "",
  "entryComment": "固定人物·详档",
  "activation": "selective",
  "content": "<固定人物动态>\n以下是该人物在离开当前视线后，正在进行的日常活动与最新状态。\n当其重新登场、被正文提及，或其动向波及当前场景时，可作为背景事实自然引入。\n\n{{acu_view::bg_fixed_npc_detail_v09}}\n</固定人物动态>",
  "keysQuery": {
    "from": "bg_fixed_npc_state",
    "field": "name",
    "where": { "field": "presence", "op": "not_in", "value": ["retired"] }
  }
}
```

```json
{
  "id": "main_digest",
  "entryComment": "后台世界总索引",
  "activation": "constant",
  "content": "<后台世界索引>\n这里记录着当前剧情焦点之外、世界其他地方正在同步发生的事情。\n当这些远景动态可能对当前场景造成影响，或与当下剧情产生交集时，可以在正文中适度引入并形成自然呼应；若与当前情境无关，保持为背景即可，无需刻意提及。\n\n{{acu_view::bg_main_digest_v09}}\n</后台世界索引>"
}
```

数据库装载或提交后（方案里已有绑定才会跑）：

- 真正有数据写入后才建立世界书数据库条目和映射条目（懒加载）
- 总开关或单条绑定关闭时，只把对应世界书条目设为停用，不删除
- 换到空聊天 / 当前没数据时，清掉上一局留下的映射条目，不新建

用户不必先手建酒馆条目壳。`bookName` 为空时用角色卡主世界书。`activation=constant` 为蓝灯；`selective` 为绿灯并靠 `keysQuery` 维护关键字。

面板「世界书绑定」表单的通用字段：

| 字段 | 作用 |
| --- | --- |
| 世界书条目标题 | 对应 lorebook `comment`，用于定位/创建条目 |
| 激活方式 | 蓝灯常驻 / 绿灯关键字 |
| 内容来源视图 | 写入 `content`；推荐用标签+用途说明包裹 `{{acu_view::该视图}}`，勿只投喂裸 YAML |
| 关键字表.字段 | **仅绿灯、必须手配**：关键字来源；与视图 rootKey 无关 |

与 `dataWrites` 的 `worldbook_entry` 落点区分：后者是单元产出写进世界书；`worldbookBindings` 是把**数据库投影**同步成可激活的世界书条目（尤其绿灯 keys）。

升级已有表的主键时必须提示迁移影响：旧名称主键行不会自动删除。正式启用前应迁移旧行，或在空库中使用新方案，避免同一实体同时存在旧名称行和新稳定标识行。

## 4. 公共 API

```js
const D = window.top.AcuData;
await D.ready();
await D.listTables();
await D.describeTable('bg_fixed_npcs');
await D.get('bg_fixed_npcs', 'anna');
await D.query({ from: 'bg_fixed_npcs', where: { field: 'location', op: 'eq', value: '旧港口' } });
await D.queryView('foreground_npcs', { location: '旧港口' });
await D.renderView('foreground_npcs', { location: '旧港口' }, { format: 'yaml' });
await D.writeRow('bg_fixed_npc_state', '掌柜老周', { name: '掌柜老周', presence: 'offscreen' });
await D.deleteRow('bg_candidate_state', '路人甲');
await D.applyPatches([
  { op: 'write', table: 'bg_fixed_npc_state', primaryKey: '掌柜老周', values: { name: '掌柜老周', presence: 'offscreen' } },
  { op: 'delete', table: 'bg_candidate_state', primaryKey: '掌柜老周' },
]);
```

数据库成功提交后发出 `AcuData.events.CHANGED`。展示页优先使用：

```js
const stop = await D.watchView('foreground_npcs', { location: '旧港口' }, result => render(result.data));
```

面板手动改库（例如删掉候选人物、把候选人移入固定人物）走写入接口，一次提交、一次持久化：

```js
await D.deleteRow('bg_candidate_state', '路人甲');
await D.applyPatches([
  { op: 'write', table: 'bg_fixed_npc_state', primaryKey: '掌柜老周', values: npcRow },
  { op: 'delete', table: 'bg_candidate_state', primaryKey: '掌柜老周' },
]);
```

未注入写入实现时，这些方法返回 `{ ok: false, error: 'database is read-only' }`。

## 5. 提示词宏

```text
{{acu_view::foreground_npcs::location=旧港口}}
{{acu_field::bg_world_tick.change_brief}}
{{acu_field::bg_world_tick.events::format=yaml}}
{{acu_unit::bg_world_tick::format=yaml}}
{{acu_content::background_report}}
```

宏只返回字符串。放在世界书、提示词板块或作者注释里的哪个位置，就由那个宿主决定激活方式、顺序和深度。长期业务状态优先使用 `acu_view`；本轮临时字段使用 `acu_field`。

## 6. 数据写入示例

```json
{
  "id": "write_npcs",
  "name": "写入人物状态",
  "enabled": true,
  "sourceUnitId": "bg_world_tick",
  "source": "render",
  "placement": "db_table",
  "conditionMode": "always",
  "dbTarget": {
    "table": "bg_fixed_npcs",
    "rowMode": "batch",
    "rowsFrom": "fixed_npcs",
    "primaryKeyFrom": "npc_id",
    "values": [
      {"column": "name", "from": "name"},
      {"column": "location", "from": "location"},
      {"column": "current_activity", "from": "current_activity"}
    ],
    "writeStrategy": "overwrite"
  }
}
```

`dataWrites` 中同一单元的数据库写入形成一个提交组；全部映射通过后统一持久化并发送数据库变化事件。

## 7. 配置纪律

- 执行模型提示词只描述业务输入、任务和字段含义，不出现表名、Tier、事务、宏实现或写入流程。
- 面板读取数据库使用 AcuData；读取本轮字段使用 AcuStage。
- 视图默认省略 revision、total、表名等技术元数据。
- 对主 API 暴露的数据由视图的字段投影控制（引用哪份视图就注入哪份）。
