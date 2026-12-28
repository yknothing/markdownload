/**
 * E2E 站点夹具
 *
 * 每个 fixture = 一类真实站点形态，不是"某段代码的输入"。
 * 命名按站点类型：news-article / doc-virtualized / doc-shadow / doc-long ...
 *
 * 标记字符用 § 而不是 [B01]：方括号会被 Turndown 转义成 \[B01\]，
 * 上一版为了断言不得不先做一次反转义，等于断言对象不是用户拿到的字符串。
 * § 在 Markdown 里是惰性字符，断言可以直接对着文件内容做。
 */

const BLOCK_TEXT = (n) =>
  `§B${String(n).padStart(2, '0')}§ 第 ${n} 段正文。这一段刻意写长，模拟真实文档里一个段落该有的信息量，` +
  `确保每一块单独看都是有效内容而不是装饰性边角料，同时也让 Readability 有足够的文本密度做出正确判断。`;

const longDoc = (count) => {
  const rows = [];
  for (let i = 1; i <= count; i++) rows.push(`<p>${BLOCK_TEXT(i)}</p>`);
  return rows.join('\n');
};

// ---------------------------------------------------------------------------
// 1. 新闻文章页：带导航/页脚/侧栏推荐位，正文含全部常见结构
// ---------------------------------------------------------------------------
const NEWS_ARTICLE = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>芯片设计的下一站 - 示例科技媒体</title>
<meta name="author" content="Bruce">
<meta name="description" content="用于验收正文提取与 Markdown 转换的示例文章">
<meta property="og:image" content="/img/cover.png">
</head>
<body>
<header class="site-header">
  <nav><a href="/">首页</a> | <a href="/tech">科技</a> | <a href="/login">登录</a></nav>
</header>
<div class="layout">
  <main>
    <article>
      <h1>§H01§ 芯片设计的下一站</h1>
      <p class="byline">作者：Bruce · 2026-10-30</p>
      <p>§P01§ 这是第一段正文，用来确认主体内容被抓出来，并且段落之间保持空行。正文里还会出现 <code>inline_code</code> 这样的行内代码，以及 <a href="/tech/chip">站内相对链接</a>。</p>
      <h2>§H02§ 表格与代码</h2>
      <p>§P02§ 下面这张表必须转成 GFM 表格，表头与分隔行都要在。</p>
      <table>
        <thead><tr><th>能力</th><th>状态</th></tr></thead>
        <tbody>
          <tr><td>正文提取</td><td>通过</td></tr>
          <tr><td>Markdown 转换</td><td>通过</td></tr>
        </tbody>
      </table>
      <pre><code class="language-javascript">function hello(name) {
  return \`hello, \${name}\`;
}
console.log(hello('markdownload'));</code></pre>
      <h3>§H03§ 引用与分隔线</h3>
      <blockquote><p>§Q01§ 引用块里的这句话应该以大于号开头。</p></blockquote>
      <hr>
      <p>§P03§ 这一段包含 HTML 实体：AT&amp;T 与 A&nbsp;B，输出里不应该留下实体字面量。</p>
      <h3>列表</h3>
      <ul>
        <li>§L101§ 无序列表项一</li>
        <li>§L102§ 无序列表项二
          <ul><li>§L103§ 嵌套列表项</li></ul>
        </li>
      </ul>
      <p>1. 第一步：这一行以数字加点开头，用来验证 turndownEscape 开关。</p>
      <figure>
        <img src="/img/real.png" alt="测试图片">
        <figcaption>§FIG§ 图片说明文字</figcaption>
      </figure>
      <p>§P04§ 这是最后一段正文，用来确认结尾没有被截断。</p>
    </article>
  </main>
  <aside class="most-popular">
    <h2>热门推荐</h2>
    <ul><li>§DECOY-ASIDE§ 推荐位文章一</li><li>§DECOY-ASIDE2§ 推荐位文章二</li></ul>
  </aside>
</div>
<footer><p>§DECOY-FOOTER§ 版权所有 © 2026 示例科技媒体</p></footer>
<script type="application/json">{"imageShortcodeIds":[],"decoy":"§DECOY-SCRIPT§"}</script>
</body></html>`;

// ---------------------------------------------------------------------------
// 2. 虚拟滚动文档（飞书/语雀形态）：只挂载视口附近 3 块，其余靠占位层撑高
//    块用绝对定位 + 固定高度，滚动不会改变总高度 → 可以稳定验证"视图还原"
// ---------------------------------------------------------------------------
const virtualizedBlocks = (count) =>
  JSON.stringify(
    Array.from({ length: count }, (_, i) => {
      const n = i + 1;
      const tag = `§B${String(n).padStart(2, '0')}§`;
      return `${tag} 第 ${n} 段正文。这一段刻意写长，模拟真实文档里一个段落该有的信息量，确保每一块单独看都是有效内容而不是装饰性边角料，同时也让 Readability 有足够的文本密度做出正确判断。`;
    })
  );

const docVirtualized = (count = 30) => `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>虚拟滚动文档 - 云文档</title>
<style>
  body { margin: 0; font-family: -apple-system, sans-serif; }
  .shell { display: flex; }
  .sidebar { width: 220px; padding: 12px; border-right: 1px solid #e5e6eb; }
  #doc-scroll { flex: 1; height: 520px; overflow: auto; position: relative; border: 1px solid #e5e6eb; }
  #spacer { position: relative; width: 1px; }
  #mount { position: absolute; top: 0; left: 0; right: 0; }
  .blk { position: absolute; left: 0; right: 0; height: 130px; padding: 0 16px; box-sizing: border-box; overflow: hidden; }
</style></head>
<body>
<div class="shell">
  <nav class="sidebar">
    <h3>目录</h3>
    <ul><li>§DECOY-TOC§ 目录项一</li><li>§DECOY-TOC2§ 目录项二</li></ul>
  </nav>
  <div id="doc-scroll">
    <div id="spacer"></div>
    <div id="mount"></div>
  </div>
</div>
<script>
(function () {
  var COUNT = ${count}, H = 130;
  var blocks = ${virtualizedBlocks(count)};
  var scroller = document.getElementById('doc-scroll');
  var spacer = document.getElementById('spacer');
  var mount = document.getElementById('mount');
  spacer.style.height = (COUNT * H) + 'px';

  function render() {
    var top = scroller.scrollTop, h = scroller.clientHeight;
    var start = Math.max(0, Math.floor(top / H) - 1);
    var end = Math.min(COUNT, Math.ceil((top + h) / H) + 1);
    var frag = document.createDocumentFragment();
    for (var i = start; i < end; i++) {
      var d = document.createElement('div');
      d.className = 'blk';
      d.style.top = (i * H) + 'px';
      d.innerHTML = '<p>' + blocks[i] + '</p>';
      frag.appendChild(d);
    }
    mount.innerHTML = '';
    mount.appendChild(frag);
  }
  scroller.addEventListener('scroll', render);
  window.addEventListener('resize', render);
  render();
})();
</script>
</body></html>`;

// ---------------------------------------------------------------------------
// 2b. 飞书云文档的真实坏法（2026-12 用户复现：8 块 / 约一屏 / 正文半句截断）
//
// 现有 /doc-virtualized 在 scroll 事件里同步换块，抓取器等两帧就看得到。
// 飞书不是这样：
//   - 正文在内层滚动容器里，body 本身不滚；
//   - 块挂在两层包装之下，用 data-block-id 标识，视口外的块直接卸掉，
//     只留一个撑高度的占位层；
//   - 换块发生在滚动之后的定时器里（约 200ms），不是滚动事件的同步回调；
//   - 侧栏是另一个滚动容器，而且字数比「当前这一屏正文」多。
// 按「字数最多的容器」来选，或者只等两帧，都只会留下第一屏。
// ---------------------------------------------------------------------------
const FEISHU_BLOCK_COUNT = 30;

function feishuBlockText(n) {
  const tag = `§B${String(n).padStart(2, '0')}§`;
  return `${tag} 第 ${n} 段飞书正文。虚拟列表只把视口附近的块挂进 DOM，滚动后才换上后面的块。` +
    `这一段故意写得比较长，让全文文字量明显超过侧栏，也让正文提取有足够密度。`;
}

const DOC_FEISHU = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>飞书云文档 - 异步虚拟列表</title>
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; }
  .shell { display: flex; height: 100%; }
  #side { width: 280px; height: 100%; overflow: auto; flex: none; box-sizing: border-box; padding: 12px; }
  #doc-scroll { flex: 1; height: 100%; overflow: auto; }
  #toolbar { height: 36px; line-height: 36px; padding: 0 12px; }
  .block { height: 180px; box-sizing: border-box; padding: 8px 16px; overflow: hidden; }
