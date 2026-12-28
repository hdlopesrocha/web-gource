#!/usr/bin/env node
/**
 * Show or update the Web Gource version.
 *
 * package.json is the single source of truth: Vite injects it into the web app
 * as __APP_VERSION__ and Gradle reads it for the Android versionName and derived
 * versionCode (major*10000 + minor*100 + patch).
 *
 * Usage:
 *   node scripts/bump-version.mjs                 show the current version
 *   node scripts/bump-version.mjs --json          JSON: { version, versionCode }
 *   node scripts/bump-version.mjs 1.2.3           update package.json + package-lock.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = path.join(root, 'package.json');
const lockPath = path.join(root, 'package-lock.json');
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;

function versionCode(version) {
  const match = version.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) return 0;
  const [, major, minor, patch] = match.map(Number);
  return major * 10000 + minor * 100 + patch;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const pkg = readJson(pkgPath);
const args = process.argv.slice(2);

if (args.includes('--json')) {
  console.log(JSON.stringify({ version: pkg.version, versionCode: versionCode(pkg.version) }));
  process.exit(0);
}

if (args.length === 0 || args[0] === '--show') {
  console.log(`Web Gource ${pkg.version} (Android versionCode ${versionCode(pkg.version)})`);
  process.exit(0);
}

const next = args[0].replace(/^v/, '');
if (!semver.test(next)) {
  console.error(`Invalid version '${args[0]}'. Expected SemVer like 1.2.3 or 1.2.3-rc.1.`);
  process.exit(1);
}

const previous = pkg.version;
pkg.version = next;
fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

if (fs.existsSync(lockPath)) {
  const lock = readJson(lockPath);
  lock.version = next;
  if (lock.packages && lock.packages['']) {
    lock.packages[''].version = next;
  }
  fs.writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
}

console.log(
  previous === next
    ? `Version already ${next} (Android versionCode ${versionCode(next)})`
    : `Bumped ${previous} -> ${next} (Android versionCode ${versionCode(next)})`,
);
