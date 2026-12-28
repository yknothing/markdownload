/**
 * 文档型页面流程：虚拟滚动、Shadow DOM、长文档、合法重复、懒加载图片
 *
 * 这一组对应用户真实报障过的两类站点：飞书（虚拟滚动）与 MDN（Shadow DOM）。
 */

const fs = require('fs');
const path = require('path');
const harness = require('../harness');

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** 预览标题上的「正文 N 字」。匹配不到说明口径又变了。 */
function shownProseChars(label) {
  const matched = String(label || '').match(/正文\s+(\d+)\s+字/);
  return matched ? Number(matched[1]) : null;
}

/** 统计某个标记在文本中出现的次数 */
function count(text, marker) {
  return (text.split(marker).length - 1);
}

/** 找出所有 §Bxx§ 标记 */
function blockMarkers(text) {
  return [...new Set((text.match(/§B\d{2,3}§/g) || []))];
}

function assertNoInlineImage(ctx, text, where) {
  ctx.assert(!String(text || '').includes('data:image'), `${where}里仍然是整段 data URL`);
  ctx.assert(!String(text || '').includes('blob:'), `${where}里仍然是 blob 地址`);
}

function localImageNames(markdown) {
  const refs = markdown.match(/!\[[^\]]*\]\(([^)\s]+)\)/g) || [];
  const names = [];
  for (const ref of refs) {
    const url = (/\(([^)\s]+)\)/.exec(ref) || [])[1] || '';
    if (/^https?:/i.test(url) || url.startsWith('//') || url.startsWith('data:') || url.startsWith('blob:')) {
      continue;
    }
    const last = url.split('/').pop();
    let name = last;
    try { name = decodeURIComponent(last); } catch (_) { name = last; }
    if (/\.(png|jpe?g|gif|webp|svg)$/i.test(name)) names.push(name);
  }
  return names;
}

function localImageRefs(markdown) {
  const refs = markdown.match(/!\[[^\]]*\]\(([^)\s]+)\)/g) || [];
  const out = [];
  for (const ref of refs) {
    const url = (/\(([^)\s]+)\)/.exec(ref) || [])[1] || '';
    if (/^https?:/i.test(url) || url.startsWith('//') || url.startsWith('data:') || url.startsWith('blob:')) {
      continue;
    }
    let decoded = url;
    try { decoded = decodeURIComponent(url); } catch (_) {}
    if (/\.(png|jpe?g|gif|webp|svg)$/i.test(decoded)) out.push(decoded);
  }
  return out;
}

function assertValidImageFile(ctx, filePath) {
  const buf = fs.readFileSync(filePath);
  ctx.assert(buf.length > 0, `图片文件为空：${filePath}`);
  if (/\.png$/i.test(filePath)) {
    const sig = buf.slice(0, 4).toString('hex');
    ctx.assertEqual(sig, '89504e47', `PNG 文件头损坏（${filePath}）：${sig}`);
  } else if (/\.svg$/i.test(filePath)) {
    const text = buf.toString('utf8');
    ctx.assert(text.includes('<svg') && text.includes('</svg>'), `SVG 文件内容无效：${filePath}`);
  }
}

function imageFileNamed(dir, name) {
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let names = [];
    try { names = fs.readdirSync(current); } catch (_) { continue; }
    for (const entry of names) {
      const full = path.join(current, entry);
      let st;
      try { st = fs.statSync(full); } catch (_) { continue; }
      if (st.isDirectory()) stack.push(full);
      else if (entry === name && st.size > 0) return full;
    }
  }
  return '';
}

async function assertLocalImagesExist(ctx, markdown, dir) {
  const names = localImageNames(markdown);
  ctx.assert(names.length > 0, '正文里没有落成文件的图片链接');
  const deadline = Date.now() + 8000;
  const missing = new Set(names);
  while (missing.size && Date.now() < deadline) {
    for (const name of [...missing]) {
      if (imageFileNamed(dir, name)) missing.delete(name);
    }
    if (missing.size) await harness.sleep(150);
  }
  ctx.assert(missing.size === 0, `正文写了这些文件，下载目录里没有：${[...missing].join(', ')}`);
  return names;
}

/** 等虚拟列表把当前滚动位置的块挂稳。返回滚动位置。 */
async function placeVirtual(page, where) {
  await page.waitForFunction(() => {
    const s = document.getElementById('doc-scroll');
    return !!(s && s.scrollHeight > s.clientHeight + 40 && s.querySelector('[data-block-id]'));
  });
  return page.evaluate(async (where) => {
    const s = document.getElementById('doc-scroll');
    const ids = () => [...s.querySelectorAll('[data-block-id]')].map((n) => n.getAttribute('data-block-id'));
    async function settle() {
      let last = '';
      let stable = 0;
      const start = Date.now();
      while (Date.now() - start < 2500) {
        const now = ids().join(',');
        if (now && now === last) {
          stable += 1;
          if (stable >= 3) return;
        } else {
          stable = 0;
        }
        last = now;
        await new Promise((r) => setTimeout(r, 80));
      }
    }
    const max = s.scrollHeight - s.clientHeight;
    const top = where === 'bottom' ? max : where === 'middle' ? max / 2 : 0;
    s.scrollTop = top;
    await settle();
    return s.scrollTop;
  }, where);
}

