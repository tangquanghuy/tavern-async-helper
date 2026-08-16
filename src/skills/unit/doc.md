# 单元配置

本 SKILL 是单元形状、响应模式和字段树的唯一说明。提示词文风看 `preset` / `scheme-design`；落盘看 `storage` / `data-query`。

配置前先 `get_unit` / `list_schema`。不要根据旧方案的 `*_updates` 数组、手抄信封或三种响应模式猜当前能力。

## 1. 单元形状

```text
unit
  id / name / enabled
  trigger          auto | order | pre
  impl.type        sub | inline
  impl.sub
    apiId / presetName / worldbookProfileId / contextTurns / steward
    responseMode   text | json | dual_block | json_patch
    format.fields  递归字段树
  inputs
    worldbookEntries[]
    databaseQueries[]
```

`sub` 调副 API。`inline` 只产出固定文本片段，没有响应模式。

## 2. 四种响应模式

| 模式 | 模型实际返回 | `format.fields` 的含义 | 输出模块能引用 |
|---|---|---|---|
| `text` | 自然语言 | 通常 `[]` | `contentText` |
| `json` | 整个回复 = 字段对象 | 响应形状 | 声明的字段 |
| `dual_block` | `<content>` + `<unit_output>{字段}</unit_output>` | 响应形状 | 声明的字段 + `contentText` |
| `json_patch` | 可选 `<thinking>`，JSON 包在 `<world_update>` 里；也兼容裸 JSON | **业务字段树**，不是响应形状 | 外壳：`update_analysis`、`patches`；思考进 `contentText` |

有状态、多实体、只改变化时用 `json_patch`。单次抽取、分类、评分继续用 `json`。自然语言加少量机器字段用 `dual_block`。

`json_patch` 下如果模型直接输出 `npc`/`world` 整树，校验会判额外字段，整份响应无效。

## 3. json_patch：三份东西不要混

1. **业务字段树** = `unit.impl.sub.format.fields`。程序据此渲染「结构定义」（压缩 type + 每条 `check`），并派生 `add` 新实体时的必填键。
2. **响应外壳** = 程序常量 `PATCH_ENVELOPE_FIELDS` / `PATCH_ENVELOPE_PROMPT`。固定为 `update_analysis` + `patches`，外壳是 JSON。
3. **值语义与转移规则** = 字段 `desc` + 预设模块。模块 `id=macro_variable_rules`，或正文含 `<变量更新规则>`，留在模块原位；格式契约（结构定义 + 变量输出格式）紧跟在它后面。

禁止：

- 在 `formatPrompt` 里再写一遍「变量输出格式」或「结构定义」；
- 在字段表里声明 `update_analysis` / `patches` / `op` / `path`；
- 在任务模块里手抄 JSON Schema 或补丁信封；
- 让模型整行重写已有实体来“继承”旧字段。

`formatPrompt` 在 `json_patch` 下应留空，除非还有外壳之外的额外协议。结构定义已经由字段树映射，不要再抄一份。

`update_analysis` 按三条写：本轮过了多久；是否允许剧烈更新（yes/no）；按每条 `check` 对照当前变量逐项分析，只根据本轮、不回顾更早剧情。

## 4. 字段类型

JSON 类型：`string` / `number` / `boolean` / `object` / `array` / `map` / `any`。

面板下拉只露出：文本、数字、是否、对象、数组。`map` 在面板里也显示「对象」，选「对象」不会把已有 `map` 清掉。

| 存盘 `type` | 含义 | 子结构 |
|---|---|---|
| `object` | 键写死 | `properties: [{key, type, desc, ...}]` |
| `map` | 键是实例名 | `keyName` + `values`（通常再是一个 `object`） |
| `array` | 列表 | `items` |

`npc` 和 `profile` 都是对象。差别只在键：`profile` 的键是 `occupation`，`npc` 的键是「斯黛拉」。不要再造「字典 / 对象（键是名字）」这种类型名。

