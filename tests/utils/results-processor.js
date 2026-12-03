const fs = require('fs');
const path = require('path');

/**
 * Jest test results processor for custom analysis and reporting
 */
module.exports = (results) => {
  const {
    numFailedTestSuites,
    numFailedTests,
    numPassedTestSuites,
    numPassedTests,
    numPendingTestSuites,
    numPendingTests,
    numTotalTestSuites,
    numTotalTests,
    startTime,
    success,
    testResults
  } = results;

  // Calculate metrics
  const totalTime = results.testResults.reduce((acc, result) => acc + (result.perfStats.end - result.perfStats.start), 0);
  const averageTime = totalTime / numTotalTests || 0;
  const passRate = ((numPassedTests / numTotalTests) * 100) || 0;
  const failureRate = ((numFailedTests / numTotalTests) * 100) || 0;

  // Categorize test results by type
  const testCategories = {
    unit: { passed: 0, failed: 0, total: 0 },
    integration: { passed: 0, failed: 0, total: 0 },
    e2e: { passed: 0, failed: 0, total: 0 },
    boundary: { passed: 0, failed: 0, total: 0 },
    other: { passed: 0, failed: 0, total: 0 }
  };

  // Slow tests analysis
  const slowTests = [];

  testResults.forEach(suite => {
    const suitePath = suite.testFilePath;
    let category = 'other';

    if (suitePath.includes('/unit/')) category = 'unit';
    else if (suitePath.includes('/integration/')) category = 'integration';
    else if (suitePath.includes('/e2e/')) category = 'e2e';
    else if (suitePath.includes('boundary')) category = 'boundary';

    suite.testResults.forEach(test => {
      testCategories[category].total++;
      if (test.status === 'passed') {
        testCategories[category].passed++;
      } else if (test.status === 'failed') {
        testCategories[category].failed++;
      }

      // Track slow tests (over 1 second)
      if (test.duration && test.duration > 1000) {
        slowTests.push({
          name: test.fullName,
          duration: test.duration,
          file: path.relative(process.cwd(), suitePath)
        });
      }
    });
  });

  // Generate detailed report
  const report = {
    timestamp: new Date().toISOString(),
    summary: {
      success,
      totalTests: numTotalTests,
      passedTests: numPassedTests,
      failedTests: numFailedTests,
      pendingTests: numPendingTests,
      totalSuites: numTotalTestSuites,
      passedSuites: numPassedTestSuites,
      failedSuites: numFailedTestSuites,
      pendingSuites: numPendingTestSuites,
      passRate: Math.round(passRate * 100) / 100,
      failureRate: Math.round(failureRate * 100) / 100
    },
    performance: {
      totalTime: Math.round(totalTime),
      averageTime: Math.round(averageTime * 100) / 100,
      slowTests: slowTests.sort((a, b) => b.duration - a.duration).slice(0, 10)
    },
    categories: testCategories,
    ciEnvironment: {
      isCI: process.env.CI === 'true',
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch
    },
    failures: analyzeFailures(results)
  };

  // Write detailed report
  const reportsDir = path.join(process.cwd(), 'coverage');
  if (!fs.existsSync(reportsDir)) {
    fs.mkdirSync(reportsDir, { recursive: true });
  }

  fs.writeFileSync(
    path.join(reportsDir, 'test-analysis.json'),
    JSON.stringify(report, null, 2)
  );

  // Generate markdown summary
  const markdownReport = generateMarkdownReport(report);
  fs.writeFileSync(
    path.join(reportsDir, 'test-summary.md'),
    markdownReport
  );

  // Write detailed failures report
  fs.writeFileSync(
    path.join(reportsDir, 'test-failures.json'),
    JSON.stringify(report.failures, null, 2)
  );
  fs.writeFileSync(
    path.join(reportsDir, 'test-failures.md'),
    generateFailuresMarkdown(report.failures, report.timestamp)
  );

  // Console output for CI
  if (process.env.CI) {
    console.log('\n=== Test Analysis Summary ===');
    console.log(`Pass Rate: ${report.summary.passRate}%`);
    console.log(`Total Tests: ${report.summary.totalTests}`);
    console.log(`Average Test Time: ${report.performance.averageTime}ms`);
    
    if (slowTests.length > 0) {
      console.log('\n⚠️  Slow Tests Detected:');
      slowTests.slice(0, 3).forEach(test => {
        console.log(`  - ${test.name}: ${test.duration}ms`);
      });
    }
  }

  return results;
};

