/**
 * 发布版本的单一核对。
 * 比对 package.json、package-lock.json、manifest.json 与 service worker 配置，
 * 不把版本号写死在检查逻辑里。
 */

const fs = require('fs');
const path = require('path');

function readReleaseVersions(root) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'src/manifest.json'), 'utf8'));
  const sw = fs.readFileSync(
    path.join(root, 'src/background/core/service-worker-config.js'),
    'utf8'
  );
  const swVersions = [...sw.matchAll(/VERSION:\s*'([^']+)'/g)].map((m) => m[1]);
  const lockRoot = lock.packages && lock.packages[''] ? lock.packages[''].version : null;

  return {
    package: pkg.version,
    lock: lock.version,
    lockRoot,
    manifest: manifest.version,
    serviceWorker: swVersions.length === 1 ? swVersions[0] : swVersions.join(',')
  };
}

function assertAligned(root) {
  const versions = readReleaseVersions(root);
  const values = Object.values(versions);
  if (values.some((v) => !v) || new Set(values).size !== 1) {
    throw new Error('版本不一致: ' + JSON.stringify(versions));
  }
  return versions.package;
}

module.exports = { readReleaseVersions, assertAligned };
