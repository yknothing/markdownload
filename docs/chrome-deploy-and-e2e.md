# Chrome 部署与 E2E 验收

根目录的 `npm run build` / `npm run deploy:chrome` 把 MarkDownload 打成可加载的 Chrome 扩展。发布门禁用 `npm run e2e:req`（与 `npm run e2e:all` 是同一条命令），在真实 Chrome 里按 `specs/requirements.json` 验收，不是 jsdom mock。

## 一条命令

```bash
npm run accept:chrome
```

= 打包 + 自动装载校验（`deploy-chrome.js`）+ 真实浏览器 E2E（`e2e-chrome.js`）。

首次使用先装一次测试用浏览器（见下面「浏览器」一节）：

```bash
npm run install:browser
```

## 分开用

### 部署

```bash
npm run deploy:chrome          # 打包 + 自动装载校验（无头）
npm run deploy:chrome:only     # 只打包，不启动浏览器
npm run deploy:chrome:headed   # 有界面启动并保持打开
```

1. 预检 `src/manifest.json` 是否合法、manifest 引用的入口文件是否都在，并核对 package、lockfile、manifest、`service-worker-config.js` 版本一致；
2. 按运行时白名单复制到 `dist/chrome/`（不含旧 Service Worker、实验 popup、单测模块和 Markdown），再压成 `dist/markdownload-chrome-<version>.zip`；
3. 用 Chrome for Testing + 独立 profile `dist/.chrome-profile` 装进去，校验 Service Worker 注册、`__MD_SW_ROLE === 'production'`、options 页能打开，输出扩展 ID 到 `dist/deploy-report.json`。

在自己日常 Chrome 里长期用：`chrome://extensions` → 打开「开发者模式」→「加载已解压的扩展程序」→ 选 `dist/chrome`。

### E2E 验收

```bash
npm run e2e:chrome           # 无头
npm run e2e:chrome:headed    # 有界面
```

流程：

1. 起本地测试站，提供一篇带标题 / 段落 / 代码块 / 表格 / 列表 / 引用 / 链接 / 行内代码的文章；
2. 装载扩展，校验 Service Worker 与运行时角色；
3. 打开文章页；
4. 显式用后台标签页打开 popup 文档（不把这次打开记成图标点击；图标路径见下面的 `E2E-ENTRY-01`）；
5. 等 popup 自动完成转换，校验预览 Markdown 的九项结构；
6. 点「下载文件」，用 `chrome.downloads.search()` 取真实落盘路径，读文件比对内容、文件名、非空；
7. 打开 options 页，校验能渲染设置项、无未捕获异常；
8. 检查 popup console 错误与页面异常。

产物：

- `reports/e2e-chrome-latest.md`：Markdown 验收报告（每项 ✅/❌ + 说明）
- `reports/e2e-chrome-latest.json`：机器可读结果
- `reports/e2e-downloaded-<时间戳>.md`：真实下载到的 Markdown 文件
- `reports/e2e-screenshots/*.png`：popup / options 截图

退出码：全过 `0`，有失败项 `1`，超时 `2`。

## 浏览器：为什么不用本机 Chrome

**Chrome 137 起，正式版 Chrome 会忽略 `--load-extension`**（安全策略）。用 `channel: 'chrome'` 启动出来的浏览器里看不到扩展，Service Worker 也不会注册——2026-10-21 实测：命令行里 `--load-extension` 确实传进去了，`chrome://extensions` 依然是空的。

所以默认用 **Chrome for Testing**（Google 官方为自动化保留的构建，`--load-extension` 正常工作）：

```bash
npm run install:browser
```

脚本的解析顺序（`scripts/lib/chrome-runner.js`）：

1. 环境变量 `MD_E2E_CHROME`（Chrome for Testing 可执行文件）
2. `npm run install:browser` 装好的 Chrome for Testing
3. Playwright 自带 Chromium（如果执行过 `npx playwright install chromium`）
4. 兜底：本机正式版 Chrome（会打印警告，扩展大概率加载不上）

下载源默认走 `cdn.npmmirror.com`（比 Google 直连快一个数量级），失败再回退 `storage.googleapis.com`。

## 两个测试环境的坑（已固化在代码里）

**1. 别用 CDP 的 `Browser.setDownloadBehavior` 指定下载目录**
它会让 Chrome 丢掉扩展传给 `chrome.downloads.download` 的 `filename`，落盘统一变成 `download.md`。正确做法是写 profile 的 `Preferences`（`download.default_directory`），再把 Playwright 的下载劫持设回 `behavior: 'default'`。`chrome-runner.js` 已经这么做了，调用方只要传 `downloadDir`。

**2. `chrome.downloads.search({})` 返回的是 profile 里的历史记录**
E2E 复用 profile，历史下载会混进来。验收脚本先取 baseline id，只认点击之后新增的那条。

## 调试开关

```bash
MD_E2E_DEBUG=1 npm run e2e:chrome          # 把 Service Worker 的 console 打出来
MD_E2E_EXT_DIR=/path/to/other-ext npm run e2e:chrome   # 指定另一份扩展目录（做负向对照用）
```