</style></head>
<body>
<div class="shell">
  <aside id="side"><ul>
    ${Array.from({ length: 40 }, (_, i) => {
      const n = i + 1;
      const mark = n === 1 ? '§DECOY-TOC§ ' : '';
      return `<li>${mark}侧栏目录项 ${n}：这里是知识库导航，不是正文。</li>`;
    }).join('')}
  </ul></aside>
  <div id="doc-scroll">
    <div id="toolbar">§DECOY-TOOL§ 分享 评论 编辑</div>
    <div id="outer"><div id="wrap"></div></div>
  </div>
</div>
<script>
(function () {
  var COUNT = ${FEISHU_BLOCK_COUNT}, H = 180;
  var blocks = ${JSON.stringify(Array.from({ length: FEISHU_BLOCK_COUNT }, (_, i) => feishuBlockText(i + 1)))};
  var scroller = document.getElementById('doc-scroll');
  var wrap = document.getElementById('wrap');
  var timer = null;

  function render() {
    var top = scroller.scrollTop;
    var view = scroller.clientHeight || 640;
    var start = Math.max(0, Math.floor(top / H) - 1);
    var end = Math.min(COUNT, Math.ceil((top + view) / H) + 1);
    var html = '';
    if (start > 0) html += '<div class="ph" style="height:' + (start * H) + 'px"></div>';
    for (var i = start; i < end; i++) {
      html += '<div class="block" data-block-id="' + (i + 1) + '" data-block-type="text">' +
        '<div class="zone-container"><div class="ace-line"><span data-string="true">' +
        blocks[i] + '</span></div></div></div>';
    }
    if (end < COUNT) html += '<div class="ph" style="height:' + ((COUNT - end) * H) + 'px"></div>';
    wrap.innerHTML = html;
  }

  scroller.addEventListener('scroll', function () {
    clearTimeout(timer);
    timer = setTimeout(render, 200);
  });
  render();
})();
</script>
</body></html>`;

// 飞书的预渲染区比「往回走一屏」更宽。视口停在底部时，走一屏仍落在已挂载的块里，
// 块身份不变。探测若因此放弃滚动合并，输出就只剩底部这一屏。
const DOC_FEISHU_BOTTOM = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>飞书云文档 - 停在底部</title>
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; }
  .shell { display: flex; height: 100%; }
  #side { width: 280px; height: 100%; overflow: auto; flex: none; box-sizing: border-box; padding: 12px; }
  #doc-scroll { flex: 1; height: 100%; overflow: auto; }
  #toolbar { height: 36px; line-height: 36px; padding: 0 12px; }
  .block { height: 180px; box-sizing: border-box; padding: 8px 16px; overflow: hidden; }
</style></head>
<body>
<div class="shell">
  <aside id="side"><ul>
    <li>§DECOY-TOC§ 侧栏目录项：这里是知识库导航，不是正文。</li>
  </ul></aside>
  <div id="doc-scroll">
    <div id="toolbar">§DECOY-TOOL§ 分享 评论 编辑</div>
    <div id="outer"><div id="wrap"></div></div>
  </div>
</div>
<script>
(function () {
  var COUNT = ${FEISHU_BLOCK_COUNT}, H = 180;
  var blocks = ${JSON.stringify(Array.from({ length: FEISHU_BLOCK_COUNT }, (_, i) => feishuBlockText(i + 1)))};
  var scroller = document.getElementById('doc-scroll');
  var wrap = document.getElementById('wrap');
  var timer = null;
  var mountedStart = -1;
  var mountedEnd = -1;

  function render() {
    var top = scroller.scrollTop;
    var view = scroller.clientHeight || 640;
    var overscan = Math.ceil(view * 1.25 / H) + 2;
    var visStart = Math.max(0, Math.floor(top / H));
    var visEnd = Math.min(COUNT, Math.ceil((top + view) / H));
    // 看视口本身是否还在已挂载的块里。若改成「用新位置重算窗口再比较」，
    // overscan 会被减掉，往回走一屏必然重绘，探测总能看到新块，故障复现不出来。
    if (mountedStart >= 0 && visStart >= mountedStart && visEnd <= mountedEnd) return;
    var start = Math.max(0, visStart - overscan);
    var end = Math.min(COUNT, visEnd + overscan);
    mountedStart = start;
    mountedEnd = end;
    var html = '';
    if (start > 0) html += '<div class="ph" style="height:' + (start * H) + 'px"></div>';
    for (var i = start; i < end; i++) {
      html += '<div class="block" data-block-id="' + (i + 1) + '" data-block-type="text">' +
        '<div class="zone-container"><div class="ace-line"><span data-string="true">' +
        blocks[i] + '</span></div></div></div>';
    }
    if (end < COUNT) html += '<div class="ph" style="height:' + ((COUNT - end) * H) + 'px"></div>';
    wrap.innerHTML = html;
  }

  scroller.addEventListener('scroll', function () {
    clearTimeout(timer);
    timer = setTimeout(render, 200);
  });
  render();
})();
</script>
</body></html>`;

// ---------------------------------------------------------------------------
// 3. Shadow DOM 文档（MDN / Web Component 形态）
//    light DOM 里放不会渲染的诱饵：没有 slot，就不该出现在输出里
// ---------------------------------------------------------------------------
const DOC_SHADOW = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Shadow DOM 文档 - 云文档</title></head>
<body>
<div id="app">
  <doc-body></doc-body>
