# 橱窗与按钮的视觉设计系统 - 详细文档

## 概述

设计目标：在「优雅极简」与「功能性」之间平衡。轻盈、清爽、信息层次清晰；不抢戏，自然聚焦在用户字段/数据上。

橱窗是用户掀开悬浮窗就看的东西，要像精致仪表盘，不要像花哨着陆页。按钮是嵌进酒馆正文里的小元素，要克制、不喧宾夺主。

---

## 调色板

### 原则

60-30-10 比例：约 60% 背景（浅灰/白）+ 30% 表面（白/中灰）+ 10% 强调（近黑或深蓝）。仅一种强调色，节制使用在交互元素上。

### 禁忌

- 不要彩虹色板——一个页面里别超过 5 种语义色（含中性）。
- 不要饱和渐变作大面积背景——柔和浅色或纯白即可。
- 不要纯黑 #000——用近黑（#1c2330 之类）更柔和。

### CSS Token

```css
:root {
  --ink: #1c2330;        /* 主文本，近黑 */
  --text-2: #404959;     /* 次要文本 */
  --muted: #7a8699;      /* 提示/标签 */
  --line: #e6e9ef;       /* 描边、分隔线 */
  --line-soft: #f0f2f6;  /* 极弱描边 */
  --bg: #f7f8fa;         /* 页面底 */
  --surface: #ffffff;    /* 卡片底 */
  --accent: #2f6df6;     /* 主强调，蓝。或换近黑 #1c2330 走极简 */
  --danger: #d6443e;
  --success: #2c8a5b;
}
```

### 对比度

正文与背景对比度必须 ≥ 4.5:1（WCAG AA）。提示文字也别低于 3:1。

---

## 间距

### 原则

4 点或 8 点系统：所有边距/内边距/行高/元素尺寸都是 4 或 8 的精确倍数。禁用 5/13/17px 这类任意值。

### 间距 Token

```css
:root {
  --sp-1: 4px;
  --sp-2: 8px;
  --sp-3: 12px;
  --sp-4: 16px;
  --sp-5: 20px;
  --sp-6: 24px;
  --sp-8: 32px;
  --sp-10: 40px;
}
```

### 视觉分组

相关项目用 4-8px 紧凑间距，不同组之间用 16-24px 大间距，让信息层次自然浮现。

### 触控目标

触控目标至少 44×44px（48 更稳）——按钮的 padding 凑这个尺寸。

---

## 排版

### 原则

至少三级层次（H1 / H2 / 正文），用大小+字重+颜色三维度共同拉开差距。各级之间至少 6-8px 大小差。

### 字号层级

| 层级 | 规格 |
|------|------|
| H1 | 28-32px / weight 600 / color var(--ink) / line-height 1.25 |
| H2 | 20-22px / weight 600 / color var(--ink) / line-height 1.3 |
| body | 14-16px / weight 400 / color var(--ink) / line-height 1.6 |
| small | 12-13px / weight 400 / color var(--muted) / line-height 1.5 |
| numeric | 24-36px / weight 600 / 字距 -0.02em / 用于数据强调（HP、计数）|

### 字体

```css
font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
/* 数字密集可加 tabular-nums */
```

### 禁忌

- 不要全大写做长文本
- 不要 2px 这种微弱差异——拉不开层次
- 不要超过 3 种字重在同一页

---

## 组件范例

### 卡片

浅色基底上的白色表面，柔和阴影+1px 边界。

```css
.card {
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 20px;
  box-shadow: 0 1px 2px rgba(0,0,0,.04), 0 8px 24px -16px rgba(0,0,0,.06);
}
```

### 主按钮

克制的近黑/深蓝填充。

```css
.btn-primary {
  font: 500 14px system-ui;
  color: #fff;
  background: var(--accent);
  border: 0;
  border-radius: 8px;
  padding: 10px 18px;
  min-height: 40px;
  cursor: pointer;
  transition: opacity .15s;
}
.btn-primary:hover { opacity: .9 }
.btn-primary:disabled { opacity: .5; cursor: not-allowed }
```

### 幽灵按钮

嵌在正文里更克制，跟酒馆排版不打架。

```css
.btn-ghost {
  font: 13px system-ui;
  color: var(--ink);
  background: #fff;
  border: 1px solid #cdd4df;
  border-radius: 8px;
  padding: 6px 14px;
  cursor: pointer;
  transition: background .15s;
}
.btn-ghost:hover { background: #f4f6fa }
```

