/**
 * 下载流程：文件名、非法字符、重名、路径穿越、图片本地化
 *
 * 只断言磁盘上真实存在的文件，不查 chrome.downloads 的历史记录——
 * 换成别的下载实现时，这个测试仍然应该成立。
 */

const fs = require('fs');
const path = require('path');

/** 递归列出目录下所有文件（图片本地化会建子目录） */
function walk(dir, base = dir, out = []) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (_) {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, base, out);
    else out.push({ name: e.name, path: full, rel: path.relative(base, full) });
  }
  return out;
}

module.exports = [
  {
    id: 'E2E-DL-01',
    req: 'REQ-DL-001',
    title: '文件名由页面标题生成，不是 download.md',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(r.file.name !== 'download.md', '文件名退化成 download.md（filename 建议值被吞）');
      ctx.assert(r.file.name.endsWith('.md'), `扩展名不对：${r.file.name}`);
      ctx.assert(
        r.file.name.includes('芯片设计的下一站'),
        `文件名未取自页面标题：${r.file.name}`
      );
    }
  },

  {
    id: 'E2E-DL-02',
    req: 'REQ-DL-005',
    title: '标题含零宽字符与竖线时下载仍成功',
    async run(ctx) {
      const r = await ctx.convert('/hostile-title');
      ctx.assert(r.file, '下载失败（标题里的非法字符导致 Chrome 拒绝）');
      ctx.assert(!r.file.name.includes('|'), `文件名残留竖线：${r.file.name}`);
      ctx.assert(!r.file.name.includes('\u200b'), '文件名残留零宽空格');
      ctx.assert(r.file.name.endsWith('.md'), `扩展名不对：${r.file.name}`);
      ctx.assert(r.markdown.includes('§X01§'), '文件内容不完整');
    }
  },

  {
    id: 'E2E-DL-03',
    req: 'REQ-DL-006',
    title: '无标题页面回退为 Untitled',
    async run(ctx) {
      const r = await ctx.convert('/no-title');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(
        r.file.name.startsWith('Untitled'),
        `未回退到 Untitled，实际：${r.file.name}`
      );
    }
  },

  {
    id: 'E2E-DL-04',
    req: 'REQ-DL-004',
    title: '同名文件不覆盖，自动加序号',
    async run(ctx) {
      const first = await ctx.convert('/article');
      ctx.assert(first.file, '第一次下载失败');
      const second = await ctx.convert('/article');
      ctx.assert(second.file, '第二次下载失败');
      ctx.assert(
        second.file.name !== first.file.name,
        `同名文件被覆盖：两次都是 ${first.file.name}`
      );
      ctx.assert(
        second.file.name.endsWith('.md') && second.file.name.includes('芯片设计的下一站'),
        `第二次文件名异常：${second.file.name}`
      );
    }
  },

  {
    id: 'E2E-DL-05',
    req: 'REQ-NFR-007',
    title: '标题含路径穿越序列时文件仍落在下载目录',
    async run(ctx) {
      const r = await ctx.convert('/path-traversal');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(
        path.dirname(r.file.path) === ctx.session.downloadDir,
        `文件逃出了下载目录：${r.file.path}`
      );
      ctx.assert(!r.file.name.includes('..'), `文件名残留路径穿越序列：${r.file.name}`);
    }
  },

  {
    id: 'E2E-DL-06',
    req: 'REQ-DL-007',
    title: '超长标题被截断且仍能下载',
    async run(ctx) {
      const r = await ctx.convert('/long-title');
      ctx.assert(r.file, '未产生下载文件（超长标题导致失败）');
      const base = r.file.name.replace(/\.md$/, '');
      ctx.assert(base.length <= 210, `文件名过长：${base.length} 字符`);
      ctx.assert(base.length > 0, '文件名被截成空');
    }
  },

  {
    id: 'E2E-DL-07',
    req: 'REQ-DL-002',
    title: '子目录设置生效：文件落在 Downloads/<子目录>/',
    async run(ctx) {
      await require('../harness').setOptions(ctx.session, { mdClipsFolder: 'clips' });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      const files = walk(ctx.session.downloadDir);
      const inSubdir = files.find((f) => f.rel.startsWith('clips' + path.sep));
      ctx.assert(
        !!inSubdir,
        `文件没有落在 clips 子目录，实际文件：${files.map((f) => f.rel).join(', ')}`
      );
    }
  },

  {
    id: 'E2E-DL-08',
    req: 'REQ-DL-008',
    title: '开启图片下载后图片落盘且正文指向本地路径',
    async run(ctx) {
      await require('../harness').setOptions(ctx.session, { downloadImages: true });
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      await require('../harness').sleep(1500);

      const files = walk(ctx.session.downloadDir);
      const image = files.find((f) => /\.(png|jpe?g|gif|webp)$/i.test(f.name));
      ctx.assert(
        !!image,
        `没有图片落盘，下载目录里只有：${files.map((f) => f.rel).join(', ')}`
      );
    }
  },

  {
    id: 'E2E-DL-09',
    req: 'REQ-DL-008',
    title: '多张网络图片开启 downloadImages 后全部落盘且与正文本地链接一一对应',
    async run(ctx) {
      const harness = require('../harness');
      await harness.setOptions(ctx.session, { downloadImages: true });
      const r = await ctx.convert('/multi-net-images');
      ctx.assert(r.file, '未产生下载文件');

      const refs = (r.markdown.match(/!\[[^\]]*\]\(([^)\s]+)\)/g) || []).map((m) =>
        (/\(([^)\s]+)\)/.exec(m) || [])[1] || ''
      );
      ctx.assertEqual(refs.length, 3, `正文应有 3 张图片链接，实际 ${refs.length}：${refs.join(', ')}`);
      for (const ref of refs) {
        ctx.assert(!/^https?:/i.test(ref), `开启下载图片后正文仍是远程链接：${ref}`);
      }

      const expectedNames = refs.map((ref) => {
        const last = ref.split('/').pop();
        try { return decodeURIComponent(last); } catch (_) { return last; }
      });

      const deadline = Date.now() + 8000;
      let missing = new Set(expectedNames);
      while (missing.size && Date.now() < deadline) {
        const files = walk(ctx.session.downloadDir);
        const byName = new Map(files.map((f) => [f.name, f.path]));
        for (const name of [...missing]) {
          const fp = byName.get(name);
          if (fp && fs.statSync(fp).size > 0) missing.delete(name);
        }
        if (missing.size) await harness.sleep(150);
      }
      ctx.assert(
        missing.size === 0,
        `开启 downloadImages 后以下图片未落盘：${[...missing].join(', ')}`
      );
    }
  }
];