</div>
<script>
(function () {
  var host = document.querySelector('doc-body');
  var root = host.attachShadow({ mode: 'open' });
  root.innerHTML = [
    '<h1>§SH01§ Shadow 里的标题</h1>',
    '<p>§SH02§ 这一段正文在 shadow root 里面，outerHTML 抓不到它。</p>',
    '<pre><code class="language-js">const shadow = true;\\nconsole.log(\\'§SH03§\\');</code></pre>',
    '<table><thead><tr><th>列</th><th>值</th></tr></thead>',
    '<tbody><tr><td>§SH04§</td><td>通过</td></tr></tbody></table>'
  ].join('');
  // 没有 <slot>，这些 light DOM 子节点不会渲染，抓进输出就是重复/污染
  var d = document.createElement('div');
  d.innerHTML = '<p>§DECOY-LIGHT§ 这段不该出现</p>';
  host.appendChild(d);
})();
</script>
</body></html>`;

// ---------------------------------------------------------------------------
// 3b. 会渲染的 light DOM：slot 投影，以及空影子壳里的正文
// ---------------------------------------------------------------------------
const DOC_SLOT = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Slot 文档</title></head>
<body>
<doc-slot></doc-slot>
<doc-empty></doc-empty>
<script>
(function () {
  var slotted = document.querySelector('doc-slot');
  slotted.attachShadow({ mode: 'open' }).innerHTML = '<div><slot></slot></div>';
  slotted.innerHTML = '<p>§SLOT§ 插槽里的原文</p>';

  var empty = document.querySelector('doc-empty');
  empty.attachShadow({ mode: 'open' }).innerHTML = '<style>:host{display:block}</style>';
  empty.innerHTML = '<p>§EMPTYSHADOW§ 影子是空的，正文在 light DOM</p>';
})();
</script>
</body></html>`;

// ---------------------------------------------------------------------------
// 3c. 虚拟列表把新块追加到 DOM 末尾，阅读顺序必须以版面位置为准
// ---------------------------------------------------------------------------
const DOC_ORDER = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>乱序虚拟列表</title>
<style>
  html, body { margin: 0; height: 100%; overflow: hidden; }
  #doc-scroll { height: 320px; overflow: auto; }
  #wrap { position: relative; height: 900px; }
  .block { position: absolute; left: 0; right: 0; height: 160px; }
</style></head>
<body>
<div id="doc-scroll"><div id="wrap"></div></div>
<script>
(function () {
  var wrap = document.getElementById('wrap');
  var scroller = document.getElementById('doc-scroll');
  function block(id, text, top) {
    var d = document.createElement('div');
    d.className = 'block';
    d.setAttribute('data-block-id', id);
    d.style.position = 'absolute';
    d.style.left = '0';
    d.style.right = '0';
    d.style.height = '160px';
    d.style.top = top + 'px';
    d.textContent = text;
    return d;
  }
  // DOM 顺序故意和阅读顺序相反。A 要滚动后才追加到末尾，但版面位置在最上面。
  function mount(id, text, top) {
    var d = block(id, text, top);
    wrap.appendChild(d);
    return d;
  }
  mount('d', '§ORD-D§ 第四段', 600);
  mount('c', '§ORD-C§ 第三段', 400);
  mount('b', '§ORD-B§ 第二段', 200);
  scroller.addEventListener('scroll', function () {
    if (document.getElementById('block-a')) return;
    setTimeout(function () {
      var a = mount('a', '§ORD-A§ 第一段', 0);
      a.id = 'block-a';
    }, 200);
  });
})();
</script>
</body></html>`;

// ---------------------------------------------------------------------------
// 4. 静态长文档：没有虚拟滚动，抓取策略不能把它搞出重复或丢失
// ---------------------------------------------------------------------------
const docLong = (n) => `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>静态长文档 - 云文档</title></head>
<body><div class="docx-editor"><h1>静态长文档</h1>
${longDoc(n)}
</div></body></html>`;

// ---------------------------------------------------------------------------
// 5. 合法重复内容：同一屏内三段一模一样，去重不能误删
// ---------------------------------------------------------------------------
const DOC_DUPLICATES = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>重复内容文档 - 云文档</title></head>
<body><div class="docx-editor"><h1>重复内容</h1>
<p>§DUP§ 这一段在文档里原样出现了三次，是合法重复，不是滚动造成的重复。</p>
<p>§DUP§ 这一段在文档里原样出现了三次，是合法重复，不是滚动造成的重复。</p>
<p>§DUP§ 这一段在文档里原样出现了三次，是合法重复，不是滚动造成的重复。</p>
<p>§PAD§ 用来占位的普通段落，保证正文密度足够。</p>
<p>§PAD2§ 再来一段普通内容，让 Readability 不要误判这是模板页。</p>
</div></body></html>`;

// ---------------------------------------------------------------------------
// 6. 懒加载图片：src 是占位图，真实地址在 data-src
// ---------------------------------------------------------------------------
const LAZY_IMAGES = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>懒加载图片文章</title></head>
<body><article>
<h1>懒加载图片</h1>
<p>§L01§ 这一段的图片用了懒加载，src 是占位图，真实地址在 data-src。抓取时应该取真实地址，否则下载下来是一堆 1x1 透明图。</p>
<p><img src="/img/placeholder.gif" data-src="/img/real.png" alt="懒加载图"></p>
<p>§L02§ 第二段用来保证文章密度，避免 Readability 判定失败。</p>
<p>§L03§ 第三段继续补充内容，让正文长度达到可提取的阈值。</p>
</article></body></html>`;

// 飞书正文图经常同时带一个可访问的地址和一段内联位图。
// 内联位图有几十万字符，写进 Markdown 预览就是一整面乱码。
const INLINE_PNG_A = 'data:image/png;base64,' + 'A'.repeat(3200);
const INLINE_PNG_B = 'data:image/png;base64,' + 'B'.repeat(3200);
const DOC_IMAGE_URLS = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>图片地址选择</title></head>
<body><article>
<h1>图片地址选择</h1>
<p>§IMG1§ 第一张图同时有网络地址和一段很长的 data URL。剪藏必须用网络地址。</p>
<p><img alt="双地址" src="/img/real.png" data-url="${INLINE_PNG_A}"></p>
<p>§IMG2§ 第二张图只有内联位图，正文里不能出现整段 base64。</p>
<p><img alt="只有位图" src="${INLINE_PNG_B}"></p>
<p>§IMG3§ 第三段用来保证文章密度，避免 Readability 把图片连同正文丢掉。</p>
<p>§IMG4§ 第四段继续补充内容，让正文长度达到可提取的阈值。</p>
</article></body></html>`;

