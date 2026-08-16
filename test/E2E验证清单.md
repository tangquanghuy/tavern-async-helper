# 异步助手发布级 E2E 验证清单

> 自动化验证与真 SillyTavern 验证分开记录。自动化命令成功不等同于宿主环境、真实连接和世界书权限已经复核。

## 0. 自动化基线

```bash
npm run build
npm run lint
npm test
npm run check
```

- [ ] build 生成 `dist/异步助手.js`。
- [ ] lint 无 error；既有 warning 已记录。
- [ ] 全部 node:test、fast-check 和 Chromium 组件 E2E 通过。
- [ ] dist 语法检查通过。

## 1. preset v2 与请求预览

前置：导入 `示例方案/通用示例.json` 并配置一个真实执行连接。

- [ ] 提示词页显示 `head/modules/formatPrompt/unitOutputContract/tail` 五段。
- [ ] `unitOutputContract` 只读，修改字段会跳转到绑定单元。
- [ ] 模块顺序修改后保存、重开仍一致。
- [ ] 选择 `text_note` 预览：无 JSON Schema，密钥显示为 `[REDACTED]`。
- [ ] 选择 `record_extract` 预览：有顶层 JSON Schema，递归 `records.items.properties` 完整。
- [ ] 选择 `mixed_report` 预览：无顶层 JSON Schema，提示词含严格双区块协议。
- [ ] 预览中的 prompts、responseMode、输入摘要与真实请求日志一致。

## 2. 三种真实响应模式

### text

- [ ] 返回包含引号、反斜杠、多行和 XML/JSON Patch 时原样保留。
- [ ] AcuStage `contentText` 正确，`fields` 为空。
- [ ] `source=content` 输出显示完整自然语言。

### json

- [ ] 整体严格 JSON 成功解析。
- [ ] 缺字段、错类型、额外字段和数组元素错误会标记 failed。
- [ ] 失败结果不会进入显示、世界书或数据库输出。

### dual_block

- [ ] `<content>` 与 `<unit_output>` 顺序固定，区块外无文字。
- [ ] content 与 fields 分别进入 AcuStage 和楼层变量。
- [ ] 标签缺失、重复、乱序或 JSON 非对象时标记 failed。

## 3. 世界书输出

- [ ] 新建 `worldbook_entry` 输出，确认 bookName/comment/disabled/writeStrategy/contentFormat。
- [ ] overwrite 成功覆盖目标条目。
- [ ] append 只用于 text；json/yaml 配 overwrite。
- [ ] 非法 JSON/YAML 不覆盖旧内容，日志包含 `invalid-content`。
- [ ] `disabled=true` 的内部状态条目写后仍禁用。
- [ ] 配置页面中的未知 placement 导入后仍保留原值。

## 4. 数据库与查询输入

- [ ] 数据库页建表，列类型覆盖 string/number/boolean/array/object。
- [ ] 修改结构前显示冲突、丢值和类型检查结果。
- [ ] 删除行成功并持久化；持久化失败时 UI 与内存回滚。
- [ ] dry-run 显示 changedTables/rowCount，原数据库不变。
- [ ] single 映射写入一行。
- [ ] batch 将对象数组写入多行，嵌套 object/array 结构往返不字符串化。
- [ ] 重复主键或任一非法元素阻断整组。
- [ ] 同单元多个 db_table 只物理持久化一次。
- [ ] 并发两个单元写同表不丢行。
- [ ] `databaseQueries` 的 all/get/where、projection、limit 和 label 进入真实提示词。
- [ ] 配置与提示词均不直接操作 `__acu_field_db__`。

## 5. 输出页和数据库页事件

- [ ] worldbook_entry 目标编辑后切页、重开仍一致。
- [ ] db_table 切换 single/batch 时 rowsFrom/primaryKeyFrom/values 正确保留或规整。
- [ ] content 来源写数据库时显示阻断错误。
- [ ] 建表、改表、删行、dry-run 按钮均触发一次操作，无重复监听。
- [ ] 20+ 单元、30+ 输出模块下编辑和切页无明显卡顿。

## 6. 配置助手 walkthrough

自然语言需求：

```text
每轮从正文里提取事件：给一段中文摘要，同时返回结构化事件数组；数组批量保存到事件表，下轮读取仍在进行的历史事件。
```

核对工具流：

- [ ] `list_schema` / `list_presets`。
- [ ] `upsert_preset` 写完整 v2 五段。
- [ ] `upsert_unit` 设置 `dual_block` 与递归对象数组。
- [ ] `define_table` 建 object/array 列。
- [ ] `get_field_catalog` 后再配 batch 映射。
- [ ] `get_unit` 后 `set_unit_input_wiring` 配 where 查询。
- [ ] finish 前 validate 通过。
- [ ] 最终执行提示词不出现内部调度、Tier、db_table、事务、解析器或落盘说明。

## 7. 稳定性与发布记录

- [ ] 长聊 100 楼后 AcuStage 订阅无重复、历史清理符合 keepFloors。
- [ ] 连续停止生成、切换聊天、编辑/删除消息后无遗留 pending 队列。
- [ ] 导出方案不含连接 key；另一环境导入后配置形状不变。
- [ ] 记录浏览器版本、SillyTavern 版本、测试模型、世界书目标和最终测试计数。
- [ ] 保存关键截图和失败日志；未复核项保持未勾选。