module.exports = [
  {
    id: 'E2E-DOC-01',
    req: 'REQ-CAP-003',
    title: '虚拟滚动文档抓全：30 块全部出现在文件里',
    async run(ctx) {
      const r = await ctx.convert('/doc-virtualized');
      ctx.assert(r.file, '未产生下载文件');
      const found = blockMarkers(r.markdown);
      ctx.assertEqual(found.length, 30, `只抓到 ${found.length} 块（应为 30 块）`);

      const missing = [];
      for (let i = 1; i <= 30; i++) {
        const tag = `§B${String(i).padStart(2, '0')}§`;
        if (!r.markdown.includes(tag)) missing.push(tag);
      }
      ctx.assert(missing.length === 0, `缺失块：${missing.join(', ')}`);
    }
  },

  {
    id: 'E2E-DOC-02',
    req: 'REQ-CAP-002',
    title: '虚拟滚动文档的侧栏目录不得进入正文',
    async run(ctx) {
      const r = await ctx.convert('/doc-virtualized');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(!r.markdown.includes('§DECOY-TOC§'), '侧栏目录项一泄漏');
      ctx.assert(!r.markdown.includes('§DECOY-TOC2§'), '侧栏目录项二泄漏');
    }
  },

  {
    id: 'E2E-DOC-03',
    req: 'REQ-CAP-009',
    title: '抓取结束后页面滚动位置还原',
    async run(ctx) {
      const { session, sites } = ctx;
      const page = await harness.openPage(session, sites.url('/doc-virtualized'));

      await page.evaluate(() => {
        const s = document.getElementById('doc-scroll');
        s.scrollTop = Math.round((s.scrollHeight - s.clientHeight) / 2);
      });
      await harness.sleep(300);
      const before = await page.evaluate(() => document.getElementById('doc-scroll').scrollTop);
      ctx.assert(before > 0, `前置条件失败：滚动位置未生效（${before}）`);

      const popup = await harness.openPopup(session);
      await harness.waitForConversion(popup);

      const after = await page.evaluate(() => document.getElementById('doc-scroll').scrollTop);
      ctx.assert(
        Math.abs(after - before) <= 2,
        `滚动位置未还原：抓取前 ${before}，抓取后 ${after}`
      );
    }
  },

  {
    id: 'E2E-DOC-04',
    req: 'REQ-CAP-004',
    title: '静态长文档不重复不丢块：200 块各出现一次',
    async run(ctx) {
      const r = await ctx.convert('/doc-long', { waitTimeout: 60000 });
      ctx.assert(r.file, '未产生下载文件');
      const found = blockMarkers(r.markdown);
      ctx.assertEqual(found.length, 200, `只抓到 ${found.length} 块（应为 200 块）`);

      const dup = found.filter((tag) => count(r.markdown, tag) > 1);
      ctx.assert(dup.length === 0, `以下块出现多次：${dup.slice(0, 5).join(', ')}`);
    }
  },

  {
    id: 'E2E-DOC-05',
    req: 'REQ-CAP-005',
    title: 'Shadow DOM 内的正文被抓取',
    async run(ctx) {
      const r = await ctx.convert('/doc-shadow');
      ctx.assert(r.file, '未产生下载文件');
      for (const tag of ['§SH01§', '§SH02§', '§SH03§', '§SH04§']) {
        ctx.assert(r.markdown.includes(tag), `shadow root 内容缺失：${tag}`);
      }
      ctx.assert(r.markdown.includes('const shadow = true;'), 'shadow 里的代码块内容缺失');
    }
  },

  {
    id: 'E2E-DOC-11',
    req: 'REQ-CAP-005',
    title: 'slot 投影和空影子壳里的正文要留下',
    async run(ctx) {
      const r = await ctx.convert('/doc-slot');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(r.markdown.includes('§SLOT§'), 'slot 投影的正文缺失');
      ctx.assert(r.markdown.includes('§EMPTYSHADOW§'), '空 shadow root 后面的 light DOM 正文缺失');
    }
  },

  {
    id: 'E2E-DOC-14',
    req: 'REQ-CONV-015',
    title: '标题、列表和高亮块的符号必须跟句子在同一行',
    async run(ctx) {
      const r = await ctx.convert('/doc-block-types');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(/^## §H§ 第三层：运行后审计$/m.test(r.markdown), '标题没有收成二级标题');
      ctx.assert(/^[-*+]\s+§B§ 日志是否完整？$/m.test(r.markdown), '无序列表的句子和符号拆开了');
      ctx.assert(/^\d+\.\s+§O§ 范式演进$/m.test(r.markdown), '有序列表的句子和序号拆开了');
      ctx.assert(/💡\s*§C§ 来源说明/.test(r.markdown), '高亮块的图标和正文拆开了');
      ctx.assert(/^>?\s*[-*+]\s+§INNER§ 高亮里的列表$/m.test(r.markdown), '外层高亮块把里面的列表挤没了');
      ctx.assert(!/^•\s*$/m.test(r.markdown), '单独成行的项目符号还在');
      ctx.assert(r.markdown.includes('§TAIL§'), '普通段落缺失');
    }
  },

  {
    id: 'E2E-DOC-13',
    req: 'REQ-CAP-011',
    title: '包在外壳 class 里的正文块和按钮单元格要留下',
    async run(ctx) {
      const r = await ctx.convert('/doc-block-chrome');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(r.markdown.includes('§CALLOUT§'), '高亮块正文缺失');
      ctx.assert(r.markdown.includes('§CELL§'), '按钮单元格正文缺失');
      ctx.assert(r.markdown.includes('§GRID§'), '无表头表格的单元格缺失');
      ctx.assert(/^\|[ \t]*§GRID§/m.test(r.markdown), '无表头表格没有转成 GFM');
      ctx.assert(!r.markdown.includes('<table'), '表格被原样留成 HTML');
      ctx.assert(r.markdown.includes('§KEPT§'), '外壳 class 包住的正文块缺失');
      ctx.assert(r.markdown.includes('§SHORT§'), '普通段落缺失');
      ctx.assert(!r.markdown.includes('§DECOY§'), '侧栏泄漏');
      ctx.assert(!r.markdown.includes('§CHROME§'), '分享按钮泄漏');
    }
  },

  {
    id: 'E2E-DOC-12',
    req: 'REQ-CAP-003',
    title: '虚拟列表 DOM 追加顺序不等于阅读顺序',
    async run(ctx) {
      const r = await ctx.convert('/doc-order', { waitTimeout: 60000 });
      ctx.assert(r.file, '未产生下载文件');
      const positions = ['§ORD-A§', '§ORD-B§', '§ORD-C§', '§ORD-D§'].map((tag) => r.markdown.indexOf(tag));
      ctx.assert(positions.every((p) => p >= 0), `有块缺失：${positions.join(',')}`);
      const ordered = positions.every((p, i) => i === 0 || p > positions[i - 1]);
      ctx.assert(ordered, `阅读顺序错了：${positions.join(',')}`);
    }
  },

  {
    id: 'E2E-DOC-06',
    req: 'REQ-CAP-005',
    title: '未渲染的 light DOM 不得混入正文',
    async run(ctx) {
      const r = await ctx.convert('/doc-shadow');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(!r.markdown.includes('§DECOY-LIGHT§'), '没有 slot 的 light DOM 子节点被混入');
    }
  },

  {
    id: 'E2E-DOC-07',
    req: 'REQ-CAP-006',
    title: '合法的重复段落原样保留三份',
    async run(ctx) {
      const r = await ctx.convert('/doc-duplicates');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assertEqual(count(r.markdown, '§DUP§'), 3, '合法重复被去重删除了');
    }
  },

  {
    id: 'E2E-DOC-08',
    req: 'REQ-CAP-007',
    title: '懒加载图片取真实地址而不是占位图',
    async run(ctx) {
      const r = await ctx.convert('/lazy-images');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(
        r.markdown.includes(`${ctx.sites.origin}/img/real.png`),
        `图片未取真实地址，实际：${r.markdown.match(/!\[[^\]]*\]\([^)]*\)/g) || '无图片'}`
      );
      ctx.assert(!r.markdown.includes('placeholder.gif'), '图片仍然指向占位图');
    }
  },

  {
    id: 'E2E-DOC-16',
    req: 'REQ-CONV-016',
    title: '有网络地址时不用 data URL，只有长位图时不把 base64 写进正文',
    async run(ctx) {
      const r = await ctx.convert('/doc-image-urls');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(
        r.markdown.includes(`${ctx.sites.origin}/img/real.png`),
        `双地址图片没有用网络地址：${(r.markdown.match(/!\[[^\]]*\]\([^)]{0,80}/g) || []).join(' | ')}`
      );
      assertNoInlineImage(ctx, r.preview, '预览');
      assertNoInlineImage(ctx, r.markdown, '文件');
      ctx.assert(
        /!\[[^\]]*只有位图[^\]]*\]\([^)\s]+\.png\)/.test(r.markdown),
        '只有位图的图片没有收成短文件名'
      );
      await assertLocalImagesExist(ctx, r.markdown, ctx.session.downloadDir);
    }
  },

  {
    id: 'E2E-DOC-17',
    req: 'REQ-CONV-017',
    title: 'blob 图片收成文件，不把临时地址写进正文',
    async run(ctx) {
      const { session, sites } = ctx;
      const page = await harness.openPage(session, sites.url('/doc-blob-image'));
      await page.waitForFunction(() => {
        const img = document.querySelector('#shot');
        return !!(img && img.complete && img.naturalWidth > 0 && String(img.src).startsWith('blob:'));
      }, { timeout: 5000 });
      const popup = await harness.openPopup(session);
      await harness.waitForConversion(popup);
      const downloaded = await harness.downloadAndWait(session, popup);
      try {
        ctx.assert(downloaded.file, '未产生下载文件');
        const markdown = downloaded.file.content;
        const preview = await harness.previewText(popup);
        assertNoInlineImage(ctx, preview, '预览');
        assertNoInlineImage(ctx, markdown, '文件');
        ctx.assert(markdown.includes('临时位图'), '图片说明丢失');
        await assertLocalImagesExist(ctx, markdown, session.downloadDir);
      } finally {
        await popup.close().catch(() => {});
        await page.close().catch(() => {});
      }
    }
  },

  {
    id: 'E2E-DOC-10',
    req: 'REQ-CAP-003',
    title: '飞书形态虚拟列表：异步换块且侧栏更吵，30 块全部入文',
    async run(ctx) {
      const r = await ctx.convert('/doc-feishu', { waitTimeout: 60000 });
      ctx.assert(r.file, '未产生下载文件');
      const found = blockMarkers(r.markdown);
      ctx.assertEqual(found.length, 30, `只抓到 ${found.length} 块（应为 30 块）`);

      const missing = [];
      for (let i = 1; i <= 30; i++) {
        const tag = `§B${String(i).padStart(2, '0')}§`;
        if (!r.markdown.includes(tag)) missing.push(tag);
      }
      ctx.assert(missing.length === 0, `缺失块：${missing.join(', ')}`);
      ctx.assert(!r.markdown.includes('§DECOY-TOC§'), '侧栏目录进入了正文');
      ctx.assert(!r.markdown.includes('§DECOY-TOOL§'), '文档工具条进入了正文');
    }
  },

  {
    id: 'E2E-DOC-15',
    req: 'REQ-CAP-012',
    title: '视口停在底部且预渲染区宽于一步时，仍然抓全',
    async run(ctx) {
      const { session, sites } = ctx;
      const page = await harness.openPage(session, sites.url('/doc-feishu-bottom'));
      const before = await placeVirtual(page, 'bottom');
      const hostile = await page.evaluate(async () => {
        const s = document.getElementById('doc-scroll');
        const ids = () => [...s.querySelectorAll('[data-block-id]')].map((n) => n.getAttribute('data-block-id'));
        async function settle() {
          let last = '';
          let stable = 0;
          const start = Date.now();
          while (Date.now() - start < 2500) {
            const now = ids().join(',');
            if (now && now === last) {
              stable += 1;
              if (stable >= 3) return;
            } else {
              stable = 0;
            }
            last = now;
            await new Promise((r) => setTimeout(r, 80));
          }
        }
        const atBottom = ids();
        const firstMounted = s.innerText.includes('§B01§');
        const step = Math.max(160, Math.floor(s.clientHeight * 0.75));
        const bottom = s.scrollTop;
        s.scrollTop = Math.max(0, bottom - step);
        await settle();
        const unchanged = atBottom.join(',') === ids().join(',');
        s.scrollTop = s.scrollHeight;
        await settle();
        return { firstMounted, unchanged, step, stillAtBottom: s.scrollTop };
      });
      ctx.assert(before > 1000, `前置条件失败：没有停在底部（${before}）`);
      ctx.assert(
        !hostile.firstMounted,
        '夹具不成立：停在底部时第一块已经挂上，一步探测测不到「缓冲区内没有新块」'
      );
      ctx.assert(
        hostile.unchanged,
        `夹具不成立：往回走 ${hostile.step}px 就换了块，这条用例会假绿`
      );

      const popup = await harness.openPopup(session);
      await harness.waitForConversion(popup, { timeout: 60000 });
      const downloaded = await harness.downloadAndWait(session, popup);
      const markdown = downloaded.file ? downloaded.file.content : '';

      try {
        ctx.assert(downloaded.file, '未产生下载文件');
        ctx.assert(markdown.includes('§B01§'), '停在底部时丢掉了第一块');
        ctx.assert(markdown.includes('§B30§'), '停在底部时丢掉了最后一块');
        const found = blockMarkers(markdown);
        ctx.assertEqual(found.length, 30, `只抓到 ${found.length} 块（应为 30 块）`);
        ctx.assert(!markdown.includes('§DECOY-TOC§'), '侧栏目录进入了正文');
        ctx.assert(!markdown.includes('§DECOY-TOOL§'), '文档工具条进入了正文');
        const after = await page.evaluate(() => document.getElementById('doc-scroll').scrollTop);
        ctx.assert(Math.abs(after - before) <= 2, `滚动位置未还原：抓取前 ${before}，抓取后 ${after}`);
      } finally {
        await popup.close().catch(() => {});
        await page.close().catch(() => {});
      }
    }
  },

  {
    id: 'E2E-DOC-09',
    req: 'REQ-CAP-010',
    title: '400 块长文档在时间预算内完成',
    async run(ctx) {
      const started = Date.now();
      const r = await ctx.convert('/doc-400', { waitTimeout: 60000 });
      const elapsed = Date.now() - started;
      ctx.assert(r.file, `未产生下载文件（耗时 ${elapsed}ms）`);
      ctx.assert(elapsed < 30000, `耗时 ${elapsed}ms，超过 30 秒预算`);
      ctx.assert(blockMarkers(r.markdown).length >= 390, '长文档抓取块数明显不足');
    }
  },

  {
    id: 'E2E-DOC-18',
    req: 'REQ-CAP-012',
    title: '停在中段时，粘性预渲染文档仍然抓全并还原位置',
    async run(ctx) {
      const { session, sites } = ctx;
      const page = await harness.openPage(session, sites.url('/doc-feishu-bottom'));
      const before = await placeVirtual(page, 'middle');
      ctx.assert(before > 400, `前置条件失败：没有停在中段（${before}）`);

      const popup = await harness.openPopup(session);
      await harness.waitForConversion(popup, { timeout: 60000 });
      const downloaded = await harness.downloadAndWait(session, popup);
      const markdown = downloaded.file ? downloaded.file.content : '';
      try {
        ctx.assert(downloaded.file, '未产生下载文件');
        const missing = [];
        for (let i = 1; i <= 30; i++) {
          const tag = `§B${String(i).padStart(2, '0')}§`;
          if (!markdown.includes(tag)) missing.push(tag);
        }
        ctx.assert(missing.length === 0, `停在中段时缺块：${missing.join(', ')}`);
        ctx.assert(!markdown.includes('§DECOY-TOC§'), '侧栏目录进入了正文');
        ctx.assert(!markdown.includes('§DECOY-TOOL§'), '文档工具条进入了正文');
        const after = await page.evaluate(() => document.getElementById('doc-scroll').scrollTop);
        ctx.assert(Math.abs(after - before) <= 2, `滚动位置未还原：抓取前 ${before}，抓取后 ${after}`);
      } finally {
        await popup.close().catch(() => {});
        await page.close().catch(() => {});
      }
    }
  },

  {
    id: 'E2E-DOC-19',
    req: 'REQ-CAP-012',
    title: '同一篇粘性文档，从顶部和从底部抓到的块集合相同',
    async run(ctx) {
      async function clip(where) {
        const page = await harness.openPage(ctx.session, ctx.sites.url('/doc-feishu-bottom'));
        await placeVirtual(page, where);
        const popup = await harness.openPopup(ctx.session);
        await harness.waitForConversion(popup, { timeout: 60000 });
        const downloaded = await harness.downloadAndWait(ctx.session, popup);
        const markdown = downloaded.file ? downloaded.file.content : '';
        await popup.close().catch(() => {});
        await page.close().catch(() => {});
        ctx.assert(downloaded.file, `从${where}抓取未产生下载文件`);
        return blockMarkers(markdown).sort();
      }

      const fromTop = await clip('top');
      const fromBottom = await clip('bottom');
      ctx.assertEqual(fromTop.length, 30, `从顶部只抓到 ${fromTop.length} 块`);
      ctx.assertEqual(fromBottom.join(','), fromTop.join(','), `底部块集合与顶部不一致：底部 ${fromBottom.length} 块`);
    }
  },

  {
    id: 'E2E-DOC-20',
    req: 'REQ-CAP-009',
    title: '普通长文停在底部再剪，开头还在，阅读位置还原',
    async run(ctx) {
      let before = 0;
      const r = await ctx.convert('/doc-long', {
        waitTimeout: 60000,
        prepare: async (page) => {
          before = await page.evaluate(() => {
            const s = document.scrollingElement;
            s.scrollTop = s.scrollHeight;
            return s.scrollTop;
          });
        }
      });
      try {
        ctx.assert(before > 1000, `前置条件失败：没有停在底部（${before}）`);
        ctx.assert(r.file, '未产生下载文件');
        ctx.assert(r.markdown.includes('§B01§'), '停在底部的普通长文丢掉了第一段');
        ctx.assert(r.markdown.includes('§B200§'), '停在底部的普通长文丢掉了最后一段');
        ctx.assertEqual(count(r.markdown, '§B01§'), 1, '第一段被复制了');
        const after = await r.page.evaluate(() => document.scrollingElement.scrollTop);
        ctx.assert(Math.abs(after - before) <= 2, `滚动位置未还原：抓取前 ${before}，抓取后 ${after}`);
      } finally {
        await r.cleanup();
      }
    }
  },

  {
    id: 'E2E-DOC-21',
    req: 'REQ-CONV-016',
    title: '改无关项不会改图片样式；选了原地址，超长位图也不回正文',
    async run(ctx) {
      const options = await harness.openOptionsPage(ctx.session);
      try {
        await options.waitForFunction(() => {
          const el = document.querySelector('#originalSource');
          return !!(el && el.checked);
        });
        await options.locator('label[for="*"]').click();
        const changed = await options.evaluate(() => {
          const el = document.getElementById('*');
          return !!(el && el.checked);
        });
        ctx.assert(changed, '没有点到列表符号选项');
        const deadline = Date.now() + 5000;
        let style = '';
        while (Date.now() < deadline) {
          style = await ctx.session.sw.evaluate(async () => {
            const stored = await chrome.storage.sync.get(['imageStyle', 'bulletListMarker']);
            return stored.bulletListMarker === '*' ? (stored.imageStyle || '') : '';
          });
          if (style) break;
          await harness.sleep(100);
        }
        ctx.assert(style && style !== 'originalSource', `改列表符号把图片样式写成了 ${style || '空'}`);

        // 表单上原地址已经显示为选中，再点一次不会触发 change。
        // 先改到另一项，再改回原地址，才是用户明确选择这一项。
        await options.locator('label[for="noImage"]').click();
        const away = Date.now() + 5000;
        let awayStyle = '';
        while (Date.now() < away) {
          awayStyle = await ctx.session.sw.evaluate(async () => {
            const stored = await chrome.storage.sync.get('imageStyle');
            return stored.imageStyle || '';
          });
          if (awayStyle === 'noImage') break;
          await harness.sleep(100);
        }
        ctx.assertEqual(awayStyle, 'noImage', '没有先离开原地址选项');
        await options.locator('label[for="originalSource"]').click();
        const picked = Date.now() + 5000;
        let chosen = '';
        while (Date.now() < picked) {
          chosen = await ctx.session.sw.evaluate(async () => {
            const stored = await chrome.storage.sync.get('imageStyle');
            return stored.imageStyle || '';
          });
          if (chosen === 'originalSource') break;
          await harness.sleep(100);
        }
        ctx.assertEqual(chosen, 'originalSource', '没有点到原地址图片样式');
      } finally {
        await options.close().catch(() => {});
      }

      const r = await ctx.convert('/doc-image-urls');
      try {
        ctx.assert(r.file, '未产生下载文件');
        assertNoInlineImage(ctx, r.preview, '预览');
        assertNoInlineImage(ctx, r.markdown, '文件');
        ctx.assert(
          r.markdown.includes(`${ctx.sites.origin}/img/real.png`),
          '双地址图片没有继续用网络地址'
        );
      } finally {
        await r.cleanup();
      }
    }
  },

  {
    id: 'E2E-DOC-22',
    req: 'REQ-CONV-016',
    title: '占位图地址不能压过 src 上的长位图',
    async run(ctx) {
      const r = await ctx.convert('/doc-placeholder-wins');
      try {
        ctx.assert(r.file, '未产生下载文件');
        ctx.assert(r.markdown.includes('§PH§'), '占位图旁边的正文丢了');
        ctx.assert(!r.preview.includes('placeholder.gif') && !r.markdown.includes('placeholder.gif'), '占位图压过了真正的位图');
        assertNoInlineImage(ctx, r.preview, '预览');
        assertNoInlineImage(ctx, r.markdown, '文件');
        await assertLocalImagesExist(ctx, r.markdown, ctx.session.downloadDir);
      } finally {
        await r.cleanup();
      }
    }
  },

  {
    id: 'E2E-DOC-23',
    req: 'REQ-CONV-017',
    title: '同一篇两张 blob 图都收成文件',
    async run(ctx) {
      const page = await harness.openPage(ctx.session, ctx.sites.url('/doc-two-blobs'));
      try {
        await page.waitForFunction(() => {
          const imgs = [...document.querySelectorAll('img')];
          return imgs.length === 2 && imgs.every((img) => img.complete && img.naturalWidth > 0 && String(img.src).startsWith('blob:'));
        });
        const popup = await harness.openPopup(ctx.session);
        await harness.waitForConversion(popup);
        const downloaded = await harness.downloadAndWait(ctx.session, popup);
        const markdown = downloaded.file ? downloaded.file.content : '';
        const preview = await harness.previewText(popup);
        ctx.assert(downloaded.file, '未产生下载文件');
        ctx.assert(markdown.includes('§TWO§'), '两张图旁边的正文丢了');
        assertNoInlineImage(ctx, preview, '预览');
        assertNoInlineImage(ctx, markdown, '文件');
        const names = await assertLocalImagesExist(ctx, markdown, ctx.session.downloadDir);
        ctx.assertEqual(new Set(names).size, 2, `两张图落到了同一个文件：${names.join(', ')}`);
        ctx.assert(markdown.includes('第一张临时图') && markdown.includes('第二张临时图'), '有一张图的说明丢了');
        await popup.close().catch(() => {});
      } finally {
        await page.close().catch(() => {});
      }
    }
  },

  {
    id: 'E2E-DOC-24',
    req: 'REQ-CONV-017',
    title: '开放 Shadow 里的 blob 图也要收成文件',
    async run(ctx) {
      const page = await harness.openPage(ctx.session, ctx.sites.url('/doc-shadow-blob'));
      try {
        await page.waitForFunction(() => {
          const host = document.getElementById('host');
          const img = host && host.shadowRoot && host.shadowRoot.querySelector('img');
          return !!(img && img.complete && img.naturalWidth > 0 && String(img.src).startsWith('blob:'));
        });
        const popup = await harness.openPopup(ctx.session);
        await harness.waitForConversion(popup);
        const downloaded = await harness.downloadAndWait(ctx.session, popup);
        const markdown = downloaded.file ? downloaded.file.content : '';
        const preview = await harness.previewText(popup);
        ctx.assert(downloaded.file, '未产生下载文件');
        ctx.assert(markdown.includes('§SHBLOB§'), '影子图旁边的正文丢了');
        assertNoInlineImage(ctx, preview, '预览');
        assertNoInlineImage(ctx, markdown, '文件');
        ctx.assert(markdown.includes('影子位图'), '影子里的图片说明丢了');
        await assertLocalImagesExist(ctx, markdown, ctx.session.downloadDir);
        await popup.close().catch(() => {});
      } finally {
        await page.close().catch(() => {});
      }
    }
  },

  {
    id: 'E2E-DOC-25',
    req: 'REQ-CONV-017',
    title: '画布吃不下的 blob 图不能留下失效地址，也不能把位图写进正文',
    async run(ctx) {
      const page = await harness.openPage(ctx.session, ctx.sites.url('/doc-blob-oversize'));
      try {
        await page.waitForFunction(() => {
          const img = document.querySelector('#shot');
          return !!(img && img.complete && img.naturalWidth > 4096 && String(img.src).startsWith('blob:'));
        });
        const popup = await harness.openPopup(ctx.session);
        await harness.waitForConversion(popup);
        const downloaded = await harness.downloadAndWait(ctx.session, popup);
        const markdown = downloaded.file ? downloaded.file.content : '';
        const preview = await harness.previewText(popup);
        ctx.assert(downloaded.file, '未产生下载文件');
        ctx.assert(markdown.includes('§HUGE§'), '超大图旁边的正文丢了');
        assertNoInlineImage(ctx, preview, '预览');
        assertNoInlineImage(ctx, markdown, '文件');
        await popup.close().catch(() => {});
      } finally {
        await page.close().catch(() => {});
      }
    }
  },

  {
    id: 'E2E-DOC-26',
    req: 'REQ-CONV-017',
    title: '标题里的格式字符不能进图片路径',
    async run(ctx) {
      const page = await harness.openPage(ctx.session, ctx.sites.url('/doc-cf-image'));
      try {
        await page.waitForFunction(() => {
          const img = document.querySelector('#shot');
          return !!(img && img.complete && img.naturalWidth > 0 && String(img.src).startsWith('blob:'));
        });
        const popup = await harness.openPopup(ctx.session);
        await harness.waitForConversion(popup);
        const downloaded = await harness.downloadAndWait(ctx.session, popup);
        const markdown = downloaded.file ? downloaded.file.content : '';
        const preview = await harness.previewText(popup);
        ctx.assert(downloaded.file, '未产生下载文件');
        ctx.assert(markdown.includes('§CFIMG§'), '图片旁边的正文丢了');
        assertNoInlineImage(ctx, preview, '预览');
        assertNoInlineImage(ctx, markdown, '文件');
        const refs = markdown.match(/!\[[^\]]*\]\([^)\n]+\)/g) || [];
        ctx.assertEqual(refs.length, 1, `图片链接数量是 ${refs.length}`);
        ctx.assert(refs[0].length < 180, `图片链接长达 ${refs[0].length}`);
        ctx.assert(!refs[0].includes('%E2%81'), '图片路径里仍是格式字符的百分号编码');
        const names = await assertLocalImagesExist(ctx, markdown, ctx.session.downloadDir);
        const file = imageFileNamed(ctx.session.downloadDir, names[0]);
        const dirName = path.basename(path.dirname(file));
        ctx.assert(!/\p{Cf}/u.test(dirName), `图片目录名仍含格式字符：${JSON.stringify(dirName)}`);
        await popup.close().catch(() => {});
      } finally {
        await page.close().catch(() => {});
      }
    }
  },

  {
    id: 'E2E-DOC-27',
    req: 'REQ-CONV-018',
    title: '飞书多图与高亮/列表内嵌图不被 Readability 或块改写吞掉',
    async run(ctx) {
      const r = await ctx.convert('/doc-feishu-multi-image');
      try {
        ctx.assert(r.file, '未产生下载文件');
        for (const tag of ['§FM-H1§', '§FM-P1§', '§FM-P2§', '§FM-CALLOUT§', '§FM-BULLET§', '§FM-P3§']) {
          ctx.assert(r.markdown.includes(tag), `正文缺失：${tag}`);
        }
        for (let i = 1; i <= 5; i++) {
          ctx.assert(
            r.markdown.includes(`/img/m${i}.png`),
            `第 ${i} 张图丢失（期望包含 /img/m${i}.png），实际图片：${(r.markdown.match(/!\[[^\]]*\]\([^)]*\)/g) || []).join(' | ') || '无'}`
          );
        }
      } finally {
        await r.cleanup();
      }
    }
  },

  {
    id: 'E2E-DOC-28',
    req: 'REQ-CONV-018',
    title: '虚拟滚动里预渲染为空占位、进视口才解码的多张 blob 图全部捕获并落盘',
    async run(ctx) {
      const r = await ctx.convert('/doc-virtual-lazy-images', { waitTimeout: 60000 });
      try {
        ctx.assert(r.file, '未产生下载文件');
        ctx.assert(!r.markdown.includes('§DECOY-TOC§'), '侧栏目录泄漏');
        ctx.assert(r.markdown.includes('§VL01§') && r.markdown.includes('§VL16§'), '虚拟列表首尾段落缺失');
        assertNoInlineImage(ctx, r.preview, '预览');
        assertNoInlineImage(ctx, r.markdown, '文件');
        ctx.assert(!r.markdown.includes('unexported:image'), '存在未解码的失效图片占位');
        for (const alt of ['延迟图甲', '延迟图乙', '延迟图丙']) {
          ctx.assert(r.markdown.includes(alt), `图片丢失：${alt}`);
        }
        const names = await assertLocalImagesExist(ctx, r.markdown, ctx.session.downloadDir);
        ctx.assertEqual(new Set(names).size, 3, `应落盘 3 张不同图片，实际：${names.join(', ')}`);
        for (const name of names) {
          assertValidImageFile(ctx, imageFileNamed(ctx.session.downloadDir, name));
        }
      } finally {
        await r.cleanup();
      }
    }
  },

  {
    id: 'E2E-DOC-29',
    req: 'REQ-CONV-018',
    title: '含点号标题下同毫秒 4 张图与 >2MB 超大位图全部正确命名并落盘',
    async run(ctx) {
      const page = await harness.openPage(ctx.session, ctx.sites.url('/doc-multi-large-blobs'));
      try {
        await page.waitForFunction(() => {
          const imgs = [...document.querySelectorAll('img')];
          return imgs.length === 4 && imgs.every((img) => img.complete && img.naturalWidth > 0 && String(img.src).startsWith('blob:'));
        }, { timeout: 15000 });
        const popup = await harness.openPopup(ctx.session);
        await harness.waitForConversion(popup, { timeout: 60000 });
        const downloaded = await harness.downloadAndWait(ctx.session, popup, { timeout: 30000 });
        const markdown = downloaded.file ? downloaded.file.content : '';
        const preview = await harness.previewText(popup);
        ctx.assert(downloaded.file, '未产生下载文件');
        ctx.assert(markdown.includes('§MLB1§') && markdown.includes('§MLB5§'), '正文缺失');
        assertNoInlineImage(ctx, preview, '预览');
        assertNoInlineImage(ctx, markdown, '文件');

        const refs = localImageRefs(markdown);
        ctx.assertEqual(refs.length, 4, `正文应有 4 个本地图片链接，实际 ${refs.length}：${refs.join(', ')}`);
        ctx.assertEqual(new Set(refs).size, 4, `4 张图链接有重名冲突：${refs.join(', ')}`);
        for (const rel of refs) {
          ctx.assert(rel.startsWith('v2.0_多图落盘测试/'), `图片路径目录被破坏：${rel}`);
        }

        const names = await assertLocalImagesExist(ctx, markdown, ctx.session.downloadDir);
        ctx.assertEqual(new Set(names).size, 4, `磁盘应有 4 个不同图片文件，实际：${names.join(', ')}`);
        let maxBytes = 0;
        for (const name of names) {
          const file = imageFileNamed(ctx.session.downloadDir, name);
          assertValidImageFile(ctx, file);
          maxBytes = Math.max(maxBytes, fs.statSync(file).size);
        }
        ctx.assert(maxBytes > 1500000, `超大位图未真实落盘（最大图片仅 ${maxBytes} 字节）`);
        await popup.close().catch(() => {});
      } finally {
        await page.close().catch(() => {});
      }
    }
  },

  {
    id: 'E2E-DOC-30',
    req: 'REQ-CONV-018',
    title: 'picture/srcset、SVG 占位图、share 外壳主图与内联 SVG/Canvas 图表全部提取',
    async run(ctx) {
      const r = await ctx.convert('/doc-modern-images');
      try {
        ctx.assert(r.file, '未产生下载文件');
        ctx.assert(r.markdown.includes('§MOD1§') && r.markdown.includes('§MOD7§'), '正文缺失');
        ctx.assert(!r.markdown.includes('§DECOY-SIDEBAR§'), '侧栏文字泄漏');
        ctx.assert(!r.markdown.includes('ad-sidebar.png'), '侧栏广告图泄漏');
        ctx.assert(!r.markdown.includes('placeholder.gif'), 'placeholder 占位图泄漏');
        assertNoInlineImage(ctx, r.preview, '预览');
        assertNoInlineImage(ctx, r.markdown, '文件');

        ctx.assert(r.markdown.includes('/img/pic-hd.png'), `picture/srcset 高清图缺失：${r.markdown}`);
        ctx.assert(r.markdown.includes('/img/runner.png'), `data-runner-src 懒加载图缺失`);
        ctx.assert(r.markdown.includes('/img/shared-hero.png'), `share 外壳包裹的正文主图被误杀`);
        ctx.assert(r.markdown.includes('§SVG-CAP§') && r.markdown.includes('§CANVAS-CAP§'), '图注缺失');

        const names = await assertLocalImagesExist(ctx, r.markdown, ctx.session.downloadDir);
        const svgFiles = names.filter((n) => /\.svg$/i.test(n));
        const pngFiles = names.filter((n) => /\.png$/i.test(n));
        ctx.assertEqual(svgFiles.length, 1, `应只导出 1 张正文 SVG 图表（排除 16px 锚点图标），实际：${svgFiles.join(', ')}`);
        ctx.assertEqual(pngFiles.length, 1, `应导出 1 张正文 Canvas 图表，实际：${pngFiles.join(', ')}`);
        const svgPath = imageFileNamed(ctx.session.downloadDir, svgFiles[0]);
        assertValidImageFile(ctx, svgPath);
        const svgText = fs.readFileSync(svgPath, 'utf8');
        ctx.assert(!svgText.includes('var(--accent-stroke)'), 'SVG 里的 CSS 变量未解析，离线打开会丢样式');
        assertValidImageFile(ctx, imageFileNamed(ctx.session.downloadDir, pngFiles[0]));
      } finally {
        await r.cleanup();
      }
    }
  },

  {
    id: 'E2E-DOC-31',
    req: 'REQ-CAP-013',
    title: '跨源 iframe 主体长文与图表完整抓取，相对图片按子 frame 源解析',
    async run(ctx) {
      const r = await ctx.convert('/iframe-host', { waitTimeout: 45000 });
      try {
        ctx.assert(r.file, '未产生下载文件');
        ctx.assert(r.markdown.includes('§IFRAME-01§'), '跨源 iframe 正文第一段丢失');
        ctx.assert(r.markdown.includes('§IFRAME-02§'), '跨源 iframe 正文第二段丢失');
        ctx.assert(r.markdown.includes('§IFRAME-03§'), '跨源 iframe 结尾段丢失');
        ctx.assert(!r.markdown.includes('Fetching metadata from the HF Docker repository'), '残留顶层加载占位提示');
        ctx.assert(
          r.markdown.includes(`${ctx.sites.crossOrigin}/img/frame-photo.png`),
          `子 frame 相对图片未按子 frame 源（${ctx.sites.crossOrigin}）解析`
        );
        ctx.assert(r.markdown.includes('§IFRAME-SVG-CAP§'), '子 frame 图注缺失');
        const names = await assertLocalImagesExist(ctx, r.markdown, ctx.session.downloadDir);
        ctx.assert(names.some((n) => /\.svg$/i.test(n)), `子 frame 内的 SVG 图表未落盘：${names.join(', ')}`);
      } finally {
        await r.cleanup();
      }
    }
  },

  {
    id: 'E2E-DOC-32',
    req: 'REQ-CONV-006',
    title: '行号锚点的代码块转成围栏，文章内相关代码卡片保留，隐藏帧不进入正文',
    async run(ctx) {
      const r = await ctx.convert('/doc-lined-code');
      try {
        ctx.assert(/```python\n[\s\S]*def keep_me\(\):[\s\S]*return "line-two"[\s\S]*```/.test(r.markdown), '行号代码没有变成围栏代码块');
        ctx.assert(!r.markdown.includes('__codelineno'), '行号锚点泄漏进 Markdown');
        ctx.assert(!r.markdown.includes('[]('), '空链接泄漏进 Markdown');
        ctx.assert(r.markdown.includes('Object Oriented Agents'), '文章内的相关代码卡片被删掉');
        ctx.assert(r.markdown.includes('https://github.com/NVIDIA-NeMo/labs-OO-Agents'), '相关代码卡片的链接丢失');
        ctx.assert(r.markdown.includes('可见的示意帧'), '可见的示意帧丢失');
        ctx.assert(!r.markdown.includes('frame_00') && !r.markdown.includes('frame_01'), '隐藏动画帧被写进 Markdown');
        ctx.assert(!r.markdown.includes('§NAV§') && !r.markdown.includes('§FOOTER§') && !r.markdown.includes('§SIDEBAR§'), '导航、页脚或侧栏泄漏');
        const stats = (await r.popup.locator('[data-testid="capture-stats"]').textContent()) || '';
        ctx.assert(!stats.includes('抓到'), `仍在用「抓到 / 页面」口径：${stats}`);
        ctx.assert(!/\d+%/.test(stats), `内容完整时仍把百分比当结果展示：${stats}`);
      } finally {
        await r.cleanup();
      }
    }
  },

  {
    id: 'E2E-DOC-33',
    req: 'REQ-CONV-006',
    title: '语言写在外层、行号单独成列、pre 里没有 code 时，仍然各成一段围栏',
    async run(ctx) {
      const r = await ctx.convert('/doc-code-shapes');
      try {
        ctx.assert(/```ruby\n[\s\S]*puts "ruby-keep"[\s\S]*```/.test(r.markdown), '包裹层上的 ruby 语言标记丢失');
        ctx.assert(/```python\n[\s\S]*def from_table\(\):[\s\S]*return "cell"[\s\S]*```/.test(r.markdown), '表格里的代码没有变成围栏');
        ctx.assert(/```python\n[\s\S]*def keep_src\(\):[\s\S]*return 1[\s\S]*```/.test(r.markdown), '没有 code 子节点的 pre 没有变成围栏');
        ctx.assert(/```js\n[\s\S]*const abs = 1;[\s\S]*```/.test(r.markdown), '绝对地址的行号锚点把代码拆碎了');
        ctx.assert(!r.markdown.includes('__codelineno'), '行号锚点泄漏');
        ctx.assertEqual((r.markdown.match(/```/g) || []).length, 8, '行号列被当成了额外的代码块，或有代码块没有收成围栏');
      } finally {
        await r.cleanup();
      }
    }
  },

  {
    id: 'E2E-DOC-34',
    req: 'REQ-CAP-002',
    title: '文章内的目录和侧栏删掉，相关卡片和可见图留下，透明帧不进入正文',
    async run(ctx) {
      const r = await ctx.convert('/doc-chrome-measure');
      try {
        ctx.assert(r.markdown.includes('§BODY§'), '正文丢失');
        ctx.assert(r.markdown.includes('正文句子用于对照字数。'), '对照正文丢失');
        ctx.assert(!r.markdown.includes('目录项甲乙丙丁'), '文章内的目录泄漏');
        ctx.assert(!r.markdown.includes('§SIDE§'), '文章内的侧栏泄漏');
        ctx.assert(r.markdown.includes('卡片内容保留下来给读者看完整说明'), '文章内的相关卡片被删掉');
        ctx.assert(r.markdown.includes('https://example.com/card'), '相关卡片的链接丢失');
        ctx.assert(r.markdown.includes('海报帧'), '可见图丢失');
        ctx.assert(!r.markdown.includes('ghost-frame'), '只有 opacity:0、没有 aria-hidden 的帧被写进正文');
      } finally {
        await r.cleanup();
      }
    }
  },

  {
    id: 'E2E-DOC-36',
    req: 'REQ-CONV-017',
    title: '离开页面就失效的文档图片流收成文件，普通网络图仍保留地址',
    async run(ctx) {
      const r = await ctx.convert('/doc-session-images');
      try {
        ctx.assert(r.file, '未产生下载文件');
        ctx.assert(r.markdown.includes('§SESS§'), '正文丢了');
        ctx.assert(!r.markdown.includes('/space/api/box/stream/download/'), '图片流地址写进了正文');
        ctx.assert(r.markdown.includes('封面甲') && r.markdown.includes('封面乙'), '两张图片流的说明丢了');
        ctx.assert(r.markdown.includes('/img/real.png'), `普通网络图没有留下地址：${r.markdown.match(/!\[[^\]]*\]\([^)]*\)/g) || '无图片'}`);
        assertNoInlineImage(ctx, r.preview, '预览');
        assertNoInlineImage(ctx, r.markdown, '文件');
        ctx.assertEqual(localImageNames(r.markdown).length, 2, `应收成 2 个图片文件，实际 ${localImageNames(r.markdown).length}`);
        await assertLocalImagesExist(ctx, r.markdown, ctx.session.downloadDir);
      } finally {
        await r.cleanup();
      }
    }
  },

  {
    id: 'E2E-DOC-35',
    req: 'REQ-NFR-009',
    title: '正文字数不计入地址；删掉长目录时不把百分比当成漏抓',
    async run(ctx) {
      const counted = await ctx.convert('/doc-prose-count');
      try {
        const words = await counted.popup.locator('[data-testid="word-count"]').innerText();
        const shown = shownProseChars(words);
        ctx.assert(shown !== null && shown > 8, `字数口径不是「正文 N 字」，或数字空了：${words}`);
        ctx.assert(counted.markdown.includes('§STATS§'), '短正文丢失');
        ctx.assert(counted.markdown.includes('a'.repeat(200)), '超长图片地址没有进入文件，这页测不到字数口径');
        ctx.assert(shown < 80, `正文字数把地址算进去了：${shown}，文件长度 ${counted.markdown.length}`);
        ctx.assert(counted.markdown.length > 1000, `文件不够长，无法证明字数和地址分开：${counted.markdown.length}`);
        const stats = (await counted.popup.locator('[data-testid="capture-stats"]').textContent()) || '';
        ctx.assert(!stats.includes('抓到') && !/\d+%/.test(stats), `健康短文仍展示覆盖率：${stats}`);
      } finally {
        await counted.cleanup();
      }

      const chrome = await ctx.convert('/doc-chrome-measure');
      try {
        ctx.assert(!chrome.markdown.includes('目录项甲乙丙丁'), '目录没有删掉，这条用例测不到「删目录却报漏抓」');
        const stats = (await chrome.popup.locator('[data-testid="capture-stats"]').textContent()) || '';
        ctx.assert(!stats.includes('可能漏抓'), `删掉文章内目录后仍报漏抓：${stats}`);
        ctx.assert(!/\d+%/.test(stats), `删掉目录后仍用百分比表示结果：${stats}`);
      } finally {
        await chrome.cleanup();
      }
    }
  }
];