// 飞书正文图经常只有 blob: 地址。这个地址离开页面就失效，不能写进 Markdown。
const DOC_BLOB_IMAGE = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>内联位图</title></head>
<body><article>
<h1>内联位图</h1>
<p>§BLOB§ 这张图的地址是浏览器临时生成的 blob，剪藏必须把它收成文件。</p>
<p><img id="shot" alt="临时位图"></p>
<p>§BLOB2§ 第二段用来保证文章密度，避免正文提取把图片丢掉。</p>
<p>§BLOB3§ 第三段继续补充内容，让正文长度达到可提取的阈值。</p>
<canvas id="c" width="480" height="240" style="display:none"></canvas>
<script>
(function () {
  var canvas = document.getElementById('c');
  var ctx = canvas.getContext('2d');
  ctx.fillStyle = '#2f6f4e';
  ctx.fillRect(0, 0, 480, 240);
  ctx.fillStyle = '#f4e7c5';
  for (var i = 0; i < 40; i++) ctx.fillRect(i * 12, (i * 17) % 200, 8, 30);
  canvas.toBlob(function (blob) {
    document.getElementById('shot').src = URL.createObjectURL(blob);
  });
})();
</script>
</article></body></html>`;

// 同一篇里两张 blob 图。只断言「有一张 png」会让第二张丢了也变绿。
function blobShots(shots, { shadow = false } = {}) {
  const canvases = shots.map((s) =>
    `<canvas id="c-${s.id}" width="${s.width}" height="${s.height}" style="display:none"></canvas>`
  ).join('');
  const imgs = shots.map((s) => `<img id="${s.id}" alt="${s.alt}">`).join('');
  const figure = shadow ? '<doc-fig id="host"></doc-fig>' : `<p>${imgs}</p>`;
  const mount = shadow
    ? `var root = document.getElementById('host').attachShadow({ mode: 'open' });
       root.innerHTML = ${JSON.stringify(`<p>${imgs}</p>`)};
       var q = function (id) { return root.getElementById(id); };`
    : 'var q = function (id) { return document.getElementById(id); };';
  const paint = shots.map((s) => `
    (function () {
      var canvas = document.getElementById('c-${s.id}');
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '${s.color}';
      ctx.fillRect(0, 0, ${s.width}, ${s.height});
      canvas.toBlob(function (blob) { q('${s.id}').src = URL.createObjectURL(blob); });
    })();`).join('\n');
  return { figure, canvases, script: `${mount}\n${paint}` };
}

function blobArticle({ title, marker, shots, shadow = false }) {
  const parts = blobShots(shots, { shadow });
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${title}</title></head>
<body><article>
<h1>${title}</h1>
<p>${marker} 图旁边的正文必须还在。</p>
${parts.figure}
<p>§TAIL§ 图片后面还有一段，避免正文只剩一张图。</p>
${parts.canvases}
<script>${parts.script}</script>
</article></body></html>`;
}

const DOC_TWO_BLOBS = blobArticle({
  title: '两张临时图',
  marker: '§TWO§',
  shots: [
    { id: 'shot-a', alt: '第一张临时图', color: '#2f6f4e', width: 480, height: 200 },
    { id: 'shot-b', alt: '第二张临时图', color: '#8a3d2f', width: 360, height: 220 }
  ]
});

const DOC_SHADOW_BLOB = blobArticle({
  title: '影子里的临时图',
  marker: '§SHBLOB§',
  shadow: true,
  shots: [{ id: 'shot', alt: '影子位图', color: '#245b8a', width: 320, height: 180 }]
});

const DOC_BLOB_OVERSIZE = blobArticle({
  title: '超大临时图',
  marker: '§HUGE§',
  shots: [{ id: 'shot', alt: '超大位图', color: '#444444', width: 4100, height: 40 }]
});

// 懒加载属性是占位图，src 才是真正的长位图。第二轮「任何网络地址都行」会选中占位图。
const DOC_PLACEHOLDER_WINS = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>占位图压过位图</title></head>
<body><article>
<h1>占位图压过位图</h1>
<p>§PH§ 占位地址不能赢过真正的位图，正文里也不能留下整段 base64。</p>
<p><img alt="占位压过位图" data-src="/img/placeholder.gif" src="${INLINE_PNG_B}"></p>
<p>§PH2§ 第二段用来保证文章密度。</p>
<p>§PH3§ 第三段继续补充内容，让正文长度达到可提取的阈值。</p>
</article></body></html>`;

// 标题里的格式字符曾经整段进了图片目录名，链接变成几百个百分号。
const CF_TITLE = '每日知识沉淀\u2063\u2062\u200c | 2026-07-01';
const DOC_CF_IMAGE = blobArticle({
  title: CF_TITLE,
  marker: '§CFIMG§',
  shots: [{ id: 'shot', alt: '带格式字符标题的图', color: '#6b4c2a', width: 300, height: 160 }]
});

// ---------------------------------------------------------------------------
// 7. 毒字符标题：零宽空格 + 竖线 + 行首点，Chrome downloads 会直接拒绝
// ---------------------------------------------------------------------------
const HOSTILE_TITLE = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>每日知识沉淀\u200b| 2026-07-01</title></head>
<body><article><h1>每日知识沉淀\u200b| 2026-07-01</h1>
<p>§X01§ 标题里带零宽空格和竖线，Chrome 的 downloads API 会以 Invalid filename 拒绝整次下载。</p>
<p>§X02§ 这一段是正文，用来确认即使标题有毒，文件内容仍然是完整的。</p>
</article></body></html>`;

// ---------------------------------------------------------------------------
// 8. 无标题页面
// ---------------------------------------------------------------------------
const NO_TITLE = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title></title></head>
<body><article><p>§N01§ 这个页面没有标题，下载应该回退到 Untitled，而不是产生非法文件名。</p>
<p>§N02§ 第二段用来保证正文密度。</p></article></body></html>`;

// ---------------------------------------------------------------------------
// 9. 严格 CSP 站点：注入必须走 scripting API，不受页面 CSP 限制
// ---------------------------------------------------------------------------
const CSP_STRICT = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>CSP 严格站点</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; object-src 'none'">
</head><body><article><h1>CSP 严格站点</h1>
<p>§C01§ 这个页面禁止内联脚本和外部脚本，扩展仍然必须能抓到正文。</p>
<p>§C02§ 第二段用来保证正文密度。</p>
</article></body></html>`;

// ---------------------------------------------------------------------------
// 10. 路径穿越标题
// ---------------------------------------------------------------------------
const PATH_TRAVERSAL = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>../../evil</title></head>
<body><article><h1>../../evil</h1>
<p>§T01§ 标题里带路径穿越序列，文件必须仍然落在下载目录里。</p>
<p>§T02§ 第二段用来保证正文密度。</p>
</article></body></html>`;

// ---------------------------------------------------------------------------
// 3d. 正文块包在 comment class 里，单元格是 button。
//     外壳清洗必须留下这些正文，同时仍去掉块外面的侧栏和分享按钮。
// ---------------------------------------------------------------------------
const DOC_BLOCK_CHROME = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>外壳样子的正文</title></head>
<body>
<article>
  <h1>外壳样子的正文</h1>
  <p>${'§SHORT§ 这段只够让文章提取成功，不该代表全文。'.repeat(6)}</p>
</article>
<aside class="sidebar"><p>§DECOY§ 侧栏不是正文</p></aside>
<div class="callout-block-comment">
  <div data-block-id="c1" data-block-type="callout"><span class="author-9">§CALLOUT§ 高亮块里的原文</span></div>
</div>
<div data-block-id="t1" data-block-type="table">
  <div><button type="button">§CELL§ 单元格原文</button></div>
  <table>
    <tr><td>§GRID§ 组件甲</td><td>组件乙</td></tr>
    <tr><td>组件丙</td><td>组件丁</td></tr>
  </table>
</div>
<div class="comment-wrapper">
  <div data-block-id="b1" data-block-type="text"><p>§KEPT§ ${'块'.repeat(500)}</p></div>
</div>
<nav><button type="button">§CHROME§ 分享</button></nav>
</body></html>`;

