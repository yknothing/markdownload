// Browser API compatibility
const runtime = (typeof browser !== 'undefined' ? browser : chrome).runtime;

// Inject Readability.js into page context dynamically
function injectReadability() {
    return new Promise((resolve, reject) => {
        if (typeof window.Readability === 'function') {
            console.log('✅ Readability already available');
            resolve(window.Readability);
            return;
        }

        console.log('🔄 Injecting Readability.js into page context...');

        const script = document.createElement('script');
        script.src = runtime.getURL('background/Readability.js');
        script.onload = () => {
            console.log('✅ Readability.js loaded');
            // Give it a moment to initialize
            setTimeout(() => {
                if (typeof window.Readability === 'function') {
                    console.log('🎯 Readability ready for use');
                    resolve(window.Readability);
                } else {
                    reject(new Error('Readability not found after injection'));
                }
            }, 50);
        };
        script.onerror = reject;

        (document.head || document.documentElement).appendChild(script);
    });
}

// Handle messages from popup
function handlePopupMessage(message, sender, sendResponse) {
    console.log('📨 Content script received message:', message);

    if (message.type === 'triggerContentExtraction') {
        console.log('🚀 Triggering content extraction from popup message...');

        // Execute content extraction and return result
        extractContentForPopup()
            .then(result => {
                console.log('✅ Content extraction completed, returning result:', result);
                sendResponse(result);
            })
            .catch(error => {
                console.error('❌ Content extraction failed:', error);
                sendResponse({
                    error: error.message,
                    dom: getHTMLOfDocument(),
                    selection: getHTMLOfSelection(),
                    readability: null
                });
            });

        // Return true to indicate async response
        return true;
    }
}

// Set up message listener with compatibility
if (typeof browser !== 'undefined' && browser.runtime) {
    browser.runtime.onMessage.addListener(handlePopupMessage);
} else if (typeof chrome !== 'undefined' && chrome.runtime) {
    chrome.runtime.onMessage.addListener(handlePopupMessage);
} else {
    console.error('❌ No runtime API available for message listening');
}

// Test message handler for debugging
function handleTestMessage(message, sender, sendResponse) {
    if (message.type === 'testMessage') {
        console.log('🧪 Received test message:', message);
        sendResponse({
            success: true,
            message: 'Content script is working!',
            receivedData: message.data,
            timestamp: Date.now()
        });
        return true;
    }
}

// Add test message listener
if (typeof browser !== 'undefined' && browser.runtime) {
    browser.runtime.onMessage.addListener(handleTestMessage);
} else if (typeof chrome !== 'undefined' && chrome.runtime) {
    chrome.runtime.onMessage.addListener(handleTestMessage);
}

