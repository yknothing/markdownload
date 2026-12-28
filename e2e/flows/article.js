/**
 * 文章页流程：从「打开 popup」到「磁盘上的 .md 文件」
 *
 * 断言对象只有两样：popup 里看到的文字、下载下来的文件内容。
 * 不碰任何内部字段。
 */

const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

module.exports = [
  {
    id: 'E2E-ART-01',
    req: 'REQ-CAP-001',
    title: '打开 popup 自动生成预览并显示页面标题',
    async run(ctx) {
      const r = await ctx.convert('/article', { download: false });
      ctx.assert(
        r.state.state === 'success',
        `转换未成功：state=${r.state.state} text=${r.state.text}`
      );
      ctx.assert(norm(r.preview).length > 200, `预览内容过短：${norm(r.preview).length} 字符`);
      ctx.assert(
        norm(r.titleShown).includes('芯片设计的下一站'),
        `页面标题未显示，实际：${r.titleShown}`
      );
    }
  },

  {
    id: 'E2E-ART-02',
    req: 'REQ-CAP-002',
    title: '导航、侧栏推荐位、页脚不得进入正文',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      for (const decoy of ['§DECOY-ASIDE§', '§DECOY-ASIDE2§', '§DECOY-FOOTER§']) {
        ctx.assert(!r.markdown.includes(decoy), `外围内容泄漏进正文：${decoy}`);
      }
      ctx.assert(
        !/首页\s*\|\s*科技/.test(r.markdown),
        '顶部导航文字进入了正文'
      );
    }
  },

  {
    id: 'E2E-ART-03',
    req: 'REQ-CONV-005',
    title: '表格转成带表头与分隔行的 GFM 表格',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      // 不能用 \s：换行也算空白，拆行的表头仍会通过。
      ctx.assert(/^\|[ \t]*能力[ \t]*\|[ \t]*状态[ \t]*\|$/m.test(r.markdown), '缺少 GFM 表头行');
      ctx.assert(/^\|[ \t]*-{3,}[ \t]*\|[ \t]*-{3,}[ \t]*\|$/m.test(r.markdown), '缺少 GFM 表格分隔行');
      ctx.assert(r.markdown.includes('正文提取'), '表格单元格内容丢失');
    }
  },

  {
    id: 'E2E-ART-04',
    req: 'REQ-CONV-006',
    title: '代码块转成带语言标记的围栏块',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      // 页面声明的是 class="language-javascript"，围栏标记跟着页面走就行。
      // 断言卡死成 ```js 是在测实现里有没有做别名归一化，不是在测用户的承诺。
      const fence = r.markdown.match(/^```([A-Za-z0-9+#-]+)\s*$/m);
      ctx.assert(fence, '没有带语言标记的围栏代码块');
      ctx.assert(
        /^(js|javascript)$/i.test(fence[1]),
        `围栏语言标记与页面声明的不一致：${fence[1]}（页面写的是 javascript）`
      );
      ctx.assert(r.markdown.includes('function hello(name)'), '代码内容丢失');
    }
  },

  {
    id: 'E2E-ART-05',
    req: 'REQ-CONV-009',
    title: '图片转成绝对地址的 Markdown 图片',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(
        r.markdown.includes(`![测试图片](${ctx.sites.origin}/img/real.png)`),
        `图片未转成绝对地址，实际片段：${r.markdown.match(/!\[[^\]]*\]\([^)]*\)/g) || '无'}`
      );
      ctx.assert(!r.markdown.includes('chrome-extension://'), '图片地址错误地指向扩展自身');
    }
  },

  {
    id: 'E2E-ART-06',
    req: 'REQ-CONV-008',
    title: '相对链接解析为绝对地址',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(
        r.markdown.includes(`(${ctx.sites.origin}/tech/chip)`),
        '相对链接未解析为绝对地址'
      );
      ctx.assert(!r.markdown.includes('chrome-extension://'), '链接地址错误地指向扩展自身');
    }
  },

  {
    id: 'E2E-ART-07',
    req: 'REQ-NFR-003',
    title: '页面内联 script 的 JSON 不得泄漏进正文',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(!r.markdown.includes('imageShortcodeIds'), '内联 JSON 的字段名泄漏');
      ctx.assert(!r.markdown.includes('§DECOY-SCRIPT§'), '内联 script 的内容泄漏');
    }
  },

  {
    id: 'E2E-ART-08',
    req: 'REQ-CONV-001',
    title: '正文首部有 H1 标题',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      const head = r.markdown.split('\n').filter((l) => l.trim()).slice(0, 5);
      ctx.assert(
        head.some((l) => /^#\s+\S/.test(l)),
        `前 5 行没有 H1：${JSON.stringify(head)}`
      );
    }
  },

  {
    id: 'E2E-ART-09',
    req: 'REQ-DL-009',
    title: '落盘内容与 popup 预览一致',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assertEqual(
        norm(r.markdown),
        norm(r.preview),
        '文件内容与预览不一致（所见非所得）'
      );
    }
  },

  {
    id: 'E2E-ART-10',
    req: 'REQ-CONV-012',
    title: 'HTML 实体解码为字符',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(r.markdown.includes('AT&T'), '&amp; 未解码');
      ctx.assert(!r.markdown.includes('&amp;'), '输出里残留 &amp; 字面量');
      ctx.assert(!r.markdown.includes('&nbsp;'), '输出里残留 &nbsp; 字面量');
    }
  },

  {
    id: 'E2E-ART-11',
    req: 'REQ-CONV-010',
    title: '引用块转成大于号前缀',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(/^>\s+\S/m.test(r.markdown), '引用块未转成 > 前缀');
    }
  },

  {
    id: 'E2E-ART-12',
    req: 'REQ-CONV-007',
    title: '行内代码用反引号包裹',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(r.markdown.includes('`inline_code`'), '行内代码未用反引号包裹');
    }
  },

  {
    id: 'E2E-ART-13',
    req: 'REQ-CONV-002',
    title: '段落转为 Markdown 段落且段间有空行',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');

      // 四段正文必须都在，顺序不变——顺序错了等于内容被重排
      const marks = ['§P01§', '§P02§', '§P03§', '§P04§'];
      const positions = marks.map((m) => r.markdown.indexOf(m));
      for (let i = 0; i < marks.length; i++) {
        ctx.assert(positions[i] >= 0, `段落丢失：${marks[i]}`);
      }
      ctx.assert(
        positions.every((p, i) => i === 0 || p > positions[i - 1]),
        `段落顺序被打乱：${positions.join(',')}`
      );

      // 段间空行：两个段落标记之间必须出现空行，否则渲染出来是一坨
      const between = r.markdown.slice(positions[0], positions[3]);
      ctx.assert(/\n\s*\n/.test(between), '段落之间没有空行');

      // 段落不能被压成一行
      const p01Line = r.markdown.split('\n').find((l) => l.includes('§P01§')) || '';
      ctx.assert(!p01Line.includes('§P02§'), '两段被合并到同一行');
    }
  },

  {
    id: 'E2E-ART-14',
    req: 'REQ-CONV-003',
    title: '标题层级 h1/h2/h3 映射到 #/##/###',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');

      const lines = r.markdown.split('\n');
      const levelOf = (marker) => {
        const line = lines.find((l) => l.includes(marker));
        if (!line) return 0;
        const m = line.match(/^(#{1,6})\s/);
        return m ? m[1].length : -1;
      };

      // 用 §H01§ 定位页面自己的 h1。不能用「芯片设计的下一站」——注入的标题行也含这几个字，
      // 那样即使 h1 被降级成 h2，断言照样能过（之前就是这么漏掉的）。
      ctx.assertEqual(levelOf('§H01§'), 1, '页面 h1 未映射为一级标题');
      ctx.assertEqual(levelOf('§H02§'), 2, 'h2 未映射为二级标题');
      ctx.assertEqual(levelOf('§H03§'), 3, 'h3 未映射为三级标题');

      // 层级不能塌陷：三个标题必须是三种不同级别
      const levels = [levelOf('§H01§'), levelOf('§H02§'), levelOf('§H03§')];
      ctx.assert(new Set(levels).size === 3, `标题层级塌陷：${levels.join(',')}`);

      // 一级标题只能有一个（页面 h1 和自动补的标题不能同时存在）
      const h1Count = lines.filter((l) => /^#\s+\S/.test(l)).length;
      ctx.assertEqual(h1Count, 1, '一级标题数量');
    }
  },

  {
    id: 'E2E-ART-15',
    req: 'REQ-CONV-004',
    title: '嵌套列表层级正确且每项只出现一次',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');

      const lines = r.markdown.split('\n');
      const lineOf = (m) => lines.find((l) => l.includes(m)) || '';

      const l101 = lineOf('§L101§');
      const l102 = lineOf('§L102§');
      const l103 = lineOf('§L103§');

      ctx.assert(l101 && l102 && l103, '列表项丢失');
      ctx.assert(/^\s*[-*+]\s/.test(l101), `顶层列表项不是列表语法：${l101}`);
      ctx.assert(/^\s*[-*+]\s/.test(l102), `顶层列表项不是列表语法：${l102}`);

      // 嵌套项必须有缩进，且缩进比父项深
      const indent = (s) => (s.match(/^(\s*)/) || ['', ''])[1].length;
      ctx.assert(
        indent(l103) > indent(l102),
        `嵌套列表项没有缩进：父 ${indent(l102)} / 子 ${indent(l103)}`
      );

      // 每项只出现一次（防止外层 li 与内层 li 被分别序列化）
      for (const m of ['§L101§', '§L102§', '§L103§']) {
        const n = r.markdown.split(m).length - 1;
        ctx.assertEqual(n, 1, `${m} 出现次数`);
      }
    }
  },

  {
    id: 'E2E-ART-16',
    req: 'REQ-CONV-011',
    title: '分隔线转为 Markdown 分隔线',
    async run(ctx) {
      const r = await ctx.convert('/article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(/^(---+|\*\*\*+|___+)\s*$/m.test(r.markdown), '没有出现分隔线');
    }
  },

  {
    id: 'E2E-ART-17',
    req: 'REQ-CONV-005',
    title: '单元格里的块级包装不能把 GFM 表格拆成多行',
    async run(ctx) {
      const r = await ctx.convert('/wechat-article');
      ctx.assert(r.file, '未产生下载文件');
      ctx.assert(r.markdown.includes('§TAIL-WX§'), '表后正文缺失');
      // 不能用 \s：它会把换行也算进去，拆成多行的表格仍能匹配。
      ctx.assert(
        /^\|[ \t]*§THA§ 核心指标[ \t]*\|[ \t]*§THB§ 数据[ \t]*\|$/m.test(r.markdown),
        '表头没有落在同一行，渲染器会把表格当成普通文本'
      );
      ctx.assert(/^\|[ \t]*-{3,}[ \t]*\|[ \t]*-{3,}[ \t]*\|$/m.test(r.markdown), '缺少 GFM 表格分隔行');
      ctx.assert(
        /^\|[ \t]*§TDA§ 支出[ \t]*\|[ \t]*§TDB§ 91亿[ \t]*\|$/m.test(r.markdown),
        '数据行没有落在同一行，渲染器会把表格当成普通文本'
      );
      ctx.assert(!/^\|[ \t]*$/m.test(r.markdown), '表格行被拆成单独的竖线');
    }
  }
];