// ---------------------------------------------------------------------------
// 3e. 标题 / 列表 / 高亮块的符号和句子在不同 div 里
// ---------------------------------------------------------------------------
const DOC_BLOCK_TYPES = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>块类型</title></head>
<body>
<article>
  <h1>块类型</h1>
  <div data-block-type="heading2" data-block-id="h"><div>§H§ 第三层：运行后审计</div></div>
  <div data-block-type="bullet" data-block-id="b"><div>•</div><div>§B§ 日志是否完整？</div></div>
  <div data-block-type="ordered" data-block-id="o"><div>1.</div><div>§O§ 范式演进</div></div>
  <div data-block-type="callout" data-block-id="c"><div>💡</div><div>§C§ 来源说明</div></div>
  <div data-block-type="callout" data-block-id="c2">
    <div data-block-type="bullet" data-block-id="b2"><div>•</div><div>§INNER§ 高亮里的列表</div></div>
  </div>
  <p>§TAIL§ 普通段落还在。</p>
</article>
</body></html>`;

// ---------------------------------------------------------------------------
// 11. 超长标题（200 字）：文件名必须被截断且仍能下载
// ---------------------------------------------------------------------------
const LONG_TITLE_TEXT = '超长标题'.repeat(50); // 200 字
const LONG_TITLE = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>${LONG_TITLE_TEXT}</title></head>
<body><article><h1>${LONG_TITLE_TEXT}</h1>
<p>§Y01§ 标题有两百个字，文件名必须被截断到系统能接受的范围内，同时保证下载成功。</p>
<p>§Y02§ 第二段用来保证正文密度。</p>
</article></body></html>`;

// ---------------------------------------------------------------------------
// 12. 飞书多图 + 块内嵌图（测试 Readability 多图 div 误杀 & rewriteFeishuBlocks 吞图）
// ---------------------------------------------------------------------------
const DOC_FEISHU_MULTI_IMAGE = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>过程知识多图 - Feishu Docs</title></head>
<body>
<div class="docx-editor">
  <div data-block-id="1" data-block-type="heading1"><div>§FM-H1§ 工程知识沉淀与图解指南</div></div>
  <div data-block-id="2" data-block-type="text"><p>§FM-P1§ 结果知识有明确的载体和归档流程，但决定项目推进效率的往往是过程知识。这里放足够长的正文段落，保证 Readability 认为文章覆盖率已超过一半，从而暴露它删掉多图容器的问题。</p></div>
  <div data-block-id="3" data-block-type="text"><p>§FM-P2§ 下面连续放三张不包在 figure 里的图片块，这是飞书文档最常见的图文结构。旧逻辑下 Readability 的 _cleanConditionally 会按 img>1 且 p/img<0.5 直接把整组图片删光。</p></div>
  <div class="image-group">
    <div data-block-id="4" data-block-type="image"><img alt="过程图一" src="/img/m1.png"></div>
    <div data-block-id="5" data-block-type="image"><img alt="过程图二" src="/img/m2.png"></div>
    <div data-block-id="6" data-block-type="image"><img alt="过程图三" src="/img/m3.png"></div>
  </div>
  <div data-block-id="7" data-block-type="callout"><div>💡</div><div>§FM-CALLOUT§ 高亮块里的说明文字</div><div><img alt="高亮内图" src="/img/m4.png"></div></div>
  <div data-block-id="8" data-block-type="bullet"><div>•</div><div>§FM-BULLET§ 列表项里带图 <img alt="列表内图" src="/img/m5.png"></div></div>
  <div data-block-id="9" data-block-type="text"><p>§FM-P3§ 结尾段落：确认正文与全部五张图片都在输出里。</p></div>
</div>
</body></html>`;

// ---------------------------------------------------------------------------
// 13. 虚拟滚动 + 预渲染区延迟解码多图（先挂占位空壳，进视口后再异步解码 blob 图）
// ---------------------------------------------------------------------------
const DOC_VIRTUAL_LAZY_IMAGES = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>虚拟滚动延迟多图</title>
<style>
  body { margin: 0; font-family: -apple-system, sans-serif; }
  .shell { display: flex; height: 900px; }
  .sidebar { width: 220px; padding: 12px; }
  #doc-scroll { flex: 1; height: 900px; overflow: auto; position: relative; }
  #spacer { position: relative; width: 1px; }
  #mount { position: absolute; top: 0; left: 0; right: 0; }
  .blk { position: absolute; left: 0; right: 0; height: 220px; padding: 12px 16px; box-sizing: border-box; }
</style></head>
<body>
<div class="shell">
  <aside class="sidebar"><h3>目录</h3><p>§DECOY-TOC§ 侧栏不应进入正文</p></aside>
  <div id="doc-scroll"><div id="spacer"></div><div id="mount"></div></div>
</div>
<script>
(function () {
  var scroller = document.getElementById('doc-scroll');
  var spacer = document.getElementById('spacer');
  var mount = document.getElementById('mount');
  var H = 220;
  var TOTAL = 16;
  spacer.style.height = (TOTAL * H) + 'px';
  var IMAGE_AT = { 2: { alt: '延迟图甲', color: '#2b6cb0' }, 8: { alt: '延迟图乙', color: '#2f855a' }, 13: { alt: '延迟图丙', color: '#b83280' } };
  var blobByIdx = {};
  var decoding = {};

  function makeBlob(idx, color) {
    return new Promise(function (resolve) {
      var c = document.createElement('canvas');
      c.width = 360; c.height = 180;
      var ctx = c.getContext('2d');
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, 360, 180);
      ctx.fillStyle = '#ffffff';
      for (var i = 0; i < 30; i++) ctx.fillRect((i * 19 + idx * 7) % 340, (i * 23) % 160, 12, 12);
      c.toBlob(function (b) { resolve(URL.createObjectURL(b)); });
    });
  }

  var mounted = new Map();
  function render() {
    var top = scroller.scrollTop;
    var view = scroller.clientHeight || 900;
    var visStart = Math.max(0, Math.floor(top / H));
    var visEnd = Math.min(TOTAL - 1, Math.ceil((top + view) / H));
    var overStart = Math.max(0, visStart - 3);
    var overEnd = Math.min(TOTAL - 1, visEnd + 3);

    for (var [idx, node] of mounted.entries()) {
      if (idx < overStart || idx > overEnd) {
        node.remove();
        mounted.delete(idx);
      }
    }
    for (var i = overStart; i <= overEnd; i++) {
      var node = mounted.get(i);
      if (!node) {
        node = document.createElement('div');
        node.className = 'blk';
        node.setAttribute('data-block-id', 'vb-' + (i + 1));
        node.style.top = (i * H) + 'px';
        if (IMAGE_AT[i]) {
          node.setAttribute('data-block-type', 'image');
          // 预渲染区首次挂载时故意是空占位，模拟飞书未进视口不解码图片
          node.innerHTML = '<div class="img-placeholder"></div>';
        } else {
          node.setAttribute('data-block-type', 'text');
          node.innerHTML = '<p>§VL' + String(i + 1).padStart(2, '0') + '§ 虚拟列表图文混合段落，第 ' + (i + 1) + ' 块正文。</p>';
        }
        mount.appendChild(node);
        mounted.set(i, node);
      }
      // 只有真正进入可见视口时，才异步延迟 200ms 挂上解码好的 blob 图
      if (IMAGE_AT[i] && i >= visStart && i <= visEnd && !node.querySelector('img')) {
        (function (idx, el, spec) {
          if (blobByIdx[idx]) {
            el.innerHTML = '<img alt="' + spec.alt + '" src="' + blobByIdx[idx] + '">';
            return;
          }
          if (decoding[idx]) return;
          decoding[idx] = true;
          setTimeout(function () {
            makeBlob(idx, spec.color).then(function (url) {
              blobByIdx[idx] = url;
              decoding[idx] = false;
              if (el.isConnected) {
                el.innerHTML = '<img alt="' + spec.alt + '" src="' + url + '">';
              }
            });
          }, 180);
        })(i, node, IMAGE_AT[i]);
      }
    }
  }
  var timer = null;
  scroller.addEventListener('scroll', function () {
    clearTimeout(timer);
    timer = setTimeout(render, 120);
  });
  render();
})();
</script>
</body></html>`;

