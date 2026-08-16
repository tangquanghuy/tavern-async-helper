// schemes/templates.js —— 美化模板和 HTML 内容。
// 这些是方案样例用的 HTML 模板，可以被用户替换。
import { structuredCloneSafe } from '../core/utils.js';

// ============================================================================
// 审核/点评美化模板
// ============================================================================

// 「未竟之篇」素墨调（有问题）
const BEAUTIFY_SEAL_HTML =
  '<div class="acu-seal"><details><summary><span class="sigil">◇</span><span class="label">未竟之篇</span><span class="chev">›</span></summary><div class="body">$1</div></details></div>'
  + '<style>.acu-seal{margin:18px 0;font-family:"Noto Serif SC","Songti SC",Georgia,serif}'
  + '.acu-seal details>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:12px;padding:8px 4px;user-select:none;outline:none}'
  + '.acu-seal details>summary::-webkit-details-marker{display:none}'
  + '.acu-seal .sigil{font-size:16px;line-height:1;color:#c8c9cf;transition:transform .5s,color .4s}'
  + '.acu-seal .label{font-size:15px;letter-spacing:.25em;color:#c2c3c9;font-weight:500}'
  + '.acu-seal .chev{font-size:15px;line-height:1;color:#a8a9af;margin-left:6px;transition:transform .4s}'
  + '.acu-seal details>summary:hover .sigil,.acu-seal details>summary:hover .label,.acu-seal details>summary:hover .chev{color:#e8e9ed}'
  + '.acu-seal details[open] .sigil{transform:rotate(45deg);color:#e0e1e5}'
  + '.acu-seal details[open] .chev{transform:rotate(90deg)}'
  + '.acu-seal .body{margin:6px 0 0 6px;padding:12px 2px 2px 30px;font-size:15px;line-height:2;font-weight:400;color:#e8e9ed;border-left:1px solid #3c3c42}'
  + '</style>';

// 「预见」星点微光调（无问题）
const BEAUTIFY_OMEN_HTML =
  '<div class="acu-omen"><details><summary><span class="star">✦</span><span class="label">预见</span><span class="chev">›</span></summary><div class="body">$1</div></details></div>'
  + '<style>.acu-omen{margin:18px 0;font-family:"Noto Serif SC","Songti SC",Georgia,serif}'
  + '.acu-omen details>summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:12px;padding:8px 4px;user-select:none;outline:none}'
  + '.acu-omen details>summary::-webkit-details-marker{display:none}'
  + '.acu-omen .star{font-size:16px;line-height:1;color:#7fa6c4;text-shadow:0 0 8px rgba(127,166,196,.6);transition:transform .5s,color .4s}'
  + '.acu-omen .label{font-size:15px;letter-spacing:.25em;color:#a6bccf;font-weight:500}'
  + '.acu-omen .chev{font-size:15px;line-height:1;color:#7fa6c4;margin-left:6px;transition:transform .4s}'
  + '.acu-omen details>summary:hover .star,.acu-omen details>summary:hover .label,.acu-omen details>summary:hover .chev{color:#c6dcef}'
  + '.acu-omen details[open] .star{transform:scale(1.15);color:#acd0ea}'
  + '.acu-omen details[open] .chev{transform:rotate(90deg)}'
  + '.acu-omen .body{margin:6px 0 0;padding:8px 4px 4px 30px;font-size:14px;line-height:1.9;font-weight:400;color:#cfd3dc}'
  + '</style>';

