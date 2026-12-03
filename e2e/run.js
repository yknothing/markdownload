#!/usr/bin/env node
/**
 * MarkDownload 需求驱动 E2E 运行器
 *
 * 与旧脚本的区别：
 *   - 用例按「需求」组织，不按「函数」组织；每条用例必须声明 req
 *   - 两条轨道：regression（已实现，必须绿）/ gap（已承诺未实现，必须红）
 *   - 追溯矩阵会抓出「有需求没用例」和「用例引用不存在的需求」
 *
 * 用法：
 *   node e2e/run.js                  # 跑全部
 *   node e2e/run.js --headed         # 有界面
 *   node e2e/run.js --only=CAP       # 只跑匹配的用例
 *   node e2e/run.js --list           # 只列用例，不启动浏览器
 *
 * 开浏览器之前会先按当前 src 打包 dist/chrome。
 * 否则用例跑的是上一次构建，源码改了测试也能绿。
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const REQ_FILE = path.join(ROOT, 'specs', 'requirements.json');
const REPORT_DIR = path.join(ROOT, 'reports');
const ARTIFACT_DIR = path.join(REPORT_DIR, 'e2e-artifacts');

const argv = process.argv.slice(2);
const HEADED = argv.includes('--headed');
const LIST_ONLY = argv.includes('--list');
const ONLY = (argv.find((a) => a.startsWith('--only=')) || '').split('=')[1] || '';
// --only 支持逗号分隔多个（调试时经常要一次验证几条）
const ONLY_KEYS = ONLY.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);

const harness = require('./harness');
const { startServer } = require('./fixtures/sites');

const FLOW_MODULES = [
  './flows/article',
  './flows/document',
  './flows/download',
  './flows/options',
  './flows/entry',
  './flows/resilience',
  './flows/gaps'
];

// ---------------------------------------------------------------------------
// 需求目录
// ---------------------------------------------------------------------------

function loadRequirements() {
  const raw = JSON.parse(fs.readFileSync(REQ_FILE, 'utf8'));
  const byId = new Map();
  for (const r of raw.requirements) byId.set(r.id, r);
  return { raw, byId };
}

function trackOf(req) {
  if (!req) return 'unknown';
  return req.status === 'gap' ? 'gap' : 'regression';
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------

const C = {
  reset: '\x1b[0m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  bold: '\x1b[1m'
};

function log(s = '') {
  process.stdout.write(s + '\n');
}

function normalize(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

async function main() {
  const { raw, byId } = loadRequirements();

  const cases = [];
  for (const mod of FLOW_MODULES) {
    const list = require(mod);
    for (const c of list) cases.push({ ...c, flow: path.basename(mod) });
  }

  // 追溯：用例引用的需求必须存在
  const unknownRefs = cases.filter((c) => !byId.has(c.req));
  if (unknownRefs.length) {
    log(`${C.red}用例引用了不存在的需求：${unknownRefs.map((c) => `${c.id}→${c.req}`).join(', ')}${C.reset}`);
    process.exitCode = 1;
  }

  const selected = ONLY_KEYS.length
    ? cases.filter((c) => {
        const hay = `${c.id} ${c.req} ${c.title}`.toUpperCase();
        return ONLY_KEYS.some((k) => hay.includes(k));
      })
    : cases;

  if (LIST_ONLY) {
    for (const c of selected) {
      const req = byId.get(c.req);
      log(`${c.id.padEnd(22)} ${(req ? trackOf(req) : '?').padEnd(11)} ${c.req.padEnd(16)} ${c.title}`);
    }
    log(`\n共 ${selected.length} 条用例 / 需求目录 ${byId.size} 条`);
    return;
  }

  const built = spawnSync(process.execPath, [path.join(ROOT, 'scripts/deploy-chrome.js'), '--no-launch'], {
    cwd: ROOT,
    stdio: 'inherit'
  });
  if (built.status !== 0) {
    process.exitCode = built.status || 1;
    return;
  }

  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

  log(`${C.bold}MarkDownload 需求驱动 E2E${C.reset}`);
  log(`${C.dim}需求目录：specs/requirements.json（${byId.size} 条）｜用例：${selected.length} 条${C.reset}\n`);

  const sites = await startServer();
  let session = null;
  let headedSession = null;
  let headedUnavailable = null;
  const results = [];

  try {
    session = await harness.createSession({ extDir: path.join(ROOT, 'dist', 'chrome'), headless: !HEADED });
    log(`${C.dim}浏览器：${session.browser.label}｜扩展 ID：${session.extId}${C.reset}\n`);

    let lastFlow = '';
    for (const c of selected) {
      const req = byId.get(c.req);
      const track = trackOf(req);

      if (c.flow !== lastFlow) {
        log(`${C.cyan}── ${c.flow} ${C.reset}`);
        lastFlow = c.flow;
        await harness.resetOptions(session);
      }

      if (c.manual) {
        results.push({
          ...c, track, status: 'manual', detail: c.manual, ms: 0
        });
        log(`  ${C.yellow}○${C.reset} ${c.id.padEnd(20)} ${C.dim}${c.title}（未自动化：${c.manual}）${C.reset}`);
        continue;
      }

      // 真实 action popup 在没有前台焦点时不会产生页面。
      // 这里单独开有界面的会话；打不开就记为环境限制，绝不改成后台标签页再算通过。
      // 调用方显式传了 --headed 时，打不开就是失败，不再解释成环境限制。
      let activeSession = session;
      if (c.requiresHeaded && !HEADED) {
        if (!headedSession && !headedUnavailable) {
          log(`  ${C.dim}· 该用例需要界面，正在启动有界面的浏览器…${C.reset}`);
          try {
            headedSession = await harness.createSession({
              extDir: path.join(ROOT, 'dist', 'chrome'),
              headless: false
            });
          } catch (e) {
            headedUnavailable = e;
          }
        }
        if (!headedSession) {
          const detail = '无前台焦点，无法打开真实 action popup：' +
            (headedUnavailable && headedUnavailable.message
              ? String(headedUnavailable.message).split('\n')[0]
              : 'headed 会话不可用');
          results.push({ ...c, track, status: 'environment', detail, ms: 0, artifacts: [] });
          log(`  ${C.yellow}○${C.reset} ${c.id.padEnd(20)} ${C.dim}${detail}${C.reset}`);
          continue;
        }
        activeSession = headedSession;
      }

      const started = Date.now();
      let status = 'failed';
      let detail = '';
      let artifacts = [];

      try {
        const ctx = makeCtx(activeSession, sites, c);
        await c.run(ctx);
        status = 'passed';
        artifacts = ctx.__artifacts;
      } catch (e) {
        status = 'failed';
        detail = e && e.message ? e.message : String(e);
        artifacts = (e && e.__artifacts) || [];
        if (
          c.requiresHeaded &&
          !HEADED &&
          /真实 action popup 打开失败|未产生 popup 页面/.test(detail)
        ) {
          status = 'environment';
          detail = '无前台焦点，无法打开真实 action popup：' + detail.split('\n')[0];
        }
      }
      const ms = Date.now() - started;

      // 缺口用例必须「因为缺功能而失败」，不能「因为测试自己写崩了而失败」。
      // 用例可声明 expectFailure 正则；不匹配就当作测试缺陷，直接判门禁失败。
      let mismatch = null;
      if (track === 'gap' && status === 'failed' && c.expectFailure) {
        if (!c.expectFailure.test(detail)) {
          mismatch = `缺口用例失败原因与预期不符（应匹配 ${c.expectFailure}）：${detail}`;
        }
      }

      const expected = track === 'gap' ? 'failed' : 'passed';
      const ok = status === expected && !mismatch;

      results.push({ ...c, track, status, detail, ms, artifacts, mismatch });

      const icon = status === 'passed'
        ? `${C.green}✓${C.reset}`
        : status === 'environment'
          ? `${C.yellow}○${C.reset}`
          : `${C.red}✗${C.reset}`;
      let verdict = '';
      if (status === 'environment') verdict = `  ${C.yellow}← 环境限制，未降级为后台标签页${C.reset}`;
      else if (mismatch) verdict = `  ${C.red}← ${mismatch}${C.reset}`;
      else if (!ok) verdict = `  ${C.yellow}← ${track === 'gap' ? '缺口用例意外通过（需求状态可能过期）' : '回归失败'}${C.reset}`;
      log(`  ${icon} ${c.id.padEnd(20)} ${String(ms).padStart(5)}ms ${detail ? C.dim + detail.slice(0, 90) + C.reset : ''}${verdict}`);

      await harness.closeExtraPages(activeSession);
      await harness.resetOptions(activeSession);
    }
  } finally {
    if (headedSession) await headedSession.close().catch(() => {});
    if (session) await session.close().catch(() => {});
    await sites.close().catch(() => {});
  }

  const summary = summarize(results, byId, raw, { partial: ONLY_KEYS.length > 0 });
  writeReports(summary, results, byId);
  printSummary(summary);

  if (summary.gateFailed) process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// 用例上下文
// ---------------------------------------------------------------------------

function makeCtx(session, sites, testCase) {
  const artifacts = [];

  const ctx = {
    session,
    sites,
    caseId: testCase.id,

    /** 断言：失败时抛错，带上上下文 */
    assert(cond, msg) {
      if (!cond) {
        const err = new Error(msg);
        err.__artifacts = artifacts;
        throw err;
      }
    },

    assertEqual(actual, expected, msg) {
      if (actual !== expected) {
        const err = new Error(`${msg}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
        err.__artifacts = artifacts;
        throw err;
      }
    },

    /** 一次完整链路：开页面 → 开 popup → 等转换 → 下载 → 读文件 */
    async convert(sitePath, opts = {}) {
      const { download = true, popupMode = 'auto', waitTimeout = 40000, prepare = null } = opts;
      const page = await harness.openPage(session, sites.url(sitePath));
      if (typeof prepare === 'function') await prepare(page);

      let popup;
      if (popupMode === 'action') {
        popup = await harness.openActionPopup(session);
      } else {
        popup = await harness.openPopup(session);
      }

      const state = await harness.waitForConversion(popup, { timeout: waitTimeout });
      const preview = await harness.previewText(popup);
      const titleShown = await harness.pageTitleShown(popup);

      let file = null;
      let downloadErrors = [];
      if (download && state.state === 'success') {
        const r = await harness.downloadAndWait(session, popup);
        file = r.file;
        downloadErrors = r.errors;
      }

      const cleanup = async () => {
        await popup.close().catch(() => {});
        await page.close().catch(() => {});
      };

      return {
        page, popup, state, preview, titleShown, file, downloadErrors, cleanup,
        surface: popup.__surface,
        markdown: file ? file.content : preview
      };
    },

    async screenshot(page, name) {
      const p = path.join(ARTIFACT_DIR, `${testCase.id}-${name}.png`);
      await harness.captureArtifact(page, ARTIFACT_DIR, `${testCase.id}-${name}`);
      artifacts.push(p);
      return p;
    },

    __artifacts: artifacts
  };

  return ctx;
}

// ---------------------------------------------------------------------------
// 汇总
// ---------------------------------------------------------------------------

function summarize(results, byId, raw, { partial = false } = {}) {
  const gateFailedCases = [];
  const gapUnexpectedlyGreen = [];
  const gapMismatch = [];
  const manual = [];
  const environment = [];
  const coveredReqs = new Set();

  for (const r of results) {
    coveredReqs.add(r.req);
    if (r.status === 'manual') {
      manual.push(r);
      continue;
    }
    if (r.status === 'environment') {
      environment.push(r);
      continue;
    }
    if (r.mismatch) {
      gapMismatch.push(r);
      continue;
    }
    if (r.track === 'gap' && r.status === 'passed') {
      gapUnexpectedlyGreen.push(r);
      continue;
    }
    if (r.track !== 'gap' && r.status !== 'passed') gateFailedCases.push(r);
  }

  // 未被任何用例覆盖的需求
  const uncovered = raw.requirements.filter((r) => !coveredReqs.has(r.id));
  const uncoveredP0 = uncovered.filter((r) => r.priority === 'P0');
  const uncoveredP1 = uncovered.filter((r) => r.priority === 'P1');

  const byTrack = {
    regression: results.filter((r) => r.track === 'regression' && r.status !== 'manual' && r.status !== 'environment'),
    gap: results.filter((r) => r.track === 'gap' && r.status !== 'manual' && r.status !== 'environment')
  };

  const passed = results.filter((r) => r.status === 'passed').length;

  return {
    at: new Date().toISOString(),
    partial,
    total: results.length,
    passed,
    failed: results.filter((r) => r.status === 'failed').length,
    manual,
    environment,
    byTrack,
    // 部分运行（--only）只回答"这几条对不对"，不回答"覆盖够不够"。
    // 覆盖率门禁在部分运行下必须关掉，否则每次调试单条用例都会红，人会开始忽略红灯。
    gateFailed:
      gateFailedCases.length > 0 ||
      gapMismatch.length > 0 ||
      gapUnexpectedlyGreen.length > 0 ||
      (!partial && uncoveredP0.length > 0),
    gateFailedCases,
    gapUnexpectedlyGreen,
    gapMismatch,
    uncovered,
    uncoveredP0,
    uncoveredP1,
    reqCount: raw.requirements.length
  };
}

function printSummary(s) {
  log('');
  log(`${C.bold}结果${C.reset}`);
  log(`  回归轨道 ${s.byTrack.regression.filter((r) => r.status === 'passed').length}/${s.byTrack.regression.length} 绿`);
  log(`  缺口轨道 ${s.byTrack.gap.filter((r) => r.status === 'failed').length}/${s.byTrack.gap.length} 红（预期）`);
  if (s.manual.length) log(`  未自动化 ${s.manual.length} 条`);
  if (s.environment.length) {
    log(`  环境限制 ${s.environment.length} 条（未计入通过，也未改走后台标签页）`);
    for (const r of s.environment) log(`    · ${r.id} ${r.detail}`);
  }

  if (s.gapUnexpectedlyGreen.length) {
    log(`\n${C.yellow}以下缺口用例意外通过，需求目录的 status 需要更新：${C.reset}`);
    for (const r of s.gapUnexpectedlyGreen) log(`  · ${r.id} → ${r.req}`);
  }

  if (s.gapMismatch.length) {
    log(`\n${C.red}缺口用例失败原因与预期不符（测试自身有缺陷，不是产品问题）：${C.reset}`);
    for (const r of s.gapMismatch) log(`  · ${r.id} → ${r.req}\n    ${r.mismatch}`);
  }

  if (s.partial) {
    log(`\n${C.dim}部分运行（--only）：覆盖率门禁本次不评估。${C.reset}`);
  }

  if (s.uncoveredP0.length) {
    log(
      `\n${s.partial ? C.yellow : C.red}P0 需求没有用例覆盖${s.partial ? '' : '（门禁失败）'}：${C.reset}`
    );
    for (const r of s.uncoveredP0) log(`  · ${r.id} ${r.statement}`);
  }
  if (s.uncoveredP1.length) {
    log(`\n${C.yellow}P1 需求没有用例覆盖：${C.reset}`);
    for (const r of s.uncoveredP1) log(`  · ${r.id} ${r.statement}`);
  }

  if (s.gateFailedCases.length) {
    log(`\n${C.red}回归失败：${C.reset}`);
    for (const r of s.gateFailedCases) log(`  · ${r.id} [${r.req}] ${r.title}\n    ${r.detail}`);
  }

  log('');
  if (s.gateFailed) {
    log(`${C.red}${C.bold}门禁：FAIL${C.reset}`);
  } else {
    log(`${C.green}${C.bold}门禁：PASS${C.reset}  ${C.dim}（回归轨道全绿 + P0 需求全部有用例）${C.reset}`);
  }
  log(`${C.dim}报告：reports/e2e-requirements-matrix.md${C.reset}`);
}

// ---------------------------------------------------------------------------
// 报告
// ---------------------------------------------------------------------------

function writeReports(summary, results, byId) {
  fs.mkdirSync(REPORT_DIR, { recursive: true });

  const json = {
    at: summary.at,
    gate: summary.gateFailed ? 'FAIL' : 'PASS',
    totals: {
      requirements: summary.reqCount,
      cases: summary.total,
      passed: summary.passed,
      failed: summary.failed,
      manual: summary.manual.length,
      environment: summary.environment.length
    },
    cases: results.map((r) => ({
      id: r.id,
      req: r.req,
      title: r.title,
      track: r.track,
      status: r.status,
      detail: r.detail,
      ms: r.ms
    })),
    uncovered: summary.uncovered.map((r) => ({ id: r.id, priority: r.priority, statement: r.statement }))
  };
  fs.writeFileSync(path.join(REPORT_DIR, 'e2e-requirements-latest.json'), JSON.stringify(json, null, 2));

  const lines = [];
  lines.push('# MarkDownload 需求覆盖矩阵');
  lines.push('');
  lines.push(`生成时间：${summary.at}`);
  lines.push(`门禁：**${summary.gateFailed ? 'FAIL' : 'PASS'}**`);
  lines.push('');
  lines.push('## 总览');
  lines.push('');
  lines.push('| 指标 | 数值 |');
  lines.push('|---|---|');
  lines.push(`| 需求条目 | ${summary.reqCount} |`);
  lines.push(`| 用例数 | ${summary.total} |`);
  lines.push(`| 回归轨道 | ${summary.byTrack.regression.length} 条，绿 ${summary.byTrack.regression.filter((r) => r.status === 'passed').length} |`);
  lines.push(`| 缺口轨道 | ${summary.byTrack.gap.length} 条，红 ${summary.byTrack.gap.filter((r) => r.status === 'failed').length}（预期） |`);
  lines.push(`| 未自动化 | ${summary.manual.length} |`);
  lines.push(`| 环境限制 | ${summary.environment.length} |`);
  lines.push(`| 无用例覆盖的需求 | ${summary.uncovered.length} |`);
  lines.push('');
  lines.push('## 需求 → 用例 → 结果');
  lines.push('');
  lines.push('| 需求 | 优先级 | 状态 | 用例 | 结果 | 耗时 |');
  lines.push('|---|---|---|---|---|---|');

  const grouped = new Map();
  for (const r of results) {
    if (!grouped.has(r.req)) grouped.set(r.req, []);
    grouped.get(r.req).push(r);
  }

  for (const req of [...grouped.keys()].sort()) {
    const def = byId.get(req);
    for (const r of grouped.get(req)) {
      const mark = r.status === 'passed'
        ? '✅ 通过'
        : r.status === 'manual'
          ? '○ 未自动化'
          : r.status === 'environment'
            ? '○ 环境限制'
            : '❌ 失败';
      lines.push(
        `| ${req} | ${def ? def.priority : '?'} | ${def ? def.status : '?'} | ${r.id} ${r.title} | ${mark} | ${r.ms}ms |`
      );
    }
  }

  if (summary.uncovered.length) {
    lines.push('');
    lines.push('## 没有用例覆盖的需求');
    lines.push('');
    lines.push('| 需求 | 优先级 | 状态 | 陈述 |');
    lines.push('|---|---|---|---|');
    for (const r of summary.uncovered) {
      lines.push(`| ${r.id} | ${r.priority} | ${r.status} | ${r.statement} |`);
    }
  }

  if (summary.gateFailedCases.length) {
    lines.push('');
    lines.push('## 回归失败明细');
    lines.push('');
    for (const r of summary.gateFailedCases) {
      lines.push(`### ${r.id} · ${r.title}`);
      lines.push('');
      lines.push(`- 需求：${r.req}`);
      lines.push(`- 失败原因：${r.detail}`);
      lines.push('');
    }
  }

  fs.writeFileSync(path.join(REPORT_DIR, 'e2e-requirements-matrix.md'), lines.join('\n'), 'utf8');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