### 细线进度条

圆头、柔和过渡。

```css
.bar {
  height: 8px;
  border-radius: 99px;
  background: var(--line);
  overflow: hidden;
}
.bar > i {
  display: block;
  height: 100%;
  background: var(--accent);
  transition: width .3s ease;
}
```

### 小标签/提示

弱色、字距微开。

```css
.label {
  font-size: 12px;
  color: var(--muted);
  letter-spacing: .04em;
  margin-bottom: 6px;
}
.hint {
  font-size: 12px;
  color: var(--muted);
  line-height: 1.5;
}
```

### 数据块

大号数字 + 弱色标签。

```css
.stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.stat .num {
  font: 600 32px/1.1 system-ui;
  color: var(--ink);
  letter-spacing: -.02em;
}
.stat .lbl {
  font-size: 12px;
  color: var(--muted);
}
```

---

## 响应式

- 橱窗按桌面优先设计但要响应：max-width 卡片宽度别超 720px、网格 minmax(240px, 1fr) 自适应。
- 正文按钮注入主聊天 DOM，会被酒馆容器约束，本身别写 width，让内容决定。
- 小屏（<480px）卡片 padding 减到 16px，间距 token 整体降一档。

---

## 设计模式（决策矩阵）

| 场景 | 做法 |
|------|------|
| 强调一个核心数字 | 用 `.stat`：大号 numeric + 弱色 label。不要把数字埋在正文段落里。 |
| 展示一组键值数据 | 用卡片 + 列表（dl/dt/dd 或 div.row），左标签 var(--muted)、右值 var(--ink)，中间留白。 |
| 展示进度/比例 | 细线进度条（.bar），不要饼图。除非比例有 4+ 个分量。 |
| 需要一个动作 | 主按钮用 `.btn-primary`，次要用 `.btn-ghost`。同一卡片别超过 1 个主按钮。 |
| 橱窗页面骨架 | body 浅灰底 + 居中卡片容器；卡片之间 24px 垂直间距。 |

---

## 完整骨架范例

```html
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    :root {
      --ink:#1c2330; --text-2:#404959; --muted:#7a8699;
      --line:#e6e9ef; --bg:#f7f8fa; --surface:#fff; --accent:#2f6df6
    }
    * { box-sizing:border-box }
    body {
      margin:0; font:14px/1.6 system-ui,sans-serif;
      color:var(--ink); background:var(--bg); padding:24px
    }
    .wrap { max-width:720px; margin:0 auto; display:flex; flex-direction:column; gap:24px }
    .card {
      background:var(--surface); border:1px solid var(--line);
      border-radius:12px; padding:20px;
      box-shadow:0 1px 2px rgba(0,0,0,.04),0 8px 24px -16px rgba(0,0,0,.06)
    }
    h1 { font:600 28px/1.25 system-ui; margin:0 0 8px; letter-spacing:-.02em }
    h2 { font:600 20px/1.3 system-ui; margin:0 0 12px }
    .label { font-size:12px; color:var(--muted); letter-spacing:.04em; margin-bottom:6px }
    .stat { display:flex; flex-direction:column; gap:4px }
    .stat .num { font:600 32px/1.1 system-ui; letter-spacing:-.02em }
    .stat .lbl { font-size:12px; color:var(--muted) }
    .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:16px }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <h1>页面标题</h1>
      <p style="color:var(--text-2);margin:0">副标题或概述文本</p>
    </div>
    <div class="card">
      <h2>核心指标</h2>
      <div class="grid">
        <div class="stat"><span class="num" id="m1">--</span><span class="lbl">指标 1</span></div>
        <div class="stat"><span class="num" id="m2">--</span><span class="lbl">指标 2</span></div>
      </div>
    </div>
  </div>
</body>
</html>
```

## 参考图驱动的截图内审

有明确参考图时，视觉稿按 100 分内审：参考构图 25、主次焦点 20、游戏化视觉语言 20、信息密度与易读性 20、图标与细节完成度 15。达到 85 分且核心项均达到 70% 后才进入候选稿。字段齐全、交互正常、没有溢出和控制台错误属于工程验收，不增加视觉分。第一张截图若暴露大片无效空白、三栏后台模板、重复摘要、等高空卡片或小字堆积，应直接重构布局。
