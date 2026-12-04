/**
 * MarkDownload - 页面内容捕获器（运行在页面里）
 *
 * 为什么不能直接用 document.documentElement.outerHTML：
 *   1. 虚拟滚动。飞书/语雀/Notion 这类文档编辑器只把「视口附近」的块挂进 DOM，
 *      剩下的用占位层撑高度。静态抓一次 outerHTML，只能拿到当前那一屏。
 *      实测（2026-10-21）：飞书 wiki 文档只抓到 244 字符，就是当时那一屏。
 *   2. Shadow DOM。outerHTML 不含 shadow root 里的内容，代码块会整段消失。
 *
 * 做法（重点：不靠启发式猜「这是不是虚拟滚动」，而是先滚一遍、用结果说话）：
 *   - 在可滚动容器里做一次短探测，选「滚动后真的出现新块」的那个。
 *     不能选字数最多的：飞书侧栏往往比当前这一屏正文更吵，文档自己的
 *     滚动容器却在更里面，而且 body 根本不滚。
 *   - 飞书的块用 data-block-id，挂在两层包装之下，视口外直接卸掉。
 *     只拆一层孩子会把整列收成一个单元，后面滚出来的块全部被当成同一个。
 *   - 换块是滚动之后的异步渲染（实测要几百毫秒），只等两帧会永远停在第一屏。
 *   - 只有当滚过之后拿到的正文明显变多时才采用滚动结果，否则用静态快照。
 *   - 抓完还原滚动位置。序列化走自己的 walker，带出 shadow root，
 *     且不带不会渲染的 light DOM。
 *
 * 注入方式（popup 里）：
 *   chrome.scripting.executeScript({ target, files: ['contentScript/capture.js'] })
 *   chrome.scripting.executeScript({ target, func: () => globalThis.__MD_CAPTURE__() })
 */

