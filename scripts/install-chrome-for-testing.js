#!/usr/bin/env node
/**
 * 下载 Chrome for Testing（扩展 E2E 专用浏览器）
 *
 * 为什么需要它：
 *   Chrome 137+ 的正式版会忽略 --load-extension，自动化里装不上 unpacked 扩展；
 *   Chrome for Testing 官方保留了这个能力，所以 E2E 用它。
 *
 * 安装位置：~/.workbuddy-ai/binaries/chrome-for-testing/
 * 用法：node scripts/install-chrome-for-testing.js [--force]
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = path.join(os.homedir(), '.workbuddy-ai/binaries/chrome-for-testing');
const ARCH = process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
const FORCE = process.argv.includes('--force');

const BIN = path.join(ROOT, `chrome-${ARCH}/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing`);

const MIRRORS = [
  (v) => `https://cdn.npmmirror.com/binaries/chrome-for-testing/${v}/${ARCH}/chrome-${ARCH}.zip`,
  (v) => `https://storage.googleapis.com/chrome-for-testing-public/${v}/${ARCH}/chrome-${ARCH}.zip`
];

function latestStable() {
  const r = spawnSync('curl', ['-sS', '--max-time', '25',
    'https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json'],
    { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('拉取 Chrome for Testing 版本清单失败: ' + (r.stderr || '').slice(0, 200));
  const json = JSON.parse(r.stdout);
  return json.channels.Stable.version;
}

(async () => {
  if (fs.existsSync(BIN) && !FORCE) {
    console.log(`已安装: ${BIN}`);
    console.log('（加 --force 可强制重装）');
    return;
  }

  const version = latestStable();
  console.log(`Chrome for Testing 稳定版: ${version} (${ARCH})`);
  fs.mkdirSync(ROOT, { recursive: true });

  const zipPath = path.join(ROOT, `chrome-${ARCH}-${version}.zip`);
  let ok = false;

  for (const makeUrl of MIRRORS) {
    const url = makeUrl(version);
    console.log(`下载: ${url}`);
    const r = spawnSync('curl', ['-sS', '-L', '--max-time', '900', '-o', zipPath, url], { stdio: 'inherit' });
    if (r.status === 0 && fs.existsSync(zipPath) && fs.statSync(zipPath).size > 50 * 1024 * 1024) {
      ok = true;
      break;
    }
    console.log('  这个源不行，换下一个');
  }

  if (!ok) throw new Error('所有下载源都失败');

  console.log('解压中...');
  const unzip = spawnSync('unzip', ['-q', '-o', zipPath, '-d', ROOT], { stdio: 'inherit' });
  if (unzip.status !== 0) throw new Error('解压失败');

  fs.rmSync(zipPath, { force: true });

  if (!fs.existsSync(BIN)) throw new Error('解压后找不到可执行文件: ' + BIN);

  const v = spawnSync(BIN, ['--version'], { encoding: 'utf8' });
  console.log(`安装完成: ${(v.stdout || '').trim()}`);
  console.log(`路径: ${BIN}`);
})().catch((e) => {
  console.error('安装失败: ' + e.message);
  process.exit(1);
});
