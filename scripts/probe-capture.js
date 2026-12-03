#!/usr/bin/env node
/**
 * 抓取层探针：绕过 popup 和离屏转换，直接在页面里调 __MD_CAPTURE__()，
 * 把抓取结果本身打印出来。用来区分「抓取就错了」和「抓取对但转换错了」。
 *
 * 用法：MD_PROBE_HTML=/abs/path.html node scripts/probe-capture.js
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const PROFILE = path.join(os.tmpdir(), `md-probe-capture-${Date.now()}`);
const HTML_PATH = process.env.MD_PROBE_HTML;

if (!HTML_PATH || !fs.existsSync(HTML_PATH)) {
  console.error('请用 MD_PROBE_HTML 指定一个 .html 文件');
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { launchExtensionContext, waitForExtensionServiceWorker } = require('./lib/chrome-runner');

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(HTML_PATH, 'utf8'));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  const { context } = await launchExtensionContext({
    extDir: path.join(ROOT, 'dist', 'chrome'),
    profileDir: PROFILE,
    headless: true
  });

  try {
    const { sw, extensionId, error } = await waitForExtensionServiceWorker(context, 20000);
    if (!sw) throw new Error(error);

    const page = await context.newPage();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await page.bringToFront();
    await sleep(400);

    if (process.env.MD_PROBE_SCROLL_MIDDLE) {
      const before = await page.evaluate(() => {
        const s = document.getElementById('doc-scroll') || document.scrollingElement;
        s.scrollTop = (s.scrollHeight - s.clientHeight) / 2;
        return { top: s.scrollTop, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight };
      });
      await sleep(200);
      console.log('抓取前滚动位置:', JSON.stringify(before));
    }

    // 页面里的 <script src="chrome-extension://..."> 会被 CSP 拦掉，
    // 必须走扩展的 scripting API 注入；而 executeScript 注入的是隔离世界，
    // page.evaluate（主世界）读不到，所以调用和取值都得在扩展侧完成。
    const result = await sw.evaluate(async () => {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tabs[0]) return { error: '找不到活动标签页' };
      await chrome.scripting.executeScript({
        target: { tabId: tabs[0].id },
        files: ['contentScript/capture.js']
      });
      const r = await chrome.scripting.executeScript({
        target: { tabId: tabs[0].id },
        func: () => (globalThis.__MD_CAPTURE__ ? globalThis.__MD_CAPTURE__() : null)
      });
      return (r && r[0] && r[0].result) || { error: 'capture.js 未注入' };
    }).catch((e) => ({ error: String(e && e.message) }));

    if (result.error) {
      console.log('探针失败:', result.error);
      process.exit(1);
    }

    if (process.env.MD_PROBE_SCROLL_MIDDLE) {
      const after = await page.evaluate(() => {
        const s = document.getElementById('doc-scroll') || document.scrollingElement;
        return { top: s.scrollTop, scrollHeight: s.scrollHeight, clientHeight: s.clientHeight };
      });
      console.log('抓取后滚动位置:', JSON.stringify(after));
    }

    const markers = (result.dom.match(/\[B\d+\]/g) || []);
    const uniqSet = new Set(markers);
    console.log('captureMode   :', result.captureMode);
    console.log('virtualized   :', result.virtualized);
    console.log('scrolledBlocks:', result.scrolledBlocks);
    console.log('scrolledCont  :', result.scrolledContainer);
    console.log('shadowHosts   :', result.shadowHosts);
    console.log('captureMs     :', result.captureMs);
    console.log('pageTextLength:', result.pageTextLength);
    console.log('scrollDebug   :', JSON.stringify(result.scrollDebug));
    console.log('staticText    :', result.staticText, '（判定阈值', (result.staticText * 1.1).toFixed(0) + '）');
    console.log('dom 长度      :', result.dom.length);
    console.log('dom 里 [Bxx]  :', markers.length, '个（去重', uniqSet.size, '个）');
    if (process.env.MD_PROBE_DUMP_DOM) {
      const out = path.join(os.tmpdir(), 'md-probe-dom.html');
      fs.writeFileSync(out, result.dom, 'utf8');
      console.log('DOM 已写入    :', out);
    }
    if (uniqSet.size) {
      const nums = [...uniqSet].map((s) => parseInt(s.slice(2, -1), 10)).sort((a, b) => a - b);
      console.log('覆盖编号      :', nums.slice(0, 5).join(','), '…', nums.slice(-5).join(','));
    }
  } finally {
    await context.close().catch(() => {});
    server.close();
  }
}

main();
