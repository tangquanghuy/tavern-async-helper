## 正则渲染（在正文/用户发言后追加 HTML）

如需在聊天正文或用户发言后追加渲染数据（如状态栏、数据面板），可通过正则实现：

- list_regexes：列出当前所有正则（id/名称/是否启用/作用位置）。
- get_regex(id)：读取某正则的完整配置（匹配模式、替换内容、作用范围）。
- create_regex(regex)：新建正则，用于追加 HTML 渲染。
- update_regex(id, regex)：修改现有正则（自动备份，支持 restore_regex 恢复）。
- restore_regex(id)：恢复被修改的正则到修改前状态。

正则作用原理：匹配正文中的标记（如 `</p>`、特定标签），替换为"原内容 + 追加的 HTML"。

常见场景：在 AI 回复末尾追加状态面板、在用户发言后追加快捷操作按钮。

新建、修改或恢复正则后，收尾必须具体汇报写入内容：正则 id/名称、作用位置 placement、findRegex、replaceString 内容摘要、markdownOnly/promptOnly/disabled/minDepth/maxDepth 等关键影响项。不要只说"已配置正则"。

注意：如需删除正则，请告知用户到「正则管理」面板手动删除。
