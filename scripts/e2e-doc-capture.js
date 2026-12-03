#!/usr/bin/env node
/**
 * MarkDownload - 文档型页面（虚拟滚动）抓取回归验收
 *
 * 为什么单独一个 harness：
 *   scripts/e2e-chrome.js 验的是「新闻文章页」这条路径。飞书/语雀/Notion 这类
 *   文档站是另一条路径，而且坏法完全不同——内容不是被 Readability 丢掉，
 *   而是抓取那一刻压根没挂进 DOM（虚拟滚动只渲染视口附近）。
 *   所以需要专门一个「只挂载一屏」的页面来做回归。
 *
 * 用法：
 *   node scripts/e2e-doc-capture.js                  # 正常跑（应该全过）
 *   node scripts/e2e-doc-capture.js --negative       # 负向对照：把抓取降级成静态
 *                                                    # outerHTML，应该复现截断并失败
 *
 * 产物：reports/e2e-doc-capture-latest.json
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const REPORTS = path.join(ROOT, 'reports');
const PROFILE = path.join(os.tmpdir(), `md-doc-e2e-profile-${Date.now()}`);

const argv = process.argv.slice(2);
const NEGATIVE = argv.includes('--negative');
const HEADED = argv.includes('--headed');

// ---------------------------------------------------------------------------
// 断言
// ---------------------------------------------------------------------------
const checks = [];
function record(name, passed, detail) {
  checks.push({ name, passed: !!passed, detail: detail === undefined ? '' : String(detail) });
  console.log(`  ${passed ? '✅' : '❌'} ${name}${detail ? ' — ' + String(detail).replace(/\s+/g, ' ').slice(0, 160) : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, { timeout = 20000, interval = 200 } = {}) {
  const start = Date.now();
  let lastErr;
  while (Date.now() - start < timeout) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e; }
    await sleep(interval);
  }
  throw lastErr || new Error('waitFor 超时');
}

// ---------------------------------------------------------------------------
// fixture：飞书文档风格 + 虚拟滚动
// ---------------------------------------------------------------------------
const BLOCK_COUNT = 30;
const BLOCK_H = 130;

function pad2(n) { return String(n).padStart(2, '0'); }

/** 生成 N 个块，其中穿插一个表格块和一个图片块 */
function buildBlocks() {
  const blocks = [];
  for (let i = 1; i <= BLOCK_COUNT; i++) {
    if (i === 12) {
      blocks.push(`<table><thead><tr><th>考点</th><th>权重</th></tr></thead>
        <tbody><tr><td>[T01] 考点一</td><td>0.30</td></tr><tr><td>[T02] 考点二</td><td>0.70</td></tr></tbody></table>`);
      continue;
    }
    if (i === 22) {
      blocks.push(`<p><img alt="示意图" src="/pixel.png"></p>`);
      continue;
    }
    blocks.push(`<p>[B${pad2(i)}] 第 ${i} 段正文。这一段刻意写长，模拟真实文档里一个段落该有的信息量，确保每一块单独看都是有效内容，而不是装饰性的边角料。</p>`);
  }
  return blocks;
}

