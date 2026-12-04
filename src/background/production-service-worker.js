/**
 * MarkDownload Extension - Production Service Worker
 *
 * This is the ONLY service worker used at runtime.
 * It is referenced by manifest.json and ships with the extension.
 *
 * For any end-user runtime changes, update this file.
 * Do not change src/background/service-worker.js for production behavior.
 */
// Diagnostic flag (harmless for tests). Do not rely on this at runtime.
self.__MD_SW_ROLE = 'production';

// Import browser polyfill and required libraries
importScripts('../browser-polyfill.min.js');
importScripts('polyfills/dom-polyfill.js');
importScripts('turndown.js');
importScripts('turndown-plugin-gfm.js');
importScripts('Readability.js');
importScripts('../shared/context-menus.js');
importScripts('../shared/default-options.js');

console.log('🚀 MarkDownload Production Service Worker: Starting...');

// ============================================================================
// SERVICE WORKER STATE MANAGEMENT
// ============================================================================

// Track filenames for our blob/data URLs to fight external overrides
const pendingFilenameByUrl = new Map();
const urlByDownloadId = new Map();
const offscreenBlobUrls = new Set();

    // Best-effort: enforce filename via onDeterminingFilename
    // 注意：只要注册了这个监听器，Chrome 就会等我们调用 suggest() 来定名；
    // 一次都不调用的话，Chrome 会退回"从 URL 推导的默认名"——data URL 推导出来就是 download.md，
    // 于是 download() 里传的 filename 被丢掉（2026-10-21 E2E 实测）。所以这里必须每次都给答复。
    try {
        if (browser?.downloads?.onDeterminingFilename) {
            browser.downloads.onDeterminingFilename.addListener((details, suggest) => {
                try {
                    const wanted = pendingFilenameByUrl.get(details.url) || details.filename || '';
                    if (wanted) {
                        suggest({ filename: wanted, conflictAction: 'uniquify' });
                    } else {
                        suggest();
                    }
                } catch (e) {
                    try { suggest(); } catch (_) { /* ignore */ }
                }
            });
        }
    if (browser?.downloads?.onChanged) {
        browser.downloads.onChanged.addListener((delta) => {
            try {
                const state = delta?.state?.current;
                if (delta?.id && (state === 'complete' || state === 'interrupted')) {
                    const url = urlByDownloadId.get(delta.id);
                    if (url) {
                        pendingFilenameByUrl.delete(url);
                        urlByDownloadId.delete(delta.id);
                        if (offscreenBlobUrls.has(url)) {
                            offscreenBlobUrls.delete(url);
                            revokeOffscreenBlobUrl(url);
                        } else {
                            try { URL.revokeObjectURL(url); } catch (_) {}
                        }
                    }
                }
            } catch (_) {}
        });
    }
} catch (_) {}

class ServiceWorkerState {
    constructor() {
        this.isInitialized = false;
        this.messageQueue = [];
        this.pendingMessages = new Map();
        this.healthStatus = {
            serviceWorker: 'initializing',
            messageHandler: 'not_registered',
            contextMenus: 'not_created',
            lastActivity: Date.now()
        };
    }
    
    markInitialized() {
        this.isInitialized = true;
        this.healthStatus.serviceWorker = 'operational';
        this.healthStatus.lastActivity = Date.now();
        this.processQueuedMessages();
    }
    
    updateActivity() {
        this.healthStatus.lastActivity = Date.now();
    }
    
    async processQueuedMessages() {
        if (this.messageQueue.length === 0) return;
        
        console.log(`📬 Processing ${this.messageQueue.length} queued messages`);
        
        const queue = [...this.messageQueue];
        this.messageQueue = [];
        
        for (const { message, sender, sendResponse } of queue) {
            try {
                await this.handleMessage(message, sender, sendResponse);
            } catch (error) {
                console.error('❌ Error processing queued message:', error);
                sendResponse({ success: false, error: error.message });
            }
        }
    }
    
    async handleMessage(message, sender, sendResponse) {
        this.updateActivity();
        
        const messageType = message.type || message.action;
        console.log(`📨 Handling message: ${messageType}`);
        
        try {
            switch (messageType) {
                case 'health-check':
                    return this.handleHealthCheck(message, sender, sendResponse);
                    
                case 'clip':
                    return await this.handleClipMessage(message, sender, sendResponse);
                    
                case 'download':
                    return await this.handleDownloadMessage(message, sender, sendResponse);

                case 'md-fetch-session-image':
                    return await this.handleSessionImageFetch(message, sendResponse);
                    
                default:
                    console.warn(`⚠️ Unknown message type: ${messageType}`);
                    sendResponse({ 
                        success: false, 
                        error: `Unknown message type: ${messageType}` 
                    });
                    return false;
            }
        } catch (error) {
            console.error(`❌ Error handling ${messageType}:`, error);
            sendResponse({ 
                success: false, 
                error: error.message 
            });
            return false;
        }
    }
    
    handleHealthCheck(message, sender, sendResponse) {
        const status = {
            success: true,
            message: 'Service worker is healthy',
            timestamp: Date.now(),
            healthStatus: this.healthStatus,
            isInitialized: this.isInitialized
        };
        
        console.log('💚 Health check passed:', status);
        sendResponse(status);
        return true;
    }

