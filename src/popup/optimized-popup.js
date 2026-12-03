/**
 * MarkDownload 优化版 Popup Script
 * 实现：打开时自动转换，分离转换和下载功能，全文预览
 */

console.log('🚀 MarkDownload Optimized Popup: 加载中...');

// ============================================================================
// 状态管理
// ============================================================================

let browserAPIReady = false;
let serviceWorkerReady = false;
let currentMarkdown = null;
let currentFilename = null;
let currentPageInfo = null;
let currentImageList = {};
let currentStats = null;

// ============================================================================
// 服务工作者通信
// ============================================================================

class ServiceWorkerCommunicator {
    constructor() {
        this.isReady = false;
        this.retryAttempts = 3;
        this.retryDelay = 1000;
    }
    
    async initialize() {
        try {
            const response = await this.sendMessage({
                type: 'health-check',
                timestamp: Date.now()
            });
            
            if (response && response.success) {
                this.isReady = true;
                serviceWorkerReady = true;
                console.log('✅ 服务工作者连接成功');
                return true;
            } else {
                throw new Error('服务工作者健康检查失败');
            }
        } catch (error) {
            console.error('❌ 服务工作者初始化失败:', error);
            this.isReady = false;
            serviceWorkerReady = false;
            return false;
        }
    }
    
    async sendMessage(message, retryCount = 0) {
        try {
            console.log(`📤 发送消息: ${message.type}`);
            const response = await browser.runtime.sendMessage(message);
            
            if (response) {
                console.log(`📥 收到响应: ${message.type}`, response.success ? '✅' : '❌');
                return response;
            } else {
                throw new Error('服务工作者无响应');
            }
        } catch (error) {
            console.error(`❌ 消息发送失败 (尝试 ${retryCount + 1}):`, error);
            
            if (retryCount < this.retryAttempts) {
                console.log(`🔄 ${this.retryDelay}ms后重试...`);
                await this.delay(this.retryDelay * (retryCount + 1));
                return await this.sendMessage(message, retryCount + 1);
            } else {
                throw error;
            }
        }
    }
    
    delay(ms) {
        return new Promise(resolve => setTimeout(resolve, ms));
    }
}

const swCommunicator = new ServiceWorkerCommunicator();

// ============================================================================
// 内容提取器
// ============================================================================

class ContentExtractor {
    async extractFromCurrentTab() {
        try {
            console.log('📋 从当前标签页提取内容...');
            
            const tabs = await browser.tabs.query({active: true, currentWindow: true});
            const currentTab = tabs[0];
            
            if (!currentTab) {
                throw new Error('未找到活动标签页');
            }
            
            console.log(`📄 正在提取: ${currentTab.title} (${currentTab.url})`);
            
            const extractedData = await this.capturePage(currentTab);
            
            console.log('✅ 内容提取成功');
            console.log(`📊 DOM长度: ${extractedData.dom?.length || 0} 字符`, {
                模式: extractedData.captureMode,
                虚拟滚动: extractedData.virtualized,
                滚动块数: extractedData.scrolledBlocks,
                shadow宿主: extractedData.shadowHosts
            });
            
            return {
                ...extractedData,
                tabId: currentTab.id,
                baseURI: extractedData.url || currentTab.url
            };
        } catch (error) {
            console.error('❌ 内容提取失败:', error);
            throw error;
        }
    }
    
    /**
     * 抓取页面内容。
     *
     * 先注入 contentScript/capture.js 再调用它，而不是直接 executeScript 一段 outerHTML：
     * 飞书这类文档站是虚拟滚动，静态 outerHTML 只能拿到当前一屏（实测 244 字符），
     * 必须滚动一遍把块全部逼出来再拼回去。见 src/contentScript/capture.js 顶部注释。
     * 若顶层页面只是外壳、正文位于跨源 iframe（如 Hugging Face Space / 嵌入式文档），
     * 则通过 allFrames 抓取子 frame 并选出真正的主体内容。
     */
    async capturePage(currentTab) {
        try {
            await browser.scripting.executeScript({
                target: { tabId: currentTab.id },
                files: ['contentScript/capture.js']
            });
            
            const results = await browser.scripting.executeScript({
                target: { tabId: currentTab.id },
                func: () => globalThis.__MD_CAPTURE__ ? globalThis.__MD_CAPTURE__() : null
            });
            
            const captured = results && results[0] && results[0].result;
            if (captured && captured.dom) {
                return await this.maybePromoteIframe(currentTab, captured);
            }
            console.warn('⚠️ 增强抓取未返回内容，退回静态快照');
        } catch (error) {
            console.warn('⚠️ 增强抓取失败，退回静态快照:', error && error.message);
        }
        
        // 兜底：受限页面（chrome://、扩展页、被 CSP 拦住的注入）走静态快照
        const results = await browser.scripting.executeScript({
            target: { tabId: currentTab.id },
            func: () => ({
                dom: document.documentElement ? document.documentElement.outerHTML : '',
                selection: window.getSelection ? window.getSelection().toString() : '',
                title: document.title || '无标题',
                url: window.location.href,
                pageTextLength: (document.body && document.body.innerText || '').replace(/\s/g, '').length,
                mainTextLength: (() => {
                    const root = document.querySelector('article')
                        || document.querySelector('[role="main"]')
                        || document.querySelector('main');
                    return root ? (root.innerText || '').replace(/\s/g, '').length : 0;
                })(),
                captureMode: 'legacy-outerHTML',
                virtualized: false,
                shadowHosts: 0
            })
        });
        
        const fallback = results && results[0] && results[0].result;
        if (!fallback || !fallback.dom) {
            throw new Error('从标签页提取内容失败');
        }
        return fallback;
    }

