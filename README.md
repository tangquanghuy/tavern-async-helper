# 异步助手

异步助手是面向 SillyTavern 的后台单元与配置助手框架。源码采用 ESM 模块组织，通过 esbuild 交付为单文件 IIFE：`dist/异步助手.js`。

## 当前通用能力

### 提示词与响应协议

- preset v2 五段职责：`head → modules → formatPrompt → unitOutputContract → tail`。
- 返回字段唯一归 `unit.impl.sub.format.fields` 所有，支持递归 `string/number/boolean/array/object/map`。
- 四种响应模式：
  - `text`：自然语言保存在 `contentText`；
  - `json`：整个回复为严格 JSON，并发送顶层 JSON Schema；
  - `dual_block`：`<content>` 自然语言与 `<unit_output>` JSON 字段分离；
  - `json_patch`：单元声明业务字段树，实际返回内置 `{update_analysis, patches}`，按实体合并进库行。
- 请求预览按具体单元生成，展示有序 prompts、响应模式、Schema、输入摘要和递归脱敏后的真实请求。

### 输出与存储

- Tier 0：成功单元结果进入 AcuStage 当前快照，并可持久化到楼层变量。
- `worldbook_entry`：支持 overwrite/append、text/json/yaml 内容校验和禁用条目目标。
- `db_table`：支持 single/batch 行映射、对象数组、嵌套路径、object/array 列和 overwrite/append。
- 同一单元多个数据库输出先全量校验，再一次物理持久化；映射或落盘失败不更新内存快照。
- `inputs.databaseQueries` 支持 `all/get/where`、projection、limit 和标签化输入。

### 面板与配置助手

- 提示词页：五段编辑器、绑定单元只读字段契约、具体单元请求预览。
- 输出页：普通落点、`content` 来源、`worldbook_entry`、single/batch/patch `db_table`，未知 placement 原值保留。
- 数据库页：建表、结构变更计划、查看/删除行、持久化回滚和 dry-run。
- 配置助手：preset v2、responseMode、递归字段、表定义、批量映射和数据库查询接线；修改前执行 read-before-edit。
- 内置 SKILL：unit-config、scheme-design、preset、storage、data-query、frontend、regex、summary、tavern-airp、ui-design、worldbook、prompt-engineering。

## 默认通用示例

默认方案不再绑定特定人物、势力或战斗业务，包含三个通用示例：

1. `text_note`：自然语言整理，`responseMode=text`，结果以 `source=content` 显示。
2. `record_extract`：递归对象数组提取，`responseMode=json`，包含 databaseQueries 与禁用的 batch 写表示例。
3. `mixed_report`：自然语言加机器字段，`responseMode=dual_block`。

需要完全空白的起点时使用“空白方案”。

## 目录

```text
src/
├─ agent/                 配置助手、工具、工作流和协议
├─ config/                默认配置、方案规整和校验
├─ panel/                 面板入口与纯编辑组件
├─ runtime/               运行链、响应解析、请求计划和 AcuStage
├─ schemes/               默认方案、空白方案和模板
├─ skills/                配置助手 SKILL
├─ store/                 世界书、数据库、批量提交和工作区
└─ worldbook/             世界书激活与选择逻辑

test/                     node:test、属性测试、Chromium 组件 E2E、人工 E2E 清单
示例方案/                 可导入的通用示例方案
dist/异步助手.js          构建产物，请勿手改
```

## 开发命令

```bash
npm install
npm run build
npm run lint
npm test
npm run check
npm run verify   # build + lint + test
```

`npm test` 自动注册 CSS loader；阶段 3 还会使用 `playwright-core` 启动 Chromium 验证纯面板组件的真实 DOM 与事件。

## 配置契约速查

### preset v2

```json
{
  "promptStructureVersion": 2,
  "head": { "role": "system", "content": "..." },
  "modules": [
    { "id": "task", "name": "任务", "enabled": true, "kind": "task", "role": "system", "content": "..." },
    { "id": "__body__", "name": "待处理内容", "enabled": true, "kind": "body", "role": "user", "content": "", "inputLabel": "待处理内容" }
  ],
  "formatPrompt": { "role": "system", "content": "完整输出协议和示例" },
  "tail": { "role": "assistant", "content": "开始执行。" },
  "showWorldbook": false
}
```

### dual_block

```xml
<content>
自然语言结果
</content>

<unit_output>
{"status":"done"}
</unit_output>
```

### batch db_table

```json
{
  "table": "records",
  "rowMode": "batch",
  "rowsFrom": "records",
  "primaryKeyFrom": "id",
  "values": [
    { "column": "title", "from": "title" },
    { "column": "meta", "from": "meta" }
  ],
  "writeStrategy": "overwrite"
}
```

## 验证策略

1. `npm run build`：验证模块图和单文件产物。
2. `npm run lint`：以 `no-undef` 为关键安全网；当前仍保留既有 unused warning。
3. `npm test`：覆盖配置、运行时、存储、配置助手、面板合同、属性测试和 Chromium E2E。
4. `npm run check`：对最终 IIFE 运行语法检查。
5. `test/E2E验证清单.md`：真酒馆、真连接和长期运行的发布前人工复核。

## 交付约束

- 只编辑 `src/`，不直接修改 `dist/异步助手.js`。
- 产物为单文件 IIFE；jQuery 和 SillyTavern API 由宿主环境提供。
- 执行模型提示词只描述其实际可见的输入、任务、格式和事实边界，不解释内部调度、存储或源码实现。
- 导入的橱窗 HTML/正文按钮可执行脚本，只使用可信方案。
## 数据查询、订阅与宏

持久数据库通过 `window.top.AcuData` 对外提供只读查询和视图订阅；提示词和世界书可以使用命名视图宏：

```text
{{acu_view::视图ID}}
{{acu_field::单元ID.字段}}
{{acu_unit::单元ID::format=yaml}}
{{acu_content::单元ID}}
```

完整说明见 `数据查询与字段订阅使用手册-v0.1.md`。内置配置助手对应 SKILL 位于 `src/skills/data-query/`。
