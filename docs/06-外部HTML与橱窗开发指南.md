# 06. 外部 HTML、橱窗与前端交互开发指南

如果你希望为你的方案制作**悬浮状态栏**、**NPC 关系图谱**、**背包仓库面板**，或者在正文中放置**交互式重 roll / 判定按钮**，可以通过编写外部 HTML 轻松对接异步助手的数据层。

---

## 一、全局数据接口速查

在运行环境中，挂载在顶层窗口的 `window.top` 提供了两大核心前端 API：

```text
┌────────────────────────────────────────────────────────────────────────┐
│ window.top.AcuData                                                     │
│ 专用于操作【内部持久化数据库】（查表、查视图、实时监听变动、前端反向写补丁） │
├────────────────────────────────────────────────────────────────────────┤
│ window.top.AcuStage                                                    │
│ 专用于操作【当轮内存临时数据】（读取单元最新产出、监听当轮字段广播）         │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 二、`window.top.AcuData` —— 数据库与视图接口

### 1. 实时监听数据视图变动：`AcuData.watchView`（推荐）
这是橱窗开发中最优雅的 API。你只需指定视图 ID 和渲染回调函数，**当后台副 API 产生任何数据变动时，页面会自动重新渲染**。

```javascript
// 获取顶层 AcuData 对象
const AcuData = window.top.AcuData || window.AcuData;

if (AcuData && typeof AcuData.watchView === 'function') {
  await AcuData.ready();
  // 订阅 named view，返回一个取消监听的 unwatch 函数
  const unwatch = await AcuData.watchView('active_npc_summary', (viewResult) => {
    console.log('收到最新视图数据:', viewResult.data);
    
    // viewResult.data 是解析好的数组/对象列表
    const container = document.getElementById('npc-list');
    container.innerHTML = viewResult.data.map(npc => `
      <div class="npc-card">
        <h3>${npc['姓名']} <span class="badge">${npc['好感']}</span></h3>
        <p>地点：${npc['地点']} | 状态：${npc['状态']}</p>
      </div>
    `).join('');
  });
}
```

查询和监听都是异步的，先 `await AcuData.ready()`。`watchView` 的第一个参数是视图 ID；若视图用了中文 `fieldAliases`，回调里的对象键就是别名。

### 2. 直接查询数据库表：`AcuData.query`
如果你想在前端自定义复杂的过滤和排序，可以直接查表。`where` 用 `{ field, op, value }`，不要写 `$gt`：

```javascript
const AcuData = window.top.AcuData;
await AcuData.ready();

const results = await AcuData.query({
  from: 'npc_states',
  where: { field: 'favorability', op: 'gt', value: 50 },
  orderBy: [{ field: 'favorability', direction: 'desc' }],
  limit: 10
});

console.log('查询结果:', results.rows);
```

### 3. 前端反向修改数据库：`AcuData.applyPatches`
橱窗写库走的是**按表写行**，不是副 API 那种 `/npc/名字/字段` 补丁。

```javascript
await AcuData.applyPatches([
  { op: 'write', table: 'npc_states', primaryKey: '苏沐雪', values: { favorability: 80 } },
  { op: 'delete', table: 'npc_states', primaryKey: '路人甲' }
]);

// 等价快捷方法
await AcuData.writeRow('npc_states', '苏沐雪', { favorability: 80 });
await AcuData.deleteRow('npc_states', '路人甲');
```

`write` 按主键整行合并字段，不会对单个数字做 `delta`。跨域 Pages 页面不能直接碰 `window.top.AcuData`，要经橱窗壳的 `postMessage` 转发（见下一节）。

---

## 二点五、跨域橱窗（GitHub Pages）必须走壳子

方案里的 `showcaseHtml` 跑在与酒馆同源的 `srcdoc` iframe 里，可以直接用 `window.top.AcuData`。

如果实际页面发布在 GitHub Pages（例如 world-view），那是**跨域**的，读不到 `top.AcuData`。正确做法：

1. `showcaseHtml` 只放一层壳，用 `postMessage` 代理 `queryView` / `watchView` / `applyPatches`；
2. 壳再 iframe 打开 Pages 地址（可加 `?acuBridge=1`）；
3. 子页改 `parent.WE_WORLD_DATA`，数据更新用 `we-world-refresh` 就地重绘，不要整页换地址。

切页保活后，浏览器可能继续用旧的子页缓存。改完前端要硬刷新，或给 iframe 地址加版本参数。橱窗右上角「编辑 / 刷新 / 恢复默认」默认收在 **⋯** 里。

---

## 三、`window.top.AcuStage` —— 当轮内存数据接口

如果你需要在正文嵌入的小按钮或临时组件中，读取本轮单元刚生成的推演分析或临时字段：

### 1. 读取本轮单元字段：`AcuStage.getField`
```javascript
const AcuStage = window.top.AcuStage;