    async maybePromoteIframe(currentTab, top) {
        const summary = top.iframeSummary || { count: 0, maxAreaRatio: 0 };
        const topText = top.pageTextLength || 0;
        const shouldProbeFrames = summary.count > 0 && (topText < 1000 || summary.maxAreaRatio >= 0.35);
        if (!shouldProbeFrames) return top;

        try {
            await browser.scripting.executeScript({
                target: { tabId: currentTab.id, allFrames: true },
                files: ['contentScript/capture.js']
            });
            const frameResults = await browser.scripting.executeScript({
                target: { tabId: currentTab.id, allFrames: true },
                func: () => {
                    if (window === window.top) return null;
                    return globalThis.__MD_CAPTURE__ ? globalThis.__MD_CAPTURE__() : null;
                }
            });

            const subs = (frameResults || [])
                .map((r) => r && r.result)
                .filter((r) => r && r.dom && ((r.pageTextLength || 0) >= 80 || (r.imageCount || 0) > 0));

            if (!subs.length) {
                if (topText < 300) {
                    return { ...top, blockedIframes: summary.count };
                }
                return top;
            }

            const scoreOf = (r) => (r.pageTextLength || 0) + (r.imageCount || 0) * 200;
            subs.sort((a, b) => scoreOf(b) - scoreOf(a));
            const best = subs[0];

            const topIsShell = topText < 500 && (best.pageTextLength || 0) >= 150
                && scoreOf(best) > scoreOf(top) * 2;
            const subDominates = summary.maxAreaRatio >= 0.4
                && (best.pageTextLength || 0) >= 500
                && scoreOf(best) > scoreOf(top) * 3;

            if (topIsShell || subDominates) {
                return {
                    ...best,
                    title: (best.title && best.title.trim()) ? best.title : top.title,
                    fromIframe: true,
                    hostUrl: top.url
                };
            }
        } catch (error) {
            console.warn('⚠️ 子框架抓取失败:', error && error.message);
            if (topText < 300) {
                return { ...top, blockedIframes: summary.count };
            }
        }
        return top;
    }
}

const contentExtractor = new ContentExtractor();

// ============================================================================
// 核心功能
// ============================================================================