(() => {
  'use strict';

  // 扩展重载后，页面里可能还留着上一版函数。每次注入都覆盖，避免继续跑旧抓取。

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
  const VOID_TAGS = new Set([
    'AREA', 'BASE', 'BR', 'COL', 'EMBED', 'HR', 'IMG', 'INPUT',
    'LINK', 'META', 'PARAM', 'SOURCE', 'TRACK', 'WBR'
  ]);

  // ---------------------------------------------------------------------
  // 序列化：自带 walker，把 shadow root 的内容也带出来
  // ---------------------------------------------------------------------
  const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escAttr = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

  // 飞书标题和段尾会塞一串格式字符当水印，包括 ZWJ。它们不是正文。
  const WATERMARK_RE = /\p{Cf}/gu;

  function shadowHasSlot(root) {
    return !!(root && root.querySelector && root.querySelector('slot'));
  }

  function shadowHasVisual(root) {
    return !!(root && root.querySelector && root.querySelector('img, picture, svg, canvas'));
  }

  // 隔离世界里 slot.assignedNodes() 可能是空的。
  // 序列化影子树时记下宿主，无名 slot 就投影宿主的子节点。
  let activeSlotHost = null;

  function projectedNodes(slot) {
    const assigned = slot.assignedNodes ? slot.assignedNodes({ flatten: true }) : [];
    if (assigned && assigned.length) return assigned;
    if (activeSlotHost && !(slot.getAttribute && slot.getAttribute('name'))) return activeSlotHost.childNodes;
    return slot.childNodes;
  }

  // 同一时刻、同一父节点下的阅读顺序。视口坐标够用：兄弟共享滚动偏移。
  // 虚拟列表在不同滚动位置才第一次见到块时，必须把祖先的 scrollTop 加回去，
  // 否则后出现的块视口坐标都接近 0，排序会退回 DOM 追加顺序。
  function layoutY(el) {
    if (!el || !el.getBoundingClientRect) return 0;
    let y = el.getBoundingClientRect().top;
    let n = el.parentElement;
    while (n && n !== document.body && n !== document.documentElement) {
      y += n.scrollTop || 0;
      n = n.parentElement;
    }
    y += window.scrollY || window.pageYOffset || 0;
    return y;
  }

  function childList(nodeList) {
    const nodes = [];
    for (let i = 0; i < nodeList.length; i++) nodes.push(nodeList[i]);
    const elements = nodes.filter((n) => n.nodeType === 1);
    const blocks = elements.filter((el) => el.hasAttribute && el.hasAttribute('data-block-id'));
    // 这一层就是虚拟列表的块。占位节点和正文混在一起时不动，避免把旁支排进来。
    if (blocks.length < 3 || blocks.length !== elements.length) return nodes;
    const sorted = blocks.slice().sort((a, b) => layoutY(a) - layoutY(b));
    const changed = sorted.some((el, i) => el !== blocks[i]);
    return changed ? sorted : nodes;
  }

  function serializeChildren(nodeList, out) {
    const nodes = childList(nodeList);
    for (let i = 0; i < nodes.length; i++) serializeNode(nodes[i], out);
  }

  // 自定义元素只是组件壳，用户看见的是它投影出来的普通标签。
  // 把壳写进结果后，Readability 会把每个壳当成一篇独立文章，只留文字最多的那个。
  function isCustomElement(tag) {
    return tag.indexOf('-') !== -1;
  }

  function serializeInnards(node, out) {
    // 有 shadow root 时，按浏览器实际会渲染的那一侧走：
    //   - 影子里有 <slot>：槽位上的 light DOM 会被投影出来，必须带上
    //   - 影子里有可见文字或图片/图表：浏览器渲染的是影子树，light DOM 不渲染
    //   - 影子里完全为空：空影子只是壳，正文仍在 light DOM
    if (!node.shadowRoot) {
      serializeChildren(node.childNodes, out);
      return;
    }
    const shadow = node.shadowRoot;
    const prevHost = activeSlotHost;
    activeSlotHost = node;
    try {
      const shadowVisible = shadowHasSlot(shadow) || contentTextLen(shadow) > 0
        || shadowHasVisual(shadow);
      if (shadowVisible) serializeChildren(shadow.childNodes, out);
      else serializeChildren(node.childNodes, out);
    } finally {
      activeSlotHost = prevHost;
    }
  }

  // 飞书把已经解码的正文图放在 blob: 地址上。这个地址离开当前页就失效。
  // 序列化时改抄画布上的位图，后面再收成短文件名，不把 blob 写进 Markdown。
  // 画布吃不下或还没解码时，也不留 blob：换成一个短标记，避免失效地址进正文。
  // 正文里的大尺寸 <svg>/<canvas> 图表（如 D3 示意图）也在页面上下文内拍成自包含图像，
  // 避免转换阶段丢掉样式变量或被当作页面装饰删掉。
  const UNEXPORTED_IMAGE = 'unexported:image';
  const CHROME_ANCESTOR_SEL = 'nav,header,footer,aside,button,[role="navigation"],[role="banner"],[role="toolbar"]';
  const SVG_PRIMITIVE_SEL = 'path,rect,circle,ellipse,line,polygon,polyline,text,image';
  const SVG_STYLE_PROPS = [
    'fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity',
    'font-family', 'font-size', 'font-weight', 'text-anchor', 'dominant-baseline'
  ];

  let blobSnapshots = new Map();
  let blobFailures = new Set();
  let currentSrcMap = new Map();
  let graphicSnapshots = new Map();

  function isHiddenElement(el) {
    if (!el || el.nodeType !== 1) return true;
    try {
      const cs = getComputedStyle(el);
      if (!cs) return false;
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return true;
    } catch (_) {}
    return false;
  }

  function isMeaningfulCanvas(canvas) {
    if (!canvas || canvas.tagName !== 'CANVAS') return false;
    if (isHiddenElement(canvas)) return false;
    if (canvas.closest && canvas.closest(CHROME_ANCESTOR_SEL)) return false;
    const r = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
    if (!r || r.width < 120 || r.height < 80) return false;
    return canvas.width > 0 && canvas.height > 0 && canvas.width <= 4096 && canvas.height <= 4096;
  }

  function isMeaningfulSvg(svg) {
    if (!svg || svg.tagName !== 'svg' && svg.tagName !== 'SVG') return false;
    if (svg.parentElement && svg.parentElement.closest && svg.parentElement.closest('svg')) return false;
    if (isHiddenElement(svg)) return false;
    if (svg.closest && svg.closest(CHROME_ANCESTOR_SEL + ',a')) return false;
    const r = svg.getBoundingClientRect ? svg.getBoundingClientRect() : null;
    if (!r || r.width < 150 || r.height < 90) return false;
    const prims = svg.querySelectorAll ? svg.querySelectorAll(SVG_PRIMITIVE_SEL).length : 0;
    return prims >= 3;
  }

  function resolveCssVarsInString(str, cs) {
    if (!str || str.indexOf('var(') === -1) return str;
    return String(str).replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*(?:,\s*([^)]+))?\)/g, (_m, name, fb) => {
      const val = cs ? cs.getPropertyValue(name).trim() : '';
      return val || (fb ? fb.trim() : '');
    });
  }

  function utf8ToBase64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function snapshotSvgElement(svg) {
    try {
      const rect = svg.getBoundingClientRect();
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      const clone = svg.cloneNode(true);
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      if (!clone.getAttribute('width')) clone.setAttribute('width', String(w));
      if (!clone.getAttribute('height')) clone.setAttribute('height', String(h));
      if (!clone.getAttribute('viewBox')) clone.setAttribute('viewBox', `0 0 ${w} ${h}`);

      const origList = [svg].concat(Array.from(svg.querySelectorAll('*')));
      const cloneList = [clone].concat(Array.from(clone.querySelectorAll('*')));
      const limit = Math.min(origList.length, cloneList.length, 2000);
      for (let i = 0; i < limit; i++) {
        const o = origList[i];
        const c = cloneList[i];
        let cs = null;
        try { cs = getComputedStyle(o); } catch (_) { cs = null; }
        if (!cs) continue;

        // 解析属性里的 CSS 变量（例如 stroke="var(--accent-stroke)"）
        for (let j = 0; j < c.attributes.length; j++) {
          const attr = c.attributes[j];
          if (attr.value && attr.value.indexOf('var(') !== -1) {
            c.setAttribute(attr.name, resolveCssVarsInString(attr.value, cs));
          }
        }

        // 把通过外部样式表 / CSS 变量生效的关键绘制与字体属性固化到行内样式，
        // 这样独立落盘成 .svg 后脱离原页面样式表也能保持可读。
        const tag = o.tagName ? o.tagName.toLowerCase() : '';
        const hasClass = !!(o.getAttribute && o.getAttribute('class'));
        if (tag === 'svg' || tag === 'text' || tag === 'tspan' || hasClass) {
          for (let p = 0; p < SVG_STYLE_PROPS.length; p++) {
            const prop = SVG_STYLE_PROPS[p];
            if ((prop.indexOf('font') === 0 || prop === 'text-anchor' || prop === 'dominant-baseline')
              && tag !== 'text' && tag !== 'tspan' && tag !== 'svg') {
              continue;
            }
            const val = cs.getPropertyValue(prop);
            if (val && val !== 'none' && val !== 'normal' && val !== 'auto' && val !== '0px') {
              c.style.setProperty(prop, val);
            } else if ((prop === 'fill' || prop === 'stroke') && val === 'none') {
              c.style.setProperty(prop, 'none');
            }
          }
        }
      }

      const xml = new XMLSerializer().serializeToString(clone);
      if (!xml || xml.indexOf('<svg') === -1) return null;
      const titleEl = svg.querySelector('title');
      const alt = (svg.getAttribute('aria-label') || (titleEl && titleEl.textContent) || '图表').trim();
      return { src: 'data:image/svg+xml;base64,' + utf8ToBase64(xml), alt };
    } catch (_) {
      return null;
    }
  }

  function collectVisualNodes(node, imgs, canvases, svgs) {
    if (!node) return;
    if (node.nodeType === 1) {
      const tag = node.tagName;
      if (tag === 'IMG') imgs.push(node);
      else if (tag === 'CANVAS') canvases.push(node);
      else if (tag === 'svg' || tag === 'SVG') {
        svgs.push(node);
        return; // 不再进入 SVG 内部，避免重复抓嵌套 svg
      }
      if (node.shadowRoot) collectVisualNodes(node.shadowRoot, imgs, canvases, svgs);
    }
    const kids = node.children;
    if (!kids) return;
    for (let i = 0; i < kids.length; i++) collectVisualNodes(kids[i], imgs, canvases, svgs);
  }

  // 飞书/Lark 正文图有时不换成 blob，src 仍是文档图片流。
  // 这个地址离开当前登录态就打不开，和 blob 一样必须在页面里收成位图。
  const SESSION_IMAGE_RE = /\/space\/api\/box\/stream\/download\//i;
  const SESSION_IMAGE_HOST_RE = /(?:^|\.)(?:feishu\.cn|larksuite\.com|larkoffice\.com)$/i;
  const sessionSnapshots = new Map();
  const sessionByUrl = new Map();
  const sessionInflight = new Map();

  function isSessionImageUrl(src) {
    return SESSION_IMAGE_RE.test(String(src || ''));
  }

  function isContentSizedImage(img) {
    const attrW = Number(img.getAttribute('width') || 0);
    const attrH = Number(img.getAttribute('height') || 0);
    if (attrW > 96 || attrH > 96) return true;
    if ((img.naturalWidth || 0) > 96 || (img.naturalHeight || 0) > 96) return true;
    const rect = img.getBoundingClientRect ? img.getBoundingClientRect() : null;
    return !!(rect && (rect.width > 96 || rect.height > 96));
  }

  function bytesToDataUrl(bytes, mime) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return `data:${mime};base64,${btoa(binary)}`;
  }

  async function dataUrlFromResponse(res) {
    if (!res || !res.ok) return '';
    const mime = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!mime.startsWith('image/')) return '';
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength < 32 || buf.byteLength > 15 * 1024 * 1024) return '';
    return bytesToDataUrl(new Uint8Array(buf), mime);
  }

  function absoluteUrl(src) {
    try { return new URL(src, location.href).href; } catch (_) { return src; }
  }

  async function fetchSessionImage(src) {
    const abs = absoluteUrl(src);
    if (sessionByUrl.has(abs)) return sessionByUrl.get(abs);
    if (sessionInflight.has(abs)) return sessionInflight.get(abs);
    const job = (async () => {
      let data = '';
      try {
        const res = await fetch(abs, { credentials: 'include', signal: AbortSignal.timeout(8000) });
        data = await dataUrlFromResponse(res);
      } catch (_) {}
      if (!data) {
        let host = '';
        try { host = new URL(abs).hostname; } catch (_) { host = ''; }
        if (/^https:/i.test(abs) && SESSION_IMAGE_HOST_RE.test(host)) {
          try {
            const rt = globalThis.chrome && chrome.runtime;
            if (rt && rt.sendMessage) {
              const reply = await rt.sendMessage({ type: 'md-fetch-session-image', url: abs });
              if (reply && reply.ok && typeof reply.dataUrl === 'string' && reply.dataUrl.startsWith('data:image/')) {
                data = reply.dataUrl;
              }
            }
          } catch (_) {}
        }
      }
      if (data) sessionByUrl.set(abs, data);
      return data;
    })().finally(() => { sessionInflight.delete(abs); });
    sessionInflight.set(abs, job);
    return job;
  }

  async function prefetchSessionImages(root) {
    const imgs = [];
    collectVisualNodes(root || document.documentElement, imgs, [], []);
    const jobs = [];
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      if (sessionSnapshots.has(img)) continue;
      const src = img.currentSrc || img.getAttribute('src') || '';
      if (!isSessionImageUrl(src)) continue;
      if (img.getAttribute('aria-hidden') === 'true' || img.hasAttribute('hidden')) continue;
      if (!isContentSizedImage(img)) continue;
      jobs.push((async () => {
        const data = await fetchSessionImage(src);
        if (data) sessionSnapshots.set(img, data);
      })());
    }
    if (jobs.length) await Promise.all(jobs);
  }

  function snapshotVisuals(root) {
    const blobs = new Map();
    const failed = new Set();
    const currentSrcs = new Map();
    const graphics = new Map();
    const imgs = [];
    const canvases = [];
    const svgs = [];
    collectVisualNodes(root, imgs, canvases, svgs);

    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      if (sessionSnapshots.has(img)) {
        blobs.set(img, sessionSnapshots.get(img));
        continue;
      }
      const cur = img.currentSrc || '';
      const attrSrc = img.getAttribute('src') || '';
      const src = cur || attrSrc;
      if (src.indexOf('blob:') === 0) {
        try {
          const w = img.naturalWidth;
          const h = img.naturalHeight;
          if (!w || !h || w > 4096 || h > 4096) {
            failed.add(img);
            continue;
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            failed.add(img);
            continue;
          }
          ctx.drawImage(img, 0, 0);
          const data = canvas.toDataURL('image/png');
          if (data && data.indexOf('data:image/') === 0) blobs.set(img, data);
          else failed.add(img);
        } catch (_) {
          failed.add(img);
        }
      } else if (cur && cur !== attrSrc && cur.indexOf('data:') !== 0
        && img.complete && img.naturalWidth > 1 && img.naturalHeight > 1) {
        // <picture>/<source srcset> 等场景下，浏览器实际加载的地址在 currentSrc 里。
        currentSrcs.set(img, cur);
      }
    }

    for (let i = 0; i < canvases.length; i++) {
      const canvas = canvases[i];
      if (!isMeaningfulCanvas(canvas)) continue;
      try {
        const data = canvas.toDataURL('image/png');
        if (data && data.indexOf('data:image/') === 0) {
          const alt = (canvas.getAttribute('aria-label') || canvas.getAttribute('title') || '图表').trim();
          graphics.set(canvas, { src: data, alt });
        }
      } catch (_) { /* 跨域污染的画布无法导出，跳过 */ }
    }

    for (let i = 0; i < svgs.length; i++) {
      const svg = svgs[i];
      if (!isMeaningfulSvg(svg)) continue;
      const snap = snapshotSvgElement(svg);
      if (snap) graphics.set(svg, snap);
    }

    return { blobs, failed, currentSrcs, graphics };
  }

  function serializeNode(node, out) {
    if (node.nodeType === 3) {
      const raw = String(node.nodeValue).replace(WATERMARK_RE, '');
      if (raw) out.push(escText(raw));
      return;
    }
    if (node.nodeType !== 1) return; // 注释等一律丢弃

    const tag = node.tagName;
    if (SKIP_TAGS.has(tag)) return;
    if (tag === 'IMG' && omitSerializedImage(node)) return;

    // 正文里的 SVG / Canvas 图表替换成独立 <img>，避免离屏端把 SVG 坐标字碾进正文或整块删掉。
    if (graphicSnapshots.has(node)) {
      const snap = graphicSnapshots.get(node);
      const inFigure = !!(node.closest && node.closest('figure'));
      if (!inFigure) out.push('<figure data-md-figure="1">');
      out.push('<img data-md-graphic="1" alt="', escAttr(snap.alt), '" src="', escAttr(snap.src), '">');
      if (!inFigure) out.push('</figure>');
      return;
    }

    // <slot> 在离屏文档里不是影子槽。包一层的话，转换器会把槽连同正文一起丢掉。
    // 槽位本身不可见，只写出被投影的节点。
    if (tag === 'SLOT') {
      serializeChildren(projectedNodes(node), out);
      return;
    }

    if (isCustomElement(tag)) {
      serializeInnards(node, out);
      return;
    }

    const lower = tag.toLowerCase();
    out.push('<', lower);
    let hasSrc = false;
    for (let i = 0; i < node.attributes.length; i++) {
      const a = node.attributes[i];
      let value = a.value;
      if (blobSnapshots.has(node) && a.name !== 'src' && isSessionImageUrl(value)) continue;
      if (a.name === 'src') {
        hasSrc = true;
        if (blobSnapshots.has(node)) value = blobSnapshots.get(node);
        else if (blobFailures.has(node)) value = UNEXPORTED_IMAGE;
      }
      out.push(' ', a.name, '="', escAttr(value), '"');
    }
    if (tag === 'IMG') {
      if (!hasSrc && blobSnapshots.has(node)) out.push(' src="', escAttr(blobSnapshots.get(node)), '"');
      else if (!hasSrc && blobFailures.has(node)) out.push(' src="', UNEXPORTED_IMAGE, '"');
      if (sessionSnapshots.has(node) && blobSnapshots.has(node)) out.push(' data-md-session="1"');
      if (currentSrcMap.has(node)) out.push(' data-md-current-src="', escAttr(currentSrcMap.get(node)), '"');
    }
    out.push('>');
    if (VOID_TAGS.has(tag)) return;
    serializeInnards(node, out);
    out.push('</', lower, '>');
  }

  function serializeElement(el) {
    const prevBlobs = blobSnapshots;
    const prevFailed = blobFailures;
    const prevCurrent = currentSrcMap;
    const prevGraphics = graphicSnapshots;
    const shot = snapshotVisuals(el);
    blobSnapshots = shot.blobs;
    blobFailures = shot.failed;
    currentSrcMap = shot.currentSrcs;
    graphicSnapshots = shot.graphics;
    try {
      const out = [];
      serializeNode(el, out);
      return out.join('');
    } finally {
      blobSnapshots = prevBlobs;
      blobFailures = prevFailed;
      currentSrcMap = prevCurrent;
      graphicSnapshots = prevGraphics;
    }
  }

  function serializeDocument() {
    return '<!DOCTYPE html>' + serializeElement(document.documentElement);
  }

  function countShadowHosts(root) {
    let n = 0;
    const walk = (el) => {
      if (el.shadowRoot) n++;
      for (let i = 0; i < el.children.length; i++) walk(el.children[i]);
    };
    walk(root || document.documentElement);
    return n;
  }

  // ---------------------------------------------------------------------
  // 文本量 / 可滚动容器
  // ---------------------------------------------------------------------
  const normText = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const textLen = (el) => normText(el && el.textContent).replace(/\s/g, '').length;

  /**
   * 和序列化同一口径的文字量：不算 script/style。
   * 影子里有 slot，或影子是空壳时，文字算 light DOM；否则只算影子树。
   * textContent 会把内联脚本算进去，用来决定「要不要采用滚动结果」会误判。
   */
  function contentTextLen(el) {
    let n = 0;
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        n += node.nodeValue.replace(/\s/g, '').length;
        return;
      }
      if (node.nodeType === 11) {
        for (let i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i]);
        return;
      }
      if (node.nodeType !== 1) return;
      if (SKIP_TAGS.has(node.tagName)) return;
      if (node.tagName === 'SLOT') {
        const nodes = projectedNodes(node);
        for (let i = 0; i < nodes.length; i++) walk(nodes[i]);
        return;
      }
      if (node.shadowRoot) {
        const shadow = node.shadowRoot;
        const prevHost = activeSlotHost;
        activeSlotHost = node;
        try {
          if (shadowHasSlot(shadow)) {
            walk(shadow);
          } else {
            const before = n;
            walk(shadow);
            if (n === before) {
              for (let i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i]);
            }
          }
        } finally {
          activeSlotHost = prevHost;
        }
        return;
      }
      for (let i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i]);
    };
    walk(el);
    return n;
  }

  /**
   * 「用户实际能看到的文字量」。
   * 必须用 innerText 而不是 textContent：textContent 会把 <script>/<style>
   * 里的内容也算进去。有些页面把数据写在内联脚本里，用 textContent 会把
   * 静态快照的文字量撑到比真实全文还大，「滚动后是否变多」的判定就永远为假。
   */
  function visibleTextLength() {
    const body = document.body || document.documentElement;
    try {
      const t = body.innerText;
      if (typeof t === 'string' && t.length > 0) return t.replace(/\s/g, '').length;
    } catch (_) { /* 老浏览器/异常情况退回 textContent */ }
    return textLen(body);
  }

  function imageVisuallyHidden(img) {
    if (img.getAttribute('aria-hidden') === 'true' || img.hasAttribute('hidden')) return true;
    const style = (img.getAttribute('style') || '').toLowerCase();
    if (/opacity\s*:\s*0(?:\.0+)?(?!\d|\.)/.test(style) || /visibility\s*:\s*hidden/.test(style)) return true;
    try {
      const cs = getComputedStyle(img);
      if (cs && (Number(cs.opacity) === 0 || cs.visibility === 'hidden')) return true;
    } catch (_) {}
    return false;
  }

  /**
   * 不序列化装饰图和叠在同一张图下面的透明帧。
   * 单独一张还在淡入的图留着，避免把懒加载图删掉。
   */
  function omitSerializedImage(img) {
    if (!imageVisuallyHidden(img)) return false;
    if (img.getAttribute('aria-hidden') === 'true' || img.hasAttribute('hidden')) return true;
    if ((img.getAttribute('alt') || '').trim()) return false;
    const parent = img.parentElement;
    if (!parent) return false;
    return Array.from(parent.querySelectorAll('img')).some((other) => other !== img && !imageVisuallyHidden(other));
  }

  /**
   * 正文区域里、去掉导航和页脚之后的文字量。
   * 用整段 article.innerText 当覆盖率分母时，文章里的目录会把分母撑大，
   * 正确删掉目录也会被报成漏抓。
   */
  function mainVisibleTextLength() {
    const root = document.querySelector('article')
      || document.querySelector('[role="main"]')
      || document.querySelector('main');
    if (!root) return 0;
    const skip = 'nav, header, footer, script, style, noscript, [role="navigation"], [role="banner"]';
    let total = 0;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const parent = node.parentElement;
      if (!parent || parent.closest(skip) || parent.closest('[aria-hidden="true"]')) continue;
      total += String(node.nodeValue || '').replace(/\s/g, '').length;
    }
    return total;
  }

  function isScrollable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el === document.documentElement || el === document.body) return false;
    const cs = getComputedStyle(el);
    if (!/(auto|scroll|overlay)/.test(cs.overflowY)) return false;
    return el.scrollHeight - el.clientHeight > 40;
  }

  function findScrollContainers() {
    const out = [];
    const docEl = document.scrollingElement || document.documentElement;
    if (docEl && docEl.scrollHeight - docEl.clientHeight > 40) out.push(docEl);

    const all = document.querySelectorAll('div,main,section,article,aside');
    for (let i = 0; i < all.length; i++) {
      if (isScrollable(all[i])) out.push(all[i]);
    }
    return out;
  }

  // ---------------------------------------------------------------------
  // 块单元拆分
  // ---------------------------------------------------------------------
  /**
   * 把一个滚动容器拆成「块单元」。
   *
   * 规则：某个孩子如果自己有 ≥3 个孩子，就把它当成包装层、展开成它的孩子；
   * 否则它本身就是一个块。这样既能钻进 `容器 > 包装层 > 块` 这种结构，
   * 又不会把 `容器 > 两个并列包装层` 里的兄弟节点弄丢。
   *
   * 注意这里没有「块数少于 3 就 querySelectorAll(p,li,...)」这种兜底：
   * 那条路会把 ul>li>p 的外层和内层都选出来，嵌套列表的文本重复一遍。
   */
  function unitRoot(container) {
    // 整个文档作为容器时，只该看 body——否则会把 <head> 里的 meta/link/title
    // 也当成块收进来。
    if (container === document.documentElement || container === document) {
      return document.body || container;
    }
    return container;
  }

  /**
   * 飞书这类编辑器的块不是滚动容器的直接孩子，而是挂在包装层里，
   * 并且用 data-block-id 标识。找到「直接拥有最多这种块」的那一层，
   * 只收这一层的块——再往下钻会把表格单元格和父块各收一次。
   * 不满 3 块就当它不是虚拟列表，交给下面的通用拆分。
   */
  function collectBlockIdUnits(container) {
    const root = unitRoot(container);
    if (!root || !root.querySelectorAll) return null;
    const all = root.querySelectorAll('[data-block-id]');
    if (all.length < 3) return null;

    const counts = new Map();
    let best = null;
    let bestN = 0;
    for (let i = 0; i < all.length; i++) {
      const parent = all[i].parentElement;
      if (!parent || !root.contains(parent)) continue;
      const n = (counts.get(parent) || 0) + 1;
      counts.set(parent, n);
      if (n > bestN) {
        bestN = n;
        best = parent;
      }
    }
    if (!best || bestN < 3) return null;

    const out = [];
    for (let i = 0; i < best.children.length; i++) {
      const child = best.children[i];
      if (child.hasAttribute && child.hasAttribute('data-block-id')) out.push(child);
    }
    return out.length >= 3 ? out : null;
  }

  function isFixedOverlay(el) {
    if (!el || el.nodeType !== 1) return false;
    try {
      const pos = getComputedStyle(el).position;
      if (pos !== 'fixed' && pos !== 'sticky') return false;
      // 只有不包含主文档块的浮层（如顶部阅读进度条、侧栏固定目录）才跳过
      if (el.querySelector && el.querySelector('[data-block-id]')) return false;
      const rect = el.getBoundingClientRect();
      // 固定顶栏/底栏或窄侧栏目录都不是滚动正文单元
      return pos === 'fixed' || rect.height <= 120 || rect.width <= 320;
    } catch (_) {
      return false;
    }
  }

  function collectUnits(container) {
    const blocks = collectBlockIdUnits(container);
    if (blocks) return blocks;

    const root = unitRoot(container);
    const out = [];
    for (let i = 0; i < root.children.length; i++) {
      const child = root.children[i];
      if (isFixedOverlay(child)) continue;
      if (child.children && child.children.length >= 3) {
        for (let j = 0; j < child.children.length; j++) {
          if (!isFixedOverlay(child.children[j])) out.push(child.children[j]);
        }
      } else {
        out.push(child);
      }
    }
    return out;
  }

  const PLACEHOLDER_SRC_RE = /(?:placeholder|spacer|blank|transparent|pixel)\.(?:gif|png|jpe?g|webp|svg)|^data:image\/svg\+xml/i;

  /** 块的稳定身份。优先用虚拟列表自己给的 id，退化到文本指纹 */
  function blockIdentity(el) {
    const get = (name) => (el.getAttribute ? el.getAttribute(name) : null);
    const explicit = get('data-block-id') || get('data-id') || get('data-index')
      || get('data-key') || get('id');
    if (explicit) return 'ID:' + explicit;

    const tag = el.tagName;
    if (tag === 'IMG') {
      const s = get('data-src') || get('data-original') || el.currentSrc || get('src') || '';
      if (!s || PLACEHOLDER_SRC_RE.test(s)) return 'IMG@' + Math.round(layoutY(el));
      return 'IMG:' + s;
    }

    const t = normText(el.textContent);
    if (t) return tag + ':' + t.slice(0, 160);

    const img = el.querySelector && el.querySelector('img');
    if (img) {
      const s = img.getAttribute('data-src') || img.getAttribute('data-original') || img.currentSrc || img.getAttribute('src') || '';
      if (!s || PLACEHOLDER_SRC_RE.test(s)) return tag + ':img@' + Math.round(layoutY(el));
      return tag + ':img:' + s;
    }
    if (el.querySelector && el.querySelector('canvas, svg')) return tag + ':graphic@' + Math.round(layoutY(el));
    return ''; // 既没文字也没图片：分隔线/空占位，丢掉
  }

  /** 统计块内已就绪的内容图片/图表数，用来判断预渲染空壳是否在进视口后解码完成 */
  function unitImageScore(unit) {
    const imgs = [];
    const canvases = [];
    const svgs = [];
    collectVisualNodes(unit, imgs, canvases, svgs);
    let score = 0;
    for (let i = 0; i < imgs.length; i++) {
      const img = imgs[i];
      const src = img.currentSrc || img.getAttribute('src') || '';
      if (!src) continue;
      if (src.indexOf('blob:') === 0) {
        if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0
          && img.naturalWidth <= 4096 && img.naturalHeight <= 4096) {
          score += 1;
        }
      } else if (!PLACEHOLDER_SRC_RE.test(src)) {
        if (img.complete && img.naturalWidth > 1 && img.naturalHeight > 1) score += 1;
        else if (!img.complete) score += 0.25;
      }
    }
    for (let i = 0; i < canvases.length; i++) {
      if (isMeaningfulCanvas(canvases[i])) score += 1;
    }
    for (let i = 0; i < svgs.length; i++) {
      if (isMeaningfulSvg(svgs[i])) score += 1;
    }
    return score;
  }

  /** 检查节点是否在滚动容器当前可见视口内 */
  function isInContainerView(el, container) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    if (container === document.documentElement || container === document.body) {
      return r.bottom > 0 && r.top < (window.innerHeight || 900);
    }
    const cr = container.getBoundingClientRect();
    return r.bottom > cr.top && r.top < cr.bottom;
  }

  /**
   * 滚动到位后，若当前视口里有图片块还没挂出 <img>，或 <img> 还没解码完成，
   * 给一个短上限窗口等它解码。普通已就绪/无图页面零等待直接返回。
   */
  async function waitForImagesReady(container, maxWaitMs) {
    if (maxWaitMs <= 0) return;
    const hasPending = () => {
      const units = collectUnits(container);
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if (!isInContainerView(u, container)) continue;
        const type = u.getAttribute ? (u.getAttribute('data-block-type') || '') : '';
        const imgs = u.querySelectorAll ? u.querySelectorAll('img') : [];
        if (type === 'image' && imgs.length === 0) return true;
        for (let j = 0; j < imgs.length; j++) {
          const img = imgs[j];
          const src = img.currentSrc || img.getAttribute('src') || '';
          if (src && (!img.complete || (src.indexOf('blob:') === 0 && img.naturalWidth === 0))) {
            return true;
          }
        }
      }
      return false;
    };
    if (!hasPending()) return;
    const start = Date.now();
    while (Date.now() - start < maxWaitMs) {
      await delay(50);
      if (!hasPending()) return;
    }
  }

  // ---------------------------------------------------------------------
  // 滚动累积
  // ---------------------------------------------------------------------
  const raf2 = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));

  const MAX_STEPS = 200;
  const TIME_BUDGET_MS = 20000;
  const MAX_UNITS = 5000;
  // 飞书换块是滚动之后的定时器，不是滚动回调本身。等「突变安静下来」
  // 而不是固定睡满；没有突变的普通页面只在第一步付出这个预算。
  const SETTLE_QUIET_MS = 48;
  // 飞书的换块定时器大约 200–450ms。预算要盖住它，但不能按这个值去睡满：
  // 没有突变的页面（普通文章）每个候选容器都会走到预算尽头。
  const SETTLE_BUDGET_MS = 480;
  const PROBE_CANDIDATES = 3;

  /**
   * 先记下观察者再改 scrollTop。同步虚拟列表在赋值时就已经换块；
   * 异步的要等到突变出现并安静一小段，避免把「还没换上的旧块」收进来。
   * 返回这次写入有没有引起 DOM 变化。
   */
  async function settleAfterWrite(container, writeFn, budgetMs) {
    let mutations = 0;
    const obs = new MutationObserver(() => { mutations += 1; });
    obs.observe(container, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true
    });
    try {
      writeFn();
      const start = Date.now();
      let last = mutations;
      let stableSince = mutations > 0 ? Date.now() : 0;
      while (Date.now() - start < budgetMs) {
        await delay(SETTLE_QUIET_MS);
        if (mutations !== last) {
          last = mutations;
          stableSince = Date.now();
          continue;
        }
        if (mutations > 0 && Date.now() - stableSince >= SETTLE_QUIET_MS) return true;
      }
      // 预算刚好切在一次渲染中途时，再给一个安静窗口，避免收下半截块。
      if (mutations > 0 && Date.now() - stableSince < SETTLE_QUIET_MS) {
        await delay(SETTLE_QUIET_MS);
      }
      return mutations > 0;
    } finally {
      obs.disconnect();
    }
  }

  /** 滚动一屏，看有没有出现新的块身份。用来从多个滚动容器里挑真正的虚拟列表。 */
  async function probeNewBlocks(container) {
    const maxScroll = container.scrollHeight - container.clientHeight;
    if (maxScroll <= 40) return 0;

    const origTop = container.scrollTop;
    const origBehavior = container.style.scrollBehavior;
    container.style.scrollBehavior = 'auto';

    const before = new Set();
    const initial = collectUnits(container);
    for (let i = 0; i < initial.length; i++) {
      const sig = blockIdentity(initial[i]);
      if (sig) before.add(sig);
    }

    const step = Math.max(160, Math.floor(container.clientHeight * 0.75));
    let target = Math.min(origTop + step, maxScroll);
    if (Math.abs(target - origTop) < 20) target = Math.max(0, origTop - step);

    const countGainAt = async (top) => {
      await settleAfterWrite(container, () => { container.scrollTop = top; }, SETTLE_BUDGET_MS);
      let gained = 0;
      const after = collectUnits(container);
      for (let i = 0; i < after.length; i++) {
        const sig = blockIdentity(after[i]);
        if (sig && !before.has(sig)) gained += 1;
      }
      return gained;
    };

    try {
      if (Math.abs(target - origTop) < 20) return 0;
      let gained = await countGainAt(target);
      // 视口停在一端时，一屏步长可能还落在预渲染区里，块身份不变。
      // 文档明显更长时再跳到另一端看一次，避免整次滚动合并被跳过。
      if (gained === 0 && maxScroll > step * 2) {
        const far = origTop > maxScroll / 2 ? 0 : maxScroll;
        if (Math.abs(far - target) >= 20) gained = await countGainAt(far);
      }
      return gained;
    } finally {
      if (Math.abs(container.scrollTop - origTop) >= 2) {
        await settleAfterWrite(container, () => { container.scrollTop = origTop; }, SETTLE_BUDGET_MS);
      }
      container.scrollTop = origTop;
      container.style.scrollBehavior = origBehavior;
    }
  }

  /**
   * 滚动一遍，把每一屏的块收下来。
   *
   * 去重语义：同一个块在多屏里反复出现是正常的（相邻两屏有重叠），
   * 只有「在别的屏里已经收过」才算重复。同一屏里出现两个一模一样的块
   * 是文档本身的合法重复，必须都留下——所以不能简单地按文本指纹全局去重。
   */
  async function captureScrolled(container) {
    const maxScroll = container.scrollHeight - container.clientHeight;
    if (maxScroll <= 40) return null;

    const units = collectUnits(container);
    const blockMode = units.some((u) => u.hasAttribute && u.hasAttribute('data-block-id'));
    if (units.length < 3 && !blockMode) return null; // 拆不出多个块，滚动也拼不出更多东西

    const origTop = container.scrollTop;
    const origBehavior = container.style.scrollBehavior;
    const htmlBehavior = document.documentElement.style.scrollBehavior;

    // 有些站点设了 scroll-behavior: smooth，直接赋值 scrollTop 会被动画拖住，
    // 导致每一屏都没真正滚到位。抓取期间强制关掉，完事再还原。
    container.style.scrollBehavior = 'auto';
    document.documentElement.style.scrollBehavior = 'auto';

    const seenAt = new Map(); // 身份 → 第几屏首次见到
    const htmlByKey = new Map();
    const lenByKey = new Map();
    const imgScoreByKey = new Map();
    const yByKey = new Map();
    const order = [];
    const stats = { dups: 0 };
    const started = Date.now();

    let step = Math.max(160, Math.floor(container.clientHeight * 0.75));
    if (maxScroll / step > MAX_STEPS) step = Math.ceil(maxScroll / MAX_STEPS);

    const remember = (key, unit, imgScore) => {
      htmlByKey.set(key, serializeElement(unit));
      lenByKey.set(key, contentTextLen(unit));
      imgScoreByKey.set(key, imgScore);
      // 虚拟列表常把新块追加到 DOM 末尾，DOM 顺序不是阅读顺序。
      // 只在第一次见到时记下它在滚动内容里的位置，后面按这个位置排。
      if (!yByKey.has(key)) yByKey.set(key, layoutY(unit));
    };

    const go = async (top) => {
      const next = Math.max(0, Math.min(top, maxScroll));
      if (Math.abs(container.scrollTop - next) < 2) return;
      // 进入这里时，探测已经确认换位置会出现新块。
      // 第一步若还在预渲染区里，DOM 不变。不能据此让后面的步只等两帧，
      // 否则异步换块来不及，从顶部起抓就只剩第一屏。
      await settleAfterWrite(container, () => { container.scrollTop = next; }, SETTLE_BUDGET_MS);
    };

    const settleVisuals = async () => {
      try { await prefetchSessionImages(container); } catch (_) {}
      const remaining = TIME_BUDGET_MS - (Date.now() - started);
      if (remaining > 100) await waitForImagesReady(container, Math.min(600, remaining));
    };

    try {
      let snapIdx = 0;
      const collect = () => {
        const live = collectUnits(container);
        for (const unit of live) {
          const sig = blockIdentity(unit);
          if (!sig) continue;
          const imgScore = unitImageScore(unit);
          const prev = seenAt.get(sig);
          if (prev !== undefined && prev !== snapIdx) {
            // 同一个块先在预渲染区以空占位/未解码图片出现、进视口后才填上正文或解码完成时，
            // 必须同时比较文字量和有效图片数，否则纯图片块（文字永远为 0）会被空壳锁死。
            const len = contentTextLen(unit);
            const prevScore = imgScoreByKey.get(sig) || 0;
            const prevLen = lenByKey.get(sig) || 0;
            if (imgScore > prevScore || (imgScore >= prevScore && len > prevLen)) {
              remember(sig, unit, imgScore);
            }
            continue;
          }
          let key = sig;
          if (prev === snapIdx) {
            // 同一屏内的合法重复
            stats.dups += 1;
            key = sig + '#dup' + stats.dups;
          }
          seenAt.set(sig, snapIdx);
          remember(key, unit, imgScore);
          order.push(key);
        }
      };

      // 不在回顶之前先收当前屏：那一屏会排到全文前面，文档顺序就乱了。
      // 用户停在中段时，从顶往下走本身就会再经过那一屏。
      await go(0);
      await settleVisuals();
      collect();

      for (let y = step; y <= maxScroll + step; y += step) {
        if (Date.now() - started > TIME_BUDGET_MS) break;
        if (order.length > MAX_UNITS) break; // 超长文档兜底，别把内存吃穿
        await go(Math.min(y, maxScroll));
        await settleVisuals();
        snapIdx += 1;
        collect();
      }
    } finally {
      container.style.scrollBehavior = origBehavior;
      document.documentElement.style.scrollBehavior = htmlBehavior;
      if (Math.abs(container.scrollTop - origTop) >= 2) {
        await settleAfterWrite(container, () => { container.scrollTop = origTop; }, SETTLE_BUDGET_MS);
      }
      container.scrollTop = origTop;
      await raf2();
    }

    if (order.length === 0) return null;
    order.sort((a, b) => (yByKey.get(a) || 0) - (yByKey.get(b) || 0));
    let textLength = 0;
    let imageCount = 0;
    for (let i = 0; i < order.length; i++) {
      textLength += lenByKey.get(order[i]) || 0;
      imageCount += Math.floor(imgScoreByKey.get(order[i]) || 0);
    }
    return {
      html: order.map((k) => htmlByKey.get(k)).join('\n'),
      blocks: order.length,
      textLength,
      imageCount,
      scrollDebug: { origTop, finalTop: container.scrollTop }
    };
  }

  function collectIframeSummary() {
    const frames = document.querySelectorAll ? document.querySelectorAll('iframe') : [];
    const viewArea = Math.max(1, (window.innerWidth || 1280) * (window.innerHeight || 800));
    let count = 0;
    let maxAreaRatio = 0;
    for (let i = 0; i < frames.length; i++) {
      const f = frames[i];
      if (isHiddenElement(f)) continue;
      const r = f.getBoundingClientRect ? f.getBoundingClientRect() : null;
      if (!r || r.width < 280 || r.height < 180) continue;
      count += 1;
      const ratio = Math.min(1, (r.width * r.height) / viewArea);
      if (ratio > maxAreaRatio) maxAreaRatio = ratio;
    }
    return { count, maxAreaRatio };
  }

  // ---------------------------------------------------------------------
  // 入口
  // ---------------------------------------------------------------------
  async function capture() {
    const started = Date.now();
    const shadowHosts = countShadowHosts(document.documentElement);
    const staticText = visibleTextLength();
    const staticImages = Math.floor(unitImageScore(document.body || document.documentElement));
    const iframeSummary = collectIframeSummary();

    try { await prefetchSessionImages(document.documentElement); } catch (_) {}
    let dom = serializeDocument();
    let captureMode = 'plain';
    let scrolledBlocks = 0;
    let scrolledContainer = '';
    let pageTextLength = staticText;
    let imageCount = staticImages;
    let scrollDebug = null;

    try {
      const containers = findScrollContainers();

      // 字数最多的常常是侧栏。按可滚距离挑几个候选，谁滚完真的多出块，就用谁。
      const ranked = [];
      const rankedSeen = new Set();
      const byRange = containers.slice().sort((a, b) =>
        (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight));
      for (let i = 0; i < byRange.length && ranked.length < PROBE_CANDIDATES; i++) {
        if (rankedSeen.has(byRange[i])) continue;
        rankedSeen.add(byRange[i]);
        ranked.push(byRange[i]);
      }

      let target = null;
      let bestGain = 0;
      for (let i = 0; i < ranked.length; i++) {
        try {
          const gained = await probeNewBlocks(ranked[i]);
          if (gained > bestGain) {
            bestGain = gained;
            target = ranked[i];
          }
        } catch (_) { /* 某个容器探测失败不该让整次抓取失败 */ }
      }
      // 探测已经滚过一屏还没有新块：再把整个容器走一遍也不会多出正文，
      // 只会让普通文章页每次多花一整轮滚动。这种页面保持静态快照。
      if (bestGain > 0 && target) {
        const merged = await captureScrolled(target);
        // 只有当滚动确实拿到了更多正文或更多图片时才采用。
        if (merged && (merged.textLength > staticText * 1.1 || merged.imageCount > staticImages)) {
          dom = '<!DOCTYPE html><html><head><title>' + escText(document.title) +
            '</title></head><body>' + merged.html + '</body></html>';
          captureMode = 'scroll-merge';
          scrolledBlocks = merged.blocks;
          pageTextLength = merged.textLength;
          imageCount = merged.imageCount;
          scrollDebug = merged.scrollDebug || null;
          const cls = typeof target.className === 'string' ? target.className.trim().split(/\s+/)[0] : '';
          scrolledContainer = target.tagName.toLowerCase() +
            (target.id ? '#' + target.id : '') + (cls ? '.' + cls : '');
        }
      }
    } catch (e) {
      // 捕获增强失败不能让整个流程挂掉：退回静态快照
      captureMode = 'plain-fallback';
      try { console.warn('[MarkDownload] 滚动捕获失败:', e && e.message); } catch (_) {}
    }

    const selection = window.getSelection ? window.getSelection().toString() : '';

    return {
      dom,
      selection,
      title: document.title,
      url: location.href,
      pageTextLength,
      mainTextLength: mainVisibleTextLength(),
      staticText,
      imageCount,
      iframeSummary,
      captureMode,
      virtualized: captureMode === 'scroll-merge',
      scrolledBlocks,
      scrolledContainer,
      shadowHosts,
      scrollDebug,
      captureMs: Date.now() - started
    };
  }

  globalThis.__MD_CAPTURE__ = capture;
})();