// 历史「details 折叠版」替换串：用于自动升级旧配置
const LEGACY_SEAL_DETAILS_HTML =
  '<style>.acu-seal{margin:18px 0;font-family:"Noto Serif SC","Songti SC",Georgia,serif}'
  + '.acu-seal>summary{list-style:none;cursor:pointer;display:inline-flex;align-items:baseline;gap:12px;padding:6px 2px;user-select:none;outline:none;-webkit-tap-highlight-color:transparent}'
  + '.acu-seal>summary::-webkit-details-marker{display:none}'
  + '.acu-seal .sigil{font-size:12px;color:#a8a9af;transition:color .4s,transform .5s}'
  + '.acu-seal .label{font-size:13px;letter-spacing:.4em;color:#b6b7bd;font-weight:500;transition:color .4s;padding-left:.4em}'
  + '.acu-seal .more{font-size:10.5px;letter-spacing:.14em;color:#65666b;font-family:ui-sans-serif,sans-serif}'
  + '.acu-seal>summary:hover .sigil,.acu-seal>summary:hover .label{color:#e0e1e5}'
  + '.acu-seal[open] .sigil{transform:rotate(45deg);color:#d4d5d9}'
  + '.acu-seal[open] .more{opacity:0}'
  + '.acu-seal .body{margin:4px 0 0 6px;padding:12px 2px 2px 28px;font-size:14.5px;line-height:2;font-weight:300;color:#d4d5d9;border-left:1px solid #3c3c42;animation:acuSealRise .5s cubic-bezier(.2,.75,.2,1)}'
  + '@keyframes acuSealRise{from{opacity:0;transform:translateY(-5px)}to{opacity:1;transform:none}}</style>'
  + '<details class="acu-seal"><summary><span class="sigil">◇</span><span class="label">未竟之篇</span><span class="more">尚有未了之处</span></summary><div class="body">$1</div></details>';

const LEGACY_OMEN_DETAILS_HTML =
  '<style>.acu-omen{margin:18px 0;font-family:"Noto Serif SC","Songti SC",Georgia,serif}'
  + '.acu-omen>summary{list-style:none;cursor:pointer;display:inline-flex;align-items:center;gap:10px;padding:5px 2px;user-select:none;outline:none;-webkit-tap-highlight-color:transparent}'
  + '.acu-omen>summary::-webkit-details-marker{display:none}'
  + '.acu-omen .star{font-size:11px;color:#7fa6c4;transition:.5s;text-shadow:0 0 6px rgba(127,166,196,.5)}'
  + '.acu-omen .label{font-size:12.5px;letter-spacing:.4em;color:#8493a4;font-weight:500;transition:.4s;padding-left:.4em}'
  + '.acu-omen>summary:hover .star{color:#acd0ea;text-shadow:0 0 12px rgba(127,166,196,.8)}'
  + '.acu-omen>summary:hover .label{color:#a6bccf}'
  + '.acu-omen[open] .star{transform:rotate(72deg) scale(1.15)}'
  + '.acu-omen .body{margin:2px 0 0;padding:8px 4px 4px 26px;font-size:13px;line-height:1.9;font-weight:300;font-style:italic;color:#93959b;animation:acuOmenFade .55s ease}'
  + '@keyframes acuOmenFade{from{opacity:0}to{opacity:1}}</style>'
  + '<details class="acu-omen"><summary><span class="star">✦</span><span class="label">预见</span></summary><div class="body">$1</div></details>';

// ============================================================================
// NPC 设计字段默认值
// ============================================================================
const NPC_DESIGNER_DEFAULT_FIELDS = [
  { key: 'NPC类型', type: 'string', desc: '战斗或叙事。' },
  { key: '名称', type: 'string', desc: 'NPC 名称或临时代称。' },
  { key: '设计档次', type: 'string', desc: '杂兵、精英或首领。' },
  { key: '定位', type: 'string', desc: '战斗/叙事功能定位。' },
  { key: '能力', type: 'array', desc: '能力、特征或可用素材列表。' },
  { key: '战术', type: 'string', desc: '战斗 NPC 的战术倾向。' },
  { key: '身份', type: 'string', desc: '叙事 NPC 的身份。' },
  { key: '性格', type: 'string', desc: '叙事 NPC 的性格。' },
  { key: '外貌', type: 'string', desc: '叙事 NPC 的可辨识外貌。' },
  { key: '背景钩子', type: 'string', desc: '可供主 API 取用的背景钩子。' },
];

