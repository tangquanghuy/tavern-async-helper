# 全量总结 SKILL：preset v2 与 text/dual_block

## 1. 推荐结构

总结能力拆成三层：

1. **预设 v2**：`head/modules/formatPrompt/tail` 描述模型实际可见的总结任务。
2. **总结单元**：控制触发频率、上下文窗口、执行连接与响应模式。
3. **输出模块**：决定把自然语言总结显示、包装或长期保存到哪里。

返回字段只属于 `unit.impl.sub.format.fields`。预设不保存字段表。

## 2. 默认使用 text 模式

仅需要总结正文时：

```json
{
  "id": "stage_summary",
  "name": "阶段总结",
  "enabled": true,
  "trigger": { "type": "auto", "everyN": 10 },
  "impl": {
    "type": "sub",
    "sub": {
      "apiId": "",
      "presetName": "阶段总结",
      "worldbookProfileId": "default",
      "contextTurns": 11,
      "responseMode": "text",
      "format": { "fields": [] }
    }
  },
  "inputs": { "worldbookEntries": [], "databaseQueries": [] },
  "timeoutMs": 120000
}
```

成功结果中的总结位于 `contentText`。配置输出时使用 `source=content`。

## 3. 完整 preset v2 示例

```json
{
  "name": "阶段总结",
  "head": {
    "role": "system",
    "content": "你负责总结本轮提供的最近正文，只记录已经发生的事实，不续写后续情节。"
  },
  "modules": [
    {
      "id": "summary_rules",
      "name": "总结规则",
      "enabled": true,
      "kind": "task",
      "role": "system",
      "content": "按时间顺序保留关键事件和转折；省略重复描写；日期推断必须标注为推测。"
    },
    {
      "id": "__body__",
      "name": "最近正文",
      "enabled": true,
      "kind": "body",
      "role": "user",
      "content": "",
      "inputLabel": "最近正文"
    }
  ],
  "formatPrompt": {
    "role": "system",
    "content": "直接输出中文纯文本总结，使用【关键事件】标题和项目符号；不添加代码围栏、前言或 XML 外壳。"
  },
  "tail": { "role": "assistant", "content": "开始总结。" },
  "showWorldbook": false
}
```

修改既有预设前先 `get_preset`，然后用 `upsert_preset` 提交完整对象。

## 4. 触发间隔与可见窗口

- `trigger.everyN`：每隔多少个新 AI 楼层触发。翻看已有 swipe 不计；同楼层重新生成会回滚本层写入后再跑。
- `contextTurns`：每次可见的最近正文楼层数。
- 必须满足 `contextTurns >= everyN`；推荐略有重叠，例如 `everyN=10`、`contextTurns=11`。
- 频率越高，调用次数和费用越高。

## 5. 保存到世界书

默认覆盖一个稳定总结条目：

```json
{
  "id": "save_stage_summary",
  "name": "保存阶段总结",
  "enabled": true,
  "sourceUnitId": "stage_summary",
  "source": "content",
  "placement": "worldbook_entry",
  "conditionMode": "always",
  "template": "",
  "wbTarget": {
    "bookName": "角色主世界书",
    "comment": "阶段总结",
    "disabled": false
  },
  "writeStrategy": "overwrite",
  "contentFormat": "text"
}
```

`source=content` 且 `template` 为空时，直接保存 `contentText`。目标世界书应先通过世界书工具确认。 长期总结条目通常使用蓝灯（constant）常驻，并按项目约定设置深度 999；若用户希望按关键词出现再注入，再选择绿灯。

## 6. 可选标签输出

用户要求 `<summary>` 捕获时，可以另配一个显示输出：

```text
<summary>
{{content}}
</summary>
```

标签包装属于输出层，不属于总结正文。这样更换标签只需修改输出模块。

## 7. 何时使用 dual_block

如果除总结正文外还需要机器字段，例如：

- `covered_from` / `covered_to`；
- `event_count`；
- `needs_followup`；
- 结构化事件数组。

此时设置 `responseMode=dual_block`，字段定义在单元中；`formatPrompt` 明确 `<content>` 与 `<unit_output>` 的顺序和完整示例。世界书总结仍可读取 `contentText`，数据库映射读取 `unitFields`。

## 8. 世界书输入

普通总结通常不需要额外看世界书，只读最近正文。出现以下需求时再读取世界书：

- 推断故事内日期；
- 需要当前变量、MVU 或时间线；
- 必须依据设定解释事件；
- 需要与长期总结或固定状态对齐。

先查询真实条目，再选择 `showWorldbook`、世界书方案或 `set_unit_input_wiring`。若事件日期或故事时间拿不准，先查当前变量、MVU 或时间线；仍不足时直接问用户当前故事时间。不要为了保险注入大量无关资料。

## 9. 自检

- [ ] 预设使用 v2 五段职责，没有 `instructions` 或 `preset.format`。
- [ ] 单元显式设置 `responseMode`。
- [ ] 纯文本总结使用 `fields=[]` 与 `source=content`。
- [ ] `contextTurns >= everyN`。
- [ ] 世界书目标和输入条目已真实查询。
- [ ] 模型可见提示词只描述输入、任务、格式和事实边界。
- [ ] 已向用户说明调用频率与成本。