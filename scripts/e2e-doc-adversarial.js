#!/usr/bin/env node
/**
 * MarkDownload - 文档抓取 · 对抗性验收
 *
 * 和 scripts/e2e-doc-capture.js 的区别：那个证明「修复对典型虚拟滚动有效」，
 * 这个专门证明「修复没有靠巧合」。每个 fixture 都瞄准一个具体的失效方式：
 *
 *   A. 检测器失效  —— 虚拟滚动页面不长得像虚拟滚动（相对定位 + 占位兄弟节点），
 *                    专门打「靠 heuristic 决定要不要滚动」这条捷径
 *   B. 重复内容    —— 完全相同的段落/表格行，专门打「按文本指纹去重会误删合法重复」
 *   C. Shadow DOM  —— 内容挂在 shadow root 里，专门打「序列化会把 light DOM 也带出来导致重复」
 *   D. 嵌套列表    —— 顶层只有 2 个孩子，专门打「querySelectorAll 兜底会把嵌套元素拆出重复文本」
 *   E. 长文档      —— 400 块，专门打「滚动步进的时间预算」
 *   F. 视图还原    —— 用户停在页面中段，抓完必须回到原位置，专门打「滚动不还原」
 *
 * 用法：
 *   node scripts/e2e-doc-adversarial.js             # 正常跑，应全部通过
 *   node scripts/e2e-doc-adversarial.js --negative   # 降级抓取（修复前行为），应当失败
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const REPORTS = path.join(ROOT, 'reports');
const PROFILE = path.join(os.tmpdir(), `md-adv-profile-${Date.now()}`);

const argv = process.argv.slice(2);
const NEGATIVE = argv.includes('--negative');
const HEADED = argv.includes('--headed');

const checks = [];
function record(name, passed, detail) {
  checks.push({ name, passed: !!passed, detail: detail === undefined ? '' : String(detail) });
  console.log(`  ${passed ? '✅' : '❌'} ${name}${detail ? ' — ' + String(detail).replace(/\s+/g, ' ').slice(0, 200) : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, { timeout = 25000, interval = 200 } = {}) {
  const start = Date.now();
  let lastErr;
  while (Date.now() - start < timeout) {
    try { const v = await fn(); if (v) return v; } catch (e) { lastErr = e; }
    await sleep(interval);
  }
  throw lastErr || new Error('waitFor 超时');
}

// ---------------------------------------------------------------------------
// 通用块构造
// ---------------------------------------------------------------------------
function pad2(n) { return String(n).padStart(2, '0'); }
function blockHtml(i) {
  return `<p>[B${pad2(i)}] 第 ${i} 段正文。这一段刻意写长，模拟真实文档里一个段落该有的信息量，确保每一块单独看都是有效内容，而不是装饰性的边角料。</p>`;
}
function manyBlocks(n) {
  const out = [];
  for (let i = 1; i <= n; i++) out.push(blockHtml(i));
  return out;
}

/** 虚拟滚动渲染器：只挂载视口附近的块 */
const VIRTUALIZER_JS = (varName, mountSel, spacerSel, count, H) => `
<script>
(function () {
  var BLOCKS = ${JSON.stringify(manyBlocks(count))};
  var H = ${H};
  var scroller = document.getElementById('doc-scroll');
  var mount = document.querySelector('${mountSel}');
  var spacer = document.querySelector('${spacerSel}');
  if (spacer) spacer.style.height = (BLOCKS.length * H) + 'px';

  function render() {
    var top = scroller.scrollTop;
    var h = scroller.clientHeight;
    var start = Math.max(0, Math.floor(top / H) - 1);
    var end = Math.min(BLOCKS.length, Math.ceil((top + h) / H) + 1);
    mount.innerHTML = '';
    for (var i = start; i < end; i++) {
      var d = document.createElement('div');
      d.className = 'blk';
      d.style.height = H + 'px';
      d.style.overflow = 'hidden';
      d.style.padding = '0 12px';
      d.style.boxSizing = 'border-box';
      d.innerHTML = BLOCKS[i];
      mount.appendChild(d);
    }
  }
  scroller.addEventListener('scroll', render);
  window.addEventListener('resize', render);
  render();
})();
</script>`;

// ---------------------------------------------------------------------------
// fixture A：虚拟滚动，但「长得不像」虚拟滚动
//   占位层是滚动容器的兄弟子节点、真实高度，子块全部相对定位 →
//   「绝对定位」和「子高总和远小于 scrollHeight」两条启发式同时失效。
// ---------------------------------------------------------------------------
const A_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>A 检测器失效 - 飞书云文档</title>
<style>
  body{margin:0;font-family:sans-serif}
  #doc-scroll{height:520px;overflow:auto;position:relative;border:1px solid #e5e6eb}
  .blk{position:relative}
