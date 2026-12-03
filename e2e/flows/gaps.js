/**
 * 缺口轨道：文档承诺了、代码里没有
 *
 * 这一组的用例**必须失败**。它们的存在意义不是"证明现在不行"，
 * 而是把承诺写成可执行断言——重构把那块补齐时，用例会自己变绿，
 * 运行器再提示"缺口用例意外通过，请更新需求状态"。
 *
 * 每条都带 expectFailure：失败原因必须匹配「缺功能」的那句话。
 * 否则测试自己写崩了（比如页面都没打开）也会显示成"预期内的红"，
 * 那就等于用红色掩盖问题。
 */

const harness = require('../harness');

module.exports = [
  {
    id: 'E2E-GAP-01',
    req: 'REQ-META-001',
    title: '标题模板支持变量替换',
    expectFailure: /标题模板(变量未被替换|没有生效)/,
    async run(ctx) {
      await harness.setOptions(ctx.session, { title: '{pageTitle}-{date:YYYYMMDD}' });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');

      const name = r.file.name;
      ctx.assert(!name.includes('{'), `标题模板变量未被替换，文件名仍是模板原文：${name}`);
      ctx.assert(/\d{8}/.test(name), `标题模板没有生效（文件名里没有日期）：${name}`);
      ctx.assert(
        name.startsWith('芯片设计的下一站'),
        `标题模板没有用页面标题填充：${name}`
      );
    }
  },

  {
    id: 'E2E-GAP-02',
    req: 'REQ-META-002',
    title: 'frontmatter 渲染后拼接到文件开头',
    expectFailure: /文件开头没有 frontmatter/,
    async run(ctx) {
      await harness.setOptions(ctx.session, {
        includeTemplate: true,
        frontmatter: '---\ntitle: {pageTitle}\nsource: {baseURI}\n---\n'
      });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');

      const head = r.markdown.trimStart().slice(0, 40);
      ctx.assert(
        r.markdown.trimStart().startsWith('---'),
        `文件开头没有 frontmatter，实际开头：${JSON.stringify(head)}`
      );
      ctx.assert(!r.markdown.includes('{pageTitle}'), 'frontmatter 里的变量没有被替换');
    }
  },

  {
    id: 'E2E-GAP-03',
    req: 'REQ-META-003',
    title: 'backmatter 追加到文件末尾',
    expectFailure: /文件末尾没有 backmatter/,
    async run(ctx) {
      await harness.setOptions(ctx.session, {
        includeTemplate: true,
        backmatter: '\n\n<!-- 由 MarkDownload 生成 -->\n'
      });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');

      const tail = r.markdown.trimEnd().slice(-40);
      ctx.assert(
        r.markdown.trimEnd().endsWith('<!-- 由 MarkDownload 生成 -->'),
        `文件末尾没有 backmatter，实际结尾：${JSON.stringify(tail)}`
      );
    }
  },

  {
    id: 'E2E-GAP-04',
    req: 'REQ-CAP-008',
    title: '只剪藏选中文本',
    expectFailure: /没有只剪藏选区/,
    async run(ctx) {
      const page = await harness.openPage(ctx.session, ctx.sites.url('/article'));
      // 选中第一段正文
      await page.evaluate(() => {
        const p = [...document.querySelectorAll('article p')].find((el) =>
          el.textContent.includes('§P01§')
        );
        const range = document.createRange();
        range.selectNodeContents(p);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      });

      const popup = await harness.openPopup(ctx.session);
      const state = await harness.waitForConversion(popup, { timeout: 30000 });
      const preview = await harness.previewText(popup);

      await popup.close().catch(() => {});
      await page.close().catch(() => {});

      ctx.assert(state.state === 'success', `转换未成功：${state.state} ${state.text}`);
      ctx.assert(preview.includes('§P01§'), '预览里连选中内容都没有');
      ctx.assert(
        !preview.includes('§P04§'),
        `没有只剪藏选区：选中第一段，但预览里出现了最后一段 §P04§`
      );
    }
  },

  {
    id: 'E2E-GAP-05',
    req: 'REQ-DL-003',
    title: 'saveAs 开启时弹出系统保存对话框',
    manual: '系统保存对话框是浏览器原生窗口，Playwright 无法点击；需人工验证'
  },

  {
    id: 'E2E-GAP-06',
    req: 'REQ-ENTRY-004',
    title: '快捷键 Alt+Shift+C 把当前页复制为 Markdown 到剪贴板',
    expectFailure: /快捷键没有把 Markdown 写进剪贴板/,
    async run(ctx) {
      const page = await harness.openPage(ctx.session, ctx.sites.url('/article'));
      await ctx.session.context
        .grantPermissions(['clipboard-read', 'clipboard-write'], { origin: ctx.sites.origin })
        .catch(() => {});

      await page.keyboard.press('Alt+Shift+C');
      await harness.sleep(1500);

      const clip = await page
        .evaluate(async () => {
          try {
            return await navigator.clipboard.readText();
          } catch (_) {
            return '';
          }
        })
        .catch(() => '');

      await page.close().catch(() => {});
      ctx.assert(
        clip && clip.includes('§P01§'),
        `快捷键没有把 Markdown 写进剪贴板（读到 ${clip.length} 字符）`
      );
    }
  }
];