// 获取 world_updater 单元本轮产出的 update_analysis 字段
const analysisText = AcuStage.getField('world_updater', 'update_analysis');
console.log('本轮推演分析:', analysisText);

// 也支持获取嵌套路径
const firstPatch = AcuStage.getField('world_updater', 'patches.0');
```

### 2. 监听当轮字段更新事件：`acu-stage:field-updated`
```javascript
window.top.addEventListener('acu-stage:field-updated', (event) => {
  const { unitId, fields } = event.detail;
  console.log(`单元 [${unitId}] 刚完成运行，最新产出为:`, fields);
});
```

---

## 四、完整的悬浮橱窗 HTML 单页模板

你可以直接将以下 HTML 代码填入方案的 `showcaseHtml` 字段中，它将作为一个漂亮的响应式悬浮面板展示在酒馆界面右侧：

```html
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <style>
    :root {
      --bg-color: #1e1e24;
      --card-bg: #2a2a35;
      --accent-color: #6366f1;
      --text-main: #f3f4f6;
      --text-sub: #9ca3af;
    }
    body {
      margin: 0;
      padding: 12px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background-color: var(--bg-color);
      color: var(--text-main);
    }
    .header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 1px solid #3f3f46;
      padding-bottom: 8px;
      margin-bottom: 12px;
    }
    .title { font-size: 16px; font-weight: bold; }
    .npc-grid {
      display: grid;
      gap: 10px;
    }
    .npc-card {
      background: var(--card-bg);
      border-radius: 8px;
      padding: 10px;
      border-left: 4px solid var(--accent-color);
      box-shadow: 0 2px 4px rgba(0,0,0,0.2);
    }
    .npc-header {
      display: flex;
      justify-content: space-between;
      font-weight: 600;
      margin-bottom: 4px;
    }
    .npc-fav { color: #f43f5e; }
    .npc-meta {
      font-size: 12px;
      color: var(--text-sub);
    }
  </style>
</head>
<body>
  <div class="header">
    <div class="title">🌍 角色与世界状态</div>
    <span id="update-time" style="font-size:12px;color:var(--text-sub)">实时同步中</span>
  </div>

  <div id="npc-list" class="npc-grid">
    <div style="color:var(--text-sub);text-align:center;padding:20px;">等待数据载入...</div>
  </div>

  <script>
    (function init() {
      const AcuData = window.top.AcuData || window.AcuData;
      if (!AcuData || !AcuData.watchView) {
        document.getElementById('npc-list').innerHTML = '<div style="color:red">未检测到 AcuData 数据引擎</div>';
        return;
      }

      AcuData.ready().then(() => AcuData.watchView('active_npc_summary', (res) => {
        const list = Array.isArray(res.data) ? res.data : [];
        const container = document.getElementById('npc-list');
        
        if (list.length === 0) {
          container.innerHTML = '<div style="color:var(--text-sub);text-align:center;padding:20px;">暂无已登场角色</div>';
          return;
        }

        container.innerHTML = list.map(npc => `
          <div class="npc-card">
            <div class="npc-header">
              <span>${npc['姓名'] || '未知'}</span>
              <span class="npc-fav">❤️ ${npc['好感'] || 0}</span>
            </div>
            <div class="npc-meta">
              <span>📍 ${npc['地点'] || '未知'}</span> · 
              <span>${npc['状态'] || '正常'}</span>
            </div>
          </div>
        `).join('');

        document.getElementById('update-time').innerText = '已更新 ' + new Date().toLocaleTimeString();
      }));
    })();
  </script>
</body>
</html>
```
