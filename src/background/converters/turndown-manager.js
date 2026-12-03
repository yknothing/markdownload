// Turndown Converter Module
// Handles HTML to Markdown conversion using Turndown.js

(function() {
  'use strict';

  console.log('🔧 Loading Turndown Manager module...');

  // 🚨 SECURITY: Define SecurityError class for security-related exceptions
  class SecurityError extends Error {
    constructor(message) {
      super(message);
      this.name = 'SecurityError';
      this.isSecurityError = true;
    }
  }

  // Constants (no magic values)
  const CONST = Object.freeze({
    MAX_URL_LENGTH: 2048,
    FENCE_MIN_SIZE: 3,
    UNKNOWN_EXTENSION_PLACEHOLDER: '.unknown',
    DANGEROUS_PROTOCOLS: ['javascript:', 'vbscript:', 'data:', 'file:', 'ftp:', 'mailto:'],
    SUSPICIOUS_DOMAINS: ['localhost', '127.0.0.1', '0.0.0.0', '10.0.0.0', '172.16.0.0', '192.168.0.0'],
    LAZY_IMAGE_ATTRS: ['src', 'data-src', 'data-original', 'data-zoom-src', 'data-lazy-src', 'data-img-src', 'data-url'],
    PICTURE_SOURCE_ATTRS: ['srcset', 'src']
  });

  // Turndown service instance
  let turndownService = null;

  // Image list for current conversion
  let currentImageList = {};

  // References for image reference style
  let imageReferences = [];

  /**
   * Convert HTML content to Markdown
   * @param {string} content - HTML 字符串或片段
   * @param {Object} options - 转换选项（包含模板、样式与安全策略）
   * @param {Object} article - 页面文章上下文（包含 baseURI、math 等）
   * @returns {Promise<{success:boolean, markdown:string, imageList:Object, references:string[]}>}
   */
  async function convertToMarkdown(content, options = {}, article = {}) {
    try {
      console.log('📝 Converting HTML to Markdown...');

      // Reset state
      currentImageList = {};
      imageReferences = [];

      // Initialize Turndown service
      const service = getTurndownService(options);

      // Configure service with options
      configureTurndownService(service, options, article);

      // Convert HTML to Markdown
      let markdown = (options.frontmatter || '') + service.turndown(content) + (options.backmatter || '');

      // Clean up special characters
      markdown = cleanSpecialCharacters(markdown);

      // Add image references if needed
      if (options.imageRefStyle === 'referenced') {
        if (imageReferences.length > 0) {
          markdown += '\n\n' + imageReferences.join('\n') + '\n\n';
          imageReferences = []; // Reset for next conversion
        } else {
          // Fallback: append placeholders for referenced images detected in markdown
          markdown = appendMissingImageReferences(markdown);
        }
      }

      console.log('✅ HTML to Markdown conversion completed');
      return {
        success: true,
        markdown: markdown,
        imageList: currentImageList,
        references: imageReferences
      };

    } catch (error) {
      console.error('❌ HTML to Markdown conversion failed:', error);
      if (typeof self !== 'undefined' && self.ErrorHandler?.handleTurndownError) {
        self.ErrorHandler.handleTurndownError(error, content, 'html-conversion');
      } else if (typeof global !== 'undefined' && global.self?.ErrorHandler?.handleTurndownError) {
        global.self.ErrorHandler.handleTurndownError(error, content, 'html-conversion');
      }
      return {
        success: false,
        error: error.message,
        markdown: '',
        imageList: {},
        references: []
      };
    }
  }

  /**
   * Get or create Turndown service instance
   * @param {Object} options - Turndown 配置项
   * @returns {TurndownService}
   */
  function getTurndownService(options) {
    const Ctor = (typeof self !== 'undefined' && self.TurndownService) ? self.TurndownService : TurndownService;
    turndownService = new Ctor(options || {});
    console.log('✅ TurndownService instance created');

    // Configure escape function
    if (options && options.turndownEscape) {
      Ctor.prototype.escape = Ctor.prototype.defaultEscape;
    } else {
      Ctor.prototype.escape = s => s;
    }

    return turndownService;
  }

  /**
   * Configure Turndown service with rules and options
   * @param {TurndownService} service - Turndown 服务实例
   * @param {Object} options - 配置项（图片/链接/代码块/数学公式）
   * @param {Object} article - 页面文章上下文
   */
  function configureTurndownService(service, options, article) {
    console.log('⚙️ Configuring Turndown service...');

    // Add GFM plugin
    service.use(turndownPluginGfm.gfm);

    // Configure elements to keep
    service.keep(['iframe', 'sub', 'sup', 'u', 'ins', 'del', 'small', 'big']);

    // Add custom rules
    addImageRule(service, options, article);
    addLinkRule(service, options, article);
    addMathRule(service, options, article);
    addCodeBlockRules(service, options, article);

    console.log('✅ Turndown service configured');
  }

  /**
   * Add image processing rule
   * @param {TurndownService} service - Turndown 服务实例
   * @param {Object} options - 图片相关选项（下载、样式、前缀）
   * @param {Object} article - 页面上下文（baseURI 等）
   */
  function addImageRule(service, options, article) {
    service.addRule('images', {
      filter: function (node, tdopts) {
        // Check if this is an img node with a src
        if (node.nodeName === 'IMG') {
          const src = getBestImageSrc(node, article.baseURI) || node.getAttribute('src') || '';

          // Validate and resolve src URI
          let resolvedSrc = src;
          try {
            const safeSrc = validateUri(src, article.baseURI);
            resolvedSrc = resolveUrlSafe(safeSrc, article.baseURI);
            if (typeof node.setAttribute === 'function') {
              node.setAttribute('src', resolvedSrc);
            }
          } catch (_) {
            // On validation failure, keep original src; conversion may still proceed
          }

          // Handle image downloading if enabled
          if (options.downloadImages) {
            const imageFilename = generateImageFilename(resolvedSrc, options);

            // Ensure unique filename
            let uniqueFilename = imageFilename;
            let counter = 1;
            while (Object.values(currentImageList).includes(uniqueFilename)) {
              const parts = imageFilename.split('.');
              if (counter === 1) {
                parts.splice(parts.length - 1, 0, counter++);
              } else {
                parts.splice(parts.length - 2, 1, counter++);
              }
              uniqueFilename = parts.join('.');
            }

            // Add to image list
            currentImageList[resolvedSrc] = uniqueFilename;

            // Determine local src for markdown
            const style = options.imageStyle || 'markdown';
            const obsidianLink = style.startsWith('obsidian');
            const localSrc = style === 'obsidian-nofolder'
              ? uniqueFilename.substring(uniqueFilename.lastIndexOf('/') + 1)
              : uniqueFilename.split('/').map(s => obsidianLink ? s : encodeURI(s)).join('/');

            // Update node src for markdown generation
            if (style !== 'originalSource' && style !== 'base64') {
              node.setAttribute('src', localSrc);
            }

            // Always pass filter for img nodes
            return true;
          }

          return true;
        }

        // Don't pass filter, output normal markdown link
        return false;
      },

      replacement: function (content, node, tdopts) {
        const src = node.getAttribute('src') || '';
        const alt = cleanAttribute(node.getAttribute('alt'));
        const title = cleanAttribute(node.getAttribute('title'));
        const titlePart = title ? ' "' + title + '"' : '';

        // Handle different image styles
        const style = options.imageStyle || 'markdown';
        if (style === 'noImage') {
          return ''; // Strip images
        } else if (style.startsWith('obsidian')) {
          return `![[${src}]]`; // Obsidian style
        } else if (options.imageRefStyle === 'referenced') {
          // Referenced style
          const id = imageReferences.length + 1;
          imageReferences.push('[fig' + id + ']: ' + src + titlePart);
          return '![' + alt + '][fig' + id + ']';
        } else {
          // Inline style (default)
          return src ? '![' + alt + '](' + src + titlePart + ')' : '';
        }
      },

      references: imageReferences,

      append: function (options) {
        // This is handled in the main conversion function
        return '';
      }
    });

    // Handle <picture> and <source> elements by converting to markdown image
    service.addRule('pictureImages', {
      filter: function (node) {
        return node.nodeName === 'PICTURE' || node.nodeName === 'SOURCE';
      },
      replacement: function (content, node) {
        const src = getBestImageSrc(node, article.baseURI);
        if (!src) return '';
        const alt = '';
        return '![' + alt + '](' + src + ')';
      }
    });

    // Handle <video> elements by outputting a markdown link to the source
    service.addRule('videoLinks', {
      filter: function (node) {
        return node.nodeName === 'VIDEO';
      },
      replacement: function (content, node) {
        let src = '';
        const source = node.querySelector && node.querySelector('source');
        if (source) src = getBestImageSrc(source, article.baseURI);
        const poster = node.getAttribute && node.getAttribute('poster');
        const title = cleanAttribute(node.getAttribute && node.getAttribute('title')) || 'video';
        const link = src || (poster ? resolveUrlSafe(validateUri(poster, article.baseURI), article.baseURI) : '');
        return link ? '[' + title + '](' + link + ')' : '';
      }
    });
  }

  /**
   * Add link processing rule
   * @param {TurndownService} service - Turndown 服务实例
   * @param {Object} options - 链接处理选项
   * @param {Object} article - 页面上下文（baseURI 等）
   */
  function addLinkRule(service, options, article) {
    service.addRule('links', {
      filter: (node, tdopts) => {
        // Check if this is a link with href
        if (node.nodeName === 'A' && node.getAttribute('href')) {
          const href = node.getAttribute('href');

          // Validate and resolve href URI
          try {
            const safeHref = validateUri(href, article.baseURI);
            const resolvedHref = resolveUrlSafe(safeHref, article.baseURI);
            if (typeof node.setAttribute === 'function') {
              node.setAttribute('href', resolvedHref);
            }
          } catch (_) {
            // leave original href
          }

          // Pass filter if we're stripping links
          return options.linkStyle === 'stripLinks';
        }

        return false;
      },

      // If filter passes, we're stripping links, so just return content
      replacement: (content, node, tdopts) => content
    });
  }

  /**
   * Add math processing rule
   * @param {TurndownService} service - Turndown 服务实例
   * @param {Object} options - 数学公式选项
   * @param {Object} article - 页面上下文（含 math 映射）
   */
  function addMathRule(service, options, article) {
    if (!article.math) return;

    service.addRule('mathjax', {
      filter(node, options) {
        return article.math && article.math.hasOwnProperty(node.id);
      },

      replacement(content, node, options) {
        const math = article.math[node.id];
        let tex = math.tex.trim().replace(/\xa0/g, '');

        if (math.inline) {
          tex = tex.replace(/\n/g, ' ');
          return `$${tex}$`;
        } else {
          return `$$\n${tex}\n$$`;
        }
      }
    });
  }

  /**
   * Add code block processing rules
   * @param {TurndownService} service - Turndown 服务实例
   * @param {Object} options - 代码块相关选项（栅栏符等）
   * @param {Object} article - 页面上下文
   */
  function addCodeBlockRules(service, options, article) {
    // Helper function to create fenced code blocks
    function repeat(character, count) {
      return Array(count + 1).join(character);
    }

    function convertToFencedCodeBlock(node, options) {
      node.innerHTML = node.innerHTML.replace(/<br-keep><\/br-keep>/g, '<br>');

      // Extract language from className (standard format) or id (fallback format)
      let language = '';

      // Get className as string (handle both string and object representations)
      const classNameStr = (typeof node.getAttribute === 'function' ? node.getAttribute('class') : '') || node.className || '';

      // Try className first (standard: class="language-javascript" or class="lang-javascript")
      const classLangMatch = classNameStr.match(/language-([^\s]+)/) || classNameStr.match(/lang-([^\s]+)/);
      if (classLangMatch?.length > 0) {
        language = classLangMatch[1];
      } else {
        // Fallback to id attribute (format: id="code-lang-javascript")
        const idStr = (typeof node.getAttribute === 'function' ? node.getAttribute('id') : '') || node.id || '';
        const idLangMatch = idStr.match(/code-lang-(.+)/);
        if (idLangMatch?.length > 0) {
          language = idLangMatch[1];
        }
      }

      const code = node.innerText || node.textContent || "";
      const fenceChar = (options && options.fence ? options.fence.charAt(0) : '`');
      let fenceSize = CONST.FENCE_MIN_SIZE;

      // Ensure fence is long enough: scan all occurrences within code
      const fenceInCodeRegex = new RegExp(fenceChar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '{3,}', 'g');
      let match;
      while ((match = fenceInCodeRegex.exec(code))) {
        if (match[0].length >= fenceSize) {
          fenceSize = match[0].length + 1;
        }
      }

      const fence = repeat(fenceChar, fenceSize);
      return '\n\n' + fence + language + '\n' + code.replace(/\n$/, '') + '\n' + fence + '\n\n';
    }

    // Rule for fenced code blocks
    service.addRule('fencedCodeBlock', {
      filter: function (node, options) {
        return (
          options.codeBlockStyle === 'fenced' &&
          node.nodeName === 'PRE' &&
          node.firstChild &&
          node.firstChild.nodeName === 'CODE'
        );
      },
      replacement: function (content, node, options) {
        return convertToFencedCodeBlock(node.firstChild, options);
      }
    });

    // Rule for pre elements as code blocks
    service.addRule('pre', {
      filter: (node, tdopts) => {
        return node.nodeName === 'PRE' &&
               (!node.firstChild || node.firstChild.nodeName !== 'CODE') &&
               !node.querySelector('img');
      },
      replacement: (content, node, tdopts) => {
        return convertToFencedCodeBlock(node, tdopts);
      }
    });

    // Rule for common code containers (div with language-* or highlight)
    service.addRule('divCode', {
      filter: (node) => {
        if (node.nodeName !== 'DIV') return false;
        const cls = (typeof node.getAttribute === 'function' ? node.getAttribute('class') : '') || node.className || '';
        return /language-\w+/.test(cls) || /highlight/.test(cls);
      },
      replacement: (content, node, tdopts) => {
        return convertToFencedCodeBlock(node, tdopts);
      }
    });
  }

  /**
   * Generate filename for image
   * @param {string} src - 图片 URL（建议为绝对路径）
   * @param {Object} options - 包含 imagePrefix 等配置
   * @returns {string} 生成后的文件名（可能包含子目录）
   */
  function generateImageFilename(src, options) {
    // Extract filename from URL
    const urlParts = src.split('/');
    const filename = urlParts[urlParts.length - 1];

    // Handle URLs without extensions
    if (!filename.includes('.')) {
      return filename + CONST.UNKNOWN_EXTENSION_PLACEHOLDER; // Will be resolved later
    }

    // Clean filename
    const cleanFilename = filename.split('?')[0].split('#')[0];

    // Apply prefix if specified
    const prefix = options.imagePrefix || '';
    return prefix + cleanFilename;
  }

  /**
   * 🚨 SECURITY: Validate and resolve URI with comprehensive security checks
   * @param {string} href - 原始链接/图片地址
   * @param {string} baseURI - 页面基础地址用于相对路径解析
   * @returns {string} 校验后的安全 href（原值或替换值）
   */
  function validateUri(href, baseURI) {
    try {
      if (!href || typeof href !== 'string') {
        throw new Error('Invalid href: must be a non-empty string');
      }

      // 🚨 SECURITY: Remove null bytes and control characters
      href = href.replace(/[\x00-\x1F\x7F]/g, '');

      // 快速拦截可疑内网域名
      const suspiciousDomainQuickRegex = /^https?:\/\/(localhost|127\.|10\.|172\.16\.|192\.168\.)/i;
      if (suspiciousDomainQuickRegex.test(href)) {
        throw new SecurityError('Suspicious domain blocked');
      }

      // 优先使用统一安全验证器
      if (self.SecurityValidator && self.SecurityValidator.prototype?.validateUrl) {
        const validator = new self.SecurityValidator();
        const result = validator.validateUrl(href);
        if (!result.isValid) {
          throw new SecurityError(result.error);
        }
        href = result.sanitizedUrl || href;
      }
      else {
        // 基本 URL 格式校验（无统一验证器时）
        const isAbsolute = /^([a-z]+:)?\/\//i.test(href);
        if (isAbsolute) {
          try {
            // 解析以确认结构合法
            new URL(href);
          } catch (_) {
            throw new Error('Invalid URL format');
          }
        } else {
          // 允许部分相对链接
          if (!href.startsWith('#') && !href.startsWith('./') && !href.startsWith('../')) {
            throw new Error('Invalid URL format: relative path not allowed without base');
          }
        }
      }

      // 🚨 SECURITY: Check for dangerous protocols
      const lowerHref = href.toLowerCase();
      for (const protocol of CONST.DANGEROUS_PROTOCOLS) {
        if (lowerHref.startsWith(protocol)) {
          console.warn(`🚨 SECURITY: Blocked dangerous protocol: ${protocol}`);
          throw new SecurityError(`Dangerous protocol blocked: ${protocol}`);
        }
      }

      // 🚨 SECURITY: Prevent directory traversal attacks (absolute URLs only)
      const isAbsolute = /^([a-z]+:)?\/\//i.test(href);
      const hasTraversal = href.includes('..') || href.includes('\\');
      const relativeTraversalTooDeep = (!isAbsolute && /(?:\.\.\/){2,}/.test(href));
      if ((isAbsolute && hasTraversal) || relativeTraversalTooDeep) {
        console.warn('🚨 SECURITY: Blocked potential directory traversal:', href);
        throw new SecurityError('Directory traversal detected');
      }

      // 🚨 SECURITY: Limit URL length to prevent DoS
      if (href.length > CONST.MAX_URL_LENGTH) {
        console.warn('🚨 SECURITY: URL too long, truncating');
        href = href.substring(0, CONST.MAX_URL_LENGTH);
      }

      // 🚨 SECURITY: Validate domain against whitelist (if provided)
      if (baseURI || isAbsolute) {
        try {
          const url = new URL(href, baseURI || undefined);
          const domain = url.hostname.toLowerCase();

          // 🚨 SECURITY: Block suspicious domains
          const suspiciousPrefixes = ['localhost', '127.', '0.0.0.0', '10.', '172.16.', '192.168.'];
          if (suspiciousPrefixes.some(suspicious => domain.startsWith(suspicious))) {
            console.warn(`🚨 SECURITY: Blocked suspicious domain: ${domain}`);
            throw new SecurityError(`Suspicious domain blocked: ${domain}`);
          }

        } catch (urlError) {
          // If URL parsing fails, continue with original validation
          console.warn('⚠️ URL parsing failed, continuing with basic validation:', urlError.message);
        }
      }

      return href;

    } catch (error) {
      console.error('🚨 SECURITY: URI validation failed:', error.message);
      // Re-throw so调用方可以明确感知安全异常
      throw error;
    }
  }

  /**
   * Resolve URL relative to baseURI safely
   * @param {string} href - 待解析链接
   * @param {string} baseURI - 页面基础地址
   * @returns {string} 解析成功返回绝对地址，否则返回原值
   */
  function resolveUrlSafe(href, baseURI) {
    try {
      if (!baseURI) return href;
      const u = new URL(href, baseURI);
      return u.toString();
    } catch (_) {
      return href;
    }
  }

  /**
   * Clean attribute value
   * @param {string} attribute - 原始属性值
   * @returns {string} 清理后的属性值
   */
  function cleanAttribute(attribute) {
    if (!attribute) return '';
    return attribute.replace(/"/g, '&quot;').replace(/\n/g, ' ').trim();
  }

  /**
   * Clean special characters from markdown
   * @param {string} markdown - 原始 Markdown 文本
   * @returns {string} 去除不可见/控制字符后的 Markdown
   */
  function cleanSpecialCharacters(markdown) {
    // Strip out non-printing special characters which CodeMirror displays as red dots
    return markdown.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028\u2029\ufeff\ufff9-\ufffc]/g, '');
  }

  /**
   * Append missing image reference definitions when using referenced style
   * @param {string} markdown - 当前 Markdown 文本
   * @returns {string} 追加引用定义后的 Markdown
   */
  function appendMissingImageReferences(markdown) {
    const existingRefs = new Set(imageReferences.map(r => (r.match(/\[fig(\d+)\]/)?.[1])));
    const usedRefs = new Set();
    const refRegex = /!\[[^\]]*\]\[fig(\d+)\]/g;
    let m;
    while ((m = refRegex.exec(markdown))) {
      usedRefs.add(m[1]);
    }
    const toAppend = [];
    usedRefs.forEach(id => {
      if (!existingRefs.has(id)) {
        toAppend.push(`[fig${id}]: `);
      }
    });
    if (toAppend.length > 0) {
      markdown += '\n\n' + toAppend.join('\n') + '\n\n';
    }
    return markdown;
  }

  /**
   * Get current image list
   * @returns {Object} 当前转换阶段收集的图片映射（src→filename）
   */
  function getImageList() {
    return { ...currentImageList };
  }

  /**
   * Clear current state
   * @returns {void}
   */
  function clearState() {
    currentImageList = {};
    imageReferences = [];
    console.log('🧹 Turndown state cleared');
  }

  /**
   * Get conversion statistics
   * @returns {{imagesProcessed:number,referencesGenerated:number,serviceConfigured:boolean}}
   */
  function getStats() {
    return {
      imagesProcessed: Object.keys(currentImageList).length,
      referencesGenerated: imageReferences.length,
      serviceConfigured: !!turndownService
    };
  }

  // Export module interface
  self.TurndownManager = {
    convert: convertToMarkdown,
    convertToMarkdown: convertToMarkdown, // Alias for compatibility
    getImageList: getImageList,
    clearState: clearState,
    getStats: getStats,

    // Internal functions for testing/advanced usage
    getService: getTurndownService,
    configureService: configureTurndownService,
    validateUri: validateUri, // Export for testing
    resolveUrlSafe: resolveUrlSafe
  };

  console.log('✅ Turndown Manager module loaded');

  // Export for Jest testing compatibility
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = self.TurndownManager;
  }

})();
  /**
   * Resolve best image source from element (img/picture/source)
   * @param {Element} node - DOM 节点
   * @param {string} baseURI - 基础 URL
   * @returns {string} 解析后的绝对地址或空串
   */
  function getBestImageSrc(node, baseURI) {
    if (!node) return '';
    try {
      if (node.nodeName === 'IMG') {
        for (const attr of CONST.LAZY_IMAGE_ATTRS) {
          const val = node.getAttribute && node.getAttribute(attr);
          if (val && typeof val === 'string' && val.trim().length > 0) {
            return resolveUrlSafe(validateUri(val, baseURI), baseURI);
          }
        }
        return '';
      }
      if (node.nodeName === 'PICTURE') {
        const img = node.querySelector('img');
        if (img) return getBestImageSrc(img, baseURI);
        const source = node.querySelector('source');
        if (source) {
          for (const attr of CONST.PICTURE_SOURCE_ATTRS) {
            const val = source.getAttribute && source.getAttribute(attr);
            if (val) {
              // 解析 srcset，选择第一项或带最高密度的项
              const parts = String(val).split(',').map(s => s.trim());
              let candidate = parts[0] || '';
              for (const p of parts) {
                if (/\s*\d+x$/.test(p)) { candidate = p; break; }
              }
              candidate = candidate.replace(/\s+\d+x$/, '').trim();
              if (candidate) return resolveUrlSafe(validateUri(candidate, baseURI), baseURI);
            }
          }
        }
        return '';
      }
      if (node.nodeName === 'SOURCE') {
        for (const attr of CONST.PICTURE_SOURCE_ATTRS) {
          const val = node.getAttribute && node.getAttribute(attr);
          if (val) return resolveUrlSafe(validateUri(val, baseURI), baseURI);
        }
      }
      return '';
    } catch (_) {
      return '';
    }
  }