`map` 写法：

```json
{
  "key": "npc",
  "type": "map",
  "desc": "固定人物，按正式名索引。",
  "keyName": "正式名",
  "values": {
    "type": "object",
    "properties": [
      { "key": "presence", "type": "string", "desc": "只使用 offscreen、nearby、foreground、dormant、retired。" },
      { "key": "profile", "type": "object", "properties": [{ "key": "occupation", "type": "string" }] }
    ]
  }
}
```

补丁路径是 `/npc/斯黛拉/presence`。行键已经在 path 里，`add` 的 value **不要**再写一遍主键（`name` / `scope`）。程序按 map 键回填主键。`add` 必须一次给全该节点声明的字段，不能 `{}`，也不能拆成多条 op。

`json` / `dual_block` 单次更新一个对象时，仍优先扁平字段；不要为了“结构正规”多层嵌套。`json_patch` 的顶层相反：每个可独立入库的实体类别必须是一个 `map` 根，否则补丁无法定位到行。

## 5. 字段所有权与最小预算

- 返回 / 业务字段只存在于 `unit.impl.sub.format.fields`。
- 预设的 `boundUnits.fields` 是只读目录。
- 技术 ID、图标、颜色、布局、主观分数默认不交给模型。
- 数据库主键优先用已有业务名或程序回填，不让模型长期维护无意义 ID。
- 空字段也要进当前变量快照；不要因为空就从树上拿掉。
- 时间写绝对剧情日期（几月几日某时段），禁止「次日上午」「时限到达时」。

## 6. 输入

`inputs.databaseQueries` 决定模型能看见哪些旧行。`json_patch` 只输出变化，所以要读的表必须查进来；没查到的表模型会盲写，撞已有键的 `add` 会被丢掉。

```json
{ "table": "bg_fixed_npc_state", "op": "all", "label": "固定人物动态记录", "limit": 120 }
```

世界书固定输入用 `inputs.worldbookEntries`。查询结果只以 label 和内容出现，不提内部表实现。

## 7. 写入

`json_patch` 配一条 `dataWrites`：

```json
{
  "sourceUnitId": "该单元id",
  "placement": "db_table",
  "dbTarget": {
    "rowMode": "patch",
    "rowsFrom": "patches",
    "patchTables": {
      "world": { "table": "bg_world_meta", "primaryKey": "scope", "allowAdd": true, "allowRemoveRoot": false },
      "npc": { "table": "bg_fixed_npc_state", "primaryKey": "name", "allowAdd": false, "allowRemoveRoot": false }
    }
  }
}
```

要点：

- `rowsFrom` 必须是外壳字段 `patches`，不是 `npc`。
- `patchTables` 的键必须等于字段树顶层 `map` 的 `key`。
- `add` 必填键由该 map 的 `values.properties` 派生，不要在写入配置里再手抄一份字段清单。
- 某条补丁不合法时，只丢掉它所属那一个实体本轮的改动，其余实体照常入库。
- 不要为同一个 `json_patch` 单元再配 `rowMode=batch` 的 `*_updates` 整行覆盖。

`json` / `dual_block` 仍可用 `single` / `batch`。`batch` 的 `rowsFrom` 指向单元声明的对象数组字段。

## 8. 当前变量与禁止复述

有状态方案应把库行展成当前变量树给模型（空表 `{}`，空字段保留）。行键只作上层键，行内不再渲染 `name`/`scope`。

提示词只写模型能看见的标签和资料。不要写副 API、Tier、事务、解析器。正文已经演过的对白和动作不要再写成补丁。

## 9. 配置助手流程

1. `list_units` / `get_unit` / `list_schema`
2. `upsert_unit` 写 `responseMode` 和完整 `format.fields`（`map` 必须带 `values`、`keyName`）
3. `set_unit_input_wiring` 配齐要读的表
4. `upsert_data_write`：`json_patch` 用 `rowMode=patch`，`rowsFrom=patches`
5. 预设只写身份、任务规则、值语义；`formatPrompt` 不要手抄信封
6. `validate`；预览真实请求，确认契约是「结构定义 + 变量输出格式」，且没有第二份手抄结构