async function convertToMarkdown() {
    try {
        console.log('🔄 开始转换为Markdown...');
        
        showStatus('loading', '正在提取页面内容...');
        setButtonState('refresh', 'loading');
        
        // 检查服务工作者连接
        if (!serviceWorkerReady) {
            showStatus('loading', '连接服务工作者...');
            const connected = await swCommunicator.initialize();
            if (!connected) {
                throw new Error('无法连接到服务工作者');
            }
        }
        
        // 提取内容
        showStatus('loading', '分析页面结构...');
        const extractedContent = await contentExtractor.extractFromCurrentTab();
        currentPageInfo = extractedContent;
        
        // 显示页面信息
        displayPageInfo(extractedContent);
        
        // 获取选项
        let options;
        try {
            options = await browser.storage.sync.get(defaultOptions);
        } catch (error) {
            console.warn('⚠️ 无法加载用户选项，使用默认值:', error);
            options = defaultOptions;
        }
        
        // 转换为Markdown
        showStatus('loading', '转换为Markdown格式...');
        const clipMessage = {
            // 选项必须先展开：它的键（title 就是其一）绝不能覆盖下面这些从页面抓来的字段。
            // 曾经写成把 ...options 放在最后，结果 options.title（默认模板 "{pageTitle}"）
            // 把页面标题盖掉了——无标题页面下载出来的文件名就是 "{pageTitle}.md"，
            // 正文开头也变成 "# {pageTitle}"。
            ...options,
            type: 'clip',
            dom: extractedContent.dom,
            selection: extractedContent.selection,
            title: extractedContent.title || '',
            baseURI: extractedContent.baseURI,
            pageTextLength: extractedContent.pageTextLength,
            captureInfo: {
                captureMode: extractedContent.captureMode,
                virtualized: extractedContent.virtualized,
                scrolledBlocks: extractedContent.scrolledBlocks,
                scrolledContainer: extractedContent.scrolledContainer,
                shadowHosts: extractedContent.shadowHosts,
                captureMs: extractedContent.captureMs
            },
            clipSelection: options.clipSelection || false
        };
        
        const response = await swCommunicator.sendMessage(clipMessage);
        
        if (response && response.success) {
            console.log('✅ 转换完成');
            
            // 保存结果
            currentMarkdown = response.markdown;
            currentFilename = response.filename;
            currentImageList = response.imageList || {};
            currentStats = response.stats || null;
            
            // 显示结果
            displayMarkdownPreview(response.markdown);
            showCaptureStats(currentStats, extractedContent, response.markdown);
            showStatus('success', '转换完成！');
            
            // 启用下载按钮
            setButtonState('download', 'ready');
            
        } else {
            throw new Error(response?.error || '转换失败 - 未知错误');
        }
        
    } catch (error) {
        console.error('❌ 转换失败:', error);
        showStatus('error', `转换失败: ${error.message}`);
        displayError(error);
    } finally {
        setButtonState('refresh', 'ready');
    }
}

async function downloadMarkdown() {
    // 验证当前状态
    if (!currentMarkdown || typeof currentMarkdown !== 'string' || currentMarkdown.trim().length === 0) {
        showStatus('error', '没有可下载的Markdown内容，请先转换页面');
        return;
    }
    
    // 如果没有文件名，生成一个默认的
    let finalFilename = currentFilename;
    if (!finalFilename || typeof finalFilename !== 'string' || finalFilename.trim().length === 0) {
        console.warn('⚠️ 没有有效的文件名，生成默认文件名');
        finalFilename = generateSafeFilename(currentPageInfo?.title || 'Untitled');
    }
    
    try {
        console.log('📥 开始下载Markdown文件...');
        
        showStatus('loading', '准备下载文件...');
        setButtonState('download', 'loading');
        
        const downloadMessage = {
            type: 'download',
            markdown: currentMarkdown,
            filename: finalFilename,
            imageList: currentImageList,
            title: currentPageInfo?.title || finalFilename
        };
        
        const response = await swCommunicator.sendMessage(downloadMessage);
        
        if (response && response.success) {
            console.log('✅ 下载开始');
            const imgSum = response.imageSummary;
            if (imgSum && imgSum.failed && imgSum.failed.length > 0) {
                showStatus(
                    'error',
                    `正文已下载，但有 ${imgSum.failed.length}/${imgSum.total} 张图片下载失败`
                );
            } else if (imgSum && imgSum.succeeded > 0) {
                showStatus('success', `文件已开始下载: ${finalFilename}（含 ${imgSum.succeeded} 张图片）`);
            } else {
                showStatus('success', `文件已开始下载: ${finalFilename}`);
            }
        } else {
            throw new Error(response?.error || '下载失败 - 未知错误');
        }
        
    } catch (error) {
        console.error('❌ 下载失败:', error);
        showStatus('error', `下载失败: ${error.message}`);
    } finally {
        setButtonState('download', 'ready');
    }
}

// ============================================================================
// 安全文件名生成函数
// ============================================================================

