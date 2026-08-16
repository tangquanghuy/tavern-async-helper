# 分档字段存储

## 核心机制

1. 所有成功的 `sub`/`inline` 单元字段先进入 Tier 0 当前 KV 缓存快照。
2. `worldbook_entry` 把选定内容额外写入 Tier 1。
3. `db_table` 把验证后的字段额外写入 Tier 2。
4. 三档可同时存在，写入持久化层不会移除 Tier 0 字段。

## 数据选择

| 需求 | 选择 |
|---|---|
| 当轮展示、条件、模板和橱窗读取 | Tier 0 |
| 整段长期演化文本 | Tier 1 worldbook_entry |
| 有稳定主键、需逐行累计和查询的数据 | Tier 2 db_table |

## 递归字段与列

单元字段支持：

```json
{
  "key": "records",
  "type": "array",
  "items": {
    "type": "object",
    "properties": [
      { "key": "id", "type": "string" },
      { "key": "meta", "type": "object", "properties": [{ "key": "score", "type": "number" }] }
    ]
  }
}
```

数据库列类型为 `string/number/boolean/array/object`。object/array 按原结构保存和读取。

## single 与 batch 映射

单行：

```json
{
  "table": "records",
  "rowMode": "single",
  "primaryKeyFrom": "id",
  "values": [{ "column": "meta", "from": "meta" }],
  "writeStrategy": "overwrite"
}
```

对象数组按 batch 映射：

```json
{
  "table": "records",
  "rowMode": "batch",
  "rowsFrom": "records",
  "primaryKeyFrom": "id",
  "values": [
    { "column": "meta", "from": "meta" },
    { "column": "score", "from": "meta.score" }
  ],
  "writeStrategy": "overwrite"
}
```

batch 会先检查数组、每个元素、主键和全部列路径。重复主键或任一非法元素会阻断该数据库提交组。

## patch 映射

`json_patch` 单元不要用 batch 整行覆盖。模型只输出变化，程序按路径合并进完整库行：

```json
{
  "rowMode": "patch",
  "rowsFrom": "patches",
  "patchTables": {
    "npc": { "table": "bg_fixed_npc_state", "primaryKey": "name", "allowAdd": false, "allowRemoveRoot": false }
  }
}
```

- `rowsFrom` 指向响应外壳的 `patches`，不是业务根名。
- `patchTables` 的键等于单元字段树顶层 `map` 的 `key`。
- `add` 必填键从该 map 的 `values.properties` 派生，主键由程序按行键回填。
- 某条补丁不合法时，只丢掉所属那一个实体本轮的改动。

字段树和响应外壳的区分见 `unit-config` SKILL。

## 同单元数据库组提交

同一单元触发的多个 `db_table` 模块先在数据库快照上依次应用：

- 全部成功后只持久化一次。
- 映射失败时返回提交前数据库。
- 物理持久化失败时不更新内存数据库。
- 提交队列串行化并发 load-modify-save，避免丢失另一单元写入。
- 世界书和聊天输出属于独立落点，不纳入数据库原子组。

## 数据库查询输入

`inputs.databaseQueries`：

```json
[
  { "table": "events", "op": "all", "label": "最近事件", "projection": ["id", "summary"], "limit": 20 },
  { "table": "events", "op": "get", "label": "指定事件", "primaryKey": "event_1" },
  { "table": "events", "op": "where", "label": "活动事件", "where": { "active": true } }
]
```

查询结果注入模型时只显示 label、表查询结果和明确标签，不暴露数据库的世界书后端实现。

## 配置助手工作流

1. `list_schema`：读取完整单元字段和表目录。
2. `get_field_catalog`：映射前读取来源字段。
3. `define_table`：定义表、列、主键，以及可选的表/列说明 `desc` 和 `persistLevel`（`chat` / `character`）。
4. `upsert_data_write`：配置 worldbook_entry 或 db_table。不要用 `upsert_output` / `upsert_output_module` 写持久化。
5. `set_unit_input_wiring`：配置 worldbookEntries/databaseQueries。
6. 运行方案校验。

## 后端抽象与提示词纪律

Tier 2 物理上使用禁用世界书条目 `__acu_field_db__`。这是内部后端：

- 不指导用户直接编辑该条目。
- 不把该条目直接接给单元或执行模型。
- 配置只表达表、列、主键、行、查询和映射。
- 执行模型提示词不出现 Tier、db_table、worldbook_entry、函数、事务或落盘过程。

## 当前实施状态

递归配置契约、批量内核、组提交、数据库查询、配置助手工具、真实运行时和数据库/输出模块面板入口均已接入。发布前仍需完成浏览器 E2E 和阶段 3/4 总验收。
## 数据写入与查询分离

持久化规则现归 `dataWrites`；展示/聊天注入仍归 `review.outputs`。命名查询视图归 `dataViews`，通过 `AcuData` 或 `acu_view` 宏消费。读取数据库不触发单元运行。

```text
单元字段 → dataWrites → 数据库 → dataViews → API/面板/宏
```