覆盖已有单元必须本轮先 `get_unit`。

## 10. 面板

返回字段默认是树形：按层钻入，对象 / map / 数组点「打开内部」。也可以切到 JSON 长文本，改完或粘贴后自动解析回字段树。map 打开后用「索引键名」表示行键，类型列仍是「对象」。

两套宏不要混：

- **单元宏（当轮产出）**：输出模块写 `{{字段名}}`，里面还有一层就写 `{{人物.好感度}}`。提示词里写 `{{acu_field::单元id.字段名}}`。面板只列出顶层业务字段，不会把每一层都摊开。差量模式往正文插内容时用 `{{json}}`。
- **数据库宏（Tier 2）**：`{{acu_view::视图ID}}`，配在数据页，给世界书 / 主提示词用。不要写进输出模块的字段列表。读库不走输出模块，也不为了读库再跑一次副 API。

## 11. 只写不读的表

变化日志、排除名单这类表往往只写入、不展示。`json_patch` 新建时如果撞到已有主键，这条补丁会被丢掉。所以：**只要模型可能往这张表 `add`，就要把它查进 `databaseQueries`**，让它看见旧键。不必把整行细节都投喂，查主键够用。

## 12. 从聊天楼层抽出「最近正文」

方案级 `formatFix` 决定 body 槽实际拿到什么，不是单元字段。

- 不填「取正文的标签」：整楼都当正文。
- 填了（一行一对，如 `<scene_time></scene_time>`）：只取这些标签里的内容；这楼没有成对标签就不算。
- 「排除的标签」留空：按默认丢掉思考、终止、美化卡、`scene_time` 整段。自己填写则完全覆盖默认，不是追加。
- `bodyStripOtherTags` 为真时，再剥掉其余 HTML，只留文字。

用 `get_format_fix` / `set_format_fix` 写这些规则，不要让用户去面板。改已有抽取前必须先读。单元的 `kind=body` 槽只决定标签名（`inputLabel`），不决定从楼层里切哪一段。

## 13. 管家单元

普通单元按自己的触发跑。管家是另一种：`impl.sub.steward=true`，本轮先问它「该跑谁」，再跑被点名的单元。

- `decisionSource=self`（默认）：自己按 `auto` / `order` / `pre` 触发。
- `decisionSource=某个管家的单元 id`：不再自己触发，只在该管家点名时跑。
- 前置管家、正文后管家各自最多一个。单元不能把自己设成自己的管家。
- 本方案用不到调度时，保持 `steward=false`、`decisionSource=self`。不要为了「看起来完整」开管家。

## 14. 多类实体的字段树（世界推演）

有状态世界通常每个可入库的类别一个 `map` 根。后台世界演进一类方案常见八根，可按任务删减，不要为了对称硬凑：

| 根 | 行键 | 典型约束 |
|---|---|---|
| `world` | `current`（只有这一行） | 共享世界时刻 |
| `npc` | 正式名 | 通常禁止 `add` 根，退场改 `presence` |
| `candidate` | 正式名 | 可新建；路人无独立事实不要建行 |
| `faction` / `task` / `event` / `region` | 各自正式名 | 按领域规则 |
| `change_log` | 去重键 | 只增不改不删；写完可在提示词里要求过期删除 |

`patchTables` 的 `allowAdd` / `allowRemoveRoot` 必须和提示词里的「谁能新建、谁能删除」一致：字段树允许 `add`，写入配置却 `allowAdd=false`，补丁会进库失败。

## 15. 已知缺口

- 当前变量空行骨架仍有一份手抄，尚未完全从单元字段派生。
- 副 API 连接（地址、密钥、模型）仍要用户自己配，助手只读 `list_api_profiles`，不写密钥。
