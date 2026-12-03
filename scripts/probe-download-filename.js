/**
 * 诊断脚本：搞清楚 Chrome downloads API 的 "Invalid filename" 判定规则。
 *
 * 背景：飞书云文档下载报 `Download failed: Invalid filename`，
 * 这个字符串不在我们源码里，是 chrome.downloads.download 直接 reject 出来的。
 * 与其猜，不如在真实 Chrome 里把候选文件名逐个试一遍。
 *
 * 用法：node scripts/probe-download-filename.js
 */

const path = require('path');
const os = require('os');
const fs = require('fs');
const { launchExtensionContext, waitForExtensionServiceWorker } = require('./lib/chrome-runner');

const ROOT = path.join(__dirname, '..');
const EXT_DIR = process.env.MD_PROBE_EXT_DIR || path.join(ROOT, 'src');
const PROFILE = path.join(os.tmpdir(), `md-probe-fname-${Date.now()}`);

// 候选文件名：从最正常到最极端，看哪一类会触发 Invalid filename
const CANDIDATES = [
  ['纯 ASCII 对照', 'probe-ascii.md'],
  ['纯中文', '每日知识沉淀.md'],
  ['原始竖线未清洗', '每日知识沉淀 | 2026-07-01.md'],
  ['下划线替代竖线', '每日知识沉淀_2026-07-01.md'],
  ['零宽空格 U+200B', '每日知识沉淀\u200b2026.md'],
  ['零宽不连字 U+200C', '每日知识沉淀\u200c2026.md'],
  ['零宽连接符 U+200D', '每日知识沉淀\u200d2026.md'],
  ['BOM U+FEFF', '每日知识沉淀\ufeff2026.md'],
  ['左至右标记 U+200E', '每日知识沉淀\u200e2026.md'],
  ['软连字符 U+00AD', '每日知识沉淀\u00ad2026.md'],
  ['emoji 家 ZWJ 组合', '\u{1F468}\u200d\u{1F469}\u200d\u{1F467}.md'],
  ['emoji 普通', '每日知识沉淀🔥.md'],
  ['行首点', '.hidden.md'],
  ['行首斜杠', '/tmp/x.md'],
  ['含换行', '每日\n知识.md'],
  ['含制表符', '每日\t知识.md'],
  ['含全角竖线 ｜', '每日知识沉淀｜2026.md'],
  ['含半角问号', '每日知识沉淀?.md'],
  ['200 个中文字', '中'.repeat(200) + '.md'],
  ['255 字节 ASCII', 'a'.repeat(255) + '.md'],
  ['256 字节 ASCII', 'a'.repeat(256) + '.md'],
  ['300 字节 ASCII', 'a'.repeat(300) + '.md'],
  ['100 个中文字(300字节)', '中'.repeat(100) + '.md'],
];

async function main() {
  console.log('启动浏览器，扩展目录:', EXT_DIR);
  const { context, browser } = await launchExtensionContext({
    extDir: EXT_DIR,
    profileDir: PROFILE,
    headless: true
  });
  console.log('浏览器:', browser.label);

  const { sw, error } = await waitForExtensionServiceWorker(context, 25000);
  if (!sw) {
    console.error('❌', error);
    await context.close();
    process.exit(1);
  }

  const results = await sw.evaluate(async (candidates) => {
    const out = [];
    for (const [label, name] of candidates) {
      let verdict;
      // 用 data URL：MV3 Service Worker 里没有 URL.createObjectURL，
      // 这也是生产代码实际走的路径。
      const url = 'data:text/markdown;charset=utf-8,' + encodeURIComponent('probe');
      try {
        const id = await chrome.downloads.download({
          url,
          filename: name,
          conflictAction: 'uniquify',
          saveAs: false
        });
        verdict = { ok: true, downloadId: id };
        // 立刻取消，避免污染下载目录
        try { await chrome.downloads.cancel(id); } catch (_) {}
        try { await chrome.downloads.erase({ id }); } catch (_) {}
      } catch (e) {
        verdict = { ok: false, error: e && e.message ? e.message : String(e) };
      }
      out.push({ label, name, ...verdict });
    }
    return out;
  }, CANDIDATES);

  const pad = (s, n) => {
    // 按显示宽度粗略补齐（中文算 2 宽）
    const w = [...s].reduce((a, c) => a + (c.charCodeAt(0) > 255 ? 2 : 1), 0);
    return s + ' '.repeat(Math.max(0, n - w));
  };

  console.log('\n结果：');
  console.log(pad('场景', 20), pad('文件名', 34), '结论');
  console.log('-'.repeat(78));
  for (const r of results) {
    const shown = r.name.length > 30 ? r.name.slice(0, 28) + '…' : r.name;
    const safe = shown.replace(/[\u0000-\u001f\u200b]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    console.log(
      pad(r.label, 20),
      pad(safe, 34),
      r.ok ? '✅ OK' : `❌ ${r.error}`
    );
  }

  await context.close();
  try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (_) {}
}

main().catch((e) => {
  console.error('probe failed:', e);
  process.exit(1);
});