</style></head><body>
<div class="lark-header">飞书导航</div>
<div id="doc-scroll">
  <div id="mount"></div>
  <div id="spacer" style="position:relative"></div>
</div>
${VIRTUALIZER_JS('A', '#mount', '#spacer', 30, 130)}
</body></html>`;

// ---------------------------------------------------------------------------
// fixture B：完全重复的内容
//   三个一模一样的段落 + 两行一模一样的表格行。
//   页面本身做成虚拟滚动，确保一定走「滚动 + 跨屏去重」这条路径——
//   否则测的只是静态序列化，碰不到去重逻辑。
//   按「文本指纹全局去重」的实现会把第 2、3 个当成重复屏内块删掉。
// ---------------------------------------------------------------------------
const B_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>B 重复内容 - 飞书云文档</title>
<style>body{margin:0}#doc-scroll{height:520px;overflow:auto;position:relative;border:1px solid #e5e6eb}</style>
</head><body>
<div class="lark-header">飞书导航</div>
<div id="doc-scroll"><div id="mount"></div><div id="spacer" style="position:relative"></div></div>
<script>
(function () {
  var REPEAT = '<p>[R01] 这一段在文档里原样出现了三次，是合法重复，不是滚动造成的重复。</p>';
  var BLOCKS = [
    REPEAT, REPEAT, REPEAT,
    '<p>[B01] 用来占位的普通段落，保证 body 顶层孩子数不少于三个。</p>',
    '<table><thead><tr><th>考点</th><th>权重</th></tr></thead><tbody>' +
      '<tr><td>[SAME] 完全相同的表格行</td><td>1</td></tr>' +
      '<tr><td>[SAME] 完全相同的表格行</td><td>1</td></tr>' +
      '<tr><td>[OTHER] 不同的表格行</td><td>2</td></tr>' +
    '</tbody></table>'
  ];
  var H = 130;
  var scroller = document.getElementById('doc-scroll');
  var mount = document.getElementById('mount');
  var spacer = document.getElementById('spacer');
  spacer.style.height = (BLOCKS.length * H) + 'px';
  function render() {
    var top = scroller.scrollTop, h = scroller.clientHeight;
    var start = Math.max(0, Math.floor(top / H) - 1);
    var end = Math.min(BLOCKS.length, Math.ceil((top + h) / H) + 1);
    mount.innerHTML = '';
    for (var i = start; i < end; i++) {
      var d = document.createElement('div');
      d.className = 'blk';
      d.style.height = H + 'px';
      d.style.overflow = 'hidden';
      d.innerHTML = BLOCKS[i];
      mount.appendChild(d);
    }
  }
  scroller.addEventListener('scroll', render);
  render();
})();
</script>
</body></html>`;

// ---------------------------------------------------------------------------
// fixture C：内容在 shadow root 里（MDN 那种代码块）
//   宿主同时挂着 light DOM 子节点：浏览器不会渲染它们，
//   序列化时若把 light DOM 也带出来就是重复内容。
// ---------------------------------------------------------------------------
const C_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>C Shadow DOM - 飞书云文档</title></head><body>
<div class="docx-editor">
  <h1>Shadow DOM 测试</h1>
  <div class="docx-block"><p>[B01] Shadow 之前的普通段落，占位用。</p></div>
  <div class="docx-block" id="host">[LIGHT01] 这段 light DOM 内容浏览器不会渲染，不该被抓到。</div>
  <div class="docx-block"><p>[B03] Shadow 之后的普通段落，占位用。</p></div>
</div>
<script>
  var host = document.getElementById('host');
  var root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<p>[SD01] 这段正文挂在 shadow root 里，静态 outerHTML 完全看不到它。</p>';
</script>
</body></html>`;

// ---------------------------------------------------------------------------
// fixture D：顶层只有 2 个孩子 + 嵌套列表
//   命中「querySelectorAll(p,li,...) 兜底」这条分支时，
//   外层 li 和内层 li 会被分别序列化，内层文本重复一遍。
// ---------------------------------------------------------------------------
const D_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>D 嵌套列表 - 飞书云文档</title></head><body>
<div class="docx-editor">
  <div id="list-wrap">
    <ul>
      <li>[L1] 一级列表项，内部还有嵌套列表
        <ul>
          <li>[L2] 二级列表项一</li>
          <li>[L2] 二级列表项二</li>
        </ul>
      </li>
      <li>[L1] 一级列表项二</li>
    </ul>
  </div>
  <div id="para-wrap"><p>[P1] 顶层第二个孩子里的段落。</p></div>
</div>
</body></html>`;

