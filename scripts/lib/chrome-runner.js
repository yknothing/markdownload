/**
 * 启动一个加载了 unpacked 扩展的 Chromium 上下文。
 *
 * 为什么要这么麻烦：
 *   Chrome 137 之后，**正式版 Chrome 会忽略 `--load-extension`**（安全策略），
 *   用 `channel: 'chrome'` 启动出来的浏览器里根本看不到扩展，Service Worker 也不会注册。
 *   所以默认改用 Chrome for Testing / Playwright 自带 Chromium，这两个都能正常加载 unpacked 扩展。
 *
 * 解析顺序：
 *   1) 环境变量 MD_E2E_CHROME（可执行文件绝对路径）
 *   2) ~/Library/Caches/markdownload-e2e/chrome-mac-arm64/Google Chrome for Testing.app/...
 *   3) Playwright 自带 Chromium（playwright 包已下载浏览器时）
 *   4) 兜底：本机正式版 Chrome（会打印警告，扩展大概率加载不上）
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const CFT_ROOT = path.join(os.homedir(), '.workbuddy-ai/binaries/chrome-for-testing');
const CFT_CANDIDATES = [
  path.join(CFT_ROOT, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
  path.join(CFT_ROOT, 'chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
  // 早期版本的下载位置（缓存目录可能被系统清理工具清掉，仅作兜底）
  path.join(os.homedir(), 'Library/Caches/markdownload-e2e/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')
];

function loadPlaywright() {
  try {
    return require('playwright');
  } catch (_) { /* 只有 core 时继续尝试 */ }
  try {
    return require('playwright-core');
  } catch (_) {
    throw new Error('缺少 playwright，请先运行: npm install --save-dev playwright');
  }
}

function resolveBrowser() {
  const explicit = process.env.MD_E2E_CHROME;
  if (explicit && fs.existsSync(explicit)) {
    return { executablePath: explicit, label: 'Chrome (MD_E2E_CHROME)' };
  }
  const cft = CFT_CANDIDATES.find((p) => fs.existsSync(p));
  if (cft) {
    return { executablePath: cft, label: 'Chrome for Testing' };
  }
  const { chromium } = loadPlaywright();
  try {
    const p = chromium.executablePath();
    if (p && fs.existsSync(p)) return { executablePath: p, label: 'Playwright Chromium' };
  } catch (_) { /* 未下载浏览器 */ }

  return { channel: 'chrome', label: 'Google Chrome（正式版，可能忽略 --load-extension）' };
}

async function launchExtensionContext({ extDir, profileDir, headless = true, viewport, acceptDownloads = true, downloadDir } = {}) {
  const { chromium } = loadPlaywright();
  const browser = resolveBrowser();

  fs.mkdirSync(profileDir, { recursive: true });

  // 用 profile 里的 Preferences 指定下载目录。
  // 注意：不要用 CDP 的 Browser.setDownloadBehavior —— 它会吞掉扩展传给
  // chrome.downloads.download 的 filename 建议值，落盘变成 download.md。
  if (downloadDir) {
    fs.mkdirSync(downloadDir, { recursive: true });
    fs.mkdirSync(path.join(profileDir, 'Default'), { recursive: true });
    const prefsPath = path.join(profileDir, 'Default', 'Preferences');
    let prefs = {};
    try {
      prefs = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    } catch (_) { prefs = {}; }
    prefs.download = Object.assign({}, prefs.download, {
      default_directory: downloadDir,
      prompt_for_download: false,
      directory_upgrade: true
    });
    fs.writeFileSync(prefsPath, JSON.stringify(prefs), 'utf8');
  }

  const options = {
    headless,
    acceptDownloads,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-component-update',
      '--disable-background-networking',
      '--disable-features=Translate,MediaRouter',
      '--disable-sync'
    ],
    viewport: viewport || { width: 1280, height: 900 }
  };
  if (browser.executablePath) options.executablePath = browser.executablePath;
  else options.channel = browser.channel;

  const context = await chromium.launchPersistentContext(profileDir, options);

  // Playwright 默认会把下载劫持到自己的 artifacts 目录（文件名变成 UUID）。
  // 设回 'default' 让 Chrome 用 profile 里配置的下载目录和扩展给的文件名。
  if (downloadDir) {
    try {
      const page = context.pages()[0] || (await context.newPage());
      const cdp = await context.newCDPSession(page);
      await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
      await cdp.detach().catch(() => {});
    } catch (_) { /* 忽略：拿不到 CDP 时退回 Playwright 默认行为 */ }
  }

  return { context, browser };
}

/** 等 Service Worker 起来并解析扩展 ID；失败时返回 {error} 而不是抛异常 */
async function waitForExtensionServiceWorker(context, timeout = 25000) {
  let sw = context.serviceWorkers()[0];
  if (!sw) {
    sw = await context.waitForEvent('serviceworker', { timeout }).catch(() => null);
  }
  if (!sw) {
    return {
      sw: null,
      error: `Service Worker 在 ${timeout / 1000}s 内未注册，扩展没有被浏览器加载`
    };
  }
  const m = /^chrome-extension:\/\/([a-z]{32})\//.exec(sw.url());
  return { sw, extensionId: m ? m[1] : null, error: null };
}

module.exports = { launchExtensionContext, waitForExtensionServiceWorker, resolveBrowser };