// ---------------------------------------------------------------------------
// 14. 同毫秒 4 张外置图 + 含点号标题 + >2MB 超大位图（击穿 Chrome GURL 2MB 限制与文件名损坏）
// ---------------------------------------------------------------------------
const DOC_MULTI_LARGE_BLOBS = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>v2.0 多图落盘测试</title></head>
<body><article>
<h1>v2.0 多图落盘测试</h1>
<p>§MLB1§ 这篇文章标题带点号，正文含四张高噪点位图，其中第一张编码后超过 2MB，用来验证同毫秒命名去重与大图落盘。</p>
<p><img id="b1" alt="超大噪点图"></p>
<p>§MLB2§ 第二张图说明文字。</p>
<p><img id="b2" alt="同毫秒图二"></p>
<p>§MLB3§ 第三张图说明文字。</p>
<p><img id="b3" alt="同毫秒图三"></p>
<p>§MLB4§ 第四张图说明文字。</p>
<p><img id="b4" alt="同毫秒图四"></p>
<p>§MLB5§ 结尾段落，确认全部四张位图都独立落盘在含点号的子目录里。</p>
<script>
(function () {
  var specs = [
    // 1024x768 纯随机 RGBA 噪点：不可压缩，PNG 约 2.3MB，base64 约 3.1MB（稳定超 Chrome 2MB GURL 限制）
    { id: 'b1', w: 1024, h: 768, noise: true, seed: 1 },
    { id: 'b2', w: 320, h: 180, noise: false, color: '#2b6cb0' },
    { id: 'b3', w: 320, h: 180, noise: false, color: '#2f855a' },
    { id: 'b4', w: 320, h: 180, noise: false, color: '#9b2c2c' }
  ];
  specs.forEach(function (s) {
    var c = document.createElement('canvas');
    c.width = s.w; c.height = s.h;
    var ctx = c.getContext('2d');
    if (s.noise) {
      var imgData = ctx.createImageData(s.w, s.h);
      var d = imgData.data;
      var x = 123456789;
      for (var i = 0; i < d.length; i += 4) {
        x = (x * 1664525 + 1013904223) >>> 0;
        d[i] = x & 255;
        d[i + 1] = (x >>> 8) & 255;
        d[i + 2] = (x >>> 16) & 255;
        d[i + 3] = 255;
      }
      ctx.putImageData(imgData, 0, 0);
    } else {
      ctx.fillStyle = s.color;
      ctx.fillRect(0, 0, s.w, s.h);
    }
    c.toBlob(function (b) {
      document.getElementById(s.id).src = URL.createObjectURL(b);
    }, 'image/png');
  });
})();
</script>
</article></body></html>`;

// ---------------------------------------------------------------------------
// 15. 现代图片形态：picture/srcset、SVG 占位图+data-runner-src、share 外壳主图、内联 SVG/Canvas 图表
// ---------------------------------------------------------------------------
const SVG_PLACEHOLDER = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 800 600'%3E%3C/svg%3E";
const DOC_MODERN_IMAGES = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>现代图文与科研图表</title>
<style>
  :root { --accent-stroke: #1d4ed8; --diagram-fill: #e0f2fe; }
  .d3-box rect { fill: var(--diagram-fill); stroke: var(--accent-stroke); stroke-width: 2; }
  .d3-box text { font-family: sans-serif; font-size: 14px; fill: #0f172a; }
</style>
</head>
<body>
<div class="layout">
  <main><article>
    <h1>现代图文与科研图表</h1>
    <p>§MOD1§ 这篇文章覆盖现代网站最常见的五种非传统图片形态，以及两类不应混入正文的干扰图。</p>
    <h2>章节标题<a class="h-anchor" href="#sec"><svg width="16" height="16" viewBox="0 0 16 16"><path d="M2 8h12"></path></svg></a></h2>
    <p>§MOD2§ 第一张是 picture 加 srcset，真实高清地址在 source 的 srcset 里。</p>
    <picture>
      <source srcset="/img/pic-small.png 400w, /img/pic-hd.png 1200w" type="image/png">
      <img src="/img/placeholder.gif" alt="画幅高清图">
    </picture>
    <p>§MOD3§ 第二张是空白 SVG 占位图加自定义懒加载属性 data-runner-src（IEEE Spectrum 形态）。</p>
    <p><img alt="自定义懒加载图" src="${SVG_PLACEHOLDER}" data-runner-src="/img/runner.png" width="800" height="600"></p>
    <p>§MOD4§ 第三张是正文里被 share-tab-img 外壳包住的主图（Readability 负面 class 陷阱）。</p>
    <div class="share-tab-img share-buttons share-trigger">
      <img alt="带分享外壳的主图" src="/img/shared-hero.png" width="800" height="500">
    </div>
    <p>§MOD5§ 第四张是 D3 风格的内联 SVG 架构图，使用了 CSS 变量。</p>
    <figure class="d3-box">
      <svg width="480" height="240" viewBox="0 0 480 240" aria-label="架构示意图">
        <rect x="20" y="40" width="140" height="80" rx="8"></rect>
        <rect x="300" y="40" width="140" height="80" rx="8"></rect>
        <line x1="160" y1="80" x2="300" y2="80" stroke="var(--accent-stroke)" stroke-width="2"></line>
        <text x="90" y="85" text-anchor="middle">Input</text>
        <text x="370" y="85" text-anchor="middle">Loop</text>
      </svg>
      <figcaption>§SVG-CAP§ 架构示意图说明</figcaption>
    </figure>
    <p>§MOD6§ 第五张是正文里的 Canvas 趋势图。</p>
    <figure>
      <canvas id="trend-canvas" width="320" height="180" aria-label="趋势画布图"></canvas>
      <figcaption>§CANVAS-CAP§ 趋势画布说明</figcaption>
    </figure>
    <p>§MOD7§ 结尾段落：确认全部五张内容图都在，且侧栏广告图与 16px 锚点图标未混入。</p>
  </article></main>
  <aside class="sidebar">
    <p>§DECOY-SIDEBAR§ 侧栏推荐</p>
    <img src="/img/ad-sidebar.png" alt="侧栏广告图" width="300" height="250">
  </aside>
</div>
<script>
(function () {
  var c = document.getElementById('trend-canvas');
  var ctx = c.getContext('2d');
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 320, 180);
  ctx.strokeStyle = '#0f766e';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(20, 150);
  ctx.lineTo(120, 90);
  ctx.lineTo(220, 110);
  ctx.lineTo(300, 30);
  ctx.stroke();
})();
</script>
</body></html>`;

