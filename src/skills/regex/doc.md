# 正则渲染 - 详细文档

## 概述

正则是酒馆的文本替换系统。可在显示时（display）或发送给 AI 前（prompt）对正文做正则替换。

配置助手通过正则实现"在正文后追加 HTML 渲染"：匹配某个标记，替换为"原内容 + 追加的 HTML"。

典型用法：在 AI 回复末尾显示状态面板、数据表格、交互按钮等。

## 正则配置字段

| 字段 | 类型 | 说明 |
|------|------|------|
| id | string | 唯一标识（自动生成） |
| scriptName | string | 正则名称（用于识别用途） |
| findRegex | string | 匹配模式（JavaScript 正则字符串，如 `/pattern/g`） |
| replaceString | string | 替换内容（可用 `$1` `$2` 引用捕获组） |
| placement | number[] | 作用位置：1=用户消息，2=AI消息 |
| disabled | boolean | 是否禁用 |
| markdownOnly | boolean | true=仅影响显示，false=也影响提示词 |
| promptOnly | boolean | true=仅影响发给AI的提示词，false=也影响显示 |
| minDepth | number | 最小作用深度（0=最新消息） |
| maxDepth | number | 最大作用深度 |

## placement 值说明

| 值 | 说明 |
|----|------|
| 1 | 用户消息 |
| 2 | AI 消息 |
| [1,2] | 用户和 AI 消息都作用 |

## 常见用法模式

### 在 AI 回复末尾追加 HTML

目的：在 AI 回复末尾追加 HTML（如状态面板）。

方法：匹配 AI 回复末尾的标记，替换为"原标记 + 追加内容"。

```javascript
// findRegex - 匹配最后一个 </p>
/(<\/p>)(?=[^<]*$)/g

// replaceString - 原标记 + 追加内容
$1<div class="status-panel">...</div>
```

### 在用户发言后追加 HTML

目的：在用户发言后追加 HTML（如快捷按钮）。

设置 `placement: [1]` 仅作用于用户消息。

### 隐藏某些标签不发给 AI

目的：某些标签只显示给用户，不发送给 AI。

设置 `markdownOnly: true`, `promptOnly: false`。

匹配要隐藏的标签，replaceString 留空。

## 使用提示

- 新建正则时务必设置 `markdownOnly: true`，避免追加的 HTML 发送给 AI。
- placement 设置 `[2]` 表示只作用于 AI 消息，`[1]` 只作用于用户消息。
- 修改正则前会自动备份，可用 restore_regex 恢复。
- 不支持删除正则，如需删除请引导用户到「正则管理」面板操作。
- findRegex 是字符串形式的正则，如 `"/pattern/gi"`，注意转义。

## 正则写入汇报

正则会影响正文显示或发给 AI 的提示词内容，属于高敏感写入。新建、修改或恢复正则后，收尾必须如实具体说明：

- 正则 id 和 `scriptName`。
- 作用位置 `placement`：用户消息、AI 消息，或两者都作用。
- `findRegex` 的匹配目标。
- `replaceString` 写入内容摘要；如果包含较长 HTML，只概括主要结构和关键 class/id。
- `markdownOnly` / `promptOnly`：说明它只影响显示，还是会影响发给 AI 的提示词。
- `disabled`、`minDepth`、`maxDepth` 等影响范围。
- 如果只是读取正则，没有新建或修改，应明确说“只读取，未改动正则”。

不要只说“已配置正则”。用户需要知道具体写入了什么、写入到哪里、会影响哪些楼层和消息类型。