const VIRTUALIZED_HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>test weight说明 - 飞书云文档</title>
<style>
  body { margin:0; font-family: -apple-system, sans-serif; }
  .lark-header { height:48px; background:#f5f6f7; display:flex; align-items:center; padding:0 16px; }
  .lark-sidebar { position:fixed; top:48px; left:0; bottom:0; width:200px; background:#fafafa; padding:12px; }
  .docx-editor { margin-left:200px; padding:16px; }
  #doc-scroll { height:520px; overflow:auto; border:1px solid #e5e6eb; position:relative; }
  #spacer { position:relative; }
  .blk { position:absolute; left:0; right:0; overflow:hidden; padding:0 12px; box-sizing:border-box; }
</style></head>
<body>
  <div class="lark-header"><span>飞书</span><nav class="nav"><a href="/wiki">知识库</a></nav></div>
  <aside class="lark-sidebar"><ul><li>目录一</li><li>目录二</li></ul></aside>
  <div class="docx-editor">
    <h1 class="docx-title">test weight说明</h1>
    <div id="doc-scroll"><div id="spacer"></div></div>
  </div>
  <script>
    const BLOCKS = ${JSON.stringify(buildBlocks())};
    const H = ${BLOCK_H};
    const scroller = document.getElementById('doc-scroll');
    const spacer = document.getElementById('spacer');
    spacer.style.height = (BLOCKS.length * H) + 'px';

    function render() {
      const top = scroller.scrollTop;
      const h = scroller.clientHeight;
      const start = Math.max(0, Math.floor(top / H) - 1);
      const end = Math.min(BLOCKS.length, Math.ceil((top + h) / H) + 1);
      spacer.innerHTML = '';
      for (let i = start; i < end; i++) {
        const d = document.createElement('div');
        d.className = 'blk';
        d.style.top = (i * H) + 'px';
        d.style.height = H + 'px';
        d.innerHTML = BLOCKS[i];
        spacer.appendChild(d);
      }
    }

    scroller.addEventListener('scroll', render);
    window.addEventListener('resize', render);
    render();
  </script>
</body></html>`;

/** 非虚拟滚动的普通文档页：用来确认「没有虚拟滚动时不要乱动」 */
const STATIC_DOC_HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>静态文档页 - 飞书云文档</title></head>
<body>
  <div class="lark-header"><span>飞书</span></div>
  <aside class="lark-sidebar"><ul><li>目录一</li></ul></aside>
  <div class="docx-editor">
    <h1>静态文档页</h1>
    ${buildBlocks().map((b) => `<div class="docx-block">${b}</div>`).join('\n    ')}
  </div>
</body></html>`;

function startServer() {
  return new Promise((resolve) => {
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const server = http.createServer((req, res) => {
      const url = req.url.split('?')[0];
      if (url === '/doc-virtualized') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(VIRTUALIZED_HTML);
      } else if (url === '/doc-static') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(STATIC_DOC_HTML);
      } else if (url === '/pixel.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(PNG);
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function runOne(ctx, { extId, sw, url, label, expectAllMarkers }) {
  const { context } = ctx;
  console.log(`\n--- ${label} ---`);

  const page = await context.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.bringToFront();
  // 让 fixture 的虚拟滚动先渲染出第一屏
  await sleep(300);

  const mountedBefore = await page.evaluate(() => {
    const s = document.getElementById('doc-scroll');
    return s ? s.querySelectorAll('.blk').length : -1;
  });

  const popupUrl = `chrome-extension://${extId}/popup/optimized-popup.html`;
  const opened = context.waitForEvent('page', { timeout: 8000 }).catch(() => null);
  await sw.evaluate(async (u) => { await chrome.tabs.create({ url: u, active: false }); }, popupUrl);
  const popup = (await opened) || context.pages().find((p) => p.url() === popupUrl);
  if (!popup) throw new Error('无法打开 popup');

  const ok = await waitFor(async () => popup.evaluate(() => {
    const el = document.getElementById('markdown-preview');
    return !!(el && el.classList.contains('show') && el.textContent.trim().length > 0);
  }), { timeout: 40000 }).catch(() => false);

  record(`${label}: popup 完成转换`, ok);
  if (!ok) { await popup.close(); await page.close(); return; }

  const markdownRaw = await popup.evaluate(() => (document.getElementById('markdown-preview') || {}).textContent || '');
  // Turndown 会把 [ ] | 之类转义成 \[ \] \|（防止被误认成链接/表格语法），
  // 断言前先还原，否则标记匹配不到。
  const markdown = markdownRaw.replace(/\\(.)/g, '$1');
  const statsText = await popup.evaluate(() => (document.getElementById('capture-stats') || {}).textContent || '');

  const present = [];
  const missing = [];
  for (let i = 1; i <= BLOCK_COUNT; i++) {
    if (i === 12 || i === 22) continue;
    const m = `[B${pad2(i)}]`;
    (markdown.includes(m) ? present : missing).push(m);
  }

  console.log(`  挂载块(首屏) ${mountedBefore} / 总块 ${BLOCK_COUNT}；抓到 ${present.length} 块`);
  console.log(`  诊断行: ${statsText || '(空)'}`);

  if (expectAllMarkers) {
    record(`${label}: 30 个块全部抓到`, missing.length === 0, missing.length ? '缺 ' + missing.join(',') : '');
    record(`${label}: 表格保留`, markdown.includes('[T01]') && markdown.includes('[T02]'));
    record(`${label}: 图片保留为 Markdown 图片`, /!\[[^\]]*\]\([^)]*pixel\.png[^)]*\)/.test(markdown));
    record(`${label}: 没有混入侧栏/导航`, !markdown.includes('目录一') && !markdown.includes('知识库'));
  } else {
    // 负向对照：必须复现截断，否则说明这个测试根本没测到东西
    record(`${label}: 复现了截断（负向对照应当失败）`, missing.length > 0, `缺 ${missing.length} 块`);
  }

  await popup.close();
  await page.close();
}

async function main() {
  if (NEGATIVE) {
    console.error('负向对照不再替换抓取函数。失败模式由 node e2e/run.js 的夹具验收。');
    process.exit(2);
  }
  fs.mkdirSync(REPORTS, { recursive: true });
  fs.mkdirSync(PROFILE, { recursive: true });

  const { launchExtensionContext, waitForExtensionServiceWorker } = require('./lib/chrome-runner');

  const extDir = path.join(ROOT, 'dist', 'chrome');
  if (!fs.existsSync(extDir)) {
    throw new Error(`未找到 ${path.relative(ROOT, extDir)}，请先运行: node scripts/deploy-chrome.js --no-launch`);
  }

  const server = await startServer();
  const port = server.address().port;
  console.log(`本地文档站: http://127.0.0.1:${port}/doc-virtualized`);

  const { context, browser } = await launchExtensionContext({
    extDir,
    profileDir: PROFILE,
    headless: !HEADED
  });
  console.log('浏览器:', browser.label);

  let exitCode = 0;
  try {
    const { sw, extensionId, error } = await waitForExtensionServiceWorker(context, 25000);
    if (!sw) throw new Error(error || 'Service Worker 未注册');
    record('扩展装载', true, `id=${extensionId}`);

    const ctx = { context, sw, extId: extensionId };

    await runOne(ctx, {
      extId: extensionId, sw,
      url: `http://127.0.0.1:${port}/doc-virtualized`,
      label: '虚拟滚动文档',
      expectAllMarkers: !NEGATIVE
    });

    if (!NEGATIVE) {
      await runOne(ctx, {
        extId: extensionId, sw,
        url: `http://127.0.0.1:${port}/doc-static`,
        label: '静态文档',
        expectAllMarkers: true
      });
    }
  } catch (e) {
    console.error('\n运行失败:', e && e.message);
    exitCode = 1;
  } finally {
    await context.close().catch(() => {});
    server.close();
  }

  const passed = checks.filter((c) => c.passed).length;
  const total = checks.length;
  const allPass = passed === total;
  if (!allPass) exitCode = 1;

  console.log(`\n文档抓取验收${NEGATIVE ? '（负向对照）' : ''}: ${allPass ? 'PASS' : 'FAIL'}  (${passed}/${total} 通过)`);

  fs.writeFileSync(
    path.join(REPORTS, 'e2e-doc-capture-latest.json'),
    JSON.stringify({ at: new Date().toISOString(), negative: NEGATIVE, passed, total, checks }, null, 2),
    'utf8'
  );

  process.exit(exitCode);
}

main();
