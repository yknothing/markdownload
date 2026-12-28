# Bug 汇总索引

| ID | 标题 | 状态 | 模块 | 首见用例 | 文档 |
|---|---|---|---|---|---|
| BUG-20250904-textreplace-logic-errors | textReplace函数核心逻辑错误 | Fixed | background | textReplace-bugfix.test.js | [链接](2025/BUG-20250904-textreplace-logic-errors.md) |
| BUG-20250904-filename-traversal-security | 文件名路径遍历安全漏洞 | Fixed | background | edge-cases.test.js | [链接](2025/BUG-20250904-filename-traversal-security.md) |
| BUG-20250904-browser-api-constructor-errors | 浏览器API适配器构造函数错误 | Fixed | background/api | browser-api-adapters.test.js | [链接](2025/BUG-20250904-browser-api-constructor-errors.md) |
| BUG-20261204-session-image-stream | 登录态文档图片流在默认设置下留在正文 | Fixed | contentScript | E2E-DOC-36 | [链接](2026/BUG-20261204-session-image-stream.md) |
| BUG-20261228-wechat-gfm-table-rows | 公众号表格被拆成多行管道文本 | Fixed | background | E2E-ART-17 | [链接](2026/BUG-20261228-wechat-gfm-table-rows.md) |

维护说明：
- 新增缺陷时，请追加一行并链接到 `docs/TDD/buglog/YYYY/BUG-YYYYMMDD-<slug>.md`
- 缺陷关闭后，更新状态与关联 PR 链接
