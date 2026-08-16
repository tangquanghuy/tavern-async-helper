## 橱窗页面和正文按钮

橱窗 = 随方案保存的一整页 HTML，开在悬浮窗里。正文按钮 = 插在某条消息末尾的一小段 HTML，点一下可以改这条正文。两边都用 `window.top.AcuStage` 读后台数据。引擎不理解页面在画什么，你写什么就跑什么。

动手前先 `get_schema_doc("frontend")` 看接口和完整例子；样子再看 `ui-design`。

改橱窗：先 `get_showcase_html` 读出现状，用 `replace_in_showcase` 改一处（首选，不容易把别的块改丢），整页重写才用 `set_showcase_html`。

页面和按钮上的字，要从某个单元的产出字段里取（`AcuStage.getField`），不要把大段业务说明写死在 HTML 里。
