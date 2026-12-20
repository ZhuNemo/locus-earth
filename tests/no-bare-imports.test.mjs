// 静态护栏：禁止模块图里出现裸标识符（bare specifier）。
//
// 背景：华为那一系内核的 import maps 是"假支持"（`supports('importmap')` 返回 true，
// 但 `import ... from 'cesium'` 直接抛 Failed to resolve module specifier），
// 而桌面 Chrome 上一切正常 —— 也就是说这类回归在开发机上完全测不出来。
// 所以所有模块统一走 `./cesium.js`（本地 shim，用 `export *` 转发到 unpkg）。
//
// 用法（在仓库根目录）：
//   node tests/no-bare-imports.test.mjs
//
// 已纳入版本控制，由 .github/workflows/test.yml 在 PR 上运行。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

// 相对脚本自身定位仓库根，从任意工作目录运行都能扫到正确文件
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCAN_DIRS = ['js'];
// 根目录那两个页面也要看：它们的 <script type="module"> 是外链，但内联脚本 / 注释里
// 一旦写了裸标识符，说明有人打算这么用。html 注释由 stripComments 一起剥掉。
const SCAN_ROOT_FILES = ['index.html', 'settings.html'];
const SCAN_EXT = ['.js', '.mjs'];

// 允许的例外。每一条都要写清楚为什么，否则下一个改的人会直接把它删掉。
const ALLOWED = [
  {
    file: join('js', 'settings.js'),
    specifier: 'cesium',
    why: '「兼容性诊断」里专门用来探测内核认不认 import maps，包在 try/catch 里只打一行日志。',
  },
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (SCAN_EXT.some(ext => name.endsWith(ext))) out.push(full);
  }
  return out;
}

// 去掉注释：先整块 /* */ 与 HTML 的 <!-- -->，再去行注释。
// 行注释必须排除 `://`（URL 里的双斜杠），否则 https:// 会被当成注释开头，
// 整行代码被吃掉，护栏就瞎了。HTML 注释必须一起去掉，否则 index.html 里
// 那段解释"为什么不能用裸标识符"的说明文字会被自己抓出来。
function stripComments(src) {
  return src
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

const STATIC_FROM = /\bfrom\s*['"]([^'"]+)['"]/g;
// 注意 `\s+` 不能写成 `\s*`：HTML 里的 id="i-import" 后面紧跟引号，
// `\s*` 会把它当成 `import '...'` 抓出来（真的踩过）。
const STATIC_BARE = /\bimport\s+['"]([^'"]+)['"]/g;
const DYNAMIC = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
const EXPORT_FROM = /\bexport\s*\*\s*from\s*['"]([^'"]+)['"]/g;

function specifiersIn(src) {
  const code = stripComments(src);
  const found = new Set();
  for (const re of [STATIC_FROM, STATIC_BARE, DYNAMIC, EXPORT_FROM]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(code))) found.add(m[1]);
  }
  return [...found];
}

function isBare(spec) {
  return !(spec.startsWith('.') || spec.startsWith('/') ||
           spec.startsWith('http://') || spec.startsWith('https://') ||
           spec.startsWith('data:') || spec.startsWith('node:'));
}

// ---------------------------------------------------------------------------
// 自测：护栏自己必须能抓到裸标识符，否则"跑通了"没有任何意义
// ---------------------------------------------------------------------------
const FIXTURES = [
  { code: `import { Viewer } from 'cesium';`, bare: ['cesium'] },
  { code: `import 'cesium/Build/Cesium/Widgets/widgets.css';`, bare: ['cesium/Build/Cesium/Widgets/widgets.css'] },
  { code: `const m = await import('cesium');`, bare: ['cesium'] },
  { code: `export * from 'lodash';`, bare: ['lodash'] },
  { code: `document.write("<a href='http://x'>");`, bare: [] },
  { code: `import { a } from './a.js';`, bare: [] },
  { code: `import { b } from '../b.js';`, bare: [] },
  { code: `export * from 'https://unpkg.com/cesium@1.118.2/Build/Cesium/index.js';`, bare: [] },
  { code: `// import x from 'cesium'\nconst y = 1;`, bare: [] },
  { code: `/** @param {import('cesium').Viewer} v */\nfunction f(v){}`, bare: [] },
];

let selfFailed = 0;
FIXTURES.forEach((f, i) => {
  const got = specifiersIn(f.code).filter(isBare).sort();
  const want = [...f.bare].sort();
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    selfFailed++;
    console.error(`自测 #${i} 失败：期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`);
    console.error(`  代码：${JSON.stringify(f.code)}`);
  }
});
if (selfFailed) {
  console.error(`\n护栏自测未通过（${selfFailed} 条），下面的扫描结果不可信。`);
  process.exit(2);
}

// ---------------------------------------------------------------------------
// 扫描
// ---------------------------------------------------------------------------
const files = SCAN_DIRS.flatMap(d => walk(join(ROOT, d)));
for (const name of SCAN_ROOT_FILES) {
  const full = join(ROOT, name);
  try {
    if (statSync(full).isFile()) files.push(full);
  } catch {}
}
const violations = [];
let allowedHits = 0;

for (const file of files) {
  const rel = relative(ROOT, file);
  const src = readFileSync(file, 'utf8');
  for (const spec of specifiersIn(src)) {
    if (!isBare(spec)) continue;
    const ok = ALLOWED.find(a => a.file.split(sep).join(sep) === rel && a.specifier === spec);
    if (ok) { allowedHits++; continue; }
    violations.push({ rel, spec });
  }
}

console.log(`扫描 ${files.length} 个文件，白名单命中 ${allowedHits} 处。`);

if (violations.length) {
  console.error('\n发现裸标识符（华为内核会直接崩掉整张模块图）：');
  for (const v of violations) {
    console.error(`  ${v.rel}  →  import '${v.spec}'`);
  }
  console.error("\n改法：写成 './xxx.js'，Cesium 相关一律走 './cesium.js'。");
  process.exit(1);
}

console.log('通过：模块图里没有未登记的裸标识符。');