// ============================================================================
// 审核正文提示语
// ============================================================================
const REVIEW_BODY_TEXT = '以下是上一轮正文的后台审核意见。请在本轮写作时吸收修正方向，不要在正文复述本段，也不要提及审核过程。';
const PREFLIGHT_BODY_TEXT = '以下内容由副 API 在本轮主 API 创作前同步生成，仅作为写作前参考；不要在正文复述本段，也不要把它当成剧情已经发生。';

// ============================================================================
// 实时审核面板 HTML（使用 AcuStage 统一桥，不再使用专用 __acuLiveReviewGetState__）
// ============================================================================
const BEAUTIFY_LIVE_REVIEW_HTML = '```html\n' + `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  :root {
    color-scheme: dark;
    --acu-page-bg: transparent;
    --acu-text: #cfd3dc;
    --acu-muted: #7f90a2;
    --acu-line: rgba(127,166,196,.28);
    --acu-focus: rgba(127,166,196,.38);
  }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: var(--acu-page-bg); }
  body {
    padding: 18px;
    color: var(--acu-text);
    font-family: "Noto Serif SC", "Songti SC", Georgia, serif;
  }
  .acu-review-shell {
    margin: 18px 0;
    --acu-accent: #7fa6c4;
    --acu-icon: #7fa6c4;
    --acu-label: #a6bccf;
    --acu-strong: #c6dcef;
    --acu-state-bg: rgba(127,166,196,.12);
    --acu-state-text: #c6dcef;
  }
  .acu-review-shell[data-kind="issue"] {
    --acu-accent: #c8c9cf;
    --acu-icon: #c8c9cf;
    --acu-label: #c2c3c9;
    --acu-strong: #e0e1e5;
    --acu-line: rgba(200,201,207,.22);
    --acu-state-bg: rgba(200,201,207,.10);
    --acu-state-text: #e0e1e5;
  }
  .acu-review-shell[data-kind="failed"] {
    --acu-accent: #d7a2a0;
    --acu-icon: #d7a2a0;
    --acu-label: #d7b7b6;
    --acu-strong: #efd0cf;
    --acu-line: rgba(215,162,160,.22);
    --acu-state-bg: rgba(215,162,160,.10);
    --acu-state-text: #efd0cf;
  }
  .acu-review-toggle {
    width: 100%;
    border: 0;
    padding: 8px 4px;
    background: transparent;
    color: inherit;
    display: flex;
    align-items: center;
    gap: 12px;
    cursor: pointer;
    user-select: none;
    text-align: left;
    font: inherit;
  }
  .acu-review-toggle:focus-visible {
    outline: 1px solid var(--acu-focus);
    outline-offset: 4px;
  }
  .acu-review-icon {
    flex: 0 0 auto;
    font-size: 16px;
    line-height: 1;
    color: var(--acu-icon);
    text-shadow: 0 0 8px color-mix(in srgb, var(--acu-accent) 58%, transparent);
    transition: transform .35s ease, color .35s ease;
  }
  .acu-review-heading { min-width: 0; flex: 1 1 auto; }
  .acu-review-label { display: block; font-size: 15px; letter-spacing: .25em; color: var(--acu-label); font-weight: 500; }
  .acu-review-preview { display: block; margin-top: 4px; font-size: 12px; line-height: 1.6; color: var(--acu-muted); letter-spacing: .04em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .acu-review-state { flex: 0 0 auto; margin-left: auto; font-size: 11px; line-height: 1; padding: 4px 8px; border-radius: 999px; color: var(--acu-state-text); background: var(--acu-state-bg); border: 1px solid color-mix(in srgb, var(--acu-accent) 30%, transparent); }
  .acu-review-chev { flex: 0 0 auto; margin-left: 2px; font-size: 15px; line-height: 1; color: var(--acu-accent); transition: transform .35s ease, color .35s ease; }
  .acu-review-shell:hover .acu-review-icon, .acu-review-shell:hover .acu-review-label, .acu-review-shell:hover .acu-review-chev { color: var(--acu-strong); }
  .acu-review-shell.is-open .acu-review-icon { transform: scale(1.15); color: var(--acu-strong); }
  .acu-review-shell.is-open .acu-review-chev { transform: rotate(90deg); }
  .acu-review-panel { overflow: hidden; max-height: 0; opacity: 0; transition: max-height .35s ease, opacity .24s ease; }
  .acu-review-shell.is-open .acu-review-panel { opacity: 1; }
  .acu-review-body { margin: 6px 0 0; padding: 8px 4px 4px 30px; font-size: 14px; line-height: 1.9; font-weight: 400; color: var(--acu-text); white-space: pre-wrap; }
  .acu-review-phase { color: var(--acu-strong); }
  .acu-review-model { margin-top: 4px; color: var(--acu-muted); font-size: 12px; letter-spacing: .08em; }
  .acu-review-content { margin-top: 8px; padding-left: 2px; border-left: 1px solid var(--acu-line); color: var(--acu-text); }
</style>
</head>
<body data-review-id="$1" data-review-mode="$2">
  <div class="acu-review-shell" data-shell data-kind="live">
    <button class="acu-review-toggle" type="button" data-toggle aria-expanded="false">
      <span class="acu-review-icon" data-icon>✦</span>
      <span class="acu-review-heading">
        <span class="acu-review-label" data-label>后台单元</span>
        <span class="acu-review-preview" data-preview>点击展开查看后台状态</span>
      </span>
      <span class="acu-review-state" data-state>等待中</span>
      <span class="acu-review-chev">›</span>
    </button>
    <div class="acu-review-panel" data-panel>
      <div class="acu-review-body">
        <div class="acu-review-phase" data-phase>等待后台单元</div>
        <div class="acu-review-model" data-model></div>
        <div class="acu-review-content" data-content>正在准备后台单元…</div>
      </div>
    </div>
  </div>
  <textarea hidden data-fallback-content>$3</textarea>
  <script>
    (function () {
      const reviewId = document.body.getAttribute('data-review-id') || '';
      const fallbackMode = document.body.getAttribute('data-review-mode') || 'live';
      const shell = document.querySelector('[data-shell]');
      const toggleEl = document.querySelector('[data-toggle]');
      const panelEl = document.querySelector('[data-panel]');
      const iconEl = document.querySelector('[data-icon]');
      const labelEl = document.querySelector('[data-label]');
      const stateEl = document.querySelector('[data-state]');
      const previewEl = document.querySelector('[data-preview]');
      const phaseEl = document.querySelector('[data-phase]');
      const modelEl = document.querySelector('[data-model]');
      const contentEl = document.querySelector('[data-content]');
      const fallbackContentEl = document.querySelector('[data-fallback-content]');
      let isOpen = false;
      let lastKey = '';

      function getApi() {
        try { return (window.parent && window.parent.AcuStage) || (window.top && window.top.AcuStage) || null; } catch (_) { return null; }
      }

      function getFallbackState() {
        const fallbackText = String(fallbackContentEl && fallbackContentEl.value || '').trim();
        if (fallbackMode === 'issue') return { mode: 'issue', state: '有意见', phase: '尚有未了之处', model: '', content: fallbackText || '本轮正文存在可优化之处。' };
        if (fallbackMode === 'note') return { mode: 'note', state: '通过', phase: '本轮正文未见明显问题', model: '', content: fallbackText || '本轮正文未见明显刻板或重复套路。' };
        if (fallbackMode === 'failed') return { mode: 'failed', state: '失败', phase: '后台单元失败', model: '', content: fallbackText || '后台单元流程未成功完成。' };
        return { mode: 'live', state: '等待中', phase: '等待后台单元', model: '', content: fallbackText || '正在准备后台单元…' };
      }

      function getMergedState() {
        const fallback = getFallbackState();
        const api = getApi();
        // 使用统一 AcuStage 桥读取状态（不再使用 __acuLiveReviewGetState__）
        const state = api && reviewId ? api.get(reviewId) : null;
        if (!state || !state.fields) return fallback;
        const f = state.fields;
        return {
          mode: f.mode || fallback.mode,
          state: f.state || fallback.state,
          phase: f.phase || fallback.phase,
          model: f.model !== undefined ? f.model : fallback.model,
          content: f.content !== undefined ? f.content : fallback.content,
        };
      }

      function summarizeText(text, emptyText) {
        const normalized = String(text || '').replace(/\\s+/g, ' ').trim();
        if (!normalized) return emptyText;
        return normalized.length > 54 ? normalized.slice(0, 54) + '…' : normalized;
      }

      function buildViewModel(state) {
        const kind = state.mode === 'failed' ? 'failed' : 'live';
        const text = String(state.content || '').trim();
        return {
          kind: kind, icon: '✦', label: '后台单元',
          badge: state.state || '运行中',
          preview: summarizeText(text || state.phase, '点击展开查看后台单元状态'),
          phase: state.phase || '等待后台单元',
          model: state.model ? ('模型：' + state.model) : '',
          content: text || '正在准备后台单元…'
        };
      }

      function syncPanelHeight() { if (panelEl) panelEl.style.maxHeight = isOpen ? (panelEl.scrollHeight + 12) + 'px' : '0px'; }
      function setOpen(nextOpen) { isOpen = !!nextOpen; if (shell) shell.classList.toggle('is-open', isOpen); if (toggleEl) toggleEl.setAttribute('aria-expanded', String(isOpen)); syncPanelHeight(); }

      function render() {
        const state = getMergedState();
        const view = buildViewModel(state);
        const key = JSON.stringify(view);
        if (key === lastKey) return;
        lastKey = key;
        if (shell) shell.setAttribute('data-kind', view.kind);
        if (iconEl) iconEl.textContent = view.icon;
        if (labelEl) labelEl.textContent = view.label;
        if (stateEl) stateEl.textContent = view.badge;
        if (previewEl) previewEl.textContent = view.preview;
        if (phaseEl) phaseEl.textContent = view.phase;
        if (modelEl) modelEl.textContent = view.model;
        if (contentEl) contentEl.textContent = view.content;
        syncPanelHeight();
      }

      if (toggleEl) toggleEl.addEventListener('click', function () { setOpen(!isOpen); });
      window.addEventListener('resize', syncPanelHeight);
      setOpen(false);
      render();
      try {
        const api = getApi();
        const evt = api && api.events && api.events.FIELD_UPDATED;
        if (evt) {
          window.parent && window.parent.addEventListener && window.parent.addEventListener(evt, render);
          window.top && window.top.addEventListener && window.top.addEventListener(evt, render);
        }
      } catch (_) {}
      setInterval(render, 180);
    })();
  <\/script>
</body>
</html>` + '\n```';

