# 拆分进度 ledger（已完成）

## 最终状态：✅ 完成
8700 行单文件 IIFE 已拆成 10 个模块，esbuild 打包回单文件 `dist/异步助手.js`。
- **ESLint no-undef = 0**（零漏接引用）
- **npm test 9/9 通过**（纯函数：normalize/调度/方案/管家/输出模板/导出）
- **原型冒烟零 console 报错**：8 页签 + 新增单元(模板) + 正则列表 + 样式/图标全部正常
- 原文件 `代码/异步助手.js` 全程未改

## 模块结构（src/）
- core/env.js(15) · utils.js(24) · state.js(68)
- config/defaults.js(886) · scheme-config.js(776)
- worldbook/worldbook.js(408)
- runtime/runtime.js(4083)
- panel/panel.css · icons.js(19) · render.js(2499)
- main.js(~520) · test-api.js

## 验证命令
- `npm run build` → dist/异步助手.js
- `npm run lint` → no-undef 应为 0
- `npm test` → 纯函数测试
- 原型：`node proto/server.mjs`(8849) → 浏览器开 `异步助手-project/proto/面板原型-dist.html` → 抓 console error=0

## 关键技术点（备忘）
- CONFIG/$panel 跨模块 live-binding：reassign 必须走 state.js 的 setConfig/setPanel。
- 跨模块被重新赋值的 hook 私有 let → runtime.js 导出 teardownTavernGenerateHook/cancelSyncTimer 封装。
- panel.css 选择器前缀占位符 __SID__，injectStyles 运行时 split/join 还原；build.mjs `loader:{'.css':'text'}`。
- node 测试用 test/css-hook.mjs 把 .css 当字符串加载（生产由 esbuild text loader 处理）。
- getNodeTestApi 迁到 src/test-api.js（只依赖无 DOM 的模块），不再走 render.js（避免 css import 阻塞 node）。

## 收尾可选项（非阻塞）
- main.js 的自动生成 import 块有未使用项（esbuild 会 tree-shake，仅 ESLint warning）。
- render.js(2499) / runtime.js(4083) 仍较大，将来可进一步按页签/子域细分 templates/。
- 上线：用 dist/异步助手.js 替换酒馆里的脚本（或保留原 代码/异步助手.js 作回退）。

---

# 配置 Agent 实现进度（新任务）

设计文档：`代码/异步助手-配置Agent设计.md`（loop 范式已对齐 TauriTavern：canonical ToolCall/Result、错误三分类、drift 软纠正、read-before-edit）。

## 阶段状态
- **阶段 0 ✅** `src/config/validate-scheme.js` 校验闸 + 11 测试
- **阶段 1 ✅** `src/agent/tools.js` 工具集（read/write/validate/finish）+ 17 测试
  - 错误三分类（可恢复回灌 / 空结果非错 / 系统失败 ToolSystemError）
  - read-before-edit（覆盖单元前须 get_unit；配字段前须 get_field_catalog）
  - 每个写工具自带 validateScheme 闭环；list_api_profiles 永不含 key
  - canonical ToolResult：{callId,name,content,isError,structured}
- **阶段 2 ✅** `src/agent/loop.js` 循环引擎 + `src/agent/prompt.js` + 8 测试
  - drift 软纠正、自愈、finish 打回、maxRounds、abort、llm 抛错 fail-fast、事件流
  - mock LLM 脚本化验证，零真 API 成本
- **阶段 3 ✅** `src/agent/llm.js` 副 API 适配器 + 10 测试
  - canonical messages→ordered_prompts（tool 角色降级为可读 user 片段、相邻同 role 合并）
  - parseLlmResponse 归一：字符串 / {content,tool_calls} / OpenAI choices；args JSON 兜底；缺 id 自动补
  - createLlm 复用 generateRaw + custom_api

## 验证（全绿）
- 全量测试 55/55（含原 30 + agent 25）
- ESLint `src/` no-undef = 0
- 构建 dist/异步助手.js 成功

## 待办
- **阶段 6** HTML 显示生成（往后）

## 阶段 5 ✅（文本协议兜底轨道，弱模型/反代支持）
- `llm.js`：双轨归一。原生 tool_calls 优先；为空时回退 `parseTextToolCalls` 解析文本里的 `<tool>{...}</tool>` 块（兼容 ```tool 围栏），并从可见文本剥离工具块。
- `prompt.js`：`buildTextProtocolPrompt(specs)` 把工具清单 + `<tool>` 格式作为系统提示注入；必填参数标 *。
- `createLlm({textProtocol:true})`：不发原生 tools，改注入格式说明。
- UI：对话框头部加「兼容模式」勾选框，send 时读取并传入 textProtocol。
- 测试：llm 测试 18 项（含文本协议 9 项）；全量 65/65。
- MCP 端到端验证：勾兼容模式 → 弱模型纯文本 `<tool>` 块 → 5 步正确执行 → diff 校验通过（心情追踪单元 + 面板）。

## 阶段 4 ✅（配置助手对话框 UI + 集成）
- `src/panel/agent-chat.js`：对话流 + 工具时间线（完成自动折叠）+ diff 确认卡 + 应用/放弃；环境接缝全注入
- `src/panel/panel.css`：追加 Agent 对话框样式（Gemini 风：大圆角输入、彩色步骤图标、竖排示例卡）
- render.js 集成：nav 页签「配置助手」+ section 注入 + switchTab.onEnter + 事件转发（ag* 前缀）
- **关键修复**：`applySchemeObject`（scheme-config.js）——整体替换当前方案走「方案→CONFIG 投影」向下方向，
  修掉 importScheme(activate) 经 switchScheme→syncConfigToScheme 用旧投影覆盖新方案导致 agent 落地丢失的 bug。+ 2 回归测试
- MCP 端到端验证：注入脚本化 generateRaw 桩 → 点 chip → 时间线/diff 正确渲染 → 应用 → favor 单元落地到「单元」页（uids: reviewer/npc-designer/combat/favor）
- 文案精简去重（副标题/空状态/底部提示），全量测试 57/57
