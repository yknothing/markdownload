/**
 * 韧性流程：受限页面、严格 CSP、异常、权限、时间预算
 *
 * 这些是「用户遇到问题时的体验」和「安全底线」，不属于主路径，
 * 但一旦破了，用户会直接失去信任。
 */

const fs = require('fs');
const path = require('path');
const harness = require('../harness');

// 权限基线：新增权限必须显式改这里并评审（例如新增 "webRequest" 就是危险信号）
const PERMISSION_BASELINE = [
  'activeTab',
  'clipboardWrite',
  'contextMenus',
  'downloads',
  'offscreen',
  'scripting',
  'storage'
];

module.exports = [
  {
    id: 'E2E-RES-01',
    req: 'REQ-NFR-001',
    title: '受限页面给出可读错误，不白屏不崩溃',
    async run(ctx) {
      const page = await harness.openPage(ctx.session, 'chrome://version');
      const popup = await harness.openPopup(ctx.session);
      const state = await harness.waitForConversion(popup, { timeout: 20000 });

      ctx.assert(
        state.state === 'error',
        `受限页面应报错，实际状态：${state.state}`
      );
      ctx.assert(state.text.length > 0, '错误状态没有可读文案');
      ctx.assert(!/undefined|\[object Object\]/.test(state.text), `错误文案不可读：${state.text}`);
    }
  },

  {
    id: 'E2E-RES-02',
    req: 'REQ-NFR-002',
    title: '严格 CSP 站点仍能抓取正文',
    async run(ctx) {
      const r = await ctx.convert('/csp');
      ctx.assert(r.state.state === 'success', `CSP 站点转换失败：${r.state.text}`);
      ctx.assert(r.markdown.includes('§C01§'), 'CSP 站点正文缺失');
    }
  },

  {
    id: 'E2E-RES-03',
    req: 'REQ-NFR-005',
    title: '正常抓取流程不产生未捕获异常',
    async run(ctx) {
      const page = await harness.openPage(ctx.session, ctx.sites.url('/article'));
      const popup = await harness.openPopup(ctx.session);

      const pageErrors = [];
      popup.on('pageerror', (e) => pageErrors.push(e.message));

      const state = await harness.waitForConversion(popup, { timeout: 30000 });
      ctx.assert(state.state === 'success', `转换失败：${state.text}`);
      ctx.assert(pageErrors.length === 0, `出现未捕获异常：${pageErrors.join(' | ')}`);
    }
  },

  {
    id: 'E2E-RES-04',
    req: 'REQ-NFR-006',
    title: '扩展权限集合与基线一致',
    async run(ctx) {
      const manifestPath = path.resolve(__dirname, '../../dist/chrome/manifest.json');
      const mf = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const actual = [...(mf.permissions || [])].sort();
      ctx.assertEqual(
        JSON.stringify(actual),
        JSON.stringify(PERMISSION_BASELINE),
        'manifest 权限集合发生变化（新增权限需要显式评审）'
      );
    }
  },

  {
    id: 'E2E-REL-01',
    req: 'REQ-NFR-008',
    title: 'Popup 版本号来自已加载扩展的 manifest',
    async run(ctx) {
      const manifestPath = path.resolve(__dirname, '../../dist/chrome/manifest.json');
      const packed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).version;
      const popup = await harness.openPopupTab(ctx.session);
      await popup.waitForFunction(() => {
        const el = document.getElementById('extension-version');
        return !!(el && /^v\d+\.\d+\.\d+$/.test((el.textContent || '').trim()));
      }, { timeout: 8000 });
      const shown = (await popup.locator('#extension-version').innerText()).trim();
      const runtime = await popup.evaluate(() => {
        const manifest = chrome.runtime && chrome.runtime.getManifest && chrome.runtime.getManifest();
        return manifest && manifest.version;
      });
      ctx.assertEqual(shown, `v${packed}`, 'popup 文本与打包 manifest 不一致');
      ctx.assertEqual(runtime, packed, '运行时 manifest 与打包文件不一致');
    }
  },

  {
    id: 'E2E-RES-05',
    req: 'REQ-NFR-004',
    title: '400 块文档的转换在时间预算内完成',
    async run(ctx) {
      const started = Date.now();
      const r = await ctx.convert('/doc-400', { download: false, waitTimeout: 60000 });
      const elapsed = Date.now() - started;
      ctx.assert(r.state.state === 'success', `转换失败：${r.state.text}`);
      ctx.assert(elapsed < 30000, `转换耗时 ${elapsed}ms，超过 30 秒预算`);
    }
  }
];
