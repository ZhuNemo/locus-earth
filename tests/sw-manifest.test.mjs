// 静态 + 行为断言：Service Worker 预缓存清单与缓存命名/清理规则。
//
// 背景：SHELL_URLS 靠人工与页面同步，漏一个资源离线就断；改 sw.js 忘了递增
// CACHE_VERSION，新 SW 不会重装，新清单等于没上线。这里用零依赖的 Node 内置
// 测试把这两类回归钉死（不引入 package.json / 构建步骤）。
//
// 用法（仓库根目录）：node --test tests/sw-manifest.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

// 明确不入预缓存的资源（有意的豁免必须写在这里并说明原因，否则测试会误报）。
const INTENTIONAL_EXEMPTIONS = new Map([
  ['screenshot-mobile.png', 'manifest 安装界面截图，约 1 MB，刻意不预缓存'],
  ['screenshot-desktop.png', 'manifest 安装界面截图，约 1–2 MB，刻意不预缓存'],
]);

/** 加载 sw.js 到受控沙箱，取回顶层常量与注册的事件处理器（不真正启动 SW） */
function loadSw() {
  const source = readFileSync(join(ROOT, 'sw.js'), 'utf8');
  const listeners = new Map();
  const deletedCaches = [];
  const cacheNames = { value: [] };
  let claimed = false;

  const self = {
    location: { href: 'https://example.test/', origin: 'https://example.test' },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    clients: {
      async claim() {
        claimed = true;
      },
    },
    async skipWaiting() {},
  };

  const caches = {
    async keys() {
      return cacheNames.value.slice();
    },
    async delete(name) {
      deletedCaches.push(name);
      return true;
    },
    async open() {
      return {
        async match() { return undefined; },
        async put() {},
        async keys() { return []; },
      };
    },
    async match() { return undefined; },
  };

  const context = vm.createContext({
    self,
    caches,
    URL,
    Response,
    Headers,
    console,
  });

  new vm.Script(source, { filename: 'sw.js' }).runInContext(context);

  const constants = vm.runInContext(`({
    CACHE_VERSION,
    APP_CACHE_NAME,
    CESIUM_VERSION,
    CESIUM_CACHE_NAME,
    TILE_CACHE_NAME,
    FLAGS_CACHE_NAME,
    SHELL_URLS,
    SHELL_PATHS,
  })`, context);

  return { constants, listeners, cacheNames, deletedCaches, isClaimed: () => claimed };
}

function normalizeRef(ref) {
  if (typeof ref !== 'string') return null;
  let r = ref.trim();
  if (!r) return null;
  // 外链、协议相对、data/blob、锚点都不属于预缓存清单
  if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(r)) return null;
  if (/^(?:data|blob|mailto|javascript|tel):/i.test(r)) return null;
  if (r.startsWith('#')) return null;
  r = r.split('#')[0].split('?')[0];
  r = r.replace(/^\.\//, '').replace(/^\/+/, '');
  return r || null;
}

