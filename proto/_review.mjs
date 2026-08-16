// 视觉复审脚本：起原型服务 → chromium 截三态 + 量几何。用完即删。
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium } from 'playwright-core';

const EXE = 'C:\\Users\\Administrator\\AppData\\Local\\ms-playwright\\chromium-1228\\chrome-win64\\chrome.exe';
const URL = 'http://localhost:8849/异步助手-project/proto/面板原型-dist.html';
const OUT = 'd:\\tmp\\acu-review';

const server = spawn(process.execPath, ['proto/server.mjs'], { stdio: 'ignore' });
await sleep(900);

const browser = await chromium.launch({ executablePath: EXE });
const page = await browser.newPage({ viewport: { width: 1120, height: 760 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push(m.text()); });

await page.goto(URL, { waitUntil: 'networkidle' });
await page.waitForSelector('#acu_anticliche_agent-frame', { timeout: 8000 });
await sleep(400);

// 注入 AcuStage 造数据，让橱窗有内容
await page.evaluate(() => {
  const a = window.top.AcuStage || window.AcuStage;
  if (a && a.publish) {
    a.publish('unit_bagu', { 套话句数: 7, 优化正文: '（去八股后的正文示例）', 命中关键词: '不禁,仿佛,这一刻' }, 'done');
    a.publish('unit_mood', { 情绪: '紧张', 强度: 0.8 }, 'done');
  }
});
await sleep(500);

const frame = page.locator('#acu_anticliche_agent-frame');
await frame.screenshot({ path: `${OUT}\\01-橱窗.png` });

// 几何量取
const geo = await page.evaluate(() => {
  const q = s => document.querySelector(s);
  const r = el => el ? el.getBoundingClientRect() : null;
  const pick = b => b ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } : null;
  return {
    topbar: pick(r(q('.topbar'))),
    frame: pick(r(q('#acu_anticliche_agent-frame'))),
    scActions: pick(r(q('.sc-actions'))),
    canvas: pick(r(q('.sc-canvas'))),
  };
});

// 橱窗(默认落地) + 左侧常驻 rail：截一张看 rail 在橱窗页也在
await frame.screenshot({ path: `${OUT}\\01b-橱窗带rail.png` });

// 直接点 rail 上的「副API配置」图标 → 一键直达高级页（不经过任何"进入高级"步骤）
await page.click('.nav-item[data-tab="api"]');
await sleep(500);
await frame.screenshot({ path: `${OUT}\\03-高级-收起rail.png` });
// 点展开钮 → rail 铺出文字
await page.click('.side-toggle');
await sleep(500);
await frame.screenshot({ path: `${OUT}\\04-高级-展开.png` });

await browser.close();
server.kill();
console.log('GEO=' + JSON.stringify(geo));
console.log('ERRORS=' + JSON.stringify(errors));
console.log('DONE');
