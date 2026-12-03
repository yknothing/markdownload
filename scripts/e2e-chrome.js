#!/usr/bin/env node
/**
 * MarkDownload - Chrome 真实浏览器 E2E 验收
 *
 * 不是 jsdom 里跑 mock，而是真的把扩展装进本机 Chrome，走一遍用户真实路径：
 *   打开文章页 → 触发扩展 popup → 自动提取转换 → 预览 Markdown → 点"下载文件" → 落盘 .md → 校验内容
 *
 * 依赖：playwright-core（用本机已安装的 Google Chrome，不下载浏览器）
 * 用法：
 *   node scripts/e2e-chrome.js             # 无头
 *   node scripts/e2e-chrome.js --headed    # 有界面，方便看
 *   node scripts/e2e-chrome.js --keep      # 结束后不关浏览器
 *
 * 产物：
 *   reports/e2e-chrome-<时间戳>.md    验收报告（Markdown）
 *   reports/e2e-chrome-latest.json    机器可读结果
 *   reports/e2e-screenshots/*.png     截图
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const EXT_DIR = process.env.MD_E2E_EXT_DIR || path.join(ROOT, 'dist', 'chrome');
const REPORTS = path.join(ROOT, 'reports');
const SHOTS = path.join(REPORTS, 'e2e-screenshots');
// 每次跑用全新 profile：Chrome 会把扩展的权限集合缓存进 profile，
// 复用过旧 profile 时新加的权限（比如 offscreen）不会生效，会静默退回旧代码路径。
const PROFILE = path.join(os.tmpdir(), `md-e2e-profile-${Date.now()}`);

const argv = process.argv.slice(2);
const HEADED = argv.includes('--headed');
const KEEP = argv.includes('--keep');

const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const DOWNLOAD_DIR = path.join(os.tmpdir(), `md-e2e-downloads-${Date.now()}`);

// ---------------------------------------------------------------------------
// 测试用的文章页（故意带标题/段落/代码块/表格/列表/行内代码/链接）
// ---------------------------------------------------------------------------
const ARTICLE_TITLE = 'MarkDownload E2E 验收文章';
const ARTICLE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <title>${ARTICLE_TITLE}</title>
  <meta name="author" content="Bruce">
  <meta name="description" content="用于验证 MarkDownload 扩展端到端下载链路的测试文章">
</head>
<body>
  <header><nav><a href="/">首页</a> | <a href="/about">关于</a></nav></header>
  <main>
    <article>
      <h1>${ARTICLE_TITLE}</h1>
      <p class="byline">作者：Bruce</p>
      <p>这是第一段正文，用来确认 Readability 能把主体内容抓出来，并且段落被正确转成 Markdown 段落。</p>
      <h2>二级标题：代码块</h2>
      <p>下面这段代码应该被转成 fenced code block：</p>
      <pre><code class="language-javascript">function hello(name) {
  return \`hello, \${name}\`;
}
console.log(hello('markdownload'));</code></pre>
      <h2>二级标题：表格</h2>
      <table>
        <thead><tr><th>能力</th><th>状态</th></tr></thead>
        <tbody>
          <tr><td>正文提取</td><td>通过</td></tr>
          <tr><td>Markdown 转换</td><td>通过</td></tr>
        </tbody>
      </table>
      <h2>二级标题：列表与链接</h2>
      <ul>
        <li>无序列表第一项</li>
        <li>无序列表第二项，带 <a href="https://example.com/docs">一个链接</a></li>
        <li>无序列表第三项，带 <code>inline code</code></li>
      </ul>
      <blockquote><p>这是一段引用，用来验证引用块转换。</p></blockquote>
      <figure>
        <img src="/pixel.png" alt="测试图片">
        <figcaption>图注：相对路径的图片应该被转成绝对地址</figcaption>
      </figure>
      <script type="application/json">{"imageShortcodeIds":[],"decoy":"E2E-SCRIPT-JSON"}</script>
      <p>结尾段落：E2E-END-MARKER。</p>
    </article>
  </main>
  <aside class="most-popular">
    <h2>Most Popular</h2>
    <h3>E2E-DECOY-ARTICLE 这是一篇不该被剪进来的推荐文章</h3>
    <ul>
      <li><a href="/decoy-1">推荐文章一</a></li>
      <li><a href="/decoy-2">推荐文章二</a></li>
    </ul>
  </aside>
  <footer><p>版权所有</p></footer>
</body>
</html>`;

// 1x1 PNG，用于图片下载分支（默认关闭，仅备用）
const PNG_1PX = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const url = req.url.split('?')[0];
      if (url === '/' || url === '/article') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(ARTICLE_HTML);
      } else if (url === '/pixel.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(PNG_1PX);
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
      }
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

// ---------------------------------------------------------------------------
// 断言收集
// ---------------------------------------------------------------------------
const checks = [];
function record(name, passed, detail) {
  checks.push({ name, passed: !!passed, detail: detail === undefined ? '' : String(detail) });
  const icon = passed ? '✅' : '❌';
  console.log(`  ${icon} ${name}${detail ? ' — ' + String(detail).replace(/\s+/g, ' ').slice(0, 160) : ''}`);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitFor(fn, { timeout = 15000, interval = 250 } = {}) {
  const start = Date.now();
  let lastErr;
  while (Date.now() - start < timeout) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { lastErr = e; }
    await sleep(interval);
  }
  throw lastErr || new Error('waitFor 超时');
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
async function main() {
  if (!fs.existsSync(EXT_DIR)) {
    throw new Error(`未找到打包产物 ${path.relative(ROOT, EXT_DIR)}，请先运行: node scripts/deploy-chrome.js --no-launch`);
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
  fs.mkdirSync(PROFILE, { recursive: true });

  const { launchExtensionContext, waitForExtensionServiceWorker } = require('./lib/chrome-runner');

  const server = await startServer();
  const port = server.address().port;
  const articleUrl = `http://127.0.0.1:${port}/article`;
  console.log(`\n本地测试站: ${articleUrl}`);

  const { context, browser } = await launchExtensionContext({
    extDir: EXT_DIR,
    profileDir: PROFILE,
    headless: !HEADED,
    downloadDir: DOWNLOAD_DIR
  });
  console.log(`浏览器: ${browser.label}`);

  const consoleErrors = [];
  const pageErrors = [];
  let exitCode = 0;
  let detectedExtId = null;

  try {
    // ---- 1. Service Worker 就绪 ----
    console.log('\n[1] 扩展装载与 Service Worker');
    const { sw, extensionId, error } = await waitForExtensionServiceWorker(context, 25000);
    record('扩展 Service Worker 已注册', !!sw, sw ? sw.url() : error);

    if (!sw) throw new Error(error || 'Service Worker 未注册，扩展没有真正加载');

    const swUrl = sw.url();
    const extId = extensionId;
    detectedExtId = extId;
    record('解析到扩展 ID', !!extId, extId || swUrl);

    const role = await sw.evaluate(() => self.__MD_SW_ROLE || null);
    record('运行时使用 production service worker', role === 'production', `__MD_SW_ROLE=${role}`);

    if (process.env.MD_E2E_DEBUG) {
      sw.on('console', (m) => console.log(`  [SW][${m.type()}] ${m.text().slice(0, 200)}`));
    }

    // 下载目录由 profile Preferences 指定（不要用 CDP setDownloadBehavior，
    // 它会吞掉扩展传给 downloads.download 的 filename，落盘统一变成 download.md）
    const blank = await context.newPage();
    await blank.goto('about:blank');
    const baselineDownloadIds = await sw.evaluate(async () => {
      const list = await chrome.downloads.search({});
      return list.map((i) => i.id);
    });

    // ---- 2. 打开文章页 ----
    console.log('\n[2] 打开文章页');
    const article = await context.newPage();
    article.on('pageerror', (e) => pageErrors.push('article: ' + e.message));
    await article.goto(articleUrl, { waitUntil: 'domcontentloaded' });
    await article.bringToFront();
    record('文章页加载成功', (await article.title()) === ARTICLE_TITLE, await article.title());

    // ---- 3. 打开扩展 popup（真实 action popup 优先）----
    console.log('\n[3] 触发扩展 popup');
    let popup = null;
    let popupOpenMode = '';

    // 方式 A：chrome.action.openPopup()（Chrome 127+，最接近真实点击图标）
    try {
      const opened = context.waitForEvent('page', { timeout: 8000 });
      await sw.evaluate(() => {
        if (!chrome.action || typeof chrome.action.openPopup !== 'function') {
          throw new Error('chrome.action.openPopup 不可用');
        }
        return chrome.action.openPopup();
      });
      const p = await opened;
      popup = p;
      popupOpenMode = 'chrome.action.openPopup()';
    } catch (e) {
      console.log('  · openPopup 不可用，回退到后台标签页方式: ' + e.message.split('\n')[0]);
    }

    // 方式 B：后台标签页打开 popup 页（保持文章页为 active tab，popup 内的 tabs.query 仍指向文章页）
    if (!popup) {
      const popupUrl = `chrome-extension://${extId}/popup/optimized-popup.html`;
      const opened = context.waitForEvent('page', { timeout: 8000 }).catch(() => null);
      await sw.evaluate(async (url) => {
        await chrome.tabs.create({ url, active: false });
      }, popupUrl);
      popup = (await opened) || context.pages().find((p) => p.url() === popupUrl) || null;
      popupOpenMode = 'chrome.tabs.create(active:false)';
    }

    record('popup 页面已打开', !!popup, popup ? `${popupOpenMode} → ${popup.url()}` : '打开失败');
    if (!popup) throw new Error('无法打开扩展 popup');

    popup.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push('popup: ' + msg.text()); });
    popup.on('pageerror', (e) => pageErrors.push('popup: ' + e.message));

    // ---- 4. popup 自动转换 + 预览 ----
    console.log('\n[4] popup 自动提取与转换');
    const previewReady = await waitFor(async () => {
      const shown = await popup.evaluate(() => {
        const el = document.getElementById('markdown-preview');
        return !!(el && el.classList.contains('show') && el.textContent.trim().length > 0);
      });
      return shown;
    }, { timeout: 30000 }).then(() => true).catch(() => false);

    record('popup 自动完成转换并展示预览', previewReady, previewReady ? '' : '30s 内未出现预览内容');

    const popupTitle = await popup.evaluate(() => (document.getElementById('page-title') || {}).textContent || '');
    record('popup 识别到当前页标题', popupTitle.trim() === ARTICLE_TITLE, popupTitle.trim());

    const markdown = await popup.evaluate(() => (document.getElementById('markdown-preview') || {}).textContent || '');
    const mdChecks = [
      ['Markdown 含一级标题', /^#\s+/m.test(markdown)],
      ['Markdown 含二级标题', /^##\s+/m.test(markdown)],
      ['代码块转成 fenced code', /```/.test(markdown)],
      ['表格转成规范的 Markdown 表格', /^\|\s*能力\s*\|\s*状态\s*\|\s*$/m.test(markdown) && /^\|\s*-{3,}\s*\|\s*-{3,}\s*\|\s*$/m.test(markdown)],
      ['无序列表转成 - 前缀', /^-\s+/m.test(markdown)],
      ['引用块转成 > 前缀', /^>\s+/m.test(markdown)],
      ['行内代码保留反引号', /`inline code`/.test(markdown)],
      ['正文尾部标记存在', markdown.includes('E2E-END-MARKER')],
      ['链接保留为 Markdown 链接', /\[[^\]]+\]\(https?:\/\/[^)]+\)/.test(markdown)],
      // 回归：SW 里没有真 DOM 时走的正则 fallback 会漏正文、漏 script 里的 JSON、混入推荐位
      ['正文段落被完整转换', markdown.includes('这是第一段正文')],
      ['不泄漏 <script> 里的 JSON', !markdown.includes('imageShortcodeIds') && !markdown.includes('E2E-SCRIPT-JSON')],
      ['未混入推荐位文章', !markdown.includes('E2E-DECOY-ARTICLE')],
      ['图片转成绝对地址的 Markdown 图片', /!\[测试图片\]\(https?:\/\/[^)]*pixel\.png[^)]*\)/.test(markdown)],
      ['图注不残留裸 HTML 标签', !/<figcaption|<small/i.test(markdown)]
    ];
    mdChecks.forEach(([name, pass]) => record(name, pass, pass ? '' : `预览长度 ${markdown.length}`));

    await popup.screenshot({ path: path.join(SHOTS, `${STAMP}-popup.png`), fullPage: true }).catch(() => {});

    // ---- 5. 点击下载 ----
    console.log('\n[5] 点击"下载文件"并校验落盘');
    const downloadBtnEnabled = await popup.evaluate(() => {
      const b = document.getElementById('download-button');
      return !!b && !b.disabled;
    });
    record('下载按钮已启用', downloadBtnEnabled, '');

    if (downloadBtnEnabled) {
      await popup.click('#download-button');

      const download = await waitFor(async () => {
        const items = await sw.evaluate(async () => {
          const list = await chrome.downloads.search({});
          return list.map((i) => ({
            id: i.id, filename: i.filename, state: i.state, error: i.error || null, mime: i.mime || ''
          }));
        });
        const done = items.filter((i) => i.state === 'complete'
          && /\.md$/i.test(i.filename || '')
          && !baselineDownloadIds.includes(i.id));
        return done.length ? done[done.length - 1] : null;
      }, { timeout: 25000 }).catch(() => null);

      record('chrome.downloads 记录到已完成的 .md 下载', !!download,
        download ? `${download.filename}（${download.mime}）` : '25s 内无完成的 .md 下载');

      if (download) {
        const baseName = path.basename(download.filename);
        const stem = baseName.replace(/\.md$/i, '');
        // 扩展会把空格/非法字符统一换成下划线，这里按同样规则归一化后比较
        const norm = (s) => s.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, '_');
        const expected = norm(ARTICLE_TITLE);
        record('下载文件名由页面标题生成', norm(stem) === expected, baseName);
        record('文件名不是兜底默认名', !/^download(-\d+)?\.md$/i.test(baseName), baseName);

        let fileContent = '';
        try {
          fileContent = fs.readFileSync(download.filename, 'utf8');
        } catch (e) {
          record('下载文件可读取', false, e.message);
        }

        if (fileContent) {
          record('下载文件非空', fileContent.length > 0, `${fileContent.length} 字符`);
          record('落盘内容含标题', /^#\s+/m.test(fileContent), '');
          record('落盘内容含代码块', /```/.test(fileContent), '');
          record('落盘内容含结尾标记', fileContent.includes('E2E-END-MARKER'), '');
          const previewCore = markdown.replace(/\s+/g, ' ').trim();
          const fileCore = fileContent.replace(/\s+/g, ' ').trim();
          record('落盘内容与预览一致', previewCore === fileCore,
            previewCore === fileCore ? '' : `预览 ${previewCore.length} 字 / 文件 ${fileCore.length} 字`);

          fs.writeFileSync(path.join(REPORTS, `e2e-downloaded-${STAMP}.md`), fileContent, 'utf8');
        }
      }
    }

    // ---- 6. options 页 ----
    console.log('\n[6] options 页可用性');
    const options = await context.newPage();
    const optErrors = [];
    options.on('pageerror', (e) => optErrors.push(e.message));
    await options.goto(`chrome-extension://${extId}/options/options.html`, { waitUntil: 'domcontentloaded' });
    const optTitle = await options.title();
    const fieldCount = await options.evaluate(() => document.querySelectorAll('input, select, textarea').length);
    record('options 页可打开', optTitle.length > 0, optTitle);
    record('options 页渲染出设置项', fieldCount > 0, `${fieldCount} 个控件`);
    record('options 页无未捕获异常', optErrors.length === 0, optErrors.join('; '));
    await options.screenshot({ path: path.join(SHOTS, `${STAMP}-options.png`), fullPage: false }).catch(() => {});

    // ---- 7. 错误面 ----
    console.log('\n[7] 运行时错误检查');
    const fatalConsole = consoleErrors.filter((t) => !/favicon|net::ERR_FILE_NOT_FOUND/i.test(t));
    record('popup 无致命 console 错误', fatalConsole.length === 0, fatalConsole.slice(0, 3).join(' | '));
    record('无未捕获页面异常', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));

  } catch (e) {
    record('验收流程完整执行', false, e.message);
  } finally {
    if (KEEP) {
      console.log('\n浏览器保持打开（--keep），关闭窗口后退出。');
      await new Promise((resolve) => context.on('close', resolve));
    } else {
      await context.close().catch(() => {});
    }
    server.close();
  }

  // ---- 汇总 ----
  const passed = checks.filter((c) => c.passed).length;
  const failed = checks.length - passed;
  const verdict = failed === 0 ? 'PASS' : 'FAIL';
  if (failed > 0) exitCode = 1;

  const result = {
    verdict,
    total: checks.length,
    passed,
    failed,
    articleUrl,
    downloadDir: DOWNLOAD_DIR,
    headless: !HEADED,
    browser: browser.label,
    browserExecutable: browser.executablePath || null,
    browserVersion: await detectBrowserVersion(browser),
    extensionId: detectedExtId,
    finishedAt: new Date().toISOString(),
    checks
  };

  fs.writeFileSync(path.join(REPORTS, 'e2e-chrome-latest.json'), JSON.stringify(result, null, 2), 'utf8');
  fs.writeFileSync(path.join(REPORTS, `e2e-chrome-${STAMP}.md`), renderMarkdown(result), 'utf8');
  fs.writeFileSync(path.join(REPORTS, 'e2e-chrome-latest.md'), renderMarkdown(result), 'utf8');

  console.log(`\n────────────────────────────────────────────`);
  console.log(`E2E 验收: ${verdict}  (${passed}/${checks.length} 通过)`);
  if (failed) console.log(`失败项: ${checks.filter((c) => !c.passed).map((c) => c.name).join(' / ')}`);
  console.log(`报告: reports/e2e-chrome-latest.md`);
  console.log(`────────────────────────────────────────────\n`);

  process.exit(exitCode);
}

function detectBrowserVersion(browser) {
  try {
    const { spawnSync } = require('child_process');
    const bin = browser.executablePath ||
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 15000 });
    return (r.stdout || '').trim() || 'unknown';
  } catch (e) {
    return 'unknown';
  }
}

function renderMarkdown(r) {
  const rows = r.checks.map((c, i) => `| ${i + 1} | ${c.name} | ${c.passed ? '✅ 通过' : '❌ 失败'} | ${c.detail.replace(/\|/g, '\\|')} |`).join('\n');
  const failedList = r.checks.filter((c) => !c.passed);
  return `# MarkDownload Chrome 扩展 E2E 验收报告

- 结论：**${r.verdict}**（${r.passed}/${r.total} 通过）
- 时间：${r.finishedAt}
- 浏览器：${r.browser || 'unknown'}${r.browserVersion ? ' / ' + r.browserVersion : ''}${r.extensionId ? '\n- 扩展 ID：' + r.extensionId : ''}
- 模式：${r.headless ? '无头（headless）' : '有界面（headed）'}
- 测试站点：${r.articleUrl}
- 下载目录：${r.downloadDir}

## 验收项

| # | 验收项 | 结果 | 说明 |
|---|--------|------|------|
${rows}

${failedList.length ? `## 失败项\n\n${failedList.map((c) => `- **${c.name}**：${c.detail || '无细节'}`).join('\n')}\n` : '## 失败项\n\n无。\n'}
`;
}

// 整体超时保护
const guard = setTimeout(() => {
  console.error('\nE2E 超时（180s），强制退出');
  process.exit(2);
}, 180000);
guard.unref?.();

main().catch((e) => {
  console.error('\nE2E 运行异常: ' + (e && e.stack ? e.stack : e));
  process.exit(1);
});