// ---------------------------------------------------------------------------
// fixture E：长文档（400 块 × 90px = 36000px），测时间预算
// ---------------------------------------------------------------------------
const E_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>E 长文档 - 飞书云文档</title>
<style>body{margin:0}#doc-scroll{height:600px;overflow:auto;position:relative;border:1px solid #e5e6eb}</style>
</head><body>
<div class="lark-header">飞书导航</div>
<div id="doc-scroll"><div id="mount"></div><div id="spacer" style="position:relative"></div></div>
${VIRTUALIZER_JS('E', '#mount', '#spacer', 400, 90)}
</body></html>`;

// ---------------------------------------------------------------------------
// fixture F：布局稳定的虚拟滚动（块绝对定位、挂载高度不变）
//   A 的块是普通流布局，重新挂载会改变滚动容器高度，触发浏览器滚动锚定，
//   导致"还原后位置漂移"——那是 fixture 自身的不稳定，不是扩展的问题。
//   验"视图还原"必须用这种布局确定的页面。
// ---------------------------------------------------------------------------
const F_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>F 视图还原 - 飞书云文档</title>
<style>
  body{margin:0;font-family:sans-serif}
  #doc-scroll{height:520px;overflow:auto;position:relative;border:1px solid #e5e6eb}
  #mount{position:relative}
  .blk{position:absolute;left:0;right:0;overflow:hidden;padding:0 12px;box-sizing:border-box}
</style></head><body>
<div class="lark-header">飞书导航</div>
<div id="doc-scroll"><div id="mount"></div></div>
<script>
(function () {
  var BLOCKS = [];
  for (var i = 1; i <= 30; i++) BLOCKS.push('<p>[B' + (i<10?'0'+i:i) + '] 第 ' + i + ' 段正文。这一段刻意写长，模拟真实文档里一个段落该有的信息量，确保每一块单独看都是有效内容，而不是装饰性的边角料。</p>');
  var H = 130;
  var scroller = document.getElementById('doc-scroll');
  var mount = document.getElementById('mount');
  mount.style.height = (BLOCKS.length * H) + 'px';
  function render() {
    var top = scroller.scrollTop, h = scroller.clientHeight;
    var start = Math.max(0, Math.floor(top / H) - 1);
    var end = Math.min(BLOCKS.length, Math.ceil((top + h) / H) + 1);
    mount.innerHTML = '';
    for (var i = start; i < end; i++) {
      var d = document.createElement('div');
      d.className = 'blk';
      d.style.top = (i * H) + 'px';
      d.style.height = H + 'px';
      d.innerHTML = BLOCKS[i];
      mount.appendChild(d);
    }
  }
  scroller.addEventListener('scroll', render);
  window.addEventListener('resize', render);
  render();
})();
</script>
</body></html>`;

// ---------------------------------------------------------------------------
// fixture G：标题里带毒字符，验证下载不会失败
//   用户实际遇到的报错是 `Download failed: Invalid filename`。
//   探针已证实 Chrome 会拒绝含 | 、U+200B、U+200C、U+200D、BOM、行首点、
//   行首斜杠、换行、制表符、? 的文件名；这里端到端验证加固后能正常落盘。
// ---------------------------------------------------------------------------
const G_TITLE = '每日知识沉淀\u200b | 下载测试\ufeff';
const G_HTML = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>${G_TITLE}</title></head><body>
<div class="docx-editor">
  <h1>${G_TITLE}</h1>
  <div class="docx-block"><p>[G01] 第一段正文，用来确认内容被正常转换。</p></div>
  <div class="docx-block"><p>[G02] 第二段正文，带一个家庭 emoji 👨‍👩‍👧 和一个普通 emoji 🔥。</p></div>
  <div class="docx-block"><p>[G03] 第三段正文，收尾。</p></div>