function generateMarkdownReport(report) {
  const { summary, performance, categories } = report;

  return `# Test Execution Report

Generated: ${report.timestamp}

## Summary
- **Success**: ${summary.success ? '✅ PASS' : '❌ FAIL'}
- **Pass Rate**: ${summary.passRate}%
- **Total Tests**: ${summary.totalTests}
- **Passed**: ${summary.passedTests}
- **Failed**: ${summary.failedTests}
- **Pending**: ${summary.pendingTests}

## Performance
- **Total Execution Time**: ${performance.totalTime}ms
- **Average Test Time**: ${performance.averageTime}ms

${performance.slowTests.length > 0 ? `### Slow Tests (>1s)
${performance.slowTests.map(test => `- **${test.name}**: ${test.duration}ms (${test.file})`).join('\n')}` : ''}

## Test Categories
${Object.entries(categories).map(([category, stats]) => 
  `### ${category.toUpperCase()}
- Total: ${stats.total}
- Passed: ${stats.passed}
- Failed: ${stats.failed}
- Pass Rate: ${stats.total > 0 ? Math.round((stats.passed / stats.total) * 100) : 0}%`
).join('\n\n')}

## Environment
- **CI**: ${report.ciEnvironment.isCI}
- **Node Version**: ${report.ciEnvironment.nodeVersion}
- **Platform**: ${report.ciEnvironment.platform} ${report.ciEnvironment.arch}
`;
}

/**
 * Analyze failed tests and categorize root causes
 * @param {Object} results - Jest aggregated results
 * @returns {Object} failure analysis with categories, priorities and impacts
 */
function analyzeFailures(results) {
  const failures = [];
  const stats = {
    countsByCause: {},
    countsByPriority: { P0: 0, P1: 0, P2: 0 },
    countsByImpact: {}
  };

  for (const suite of results.testResults) {
    const file = suite.testFilePath;
    for (const test of suite.testResults) {
      if (test.status !== 'failed') continue;
      const messages = (test.failureDetails || test.failureMessages || []).map(m => (typeof m === 'string' ? m : JSON.stringify(m))).join('\n');
      const cause = classifyFailure(messages);
      const priority = prioritize(file);
      const impact = impactArea(file);

      failures.push({
        name: test.fullName,
        file,
        ancestorTitles: test.ancestorTitles,
        title: test.title,
        cause,
        priority,
        impact,
        message: messages
      });

      stats.countsByCause[cause] = (stats.countsByCause[cause] || 0) + 1;
      stats.countsByPriority[priority] = (stats.countsByPriority[priority] || 0) + 1;
      stats.countsByImpact[impact] = (stats.countsByImpact[impact] || 0) + 1;
    }
  }

  return { failures, stats };
}

/**
 * Classify failure cause by message content
 * @param {string} msg - failure message
 * @returns {string} category identifier
 */
function classifyFailure(msg) {
  const m = msg.toLowerCase();
  if (/timeout|etimedout|ontimeout/.test(m)) return 'network-timeout';
  if (/network error|econn|fetch failed|xhr/i.test(m)) return 'network-error';
  if (/expect\(.*\)\.to|assert|received.*expected/.test(m)) return 'data-validation-failed';
  if (/typeerror|referenceerror|cannot read properties|is not a function/.test(m)) return 'interface-exception';
  if (/syntaxerror|unexpected token|parser/.test(m)) return 'syntax-error';
  if (/securityerror|uri validation|unauthorized protocol|suspicious domain/.test(m)) return 'security-validation';
  if (/download failed|downloads\.download|blob url|revokeobjecturl/.test(m)) return 'download-error';
  return 'unknown';
}

/**
 * Assign priority based on file path
 * @param {string} file - test file path
 * @returns {('P0'|'P1'|'P2')} priority
 */
function prioritize(file) {
  if (/src\/background\/(converters\/turndown-manager|download\/download-manager|production-service-worker)\.js/.test(file)) return 'P0';
  if (/src\/background\/(core|api|service-worker)\//.test(file)) return 'P1';
  return 'P2';
}

/**
 * Map file path to impact area
 * @param {string} file - test file path
 * @returns {string} impact area label
 */
function impactArea(file) {
  if (/turndown-manager/.test(file)) return 'Markdown转换';
  if (/download-manager/.test(file)) return '图片下载';
  if (/service-worker|production-service-worker/.test(file)) return '后台管线';
  if (/security-validator|error-handling/.test(file)) return '安全校验';
  if (/browser-api/.test(file)) return '浏览器API';
  return '其他模块';
}

/**
 * Generate markdown for failures report
 * @param {Object} failuresReport - failures and stats
 * @param {string} timestamp - report time
 * @returns {string} markdown content
 */
function generateFailuresMarkdown(failuresReport, timestamp) {
  const { failures, stats } = failuresReport;
  const lines = [];
  lines.push(`# Failed Test Analysis`);
  lines.push(`Generated: ${timestamp}`);
  lines.push(`\n## Statistics`);
  lines.push(`- By Cause: ${Object.entries(stats.countsByCause).map(([k,v]) => `${k}=${v}`).join(', ')}`);
  lines.push(`- By Priority: ${Object.entries(stats.countsByPriority).map(([k,v]) => `${k}=${v}`).join(', ')}`);
  lines.push(`- By Impact: ${Object.entries(stats.countsByImpact).map(([k,v]) => `${k}=${v}`).join(', ')}`);
  lines.push(`\n## Failures`);
  failures.forEach(f => {
    lines.push(`- [${f.priority}] (${f.impact}) ${f.name}`);
    lines.push(`  File: ${f.file}`);
    lines.push(`  Cause: ${f.cause}`);
    lines.push(`  Message: \n\n${f.message}\n`);
  });
  return lines.join('\n');
}