// ============================================================================
// AcuStage 面板 HTML
// ============================================================================
const BEAUTIFY_ACU_STAGE_HTML = '```html\n' + `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: transparent; }
  body { padding: 14px 18px; color: #cfd3dc; font-family: "Noto Serif SC", "Songti SC", Georgia, serif; }
  .stage { border-left: 1px solid rgba(127,166,196,.32); padding: 8px 0 8px 16px; margin: 12px 0; }
  .head { display: flex; align-items: center; gap: 10px; color: #a6bccf; letter-spacing: .16em; font-size: 13px; }
  .dot { width: 7px; height: 7px; border-radius: 999px; background: #7fa6c4; box-shadow: 0 0 10px rgba(127,166,196,.65); }
  .status { margin-left: auto; font-size: 11px; letter-spacing: 0; color: #7f90a2; }
  .body { margin-top: 8px; display: grid; gap: 6px; font-size: 13px; line-height: 1.75; white-space: pre-wrap; }
  .row { display: grid; grid-template-columns: minmax(72px, max-content) 1fr; gap: 10px; }
  .key { color: #7f90a2; }
  .val { color: #d7dbe2; overflow-wrap: anywhere; }
  .empty { color: #7f90a2; font-style: italic; }
</style>
</head>
<body data-panel-id="$1" data-subscribe="$2">
  <div class="stage">
    <div class="head"><span class="dot"></span><span data-title>后台字段</span><span class="status" data-status>等待中</span></div>
    <div class="body" data-body><div class="empty">等待后台助手产出字段…</div></div>
  </div>
  <script>
    (function () {
      const panelId = document.body.getAttribute('data-panel-id') || '';
      const subscribe = String(document.body.getAttribute('data-subscribe') || '').split(',').map(s => s.trim()).filter(Boolean);
      const body = document.querySelector('[data-body]');
      const statusEl = document.querySelector('[data-status]');
      const titleEl = document.querySelector('[data-title]');
      function esc(text) { return String(text == null ? '' : text).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch])); }
      function getStage() { try { return (window.parent && window.parent.AcuStage) || (window.top && window.top.AcuStage) || null; } catch (_) { return null; } }
      function render() {
        const api = getStage();
        const rows = [];
        let latestStatus = '';
        if (api) {
          const paths = subscribe.length ? subscribe : api.list().flatMap(id => {
            const state = api.get(id) || {};
            return Object.keys(state.fields || {}).map(k => id + '.' + k);
          });
          paths.forEach(path => {
            const value = api.getField(path);
            if (value === undefined) return;
            const workerId = path.split('.')[0];
            const state = api.get(workerId);
            latestStatus = state && state.status || latestStatus;
            rows.push('<div class="row"><div class="key">' + esc(path) + '</div><div class="val">' + esc(typeof value === 'object' ? JSON.stringify(value, null, 2) : value) + '</div></div>');
          });
        }
        if (titleEl) titleEl.textContent = panelId ? ('后台字段 · ' + panelId) : '后台字段';
        if (statusEl) statusEl.textContent = latestStatus || (rows.length ? 'done' : 'waiting');
        if (body) body.innerHTML = rows.length ? rows.join('') : '<div class="empty">暂无可显示字段，或历史数据已清理。</div>';
      }
      render();
      try {
        const api = getStage();
        const evt = api && api.events && api.events.FIELD_UPDATED;
        if (evt) { window.parent && window.parent.addEventListener && window.parent.addEventListener(evt, render); window.top && window.top.addEventListener && window.top.addEventListener(evt, render); }
      } catch (_) {}
      setInterval(render, 800);
    })();
  <\/script>
</body>
</html>` + '\n```';

