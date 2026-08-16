// 冒烟测试：用无头浏览器加载 dist 产物原型，验证启动链 + 面板渲染 + 全页签切换零报错。
// 这是拆模块时抓「漏接引用（运行时才崩）」的主力网。需要 puppeteer/playwright 任一；
// 此环境用 Playwright MCP 手动驱动，本脚本作为 CI 留档（本机可 npm i -D playwright 后启用）。
//
// 用法（本机装了 playwright 时）：node proto/smoke.mjs
// 退出码非 0 表示有 console error 或页签渲染失败。

import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

let chromium;
try { ({ chromium } = await import('playwright')); }
catch { console.error('未安装 playwright，跳过冒烟测试（npm i -D playwright 后启用）'); process.exit(0); }

const server = spawn(process.execPath, ['proto/server.mjs'], { stdio: 'ignore' });
await sleep(800);

const errors = [];
let failed = false;
try {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto('http://localhost:8849/异步助手-project/proto/面板原型-dist.html', { waitUntil: 'networkidle' });
  await sleep(500);
  const res = await page.evaluate(() => {
    const frame = document.querySelector('#acu_anticliche_agent-frame');
    const tabs = Array.from(document.querySelectorAll('[data-tab]')).map(t => t.getAttribute('data-tab'));
    const tabResults = tabs.map(t => {
      try { document.querySelector(`[data-tab=${t}]`).click();
        return { tab: t, ok: !!document.querySelector(`.panel-sec[data-panel=${t}].active`) }; }
      catch (e) { return { tab: t, ok: false, err: String(e) }; }
    });
    return { frameRendered: !!frame, tabResults };
  });
  await browser.close();
  if (!res.frameRendered) { console.error('FAIL: 面板未渲染'); failed = true; }
  for (const r of res.tabResults) if (!r.ok) { console.error('FAIL tab:', r.tab, r.err || ''); failed = true; }
  if (errors.length) { console.error('FAIL: console errors:\n' + errors.join('\n')); failed = true; }
  if (!failed) console.log('SMOKE OK：面板渲染 + 全页签切换 + 零 console 报错');
} finally {
  server.kill();
}
process.exit(failed ? 1 : 0);
