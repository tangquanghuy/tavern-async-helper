# 前端橱窗与交互按钮 - 详细文档

## 概述

异步助手给页面/按钮一组**机械的、对语义零认知**的桥原语，由你写的 HTML/JS 自由组合。引擎不会预先理解"血条""八股""好感"是什么——这些都是你用 API 拼出来的。

两个场景：
- **(A) 橱窗** — 一整页自包含 HTML，渲染进同源 srcdoc iframe，用户从悬浮窗看
- **(B) 正文按钮** — 一小段含 onclick 的 HTML，写进某条消息正文末尾，由酒馆主聊天 DOM 渲染

两个场景下 `window.top.AcuStage` 都直接可达（无 postMessage）。橱窗在 iframe 里用 `window.top.AcuStage`，正文按钮直接 `window.AcuStage` 也行——它们是同一个对象引用。

方案里的 `showcaseHtml` 跑在与酒馆同源的 srcdoc 里，可以直接碰 `top.AcuData`。如果实际页面发布在 GitHub Pages 等外域，子页读不到 `top`。正确做法：

1. `showcaseHtml` 只放一层壳，用 `postMessage` 代理 `queryView` / `watchView` / `applyPatches` / `subscribe`。
2. 壳再 iframe 打开外域地址（可加 `?acuBridge=1`）。
3. 子页改自己的数据对象，用自定义消息让壳转发；不要整页换地址刷新。

读结构化世界状态时，优先查 `format=json` 的导出视图（例如 `bg_world_structured_v09`），不要把 YAML 总览再解析一遍。

## 运行环境

- **橱窗 iframe**：srcdoc 同源、无 sandbox，可用所有浏览器 API。
- **正文按钮**：被正则注入到主聊天 DOM（top 文档）里渲染，DOM 上下文比橱窗 iframe 更"特权"。
- **持久化**：业务数据用后台字段/表（Tier 1 世界书 / Tier 2 数据库），页面**只做展示与触发**，**不要**用 localStorage / sessionStorage 存业务数据。
- **字段 KV**：是当轮内存，跨轮要保留必须经输出模块写到 Tier 1/2。

---

## 读 API

### AcuStage.getField(path)

取字段值。path 形如 `"单元id.字段名"`，多层嵌套用点分隔。

**返回**：字段值，不存在返回 undefined。

```javascript
const hp = window.top.AcuStage.getField("status.hp");
const optimized = window.top.AcuStage.getField("rewrite_unit.optimized_text");
```

### AcuStage.get(unitId)

取某单元当轮整包产出。

**返回**：`{ fields, status, round, messageId, updatedAt }` 或 null。

```javascript
const state = window.top.AcuStage.get("status");
console.log(state.fields, state.round);
```

### AcuStage.all()

取所有单元当轮产出快照。

**返回**：`{ 单元id: { fields, status, round, updatedAt } }`

```javascript
Object.values(window.top.AcuStage.all()).forEach(s => console.log(s.fields));
```

### AcuStage.list()

列出当前所有单元 id。

**返回**：`string[]`

### AcuStage.db.select(table, where)

查表，按列值过滤行。where 省略=全表；不存在的表返回 []。

**返回**：`Row[]`

```javascript
const top3 = window.top.AcuStage.db.select("affinity", { faction: "magic" })
  .sort((a, b) => b.score - a.score).slice(0, 3);
```

### AcuStage.db.get(table, primaryKey)

按主键取一行。

**返回**：Row 或 undefined。

```javascript
const row = window.top.AcuStage.db.get("affinity", "alice");
```

### AcuStage.db.tables()

列出所有表名。

**返回**：`string[]`

---

## 写 API

### AcuStage.message.get(mesId)

读某条消息正文。mesId 是楼号（mesid 属性的值）。

**返回**：string，找不到返回 ""。

### AcuStage.message.set(mesId, text)

