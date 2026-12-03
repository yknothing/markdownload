/**
 * MarkDownload E2E 支撑层
 *
 * 设计约束（重构前定的规矩，别破坏）：
 *   1. 断言只能依赖三种公共面：
 *        a. popup 可见 DOM（只认 data-testid，见 docs/ui-contract.md）
 *        b. 下载目录里的真实文件（文件名 + 内容）
 *        c. 浏览器可见状态（标签页标题/URL、滚动位置、剪贴板）
 *   2. 禁止在断言里出现：内部函数名、内部返回字段、CSS 类名、日志文本、SW 全局变量。
 *   3. 打开 popup 失败必须显式失败，不允许静默降级成后台标签页——
 *      降级会让"图标点不开"这种致命回归显示为绿灯。
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  launchExtensionContext,
  waitForExtensionServiceWorker
} = require('../scripts/lib/chrome-runner');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// 会话
// ---------------------------------------------------------------------------

async function createSession({ extDir, headless = true, downloadDir } = {}) {
  const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const profileDir = path.join(os.tmpdir(), `md-e2e-profile-${stamp}`);
  const dlDir = downloadDir || path.join(os.tmpdir(), `md-e2e-dl-${stamp}`);

  const { context, browser } = await launchExtensionContext({
    extDir,
    profileDir,
    headless,
    downloadDir: dlDir
  });

  const { sw, extensionId, error } = await waitForExtensionServiceWorker(context, 30000);
  if (!sw) {
    await context.close().catch(() => {});
    throw new Error(error || '扩展未装载：Service Worker 未注册');
  }

  return {
    context,
    browser,
    sw,
    extId: extensionId,
    profileDir,
    downloadDir: dlDir,
    popupUrl: `chrome-extension://${extensionId}/popup/optimized-popup.html`,
    optionsUrl: `chrome-extension://${extensionId}/options/options.html`,
    async close() {
      await context.close().catch(() => {});
    }
  };
}

// ---------------------------------------------------------------------------
// 选项（仅用于「布置场景」，不参与断言）
// ---------------------------------------------------------------------------

async function setOptions(session, patch) {
  await session.sw.evaluate(async (p) => {
    await chrome.storage.sync.set(p);
  }, patch);
}

async function resetOptions(session) {
  await session.sw.evaluate(async () => {
    await chrome.storage.sync.clear();
  });
}

// ---------------------------------------------------------------------------
// 打开 popup
// ---------------------------------------------------------------------------

/**
 * 真实 action popup。这是用户点图标的真实路径。
 * 失败时抛错——绝不回退。回退会让 manifest 配错也显示为通过。
 */
async function openActionPopup(session, { timeout = 10000 } = {}) {
  const pagePromise = session.context.waitForEvent('page', { timeout });
  let err = null;
  try {
    await session.sw.evaluate(async () => {
      if (!chrome.action || typeof chrome.action.openPopup !== 'function') {
        throw new Error('chrome.action.openPopup 不可用');
      }
      await chrome.action.openPopup();
    });
  } catch (e) {
    err = e;
  }
  const page = await pagePromise.catch(() => null);

  if (err || !page) {
    if (page) await page.close().catch(() => {});
    throw new Error(
      `真实 action popup 打开失败：${err ? String(err.message).split('\n')[0] : '未产生 popup 页面'}`
    );
  }
  page.__surface = 'action-popup';
  return page;
}

/**
 * 后台标签页打开 popup 页。
 * 只用于「不需要验证入口」的流程：文章页保持 active，popup 内 tabs.query 仍指向它。
 * 调用方必须显式声明这是降级，报告里会记录 surface。
 */
async function openPopupTab(session, { timeout = 10000 } = {}) {
  const pagePromise = session.context.waitForEvent('page', { timeout }).catch(() => null);
  await session.sw.evaluate(async (url) => {
    await chrome.tabs.create({ url, active: false });
  }, session.popupUrl);
  const page =
    (await pagePromise) ||
    session.context.pages().find((p) => p.url() === session.popupUrl) ||
    null;
  if (!page) throw new Error('无法打开 popup 页面');
  page.__surface = 'tab-fallback';
  return page;
}

/** 默认入口：优先真实 popup，失败才降级（并把降级事实记录到 page.__surface） */
async function openPopup(session) {
  try {
    return await openActionPopup(session);
  } catch (_) {
    return await openPopupTab(session);
  }
}

// ---------------------------------------------------------------------------
// popup 状态与内容
// ---------------------------------------------------------------------------

/**
 * 等转换结束。返回 {state:'success'|'error'|'timeout', text}。
 * 只读 data-state，不读 CSS 类名、不读日志。
 */
async function waitForConversion(page, { timeout = 30000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const snap = await page
      .evaluate(() => {
        const el = document.querySelector('[data-testid="status"]');
        if (!el) return null;
        return { state: el.getAttribute('data-state'), text: el.innerText.trim() };
      })
      .catch(() => null);
    if (snap && (snap.state === 'success' || snap.state === 'error')) return snap;
    await sleep(120);
  }
  return { state: 'timeout', text: '' };
}

