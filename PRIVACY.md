# Privacy Policy

MarkDownload runs on your computer. Clipping a page does not send that page to the extension author.

The extension reads a page only after you invoke it (toolbar icon, keyboard command, or context menu). It converts that page to Markdown locally and, if you ask it to, saves a file in your download folder or writes text to the clipboard. It does not include analytics, remote code, or an account system.

## Permissions

These match `src/manifest.json` for the Chrome MV3 build.

| Permission | Why it is requested | What leaves the machine |
|---|---|---|
| `activeTab` | Read the tab you just invoked the extension on. | Nothing is uploaded. |
| `scripting` | Inject `contentScript/capture.js` into that tab so the extension can read the DOM you asked to clip, including frames on the page. | Nothing is uploaded. |
| `host_permissions`: `<all_urls>` | The clip can be any http(s) page you open. The host permission lets the injected script and the offscreen converter resolve links and images on that page. The extension does not crawl other sites in the background and does not collect browsing history. | Nothing is uploaded. |
| `downloads` | Save the Markdown file, and images when you turn image download on, through the browser download manager. | Files stay in the download folder you chose. |
| `storage` | Save options with `chrome.storage.sync`. | Not sent to the extension author. If you are signed into the browser, the browser vendor may sync those settings with your other browsers as part of its own sync. Page content is not stored there. |
| `contextMenus` | Create the MarkDownload menu items. Creating a menu does not read the page. This build does not yet handle menu clicks in the production service worker, so a click does not start a clip by itself. | Nothing is uploaded. |
| `clipboardWrite` | Reserved for copy-to-clipboard commands. The extension cannot read the clipboard with this permission. The production popup and service worker in this build do not write the clipboard. | Nothing is uploaded. |
| `offscreen` | Run Readability and Turndown in a hidden document, because the service worker has no DOM. Also create blob URLs for downloads that are too large for a `data:` URL. | The offscreen document does not contact a server. |

## What is not collected

- Page URL, title, HTML, Markdown, images, and selected text stay in the browser process unless you download them or copy them yourself.
- There is no extension server, no telemetry endpoint, and no third-party crash reporter in this package.
- Libraries bundled in the extension (Readability, Turndown, the browser polyfill) run locally. They are not loaded from a CDN at runtime.

## Changes

If a future version needs a new permission or starts sending data off the machine, this page will be updated in the same commit as that change.
