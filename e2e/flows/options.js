/**
 * 选项契约流程：改设置 → 输出必须随之改变
 *
 * 这一组是「可配置」这个卖点的底线。选项页有 48 个控件，
 * 但只要有一个控件改了输出不变，用户就会认为整个设置页是假的。
 */

const harness = require('../harness');

module.exports = [
  {
    id: 'E2E-OPT-01',
    req: 'REQ-OPT-001',
    title: '选项改动持久化：重载选项页后仍保留',
    async run(ctx) {
      const page = await harness.openOptionsPage(ctx.session);

      // 用户点的是 label（input 被 CSS 设成 visibility:hidden）
      const changed = await harness.chooseOption(page, 'setext');
      ctx.assert(changed, '点击 Setext 选项后控件没有变成选中状态，设置页点不动');

      await harness.sleep(800);
      await page.reload({ waitUntil: 'domcontentloaded' });

      // 选项页是异步回填的，等它把值写回控件
      let checked = false;
      for (let i = 0; i < 40; i++) {
        checked = await page.locator('#setext').isChecked().catch(() => false);
        if (checked) break;
        await harness.sleep(100);
      }
      await page.close().catch(() => {});
      ctx.assert(checked, '重载后 headingStyle 没有回到 setext，选项未持久化');
    }
  },

  {
    id: 'E2E-OPT-02',
    req: 'REQ-OPT-002',
    title: 'headingStyle=setext 时一级标题变为下划线式',
    async run(ctx) {
      await harness.setOptions(ctx.session, { headingStyle: 'setext' });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(/^={3,}$/m.test(r.markdown), '没有出现 ===== 形式的标题下划线');
    }
  },

  {
    id: 'E2E-OPT-03',
    req: 'REQ-OPT-003',
    title: 'bulletListMarker 改变时列表符号随之改变',
    async run(ctx) {
      await harness.setOptions(ctx.session, { bulletListMarker: '*' });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(/^\s*\*\s+\S/m.test(r.markdown), '列表符号没有变成 *');
      ctx.assert(!/^\s*-\s+\S/m.test(r.markdown), '输出里仍然有 - 列表符号');
    }
  },

  {
    id: 'E2E-OPT-04',
    req: 'REQ-OPT-005',
    title: 'imageStyle=noImage 时图片整体消失',
    async run(ctx) {
      await harness.setOptions(ctx.session, { imageStyle: 'noImage' });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(!r.markdown.includes('!['), '图片没有被移除');
    }
  },

  {
    id: 'E2E-OPT-05',
    req: 'REQ-OPT-007',
    title: 'turndownEscape=false 时不再转义行首数字点',
    async run(ctx) {
      await harness.setOptions(ctx.session, { turndownEscape: false });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(r.markdown.includes('1. 第一步'), '正文里的 "1. 第一步" 被改写');
      ctx.assert(!r.markdown.includes('1\\.'), '仍然存在反斜杠转义');
    }
  },

  {
    id: 'E2E-OPT-06',
    req: 'REQ-CONV-013',
    title: 'linkStyle=referenced 时链接转为脚注式',
    async run(ctx) {
      await harness.setOptions(ctx.session, { linkStyle: 'referenced' });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(/\[\d+\]:\s*http/.test(r.markdown), '没有出现脚注式链接定义');
    }
  },

  {
    id: 'E2E-OPT-07',
    req: 'REQ-OPT-006',
    title: 'includeTemplate 开启时 frontmatter 拼接到文件开头',
    async run(ctx) {
      await harness.setOptions(ctx.session, {
        includeTemplate: true,
        frontmatter: '---\ncreated: TEST-FM-MARKER\n---'
      });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(r.markdown.includes('TEST-FM-MARKER'), 'frontmatter 没有出现在文件里');
      ctx.assert(
        r.markdown.trimStart().startsWith('---'),
        `文件开头不是 frontmatter，实际：${r.markdown.slice(0, 40)}`
      );
    }
  },

  {
    id: 'E2E-OPT-08',
    req: 'REQ-OPT-004',
    title: 'codeBlockStyle=indented 时代码块转为四空格缩进',
    async run(ctx) {
      await harness.setOptions(ctx.session, { codeBlockStyle: 'indented' });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(!r.markdown.includes('```'), '仍然输出围栏代码块');
      ctx.assert(/^ {4}function hello/m.test(r.markdown), '代码没有变成四空格缩进');
    }
  },

  {
    id: 'E2E-OPT-09',
    req: 'REQ-CONV-014',
    title: 'linkStyle=stripLinks 时只保留链接文字',
    async run(ctx) {
      await harness.setOptions(ctx.session, { linkStyle: 'stripLinks' });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(!r.markdown.includes(']('), '链接语法仍然存在');
      ctx.assert(r.markdown.includes('站内相对链接'), '链接文字丢失');
    }
  }
];