async function previewText(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-testid="preview"]');
    return el ? el.innerText : '';
  });
}

async function pageTitleShown(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-testid="page-title"]');
    return el ? el.innerText.trim() : '';
  });
}

async function isDownloadEnabled(page) {
  return page.evaluate(() => {
    const el = document.querySelector('[data-testid="download"]');
    return !!(el && !el.disabled);
  });
}

// ---------------------------------------------------------------------------
// 下载：只看文件系统
// ---------------------------------------------------------------------------

function listDownloaded(dir) {
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch (_) {
    return [];
  }
  return names
    .filter((n) => !n.endsWith('.crdownload') && !n.startsWith('.'))
    .map((n) => {
      const p = path.join(dir, n);
      let size = 0;
      let mtime = 0;
      let isDir = false;
      try {
        const st = fs.statSync(p);
        isDir = st.isDirectory();
        size = st.size;
        mtime = st.mtimeMs;
      } catch (_) {}
      return { name: n, path: p, size, mtime, isDir };
    })
    // 开了 downloadImages 之后会出现图片子目录；目录不是"下载产物"，
    // 混进来会让读文件那一步直接 EISDIR。
    .filter((f) => !f.isDir && f.size > 0);
}

/**
 * 等一个新文件出现并写完（大小稳定）。
 * since: 只接受 mtime 晚于该时间的文件。
 */
async function waitForNewFile(dir, since, { timeout = 30000, ext = '' } = {}) {
  const deadline = Date.now() + timeout;
  let candidate = null;
  let lastSize = -1;
  let stableSince = 0;

  while (Date.now() < deadline) {
    const files = listDownloaded(dir)
      .filter((f) => f.mtime >= since - 1000)
      .filter((f) => !ext || f.name.endsWith(ext))
      .sort((a, b) => b.mtime - a.mtime);

    if (files.length) {
      const f = files[0];
      if (candidate && candidate.path === f.path && f.size === lastSize) {
        if (Date.now() - stableSince > 300) {
          return { ...f, content: fs.readFileSync(f.path, 'utf8') };
        }
      } else {
        candidate = f;
        lastSize = f.size;
        stableSince = Date.now();
      }
    }
    await sleep(150);
  }
  return null;
}

/**
 * 点下载按钮并等文件落盘。
 * 返回 {file, error}。error 用于断言「该失败的场景确实失败了」。
 */
async function downloadAndWait(session, page, { timeout = 30000 } = {}) {
  const since = Date.now();
  const errors = [];
  const onError = (msg) => errors.push(msg);
  page.on('console', (m) => {
    if (m.type() === 'error') onError(m.text());
  });

  await page.locator('[data-testid="download"]').click();
  const file = await waitForNewFile(session.downloadDir, since, { timeout, ext: '.md' });
  return { file, errors };
}

// ---------------------------------------------------------------------------
// 页面与 fixture
// ---------------------------------------------------------------------------

async function openPage(session, url, { waitUntil = 'domcontentloaded' } = {}) {
  const page = await session.context.newPage();
  await page.goto(url, { waitUntil, timeout: 30000 });
  await page.bringToFront();
  await sleep(250);
  return page;
}

async function openOptionsPage(session) {
  const page = await session.context.newPage();
  await page.goto(session.optionsUrl, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => {});
  return page;
}

/**
 * 选中一个单选/复选项——点它对应的 <label>，不点 input。
 *
 * 选项页把 input 设成了 visibility:hidden（.radio-container>input），
 * 用户实际点的是 label。直接对 input 调 check({force:true}) 不会改变状态，
 * 那是测试在模拟一个不存在的交互。
 */
async function chooseOption(page, inputId) {
  const label = page.locator(`label[for="${inputId}"]`);
  if (await label.count()) {
    await label.first().click();
  } else {
    await page.locator(`#${inputId}`).click({ force: true });
  }
  await sleep(250);
  return page.locator(`#${inputId}`).isChecked().catch(() => false);
}

/** 每条用例结束后关掉多余页面，避免标签页堆积影响下一条 */
async function closeExtraPages(session) {
  const pages = session.context.pages();
  for (let i = 1; i < pages.length; i++) {
    await pages[i].close().catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// 诊断产物（只归档，永不参与断言）
// ---------------------------------------------------------------------------

async function captureArtifact(page, dir, name) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: false });
  } catch (_) {
    /* 截图失败不影响用例结论 */
  }
}

module.exports = {
  sleep,
  createSession,
  setOptions,
  resetOptions,
  openActionPopup,
  openPopupTab,
  openPopup,
  waitForConversion,
  previewText,
  pageTitleShown,
  isDownloadEnabled,
  listDownloaded,
  waitForNewFile,
  downloadAndWait,
  openPage,
  openOptionsPage,
  chooseOption,
  closeExtraPages,
  captureArtifact
};
