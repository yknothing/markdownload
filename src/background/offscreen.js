/**
 * MarkDownload - 离屏文档转换器
 *
 * 为什么需要它：
 *   MV3 的 Service Worker 里没有真实 DOM（没有 DOMParser，也没有 document.body）。
 *   Readability.js 和 Turndown 都依赖真实 DOM：
 *     - Readability 在 SW 里直接抛 `node.hasAttribute is not a function`；
 *     - Turndown 抛 `Cannot read properties of null (reading 'firstChild')`。
 *   两者一挂，SW 只能退回正则版 fallback，输出就变成一堆链接 + 泄漏的 <script> JSON。
 *
 *   所以真正做「HTML → 文章 → Markdown」的地方是这个离屏文档：它有真 DOMParser，
 *   同一个 Turndown/Readability 跑出来的结果和浏览器里一致。
 *
 * 消息协议：
 *   SW → offscreen: { type: 'md-offscreen-convert', dom, baseURI, title, options, clipSelection, selection }
 *   offscreen → SW: { ok: true, title, markdown, imageList, excerpt, byline }
 *               或 { ok: false, error }
 */

(function () {
  'use strict';

  const MESSAGE_TYPE = 'md-offscreen-convert';
  const CREATE_BLOB_URL_TYPE = 'md-offscreen-create-blob-url';
  const REVOKE_BLOB_URL_TYPE = 'md-offscreen-revoke-blob-url';

  // 懒加载图片：真实地址在 data-* 里，src 往往只是一个占位图。
  // 顺序很关键——必须先把 data-* 试一遍，最后才回退 src。
  // 之前把 'src' 放在数组第一位，占位图就先命中，输出里永远是 placeholder.gif。
  const LAZY_IMAGE_ATTRS = [
    'data-md-current-src',
    'data-src', 'data-original', 'data-zoom-src',
    'data-lazy-src', 'data-img-src', 'data-url',
    'data-runner-src', 'data-actualsrc', 'data-lazy', 'data-echo'
  ];

  // 超过这个长度的 data URL 写进 Markdown 会把预览撑成一整面乱码。
  const DATA_URL_INLINE_LIMIT = 2048;

  function isNetworkImageUrl(value) {
    const v = String(value || '').trim();
    if (!v || /^data:/i.test(v) || /^blob:/i.test(v) || /^javascript:/i.test(v)) return false;
    if (/^https?:\/\//i.test(v) || v.startsWith('//')) return true;
    return !/^[a-z][a-z0-9+.-]*:/i.test(v);
  }

  function isEmptySvgPlaceholder(value) {
    if (!/^data:image\/svg\+xml/i.test(value)) return false;
    if (value.length > 600) return false;
    let decoded = value;
    try {
      const idx = value.indexOf(',');
      if (idx >= 0) {
        const meta = value.slice(0, idx);
        const body = value.slice(idx + 1);
        decoded = /;base64/i.test(meta) ? atob(body) : decodeURIComponent(body);
      }
    } catch (_) {}
    return !/<(?:path|circle|ellipse|polygon|polyline|line|text|image)\b/i.test(decoded);
  }

  function isPlaceholderImage(value) {
    const v = String(value || '').trim();
    if (!v) return true;
    if (/(?:^|[/=])(?:placeholder|spacer|blank|transparent|pixel)\.(?:gif|png|jpe?g|webp|svg)(?:[?#]|$)/i.test(v)) {
      return true;
    }
    if (/^data:image\/gif;base64,R0lGODlhAQAB/i.test(v)) return true;
    if (isEmptySvgPlaceholder(v)) return true;
    return false;
  }

  /** 从 srcset 字符串里挑出分辨率最高的一条 URL */
  function pickFromSrcset(srcset) {
    if (!srcset) return '';
    const raw = String(srcset).trim();
    if (!raw) return '';
    // 按「描述符后跟逗号」拆，避免 URL 自身含逗号时被切碎
    const items = raw.split(/,\s+(?=\S)/).map((part) => part.trim()).filter(Boolean);
    let bestUrl = '';
    let bestScore = -1;
    for (let i = 0; i < items.length; i++) {
      const tokens = items[i].split(/\s+/);
      const url = tokens[0];
      if (!url) continue;
      const desc = tokens[1] || '';
      let score = 0;
      const wMatch = /^(\d+)w$/i.exec(desc);
      const xMatch = /^(\d+(?:\.\d+)?)x$/i.exec(desc);
      if (wMatch) score = Number(wMatch[1]);
      else if (xMatch) score = Number(xMatch[1]) * 1000;
      if (score > bestScore || !bestUrl) {
        bestScore = score;
        bestUrl = url;
      }
    }
    return bestUrl;
  }

  function imageAttrValues(node) {
    const values = [];
    const seen = new Set();
    const push = (val) => {
      const trimmed = val && String(val).trim();
      if (!trimmed || seen.has(trimmed)) return;
      seen.add(trimmed);
      values.push(trimmed);
    };

    // 若位于 <picture> 内，优先收集兄弟 <source> 的 srcset 高清候选
    if (node.parentElement && node.parentElement.tagName === 'PICTURE') {
      const sources = node.parentElement.querySelectorAll('source');
      for (let i = 0; i < sources.length; i++) {
        push(pickFromSrcset(sources[i].getAttribute('data-srcset')));
        push(pickFromSrcset(sources[i].getAttribute('srcset')));
        push(sources[i].getAttribute('src'));
      }
    }

    for (let i = 0; i < LAZY_IMAGE_ATTRS.length; i++) {
      push(node.getAttribute(LAZY_IMAGE_ATTRS[i]));
    }
    push(pickFromSrcset(node.getAttribute('data-srcset')));
    push(pickFromSrcset(node.getAttribute('srcset')));
    push(node.getAttribute('src'));
    return values;
  }

  // 懒加载属性与 <picture>/<source> 优先于 src，但 data URL 不能压过已经有的网络地址。
  // 占位图（含空白 SVG 占位与 1x1 透明 GIF）不能压过后面的真图，包括 src 上的长位图。
  function pickImageSrc(node) {
    if (!node || typeof node.getAttribute !== 'function') return '';
    const values = imageAttrValues(node);
    const network = values.filter((v) => isNetworkImageUrl(v) && !isPlaceholderImage(v));
    if (network.length) return network[0];
    const inline = values.filter((v) => /^data:/i.test(v) && !isPlaceholderImage(v));
    if (inline.length) return inline[0];
    const anyNetwork = values.filter(isNetworkImageUrl);
    if (anyNetwork.length) return anyNetwork[0];
    const anyNonPlaceholder = values.filter((v) => !isPlaceholderImage(v));
    if (anyNonPlaceholder.length) return anyNonPlaceholder[0];
    return values[0] || '';
  }

  function shouldExternalizeDataUrl(src, imgStyle, node) {
    if (!src || !String(src).startsWith('data:')) return false;
    // base64 是用户明确要求内联。noImage 在出图之前就已经丢掉。
    // originalSource 只保留网络地址，不能把超长位图或内联图表写回正文。
    if (imgStyle === 'base64' || imgStyle === 'noImage') return false;
    if (node && node.getAttribute && node.getAttribute('data-md-graphic') === '1') return true;
    // 登录态图片流离开页面就失效。哪怕字节不多，也要收成文件，不能把那段地址留在正文里。
    if (node && node.getAttribute && node.getAttribute('data-md-session') === '1') return true;
    return src.length > DATA_URL_INLINE_LIMIT;
  }

  function resolveUrl(href, baseURI) {
    if (!href) return '';
    const raw = String(href).trim();
    if (!raw) return '';
    try {
      return new URL(raw, baseURI || self.location.href).href;
    } catch (_) {
      return raw;
    }
  }

  // ---------------------------------------------------------------------
  // 文本量度量 / 文档模式辅助
  // ---------------------------------------------------------------------
  const normLen = (s) => String(s || '').replace(/\s+/g, '').length;
  const normText = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const stripTags = (html) => String(html || '').replace(/<[^>]*>/g, ' ');

  /** 页面 chrome：导航/侧栏/页脚/工具条之类，文档模式下要摘掉 */
  const BOILER_SELECTOR = [
    'script', 'style', 'noscript', 'template', 'link', 'meta', 'iframe',
    'svg', 'canvas', 'form', 'button', 'input', 'select', 'textarea',
    'nav', 'aside', 'header', 'footer',
    '[role="navigation"]', '[role="banner"]', '[role="complementary"]',
    '[role="search"]', '[role="menu"]'
  ].join(',');

  // 只对明确是「外围件」的 class 下手，不含 header/footer 这种容易误伤正文小标题的词
  const BOILER_CLASS_RE = /(^|[-_])(sidebar|side-bar|sidenav|navbar|nav-bar|toolbar|tool-bar|menu|breadcrumb|banner|advert|advertisement|comment|comments|share|related|recommend|pagination|pager)([-_]|$)/i;
  // 即使里面带图片也明确属于外围件的 class（侧栏、评论头像、广告、推荐、导航）
  const STRICT_BOILER_CLASS_RE = /(^|[-_])(sidebar|side-bar|sidenav|navbar|nav-bar|menu|breadcrumb|advert|advertisement|comment|comments|related|recommend|pagination|pager)([-_]|$)/i;
  const CHROME_CONTAINER_SEL = 'nav,aside,footer,[role="navigation"],[role="complementary"],[role="banner"],[role="menu"]';

  // 飞书的正文块自己会带 comment/button/textarea：高亮块的 class 里有 comment，
  // 表格单元格是 button。这些是正文，不是页面外壳。
  // closest 只看自己和祖先。外壳 class 经常包在块外面（callout-block-comment），
  // 只判断「在块里面」会把外层连同正文一起摘掉。包着正文块的节点也要留下。
  function isDocumentBlock(n) {
    return !!(n && n.matches && n.matches('[data-block-id],[data-block-type]'));
  }

  function inDocumentBlock(n) {
    return !!(n && n.closest && n.closest('[data-block-id],[data-block-type]'));
  }

  function containsDocumentBlock(n) {
    if (!n || !n.querySelector) return false;
    if (isDocumentBlock(n)) return true;
    return !!n.querySelector('[data-block-id],[data-block-type]');
  }

  function keepWithDocument(n) {
    return inDocumentBlock(n) || containsDocumentBlock(n);
  }

  function isContentImageElement(img) {
    if (!img || img.tagName !== 'IMG') return false;
    const src = pickImageSrc(img);
    if (!src || isPlaceholderImage(src)) return false;
    const w = Number(img.getAttribute('width') || 0);
    const h = Number(img.getAttribute('height') || 0);
    // 排除明确声明的小头像/小图标
    if (w > 0 && w <= 48 && h > 0 && h <= 48) return false;
    return true;
  }

  function hasProtectedContentImage(n) {
    if (!n || !n.querySelectorAll) return false;
    if (n.closest && n.closest(CHROME_CONTAINER_SEL)) return false;
    const imgs = n.querySelectorAll('img');
    for (let i = 0; i < imgs.length; i++) {
      if (isContentImageElement(imgs[i])) return true;
    }
    return false;
  }

  function stripBoilerplate(root) {
    root.querySelectorAll(BOILER_SELECTOR).forEach((n) => {
      const tag = n.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT' || tag === 'TEMPLATE') {
        n.remove();
        return;
      }
      if (keepWithDocument(n)) return;
      // 文章内部的 aside 经常是正文附块（相关代码、引用卡），不是页面侧栏。
      // 侧栏 aside 在 article/main 外面，仍然删。
      if (tag === 'ASIDE' && n.closest && n.closest('article, main, [role="main"]')) return;
      n.remove();
    });

    root.querySelectorAll('[class]').forEach((n) => {
      if (!n.isConnected) return;
      if (keepWithDocument(n)) return;
      const cls = n.getAttribute('class') || '';
      if (!BOILER_CLASS_RE.test(cls)) return;
      // 正文主图常包在 share-tab-img / cover-wrap 之类浮层容器里，只删明确的外围件，不误杀正文大图。
      if (!STRICT_BOILER_CLASS_RE.test(cls) && hasProtectedContentImage(n)) return;
      n.remove();
    });
  }

  /**
   * 找到「装着几乎全部文字的最内层容器」。
   * 一路往文字最多的孩子里下钻，只要那个孩子占了父级 95% 以上的文字。
   * 这样能自然避开导航/侧栏（它们文字少），落到正文容器上。
   */
  function pickMainContentNode(root) {
    const len = (el) => normLen(el.textContent);
    let cur = root;
    for (let guard = 0; guard < 20; guard++) {
      const curLen = len(cur);
      if (curLen === 0) break;
      let best = null;
      let bestLen = 0;
      let blockChildren = 0;
      for (const child of cur.children) {
        const l = len(child);
        if (l > bestLen) { best = child; bestLen = l; }
        if (containsDocumentBlock(child)) blockChildren += 1;
      }
      // 多个正文块并列时，下钻会只留下最长的那一块，高亮和表格就被切掉。
      if (blockChildren >= 2) break;
      if (!best || bestLen < 200 || bestLen < curLen * 0.95) break;
      // 下钻到「最长的孩子」会把旁边的正文附块切掉，例如文章末尾的相关代码卡片。
      const asides = cur.querySelectorAll ? cur.querySelectorAll('aside') : [];
      const dropsAside = Array.from(asides).some((a) =>
        normLen(a.textContent) > 40 && a !== best && !best.contains(a));
      if (dropsAside) break;
      cur = best;
    }
    return cur;
  }

  /** 文档模式：整块正文照收，不做「挑一篇文章」的启发式 */
  function documentModeHtml(doc) {
    if (!doc || !doc.body) return '';
    const clone = doc.body.cloneNode(true);
    stripBoilerplate(clone);
    const main = pickMainContentNode(clone) || clone;
    return main.innerHTML || '';
  }

  // 侧栏、评论、广告。不含 related：文章末尾的「相关代码 / 相关阅读」是正文附块。
  const ASIDE_CHROME_RE = /(^|[-_])(sidebar|side-bar|sidenav|navbar|menu|advert|advertisement|comment|comments|pagination|pager)([-_]|$)/i;

  /** Readability 会把 aside 整段删掉。文章或 main 里的附块要补回转换结果。 */
  function restoreContentAsides(html, doc) {
    if (!doc || !doc.querySelectorAll) return html;
    const all = Array.from(doc.querySelectorAll('article aside, main aside, [role="main"] aside'));
    const asides = all.filter((a) => {
      if (a.parentElement && a.parentElement.closest('aside')) return false;
      const cls = `${a.getAttribute('class') || ''} ${a.id || ''}`;
      if (ASIDE_CHROME_RE.test(cls)) return false;
      // 一两字的标记留下没意义。一句话的相关卡片要留下。
      return normLen(a.textContent) > 8;
    });
    if (!asides.length) return html;
    const have = normText(stripTags(html));
    const missing = asides.filter((a) => {
      const snippet = normText(a.textContent).slice(0, 80);
      return snippet && !have.includes(snippet);
    });
    if (!missing.length) return html;
    return html + missing.map((a) => a.outerHTML).join('');
  }

  function sanitizePathSegment(value, fallback = 'Untitled', maxLen = 120) {
    let cleaned = String(value || fallback)
      .replace(/[\x00-\x1F<>:"/\\|?*]/g, '_')
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
      .replace(/\.\.+/g, '.')
      .replace(/\s+/g, '_')
      .replace(/^[._\s]+|[._\s]+$/g, '');
    if (cleaned.length > maxLen) cleaned = cleaned.slice(0, maxLen).replace(/[._\s]+$/g, '');
    return cleaned || fallback;
  }

  function sanitizeTitle(title) {
    return sanitizePathSegment(title, 'Untitled', 120);
  }

  function uniqueImageFilename(fn, usedSet) {
    if (!usedSet.has(fn)) {
      usedSet.add(fn);
      return fn;
    }
    const slash = fn.lastIndexOf('/');
    const dir = slash >= 0 ? fn.slice(0, slash + 1) : '';
    const file = slash >= 0 ? fn.slice(slash + 1) : fn;
    const dot = file.lastIndexOf('.');
    const stem = dot > 0 ? file.slice(0, dot) : file;
    const ext = dot > 0 ? file.slice(dot) : '';
    let i = 1;
    let candidate = `${dir}${stem}_${i}${ext}`;
    while (usedSet.has(candidate)) {
      i += 1;
      candidate = `${dir}${stem}_${i}${ext}`;
    }
    usedSet.add(candidate);
    return candidate;
  }

  function generateImageFilename(src, options, pageTitle, seq = 0) {
    let prefix = options.imagePrefix || '';
    if (prefix) {
      prefix = prefix.replace('{pageTitle}', sanitizeTitle(pageTitle));
      prefix = prefix
        .split('/')
        .map((seg) => seg ? sanitizePathSegment(seg, 'images', 100) : '')
        .filter(Boolean)
        .join('/');
      if (prefix) prefix += '/';
    }

    let base = '';
    if (typeof src === 'string' && src.startsWith('data:')) {
      const m = /^data:([^;,]+)/i.exec(src);
      const mime = m ? m[1].toLowerCase() : 'image/png';
      const extMap = {
        'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif',
        'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp'
      };
      const ext = extMap[mime] || 'png';
      const suffix = seq > 0 ? `_${seq}` : '';
      base = `image_${Date.now()}${suffix}.${ext}`;
    } else {
      const noQuery = String(src).split('?')[0].split('#')[0];
      const parts = noQuery.split('/');
      let rawName = parts[parts.length - 1] || 'image';
      try { rawName = decodeURIComponent(rawName); } catch (_) {}
      const dot = rawName.lastIndexOf('.');
      const stem = sanitizePathSegment(dot > 0 ? rawName.slice(0, dot) : rawName, 'image', 100);
      const ext = dot > 0 && /^\.[A-Za-z0-9]{1,8}$/.test(rawName.slice(dot)) ? rawName.slice(dot) : '.jpg';
      base = stem + ext;
    }
    return prefix + base;
  }

  /**
   * 在送入 Readability 之前规范化并保护正文图片：
   *   1. 解析 <picture>/<source>/懒加载属性，把真实地址写到 img[src]；
   *   2. 把正文里被 share/social 等负面 class 包住的纯图片容器（如 share-tab-img）
   *      和连续多图容器里的内容图片包进 <figure>，避免 Readability._cleanConditionally
   *      因 img>1 && p/img<0.5 或 weight<0 把正文多图整块误杀。
   */
  const UNSAFE_WRAPPER_RE = /(?:share|social|banner|cover-wrap|popup|extra|tool)/i;

  function isInsideBoilerContainer(node) {
    if (!node || !node.closest) return false;
    if (node.closest(CHROME_CONTAINER_SEL)) return true;
    let cur = node.parentElement;
    while (cur && cur.tagName !== 'BODY') {
      const cls = cur.getAttribute ? (cur.getAttribute('class') || '') : '';
      if (STRICT_BOILER_CLASS_RE.test(cls) && !keepWithDocument(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function prepareImagesForReadability(root, baseURI) {
    if (!root || !root.querySelectorAll) return;
    const doc = root.ownerDocument || root;

    // 1. 先处理 <picture>：把解析出的高清地址落到里面的 <img> 上
    Array.from(root.querySelectorAll('picture')).forEach((pic) => {
      const img = pic.querySelector('img');
      if (img) {
        const chosen = pickImageSrc(img);
        if (chosen) {
          const abs = resolveUrl(chosen, baseURI);
          if (abs) img.setAttribute('src', abs);
        }
      }
    });

    // 2. 规范化所有 <img> 的 src，并保护正文图片不被 Readability 误杀
    Array.from(root.querySelectorAll('img')).forEach((img) => {
      if (!img.isConnected) return;
      const chosen = pickImageSrc(img);
      if (chosen) {
        const abs = resolveUrl(chosen, baseURI);
        if (abs) img.setAttribute('src', abs);
      }
      if (!isContentImageElement(img)) return;
      if (isInsideBoilerContainer(img)) return;

      // 剥离只包着一张主图的负面 class 外壳（如 IEEE Spectrum 的 div.share-tab-img）
      let host = img.parentElement;
      if (host && host.tagName === 'PICTURE') host = host.parentElement;
      if (host && host.tagName === 'DIV' && !keepWithDocument(host)) {
        const cls = host.getAttribute('class') || '';
        const textLen = normLen(host.textContent);
        if (UNSAFE_WRAPPER_RE.test(cls) && !STRICT_BOILER_CLASS_RE.test(cls) && textLen < 80) {
          const fig = doc.createElement('figure');
          const moveNode = img.parentElement && img.parentElement.tagName === 'PICTURE' ? img.parentElement : img;
          fig.appendChild(moveNode);
          host.replaceWith(fig);
          return;
        }
      }

      // 其余正文图片若不在 <figure> 内，套一层 <figure> 让 Readability 豁免 _cleanConditionally
      if (!img.closest('figure')) {
        const target = img.parentElement && img.parentElement.tagName === 'PICTURE' ? img.parentElement : img;
        const parent = target.parentNode;
        if (parent && target.tagName !== 'FIGURE') {
          const fig = doc.createElement('figure');
          if (parent.getAttribute && parent.getAttribute('data-block-type') === 'image') {
            carryBlockId(parent, fig);
          }
          parent.insertBefore(fig, target);
          fig.appendChild(target);
        }
      }
    });
  }

  /**
   * 页面 HTML 是不可信输入。MV3 扩展页的 CSP 禁止内联事件（script-src 'self'）。
   * DOMParser 在解析 onclick / onerror 时就会记一条
   * “Executing inline event handler violates CSP”，并出现在 chrome://extensions 的错误页。
   * 必须在解析前从标签上拿掉这些属性和 javascript: URL，解析之后再扫一遍兜底。
   */
  function findTagEnd(src, start) {
    let quote = '';
    for (let i = start; i < src.length; i++) {
      const c = src[i];
      if (quote) {
        if (c === quote) quote = '';
        continue;
      }
      if (c === '"' || c === "'") {
        quote = c;
        continue;
      }
      if (c === '>') return i + 1;
    }
    return src.length;
  }

  function sanitizeTag(tag) {
    const open = /^<\/?[^<>\s/>]+/i.exec(tag);
    if (!open || tag.startsWith('</')) return tag;
    let rest = tag.slice(open[0].length).replace(/\s*\/?\s*>$/, '');
    const selfClose = /\/\s*>$/.test(tag);
    const kept = [];
    const re = /([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let match;
    while ((match = re.exec(rest))) {
      const name = match[1];
      const lower = name.toLowerCase();
      const hasValue = match[0].includes('=');
      const value = match[2] != null ? match[2] : match[3] != null ? match[3] : (match[4] || '');
      if (lower.length > 2 && lower.startsWith('on')) continue;
      if (lower === 'srcdoc') continue;
      if (hasValue && /^(?:href|src|action|formaction|poster|xlink:href)$/.test(lower) && /^\s*javascript:/i.test(value)) {
        kept.push(`${name}="#"`);
        continue;
      }
      kept.push(match[0]);
    }
    return `${open[0]}${kept.length ? ` ${kept.join(' ')}` : ''}${selfClose ? ' />' : '>'}`;
  }

  function neutralizeActiveHtml(html) {
    const src = String(html || '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
      .replace(/<script\b[^>]*\/?>/gi, '');
    let out = '';
    for (let i = 0; i < src.length;) {
      if (src[i] !== '<') {
        out += src[i];
        i += 1;
        continue;
      }
      if (src.startsWith('<!--', i)) {
        const end = src.indexOf('-->', i + 4);
        const next = end === -1 ? src.length : end + 3;
        out += src.slice(i, next);
        i = next;
        continue;
      }
      const end = findTagEnd(src, i);
      out += sanitizeTag(src.slice(i, end));
      i = end;
    }
    return out;
  }

  function dropInlineHandlers(root) {
    if (!root || !root.querySelectorAll) return;
    const nodes = [root];
    root.querySelectorAll('*').forEach((el) => nodes.push(el));
    nodes.forEach((el) => {
      if (!el.attributes) return;
      Array.from(el.attributes).forEach((attr) => {
        const name = attr.name.toLowerCase();
        if ((name.length > 2 && name.startsWith('on')) || name === 'srcdoc') {
          el.removeAttribute(attr.name);
          return;
        }
        if (/^(?:href|src|action|formaction|poster|xlink:href)$/.test(name) && /^\s*javascript:/i.test(attr.value)) {
          el.setAttribute(attr.name, '#');
        }
      });
    });
  }

  function parsePageHtml(html) {
    const doc = new DOMParser().parseFromString(neutralizeActiveHtml(html), 'text/html');
    dropInlineHandlers(doc.documentElement || doc);
    return doc;
  }

  function countContentImages(html) {
    if (!html) return 0;
    try {
      const d = parsePageHtml(`<div id="__c">${html}</div>`);
      const root = d.getElementById('__c');
      if (!root) return 0;
      let n = 0;
      root.querySelectorAll('img').forEach((img) => {
        if (isContentImageElement(img)) n += 1;
      });
      return n;
    } catch (_) {
      return 0;
    }
  }

  /** 把页面 HTML 解析成 Readability 的文章对象；Readability 失败时退回 body */
  function extractArticle(dom, baseURI, fallbackTitle, captureMode = '') {
    const doc = parsePageHtml(dom);

    // 关键：DOMParser 生成的是一个"游离文档"，它的 baseURI 是离屏文档自己的地址
    // （chrome-extension://<id>/...）。Readability 会用它把相对链接/图片绝对化，
    // 不插 <base> 的话正文里的相对地址会被改成 chrome-extension:// 开头的死链。
    if (baseURI) {
      try {
        const base = doc.createElement('base');
        base.setAttribute('href', baseURI);
        (doc.head || doc.documentElement).prepend(base);
      } catch (e) {
        console.warn('[offscreen] 注入 <base> 失败:', e && e.message);
      }
    }

    // Readability 会把嵌套 div 摊成 p，data-block-type 跟着没了。
    // 在它和文档模式摘外壳之前，先把飞书块改成标题、列表、引用。
    rewriteFeishuBlocks(doc.body || doc);
    // 语言类名经常在 pre 外面。Readability 会拆掉包裹层，先抄到 code 上。
    hoistCodeLanguage(doc.body || doc);

    // 滚动合并已经只收正文块（无侧栏/导航），直接走文档模式避免 Readability 按新闻规则误杀多图。
    if (captureMode === 'scroll-merge') {
      const body = doc.body;
      if (!body) throw new Error('页面没有 body，无法提取');
      const docHtml = documentModeHtml(doc);
      return {
        title: (doc.title || fallbackTitle || 'Untitled').trim(),
        content: docHtml,
        textContent: body.textContent || '',
        excerpt: '',
        byline: '',
        siteName: '',
        lang: doc.documentElement ? doc.documentElement.lang : '',
        baseURI: baseURI || self.location.href,
        __doc: doc,
        __forceDocumentMode: true,
        docTextLength: normLen(body.textContent || '')
      };
    }

    let article = null;
    try {
      const clone = doc.cloneNode(true);
      // 去掉明显不是正文的东西，减少 Readability 误判
      clone.querySelectorAll('script, style, noscript, template').forEach((n) => n.remove());
      prepareImagesForReadability(clone.body || clone, baseURI);
      const parsed = new Readability(clone, {
        charThreshold: 100,
        // Readability 默认会把 class 全剥掉，`<code class="language-js">` 的语言标记
        // 就是这么丢的——围栏块只剩一对裸 ```。保留 class 才能把语言带进 Markdown。
        keepClasses: true
      }).parse();
      if (parsed && parsed.content && parsed.content.trim()) article = parsed;
    } catch (e) {
      console.warn('[offscreen] Readability 失败:', e && e.message);
    }

    if (!article) {
      const body = doc.body;
      if (!body) throw new Error('页面没有 body，无法提取');
      article = {
        title: (doc.title || fallbackTitle || 'Untitled').trim(),
        content: body.innerHTML,
        textContent: body.textContent || '',
        excerpt: '',
        byline: '',
        siteName: '',
        lang: doc.documentElement ? doc.documentElement.lang : ''
      };
    }

    article.baseURI = baseURI || self.location.href;
    if (!article.title) article.title = fallbackTitle || 'Untitled';
    // 带上解析后的文档和整页文字量，供 convert() 判断「是不是只抓到一小截」
    article.__doc = doc;
    article.docTextLength = normLen(doc.body ? doc.body.textContent : '');
    return article;
  }

  /** 清洗正文 HTML：去掉脚本/样式，绝对化链接与图片地址 */
  function sanitizeContent(html, baseURI) {
    const doc = parsePageHtml(`<div id="__md_root">${html}</div>`);
    const root = doc.getElementById('__md_root');
    if (!root) return html;

    root.querySelectorAll('script, style, noscript, template, link, meta').forEach((n) => n.remove());
    normalizeCodeBlocks(root);
    dropHiddenImages(root);
    // 只剩图标、没有文字的链接（分享按钮、行号锚点）转出来是 [](url)。
    root.querySelectorAll('a[href]').forEach((a) => {
      if (a.closest('pre')) return;
      if ((a.textContent || '').trim()) return;
      if (a.querySelector('img')) return;
      a.remove();
    });

    root.querySelectorAll('a[href]').forEach((a) => {
      const abs = resolveUrl(a.getAttribute('href'), baseURI);
      if (abs) a.setAttribute('href', abs);
    });

    root.querySelectorAll('img').forEach((img) => {
      const chosen = pickImageSrc(img);
      if (!chosen) return;
      const abs = resolveUrl(chosen, baseURI);
      if (abs) img.setAttribute('src', abs);
    });

    return root.innerHTML;
  }

  /**
   * MkDocs / Material 的代码块不是 <pre><code> 紧挨着：
   * <pre> 里先放一个空 span 和复制按钮 nav，<code> 才是第三个子节点，
   * 每一行还有一个空的 <a href="#__codelineno-N">。
   * Turndown 因此不把它当围栏代码，而是当成带兄弟节点的行内 code，
   * 空锚点变成 [](页面地址#__codelineno-N)，围栏也消失。
   */
  function languageOn(el) {
    if (!el || !el.getAttribute) return '';
    const cls = el.getAttribute('class') || '';
    const viaClass = cls.match(/(?:^|\s)(?:language|lang)-([A-Za-z0-9_+-]+)/)
      || cls.match(/(?:^|\s)highlight-source-([A-Za-z0-9_+-]+)/);
    if (!viaClass) return '';
    if (viaClass[1] === 'highlight' || viaClass[1] === 'text') return '';
    return viaClass[1];
  }

  /** 语言类名可能在 code 上，也可能在 pre 外面的包裹层上。 */
  function codeLanguage(el) {
    let cur = el;
    for (let depth = 0; cur && depth < 5; depth += 1, cur = cur.parentElement) {
      const lang = languageOn(cur);
      if (lang) return lang;
    }
    return '';
  }

  function inlineImageHidden(img) {
    const style = (img.getAttribute('style') || '').toLowerCase();
    return /opacity\s*:\s*0(?:\.0+)?(?!\d|\.)/.test(style) || /visibility\s*:\s*hidden/.test(style);
  }

  /** aria-hidden 的图，以及同一容器里叠在可见图下面的透明空图，都不是正文。 */
  function dropHiddenImages(root) {
    root.querySelectorAll('img').forEach((img) => {
      if (!img.isConnected) return;
      const marked = img.getAttribute('aria-hidden') === 'true' || img.hasAttribute('hidden');
      if (marked) {
        img.remove();
        return;
      }
      if (!inlineImageHidden(img)) return;
      if ((img.getAttribute('alt') || '').trim()) return;
      const parent = img.parentElement;
      if (!parent) return;
      const hasVisibleSibling = Array.from(parent.querySelectorAll('img')).some((other) => {
        if (other === img || !other.isConnected) return false;
        if (other.getAttribute('aria-hidden') === 'true' || other.hasAttribute('hidden')) return false;
        if (inlineImageHidden(other)) return false;
        return true;
      });
      if (hasVisibleSibling) img.remove();
    });
  }

  function hoistCodeLanguage(root) {
    if (!root || !root.querySelectorAll) return;
    root.querySelectorAll('pre').forEach((pre) => {
      const lang = codeLanguage(pre);
      if (!lang) return;
      let code = pre.querySelector('code');
      if (!code) {
        code = (pre.ownerDocument || root.ownerDocument).createElement('code');
        while (pre.firstChild) code.appendChild(pre.firstChild);
        pre.appendChild(code);
      }
      const cls = code.getAttribute('class') || '';
      const escaped = lang.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp('(?:^|\\s)language-' + escaped + '(?:\\s|$)').test(cls)) return;
      code.setAttribute('class', `${cls} language-${lang}`.trim());
    });
  }

  /** 文章模式不会再跑一遍外壳清理。目录、页眉页脚、侧栏 aside 在这里删。 */
  function stripInnerChrome(html) {
    const doc = parsePageHtml(`<div id="__md_root">${html}</div>`);
    const root = doc.getElementById('__md_root');
    if (!root) return html;
    root.querySelectorAll('nav, header, footer, [role="navigation"], [role="banner"]').forEach((n) => n.remove());
    root.querySelectorAll('aside').forEach((a) => {
      const cls = `${a.getAttribute('class') || ''} ${a.id || ''}`;
      if (ASIDE_CHROME_RE.test(cls)) a.remove();
    });
    return root.innerHTML;
  }

  function normalizeCodeBlocks(root) {
    root.querySelectorAll('td.linenos, .linenodiv, .line-numbers-rows').forEach((n) => n.remove());
    root.querySelectorAll('table.highlighttable').forEach((table) => {
      const pre = table.querySelector('pre');
      if (pre) table.replaceWith(pre);
    });
    root.querySelectorAll('a[href]').forEach((a) => {
      const href = a.getAttribute('href') || '';
      if (!/#__codelineno-/.test(href)) return;
      const text = a.textContent || '';
      if (text) a.replaceWith(root.ownerDocument.createTextNode(text));
      else a.remove();
    });
    root.querySelectorAll('pre').forEach((pre) => {
      pre.querySelectorAll('nav, button').forEach((n) => n.remove());
      const code = pre.querySelector('code');
      if (!code) return;
      Array.from(pre.children).forEach((child) => {
        if (child !== code) child.remove();
      });
    });
  }

  /**
   * 把 Readability 降级的 H1 提回来。
   *
   * Readability 认为「标题已经进了 title 字段」，会把正文里第一个 H1 改成 H2。
   * 后果是页面自己的 h1 和 h2 在输出里都变成 `##`——层级塌陷，读者看不出结构。
   * 判断依据是原始文档里确实有一个 H1，且正文第一个标题与它同文。
   */
  function restoreDemotedH1(html, origDoc) {
    try {
      if (!origDoc) return { html, restored: false };
      const origH1 = origDoc.querySelector('h1');
      if (!origH1) return { html, restored: false };
      const origText = normText(origH1.textContent);
      if (!origText) return { html, restored: false };

      const doc = parsePageHtml(`<div id="__md_root">${html}</div>`);
      const root = doc.getElementById('__md_root');
      if (!root) return { html, restored: false };

      const first = root.querySelector('h1,h2,h3,h4,h5,h6');
      if (!first || first.tagName !== 'H2') return { html, restored: false };
      if (normText(first.textContent) !== origText) return { html, restored: false };

      const h1 = doc.createElement('h1');
      h1.innerHTML = first.innerHTML;
      first.replaceWith(h1);
      return { html: root.innerHTML, restored: true };
    } catch (e) {
      console.warn('[offscreen] 还原 H1 失败:', e && e.message);
      return { html, restored: false };
    }
  }

  // 和 turndown GFM 的 isHeadingRow 对齐：有表头的表仍走 GFM，没有表头的才在这里接住。
  function tableHasHeading(table) {
    const row = table.rows && table.rows[0];
    if (!row || !row.parentNode) return false;
    const parent = row.parentNode;
    if (parent.nodeName === 'THEAD') return true;
    const allTh = row.childNodes.length > 0 &&
      Array.prototype.every.call(row.childNodes, (n) => n.nodeName === 'TH');
    if (!allTh || parent.firstChild !== row) return false;
    if (parent.nodeName === 'TABLE') return true;
    if (parent.nodeName !== 'TBODY') return false;
    const prev = parent.previousSibling;
    return !prev || (prev.nodeName === 'THEAD' && /^\s*$/i.test(prev.textContent || ''));
  }

  function blockText(node) {
    return String(node.textContent || '').replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();
  }

  const FEISHU_BLOCK_RE = /^(heading[1-6]|bullet|ordered|todo|callout|quote)$/;

  function feishuBlockDepth(node) {
    let depth = 0;
    for (let n = node; n; n = n.parentElement) depth += 1;
    return depth;
  }

  function carryBlockId(from, to) {
    const id = from.getAttribute('data-block-id');
    if (id) to.setAttribute('data-block-id', id);
  }

  // 飞书的标题、列表、高亮块是 div：符号一块，句子一块，外层块里还会再套块。
  // 转成 h/ul/ol/blockquote 之后，Readability 不会把它们摊平，Turndown 也不会把整节收成一行。
  // 先处理最里面的块。外层如果已经包着标题或列表，就保留这些子节点，不再用整段 textContent。
  function rewriteFeishuBlocks(root) {
    if (!root || !root.querySelectorAll) return;
    const nodes = Array.from(root.querySelectorAll('[data-block-type]'));
    nodes.sort((a, b) => {
      const byDepth = feishuBlockDepth(b) - feishuBlockDepth(a);
      if (byDepth) return byDepth;
      const pos = a.compareDocumentPosition(b);
      if (pos & 4) return -1;
      if (pos & 2) return 1;
      return 0;
    });

    nodes.forEach((node) => {
      if (!node.isConnected) return;
      const type = node.getAttribute('data-block-type') || '';
      if (!FEISHU_BLOCK_RE.test(type)) return;
      const doc = node.ownerDocument;
      const structured = node.querySelector('h1,h2,h3,h4,h5,h6,ul,ol,blockquote,table,pre');
      const hasMedia = !!node.querySelector('img,picture,figure');
      const heading = /^heading([1-6])$/.exec(type);

      if (type === 'callout' || type === 'quote') {
        const bq = doc.createElement('blockquote');
        carryBlockId(node, bq);
        if (structured || hasMedia) {
          while (node.firstChild) bq.appendChild(node.firstChild);
        } else {
          const text = blockText(node).replace(/^(\p{Extended_Pictographic}\uFE0F?)(?=\S)/u, '$1 ');
          bq.textContent = text;
        }
        node.replaceWith(bq);
        return;
      }

      if (heading && (structured || hasMedia)) {
        const frag = doc.createDocumentFragment();
        const titleNodes = [];
        const rest = [];
        Array.from(node.childNodes).forEach((child) => {
          const isStruct = child.nodeType === 1 &&
            (child.matches('h1,h2,h3,h4,h5,h6,ul,ol,blockquote,table,pre,img,picture,figure')
              || !!child.querySelector('img,picture,figure'));
          if (isStruct || rest.length) rest.push(child);
          else titleNodes.push(child);
        });
        const title = titleNodes.map((n) => n.textContent || '').join(' ')
          .replace(/\p{Cf}/gu, '').replace(/\s+/g, ' ').trim();
        if (title) {
          const h = doc.createElement('h' + heading[1]);
          carryBlockId(node, h);
          h.textContent = title;
          frag.appendChild(h);
        }
        rest.forEach((n) => frag.appendChild(n));
        node.replaceWith(frag);
        return;
      }

      if (structured) {
        const parent = node.parentNode;
        while (node.firstChild) parent.insertBefore(node.firstChild, node);
        node.remove();
        return;
      }

      const raw = blockText(node);
      if (!raw && !hasMedia) {
        node.remove();
        return;
      }

      if (heading) {
        const h = doc.createElement('h' + heading[1]);
        carryBlockId(node, h);
        h.textContent = raw;
        node.replaceWith(h);
        return;
      }

      const ordered = type === 'ordered';
      const todo = type === 'todo';
      let text = raw;
      let start = 1;
      if (ordered) {
        const num = /^(\d+)\s*[.、)]?\s*/.exec(text);
        start = num ? Number(num[1]) : 1;
        text = text.replace(/^\d+\s*[.、)]?\s*/, '');
      } else if (todo) {
        text = text.replace(/^[☐☑✓✔]\s*/, '');
      } else {
        text = text.replace(/^[•·●◦▪▸►]\s*/, '');
      }
      if (!text && !hasMedia) {
        node.remove();
        return;
      }

      const li = doc.createElement('li');
      if (hasMedia) {
        // 列表项里带图片时不能用 textContent 覆盖，保留图片节点并只摘掉纯项目符号节点。
        if (todo) {
          const box = doc.createElement('input');
          box.setAttribute('type', 'checkbox');
          if (/[☑✓✔]/.test(raw)) box.setAttribute('checked', '');
          li.appendChild(box);
        }
        Array.from(node.childNodes).forEach((child) => {
          const t = String(child.textContent || '').replace(/\p{Cf}/gu, '').trim();
          const hasChildMedia = child.nodeType === 1 && (child.matches('img,picture,figure') || !!child.querySelector('img,picture,figure'));
          if (!hasChildMedia && (/^[•·●◦▪▸►☐☑✓✔]$/.test(t) || (ordered && /^\d+[.、)]?$/.test(t)))) {
            return;
          }
          li.appendChild(child);
        });
      } else if (todo) {
        const box = doc.createElement('input');
        box.setAttribute('type', 'checkbox');
        if (/[☑✓✔]/.test(raw)) box.setAttribute('checked', '');
        li.appendChild(box);
        li.appendChild(doc.createTextNode(text));
      } else {
        li.textContent = text;
      }

      const prev = node.previousElementSibling;
      const listTag = ordered ? 'OL' : 'UL';
      if (prev && prev.nodeName === listTag) {
        prev.appendChild(li);
        node.remove();
        return;
      }
      const list = doc.createElement(ordered ? 'ol' : 'ul');
      carryBlockId(node, list);
      if (ordered && start !== 1) list.setAttribute('start', String(start));
      list.appendChild(li);
      node.replaceWith(list);
    });
  }

  function plainTable(table) {
    const lines = [];
    Array.from(table.rows || []).forEach((tr) => {
      const cells = Array.from(tr.cells || []).map((c) =>
        String(c.textContent || '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim()
      );
      if (!cells.some((c) => c)) return;
      lines.push('| ' + cells.join(' | ') + ' |');
    });
    if (!lines.length) return '';
    const cols = Math.max(1, (lines[0].match(/\|/g) || []).length - 1);
    const sep = '| ' + Array(cols).fill('---').join(' | ') + ' |';
    return '\n\n' + [lines[0], sep].concat(lines.slice(1)).join('\n') + '\n\n';
  }

  // GFM 表格的每一行必须是单行。td/th 是块级元素，Turndown 不会替它们 trim；
  // 单元格里再包一层 section/p 时，内容会变成前后带空行的多行文本。
  // 只去掉换行：\s 还会吃掉 &nbsp;，普通单元格里的不换行空格会被改掉。
  function flattenTableCell(content) {
    return String(content || '')
      .replace(/\r\n?|\n|\u2028|\u2029/g, ' ')
      .replace(/^[ \t]+|[ \t]+$/g, '');
  }

  function gfmTableCell(content, node) {
    const parent = node && node.parentNode;
    const index = parent ? Array.prototype.indexOf.call(parent.childNodes, node) : 0;
    const prefix = index === 0 ? '| ' : ' ';
    return prefix + flattenTableCell(content) + ' |';
  }

  function buildTurndownService(options, article, imageList) {
    const service = new TurndownService({
      headingStyle: options.headingStyle || 'atx',
      hr: options.hr || '___',
      bulletListMarker: options.bulletListMarker || '-',
      codeBlockStyle: options.codeBlockStyle || 'fenced',
      fence: options.fence || '```',
      emDelimiter: options.emDelimiter || '_',
      strongDelimiter: options.strongDelimiter || '**',
      linkStyle: options.linkStyle || 'inlined',
      linkReferenceStyle: options.linkReferenceStyle || 'full'
    });

    // GFM：表格、删除线、围栏代码块
    try { service.use(turndownPluginGfm.gfm); } catch (e) { console.warn('[offscreen] gfm 插件加载失败', e && e.message); }

    // 覆盖 GFM 的单元格规则：保留行内 Markdown，但去掉会拆行的空白。
    service.addRule('tableCellSingleLine', {
      filter: ['th', 'td'],
      replacement: (content, node) => gfmTableCell(content, node)
    });

    // GFM 只转换「第一行全是 th」的表，其余表会原样留下 <table style=...>。
    // 飞书的网格没有表头，于是模板正文变成几万字的标签。没有表头也按单元格文本转成表。
    service.addRule('plainTables', {
      filter: (node) => node.nodeName === 'TABLE' && !tableHasHeading(node),
      replacement: (_content, node) => plainTable(node)
    });

    // 这些标签里的内容一律不要（<script> 的 JSON 就是从这里漏出去的）
    service.remove(['script', 'style', 'noscript', 'template']);

    // <small>/<big> 是纯展示标签，原样保留会在 markdown 里留下裸 HTML（图注就是这么来的），
    // 所以只保留有语义的标签，small/big 退化成它们的文字内容。
    service.keep(['iframe', 'sub', 'sup', 'u', 'ins', 'del']);

    if (options.turndownEscape === false) {
      service.escape = (s) => s;
    }

    const usedImageNames = new Set(Object.values(imageList));
    let dataImageSeq = 0;

    function renderImageMarkdown(src, alt, title, node) {
      const imgStyle = options.imageStyle || 'markdown';
      if (imgStyle === 'noImage') return '';
      if (!src) return '';

      const resolved = resolveUrl(src, article.baseURI);
      let displayedSrc = resolved;
      // 超长 data URL 或内联图表没有可展示的网络地址。即使用户选了原地址，正文也改记短文件名。
      const externalized = shouldExternalizeDataUrl(resolved, imgStyle, node);
      const localize = !!options.downloadImages || externalized;
      if (localize) {
        let unique = imageList[resolved];
        if (!unique) {
          if (resolved.startsWith('data:')) dataImageSeq += 1;
          const fn = generateImageFilename(resolved, options, article.title || '', dataImageSeq);
          unique = uniqueImageFilename(fn, usedImageNames);
          imageList[resolved] = unique;
        }
        const showLocalName = imgStyle !== 'base64' && (imgStyle !== 'originalSource' || externalized);
        if (showLocalName) {
          if (imgStyle.indexOf('obsidian') === 0) {
            displayedSrc = imgStyle === 'obsidian-nofolder'
              ? unique.substring(unique.lastIndexOf('/') + 1)
              : unique;
          } else {
            displayedSrc = unique.split('/').map((s) => encodeURI(s)).join('/');
          }
        }
      }

      if ((imgStyle || '').indexOf('obsidian') === 0) return `![[${displayedSrc}]]`;
      if (!displayedSrc) return '';
      return `![${alt}](${displayedSrc}${title ? ` "${title}"` : ''})`;
    }

    // 图片：懒加载属性 + 绝对地址 + 各种 imageStyle
    service.addRule('markdownloadImages', {
      filter: (node) => node.nodeName === 'IMG',
      replacement: (_content, node) => {
        const src = pickImageSrc(node);
        const alt = node.getAttribute('alt') || '';
        const title = node.getAttribute('title') || '';
        return renderImageMarkdown(src, alt, title, node);
      }
    });

    // <picture>：优先使用内部 <img>（pickImageSrc 已合并兄弟 <source srcset>），没有 <img> 时直接读 <source>
    service.addRule('markdownloadPicture', {
      filter: (node) => node.nodeName === 'PICTURE',
      replacement: (_content, node) => {
        const img = node.querySelector && node.querySelector('img');
        if (img) {
          const src = pickImageSrc(img);
          const alt = img.getAttribute('alt') || '';
          const title = img.getAttribute('title') || '';
          return renderImageMarkdown(src, alt, title, img);
        }
        const source = node.querySelector && node.querySelector('source');
        const src = source
          ? (pickFromSrcset(source.getAttribute('data-srcset'))
            || pickFromSrcset(source.getAttribute('srcset'))
            || source.getAttribute('src')
            || '')
          : '';
        return renderImageMarkdown(src, '', '', node);
      }
    });

    // 代码块：保留语言标记 + 按内容长度扩围栏。
    // 用户选了缩进风格时不要盖掉 Turndown 自己的缩进规则。
    if ((options.codeBlockStyle || 'fenced') !== 'indented') {
      service.addRule('markdownloadFencedCode', {
        filter: (node) => {
          if (node.nodeName !== 'PRE') return false;
          if (node.closest && node.closest('td.linenos, .linenodiv')) return false;
          if (node.querySelector && node.querySelector('code')) return true;
          return !!codeLanguage(node);
        },
        replacement: (content, node) => {
          const codeNode = node.querySelector && node.querySelector('code');
          const lang = codeLanguage(codeNode || node);
          const code = (codeNode ? codeNode.textContent : node.textContent) || '';
          const fenceChar = (options.fence || '```').charAt(0);
          let fenceSize = 3;
          const fenceRegex = new RegExp(`${fenceChar}{3,}`, 'g');
          let m;
          while ((m = fenceRegex.exec(code))) {
            if (m[0].length >= fenceSize) fenceSize = m[0].length + 1;
          }
          const fence = fenceChar.repeat(fenceSize);
          return `\n\n${fence}${lang}\n${code.replace(/\n$/, '')}\n${fence}\n\n`;
        }
      });
    }

    return service;
  }

  function convert(payload) {
    const {
      dom, baseURI, title, options = {},
      clipSelection, selection, pageTextLength, captureMode = ''
    } = payload;
    const article = extractArticle(dom, baseURI, title, captureMode);

    // 选区模式：直接用选中的 HTML
    let contentHtml;
    let mode = article.__forceDocumentMode ? 'document' : 'article';

    if (clipSelection && selection) {
      contentHtml = String(selection);
      mode = 'selection';
    } else if (article.__forceDocumentMode) {
      contentHtml = article.content;
    } else {
      contentHtml = article.content;

      // 覆盖率守卫（文字 + 图片双维度）：
      // 1. Readability 在文档型页面（飞书/语雀/Notion）有时只留下一截正文；
      // 2. Readability 也会保留全部文字却删掉正文里的多张图片（如非 <figure> 多图 div）。
      const articleLen = normLen(stripTags(article.content));
      const pageLen = pageTextLength || article.docTextLength || articleLen;
      const docHtml = documentModeHtml(article.__doc);
      const docLen = normLen(stripTags(docHtml));

      const lowTextCoverage = pageLen > 300 && articleLen < pageLen * 0.5 && docLen > articleLen * 1.2;
      const countPres = (html) => (String(html || '').match(/<pre[\s>]/gi) || []).length;
      const articleImgs = countContentImages(article.content);
      const docImgs = countContentImages(docHtml);
      const lostCode = countPres(docHtml) > countPres(article.content) && docLen >= articleLen;
      // 图片几乎不占文字量，所以不能要求文档模式的文字比文章模式更多。
      // 短页面也会被 Readability 收成「只剩一个代码块」。
      const lostImages = docImgs > articleImgs
        && (articleImgs === 0 || (docImgs >= 2
          && docLen >= articleLen * 0.8
          && docLen <= Math.max(articleLen * 2.5, 4000)));

      if (lowTextCoverage || lostImages || lostCode) {
        contentHtml = docHtml;
        mode = 'document';
        console.log('[offscreen] 改用文档模式:', {
          reason: lowTextCoverage ? 'text-coverage' : (lostCode ? 'code-retention' : 'image-retention'),
          articleLen, pageLen, docLen
        });
      }
    }

    // Readability 会把页面自己的 H1 降成 H2，导致 h1/h2 在输出里同层。
    // 先把它提回来，再决定要不要补标题——提回来了就不该再补一个 H1。
    let restoredH1 = false;
    if (mode !== 'selection') {
      const fixed = restoreDemotedH1(contentHtml, article.__doc);
      contentHtml = fixed.html;
      restoredH1 = fixed.restored;
    }

    if (mode !== 'selection') contentHtml = restoreContentAsides(contentHtml, article.__doc);
    if (mode !== 'selection') contentHtml = stripInnerChrome(contentHtml);
    const cleanHtml = sanitizeContent(contentHtml, article.baseURI);

    const imageList = {};
    const service = buildTurndownService(options, article, imageList);
    let markdown = service.turndown(cleanHtml);

    if (options.linkStyle === 'referenced' && service.references) {
      // Turndown 自身已处理引用式链接，这里不需要额外操作
    }

    const finalTitle = (article.title || title || 'Untitled').trim();

    // Readability 会把文章标题吃掉（挪进 title 字段），正文里就没有 H1 了。
    // 落盘的 .md 应该自带标题，否则打开文件看不出这篇是什么。
    // 但如果页面自己就有 H1（上面刚提回来），再补一个就变成两个一级标题。
    if (finalTitle && !restoredH1) {
      const headLines = markdown.split('\n').filter((l) => l.trim()).slice(0, 3);
      const hasH1 = headLines.some((l) => /^#\s+\S/.test(l));
      if (!hasH1) markdown = `# ${finalTitle}\n\n${markdown}`;
    }

    // 标题来自 document.title，不经过正文的格式字符清洗。水印在这里去掉。
    markdown = markdown.replace(/\p{Cf}/gu, '');

    return {
      title: finalTitle,
      markdown,
      imageList,
      excerpt: article.excerpt || '',
      byline: article.byline || '',
      stats: {
        mode,
        pageTextLength: pageTextLength || article.docTextLength || 0,
        articleTextLength: normLen(stripTags(article.content)),
        docTextLength: article.docTextLength || 0,
        outputTextLength: normLen(markdown)
      }
    };
  }

  function dataUrlToBlob(dataUrl) {
    const idx = dataUrl.indexOf(',');
    if (idx < 0) throw new Error('Invalid data URL');
    const meta = dataUrl.slice(5, idx);
    const body = dataUrl.slice(idx + 1);
    const isBase64 = /;base64$/i.test(meta);
    const mime = (meta.replace(/;base64$/i, '').split(';')[0] || 'application/octet-stream').trim();
    if (isBase64) {
      const bin = atob(body);
      const len = bin.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(body)], { type: mime });
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message) return undefined;

    if (message.type === CREATE_BLOB_URL_TYPE) {
      try {
        let blob;
        if (typeof message.dataUrl === 'string') {
          blob = dataUrlToBlob(message.dataUrl);
        } else {
          blob = new Blob([String(message.text || '')], {
            type: message.mimeType || 'text/markdown;charset=utf-8'
          });
        }
        const blobUrl = URL.createObjectURL(blob);
        sendResponse({ ok: true, blobUrl });
      } catch (e) {
        sendResponse({ ok: false, error: (e && e.message) || String(e) });
      }
      return true;
    }

    if (message.type === REVOKE_BLOB_URL_TYPE) {
      try {
        if (message.blobUrl) URL.revokeObjectURL(message.blobUrl);
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: (e && e.message) || String(e) });
      }
      return true;
    }

    if (message.type !== MESSAGE_TYPE) return undefined;
    try {
      const result = convert(message);
      sendResponse({ ok: true, ...result });
    } catch (e) {
      console.error('[offscreen] 转换失败:', e);
      sendResponse({ ok: false, error: (e && e.message) || String(e) });
    }
    return true;
  });

  console.log('[offscreen] MarkDownload 离屏转换器已就绪');
})();