**第三个坑：profile 会缓存扩展的权限集合。**
`manifest.json` 新增权限（例如 `offscreen`）后，复用旧 profile 启动时新权限不生效，扩展会静默走旧代码路径——表现为「改了没效果」。所以 `deploy-chrome.js` 每次部署前会清掉 `dist/.chrome-profile`，`e2e-chrome.js` 每次用全新的临时 profile。手工加载时选 `dist/chrome`：改完 `manifest.json` 必须在 `chrome://extensions` 点一次「重新加载」。

## 依赖

- `playwright`（devDependency）
- Chrome for Testing（`npm run install:browser`）

npm 缓存目录报权限错时（`sudo chown ... caches/npm`），用独立缓存装：

```bash
npm install --save-dev playwright --cache /tmp/md-npm-cache
```

---

## 文档型页面抓取（飞书/语雀/Notion）与对抗性验收

新闻文章页是一条路径，文档站是另一条，坏法完全不同：内容不是被 Readability 丢掉，
而是**抓取那一刻压根没挂进 DOM**——文档编辑器只渲染视口附近的块，其余用占位层撑高度。
2026-10-21 在飞书 wiki 实测只抓到 244 字符，就是当时那一屏。

### 三套真实浏览器验收

| 命令 | 覆盖 |
|---|---|
| `npm run e2e:req` / `npm run e2e:all` | 发布门禁。按 `specs/requirements.json` 跑 `e2e/run.js`：文章、文档、多图、跨源 iframe、选项、韧性、Popup 版本与 manifest 同步 |
| `npm run e2e:chrome` | 补充探针：文章页转换和落盘。popup 用后台标签页打开，不代替 `E2E-ENTRY-01` |
| `npm run e2e:docs` | 补充探针：虚拟滚动文档。`--negative` 必须失败 |
| `npm run e2e:adversarial` | 补充探针：下面的对抗性 fixture。`--negative` 必须失败 |

`E2E-ENTRY-01` 只接受真实 action popup。没有前台窗口时，运行器把这条记为环境限制并写进 `reports/`，不会改开后台标签页再算通过。其余回归用例仍必须通过。Popup 版本断言读的是已加载扩展的 `manifest.version`，不把版本号写死在用例里。

每个 `--negative` 变体把抓取降级成修复前的静态 `outerHTML`，**必须失败**，
否则说明测试没测到东西。当前负向对照结果：文档截断 23/26 项失败（虚拟滚动与 Shadow DOM 两类缺陷复现）。

### 对抗性 fixture 各自瞄准的失效方式

| fixture | 打的什么 |
|---|---|
| A 检测器失效的虚拟滚动 | 占位层是滚动容器的兄弟子节点、子块全相对定位——「绝对定位」和「子高总和远小于 scrollHeight」两条启发式同时失效 |
| B 重复内容 | 三个一模一样的段落 + 两行一模一样的表格行，打「按文本指纹全局去重会误删合法重复」 |
| C Shadow DOM | 内容挂 shadow root 里，且宿主带不会渲染的 light DOM 子节点，打「序列化把 light DOM 也带出来导致重复」 |
| D 嵌套列表 | 顶层只有 2 个孩子，打「querySelectorAll(p,li,...) 兜底把嵌套元素拆出重复文本」 |
| E 长文档 | 400 块，打「滚动步进的时间预算」 |
| F 视图还原 | 布局稳定的虚拟滚动，打「滚动不还原，用户视角被跳走」 |
| G 毒字符标题 | 标题含 U+200B / U+FEFF / `|`，打「chrome.downloads 报 Invalid filename」 |

### 抓取器的三条设计约束（都是被 fixture 打出来的）

1. **不靠启发式猜「是不是虚拟滚动」。** 先滚一遍，只有滚动后文字明显变多才采用滚动结果。
   否则只要页面的 DOM 形状不在预料之内，就静默退回静态快照——用户看到的还是截断。
2. **静态文字量必须用 `innerText`，不能用 `textContent`。** `textContent` 把 `<script>` 里的
   内容也算进去；有些页面把数据写在内联脚本里，静态快照的文字量会被撑到比真实全文还大，
   「滚动后是否变多」的判定就永远为假。
3. **去重按屏判定，不按全局指纹。** 同一个块在多屏里反复出现是正常的（相邻两屏有重叠），
   只有「在别的屏里已经收过」才算重复；同一屏里两个一模一样的块是文档本身的合法重复。

### Chrome downloads API 的文件名规则（2026-10-22 探针实测）

会以 `Invalid filename` 直接 reject 的：`|`、U+200B、U+200C、U+200D、U+FEFF、U+200E、
U+00AD、行首的点、行首斜杠、换行、制表符、`?`。
**不**拒绝的：普通 emoji（🔥）、全角竖线（｜）、300 字节的长文件名。

注意 ZWJ 也被拒绝，所以带 ZWJ 的家庭 emoji（👨‍👩‍👧）会导致整次下载失败。
`generateFilename` 现在的处理是把 `\p{Cf}` 整类清掉——代价是这类 emoji 会被拆成单个头像，
换来的是下载能成功。这个取舍是明确的：文件下不来比 emoji 变形严重得多。

复跑探针：`npm run probe:filename`；单独看抓取层结果：`npm run probe:capture`。