function generateSafeFilename(title) {
    if (!title || typeof title !== 'string') {
        return 'Untitled.md';
    }
    
    let filename = title.trim();
    
    // 如果为空，使用默认名
    if (filename.length === 0) {
        return 'Untitled.md';
    }
    
    // 移除/替换非法字符（跨平台）：控制字符、尖括号、冒号、引号、斜杠、反斜杠、竖线、问号、星号
    filename = filename.replace(/[\x00-\x1F<>:\"/\\|?*]/g, '_');

    // Chrome downloads API 会以 "Invalid filename" 拒绝：
    // 零宽空格等格式字符、行首的点、行首斜杠（2026-10-21 探针实测）
    filename = filename.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '');
    filename = filename.replace(/^[.\s]+/, '');

    // 防止路径片段与穿越
    filename = filename.replace(/\.\.+/g, '.');
    filename = filename.replace(/[\\/]+/g, '_');
    
    // 清理连续的下划线和空格
    filename = filename.replace(/[_\s]+/g, '_').replace(/^_+|_+$/g, '');

    // 移除结尾的点和空格（Windows 不允许）
    filename = filename.replace(/[\s\.]+$/g, '');
    
    // 如果清理后为空，使用默认名
    if (!filename || filename.length === 0) {
        return 'Untitled.md';
    }
    
    // 限制长度
    if (filename.length > 200) {
        filename = filename.substring(0, 200);
    }
    
    // 加上.md扩展名
    if (!filename.endsWith('.md')) {
        filename += '.md';
    }
    
    return filename;
}

// ============================================================================
// UI 控制函数
// ============================================================================

function showStatus(type, message) {
    const statusElement = document.getElementById('status');
    if (!statusElement) return;
    
    let iconHtml = '';
    let className = `status ${type}`;
    
    switch (type) {
        case 'loading':
            iconHtml = '<div class="loading-spinner"></div>';
            break;
        case 'success':
            iconHtml = '<span>✅</span>';
            break;
        case 'error':
            iconHtml = '<span>❌</span>';
            break;
        default:
            iconHtml = '<span>ℹ️</span>';
            break;
    }
    
    statusElement.innerHTML = `${iconHtml}${message}`;
    statusElement.className = className;
    // 测试契约：状态机对外只暴露 data-state（loading/success/error/info），
    // 不依赖 CSS 类名或中文文案。
    statusElement.setAttribute('data-state', type);
    
    console.log(`📢 状态: ${message}`);
}

function setButtonState(buttonType, state) {
    if (buttonType === 'refresh') {
        const button = document.getElementById('refresh-button');
        const icon = document.getElementById('refresh-icon');
        if (!button || !icon) return;
        
        switch (state) {
            case 'loading':
                button.disabled = true;
                icon.innerHTML = '⏳';
                button.innerHTML = '<span id="refresh-icon">⏳</span>转换中...';
                break;
            case 'ready':
            default:
                button.disabled = false;
                icon.innerHTML = '🔄';
                button.innerHTML = '<span id="refresh-icon">🔄</span>重新转换';
                break;
        }
    } else if (buttonType === 'download') {
        const button = document.getElementById('download-button');
        if (!button) return;
        
        switch (state) {
            case 'loading':
                button.disabled = true;
                button.innerHTML = '<span>⏳</span>下载中...';
                break;
            case 'ready':
                button.disabled = false;
                button.innerHTML = '<span>📥</span>下载文件';
                break;
            case 'disabled':
            default:
                button.disabled = true;
                button.innerHTML = '<span>📥</span>下载文件';
                break;
        }
    }
}

function displayPageInfo(pageInfo) {
    const pageInfoElement = document.getElementById('page-info');
    const pageTitleElement = document.getElementById('page-title');
    const pageUrlElement = document.getElementById('page-url');
    
    if (pageInfoElement && pageTitleElement && pageUrlElement) {
        const cleanTitle = String(pageInfo.title || '无标题').replace(/\p{Cf}/gu, '').trim() || '无标题';
        pageTitleElement.textContent = cleanTitle;
        pageUrlElement.textContent = pageInfo.hostUrl || pageInfo.url || '';
        pageInfoElement.style.display = 'block';
    }
}

/**
 * 读者会读到的字数。去掉图片地址、链接地址和围栏标记，
 * 否则一串 URL 会把「字符」撑得比正文还长。
 */
function readableMeasure(markdown) {
    let text = String(markdown || '');
    text = text.replace(/```[^\n]*\n([\s\S]*?)```/g, (_, code) => `\n${code}\n`);
    text = text.replace(/!\[([^\]]*)\]\([^)\n]*\)/g, ' $1 ');
    text = text.replace(/\[([^\]]*)\]\([^)\n]*\)/g, ' $1 ');
    text = text.replace(/https?:\/\/\S+/g, ' ');
    text = text.replace(/^#{1,6}\s+/gm, '');
    text = text.replace(/[*_~`>|]/g, ' ');
    const chars = text.replace(/\s+/g, '').length;
    return { chars };
}

function displayMarkdownPreview(markdown) {
    const previewElement = document.getElementById('markdown-preview');
    const wordCountElement = document.getElementById('word-count');
    
    if (previewElement) {
        previewElement.textContent = markdown;
        previewElement.classList.add('show');
        
        if (wordCountElement) {
            const { chars } = readableMeasure(markdown);
            wordCountElement.textContent = `正文 ${chars} 字`;
        }
    }
}

/**
 * 抓取诊断只报告模式和真正的异常。
 *
 * 以前把 Markdown 源码长度（含图片地址、空锚点）除以整页 innerText，
 * 得到的百分比既可能是漏抓，也可能只是单位不一样，166% 看起来像成功。
 * 字数改到预览标题上，按读者能读到的正文计。这里只在正文明显短于
 * 可见正文、或明显长出一截时才给出百分比。
 */
function showCaptureStats(stats, captureInfo, markdown) {
    const el = document.getElementById('capture-stats');
    if (!el) return;

    const info = captureInfo || {};
    const mode = (stats && stats.mode) || 'article';
    const prose = readableMeasure(markdown || '').chars;
    const scrolled = info.captureMode === 'scroll-merge';
    const base = scrolled
        ? ((stats && stats.pageTextLength) || info.pageTextLength || 0)
        : (info.mainTextLength || 0);
    // 选区模式的正文本来就短于整篇文章，这个比值不是漏抓。
    const pct = mode === 'selection' || !(base > 200 && prose > 0)
        ? null
        : Math.round((prose / base) * 100);
    const under = pct !== null && pct < 60;
    const over = pct !== null && pct > 160;

    const parts = [];
    if (mode === 'document') parts.push('文档模式');
    if (info.fromIframe) parts.push('内嵌框架');
    if (scrolled) parts.push(`滚动合并 ${info.scrolledBlocks || 0} 块`);
    if (info.shadowHosts) parts.push(`Shadow DOM ${info.shadowHosts} 处`);

    const blockedFrames = info.blockedIframes || 0;
    const suspicious = under || over || info.captureMode === 'legacy-outerHTML' || blockedFrames > 0;
    if (blockedFrames > 0) parts.push(`⚠️ 含 ${blockedFrames} 个未抓取内嵌框架`);
    else if (under) parts.push(`⚠️ 可能漏抓，约为可见正文的 ${pct}%`);
    else if (over) parts.push(`⚠️ 可能重复，约为可见正文的 ${pct}%`);
    else if (info.captureMode === 'legacy-outerHTML') parts.push('⚠️ 可能漏抓');

    if (!parts.length) {
        el.className = 'capture-stats';
        el.textContent = '';
        return;
    }

    el.textContent = parts.join(' · ');
    el.className = 'capture-stats show' + (suspicious ? ' warn' : '');
}

function displayError(error) {
    const errorMarkdown = `# 转换错误\n\n**错误:** ${error.message}\n\n**时间:** ${new Date().toISOString()}\n\n**解决方法:**\n- 点击"重新转换"重试\n- 检查页面是否完全加载\n- 验证扩展对此网站有权限\n- 重新加载扩展`;
    
    displayMarkdownPreview(errorMarkdown);
    
    // 设置错误时的文件名
    currentFilename = 'error-report.md';
    setButtonState('download', 'ready');
}

// ============================================================================
// 事件处理
// ============================================================================

document.addEventListener('DOMContentLoaded', async () => {
    console.log('📱 Popup DOM已加载，正在初始化...');
    
    try {
        // 检查浏览器API
        if (typeof browser !== 'undefined') {
            browserAPIReady = true;
            console.log('✅ 浏览器API可用');
            const versionEl = document.getElementById('extension-version');
            const manifest = browser.runtime && typeof browser.runtime.getManifest === 'function'
                ? browser.runtime.getManifest()
                : null;
            if (versionEl && manifest && manifest.version) {
                versionEl.textContent = `v${manifest.version}`;
            }
        } else {
            throw new Error('浏览器API不可用');
        }
        
        // 设置事件监听器
        const refreshButton = document.getElementById('refresh-button');
        const downloadButton = document.getElementById('download-button');
        
        if (refreshButton) {
            refreshButton.addEventListener('click', convertToMarkdown);
            console.log('🔘 重新转换按钮事件监听器已附加');
        }
        
        if (downloadButton) {
            downloadButton.addEventListener('click', downloadMarkdown);
            console.log('🔘 下载按钮事件监听器已附加');
        }
        
        // 自动开始转换
        console.log('🔄 自动开始转换当前页面...');
        await convertToMarkdown();
        
        console.log('✅ Popup初始化完成');
        
    } catch (error) {
        console.error('❌ Popup初始化失败:', error);
        showStatus('error', `初始化失败: ${error.message}`);
    }
});

// 处理popup关闭
window.addEventListener('beforeunload', () => {
    console.log('📱 Popup关闭中...');
});