// Extract content and return result (for popup communication)
async function extractContentForPopup() {
    console.log('🚀 Starting content extraction for popup...');

    try {
        // Step 1: Ensure Readability is available
        console.log('📋 Step 1: Checking Readability availability...');
        await injectReadability();

        if (typeof window.Readability !== 'function') {
            throw new Error('Readability is not available after injection');
        }

        console.log('✅ Readability is ready for use');

        // Step 2: Get basic page data
        if (isKickstarterCampaignPage()) {
            console.log('⏱️ Detected Kickstarter campaign page, waiting for story content...');
            await waitForKickstarterStoryContent();
        }

        console.log('📋 Step 2: Collecting page data...');
        const domData = getSelectionAndDom();
        console.log('📊 Page data collected:', {
            domLength: domData.dom?.length || 0,
            selectionLength: domData.selection?.length || 0,
            hasTitle: !!document.title,
            url: window.location.href
        });

        // Step 3: Extract content using Readability in page context
        console.log('📋 Step 3: Extracting content with Readability...');

        let article = null;

        // Special handling for Kickstarter: extract story content directly from DOM
        if (isKickstarterCampaignPage()) {
            console.log('🎯 Kickstarter page detected, extracting story content directly...');
            
            // Additional wait to ensure all content is loaded
            await new Promise(resolve => setTimeout(resolve, 1000));
            
            // Try direct extraction multiple times with increasing waits
            for (let attempt = 0; attempt < 3; attempt++) {
                if (attempt > 0) {
                    console.log(`🔄 Retry attempt ${attempt + 1}...`);
                    await new Promise(resolve => setTimeout(resolve, 1000));
                }
                
                article = extractKickstarterStoryDirectly();
                
                if (article && article.content && article.content.trim().length > 1000) {
                    console.log(`✅ Kickstarter direct extraction succeeded on attempt ${attempt + 1}`);
                    break;
                } else if (article) {
                    console.warn(`⚠️ Direct extraction returned short content (${article.content?.trim().length || 0} chars), retrying...`);
                }
            }
            
            // If direct extraction failed, try fallback fetch
            if (!article || !article.content || article.content.trim().length < 1000) {
                console.warn('⚠️ Direct extraction insufficient, attempting Kickstarter fallback fetch');
                const fallbackArticle = await fetchKickstarterStoryContent(document.title);
                if (fallbackArticle && fallbackArticle.content && fallbackArticle.content.trim().length > 1000) {
                    article = fallbackArticle;
                    console.log('✅ Kickstarter fallback succeeded');
                } else if (fallbackArticle) {
                    console.warn(`⚠️ Fallback returned short content (${fallbackArticle.content?.trim().length || 0} chars)`);
                }
            }
        }

        // Fallback to Readability for non-Kickstarter pages or if Kickstarter extraction failed
        if (!article || !article.content || article.content.trim().length === 0) {
            console.log('🔄 Using Readability for content extraction...');
            
            // Clone the document to avoid modifying the live page
            console.log('🔄 Cloning document to prevent live DOM modification...');
            const documentClone = document.cloneNode(true);

            // Remove all script, style, and noscript tags from the clone
            // This prevents JavaScript code from being extracted as content
            console.log('🧹 Removing script/style/noscript tags from document clone...');
            const scriptsToRemove = documentClone.querySelectorAll('script, style, noscript');
            console.log(`🗑️ Removing ${scriptsToRemove.length} script/style/noscript elements...`);
            scriptsToRemove.forEach(element => {
                element.parentNode?.removeChild(element);
            });

            console.log('✅ Document clone cleaned, creating Readability instance...');
            const readability = new window.Readability(documentClone, {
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

            console.log('🎯 Readability instance created, calling parse()...');
            article = readability.parse();

            console.log('📄 Readability result:', {
                success: !!article,
                hasTitle: !!(article?.title),
                hasContent: !!(article?.content),
                contentLength: article?.content?.length || 0,
                byline: article?.byline,
                excerptLength: article?.excerpt?.length || 0
            });

            if (article && article.content && article.content.trim().length > 0) {
                console.log('✅ Content extraction successful');
                console.log('📝 Content preview:', article.content.substring(0, 200) + '...');
            } else {
                console.warn('⚠️ Readability returned empty or invalid result');
                console.log('🔍 Article details:', article);
            }
        }

        // Return result to popup
        const result = {
            dom: domData.dom,
            selection: domData.selection,
            readability: article && article.content && article.content.trim().length > 0 ? {
                title: article.title || document.title,
                content: article.content,
                byline: article.byline || null,
                excerpt: article.excerpt || null
            } : null
        };

        // Detailed logging for debugging
        console.log('📤 Returning result to popup:', {
            hasDom: !!result.dom,
            hasReadability: !!result.readability,
            readabilityContentLength: result.readability?.content?.length || 0,
            readabilityTextLength: result.readability?.textContent?.length || 0,
            readabilityTitle: result.readability?.title || 'N/A',
            domLength: result.dom?.length || 0
        });
        
        // Log content preview for debugging
        if (result.readability?.content) {
            const preview = result.readability.content.substring(0, 500);
            console.log('📝 Content preview (first 500 chars):', preview);
            console.log('📊 Content statistics:', {
                totalLength: result.readability.content.length,
                textLength: (result.readability.content.replace(/<[^>]+>/g, '').trim().length),
                imageCount: (result.readability.content.match(/<img/gi) || []).length,
                paragraphCount: (result.readability.content.match(/<p/gi) || []).length
            });
        }

        return result;

    } catch (error) {
        console.error('❌ Content extraction failed at step:', error.message);
        console.error('📋 Error details:', {
            name: error.name,
            message: error.message,
            stack: error.stack
        });

        // Return fallback result
        console.log('🔄 Returning fallback result...');
        return {
            dom: getHTMLOfDocument(),
            selection: getHTMLOfSelection(),
            readability: null
        };
    }
}

// Content script initialization
console.log('🚀 Content script loaded and ready');
console.log('📋 Content script URL:', window.location.href);
console.log('🔧 Available APIs:', {
    chrome: typeof chrome !== 'undefined',
    browser: typeof browser !== 'undefined',
    runtime: typeof (chrome || browser)?.runtime !== 'undefined'
});

// Export functions for potential debugging
window.debugContentScript = {
    injectReadability,
    extractContentForPopup,
    getHTMLOfDocument,
    getHTMLOfSelection,
    getSelectionAndDom,
    extractKickstarterStoryDirectly,
    isKickstarterCampaignPage
};

function getHTMLOfDocument() {
    // make sure a title tag exists so that pageTitle is not empty and
    // a filename can be genarated.
    if (document.head.getElementsByTagName('title').length == 0) {
        let titleEl = document.createElement('title');
        // prepate a good default text (the text displayed in the window title)
        titleEl.innerText = document.title;
        document.head.append(titleEl);
    }

    // if the document doesn't have a "base" element make one
    // this allows the DOM parser in future steps to fix relative uris

    let baseEls = document.head.getElementsByTagName('base');
    let baseEl;

    if (baseEls.length > 0) {
        baseEl = baseEls[0];
    } else {
        baseEl = document.createElement('base');
        document.head.append(baseEl);
    }

    // make sure the 'base' element always has a good 'href`
    // attribute so that the DOMParser generates usable
    // baseURI and documentURI properties when used in the
    // background context.

    let href = baseEl.getAttribute('href');

    if (!href || !href.startsWith(window.location.origin)) {
        baseEl.setAttribute('href', window.location.href);
    }

    // IMPORTANT: Do not mutate the live DOM structure here.
    // Hidden-element pruning in page context caused loss of visible content on some sites
    // (e.g., wrappers detected as hidden while containing meaningful children).
    // We rely on the service worker's sanitization instead.
    // cleanHiddenElements(document.body);

    // get the content of the page as a string
    return document.documentElement.outerHTML;
}

// Configuration constants for hidden element cleaning
const CONTENT_CLEANING_CONFIG = {
    // Minimum text length to consider an element as having significant content
    SIGNIFICANT_CONTENT_THRESHOLD: 50,
    // Maximum preview length for logging hidden content
    CONTENT_PREVIEW_LENGTH: 100
};

const KICKSTARTER_WAIT_CONFIG = {
    SELECTORS: [
        '[data-test-id="story"]',
        '#project-description',
        '[data-test-id="content"]',
        '.NS_projects__descriptionSection'
    ],
    MIN_TEXT_LENGTH: 400,
    MIN_ELEMENT_COUNT: 5,
    TIMEOUT_MS: 8000,
    POLL_INTERVAL_MS: 150
};

/**
 * Clean hidden elements from the DOM while preserving content-rich elements
 * This function intelligently removes truly hidden elements but keeps elements 
 * that contain significant content, even if they appear hidden
 * @param {HTMLElement} root - The root element to clean
 * @returns {HTMLElement} The cleaned root element
 */
function cleanHiddenElements(root) {
    const nodeIterator = createElementIterator(root);
    const removedCount = removeHiddenElements(nodeIterator);
    
    console.log(`🧹 Removed ${removedCount} truly hidden elements while preserving content`);
    return root;
}

/**
 * Create node iterator for filtering elements based on visibility and content importance
 * @param {HTMLElement} root - Root element to iterate through
 * @returns {NodeIterator} Configured node iterator
 */
function createElementIterator(root) {
    return document.createNodeIterator(root, NodeFilter.SHOW_ELEMENT, function(node) {
        return shouldRemoveElement(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    });
}

/**
 * Determine if an element should be removed based on multiple criteria
 * @param {HTMLElement} node - Element to evaluate
 * @returns {boolean} True if element should be removed
 */
function shouldRemoveElement(node) {
    const nodeName = node.nodeName.toLowerCase();
    
    // Never remove script, style, noscript (handled elsewhere)
    if (isSystemElement(nodeName)) {
        return false;
    }
    
    // Don't remove elements with article context
    if (hasArticleContext(node)) {
        console.log(`🛡️ Preserving potentially important element: ${nodeName}.${node.className}`);
        return false;
    }
    
    // Only consider truly hidden elements
    return isElementHiddenAndRemovable(node);
}

/**
 * Check if element is a system element that should never be removed via this method
 * @param {string} nodeName - Lowercase node name
 * @returns {boolean} True if element is a system element
 */
function isSystemElement(nodeName) {
    const systemElements = ["script", "style", "noscript"];
    return systemElements.includes(nodeName);
}

/**
 * Check if element or its parent has article-related context
 * @param {HTMLElement} node - Element to check
 * @returns {boolean} True if element has article context
 */
function hasArticleContext(node) {
    const articleSelectors = [
        'article', 'main', 'section', 'content', 'post', 'entry',
        'article-content', 'post-content', 'entry-content', 'content-container'
    ];
    
    return articleSelectors.some(selector => {
        return elementMatchesSelector(node, selector) || 
               (node.parentElement && elementMatchesSelector(node.parentElement, selector));
    });
}

/**
 * Check if element matches a given selector in class or id
 * @param {HTMLElement} element - Element to check
 * @param {string} selector - Selector to match against
 * @returns {boolean} True if element matches selector
 */
function elementMatchesSelector(element, selector) {
    const className = (element.className || '').toString().toLowerCase();
    const elementId = (element.id || '').toString().toLowerCase();
    
    return className.includes(selector) || elementId.includes(selector);
}

/**
 * Check if element is hidden and can be safely removed
 * @param {HTMLElement} node - Element to check
 * @returns {boolean} True if element is hidden and removable
 */
function isElementHiddenAndRemovable(node) {
    // Only consider elements not in the normal document flow
    if (node.offsetParent !== null) {
        return false;
    }
    
    const computedStyle = window.getComputedStyle(node, null);
    const isHidden = computedStyle.getPropertyValue("visibility") === "hidden" || 
                    computedStyle.getPropertyValue("display") === "none";
    
    if (!isHidden) {
        return false;
    }
    
    // Don't remove if element has significant text content
    if (node.textContent.trim().length > CONTENT_CLEANING_CONFIG.SIGNIFICANT_CONTENT_THRESHOLD) {
        console.log(`⚠️ Hidden element has content, keeping: ${node.textContent.substring(0, CONTENT_CLEANING_CONFIG.CONTENT_PREVIEW_LENGTH)}...`);
        return false;
    }
    
    return true;
}

/**
 * Remove elements identified by the node iterator
 * @param {NodeIterator} nodeIterator - Iterator containing elements to remove
 * @returns {number} Number of elements removed
 */
function removeHiddenElements(nodeIterator) {
    let removedCount = 0;
    let node;
    let iterationCount = 0;
    
    while ((node = nodeIterator.nextNode()) && ++iterationCount) {
        if (node.parentNode instanceof HTMLElement) {
            removedCount++;
            node.parentNode.removeChild(node);
        }
    }
    
    return removedCount;
}

// code taken from here: https://stackoverflow.com/a/5084044/304786
function getHTMLOfSelection() {
    var range;
    if (document.selection && document.selection.createRange) {
        range = document.selection.createRange();
        return range.htmlText;
    } else if (window.getSelection) {
        var selection = window.getSelection();
        if (selection.rangeCount > 0) {
            let content = '';
            for (let i = 0; i < selection.rangeCount; i++) {
                range = selection.getRangeAt(0);
                var clonedSelection = range.cloneContents();
                var div = document.createElement('div');
                div.appendChild(clonedSelection);
                content += div.innerHTML;
            }
            return content;
        } else {
            return '';
        }
    } else {
        return '';
    }
}

function getSelectionAndDom() {
    return {
        selection: getHTMLOfSelection(),
        dom: getHTMLOfDocument()
    }
}

function isKickstarterCampaignPage() {
    const host = window.location.hostname || '';
    const path = window.location.pathname || '';
    if (!host || !path) {
        return false;
    }

    const normalizedHost = host.toLowerCase();
    return (normalizedHost.endsWith('kickstarter.com') || normalizedHost.endsWith('kickstarter.test')) &&
        /^\/projects\//.test(path) && path.includes('/description');
}

function extractKickstarterStoryDirectly() {
    console.log('🎯 Attempting direct Kickstarter story extraction...');
    
    try {
        // Diagnostic: Log all potential story elements
        console.log('🔍 DIAGNOSTIC: Scanning page for story elements...');
        const diagnosticResults = [];
        
        // Expanded selectors - prioritize main story content areas
        const storySelectors = [
            '[data-test-id="story"]',
            '#project-description',
            '[data-test-id="content"]',
            '.NS_projects__descriptionSection',
            '[class*="Story"]',
            '[class*="story"]',
            '[id*="story"]',
            '[id*="Story"]',
            'section[aria-labelledby*="story"]',
            'section[aria-labelledby*="Story"]'
        ];
        
        // Try to find the story content element using various selectors
        let storyElement = null;
        let bestElement = null;
        let bestTextLength = 0;
        
        // Find all candidate elements and pick the one with most content
        for (const selector of storySelectors) {
            const elements = document.querySelectorAll(selector);
            elements.forEach(el => {
                const textLength = (el.textContent || '').trim().length;
                const htmlLength = (el.innerHTML || '').length;
                // Exclude sidebars, navigation, rewards sections
                const isSidebar = el.closest('[class*="sidebar"]') || 
                                 el.closest('[class*="Sidebar"]') ||
                                 el.closest('[data-test-id*="rewards"]') ||
                                 el.closest('[data-test-id*="pledge"]') ||
                                 el.closest('[class*="backing"]');
                
                const preview = el.textContent?.substring(0, 100).replace(/\s+/g, ' ') || '';
                
                diagnosticResults.push({
                    selector: selector,
                    found: true,
                    tagName: el.tagName,
                    className: el.className,
                    id: el.id,
                    textLength: textLength,
                    htmlLength: htmlLength,
                    isSidebar: !!isSidebar,
                    preview: preview,
                    element: el
                });
                
                if (!isSidebar && textLength > bestTextLength && textLength > 500) {
                    bestElement = el;
                    bestTextLength = textLength;
                    console.log(`📊 Found candidate with ${textLength} chars using selector: ${selector}`);
                }
            });
        }
        
        // Log diagnostic results
        console.log('📋 DIAGNOSTIC RESULTS - All found elements:', diagnosticResults);
        console.log('📊 Best element found:', bestElement ? {
            tagName: bestElement.tagName,
            className: bestElement.className,
            id: bestElement.id,
            textLength: bestTextLength,
            preview: bestElement.textContent?.substring(0, 200).replace(/\s+/g, ' ')
        } : 'None');
        
        storyElement = bestElement;
        
        // If still no good element, try to find main content area
        if (!storyElement) {
            // Look for main content sections, excluding common non-content areas
            const mainContent = document.querySelector('main, [role="main"], article');
            if (mainContent) {
                // Find the largest text-containing child that's not a sidebar/rewards section
                const contentCandidates = Array.from(mainContent.querySelectorAll('section, div[class*="content"], div[class*="Content"]'));
                contentCandidates.forEach(el => {
                    const textLength = (el.textContent || '').trim().length;
                    const isSidebar = el.closest('[class*="sidebar"]') || 
                                   el.closest('[class*="Sidebar"]') ||
                                   el.closest('[data-test-id*="rewards"]') ||
                                   el.querySelector('[class*="reward"]') ||
                                   el.querySelector('[class*="pledge"]');
                    
                    if (!isSidebar && textLength > bestTextLength && textLength > 1000) {
                        bestElement = el;
                        bestTextLength = textLength;
                    }
                });
                
                if (bestElement) {
                    storyElement = bestElement;
                } else if (mainContent.textContent.trim().length > 1000) {
                    // Use main content as fallback if it has substantial content
                    storyElement = mainContent;
                }
            }
        }
        
        if (!storyElement) {
            console.warn('⚠️ No suitable story element found');
            return null;
        }
        
        console.log(`✅ Selected story element with ${bestTextLength} characters`);
        
        // Extract title from various sources
        let title = document.title || 'Untitled';
        
        // Try to find a better title from page elements (avoid titles in sidebar)
        const titleCandidates = document.querySelectorAll('h1, [data-test-id="project-name"], .project-title, h1[class*="project"]');
        for (const titleEl of titleCandidates) {
            const isInSidebar = titleEl.closest('[class*="sidebar"]') || 
                              titleEl.closest('[data-test-id*="rewards"]');
            if (!isInSidebar) {
                const titleText = titleEl.textContent?.trim();
                if (titleText && titleText.length > 0 && titleText.length < 200) {
                    title = titleText;
                    break;
                }
            }
        }
        
        // Get the HTML content of the story element
        const contentHtml = storyElement.innerHTML || storyElement.outerHTML || '';
        const textContent = storyElement.textContent || '';
        
        // Validate content length - story should be substantial
        if (textContent.trim().length < 500) {
            console.warn(`⚠️ Extracted content too short (${textContent.trim().length} chars), may be incorrect`);
            return null;
        }
        
        // Extract meta information for excerpt
        const excerpt = textContent.substring(0, 200).trim() + '...';
        
        // Extract author/byline if available
        const bylineElement = document.querySelector('[data-test-id="creator-name"], .creator-name');
        const byline = bylineElement?.textContent?.trim() || '';
        
        console.log('📊 Direct extraction result:', {
            hasContent: contentHtml.length > 0,
            contentLength: contentHtml.length,
            textLength: textContent.length,
            title: title,
            hasByline: !!byline,
            elementTag: storyElement.tagName,
            elementClass: storyElement.className
        });
        
        if (contentHtml.trim().length === 0) {
            console.warn('⚠️ Extracted content is empty');
            return null;
        }
        
        return {
            title: title,
            content: contentHtml,
            textContent: textContent.trim(),
            excerpt: excerpt,
            byline: byline,
            dir: '',
            siteName: 'Kickstarter',
            lang: document.documentElement.getAttribute('lang') || 'en',
            baseURI: window.location.href
        };
        
    } catch (error) {
        console.error('❌ Direct extraction failed:', error);
        return null;
    }
}

async function waitForKickstarterStoryContent() {
    const evaluateContent = () => {
        for (const selector of KICKSTARTER_WAIT_CONFIG.SELECTORS) {
            const node = document.querySelector(selector);
            if (!node) {
                continue;
            }

            const textLength = (node.textContent || '').trim().length;
            const elementCount = node.querySelectorAll('p, h1, h2, h3, img, figure, section, article').length;

            if (textLength >= KICKSTARTER_WAIT_CONFIG.MIN_TEXT_LENGTH || elementCount >= KICKSTARTER_WAIT_CONFIG.MIN_ELEMENT_COUNT) {
                return true;
            }
        }
        return false;
    };

    if (evaluateContent()) {
        return;
    }

    const deadline = Date.now() + KICKSTARTER_WAIT_CONFIG.TIMEOUT_MS;

    await new Promise(resolve => {
        const observer = new MutationObserver(() => {
            if (evaluateContent()) {
                observer.disconnect();
                resolve();
            }
        });

        observer.observe(document.documentElement, {
            childList: true,
            subtree: true
        });

        const intervalId = window.setInterval(() => {
            if (evaluateContent() || Date.now() >= deadline) {
                window.clearInterval(intervalId);
                observer.disconnect();
                resolve();
            }
        }, KICKSTARTER_WAIT_CONFIG.POLL_INTERVAL_MS);

        window.setTimeout(() => {
            window.clearInterval(intervalId);
            observer.disconnect();
            resolve();
        }, KICKSTARTER_WAIT_CONFIG.TIMEOUT_MS);
    });
}

async function fetchKickstarterStoryContent(fallbackTitle = 'Untitled') {
    try {
        const baseUrl = `${window.location.origin}${window.location.pathname}`;
        const candidateUrls = [
            `${baseUrl}?format=html`,
            `${baseUrl}?ref=project_timeline&format=html`,
            `${baseUrl}?format=json`
        ];

        let responseText = null;
        for (const url of candidateUrls) {
            try {
                console.log('🌐 Fetching Kickstarter story via', url);
                const response = await fetch(url, {
                    credentials: 'same-origin',
                    headers: {
                        'Accept': 'text/html,application/xhtml+xml,application/json'
                    }
                });

                if (response.ok) {
                    responseText = await response.text();
                    if (responseText && responseText.trim().length > 0) {
                        break;
                    }
                } else {
                    console.warn('⚠️ Kickstarter story fetch failed with status', response.status);
                }
            } catch (fetchError) {
                console.warn('⚠️ Kickstarter story fetch attempt failed:', fetchError);
            }
        }

        if (!responseText || responseText.trim().length === 0) {
            console.warn('⚠️ Kickstarter fallback fetch returned empty response');
            return null;
        }

        const article = buildArticleFromKickstarterResponse(responseText, fallbackTitle);
        if (article && article.content && article.content.trim().length > 0) {
            return article;
        }

        return null;
    } catch (error) {
        console.error('❌ Kickstarter fallback fetch failed:', error);
        return null;
    }
}

function buildArticleFromKickstarterResponse(responseText, fallbackTitle) {
    if (!responseText || responseText.trim().length === 0) {
        return null;
    }

    const trimmed = responseText.trim();

    // Detect JSON payload (likely includes project story HTML)
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try {
            const parsed = JSON.parse(trimmed);
            const storyHtml = parsed?.data?.projectStory?.story || parsed?.project_story || parsed?.story || '';
            if (storyHtml && storyHtml.trim().length > 0) {
                return buildArticleFromHtmlString(storyHtml, fallbackTitle);
            }
        } catch (jsonError) {
            console.warn('⚠️ Kickstarter JSON parse failed, falling back to HTML parsing:', jsonError);
        }
    }

    return buildArticleFromHtmlString(trimmed, fallbackTitle);
}

function buildArticleFromHtmlString(htmlString, fallbackTitle) {
    if (!htmlString || htmlString.trim().length === 0) {
        return null;
    }

    try {
        const parser = new DOMParser();
        const doc = parser.parseFromString(htmlString, 'text/html');

        if (doc.getElementsByTagName('parsererror').length > 0) {
            console.warn('⚠️ Kickstarter HTML parsing encountered errors, returning raw content');
            return {
                title: fallbackTitle,
                content: `<article>${htmlString}</article>`,
                textContent: htmlString.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
                excerpt: '',
                byline: '',
                baseURI: window.location.href
            };
        }

        const storyRoot = doc.querySelector('[data-test-id="story"]') ||
            doc.querySelector('#project-description') ||
            doc.querySelector('[data-test-id="content"]') ||
            doc.body;

        if (!storyRoot) {
            console.warn('⚠️ Kickstarter HTML parsed but story root missing');
            return null;
        }

        const contentHtml = storyRoot.innerHTML || storyRoot.outerHTML || htmlString;
        const textContent = storyRoot.textContent || '';
        const title = doc.title && doc.title.trim().length > 0 ? doc.title.trim() : fallbackTitle;

        return {
            title,
            content: contentHtml,
            textContent: textContent.replace(/\s+/g, ' ').trim(),
            excerpt: textContent.substring(0, 200).trim(),
            byline: '',
            baseURI: window.location.href
        };
    } catch (error) {
        console.error('❌ Failed to build article from Kickstarter HTML:', error);
        return null;
    }
}

// This function must be called in a visible page, such as a browserAction popup
// or a content script. Calling it in a background page has no effect!
function copyToClipboard(text) {
    navigator.clipboard.writeText(text);
}

function downloadMarkdown(filename, text) {
    let datauri = `data:text/markdown;base64,${text}`;
    var link = document.createElement('a');
    link.download = filename;
    link.href = datauri;
    link.click();
}

function downloadImage(filename, url) {

    /* Link with a download attribute? CORS says no.
    var link = document.createElement('a');
    link.download = filename.substring(0, filename.lastIndexOf('.'));
    link.href = url;
    console.log(link);
    link.click();
    */

    /* Try via xhr? Blocked by CORS.
    var xhr = new XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.responseType = 'blob';
    xhr.onload = () => {
        console.log('onload!')
        var file = new Blob([xhr.response], {type: 'application/octet-stream'});
        var link = document.createElement('a');
        link.download = filename;//.substring(0, filename.lastIndexOf('.'));
        link.href = window.URL.createObjectURL(file);
        console.log(link);
        link.click();
    }
    xhr.send();
    */

    /* draw on canvas? Inscure operation
    let img = new Image();
    img.src = url;
    img.onload = () => {
        let canvas = document.createElement("canvas");
        let ctx = canvas.getContext("2d");
        canvas.width = img.width;
        canvas.height = img.height;
        ctx.drawImage(img, 0, 0);

        var link = document.createElement('a');
        const ext = filename.substring(filename.lastIndexOf('.'));
        link.download = filename;
        link.href = canvas.toDataURL(`image/png`);
        console.log(link);
        link.click();
    }
    */
}

(function loadPageContextScript(){
    var s = document.createElement('script');
    s.src = browser.runtime.getURL('contentScript/pageContext.js');
    (document.head||document.documentElement).appendChild(s);
})()