    // 页面里的 content script 跨域拉飞书图片流会被 CORS 拦住。
    // 扩展有 host 权限，改由 service worker 带上登录态去取，并且只接受这类地址。
    async handleSessionImageFetch(message, sendResponse) {
        const url = String(message && message.url || '');
        let parsed;
        try { parsed = new URL(url); } catch (_) { parsed = null; }
        const host = parsed ? parsed.hostname : '';
        const allowed = parsed
            && parsed.protocol === 'https:'
            && /\/space\/api\/box\/stream\/download\//i.test(parsed.pathname)
            && /(?:^|\.)(?:feishu\.cn|larksuite\.com|larkoffice\.com)$/i.test(host);
        if (!allowed) {
            sendResponse({ ok: false, error: 'refused' });
            return false;
        }
        try {
            const res = await fetch(url, { credentials: 'include', signal: AbortSignal.timeout(8000) });
            if (!res.ok) {
                sendResponse({ ok: false, error: 'http ' + res.status });
                return false;
            }
            const mime = String(res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
            if (!mime.startsWith('image/')) {
                sendResponse({ ok: false, error: 'not image' });
                return false;
            }
            const buf = await res.arrayBuffer();
            if (!buf || buf.byteLength < 32 || buf.byteLength > 15 * 1024 * 1024) {
                sendResponse({ ok: false, error: 'size' });
                return false;
            }
            const bytes = new Uint8Array(buf);
            let binary = '';
            const chunk = 0x8000;
            for (let i = 0; i < bytes.length; i += chunk) {
                binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
            }
            sendResponse({ ok: true, dataUrl: `data:${mime};base64,${btoa(binary)}` });
            return true;
        } catch (e) {
            sendResponse({ ok: false, error: e && e.message ? e.message : 'fetch failed' });
            return false;
        }
    }
    
    async handleClipMessage(message, sender, sendResponse) {
        console.log('📄 Processing clip message');
        
        try {
            // Get options
            const options = await getOptions();

            // 首选：离屏文档里用真 DOM 跑 Readability + Turndown（SW 里没有 DOM，跑不动）
            if (message.dom) {
                const offscreen = await convertViaOffscreen({
                    dom: message.dom,
                    baseURI: message.baseURI,
                    title: message.title,
                    options,
                    clipSelection: message.clipSelection,
                    selection: message.selection,
                    pageTextLength: message.pageTextLength,
                    captureMode: message.captureInfo?.captureMode || ''
                });
                if (offscreen) {
                    const title = this.formatTitle(offscreen.title || message.title, options);
                    const filename = this.generateFilename(title, options);
                    console.log('✅ 离屏转换完成:', {
                        title,
                        length: offscreen.markdown.length,
                        stats: offscreen.stats,
                        captureInfo: message.captureInfo
                    });
                    sendResponse({
                        success: true,
                        markdown: offscreen.markdown,
                        title,
                        imageList: offscreen.imageList || {},
                        filename,
                        stats: offscreen.stats || null,
                        captureInfo: message.captureInfo || null,
                        timestamp: Date.now(),
                        via: 'offscreen'
                    });
                    return true;
                }
            }

            // 兜底：SW 内转换（Firefox / 离屏不可用时）
            let article = this.createArticleFromReadability(
                message.readability,
                message.baseURI,
                message.title
            );

            // Fallback to service worker DOM parsing when readability is missing or empty
            if (!article) {
                article = await this.getArticleFromDom(message.dom, message.baseURI);
            }
            
            // Handle selection clipping
            if (message.selection && message.clipSelection) {
                article.content = message.selection;
            }
            
            // Convert to markdown
            const { markdown, imageList } = await this.convertArticleToMarkdown(article, options);
            
            // Format title
            const title = this.formatTitle(article.title || message.title, options);
            
            // 格式化文件名但不立即下载
            const filename = this.generateFilename(title, options);
            
            const response = {
                success: true,
                markdown: markdown,
                title: title,
                imageList: imageList || {},
                filename: filename,
                timestamp: Date.now()
            };
            
            console.log('✅ Clip processing completed successfully');
            sendResponse(response);
            return true;
            
        } catch (error) {
            console.error('❌ Clip processing failed:', error);
            sendResponse({
                success: false,
                error: error.message || 'Failed to process clip request'
            });
            return false;
        }
    }

    createArticleFromReadability(readabilityResult, baseURI = '', fallbackTitle = 'Untitled') {
        console.log('🔍 createArticleFromReadability called:', {
            hasResult: !!readabilityResult,
            resultType: typeof readabilityResult,
            hasContent: !!(readabilityResult?.content),
            contentLength: readabilityResult?.content?.length || 0,
            title: readabilityResult?.title || 'N/A'
        });
        
        if (!readabilityResult || typeof readabilityResult !== 'object') {
            console.warn('⚠️ Invalid readability result:', readabilityResult);
            return null;
        }

        const rawContent = typeof readabilityResult.content === 'string' ? readabilityResult.content : '';
        if (!rawContent || rawContent.trim().length === 0) {
            console.warn('⚠️ Empty or invalid content in readability result');
            return null;
        }

        let title = (readabilityResult.title || fallbackTitle || 'Untitled').trim();
        const textContent = readabilityResult.textContent
            ? String(readabilityResult.textContent).trim()
            : this.stripHtml(rawContent);

        console.log('✅ Article created from readability:', {
            title: title,
            contentLength: rawContent.length,
            textLength: textContent.length,
            preview: rawContent.substring(0, 200)
        });

        // Prefer main heading from content if it exists and shorter
        try {
            const parser = new DOMParser();
            const doc = parser.parseFromString(rawContent, 'text/html');
            const h = doc.querySelector('h1, h2');
            if (h) {
                const hTitle = (h.textContent || '').trim();
                if (hTitle && hTitle.length <= title.length && hTitle.length >= 8) {
                    title = hTitle;
                }
            }
        } catch (_) {}

        // Strip common site separators and cap length
        const seps = [' - ', ' | ', '｜', '——', '—', '·', '：'];
        for (const sep of seps) {
            const idx = title.indexOf(sep);
            if (idx > 0) { title = title.substring(0, idx).trim(); break; }
        }
        const MAX_TITLE_LEN = 80;
        if (title.length > MAX_TITLE_LEN) title = title.substring(0, MAX_TITLE_LEN).trim();

        return {
            title,
            content: rawContent,
            textContent,
            excerpt: readabilityResult.excerpt || '',
            byline: readabilityResult.byline || '',
            dir: readabilityResult.dir || '',
            siteName: readabilityResult.siteName || '',
            lang: readabilityResult.lang || '',
            baseURI
        };
    }
    
    async handleDownloadMessage(message, sender, sendResponse) {
        console.log('💾 Processing download message:', message);
        
        try {
            if (!message.markdown) {
                throw new Error('没有提供Markdown内容');
            }
            
            // 修复：支持从title或filename获取文件名
            let rawFilename = message.filename || message.title;
            if (!rawFilename || typeof rawFilename !== 'string' || rawFilename.trim().length === 0) {
                rawFilename = 'Untitled';
                console.log('⚠️ 没有提供有效的文件名或标题，使用默认值:', rawFilename);
            }

            // 使用统一的 generateFilename 函数生成安全的文件名
            // 注意：即使提供了 disallowedChars，也始终强制移除路径分隔符和冒号等跨平台非法字符
            // 同时应用用户在选项中配置的 disallowedChars
            let userOptions = {};
            try {
                userOptions = await getOptions();
            } catch (_) { userOptions = {}; }
            const filename = this.generateFilename(rawFilename, userOptions);
            
            // 验证生成的文件名是否有效
            if (!filename || typeof filename !== 'string' || filename.trim().length === 0) {
                throw new Error(`Invalid filename generated: ${filename}`);
            }
            
            console.log('📄 使用文件名:', filename);
            
            // 图片处理（根据选项）。超长 data URL / 内联图表已经收成短文件名，
            // 即使没有打开「下载图片」，也要把这几张位图落盘，否则链接是空的。
            const imageList = message.imageList || {};
            const imageKeys = Object.keys(imageList);
            let imageSummary = null;
            if (imageKeys.length > 0) {
                const saveAll = !!userOptions.downloadImages;
                const toSave = {};
                for (const [src, dest] of Object.entries(imageList)) {
                    if (saveAll || String(src).startsWith('data:')) toSave[src] = dest;
                }
                if (Object.keys(toSave).length > 0) {
                    if (saveAll && userOptions.imageStyle === 'base64') {
                        try { message.markdown = await this.embedImagesAsBase64(message.markdown, imageList); } catch (_) {}
                    } else if (userOptions.downloadMode === 'downloadsApi' || !userOptions.downloadMode) {
                        imageSummary = await this.downloadImages(toSave);
                    }
                }
            }

            // 执行下载
            const downloadId = await this.downloadMarkdownFile(message.markdown, filename);
            
            sendResponse({
                success: true,
                message: `文件已开始下载: ${filename}`,
                downloadId: downloadId,
                imageSummary,
                timestamp: Date.now()
            });
            return true;
            
        } catch (error) {
            console.error('❌ Download processing failed:', error);
            sendResponse({
                success: false,
                error: error.message
            });
            return false;
        }
    }
    
    async getArticleFromDom(htmlContent, baseURI = '') {
        if (!htmlContent) {
            throw new Error('No HTML content provided');
        }
        
        try {
            console.log('🔍 Extracting article from HTML content...');
            // First try DOMParser + Readability when available
            try {
                if (typeof DOMParser !== 'undefined' && typeof Readability !== 'undefined') {
                    const parser = new DOMParser();
                    const doc = parser.parseFromString(htmlContent, 'text/html');
                    if (doc && doc.documentElement) {
                        // If URL has hash, try extracting the targeted section only
                        try {
                            const u = new URL(baseURI || doc.baseURI || self.location?.href || '');
                            const hash = u.hash ? decodeURIComponent(u.hash.substring(1)) : '';
                            if (hash) {
                                const section = this._extractSectionByHash(doc, hash);
                                if (section && section.content && section.title) {
                                    const a = {
                                        title: section.title,
                                        content: section.content,
                                        textContent: (section.text || '').trim(),
                                        excerpt: '',
                                        byline: '',
                                        dir: '',
                                        siteName: '',
                                        lang: doc.documentElement.getAttribute('lang') || '',
                                        baseURI: baseURI || doc.baseURI
                                    };
                                    try { if (doc.__md_math && Object.keys(doc.__md_math).length) a.math = doc.__md_math; } catch (_) {}
                                    console.log(`✅ Section extraction by hash succeeded: ${a.title}`);
                                    return a;
                                }
                            }
                        } catch (_) {}
                        // Clean noisy nodes that are never part of content
                        doc.querySelectorAll('script, style, noscript').forEach(n => n.remove());

                        // Math and code preprocessing to improve extraction fidelity
                        try {
                            const math = {};
                            const storeMathInfo = (el, mathInfo) => {
                                let randomId = URL.createObjectURL(new Blob([]));
                                randomId = randomId.substring(randomId.length - 36);
                                el.id = randomId;
                                math[randomId] = mathInfo;
                            };
                            // MathJax v2
                            doc.body?.querySelectorAll('script[id^=MathJax-Element-]')?.forEach(mathSource => {
                                const type = mathSource.getAttribute('type') || '';
                                storeMathInfo(mathSource, {
                                    tex: mathSource.textContent || '',
                                    inline: type ? !type.includes('mode=display') : false
                                });
                                mathSource.parentNode?.removeChild(mathSource);
                            });
                            // MathJax v3 (markdownload-latex)
                            doc.body?.querySelectorAll('[markdownload-latex]')?.forEach(mjx =>  {
                                const tex = mjx.getAttribute('markdownload-latex') || '';
                                const display = mjx.getAttribute('display');
                                const inline = !(display && display === 'true');
                                const mathNode = doc.createElement(inline ? 'i' : 'p');
                                mathNode.textContent = tex;
                                mjx.parentNode?.insertBefore(mathNode, mjx.nextSibling);
                                mjx.parentNode?.removeChild(mjx);
                                storeMathInfo(mathNode, { tex, inline });
                            });
                            // KaTeX
                            doc.body?.querySelectorAll('.katex-mathml')?.forEach(ka => {
                                const ann = ka.querySelector('annotation');
                                if (!ann) return;
                                storeMathInfo(ka, { tex: ann.textContent || '', inline: true });
                            });
                            // Language hints for code blocks
                            doc.body?.querySelectorAll('[class*=highlight-text],[class*=highlight-source]')?.forEach(codeSource => {
                                const m = (codeSource.getAttribute('class') || '').match(/highlight-(?:text|source)-([a-z0-9]+)/);
                                const language = m && m[1];
                                if (language && codeSource.firstChild && codeSource.firstChild.nodeName === 'PRE') {
                                    (codeSource.firstChild).setAttribute('id', `code-lang-${language}`);
                                }
                            });
                            doc.body?.querySelectorAll('[class*=language-]')?.forEach(codeSource => {
                                const m = (codeSource.getAttribute('class') || '').match(/language-([a-z0-9]+)/);
                                const language = m && m[1];
                                if (language) codeSource.setAttribute('id', `code-lang-${language}`);
                            });
                            doc.body?.querySelectorAll('pre br')?.forEach(br => {
                                br.outerHTML = '<br-keep></br-keep>';
                            });
                            doc.body?.querySelectorAll('h1, h2, h3, h4, h5, h6')?.forEach(h => {
                                h.removeAttribute('class');
                                h.outerHTML = h.outerHTML; // normalize
                            });
                            doc.documentElement?.removeAttribute('class');
                            // Attach for later use
                            doc.__md_math = math;
                        } catch (_) {}

                        const readability = new Readability(doc, {
                            debug: false,
                            maxElemsToParse: 0,  // No limit
                            nbTopCandidates: 5,  // Consider top 5 content candidates
                            charThreshold: 100,  // Lower threshold for better content detection
                            classesToPreserve: [
                                'markdown-body',     // GitHub-style markdown
                                'markdown-content',  // Common markdown class
                                'post-content',      // Blog post content
                                'entry-content',     // WordPress/blog standard
                                'article-content',   // Article containers
                                'content',           // Generic content class
                                'post',              // Post containers
                                'article-body'       // Article body
                            ]
                        });
                        const art = readability.parse();
                        if (art && art.content && art.content.trim().length > 0) {
                            // Debug: Analyze Readability output
                            const imgCount = (art.content.match(/<img\b/gi) || []).length;
                            const aCount = (art.content.match(/<a\b/gi) || []).length;
                            const hasLetterImgs = art.content.includes('styled as an Onion');
                            console.log('🔍 [Readability] Output analysis:', {
                                contentLength: art.content.length,
                                imgTagCount: imgCount,
                                aTagCount: aCount,
                                hasLetterImages: hasLetterImgs,
                                // Check if images have correct src attributes
                                sampleImgTags: (art.content.match(/<img[^>]*>/gi) || []).slice(0, 3)
                            });
                            
                            const a = {
                                title: art.title || doc.title || 'Untitled',
                                content: art.content,
                                textContent: (art.textContent || '').trim(),
                                excerpt: art.excerpt || '',
                                byline: art.byline || '',
                                dir: art.dir || '',
                                siteName: art.siteName || '',
                                lang: doc.documentElement.getAttribute('lang') || '',
                                baseURI: baseURI || doc.baseURI
                            };
                            try { if (doc.__md_math && Object.keys(doc.__md_math).length) a.math = doc.__md_math; } catch (_) {}
                            console.log(`✅ Readability extraction succeeded: ${a.title}`);
                            return a;
                        }
                    }
                }
            } catch (e) {
                console.warn('⚠️ Readability extraction failed, falling back:', e?.message || e);
            }
            
            // Fallback: simplified regex extraction
            // Extract title from HTML
            const titleMatch = htmlContent.match(/<title[^>]*>(.*?)<\/title>/i);
            const title = titleMatch ? titleMatch[1].trim() : 'Untitled';
            
            // Extract body content if available
            const bodyMatch = htmlContent.match(/<body[^>]*>(.*)<\/body>/is);
            let bodyContent = bodyMatch ? bodyMatch[1] : htmlContent;

            // Prefer main article containers if present
            // Prefer the largest <article> or <main> block if multiple exist
            const allArticles = Array.from(bodyContent.matchAll(/<article[^>]*>([\s\S]*?)<\/article>/gi)).map(m => m[1]);
            const allMains = Array.from(bodyContent.matchAll(/<main[^>]*>([\s\S]*?)<\/main>/gi)).map(m => m[1]);
            if (allArticles.length > 0) {
                bodyContent = allArticles.sort((a,b)=>b.length-a.length)[0];
            } else if (allMains.length > 0) {
                bodyContent = allMains.sort((a,b)=>b.length-a.length)[0];
            }

            // Remove executable or non-content blocks entirely before any conversion
            // This prevents inline JavaScript/CSS from leaking into the markdown output
            bodyContent = bodyContent
                // Remove script blocks (including inline MathJax configs)
                .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
                // Remove style blocks
                .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
                // Remove noscript fallbacks
                .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '')
                // Remove common non-content blocks
                .replace(/<(nav|header|footer|aside)[^>]*>[\s\S]*?<\/\1>/gi, '')
                // Remove obvious navigation/menus/sidebars by class/id patterns (conservative; exclude 'toc')
                .replace(/<(div|section)[^>]*(class|id)\s*=\s*['"][^"']*(nav|menu|header|footer|sidebar|breadcrumbs?|share|social)[^"']*['"][^>]*>[\s\S]*?<\/\1>/gi, '');
            
            // Extract text content by removing remaining HTML tags (after script/style cleanup)
            const textContent = bodyContent.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
            
            // Extract meta description for excerpt
            const descMatch = htmlContent.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
            const excerpt = descMatch ? descMatch[1] : textContent.substring(0, 150) + '...';
            
            // Extract author/byline
            const authorMatch = htmlContent.match(/<meta[^>]+name=["']author["'][^>]+content=["']([^"']+)["']/i);
            const byline = authorMatch ? authorMatch[1] : '';
            
            // Extract language
            const langMatch = htmlContent.match(/<html[^>]+lang=["']([^"']+)["']/i);
            const lang = langMatch ? langMatch[1] : '';
            
            const article = {
                title: title,
                content: bodyContent,
                textContent: textContent,
                length: bodyContent.length,
                excerpt: excerpt,
                byline: byline,
                dir: '',
                siteName: '',
                lang: lang,
                baseURI: baseURI
            };
            
            console.log(`✅ Article extracted: ${title} (${textContent.length} chars)`);
            return article;
            
        } catch (error) {
            console.error('❌ Error extracting article from HTML:', error);
            
            // Ultimate fallback: return raw HTML with minimal processing
            return {
                title: 'Untitled',
                content: htmlContent,
                textContent: htmlContent.replace(/<[^>]*>/g, ''),
                length: htmlContent.length,
                excerpt: '',
                byline: '',
                dir: '',
                siteName: '',
                lang: '',
                baseURI: baseURI
            };
        }
    }

    /**
     * Extract section by hash id: find heading with matching id or anchor
     * and return HTML from that heading until next heading of same or higher level.
     */
    _extractSectionByHash(doc, hashId) {
        if (!doc || !hashId) return null;
        try {
            let target = doc.getElementById(hashId);
            if (!target) {
                const anchor = doc.querySelector(`a[href="#${CSS.escape(hashId)}"]`);
                target = anchor ? anchor : null;
            }
            if (!target) return null;

            // Find nearest heading above or at target
            let heading = target;
            const isHeading = (n) => /^H[1-6]$/.test(n.nodeName);
            if (!isHeading(heading)) {
                heading = target.closest && target.closest('h1,h2,h3,h4,h5,h6');
            }
            if (!heading) {
                // Try next sibling heading
                heading = target.nextElementSibling && isHeading(target.nextElementSibling) ? target.nextElementSibling : null;
            }
            if (!heading) return null;

            const level = parseInt(heading.nodeName.substring(1), 10) || 2;
            const title = (heading.textContent || '').trim();

            // Collect nodes until next heading of same or higher level
            let html = '';
            let text = '';
            let n = heading.nextSibling;
            const stop = () => n && n.nodeType === 1 && /^H[1-6]$/.test(n.nodeName) && (parseInt(n.nodeName.substring(1),10) <= level);
            while (n && !stop()) {
                if (n.nodeType === 1) {
                    html += n.outerHTML || '';
                    text += (n.textContent || '');
                } else if (n.nodeType === 3) {
                    html += (n.textContent || '');
                    text += (n.textContent || '');
                }
                n = n.nextSibling;
            }
            if (!html) return null;
            return { title, content: html, text };
        } catch (_) {
            return null;
        }
    }
    
    async convertArticleToMarkdown(article, options) {
        console.log('🔄 Converting article to markdown');
        // Prefer Turndown-based conversion for higher fidelity. Fallback on regex converter.
        try {
            const primary = this.turndownArticleToMarkdown(article, options);
            if (primary && typeof primary.markdown === 'string' && primary.markdown.trim().length > 0) {
                return primary;
            }
        } catch (e) {
            console.warn('⚠️ Turndown conversion failed, using fallback:', e?.message || e);
        }
        return this.fallbackHtmlToMarkdown(article, options);
    }

    turndownArticleToMarkdown(article, options = {}) {
        console.log('🔧 [VERSION] turndownArticleToMarkdown v2.1 - with image fix');
        if (!article || !article.content) return { markdown: '', imageList: {} };
        const imageList = {};

        // eslint-disable-next-line no-undef
        const service = new TurndownService(options);
        // eslint-disable-next-line no-undef
        service.use(turndownPluginGfm.gfm);
        service.keep(['iframe', 'sub', 'sup', 'u', 'ins', 'del', 'small', 'big']);

        // Helpers
        const repeat = (ch, n) => Array(n + 1).join(ch);
        const convertToFencedCodeBlock = (node, tdopts) => {
            node.innerHTML = (node.innerHTML || '').replaceAll('<br-keep></br-keep>', '<br>');
            let language = '';
            const cls = node.getAttribute('class') || node.className || '';
            const viaClass = cls.match(/language-([^\s]+)/) || cls.match(/lang-([^\s]+)/);
            if (viaClass?.length) language = viaClass[1]; else {
                const idStr = node.getAttribute('id') || node.id || '';
                const m = idStr.match(/code-lang-(.+)/);
                if (m?.length) language = m[1];
            }
            const code = node.innerText || node.textContent || '';
            const fenceChar = (tdopts.fence || '```').charAt(0);
            let fenceSize = 3;
            const fenceInCodeRegex = new RegExp(fenceChar.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '{3,}', 'g');
            let match;
            while ((match = fenceInCodeRegex.exec(code))) {
                if (match[0].length >= fenceSize) fenceSize = match[0].length + 1;
            }
            const fence = repeat(fenceChar, fenceSize);
            return '\n\n' + fence + (language || '') + '\n' + code.replace(/\n$/, '') + '\n' + fence + '\n\n';
        };

        // Helper to resolve best image source (including lazy-loaded)
        const lazyAttrs = ['src','data-src','data-original','data-zoom-src','data-lazy-src','data-img-src','data-url'];
        const bestImgSrc = (node) => {
            if (!node) return '';
            for (const attr of lazyAttrs) {
                const val = node.getAttribute && node.getAttribute(attr);
                if (val && String(val).trim().length > 0) return this.resolveUrl(val, article.baseURI);
            }
            return '';
        };

        // Images - use both nodeName check and tagName for robustness
        service.addRule('images', {
            filter: (node) => {
                const isImg = node.nodeName === 'IMG' || node.tagName === 'IMG' || 
                              (node.nodeName && node.nodeName.toUpperCase() === 'IMG');
                if (isImg) {
                    console.log('🖼️ [Turndown] Image rule matched:', {
                        nodeName: node.nodeName,
                        tagName: node.tagName,
                        src: node.getAttribute && node.getAttribute('src'),
                        alt: node.getAttribute && node.getAttribute('alt')
                    });
                }
                return isImg;
            },
            replacement: (content, node, tdopts) => {
                const imgStyle = options.imageStyle || 'markdown';
                if (imgStyle === 'noImage') return '';

                let src = bestImgSrc(node) || node.getAttribute('src') || '';
                const alt = node.getAttribute('alt') || '';
                const title = node.getAttribute('title') || '';
                src = this.resolveUrl(src, article.baseURI);

                let displayedSrc = src;
                if (options.downloadImages) {
                    const fn = this.generateImageFilename(src, options, article.title || '');
                    const unique = this.uniqueImageFilename(fn, imageList);
                    imageList[src] = unique;
                    if (imgStyle !== 'originalSource' && imgStyle !== 'base64') {
                        if (imgStyle.startsWith('obsidian')) {
                            displayedSrc = (imgStyle === 'obsidian-nofolder') ? unique.substring(unique.lastIndexOf('/') + 1) : unique;
                        } else {
                            displayedSrc = unique.split('/').map(s => encodeURI(s)).join('/');
                        }
                    }
                }

                const result = (imgStyle || '').startsWith('obsidian') 
                    ? `![[${displayedSrc}]]`
                    : (displayedSrc ? `![${alt}](${displayedSrc}${title ? ` "${title}"` : ''})` : '');
                
                console.log('🖼️ [Turndown] Image replacement result:', { alt, src: displayedSrc, result });
                return result;
            }
        });

        // <picture>/<source>
        service.addRule('picture', {
            filter: (node) => node.nodeName === 'PICTURE' || node.nodeName === 'SOURCE',
            replacement: (content, node) => {
                // Try child <img> first
                const img = node.querySelector && node.querySelector('img');
                let src = img ? bestImgSrc(img) : '';
                if (!src) {
                    const s = node.nodeName === 'SOURCE' ? node : (node.querySelector && node.querySelector('source'));
                    const srcset = s && (s.getAttribute('srcset') || s.getAttribute('src'));
                    if (srcset) {
                        const parts = String(srcset).split(',').map(p => p.trim());
                        let cand = parts[0] || '';
                        for (const p of parts) { if (/\s*\d+x$/.test(p)) { cand = p; break; } }
                        cand = cand.replace(/\s+\d+x$/, '').trim();
                        src = cand;
                    }
                }
                if (!src) return '';
                src = this.resolveUrl(src, article.baseURI);
                return `![](${src})`;
            }
        });

        // <video> → link to source/poster
        service.addRule('video', {
            filter: (node) => node.nodeName === 'VIDEO',
            replacement: (content, node) => {
                const source = node.querySelector && node.querySelector('source');
                let src = source && (source.getAttribute('src') || source.getAttribute('srcset'));
                const poster = node.getAttribute && node.getAttribute('poster');
                let link = src ? this.resolveUrl(src, article.baseURI) : (poster ? this.resolveUrl(poster, article.baseURI) : '');
                const title = (node.getAttribute && node.getAttribute('title')) || 'video';
                return link ? `[${title}](${link})` : '';
            }
        });

        // Links
        service.addRule('links', {
            filter: (node) => {
                const isLink = node.nodeName === 'A' && node.getAttribute('href');
                if (isLink) {
                    const href = node.getAttribute('href');
                    // Check if this link wraps an image or has image-like content
                    const hasImgChild = node.querySelector && node.querySelector('img');
                    const hrefIsImage = /\.(png|jpg|jpeg|gif|webp|svg)(\?|$)/i.test(href);
                    console.log('🔗 [Turndown] Link rule matched:', {
                        nodeName: node.nodeName,
                        href: href?.substring(0, 100),
                        hasImgChild: !!hasImgChild,
                        hrefIsImage,
                        innerText: (node.textContent || '').substring(0, 50)
                    });
                }
                return isLink;
            },
            replacement: (content, node) => {
                const href = this.resolveUrl(node.getAttribute('href'), article.baseURI);
                if ((options.linkStyle || '') === 'stripLinks') return content;
                const result = `[${content}](${href})`;
                console.log('🔗 [Turndown] Link replacement:', { content: content?.substring(0, 50), href: href?.substring(0, 100), result: result?.substring(0, 100) });
                return result;
            }
        });

        // Code blocks
        service.addRule('fencedCodeBlock', {
            filter: (node, tdopts) => (tdopts.codeBlockStyle === 'fenced' && node.nodeName === 'PRE' && node.firstChild && node.firstChild.nodeName === 'CODE'),
            replacement: (content, node, tdopts) => convertToFencedCodeBlock(node.firstChild, tdopts)
        });
        service.addRule('pre', {
            filter: (node) => (node.nodeName === 'PRE' && (!node.firstChild || node.firstChild.nodeName !== 'CODE') && !node.querySelector('img')),
            replacement: (content, node, tdopts) => convertToFencedCodeBlock(node, tdopts)
        });

        // MathJax
        if (article.math && typeof article.math === 'object') {
            service.addRule('mathjax', {
                filter: (node) => article.math && Object.prototype.hasOwnProperty.call(article.math, node.id),
                replacement: (content, node) => {
                    const math = article.math[node.id];
                    let tex = (math?.tex || '').trim().replaceAll('\u00a0', '');
                    if (math?.inline) {
                        tex = tex.replaceAll('\n', ' ');
                        return `$${tex}$`;
                    }
                    return `$$\n${tex}\n$$`;
                }
            });
        }

        // Debug: Log article content before Turndown conversion
        const imgTagCount = (article.content || '').match(/<img\b/gi)?.length || 0;
        const aTagCount = (article.content || '').match(/<a\b/gi)?.length || 0;
        console.log('📄 [Turndown] Input article.content stats:', {
            length: (article.content || '').length,
            imgTagCount,
            aTagCount,
            hasLetterImages: (article.content || '').includes('styled as an Onion'),
            sampleContent: (article.content || '').substring(0, 500)
        });

        let markdown = service.turndown(article.content || '');
        
        // Debug: Log immediate Turndown output
        console.log('📝 [Turndown] Raw output (first 1000 chars):', markdown.substring(0, 1000));
        console.log('📝 [Turndown] Contains ![: ', markdown.includes('!['));
        console.log('📝 [Turndown] Image syntax count:', (markdown.match(/!\[/g) || []).length);
        console.log('📝 [Turndown] Link syntax count:', (markdown.match(/(?<!!)\[/g) || []).length);

        markdown = markdown
            .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028\u2029\ufeff\ufff9-\ufffc]/g, '')
            .replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();

        // Fix: Convert links that should be images (URLs ending with image extensions)
        // This handles cases where images were incorrectly converted to links
        // Also handles list items containing image links: "- [alt](url.png)" -> "![alt](url.png)"
        const imageExtensions = /\.(png|jpg|jpeg|gif|webp|svg|bmp|ico|tiff?|avif)(\?[^)]*)?$/i;
        
        // First pass: Fix list items that contain only an image link
        // Pattern: "- [alt](image.png)" or "* [alt](image.png)"
        markdown = markdown.replace(
            /^(\s*)[-*]\s+\[([^\]]*)\]\(([^)]+)\)\s*$/gm,
            (match, indent, alt, url) => {
                if (imageExtensions.test(url)) {
                    console.log('🔧 [PostFix] Converting list image link to image:', { alt, url: url.substring(0, 50) });
                    return `${indent}![${alt}](${url})`;
                }
                return match;
            }
        );
        
        // Second pass: Fix inline links that should be images (not preceded by !)
        // Use a safer pattern that doesn't rely on lookbehind
        markdown = markdown.replace(
            /(\s|^)\[([^\]]*)\]\(([^)]+)\)/gm,
            (match, prefix, alt, url) => {
                // Check if this is already preceded by ! (making it an image)
                // or if it's not an image URL
                if (!imageExtensions.test(url)) {
                    return match;
                }
                // Check the character before our match in the full string
                const fullMatch = match;
                if (prefix === '!' || match.startsWith('!')) {
                    return match; // Already an image
                }
                console.log('🔧 [PostFix] Converting inline link to image:', { alt, url: url.substring(0, 50) });
                return `${prefix}![${alt}](${url})`;
            }
        );
        
        console.log('📝 [PostFix] Final markdown image count:', (markdown.match(/!\[/g) || []).length);

        return { markdown, imageList };
    }
    
    fallbackHtmlToMarkdown(article, options) {
        console.log('🔄 Using enhanced fallback HTML to Markdown conversion');
        
        try {
            let content = article.content || '';

            // Safety: strip non-content blocks again in case content did not go through getArticleFromDom
            content = content
                .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
                .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
                .replace(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi, '');
            const imageList = {};
            
            // First, clean up complex JavaScript/React artifacts
            content = this.cleanupJavaScriptArtifacts(content);
            
            // Enhanced HTML to Markdown conversion
            // Headers (handle nested content better)
            content = content.replace(/<h1[^>]*>([\s\S]*?)<\/h1>/gi, (match, inner) => {
                return '# ' + this.cleanHeadingText(this.stripHtml(inner)) + '\n\n';
            });
            content = content.replace(/<h2[^>]*>([\s\S]*?)<\/h2>/gi, (match, inner) => {
                return '## ' + this.cleanHeadingText(this.stripHtml(inner)) + '\n\n';
            });
            content = content.replace(/<h3[^>]*>([\s\S]*?)<\/h3>/gi, (match, inner) => {
                return '### ' + this.cleanHeadingText(this.stripHtml(inner)) + '\n\n';
            });
            content = content.replace(/<h4[^>]*>([\s\S]*?)<\/h4>/gi, (match, inner) => {
                return '#### ' + this.cleanHeadingText(this.stripHtml(inner)) + '\n\n';
            });
            content = content.replace(/<h5[^>]*>([\s\S]*?)<\/h5>/gi, (match, inner) => {
                return '##### ' + this.cleanHeadingText(this.stripHtml(inner)) + '\n\n';
            });
            content = content.replace(/<h6[^>]*>([\s\S]*?)<\/h6>/gi, (match, inner) => {
                return '###### ' + this.cleanHeadingText(this.stripHtml(inner)) + '\n\n';
            });
            
            // Bold and italic (handle nested content)
            content = content.replace(/<strong[^>]*>([\s\S]*?)<\/strong>/gi, (match, inner) => {
                return '**' + this.stripHtml(inner) + '**';
            });
            content = content.replace(/<b[^>]*>([\s\S]*?)<\/b>/gi, (match, inner) => {
                return '**' + this.stripHtml(inner) + '**';
            });
            content = content.replace(/<em[^>]*>([\s\S]*?)<\/em>/gi, (match, inner) => {
                return '*' + this.stripHtml(inner) + '*';
            });
            content = content.replace(/<i[^>]*>([\s\S]*?)<\/i>/gi, (match, inner) => {
                return '*' + this.stripHtml(inner) + '*';
            });

            // Tables (convert to Markdown GFM tables)
            content = this.convertTablesToMarkdown(content);
            
            // Links (better attribute parsing)
            content = content.replace(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (match, href, inner) => {
                const linkText = this.stripHtml(inner).trim();
                return `[${linkText}](${href})`;
            });
            
            // Images: extract, optionally rewrite and collect list for downloads
            content = content.replace(/<img\b[^>]*>/gi, (tag) => {
                try {
                    const srcMatch = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
                    const altMatch = tag.match(/\balt\s*=\s*["']([^"']*)["']/i);
                    const titleMatch = tag.match(/\btitle\s*=\s*["']([^"']*)["']/i);
                    let src = srcMatch ? srcMatch[1] : '';
                    const alt = altMatch ? altMatch[1] : '';
                    const title = titleMatch ? titleMatch[1] : '';
                    if (!src) return '';

                    // Resolve to absolute URL
                    src = this.resolveUrl(src, article.baseURI);

                    const imageStyle = (options && options.imageStyle) || 'markdown';
                    const wantDownload = !!(options && options.downloadImages);

                    if (imageStyle === 'noImage') return '';

                    let displayedSrc = src;
                    if (wantDownload) {
                        const fileName = this.generateImageFilename(src, options, article.title || '');
                        const uniqueName = this.uniqueImageFilename(fileName, imageList);
                        imageList[src] = uniqueName;

                        if (imageStyle !== 'originalSource' && imageStyle !== 'base64') {
                            if (imageStyle.startsWith('obsidian')) {
                                displayedSrc = imageStyle === 'obsidian-nofolder'
                                    ? uniqueName.substring(uniqueName.lastIndexOf('/') + 1)
                                    : uniqueName;
                            } else {
                                displayedSrc = uniqueName.split('/').map(s => encodeURI(s)).join('/');
                            }
                        }
                    }

                    if ((options && options.imageStyle || 'markdown').startsWith('obsidian')) {
                        return `![[${displayedSrc}]]`;
                    } else {
                        const titlePart = title ? ` \"${this.stripHtml(title)}\"` : '';
                        return `![${this.stripHtml(alt)}](${displayedSrc}${titlePart})`;
                    }
                } catch (_) {
                    return '';
                }
            });
            
            // Code blocks and inline code
            content = content.replace(/<pre[^>]*><code[^>]*>([\s\S]*?)<\/code><\/pre>/gi, (match, code) => {
                const cleanCode = this.decodeHtmlEntities(code);
                return '```\n' + cleanCode + '\n```\n\n';
            });
            content = content.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (match, code) => {
                const cleanCode = this.stripHtml(code);
                return '`' + cleanCode + '`';
            });
            
            // Blockquotes
            content = content.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (match, quote) => {
                const cleanQuote = this.stripHtml(quote).trim();
                return '\n> ' + cleanQuote.replace(/\n/g, '\n> ') + '\n\n';
            });
            
            // Lists (improved handling)
            content = content.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (match, listItems) => {
                const items = listItems.match(/<li[^>]*>([\s\S]*?)<\/li>/gi);
                if (!items) return '';
                
                let result = '\n';
                items.forEach(item => {
                    const itemContent = item.replace(/<li[^>]*>([\s\S]*?)<\/li>/i, '$1');
                    const cleanItem = this.stripHtml(itemContent).trim();
                    if (cleanItem) {
                        result += '- ' + cleanItem + '\n';
                    }
                });
                return result + '\n';
            });
            
            content = content.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (match, listItems) => {
                const items = listItems.match(/<li[^>]*>([\s\S]*?)<\/li>/gi);
                if (!items) return '';
                
                let result = '\n';
                items.forEach((item, index) => {
                    const itemContent = item.replace(/<li[^>]*>([\s\S]*?)<\/li>/i, '$1');
                    const cleanItem = this.stripHtml(itemContent).trim();
                    if (cleanItem) {
                        result += `${index + 1}. ${cleanItem}\n`;
                    }
                });
                return result + '\n';
            });
            
            // Paragraphs
            content = content.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (match, para) => {
                const cleanPara = this.stripHtml(para).trim();
                return cleanPara ? cleanPara + '\n\n' : '';
            });
            
            // Divs (treat as paragraphs)
            content = content.replace(/<div[^>]*>([\s\S]*?)<\/div>/gi, (match, divContent) => {
                const cleanDiv = this.stripHtml(divContent).trim();
                return cleanDiv ? cleanDiv + '\n\n' : '';
            });
            
            // Line breaks
            content = content.replace(/<br[^>]*>/gi, '\n');
            
            // Remove remaining HTML tags
            content = content.replace(/<[^>]+>/g, '');
            
            // Decode HTML entities
            content = this.decodeHtmlEntities(content);

            // Normalize inline ToC rows like: "Table of Contents - [A](#a) - [B](#b) - [C](#c)"
            content = this.convertInlineLinkRunsToList(content);

            // Clean up extra whitespace (collapse 3+ newlines) and trim edges
            content = content.replace(/\r\n?/g, '\n');
            content = content.replace(/\n{3,}/g, '\n\n');
            content = content.replace(/^\s+|\s+$/g, '');

            // Ensure block-level separation for Markdown readability
            content = this.ensureMarkdownBlockSeparation(content);

            // Final normalization: collapse any accidental 3+ newlines created above
            content = content.replace(/\n{3,}/g, '\n\n');

            // Remove stray anchor glyph-only lines (common from blog anchor icons)
            content = content.replace(/^\s*([#¶❡§•]|\u00B6|\u00A7)\s*$/gmu, '');

            // Ensure trailing newline for POSIX-friendly editors
            if (!content.endsWith('\n')) content += '\n';

            const markdown = content;
            
            console.log(`✅ Enhanced fallback conversion completed: ${markdown.length} chars`);
            
            return {
                markdown: markdown,
                imageList: imageList
            };
            
        } catch (error) {
            console.error('❌ Enhanced fallback conversion failed:', error);
            
            // Ultimate fallback: return plain text
            return {
                markdown: article.textContent || 'Conversion failed',
                imageList: {}
            };
        }
    }
    
    cleanupJavaScriptArtifacts(content) {
        // Remove specific JS artifacts injected by frameworks, conservatively
        // Do NOT remove generic braces/arrays/tokens to avoid dropping valid content (math, code, text)
        try {
            content = content.replace(/self\.__next_f[\s\S]*?\]\)/g, '');
        } catch (_) {}
        return content;
    }

    // Convert inline link runs into a bulleted list (esp. ToC rows)
    convertInlineLinkRunsToList(text) {
        if (!text || typeof text !== 'string') return text;
        const lines = text.split('\n');
        const out = lines.map((line) => {
            const links = Array.from(line.matchAll(/\[[^\]]+\]\([^)]+\)/g)).map(m => m[0]);
            if (links.length === 0) return line;

            const hasToc = /table of contents/i.test(line);
            const sepCount = (line.match(/\s(?:-\s|\|\s|•\s)/g) || []).length;

            // Heuristic: if 3+ links in a row, or labeled ToC, render as a bulleted list
            if (links.length >= 3 || (hasToc && links.length >= 2) || (hasToc && sepCount >= 1)) {
                let result = hasToc ? '## Table of Contents\n' : '';
                result += links.map(l => `- ${l}`).join('\n');
                return result;
            }

            return line;
        });
        return out.join('\n');
    }

    // Ensure Markdown block elements are separated by blank lines
    ensureMarkdownBlockSeparation(text) {
        if (!text) return '';
        let out = text;

        // Headings: ensure blank line before any heading not at start
        out = out.replace(/([^\n])\s*(#{1,6}\s[^\n]+)/g, '$1\n\n$2');
        // Ensure separation between adjacent headings (e.g., "# A# B" -> "# A\n\n# B")
        out = out.replace(/(#{1,6}\s[^\n]+)(#{1,6}\s)/g, '$1\n\n$2');

        // Fenced code blocks: ensure blank line before ```
        out = out.replace(/([^\n])\n?(```)/g, '$1\n\n$2');

        // Unordered list items: ensure blank line before first list item of a block
        out = out.replace(/([^\n])\n?(-\s[^\n]+)/g, '$1\n\n$2');

        // Ordered list items: ensure blank line before first numbered item
        out = out.replace(/([^\n])\n?(\d+\.\s[^\n]+)/g, '$1\n\n$2');

        // Blockquotes: ensure blank line before '>' blocks
        out = out.replace(/([^\n])\n?(>\s[^\n]+)/g, '$1\n\n$2');

        return out;
    }
    
    stripHtml(text) {
        if (!text) return '';
        return text.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    }
    
    cleanHeadingText(text) {
        if (!text) return '';
        // Remove trailing anchor glyphs commonly used in blog headers
        return String(text).replace(/\s*([#¶❡§•]|\u00B6|\u00A7)+\s*$/u, '').trim();
    }
    
    decodeHtmlEntities(text) {
        const entityMap = {
            '&amp;': '&',
            '&lt;': '<',
            '&gt;': '>',
            '&quot;': '"',
            '&#x27;': "'",
            '&#x2F;': '/',
            '&#x60;': '`',
            '&#x3D;': '=',
            '&nbsp;': ' ',
            '&rsquo;': "'",
            '&lsquo;': "'",
            '&rdquo;': '"',
            '&ldquo;': '"',
            '&mdash;': '—',
            '&ndash;': '–'
        };
        
        return text.replace(/&[#\w]+;/g, (entity) => {
            return entityMap[entity] || entity;
        });
    }
    
    // Convert HTML tables to GFM Markdown tables in a lightweight way (no DOM dependency)
    convertTablesToMarkdown(html) {
        if (!html || typeof html !== 'string') return html;
        const replaceTable = (tableHtml) => {
            try {
                // Extract rows
                const rows = [];
                const theadMatch = tableHtml.match(/<thead[\s\S]*?<\/thead>/i);
                const tbodyMatch = tableHtml.match(/<tbody[\s\S]*?<\/tbody>/i);
                const body = (theadMatch ? theadMatch[0] : '') + (tbodyMatch ? tbodyMatch[0] : tableHtml);
                const trRegex = /<tr[\s\S]*?<\/tr>/gi;
                let m;
                while ((m = trRegex.exec(body))) {
                    const tr = m[0];
                    const ths = Array.from(tr.matchAll(/<th[\s\S]*?>([\s\S]*?)<\/th>/gi)).map(x => x[1]);
                    const tds = Array.from(tr.matchAll(/<td[\s\S]*?>([\s\S]*?)<\/td>/gi)).map(x => x[1]);
                    const cells = (ths.length ? ths : tds).map(raw => {
                        let txt = this.stripHtml(raw);
                        txt = this.decodeHtmlEntities(txt);
                        txt = txt.replace(/\|/g, '\\|').replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
                        return txt;
                    });
                    if (cells.length) rows.push(cells);
                }
                if (rows.length === 0) return '';

                // Determine header
                const headerFromThead = /<thead[\s\S]*?<\/thead>/i.test(tableHtml);
                let header = null;
                let bodyRows = rows;
                if (headerFromThead || /<th\b/i.test(tableHtml)) {
                    header = rows[0];
                    bodyRows = rows.slice(1);
                } else {
                    header = rows[0];
                    bodyRows = rows.slice(1);
                }

                const colCount = Math.max(header.length, ...bodyRows.map(r => r.length));
                const normalize = (arr) => {
                    const out = arr.slice(0, colCount);
                    while (out.length < colCount) out.push('');
                    return out;
                };
                header = normalize(header);
                bodyRows = bodyRows.map(normalize);

                // Build Markdown
                const rowToMd = (cells) => `| ${cells.join(' | ')} |`;
                const sep = `| ${new Array(colCount).fill('---').join(' | ')} |`;
                const lines = [rowToMd(header), sep, ...bodyRows.map(rowToMd)];
                return '\n\n' + lines.join('\n') + '\n\n';
            } catch (_) {
                return tableHtml; // fallback: keep original if parsing fails
            }
        };
        return html.replace(/<table[\s\S]*?<\/table>/gi, replaceTable);
    }
    
    resolveUrl(href, baseURI) {
        try {
            if (!href) return '';
            try { new URL(href); return href; } catch (_) {}
            return new URL(href, baseURI || self.location?.origin || undefined).href;
        } catch (_) { return href; }
    }
    
    uniqueImageFilename(fn, imageList) {
        const used = new Set(Object.values(imageList || {}));
        if (!used.has(fn)) return fn;
        const slash = fn.lastIndexOf('/');
        const dir = slash >= 0 ? fn.slice(0, slash + 1) : '';
        const file = slash >= 0 ? fn.slice(slash + 1) : fn;
        const dot = file.lastIndexOf('.');
        const stem = dot > 0 ? file.slice(0, dot) : file;
        const ext = dot > 0 ? file.slice(dot) : '';
        let i = 1;
        let candidate = `${dir}${stem}_${i}${ext}`;
        while (used.has(candidate)) {
            i += 1;
            candidate = `${dir}${stem}_${i}${ext}`;
        }
        return candidate;
    }

    generateImageFilename(src, options = {}, pageTitle = '') {
        let prefix = options.imagePrefix || '';
        if (prefix) {
            const titleClean = (pageTitle || 'Untitled')
                .replace(/[\x00-\x1F<>:"/\\|?*]/g, '_')
                .replace(/\s+/g, '_')
                .replace(/^_+|_+$/g, '');
            prefix = prefix.replace('{pageTitle}', titleClean);
            if (prefix && !prefix.endsWith('/')) prefix += '/';
        }

        let base = '';
        if (typeof src === 'string' && src.startsWith('data:')) {
            const m = /^data:([^;]+);base64,/.exec(src);
            const mime = m ? m[1] : 'image/png';
            const extMap = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'image/bmp': 'bmp' };
            const ext = extMap[mime] || 'png';
            base = `image_${Date.now()}.${ext}`;
        } else {
            const noQuery = src.split('?')[0].split('#')[0];
            const parts = noQuery.split('/');
            base = parts[parts.length - 1] || 'image';
            if (!/\.[A-Za-z0-9]+$/.test(base)) base = base + '.jpg';
        }
        base = base.replace(/[\x00-\x1F<>:"/\\|?*]/g, '_').replace(/\s+/g, '_').replace(/^_+|_+$/g, '');
        return prefix + base;
    }
    
    async embedImagesAsBase64(markdown, imageList) {
        const entries = Object.entries(imageList || {});
        for (const [src] of entries) {
            try {
                const res = await fetch(src);
                const blob = await res.blob();
                const dataUrl = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onloadend = () => resolve(reader.result);
                    reader.onerror = reject;
                    reader.readAsDataURL(blob);
                });
                markdown = markdown.split(src).join(String(dataUrl));
            } catch (e) {
                console.warn('embedImagesAsBase64 failed for', src, e?.message);
            }
        }
        return markdown;
    }
    
    async downloadImages(imageList) {
        const entries = Object.entries(imageList || {});
        const ids = [];
        const failed = [];
        for (const [src, dest] of entries) {
            try {
                if (!dest || !dest.trim()) {
                    failed.push({ dest: dest || '', error: 'empty filename' });
                    console.warn('⚠️ Skipping image with empty filename:', src);
                    continue;
                }
                // MV3 Service Worker 无 URL.createObjectURL，大 data URL 直接传给
                // chrome.downloads.download 超过 ~2MB 会触发 GURL 上限失败。
                // 统一通过离屏文档转成 blob: URL，彻底突破 2MB 限制。
                let downloadUrl = src;
                let createdOffscreenBlob = false;
                if (typeof src === 'string' && src.startsWith('data:')) {
                    const blobUrl = await createOffscreenBlobUrl({ dataUrl: src });
                    if (blobUrl) {
                        downloadUrl = blobUrl;
                        createdOffscreenBlob = true;
                        offscreenBlobUrls.add(blobUrl);
                    }
                }

                // Help enforce filename via onDeterminingFilename
                try { pendingFilenameByUrl.set(downloadUrl, dest); } catch (_) {}
                try {
                    const id = await browser.downloads.download({
                        url: downloadUrl,
                        filename: dest,
                        saveAs: false,
                        conflictAction: 'uniquify'
                    });
                    try { urlByDownloadId.set(id, downloadUrl); } catch (_) {}
                    ids.push(id);
                } catch (dlErr) {
                    pendingFilenameByUrl.delete(downloadUrl);
                    if (createdOffscreenBlob) {
                        offscreenBlobUrls.delete(downloadUrl);
                        revokeOffscreenBlobUrl(downloadUrl);
                    }
                    throw dlErr;
                }
            } catch (e) {
                const msg = e?.message || String(e);
                failed.push({ dest: dest || '', error: msg });
                console.warn('download image failed', dest, msg);
            }
        }
        return {
            total: entries.length,
            succeeded: ids.length,
            failed,
            ids
        };
    }
    
    formatTitle(title, options) {
        if (!title) return 'Untitled';
        
        // Basic title formatting
        let formattedTitle = title.trim();

        // Prefer main heading by stripping site suffixes (" - ", " | ")
        const separators = [' - ', ' | '];
        for (const sep of separators) {
            const idx = formattedTitle.indexOf(sep);
            if (idx > 0) {
                formattedTitle = formattedTitle.substring(0, idx).trim();
                break;
            }
        }

        // Limit maximum length to prevent overly long titles
        const MAX_TITLE_LENGTH = 80;
        if (formattedTitle.length > MAX_TITLE_LENGTH) {
            formattedTitle = formattedTitle.substring(0, MAX_TITLE_LENGTH).trim();
        }
        
        // Remove disallowed characters if specified
        if (options.disallowedChars) {
            const disallowedRegex = new RegExp(`[${options.disallowedChars.replace(/[\[\]\\-]/g, '\\$&')}]`, 'g');
            formattedTitle = formattedTitle.replace(disallowedRegex, '');
        }
        
        return formattedTitle;
    }
    
    generateFilename(title, options = {}) {
        // 处理输入验证
        if (title == null) {
            console.warn('⚠️ generateFilename received null/undefined title');
            title = 'Untitled';
        }
        
        let filename = String(title).trim();
        
        // 如果输入为空字符串，使用默认名称
        if (filename.length === 0) {
            filename = 'Untitled';
        }

        // 统一清理：移除所有跨平台非法字符
        // - 始终替换为下划线，保持可读性
        // - 强制包含控制字符、尖括号、冒号、引号、斜杠、反斜杠、竖线、问号、星号
        // 用转义序列表示控制字符范围，避免在源码中嵌入真实的 NUL 等控制字符
        // 字符类最终形式：[\x00-\x1F<>:"/\\|?*<userIllegal>]
        const baseIllegal = '\\x00-\\x1F<>:"/\\\\|?*';
        const userIllegal = (options.disallowedChars ? String(options.disallowedChars) : '')
          .replace(/[\[\]\\-]/g, '\\$&');
        const illegalClass = `[${baseIllegal}${userIllegal}]`;
        filename = filename.replace(new RegExp(illegalClass, 'g'), '_');
        
        // 移除相对路径序列，避免子目录/路径穿越
        filename = filename.replace(/\.\.+/g, '.');
        filename = filename.replace(/[\\/]+/g, '_');

        // Chrome downloads API 实测会直接 reject 成 "Invalid filename" 的字符（2026-10-21 探针）：
        //   - 竖线 |（已在上面处理）
        //   - 零宽空格等 Unicode 格式字符（\p{Cf}）、控制字符（\p{Cc}）、行/段分隔符
        //   - 行首的点（Chrome 不允许下载成 dotfile）
        //   - 行首斜杠（绝对路径）
        // 飞书这类站点标题里常混进零宽字符，不清理就会整次下载失败。
        filename = filename.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');
        filename = filename.replace(/^[.\s]+/, '');

        // 清理连续的下划线和空格为单个下划线，并去除首尾下划线
        filename = filename.replace(/[_\s]+/g, '_').replace(/^_+|_+$/g, '');

        // 如果清理后为空或只有下划线/空格，使用默认名称
        if (!filename || filename.replace(/[_\s]+/g, '') === '') {
            filename = 'Untitled';
        }

        // 处理Windows保留名
        const reserved = ['CON','PRN','AUX','NUL','COM1','COM2','COM3','COM4','LPT1','LPT2','LPT3'];
        const base = filename.split('.')[0].toUpperCase();
        if (reserved.includes(base)) {
            filename = filename + '_';
        }

        // 移除结尾的空格与点（Windows 不允许）
        filename = filename.replace(/[\s\.]+$/g, '');

        // 限制文件名长度（为扩展名留出空间）
        const maxLength = 200;
        if (filename.length > maxLength) {
            filename = filename.substring(0, maxLength);
        }

        // 确保以.md结尾
        if (!filename.endsWith('.md')) {
            // 如果加上.md会超长，截断一些内容
            if (filename.length + 3 > 255) {
                filename = filename.substring(0, 252);
            }
            filename += '.md';
        }

        // 最终安全检查：如果文件名为空，使用默认值
        if (!filename || filename.trim() === '.md') {
            filename = 'Untitled.md';
        }

        return filename;
    }
    
    async downloadMarkdownFile(markdown, filename) {
        try {
            // 验证输入参数
            if (!markdown || typeof markdown !== 'string') {
                throw new Error('Invalid markdown content provided');
            }
            
            if (!filename || typeof filename !== 'string' || filename.trim().length === 0) {
                throw new Error('Invalid filename provided');
            }
            
            // 最终文件名验证
            const safeFilename = filename.trim();
            if (safeFilename.length === 0) {
                throw new Error('Filename cannot be empty after cleaning');
            }
            
            // 优先使用 Blob URL；若 SW 中缺失（MV3）且内容较大，经离屏文档建 blob: URL 避免 2MB 上限
            let downloadUrl = '';
            let createdOffscreenBlob = false;
            try {
                if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
                    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
                    downloadUrl = URL.createObjectURL(blob);
                } else {
                    const blobUrl = await createOffscreenBlobUrl({
                        text: markdown,
                        mimeType: 'text/markdown;charset=utf-8'
                    });
                    if (blobUrl) {
                        downloadUrl = blobUrl;
                        createdOffscreenBlob = true;
                        offscreenBlobUrls.add(blobUrl);
                    } else {
                        downloadUrl = 'data:text/markdown;charset=utf-8,' + encodeURIComponent(markdown);
                    }
                }
            } catch (_) {
                downloadUrl = 'data:text/markdown;charset=utf-8,' + encodeURIComponent(markdown);
            }

            // 记录以便 onDeterminingFilename 强制使用我们提供的名称
            pendingFilenameByUrl.set(downloadUrl, safeFilename);
            
            // 使用Chrome下载API
            const downloadOptions = {
                url: downloadUrl,
                filename: safeFilename,
                conflictAction: 'uniquify',
                saveAs: false // 直接下载到默认位置
            };
            
            let downloadId;
            try {
                downloadId = await browser.downloads.download(downloadOptions);
            } catch (dlErr) {
                pendingFilenameByUrl.delete(downloadUrl);
                if (createdOffscreenBlob) {
                    offscreenBlobUrls.delete(downloadUrl);
                    revokeOffscreenBlobUrl(downloadUrl);
                }
                throw dlErr;
            }
            // 保存映射以便完成后释放 URL
            urlByDownloadId.set(downloadId, downloadUrl);
            console.log(`📥 下载开始: ${safeFilename} (ID: ${downloadId})`);
            
            return downloadId;
            
        } catch (error) {
            console.error('❌ 下载失败:', error);
            throw new Error(`Download failed: ${error.message}`);
        }
    }
}

// ============================================================================
// GLOBAL SERVICE WORKER INSTANCE
// ============================================================================

const swState = new ServiceWorkerState();

// ============================================================================
// OFFSCREEN CONVERTER
// ============================================================================
// MV3 的 Service Worker 里没有真实 DOM：没有 DOMParser，也没有 document.body。
// Readability 会抛 `node.hasAttribute is not a function`，Turndown 会抛
// `Cannot read properties of null (reading 'firstChild')`，两者一挂就只能退回
// 正则版 fallback，输出变成"一堆链接 + 泄漏的 <script> JSON"。
// 所以把 Readability + Turndown 放到离屏文档（有真 DOMParser）里跑，
// 拿回来的 markdown 与浏览器里完全一致。Firefox 没有 chrome.offscreen，自动退回原路径。

const OFFSCREEN_MESSAGE_TYPE = 'md-offscreen-convert';
const OFFSCREEN_CREATE_BLOB_TYPE = 'md-offscreen-create-blob-url';
const OFFSCREEN_REVOKE_BLOB_TYPE = 'md-offscreen-revoke-blob-url';
let offscreenCreating = null;
let offscreenReady = false;

function isOffscreenSupported() {
    return typeof chrome !== 'undefined' && chrome.offscreen && typeof chrome.offscreen.createDocument === 'function';
}

async function ensureOffscreenDocument() {
    if (!isOffscreenSupported()) return false;
    // 这一轮 service worker 已经建过，直接用。
    if (offscreenReady) return true;
    if (offscreenCreating) {
        await offscreenCreating;
        return offscreenReady;
    }

    offscreenCreating = (async () => {
        // 扩展重载后，上一份离屏文档有时还活着，里面仍是旧的转换器。
        // 查到就复用的话，正文清洗的修复会一直停在磁盘上。先关掉再建。
        try { await chrome.offscreen.closeDocument(); } catch (_) { /* 本来就没有 */ }
        await chrome.offscreen.createDocument({
            url: 'background/offscreen.html',
            reasons: ['DOM_PARSER', 'BLOBS'],
            justification: 'Converting HTML to Markdown with real DOM parser and creating Blob URLs for large image/markdown downloads'
        });
        offscreenReady = true;
    })().finally(() => {
        offscreenCreating = null;
    });

    await offscreenCreating;
    return offscreenReady;
}

async function createOffscreenBlobUrl(payload) {
    if (!isOffscreenSupported()) return null;
    try {
        await ensureOffscreenDocument();
        const response = await chrome.runtime.sendMessage({
            type: OFFSCREEN_CREATE_BLOB_TYPE,
            ...payload
        });
        return (response && response.ok && response.blobUrl) ? response.blobUrl : null;
    } catch (e) {
        console.warn('⚠️ 离屏创建 Blob URL 失败:', e && e.message);
        return null;
    }
}

function revokeOffscreenBlobUrl(blobUrl) {
    if (!isOffscreenSupported() || !blobUrl) return;
    chrome.runtime.sendMessage({
        type: OFFSCREEN_REVOKE_BLOB_TYPE,
        blobUrl
    }).catch(() => {});
}

async function convertViaOffscreen(payload) {
    if (!isOffscreenSupported()) return null;
    try {
        await ensureOffscreenDocument();
        const response = await chrome.runtime.sendMessage({
            type: OFFSCREEN_MESSAGE_TYPE,
            dom: payload.dom,
            baseURI: payload.baseURI,
            title: payload.title,
            options: payload.options || {},
            clipSelection: !!payload.clipSelection,
            selection: payload.selection || '',
            pageTextLength: payload.pageTextLength || 0,
            captureMode: payload.captureMode || ''
        });
        if (!response || !response.ok) {
            console.warn('⚠️ 离屏转换失败:', response && response.error);
            return null;
        }
        if (!response.markdown || !String(response.markdown).trim()) {
            console.warn('⚠️ 离屏转换返回空内容');
            return null;
        }
        return response;
    } catch (e) {
        console.warn('⚠️ 离屏转换异常:', e && e.message);
        return null;
    }
}


// Store default escape function
if (typeof TurndownService !== 'undefined') {
    TurndownService.prototype.defaultEscape = TurndownService.prototype.escape;
}

// ============================================================================
// MESSAGE HANDLER REGISTRATION
// ============================================================================

// Register message handler
browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    console.log('📨 Message received:', message?.type || message?.action);

    // 离屏文档请求由 offscreen.js 处理，这里不能抢答，否则会把它的响应顶掉
    if (
        message?.type === OFFSCREEN_MESSAGE_TYPE ||
        message?.type === OFFSCREEN_CREATE_BLOB_TYPE ||
        message?.type === OFFSCREEN_REVOKE_BLOB_TYPE
    ) return undefined;

    if (!swState.isInitialized) {
        console.log('⏳ Service worker not initialized, queuing message');
        swState.messageQueue.push({ message, sender, sendResponse });
        return true; // Keep message channel open
    }
    
    // Handle message asynchronously
    swState.handleMessage(message, sender, sendResponse);
    return true; // Keep message channel open for async response
});

swState.healthStatus.messageHandler = 'registered';
console.log('📡 Message handlers registered');

// ============================================================================
// CONTEXT MENUS SETUP
// ============================================================================

// Initialize context menus
if (typeof createMenus === 'function') {
    try {
        createMenus();
        swState.healthStatus.contextMenus = 'created';
        console.log('📋 Context menus created');
    } catch (error) {
        console.error('❌ Failed to create context menus:', error);
        swState.healthStatus.contextMenus = 'failed';
    }
} else {
    console.debug('⚠️ createMenus function not available');
    swState.healthStatus.contextMenus = 'not_available';
}

// ============================================================================
// SERVICE WORKER LIFECYCLE EVENTS
// ============================================================================

// Install event
self.addEventListener('install', (event) => {
    console.log('⚡ Service Worker installing...');
    self.skipWaiting();
});

// Activate event
self.addEventListener('activate', (event) => {
    console.log('✅ Service Worker activated');
    event.waitUntil(clients.claim());
});

// ============================================================================
// INITIALIZATION
// ============================================================================

// Initialize the service worker
(async function initialize() {
    try {
        console.log('🔧 Initializing service worker...');
        
        // Log platform info
        try {
            const platformInfo = await browser.runtime.getPlatformInfo();
            const browserInfo = browser.runtime.getBrowserInfo ? 
                await browser.runtime.getBrowserInfo() : 
                "Can't get browser info";
            console.info('🔍 Platform:', platformInfo, browserInfo);
        } catch (error) {
            console.warn('⚠️ Could not get platform info:', error);
        }
        
        // Mark as initialized
        swState.markInitialized();
        
        console.log('✅ Service Worker fully operational');
        console.log('📊 Health Status:', swState.healthStatus);
        
    } catch (error) {
        console.error('❌ Service worker initialization failed:', error);
        swState.healthStatus.serviceWorker = 'failed';
    }
})();