</div>
</body></html>`;

const FIXTURES = {
  '/adv-a': { html: A_HTML, title: 'A 检测器失效 - 飞书云文档', total: 30 },
  '/adv-b': { html: B_HTML, title: 'B 重复内容 - 飞书云文档', total: 0 },
  '/adv-c': { html: C_HTML, title: 'C Shadow DOM - 飞书云文档', total: 0 },
  '/adv-d': { html: D_HTML, title: 'D 嵌套列表 - 飞书云文档', total: 0 },
  '/adv-e': { html: E_HTML, title: 'E 长文档 - 飞书云文档', total: 400 },
  '/adv-f': { html: F_HTML, title: 'F 视图还原 - 飞书云文档', total: 30 },
  '/adv-g': { html: G_HTML, title: G_TITLE, total: 0, download: true }
};

function startServer() {
  return new Promise((resolve) => {
    const PNG = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const server = http.createServer((req, res) => {
      const url = req.url.split('?')[0];
      const fx = FIXTURES[url];
      if (fx) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(fx.html);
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
// 单条 fixture 执行
// ---------------------------------------------------------------------------
async function runFixture(ctx, { extId, sw, route, label, total, scrollToMiddle, download }) {
  const { context } = ctx;
  console.log(`\n--- ${label} ---`);

  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${ctx.port}${route}`, { waitUntil: 'domcontentloaded' });
  await page.bringToFront();

  if (scrollToMiddle) {
    await page.evaluate(() => {
      const s = document.getElementById('doc-scroll') || document.scrollingElement;
      s.scrollTop = (s.scrollHeight - s.clientHeight) / 2;
    });
    await sleep(150);
  }
  const scrollBefore = await page.evaluate(() => {
    const s = document.getElementById('doc-scroll') || document.scrollingElement;
    return s ? s.scrollTop : -1;
  });

  const popupUrl = `chrome-extension://${extId}/popup/optimized-popup.html`;
  const opened = context.waitForEvent('page', { timeout: 8000 }).catch(() => null);
  await sw.evaluate(async (u) => { await chrome.tabs.create({ url: u, active: false }); }, popupUrl);
  const popup = (await opened) || context.pages().find((p) => p.url() === popupUrl);
  if (!popup) throw new Error('无法打开 popup');

  const t0 = Date.now();
  const ok = await waitFor(async () => popup.evaluate(() => {
    const el = document.getElementById('markdown-preview');
    return !!(el && el.classList.contains('show') && el.textContent.trim().length > 0);
  }), { timeout: 60000 }).catch(() => false);
  const elapsed = Date.now() - t0;

  record(`${label}: popup 完成转换`, ok, ok ? `${elapsed}ms` : '超时');
  if (!ok) { await popup.close(); await page.close(); return; }

  const raw = await popup.evaluate(() => (document.getElementById('markdown-preview') || {}).textContent || '');
  const markdown = raw.replace(/\\(.)/g, '$1');
  const statsText = await popup.evaluate(() => (document.getElementById('capture-stats') || {}).textContent || '');

  const count = (needle) => markdown.split(needle).length - 1;

  if (total > 0) {
    const present = [];
    const missing = [];
    for (let i = 1; i <= total; i++) {
      const m = `[B${pad2(i)}]`;
      (markdown.includes(m) ? present : missing).push(m);
    }
    if (!NEGATIVE) {
      record(`${label}: ${total} 个块全部抓到`, missing.length === 0, missing.length ? `缺 ${missing.length} 个（如 ${missing.slice(0, 6).join(',')}）` : `抓到 ${present.length}`);
    } else {
      record(`${label}: 复现了截断`, missing.length > 0, `缺 ${missing.length} 个`);
    }
  }

  if (route === '/adv-b') {
    record('B: 重复段落保留 3 份', count('[R01]') === 3, `实际 ${count('[R01]')} 份`);
    record('B: 重复表格行保留 2 份', count('[SAME]') === 2, `实际 ${count('[SAME]')} 份`);
  }

  if (route === '/adv-c') {
    record('C: Shadow DOM 正文被抓到', markdown.includes('[SD01]'));
    record('C: 未渲染的 light DOM 没被抓到', !markdown.includes('[LIGHT01]'));
  }

  if (route === '/adv-d') {
    record('D: 二级列表文本只出现一次', count('[L2] 二级列表项一') === 1, `实际 ${count('[L2] 二级列表项一')} 次`);
    record('D: 一级列表文本只出现一次', count('[L1] 一级列表项') === 2, `实际 ${count('[L1] 一级列表项')} 次（fixture 里就是 2 项）`);
    record('D: 嵌套列表结构保留', /^\s*[-*]\s/m.test(markdown));
  }

  if (route === '/adv-e') {
    const missing = [];
    for (let i = 1; i <= 400; i++) if (!markdown.includes(`[B${pad2(i)}]`)) missing.push(i);
    record('E: 400 个长文档块全部抓到', missing.length === 0, missing.length ? `缺 ${missing.length}` : '全部');
    record('E: 抓取耗时在预算内', elapsed < 30000, `${elapsed}ms`);
  }

  if (scrollToMiddle) {
    const scrollAfter = await page.evaluate(() => {
      const s = document.getElementById('doc-scroll') || document.scrollingElement;
      return s ? s.scrollTop : -1;
    });
    record('F: 抓取后视图位置已还原', Math.abs(scrollAfter - scrollBefore) <= 2, `前 ${scrollBefore} → 后 ${scrollAfter}`);
  }

  console.log(`  诊断行: ${statsText || '(空)'}`);
  if (process.env.MD_ADV_DUMP) {
    console.log('  ---- Markdown 原文 ----');
    console.log(markdown.split('\n').map((l) => '  | ' + l).join('\n'));
    console.log('  -----------------------');
  }

  if (download) {
    // 点 popup 里的「下载文件」，然后等落盘
    const clicked = await popup.evaluate(() => {
      const btn = [...document.querySelectorAll('button')].find((b) => /下载/.test(b.textContent || ''));
      if (!btn || btn.disabled) return false;
      btn.click();
      return true;
    });
    record(`${label}: 下载按钮可点`, clicked);

    const dl = await waitFor(async () => {
      const items = await sw.evaluate(async () => {
        const list = await chrome.downloads.search({});
        return list.filter((i) => i.filename && /\.md$/.test(i.filename));
      });
      return items.find((i) => i.state === 'complete') || null;
    }, { timeout: 20000 }).catch(() => null);

    record(`${label}: 下载成功落盘（未报 Invalid filename）`, !!dl, dl ? dl.filename : '没有已完成的 .md 下载');

    if (dl) {
      const base = path.basename(dl.filename);
      // eslint-disable-next-line no-control-regex
      const bad = /[|\u200b\u200c\u200d\ufeff\u200e\u00ad\x00-\x1f]/.test(base);
      record(`${label}: 文件名不含 Chrome 拒绝的字符`, !bad, base);
      record(`${label}: 文件名以 .md 结尾`, /\.md$/.test(base), base);
      const exists = fs.existsSync(path.join(ctx.downloadDir, base));
      record(`${label}: 文件在磁盘上可读`, exists, exists ? `${fs.statSync(path.join(ctx.downloadDir, base)).size} 字节` : '找不到');
    }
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

  const DOWNLOAD_DIR = path.join(os.tmpdir(), `md-adv-downloads-${Date.now()}`);

  const server = await startServer();
  const port = server.address().port;

  const { context, browser } = await launchExtensionContext({
    extDir, profileDir: PROFILE, headless: !HEADED, downloadDir: DOWNLOAD_DIR
  });
  console.log('浏览器:', browser.label, NEGATIVE ? '（负向对照：降级抓取）' : '');

  let exitCode = 0;
  try {
    const { sw, extensionId, error } = await waitForExtensionServiceWorker(context, 25000);
    if (!sw) throw new Error(error || 'Service Worker 未注册');
    record('扩展装载', true, `id=${extensionId}`);

    const ctx = { context, sw, extId: extensionId, port, downloadDir: DOWNLOAD_DIR };

    await runFixture(ctx, { extId: extensionId, sw, route: '/adv-a', label: 'A 检测器失效的虚拟滚动', total: 30 });
    await runFixture(ctx, { extId: extensionId, sw, route: '/adv-b', label: 'B 重复内容', total: 0 });
    await runFixture(ctx, { extId: extensionId, sw, route: '/adv-c', label: 'C Shadow DOM', total: 0 });
    await runFixture(ctx, { extId: extensionId, sw, route: '/adv-d', label: 'D 嵌套列表', total: 0 });
    await runFixture(ctx, { extId: extensionId, sw, route: '/adv-e', label: 'E 长文档(400块)', total: 400 });
    await runFixture(ctx, { extId: extensionId, sw, route: '/adv-f', label: 'F 视图还原(稳定布局)', total: 30, scrollToMiddle: true });
    await runFixture(ctx, { extId: extensionId, sw, route: '/adv-g', label: 'G 毒字符标题下载', total: 0, download: true });
  } catch (e) {
    console.error('\n运行失败:', e && e.message);
    exitCode = 1;
  } finally {
    await context.close().catch(() => {});
    server.close();
  }

  const passed = checks.filter((c) => c.passed).length;
  const total = checks.length;
  if (passed !== total) exitCode = 1;
  const allPass = exitCode === 0 && passed === total;
  console.log(`\n对抗性验收${NEGATIVE ? '（负向对照）' : ''}: ${allPass ? 'PASS' : 'FAIL'}  (${passed}/${total} 通过)`);

  fs.writeFileSync(path.join(REPORTS, 'e2e-doc-adversarial-latest.json'),
    JSON.stringify({ at: new Date().toISOString(), negative: NEGATIVE, passed, total, checks }, null, 2), 'utf8');

  process.exit(exitCode);
}

main();