// ---------------------------------------------------------------------------
// 16. 跨源 iframe 内部文章（复刻 Hugging Face Space 形态）
// ---------------------------------------------------------------------------
const IFRAME_ARTICLE = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Looped Transformers 内嵌研究长文</title></head>
<body><article>
<h1>Looped Transformers 内嵌研究长文</h1>
<p>§IFRAME-01§ 这篇长文运行在与顶层完全不同的源（cross-origin iframe）里，顶层壳页面只有三十个字的加载提示。如果扩展没有跨 frame 抓取，整篇文章都会丢失。</p>
<p>§IFRAME-02§ 文中的相对地址图片必须按子 frame 的地址解析，而不是按顶层壳页面的域名解析。</p>
<figure>
  <img src="/img/frame-photo.png" alt="框架内配图">
  <figcaption>框架内配图说明</figcaption>
</figure>
<figure>
  <svg width="420" height="220" viewBox="0 0 420 220" aria-label="循环架构图">
    <rect x="20" y="30" width="120" height="70" fill="#dbeafe" stroke="#1e40af" stroke-width="2"></rect>
    <rect x="260" y="30" width="120" height="70" fill="#dcfce7" stroke="#166534" stroke-width="2"></rect>
    <line x1="140" y1="65" x2="260" y2="65" stroke="#1e40af" stroke-width="2"></line>
    <text x="80" y="70" text-anchor="middle">Layer</text>
    <text x="320" y="70" text-anchor="middle">Repeat</text>
  </svg>
  <figcaption>§IFRAME-SVG-CAP§ 循环架构示意图</figcaption>
</figure>
<p>§IFRAME-03§ 结尾段落：确认文章主体、相对图片和内联 SVG 图表都从跨源子 frame 完整提取。</p>
</article></body></html>`;

// ---------------------------------------------------------------------------
// 17. 多张网络图片文章（验证 downloadImages: true 时全部落盘，不是只下一张）
// ---------------------------------------------------------------------------
const MULTI_NET_IMAGES = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>多张网络图片下载</title></head>
<body><article>
<h1>多张网络图片下载</h1>
<p>§NET1§ 第一段正文，用来保证文章密度，确保 Readability 提取完整文章。</p>
<p><img src="/img/net1.png" alt="网络图一"></p>
<p>§NET2§ 第二段正文，紧接第二张网络图片。</p>
<p><img src="/img/net2.png" alt="网络图二"></p>
<p>§NET3§ 第三段正文，紧接第三张网络图片。</p>
<p><img src="/img/net3.png" alt="网络图三"></p>
<p>§NET4§ 结尾段落：开启下载图片后，三张图片必须全部落盘到磁盘。</p>
</article></body></html>`;

// ---------------------------------------------------------------------------
// 服务
// ---------------------------------------------------------------------------

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64'
);

// 24x24 真实 PNG，避免被当成 1x1 追踪像素
const PNG_24X24 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABgAAAAYCAYAAADgdz34AAAAKklEQVR42mNgGAWjYBSMglEwCkbBKBgFo2AUjIJRMApGwSgYBaNgFNADAAAwAAH8A5K8AAAAAElFTkSuQmCC',
  'base64'
);

// MkDocs Material：pre 的第一个孩子不是 code，行号是空锚点；
// 文章内部的 aside 是相关代码卡片，不是侧栏。隐藏帧带 aria-hidden。
const DOC_LINED_CODE = `<!DOCTYPE html><html><head><title>行号代码与相关项目</title></head><body>
<nav>站点导航 §NAV§</nav>
<aside class="sidebar">侧栏广告 §SIDEBAR§</aside>
<main><article>
<h1>行号代码与相关项目</h1>
<p>§PROSE§ 这段正文必须保留，用来对照字数。</p>
<div class="dev-note-share" aria-label="Share this note"><a class="dev-note-share__link" href="https://example.com/share"><svg viewBox="0 0 10 10"></svg></a></div>
<div class="language-python highlight"><pre id="__code_0"><span></span><nav class="md-code__nav"><button type="button">复制</button></nav><code class="md-code__content"><span><a href="#__codelineno-0-1"></a>def keep_me():</span>
<span><a href="#__codelineno-0-2"></a>    return "line-two"</span></code></pre></div>
<aside class="dev-note-project" aria-label="Related code">
<h2>Related code</h2>
<p>Object Oriented Agents</p>
<p>NVIDIA-NeMo/labs-OO-Agents</p>
<a href="https://github.com/NVIDIA-NeMo/labs-OO-Agents">View on GitHub</a>
</aside>
<div class="dev-note-player__stage">
<img src="/img/figure-1.png" alt="可见的示意帧" width="760" height="271">
<img src="/img/frame_00.png" alt="" aria-hidden="true" width="760" height="271">
<img src="/img/frame_01.png" alt="" aria-hidden="true" width="760" height="271">
</div>
</article></main>
<footer>页脚 §FOOTER§</footer>
</body></html>`;

// 语言不在 code 上、行号单独成列、pre 里没有 code。这些都不是 MkDocs 那一种形状。
const DOC_CODE_SHAPES = `<!DOCTYPE html><html><head><title>代码块的几种写法</title></head><body>
<article>
<h1>代码块的几种写法</h1>
<div class="language-ruby highlighter-rouge"><div class="highlight"><pre class="highlight"><code>puts "ruby-keep"</code></pre></div></div>
<div class="highlight"><table class="highlighttable"><tr>
<td class="linenos"><div class="linenodiv"><pre>1
2</pre></div></td>
<td class="code"><div class="highlight"><pre><span></span><code class="language-python">def from_table():
    return "cell"</code></pre></div></td>
</tr></table></div>
<div class="highlight highlight-source-python"><pre><span class="pl-c"># note</span>
<span class="pl-k">def</span> keep_src():
    return 1</pre></div>
<pre><code class="language-js"><a href="https://example.com/post#__codelineno-9-1"></a>const abs = 1;</code></pre>
</article></body></html>`;

// 文章内部的目录和侧栏要删，但不能因此报漏抓。透明帧没有 aria-hidden，只靠 opacity。
const DOC_CHROME_MEASURE = `<!DOCTYPE html><html><head><title>目录不应当算漏抓</title></head><body>
<article>
<h1>目录不应当算漏抓</h1>
<nav>${'目录项甲乙丙丁'.repeat(200)}</nav>
<p>§BODY§ ${'正文句子用于对照字数。'.repeat(30)}</p>
<aside class="sidebar">侧栏 §SIDE§</aside>
<aside class="dev-note-project"><p>卡片内容保留下来给读者看完整说明</p><a href="https://example.com/card">打开卡片</a></aside>
<div class="stage">
<img src="/img/poster.png" alt="海报帧" width="400" height="200" style="opacity:1">
<img src="/img/ghost-frame.png" alt="" width="400" height="200" style="opacity:0">
</div>
</article></body></html>`;