/** 从 index.html / settings.html 提取首屏会请求的本地 link/script/img 资源 */
function collectHtmlRefs(file) {
  const html = readFileSync(join(ROOT, file), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
  const refs = new Set();
  const tagRe = /<(?:link|script|img)\b[^>]*>/gi;
  for (const match of html.matchAll(tagRe)) {
    const tag = match[0];
    const attr = /\b(?:href|src)\s*=\s*["']([^"']+)["']/i.exec(tag);
    if (!attr) continue;
    const ref = normalizeRef(attr[1]);
    if (ref) refs.add(ref);
  }
  return refs;
}

/** 提取本地模块图引用与 JS 里写死的本地资源路径（相对 js/ 目录解析） */
function collectJsRefs() {
  const refs = new Set();
  const jsDir = join(ROOT, 'js');
  for (const name of readdirSync(jsDir)) {
    if (!name.endsWith('.js')) continue;
    const src = readFileSync(join(jsDir, name), 'utf8');
    // 覆盖 import / export from / 动态 import() 以及 './icons/xxx.png' 这类字符串
    const literalRe = /['"](\.\/[^'"\s)]+)['"]/g;
    for (const match of src.matchAll(literalRe)) {
      const rel = normalizeRef(match[1]);
      if (!rel) continue;
      const resolved = join('js', rel).split('\\').join('/');
      // 只纳入仓库里真实存在的文件，避免把普通文案当资源
      if (existsSync(join(ROOT, resolved))) refs.add(resolved);
    }
  }
  return refs;
}

function findMissingRefs(refs, shellPaths, exemptions = INTENTIONAL_EXEMPTIONS) {
  const missing = [];
  for (const ref of refs) {
    if (exemptions.has(ref)) continue;
    if (!shellPaths.has('/' + ref)) missing.push(ref);
  }
  return missing;
}

function shellPathSet(shellUrls) {
  return new Set(
    shellUrls.map((url) => new URL(url, 'https://example.test/').pathname)
  );
}

test('护栏自测：少列一个被页面引用的资源必须被判定为缺失', () => {
  const shell = new Set(['/index.html', '/css/base.css']);
  const missing = findMissingRefs(
    new Set(['index.html', 'css/base.css', 'locus-earth-logo.svg']),
    shell
  );
  assert.deepEqual(missing, ['locus-earth-logo.svg']);
});

test('SHELL_URLS 覆盖两个页面的本地首屏资源与整个本地模块图', () => {
  const { constants } = loadSw();
  const shellPaths = shellPathSet(constants.SHELL_URLS);

  const refs = new Set([
    ...collectHtmlRefs('index.html'),
    ...collectHtmlRefs('settings.html'),
    ...collectJsRefs(),
  ]);

  // manifest 的 icons 属于安装/启动资源；screenshots 在 screencaps 字段，不在 icons 里
  const manifest = JSON.parse(readFileSync(join(ROOT, 'manifest.json'), 'utf8'));
  for (const icon of manifest.icons || []) {
    const ref = normalizeRef(icon.src);
    if (ref) refs.add(ref);
  }

  const missing = findMissingRefs(refs, shellPaths);
  assert.deepEqual(
    missing,
    [],
    '以下首屏/模块资源被页面或模块引用，但没有写进 sw.js 的 SHELL_URLS：\n  ' + missing.join('\n  ')
  );
});

test('SHELL_PATHS 已按 pathname 规范化，避免 ./index.html 比较失效', () => {
  const { constants } = loadSw();
  assert.ok(constants.SHELL_PATHS.has('/index.html'));
  assert.ok(constants.SHELL_PATHS.has('/css/base.css'));
  assert.ok(constants.SHELL_PATHS.has('/js/main.js'));
  assert.equal(constants.SHELL_PATHS.has('./index.html'), false);
});

test('CACHE_VERSION 格式正确，且缓存名遵守版本规则', () => {
  const { constants } = loadSw();
  const {
    CACHE_VERSION, APP_CACHE_NAME, CESIUM_VERSION,
    CESIUM_CACHE_NAME, TILE_CACHE_NAME, FLAGS_CACHE_NAME,
  } = constants;

  assert.match(CACHE_VERSION, /^v\d+$/);
  assert.match(CESIUM_VERSION, /^\d+\.\d+\.\d+$/);
  assert.equal(APP_CACHE_NAME, `locus-earth-app-cache-${CACHE_VERSION}`);
  assert.equal(CESIUM_CACHE_NAME, `locus-earth-cesium-${CESIUM_VERSION}`);

  // 瓦片与开关缓存不随代码版本淘汰；放进 CACHE_VERSION 会让每次发版清空离线区域
  for (const name of [TILE_CACHE_NAME, FLAGS_CACHE_NAME]) {
    assert.ok(!name.includes(CACHE_VERSION), `${name} 不应包含 CACHE_VERSION`);
  }
});

test('引擎版本在 cesium.js / 页面 / SW 三处保持一致', () => {
  const { constants } = loadSw();

  const cesiumShim = readFileSync(join(ROOT, 'js', 'cesium.js'), 'utf8');
  const shimVersion = cesiumShim.match(/cesium@([^/'"]+)\//)?.[1];
  assert.ok(shimVersion, 'js/cesium.js 中找不到 Cesium 版本号');

  for (const file of ['index.html', 'settings.html']) {
    const html = readFileSync(join(ROOT, file), 'utf8');
    const versions = new Set(
      [...html.matchAll(/unpkg\.com\/cesium@([^/'"]+)\//g)].map((m) => m[1])
    );
    for (const v of versions) {
      assert.equal(v, shimVersion, `${file} 引用的 Cesium 版本 ${v} 与 js/cesium.js 的 ${shimVersion} 不一致`);
    }
  }

  assert.equal(constants.CESIUM_VERSION, shimVersion, 'sw.js 的 CESIUM_VERSION 与 js/cesium.js 不一致');
});

test('activate 只清理本应用的过期缓存，保留瓦片/开关/当前版本缓存', async () => {
  const { constants, listeners, cacheNames, deletedCaches, isClaimed } = loadSw();
  const activate = listeners.get('activate')?.[0];
  assert.equal(typeof activate, 'function', 'sw.js 没有注册 activate 处理器');

  cacheNames.value = [
    constants.APP_CACHE_NAME,
    constants.CESIUM_CACHE_NAME,
    constants.TILE_CACHE_NAME,
    constants.FLAGS_CACHE_NAME,
    'locus-earth-app-cache-v0',
    'locus-earth-cesium-0.0.0',
    'unrelated-project-cache',
  ];

  const waits = [];
  activate({ waitUntil(promise) { waits.push(promise); } });
  await Promise.all(waits);

  assert.ok(deletedCaches.includes('locus-earth-app-cache-v0'), '应清理过期应用外壳缓存');
  assert.ok(deletedCaches.includes('locus-earth-cesium-0.0.0'), '应清理过期引擎缓存');

  for (const keep of [
    constants.APP_CACHE_NAME,
    constants.CESIUM_CACHE_NAME,
    constants.TILE_CACHE_NAME,
    constants.FLAGS_CACHE_NAME,
    'unrelated-project-cache',
  ]) {
    assert.ok(!deletedCaches.includes(keep), `不应删除缓存：${keep}`);
  }
  assert.equal(isClaimed(), true, 'activate 完成后应调用 clients.claim()');
});