**覆盖**某条消息正文。覆盖前自动把原文存进 `rec.extra.acu_original_mes` 作为兜底（可恢复）。会触发酒馆存盘和消息更新事件。

**返回**：`Promise<boolean>`，成功 true（含幂等无变化）；找不到楼层 false。

```javascript
async function applyOptimized(btn) {
  const mesId = btn.closest(".mes").getAttribute("mesid");
  const t = window.top.AcuStage.getField("rewrite_unit.optimized_text");
  if (t) await window.top.AcuStage.message.set(mesId, t);
}
```

### AcuStage.message.append(mesId, text)

在某条消息正文末尾**追加**（保留原文）。同样触发存盘+更新。

**返回**：`Promise<boolean>`

```javascript
await window.top.AcuStage.message.append(mesId, "\n[已补充]");
```

---

## 事件订阅（活更新）

### AcuStage.events.FIELD_UPDATED

字段更新事件名常量。每当后台单元产出/合并字段就派发一次（CustomEvent，detail 携带变更明细）。

**payload**：`{ workerId, fields, status, round, messageId, updatedAt }`

```javascript
window.addEventListener(window.top.AcuStage.events.FIELD_UPDATED, e => {
  if (e.detail.workerId !== "status") return;
  const hp = e.detail.fields.hp;
  document.querySelector(".bar > i").style.width = (hp / 100 * 100) + "%";
});
```

---

## 设计模式（决策矩阵）

| 场景 | 做法 |
|------|------|
| 只想展示一个字段 | 直接 `AcuStage.getField`，渲染进 DOM。 |
| 需要随后台更新自动变 | 监听 `FIELD_UPDATED`，在回调里重绘对应 DOM 节点。不要 setInterval 轮询。 |
| 按钮要改正文 | onclick 里 `closest(".mes")` 取 mesId → getField 读优化文本 → message.set/append。**不要**把文本写死在按钮 HTML 里。 |
| 要根据条件显示按钮 | 让单元输出一个布尔字段（如 has_issue），用输出模块的 conditionMode=truthy 控制是否把按钮 HTML 写进正文；不要在页面里自己判断。 |
| 页面要查表 | `AcuStage.db.select/get`；表 schema 由 agent 用 define_table 建好，页面只读。 |

---

## 陷阱（do / don't）

❌ **不要**在按钮 HTML 内联写死大段业务文本——文本来源永远是后台字段，按钮只做"读字段→写正文"。

❌ **不要**用 localStorage / sessionStorage 存业务数据——业务数据走 Tier 1/2，页面是无状态展示层。

❌ **不要** setInterval 轮询字段——监听 `AcuStage.events.FIELD_UPDATED` 才对。

❌ **不要**在按钮里写死 mesId 数字——用 `closest('.mes').getAttribute('mesid')` 实时取，否则 swipe/删楼后会指错。

❌ **不要**假设字段一定存在——`AcuStage.getField` 可能 undefined，先判后用。

✓ 写正文用 await——message.set/append 是 async，await 确保存盘完成再做后续 UI 反馈（如禁用按钮）。

✓ 失败要给用户看到——message.set 返回 false 时给个 toast 或视觉反馈，不要静默。

✓ 橱窗页面用 `<meta charset='utf-8'>`，中文才不糊。

---

## 完整范例：橱窗血条（活更新展示）