// 飞书正文图有时不换成 blob，src 仍是 /space/api/box/stream/download/ 图片流。
// 离开登录态这个地址就打不开。旁边的普通网络图必须继续留地址。
const DOC_SESSION_IMAGES = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>登录态图片流</title></head>
<body><article>
<h1>登录态图片流</h1>
<p>§SESS§ 这两张图的地址离开页面就失效，必须收成文件。第三张是普通网络图，地址要留下。</p>
<p><img alt="封面甲" width="800" height="450" src="/space/api/box/stream/download/v2/cover/one.png?fallback_source=1&amp;height=1280&amp;width=1280"></p>
<p><img alt="封面乙" width="800" height="450" src="/space/api/box/stream/download/v2/cover/two.png?fallback_source=1&amp;height=1280&amp;width=1280"></p>
<p><img alt="普通网络图" src="/img/real.png" width="640" height="360"></p>
<p>§SESS2§ 普通网络地址仍然留在正文里。</p>
</article></body></html>`;

// 短正文加超长地址。旧口径会把地址长度显示成「抓到的字」。
const DOC_PROSE_COUNT = `<!DOCTYPE html><html><head><title>字数口径</title></head><body>
<article>
<h1>字数口径</h1>
<p>§STATS§ 短句。</p>
<img alt="图" src="/img/${'a'.repeat(900)}.png" width="320" height="180">
<a href="https://example.com/${'b'.repeat(400)}">链</a>
</article></body></html>`;

// 微信公众号表格：单元格文字包在 <section> 里，且表头是 tbody 第一行的 th。
// Turndown 把 SECTION 当块级元素，GFM 若不把单元格收成一行，渲染器就认不出表。
const WECHAT_ARTICLE = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>公众号表格文章</title></head>
<body>
<div id="js_content">
  <h1>§H-WX§ 公众号表格文章</h1>
  <p>§P-WX§ ${'这段正文用来保证提取器能认出文章主体，表格前后都要留下。'.repeat(8)}</p>
  <table>
    <tbody>
      <tr>
        <th><section><span leaf="">§THA§ 核心指标</span></section></th>
        <th><section><span leaf="">§THB§ 数据</span></section></th>
      </tr>
      <tr>
        <td><section><span leaf="">§TDA§ 支出</span></section></td>
        <td><section><span leaf="">§TDB§ 91亿</span></section></td>
      </tr>
    </tbody>
  </table>
  <p>§TAIL-WX§ 表后正文还在。</p>
</div>
</body></html>`;

const SITES = {
  '/article': { html: NEWS_ARTICLE, title: '芯片设计的下一站 - 示例科技媒体' },
  '/wechat-article': { html: WECHAT_ARTICLE, title: '公众号表格文章' },
  '/doc-virtualized': { html: docVirtualized(30), title: '虚拟滚动文档 - 云文档' },
  '/doc-feishu': { html: DOC_FEISHU, title: '飞书云文档 - 异步虚拟列表' },
  '/doc-feishu-bottom': { html: DOC_FEISHU_BOTTOM, title: '飞书云文档 - 停在底部' },
  '/doc-image-urls': { html: DOC_IMAGE_URLS, title: '图片地址选择' },
  '/doc-blob-image': { html: DOC_BLOB_IMAGE, title: '内联位图' },
  '/doc-two-blobs': { html: DOC_TWO_BLOBS, title: '两张临时图' },
  '/doc-shadow-blob': { html: DOC_SHADOW_BLOB, title: '影子里的临时图' },
  '/doc-blob-oversize': { html: DOC_BLOB_OVERSIZE, title: '超大临时图' },
  '/doc-placeholder-wins': { html: DOC_PLACEHOLDER_WINS, title: '占位图压过位图' },
  '/doc-cf-image': { html: DOC_CF_IMAGE, title: CF_TITLE },
  '/doc-feishu-multi-image': { html: DOC_FEISHU_MULTI_IMAGE, title: '过程知识多图 - Feishu Docs' },
  '/doc-virtual-lazy-images': { html: DOC_VIRTUAL_LAZY_IMAGES, title: '虚拟滚动延迟多图' },
  '/doc-multi-large-blobs': { html: DOC_MULTI_LARGE_BLOBS, title: 'v2.0 多图落盘测试' },
  '/doc-modern-images': { html: DOC_MODERN_IMAGES, title: '现代图文与科研图表' },
  '/multi-net-images': { html: MULTI_NET_IMAGES, title: '多张网络图片下载' },
  '/doc-long': { html: docLong(200), title: '静态长文档 - 云文档' },
  '/doc-shadow': { html: DOC_SHADOW, title: 'Shadow DOM 文档 - 云文档' },
  '/doc-slot': { html: DOC_SLOT, title: 'Slot 文档' },
  '/doc-order': { html: DOC_ORDER, title: '乱序虚拟列表' },
  '/doc-block-chrome': { html: DOC_BLOCK_CHROME, title: '外壳样子的正文' },
  '/doc-block-types': { html: DOC_BLOCK_TYPES, title: '块类型' },
  '/doc-duplicates': { html: DOC_DUPLICATES, title: '重复内容文档 - 云文档' },
  '/lazy-images': { html: LAZY_IMAGES, title: '懒加载图片文章' },
  '/hostile-title': { html: HOSTILE_TITLE, title: '每日知识沉淀| 2026-07-01' },
  '/no-title': { html: NO_TITLE, title: '' },
  '/csp': { html: CSP_STRICT, title: 'CSP 严格站点' },
  '/path-traversal': { html: PATH_TRAVERSAL, title: '../../evil' },
  '/long-title': { html: LONG_TITLE, title: LONG_TITLE_TEXT },
  '/doc-400': { html: docLong(400), title: '静态长文档 - 云文档' },
  '/doc-lined-code': { html: DOC_LINED_CODE, title: '行号代码与相关项目' },
  '/doc-code-shapes': { html: DOC_CODE_SHAPES, title: '代码块的几种写法' },
  '/doc-chrome-measure': { html: DOC_CHROME_MEASURE, title: '目录不应当算漏抓' },
  '/doc-prose-count': { html: DOC_PROSE_COUNT, title: '字数口径' },
  '/doc-session-images': { html: DOC_SESSION_IMAGES, title: '登录态图片流' }
};

function startServer() {
  const http = require('http');

  // 第二个不同端口的源，用来构造真实的跨源 iframe（类似 huggingface.co -> *.hf.space）
  const crossServer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    if (pathname.startsWith('/img/')) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      res.end(PNG_24X24);
      return;
    }
    if (pathname === '/iframe-article') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(IFRAME_ARTICLE);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  });

  return new Promise((resolve) => {
    crossServer.listen(0, '127.0.0.1', () => {
      const crossPort = crossServer.address().port;
      const crossOrigin = `http://127.0.0.1:${crossPort}`;

      const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        const pathname = url.pathname;

        if (pathname.startsWith('/img/') || pathname.includes('/space/api/box/stream/download/')) {
          res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
          res.end(pathname.includes('placeholder') ? PNG_1X1 : PNG_24X24);
          return;
        }

        if (pathname === '/iframe-host') {
          const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>Looped transformers - Space Host</title>
<style>html,body{margin:0;height:100%;overflow:hidden;}iframe{width:100vw;height:100vh;border:0;display:block;}</style>
</head>
<body>
<div class="loading-tip">Fetching metadata from the HF Docker repository...</div>
<iframe class="space-iframe" src="${crossOrigin}/iframe-article" title="space app"></iframe>
</body></html>`;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(html);
          return;
        }

        const site = SITES[pathname];
        if (!site) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('not found');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(site.html);
      });

      server.listen(0, '127.0.0.1', () => {
        const { port } = server.address();
        resolve({
          server,
          crossServer,
          port,
          crossPort,
          origin: `http://127.0.0.1:${port}`,
          crossOrigin,
          url: (p) => `http://127.0.0.1:${port}${p}`,
          close: () => Promise.all([
            new Promise((r) => server.close(r)),
            new Promise((r) => crossServer.close(r))
          ])
        });
      });
    });
  });
}

module.exports = { SITES, startServer, BLOCK_TEXT };
