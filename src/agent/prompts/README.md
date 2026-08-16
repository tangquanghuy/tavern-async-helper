# 配置助手提示词目录

这里放配置助手的内置提示词片段。`prompt.js` 只负责组装，具体内容按主题分文件维护。

常改位置：

- `identity.js`：身份、语气、用户关怀、草稿上下文。
- `domain-model.js`：单元、输出模块、管家的领域概念。
- `rules.js`：配置铁律、诚实汇报、能力边界、成本提示。
- `workflow-style.js`：何时用工具、执行流程、输出风格。
- `policies.js`：底部政策占位。

每个片段都有稳定的 `id`。运行时仍可通过 `assembleSegments({ overrides, disabled })` 覆盖或禁用片段。
