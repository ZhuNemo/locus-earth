// 规则检查：只要 sw.js 相对基线有改动，CACHE_VERSION 必须递增。
//
// 原因：Service Worker 只有在脚本内容变化时才会重新 install / 激活。
// 改了 SHELL_URLS 或缓存逻辑却忘了改版本号，新清单不会生效，而且 CACHE_VERSION
// 还参与 APP_CACHE_NAME 的命名 —— 老缓存也不会被淘汰。
//
// 用法：node tests/sw-version-bump.test.mjs origin/main
// 未传基线引用时直接跳过（本地直接跑测试不会失败；CI 的 PR 步骤会传基线）。
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const base = process.argv[2];

function fail(message) {
  console.error(message);
  process.exit(1);
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function readVersion(source, label) {
  const match = source.match(/const CACHE_VERSION\s*=\s*['"]([^'"]+)['"]/);
  if (!match) fail(`${label} 中找不到 CACHE_VERSION 定义`);
  return match[1];
}

if (!base) {
  console.log('未指定基线引用，跳过 CACHE_VERSION 递增检查。');
  process.exit(0);
}

let changed;
try {
  changed = git(['diff', '--name-only', `${base}...HEAD`, '--', 'sw.js']);
} catch (error) {
  fail(`无法比较基线 ${base}（CI 需要 actions/checkout 的 fetch-depth: 0）：${error.message}`);
}

if (!changed) {
  console.log('sw.js 相对基线未改动，跳过 CACHE_VERSION 检查。');
  process.exit(0);
}

let baseSource;
try {
  baseSource = git(['show', `${base}:sw.js`]);
} catch (error) {
  fail(`无法读取基线版本 ${base}:sw.js：${error.message}`);
}

const oldVersion = readVersion(baseSource, `${base}:sw.js`);
const newVersion = readVersion(readFileSync(resolve(ROOT, 'sw.js'), 'utf8'), '当前 sw.js');

if (oldVersion === newVersion) {
  fail(
    `sw.js 已改动，但 CACHE_VERSION 仍是 ${newVersion}，没有递增。\n` +
    '按仓库约定必须同时加一（挑号前先核对远端已部署版本，避免撞号）。'
  );
}

console.log(`CACHE_VERSION 已递增：${oldVersion} → ${newVersion}`);
