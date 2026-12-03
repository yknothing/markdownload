/**
 * 入口流程：用户是怎么把这个扩展叫起来的
 *
 * 这一组是上一版最严重的盲区——旧 harness 在真实 popup 打不开时
 * 静默降级成后台标签页，还把同一条检查记为通过。
 * 现在真实 popup 打不开就是失败。
 */

const harness = require('../harness');

module.exports = [
  {
    id: 'E2E-ENTRY-01',
    req: 'REQ-ENTRY-001',
    title: '点击图标打开真实 action popup（不是后台标签页）',
    // 无头模式下 chrome.action.openPopup() 不产生页面事件（浏览器不渲染 popup 宿主），
    // 这是运行环境的限制，不是产品缺陷。所以这条必须有界面跑。
    requiresHeaded: true,
    async run(ctx) {
      await harness.openPage(ctx.session, ctx.sites.url('/article'));
      const popup = await harness.openActionPopup(ctx.session);

      ctx.assertEqual(popup.__surface, 'action-popup', '打开的入口不是真实 popup');
      const vp = popup.viewportSize();
      ctx.assert(
        vp && vp.width > 0 && vp.width <= 800,
        `popup 视口尺寸异常：${JSON.stringify(vp)}（真实 popup 应远窄于普通标签页）`
      );

      const state = await harness.waitForConversion(popup, { timeout: 30000 });
      ctx.assert(state.state === 'success', `真实 popup 里转换失败：${state.state} ${state.text}`);
    }
  },

  {
    id: 'E2E-ENTRY-02',
    req: 'REQ-ENTRY-003',
    title: '快捷键 Alt+Shift+D 直接下载当前页',
    async run(ctx) {
      const page = await harness.openPage(ctx.session, ctx.sites.url('/article'));
      const since = Date.now();
      await page.keyboard.press('Alt+Shift+D');

      const file = await harness.waitForNewFile(ctx.session.downloadDir, since, { timeout: 8000 });
      ctx.assert(file, '按下快捷键后 8 秒内没有产生任何文件（命令未被处理）');
    }
  },

  {
    id: 'E2E-ENTRY-03',
    req: 'REQ-ENTRY-002',
    title: '右键菜单「下载为 Markdown」直接落盘',
    manual: '浏览器原生右键菜单不在 DOM 内，Playwright 无法点击；需人工验证或改用命令层测试'
  }
];