```html
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>状态面板</title>
  <style>
    :root { --ink:#1c2330; --muted:#7a8699; --line:#e6e9ef; --accent:#2f6df6; --bg:#f7f8fa }
    body { margin:0; font:14px/1.6 system-ui,sans-serif; color:var(--ink); background:var(--bg); padding:24px }
    .card { background:#fff; border:1px solid var(--line); border-radius:12px; padding:20px; max-width:480px; box-shadow:0 1px 2px rgba(0,0,0,.04) }
    .label { font-size:12px; color:var(--muted); margin-bottom:8px; letter-spacing:.04em }
    .bar { height:8px; border-radius:99px; background:var(--line); overflow:hidden; margin-bottom:16px }
    .bar>i { display:block; height:100%; background:var(--accent); transition:width .3s ease }
    .row { display:flex; justify-content:space-between; align-items:baseline }
    .row b { font-size:24px; font-weight:600 }
  </style>
</head>
<body>
  <div class="card">
    <div class="row"><b id="hp">--</b><span class="label">HP / 100</span></div>
    <div class="bar"><i id="bar" style="width:0%"></i></div>
  </div>
  <script>
    (function(){
      const A = window.top.AcuStage;
      function render(){
        const hp = Number(A.getField("status.hp") || 0);
        document.getElementById("hp").textContent = hp;
        document.getElementById("bar").style.width = Math.max(0, Math.min(100, hp)) + "%";
      }
      render();
      window.addEventListener(A.events.FIELD_UPDATED, e => {
        if (e.detail.workerId === "status") render();
      });
    })();
  </script>
</body>
</html>
```

---

## 完整范例：正文末尾"应用优化版"按钮

```html
<!-- 由输出模块 placement=assistant_end 把这段写进正文末尾。conditionMode=truthy + conditionField=has_optimization 控制是否出现。 -->
<div class="acu-act" style="margin-top:12px;padding-top:12px;border-top:1px solid #e6e9ef;display:flex;gap:8px;align-items:center">
  <button onclick="acuApplyOpt(this)" style="font:13px system-ui;padding:6px 14px;border:1px solid #cdd4df;background:#fff;border-radius:8px;cursor:pointer">应用优化版</button>
  <span style="font-size:12px;color:#7a8699">检测到 <b style="color:#1c2330">{{cliche_count}}</b> 句八股</span>
</div>
<script>
window.acuApplyOpt = window.acuApplyOpt || async function(btn){
  const mesId = btn.closest(".mes").getAttribute("mesid");
  const t = window.top.AcuStage.getField("rewrite_unit.optimized_text");
  if (!t) { btn.textContent = "无优化版"; return; }
  btn.disabled = true; btn.textContent = "应用中...";
  const ok = await window.top.AcuStage.message.set(mesId, t);
  btn.textContent = ok ? "已应用" : "失败";
};
</script>
```

---

## 完整范例：橱窗读表

```html
<!-- 读 Tier 2 数据库表 affinity，展示前 5 名好感 -->
<script>
(function(){
  const A = window.top.AcuStage;
  function refresh(){
    const rows = A.db.select("affinity").sort((a,b) => (b.score||0) - (a.score||0)).slice(0, 5);
    document.getElementById("list").innerHTML = rows.map(r =>
      `<li><span>${r.name}</span><b>${r.score}</b></li>`).join("");
  }
  refresh();
  window.addEventListener(A.events.FIELD_UPDATED, refresh);
})();
</script>
```

---

## 视觉风格

橱窗视觉默认走「优雅极简 + 功能性设计」：浅色背景、单一近黑强调、4/8 点间距、卡片+柔和阴影、三级排版。

详见 `get_schema_doc("ui-design")`。

---

## 持久数据库实时视图

`AcuStage.events.FIELD_UPDATED` 只表示单元字段已发布。持久数据库展示使用 `window.top.AcuData`：

```javascript
const D = window.top.AcuData;
const stop = await D.watchView('background_dashboard', {}, result => {
  render(result.data);
});
```

查询：

```javascript
await D.query({ from: 'bg_fixed_npcs', where: { field: 'location', op: 'eq', value: '旧港口' } });
await D.queryView('foreground_npcs', { location: '旧港口' });
```

提示词/世界书读取同一视图：

```text
{{acu_view::foreground_npcs::location=旧港口}}
```

单元当前字段宏：

```text
{{acu_field::unit_id.field}}
{{acu_unit::unit_id::format=yaml}}
{{acu_content::unit_id}}
```