// ============================================================================
// 默认橱窗 HTML
// ============================================================================
const DEFAULT_SHOWCASE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
  :root{--bg:#f6f7f9;--surface:#fff;--line:#eceef1;--ink:#1d1f24;--sub:#8a9099;--accent:#6366f1;--accent-soft:#eef0fe;}
  *{box-sizing:border-box}
  html,body{margin:0;height:100%}
  body{background:var(--bg);color:var(--ink);font-family:ui-sans-serif,system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
    padding:28px 32px;line-height:1.5;-webkit-font-smoothing:antialiased}
  .head{display:flex;align-items:center;gap:12px;margin:0 0 22px}
  .head .title{font-size:18px;font-weight:680;letter-spacing:-.01em}
  .dot{width:8px;height:8px;border-radius:50%;background:#22c55e;box-shadow:0 0 0 4px rgba(34,197,94,.14)}
  .dot.idle{background:#cbd2da;box-shadow:0 0 0 4px rgba(203,210,218,.18)}
  .head .meta{margin-left:auto;font-size:12px;color:var(--sub)}
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:12px;margin:0 0 24px}
  .stat{background:var(--surface);border:1px solid var(--line);border-radius:14px;padding:16px 18px}
  .stat .v{font-size:26px;font-weight:720;letter-spacing:-.02em}
  .stat .l{font-size:12px;color:var(--sub);margin-top:2px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:14px}
  .unit{background:var(--surface);border:1px solid var(--line);border-radius:16px;padding:18px 20px;box-shadow:0 1px 2px rgba(16,17,20,.04)}
  .unit .uh{display:flex;align-items:center;gap:8px;margin:0 0 14px}
  .unit .uname{font-size:14px;font-weight:640}
  .unit .ust{margin-left:auto;font-size:11px;color:var(--accent);background:var(--accent-soft);padding:3px 9px;border-radius:999px;font-weight:600}
  .field{display:grid;grid-template-columns:minmax(64px,38%) 1fr;gap:12px;padding:7px 0;border-top:1px solid var(--line)}
  .field:first-of-type{border-top:0}
  .field .k{font-size:12.5px;color:var(--sub)}
  .field .vv{font-size:13px;overflow-wrap:anywhere;white-space:pre-wrap}
  .empty{background:var(--surface);border:1px dashed #d7dbe1;border-radius:16px;padding:48px 24px;text-align:center;color:var(--sub)}
  .empty .e1{font-size:15px;font-weight:600;color:#525a63;margin-bottom:6px}
  .empty .e2{font-size:13px}
</style></head>
<body>
  <div class="head"><span class="dot idle" data-dot></span><span class="title" data-title>后台总览</span><span class="meta" data-meta>等待后台数据</span></div>
  <div class="stats" data-stats></div>
  <div data-root></div>
<script>(function(){
  function esc(t){return String(t==null?"":t).replace(/[&<>"]/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;"}[c];});}
  function api(){try{return (window.top&&window.top.AcuStage)||(window.parent&&window.parent.AcuStage)||null;}catch(e){return null;}}
  function val(v){return typeof v==="object"?JSON.stringify(v,null,2):(typeof v==="boolean"?(v?"是":"否"):v);}
  function render(){
    var a=api();var root=document.querySelector("[data-root]");var statsEl=document.querySelector("[data-stats]");
    var dot=document.querySelector("[data-dot]");var meta=document.querySelector("[data-meta]");
    var ids=a?a.list():[];
    var fieldCount=0;ids.forEach(function(id){var st=a.get(id)||{};fieldCount+=Object.keys(st.fields||{}).length;});
    var live=ids.length>0;
    if(dot)dot.className="dot"+(live?"":" idle");
    if(meta)meta.textContent=live?("实时 · "+new Date().toLocaleTimeString()):"等待后台数据";
    if(statsEl)statsEl.innerHTML=live?(
      '<div class="stat"><div class="v">'+ids.length+'</div><div class="l">活跃单元</div></div>'+
      '<div class="stat"><div class="v">'+fieldCount+'</div><div class="l">字段总数</div></div>'
    ):"";
    if(!ids.length){root.innerHTML='<div class="empty"><div class="e1">还没有后台数据</div><div class="e2">后台单元运行后，产出的字段会自动出现在这里。</div></div>';return;}
    root.innerHTML='<div class="grid">'+ids.map(function(id){
      var st=a.get(id)||{};var f=st.fields||{};
      var rows=Object.keys(f).map(function(k){return '<div class="field"><div class="k">'+esc(k)+'</div><div class="vv">'+esc(val(f[k]))+'</div></div>';}).join("");
      return '<div class="unit"><div class="uh"><span class="uname">'+esc(id)+'</span><span class="ust">'+esc(st.status||"done")+'</span></div>'+(rows||'<div class="field"><div class="vv">（无字段）</div></div>')+'</div>';
    }).join("")+'</div>';
  }
  render();
  try{var a=api();var evt=a&&a.events&&a.events.FIELD_UPDATED;if(evt){window.top&&window.top.addEventListener&&window.top.addEventListener(evt,render);window.parent&&window.parent.addEventListener&&window.parent.addEventListener(evt,render);}}catch(e){}
  setInterval(render,800);
})();<\/script>
</body></html>`;

export {
  BEAUTIFY_SEAL_HTML,
  BEAUTIFY_OMEN_HTML,
  BEAUTIFY_LIVE_REVIEW_HTML,
  BEAUTIFY_ACU_STAGE_HTML,
  LEGACY_SEAL_DETAILS_HTML,
  LEGACY_OMEN_DETAILS_HTML,
  NPC_DESIGNER_DEFAULT_FIELDS,
  REVIEW_BODY_TEXT,
  PREFLIGHT_BODY_TEXT,
  DEFAULT_SHOWCASE_HTML,
};
