# 登录态文档图片流留在正文

ID: BUG-20261204-session-image-stream
状态: Fixed
模块: contentScript
首次发现: 用户剪藏；锁定用例 e2e/flows/document.js#E2E-DOC-36
报告人: 本次修复会话
创建时间: 2026-12-04

## 摘要
默认不下载图片时，blob 图会收成文件，路径含 `/space/api/box/stream/download/` 的正文图仍以 https 链接留在 Markdown。该地址离开登录页即失效，文件夹里的图比正文里的图少。

## 复现步骤
1. 正文里一部分图片是 blob，另一部分 `img` 的当前地址匹配 `/space/api/box/stream/download/`。
2. `downloadImages` 保持默认 `false`。
3. 剪藏为 Markdown。

## 期望结果
该路径不出现在 Markdown。对应图片是下载目录里的文件。旁边的普通网络图仍是 http 链接。

## 实际结果
修复前，blob 图落成 `image_<时间>_<序号>.png`。图片流地址原样留在正文。同一篇连续两次下载，已落盘的那一组文件字节相同。

## 影响范围
- 受影响路径/文件：`src/contentScript/capture.js`、`src/background/offscreen.js`、`src/background/production-service-worker.js`
- 相关功能/用户场景：飞书、Lark 文档中，src 仍是文档图片流、尚未换成 blob 的正文图

## 证据
- 一次剪藏结果：Markdown 有 7 处图片引用，5 个是本地文件，2 个 URL 的路径为 `/space/api/box/stream/download/v2/cover/`。再下载一次，这 5 个文件的字节长度相同。
- 带登录态请求该封面地址，返回 `200`、`image/png`。
- 用户重载扩展后确认该页已按预期落盘。这只覆盖该页。
- 代码：`capture.js` 只预取 `currentSrc` 或 `src` 上的该路径；序列化时用 data URL 替换 `src`，并去掉其他属性上的同路径地址，再标 `data-md-session="1"`。`offscreen.js` 见到该标记就外置，即使 data URL 短于 2048。service worker 只接受 https，且主机为 `feishu.cn`、`larksuite.com`、`larkoffice.com` 或其子域。
- 提交：`6790f1f`、`482dd63`。

## 修复说明
- 在捕获阶段把这条图片流收成 data URL，沿用「离开页面就失效的图要落成文件」这条既有规则。
- 不打开默认下载。普通网络地址仍走 `pickImageSrc`，保留 http 链接。
- 隐藏、未超过 96px、非 `image/*`、小于 32 字节或大于 15MB 的响应不替换，原 URL 会留下。

## 关闭条件
- `E2E-DOC-36`：该路径不在正文，说明文字还在，恰好两个本地文件，同页的 `/img/real.png` 仍是链接。
- `E2E-DOC-16`：可用网络地址不被换成 data URL。

## 残余
这些不是本条已关闭症状的反例，也不是新的项目规则。

- `E2E-DOC-36` 使用 `http://127.0.0.1`。页面 fetch 已经成功，service worker 回退在这条用例里走不到。
- 预取失败时正文仍会留下原 URL。`REQ-CONV-017` 的验收写的是正文不得出现该路径；失败路径没有单独断言。
- 节点上若还留着一条不匹配该正则的 https 属性，`pickImageSrc` 仍优先它。本次正文里被留下的是图片流地址本身，序列化已经替换了 `src`。
- `E2E-DOC-25` 与 `E2E-DOC-36` 共用 `REQ-CONV-017`。DOC-25 只要求超大 blob 不把 `blob:` 和位图写进正文，不要求它落成文件。

## 假设
- 复制到另一篇时有时 7 张都落盘：可能是当时这些图已经变成 blob，或尺寸、可见性刚好跨过闸门。没有重复试验，不能当成另一个根因。
- 页面 fetch 失败再走 service worker，是为跨源 CORS 准备的。用户确认的那一页没有网络记录，不能证明走的是哪一条。

## 关联
- 用例：`E2E-DOC-36`、`E2E-DOC-16`；对照 `E2E-DOC-25`
- 提交：`6790f1f`、`482dd63`（已在 `main`）
- 不在本条范围内：其他需要登录态的 CDN、虚拟列表里尚未解码的图、超过 4096 的 blob
