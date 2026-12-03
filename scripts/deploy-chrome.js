#!/usr/bin/env node
/**
 * MarkDownload - Chrome 自动部署脚本
 *
 * 做三件事：
 *   1) 预检：manifest 合法性 + 关键入口文件是否存在
 *   2) 打包：按运行时白名单复制到 dist/chrome/，并压成 dist/markdownload-chrome-<ver>.zip
 *   3) 自动装载：用本机真实 Chrome + 独立 profile 把扩展装进去，校验 Service Worker 已注册，输出扩展 ID
 *
 * 用法：
 *   node scripts/deploy-chrome.js                # 打包 + 自动装载校验（无头，校验完自动关闭）
 *   node scripts/deploy-chrome.js --no-launch    # 只打包，不启动 Chrome
 *   node scripts/deploy-chrome.js --headed       # 有界面启动，方便肉眼确认
 *   node scripts/deploy-chrome.js --keep         # 装载后保持 Chrome 打开（配合 --headed 手动体验）
 *
 * 说明：
 *   - 扩展装在一个独立 profile 里（dist/.chrome-profile），不会动你日常用的 Chrome 用户数据。
 *   - 想在自己日常 Chrome 里用，打开 chrome://extensions → 开发者模式 → 加载已解压的扩展程序 → 选 dist/chrome。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const { assertAligned } = require('./lib/release-version');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const DIST = path.join(ROOT, 'dist');
const OUT = path.join(DIST, 'chrome');
const PROFILE = path.join(DIST, '.chrome-profile');

// 正式包只带运行时闭包。旧 Service Worker、实验 popup、单测模块留在 src/，
// 测试仍从 src/ 引用，不进入 Chrome 包。
const RUNTIME_FILES = [
  'manifest.json',
  'browser-polyfill.min.js',
  'icons/favicon-16x16.png',
  'icons/favicon-32x32.png',
  'icons/favicon-48x48.png',
  'icons/appicon-128x128.png',
  'icons/favicon-192x192.png',
  'icons/favicon-512x512.png',
  'background/production-service-worker.js',
  'background/polyfills/dom-polyfill.js',
  'background/turndown.js',
  'background/turndown-plugin-gfm.js',
  'background/Readability.js',
  'background/offscreen.html',
  'background/offscreen.js',
  'shared/context-menus.js',
  'shared/default-options.js',
  'popup/optimized-popup.html',
  'popup/optimized-popup.js',
  'options/options.css',
  'options/options.html',
  'options/options.js',
  'contentScript/capture.js'
];

const argv = process.argv.slice(2);
const NO_LAUNCH = argv.includes('--no-launch');
const HEADED = argv.includes('--headed');
const KEEP = argv.includes('--keep');

function log(msg) { console.log(msg); }
function ok(msg) { console.log('  ✅ ' + msg); }
function warn(msg) { console.log('  ⚠️  ' + msg); }
function fail(msg) { console.error('  ❌ ' + msg); }

function step(n, msg) { console.log(`\n[${n}] ${msg}`); }

// ---------------------------------------------------------------------------
// 1) 预检
// ---------------------------------------------------------------------------
function preflight() {
  step(1, '预检 manifest 与入口文件');

  const manifestPath = path.join(SRC, 'manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error('找不到 src/manifest.json');

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    throw new Error('manifest.json 不是合法 JSON: ' + e.message);
  }

  const required = [];
  if (manifest.background && manifest.background.service_worker) required.push(manifest.background.service_worker);
  if (manifest.action && manifest.action.default_popup) required.push(manifest.action.default_popup);
  if (manifest.options_ui && manifest.options_ui.page) required.push(manifest.options_ui.page);
  Object.values(manifest.icons || {}).forEach((p) => required.push(p));

  const missing = required.filter((rel) => !fs.existsSync(path.join(SRC, rel)));
  if (missing.length) throw new Error('缺少 manifest 引用的文件:\n    - ' + missing.join('\n    - '));

  const unpackaged = required.filter((rel) => !RUNTIME_FILES.includes(rel));
  if (unpackaged.length) {
    throw new Error('打包白名单未包含 manifest 引用:\n    - ' + unpackaged.join('\n    - '));
  }

  const version = assertAligned(ROOT);
  if (manifest.version !== version) {
    throw new Error(`manifest 版本 ${manifest.version} 与发布版本 ${version} 不一致`);
  }

  ok(`manifest v${manifest.manifest_version} / ${manifest.name} ${manifest.version}`);
  ok(`入口文件齐全（${required.length} 个引用）`);

  if (manifest.manifest_version !== 3) {
    warn('不是 MV3，Chrome 侧行为可能与预期不同');
  }
  return manifest;
}

// ---------------------------------------------------------------------------
// 2) 打包
// ---------------------------------------------------------------------------
function copyRuntimeFiles() {
  const missing = RUNTIME_FILES.filter((rel) => !fs.existsSync(path.join(SRC, rel)));
  if (missing.length) throw new Error('运行时文件缺失:\n    - ' + missing.join('\n    - '));

  for (const rel of RUNTIME_FILES) {
    const dstPath = path.join(OUT, rel);
    fs.mkdirSync(path.dirname(dstPath), { recursive: true });
    fs.copyFileSync(path.join(SRC, rel), dstPath);
  }
}

function countFiles(dir) {
  let n = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) n += countFiles(path.join(dir, entry.name));
    else n += 1;
  }
  return n;
}

function packageExtension(manifest) {
  step(2, '打包为可加载的 unpacked 扩展');

  fs.mkdirSync(DIST, { recursive: true });

  // 清理旧版本 zip 与遗留测试 profile，保证 dist/ 整洁
  for (const entry of fs.readdirSync(DIST, { withFileTypes: true })) {
    const p = path.join(DIST, entry.name);
    if (entry.isFile() && /^markdownload-chrome-.*\.zip$/.test(entry.name)) {
      fs.rmSync(p, { force: true });
    } else if (entry.isDirectory() && entry.name.startsWith('.chrome-')) {
      fs.rmSync(p, { recursive: true, force: true });
    }
  }

  if (fs.existsSync(OUT)) {
    log(`  清理旧产物: ${path.relative(ROOT, OUT)}`);
    fs.rmSync(OUT, { recursive: true, force: true });
  }

  copyRuntimeFiles();
  const files = countFiles(OUT);
  ok(`已输出 ${path.relative(ROOT, OUT)}（${files} 个文件）`);

  const zipPath = path.join(DIST, `markdownload-chrome-${manifest.version}.zip`);
  if (fs.existsSync(zipPath)) fs.rmSync(zipPath, { force: true });

  const zip = spawnSync('zip', ['-qrX', zipPath, '.'], { cwd: OUT, encoding: 'utf8' });
  if (zip.status === 0 && fs.existsSync(zipPath)) {
    const kb = (fs.statSync(zipPath).size / 1024).toFixed(1);
    ok(`已生成 ${path.relative(ROOT, zipPath)}（${kb} KB）`);
  } else {
    warn('zip 打包失败（不影响 unpacked 加载）: ' + (zip.stderr || zip.error?.message || ''));
  }

  return { out: OUT, zipPath, files };
}

// ---------------------------------------------------------------------------
// 3) 自动装载到真实 Chrome
// ---------------------------------------------------------------------------
async function launchAndVerify(manifest, pkg) {
  step(3, '自动装载到浏览器并校验');

  const { launchExtensionContext, waitForExtensionServiceWorker } = require('./lib/chrome-runner');

  // 每次部署用干净 profile：Chrome 会缓存扩展的权限集合，
  // 复用旧 profile 时新增权限（如 offscreen）不生效，会静默走旧路径。
  if (fs.existsSync(PROFILE)) fs.rmSync(PROFILE, { recursive: true, force: true });

  const { context, browser } = await launchExtensionContext({
    extDir: pkg.out,
    profileDir: PROFILE,
    headless: !HEADED
  });

  log(`  浏览器: ${browser.label}${browser.executablePath ? ' → ' + browser.executablePath : ''}`);

  const { sw, extensionId: extId, error } = await waitForExtensionServiceWorker(context, 25000);
  if (error) {
    await context.close().catch(() => {});
    throw new Error(error);
  }

  const swUrl = sw.url();
  const role = await sw.evaluate(() => self.__MD_SW_ROLE || null);
  ok(`扩展 ID: ${extId}`);
  ok(`Service Worker: ${swUrl}`);
  ok(`运行时角色: ${role || '(未标记)'}`);

  // 打开 options 页，确认扩展页面能正常加载
  const optionsPage = await context.newPage();
  const pageErrors = [];
  optionsPage.on('pageerror', (e) => pageErrors.push(String(e)));
  await optionsPage.goto(`chrome-extension://${extId}/options/options.html`, { waitUntil: 'domcontentloaded' });
  const optTitle = await optionsPage.title();
  ok(`options 页可打开: "${optTitle}"${pageErrors.length ? '（有 ' + pageErrors.length + ' 个页面异常）' : ''}`);

  const result = {
    extensionId: extId,
    serviceWorkerUrl: swUrl,
    serviceWorkerRole: role,
    optionsPageTitle: optTitle,
    optionsPageErrors: pageErrors,
    unpackedPath: path.relative(ROOT, pkg.out),
    zipPath: fs.existsSync(pkg.zipPath) ? path.relative(ROOT, pkg.zipPath) : null,
    profilePath: path.relative(ROOT, PROFILE),
    browser: browser.label,
    browserExecutable: browser.executablePath || null,
    headless: !HEADED,
    manifestVersion: manifest.manifest_version,
    version: manifest.version,
    deployedAt: new Date().toISOString()
  };

  if (KEEP) {
    log('\n  Chrome 已保持打开（--keep）。关闭窗口后进程结束。');
    await new Promise((resolve) => context.on('close', resolve));
  } else {
    await context.close();
    // 校验完成后清理临时 profile，保持 dist/ 仅保留正式构建产物
    if (fs.existsSync(PROFILE)) fs.rmSync(PROFILE, { recursive: true, force: true });
    result.profilePath = null;
  }

  return result;
}

// ---------------------------------------------------------------------------
// main
// ---------------------------------------------------------------------------
(async () => {
  try {
    const manifest = preflight();
    const pkg = packageExtension(manifest);

    let deploy = { packaged: true, unpackedPath: path.relative(ROOT, pkg.out), files: pkg.files };

    if (NO_LAUNCH) {
      step(3, '跳过浏览器装载（--no-launch）');
    } else {
      deploy = { ...deploy, ...(await launchAndVerify(manifest, pkg)) };
    }

    const reportPath = path.join(DIST, 'deploy-report.json');
    fs.writeFileSync(reportPath, JSON.stringify(deploy, null, 2), 'utf8');

    console.log('\n────────────────────────────────────────────');
    console.log('部署完成');
    console.log('  解压版目录: ' + path.relative(ROOT, pkg.out));
    if (deploy.zipPath) console.log('  压缩包    : ' + deploy.zipPath);
    if (deploy.extensionId) console.log('  扩展 ID   : ' + deploy.extensionId);
    console.log('  部署报告  : ' + path.relative(ROOT, reportPath));
    console.log('────────────────────────────────────────────\n');
    process.exit(0);
  } catch (e) {
    console.error('\n部署失败: ' + e.message + '\n');
    process.exit(1);
  }
})();
