const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const REPO_DIR = path.resolve(__dirname, '..');

async function testDependencies() {
  console.log('1) Testing runtime npm dependencies...');
  const msgpack = require(require.resolve('@msgpack/msgpack', { paths: [REPO_DIR] }));
  const encoded = msgpack.encode({ ap: 100, ok: true });
  const decoded = msgpack.decode(encoded);
  assert.deepStrictEqual(decoded, { ap: 100, ok: true });

  const { DateTime } = require(require.resolve('luxon', { paths: [REPO_DIR] }));
  const dt = DateTime.local(2026, 12, 11, 10, 0, 0);
  assert.strictEqual(dt.isValid, true);

  const mime = require(require.resolve('mime-types', { paths: [REPO_DIR] }));
  assert.strictEqual(mime.lookup('asset.png'), 'image/png');

  const notifier = require(require.resolve('node-notifier', { paths: [REPO_DIR] }));
  assert.strictEqual(typeof notifier.notify, 'function');

  const { ProxyAgent } = require(require.resolve('proxy-agent', { paths: [REPO_DIR] }));
  const agent = new ProxyAgent({ keepAlive: true });
  assert.ok(agent);
  agent.destroy();

  const ini = require(path.join(REPO_DIR, 'app/ini.js'));
  const parsedIni = ini.parse(fs.readFileSync(path.join(REPO_DIR, 'config.ini'), 'utf-8'));
  assert.strictEqual(parsedIni.ambient, true);
  assert.strictEqual(parsedIni.tray, true);
  assert.strictEqual(parsedIni.nocache, false);
  console.log('   Dependencies and ini.js OK');
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      })
      .on('error', reject);
  });
}

async function testCacheProxy() {
  console.log('2) Testing app/cache.js proxy server...');
  const cacheDir = path.join(REPO_DIR, 'cache');
  const cacheExisted = fs.existsSync(cacheDir);
  if (!cacheExisted) {
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }

  const assetHash = '0123456789abcdef0123456789abcdef';
  const gzipPayload = Buffer.from('hello gzipped image payload', 'utf-8');
  const deflatePayload = Buffer.from('hello deflate payload', 'utf-8');
  const brPayload = Buffer.from('hello brotli payload', 'utf-8');
  const plainPayload = Buffer.from('plain resource payload', 'utf-8');
  const clientPayload = Buffer.from('console.log("client js");', 'utf-8');

  let upstreamHits = 0;
  const mockUpstream = http.createServer((req, res) => {
    upstreamHits++;
    if (req.url === `/${assetHash}.png?v=123`) {
      res.writeHead(200, {
        'content-type': 'image/png',
        'content-encoding': 'gzip',
      });
      res.end(zlib.gzipSync(gzipPayload));
      return;
    }
    if (req.url === '/deflate/data.txt') {
      res.writeHead(200, {
        'content-type': 'text/plain',
        'content-encoding': 'deflate',
      });
      res.end(zlib.deflateSync(deflatePayload));
      return;
    }
    if (req.url === '/br/data.txt') {
      res.writeHead(200, {
        'content-type': 'text/plain',
        'content-encoding': 'br',
      });
      res.end(zlib.brotliCompressSync(brPayload));
      return;
    }
    if (req.url === '/plain/data.json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(plainPayload);
      return;
    }
    if (req.url === '/client_ver/index.js?token=abc') {
      res.writeHead(200, { 'content-type': 'application/javascript' });
      res.end(clientPayload);
      return;
    }
    if (req.url === '/missing.png') {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }
    res.writeHead(500);
    res.end('err');
  });

  await new Promise(resolve => mockUpstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = mockUpstream.address().port;

  global.nw = {
    global: {
      clientVersion: '1.0.0-test',
    },
    Window: {
      get: () => null,
    },
  };

  const cache = require(path.join(REPO_DIR, 'app/cache.js'));
  try {
    await cache.setup();
    const proxyPort = global.nw.global.resourceProxyPort;
    assert.ok(proxyPort > 0, 'resourceProxyPort should be bound');

    const noHostRes = await httpGet(`http://localhost:${proxyPort}/resources/${assetHash}.png`);
    assert.strictEqual(noHostRes.statusCode, 404);

    const noClientHostRes = await httpGet(`http://localhost:${proxyPort}/client/index.js`);
    assert.strictEqual(noClientHostRes.statusCode, 404);

    global.nw.global.resourceHost = `http://127.0.0.1:${upstreamPort}/`;
    global.nw.global.clientHost = `http://127.0.0.1:${upstreamPort}/`;

    const hitsBefore = upstreamHits;
    const gzRes1 = await httpGet(`http://localhost:${proxyPort}/resources/${assetHash}.png?v=123`);
    assert.strictEqual(gzRes1.statusCode, 200);
    assert.strictEqual(gzRes1.headers['content-encoding'], undefined);
    assert.strictEqual(gzRes1.headers['access-control-allow-origin'], '*');
    assert.strictEqual(gzRes1.body.toString(), gzipPayload.toString());
    assert.strictEqual(upstreamHits, hitsBefore + 1);

    const expectedResourceFile = path.join(cacheDir, 'resources', `${assetHash}.png`);
    await new Promise(r => setTimeout(r, 50));
    assert.strictEqual(
      fs.existsSync(expectedResourceFile),
      true,
      'Cached file must exist without query string'
    );

    const gzRes2 = await httpGet(`http://localhost:${proxyPort}/resources/${assetHash}.png?v=123`);
    assert.strictEqual(gzRes2.statusCode, 200);
    assert.strictEqual(gzRes2.headers['content-type'], 'image/png');
    assert.strictEqual(gzRes2.body.toString(), gzipPayload.toString());
    assert.strictEqual(upstreamHits, hitsBefore + 1, '2nd request must be served from disk cache');

    const deflateRes = await httpGet(`http://localhost:${proxyPort}/resources/deflate/data.txt`);
    assert.strictEqual(deflateRes.statusCode, 200);
    assert.strictEqual(deflateRes.headers['content-encoding'], undefined);
    assert.strictEqual(deflateRes.body.toString(), deflatePayload.toString());

    const brRes = await httpGet(`http://localhost:${proxyPort}/resources/br/data.txt`);
    assert.strictEqual(brRes.statusCode, 200);
    assert.strictEqual(brRes.headers['content-encoding'], undefined);
    assert.strictEqual(brRes.body.toString(), brPayload.toString());

    const plainRes = await httpGet(`http://localhost:${proxyPort}/resources/plain/data.json`);
    assert.strictEqual(plainRes.statusCode, 200);
    assert.strictEqual(plainRes.body.toString(), plainPayload.toString());

    const clientRes1 = await httpGet(
      `http://localhost:${proxyPort}/client/client_ver/index.js?token=abc`
    );
    assert.strictEqual(clientRes1.statusCode, 200);
    assert.strictEqual(clientRes1.body.toString(), clientPayload.toString());
    await new Promise(r => setTimeout(r, 50));
    const clientRes2 = await httpGet(
      `http://localhost:${proxyPort}/client/client_ver/index.js?token=abc`
    );
    assert.strictEqual(clientRes2.statusCode, 200);
    assert.strictEqual(clientRes2.headers['content-type'], 'text/javascript');
    assert.strictEqual(clientRes2.body.toString(), clientPayload.toString());

    const missingHash = 'ffffffffffffffffffffffffffffffff';
    const missRes = await httpGet(`http://localhost:${proxyPort}/resources/missing.png`);
    assert.strictEqual(missRes.statusCode, 404);
    assert.strictEqual(
      fs.existsSync(path.join(cacheDir, 'resources', `${missingHash}.png`)),
      false
    );

    const closedPort = upstreamPort;
    await new Promise(r => mockUpstream.close(r));
    const errRes = await httpGet(`http://localhost:${proxyPort}/resources/plain/data.json`);
    assert.strictEqual(errRes.statusCode, 502);
    console.log(`   cache.js proxy tests OK (mock port ${closedPort})`);
  } finally {
    cache.dispose();
    try {
      mockUpstream.close();
    } catch {}
    delete global.nw;
    if (!cacheExisted) {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  }
}

function createSimulation(options = {}) {
  const {
    url = 'https://gg-client-w.crave-saga.net/index.html',
    initialZoomLevel = 0,
    unzoomedWidth = 375,
    unzoomedHeight = 667,
    baseDpr = 1.0,
    screenScale = 1.0,
    screens = null,
    canvasWidth = '375px',
    canvasHeight = '667px',
    divWidth = '',
    divHeight = '',
    asyncDelayMs = 15,
    hasChromeTabs = true,
    onNavigate = null,
    provider = 'Crave Saga (DMM)',
    manualZoomProviders,
    windowSizeLocked,
    fullscreen = false,
  } = options;

  let currentUnzoomedW = unzoomedWidth;
  let currentUnzoomedH = unzoomedHeight;
  let currentBaseDpr = baseDpr;
  let currentScreenScale = screenScale;
  let winZoomLevel = initialZoomLevel;
  let committedZoomFactor = Math.pow(1.2, initialZoomLevel);
  let winX = 100;
  let winY = 100;

  const listeners = new Map();
  const bodyListeners = new Map();
  const canvasListeners = new Map();
  const mutationObservers = [];

  function dispatchWindow(type, ev = {}) {
    for (const fn of listeners.get(type) || []) fn(ev);
  }
  function dispatchBody(type, ev = {}) {
    for (const fn of bodyListeners.get(type) || []) fn(ev);
  }

  let ipcTimer = null;
  function commitBlinkZoom() {
    committedZoomFactor = Math.pow(1.2, winZoomLevel);
    dispatchWindow('resize', {});
  }

  function scheduleBlinkCommit() {
    if (asyncDelayMs === 0) {
      commitBlinkZoom();
      return;
    }
    if (ipcTimer) clearTimeout(ipcTimer);
    ipcTimer = setTimeout(() => {
      ipcTimer = null;
      commitBlinkZoom();
    }, asyncDelayMs);
  }

  const makeStyle = (init = {}) => {
    const store = { ...init };
    return new Proxy(store, {
      set(target, prop, val) {
        const prev = target[prop];
        target[prop] = val;
        if (prev !== val && (prop === 'width' || prop === 'height')) {
          queueMicrotask(() => {
            for (const obs of mutationObservers) {
              obs.trigger([{ attributeName: 'style' }]);
            }
          });
        }
        return true;
      },
    });
  };

  const gameDiv = {
    style: makeStyle({ width: divWidth, height: divHeight, top: '0px' }),
    parentElement: {
      insertBefore: () => {},
    },
  };

  const gameCanvas = {
    style: makeStyle({ width: canvasWidth, height: canvasHeight }),
    getContext: () => null,
    getClientRects: () => [{ left: 0, top: 0, width: 375, height: 667 }],
    addEventListener: (t, fn) => {
      if (!canvasListeners.has(t)) canvasListeners.set(t, []);
      canvasListeners.get(t).push(fn);
    },
  };

  const elementsBySelector = {
    '#Background': { style: makeStyle({}) },
    '#GameDiv': gameDiv,
    '#GameCanvas': gameCanvas,
    '#NewsFooter': null,
    '#game-iframe': null,
    '#game-iframe, #game_frame, iframe[role="application"]': null,
  };

  const windowObj = {
    location: {
      _href: url,
      get href() {
        return this._href;
      },
      set href(v) {
        this._href = v;
        if (onNavigate) onNavigate(v);
      },
      protocol: 'https:',
      host: 'gg-client-w.crave-saga.net',
      pathname: '/index.html',
    },
    get innerWidth() {
      return Math.floor(currentUnzoomedW / committedZoomFactor);
    },
    get innerHeight() {
      return Math.floor(currentUnzoomedH / committedZoomFactor);
    },
    get outerWidth() {
      return currentUnzoomedW;
    },
    get outerHeight() {
      return currentUnzoomedH;
    },
    get devicePixelRatio() {
      return currentBaseDpr * committedZoomFactor;
    },
    addEventListener: (t, fn) => {
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t).push(fn);
    },
    stop: () => {},
  };

  const windowEvents = new Map();
  const winObj = {
    get x() {
      return winX;
    },
    get y() {
      return winY;
    },
    get width() {
      return currentUnzoomedW;
    },
    get height() {
      return currentUnzoomedH;
    },
    get zoomLevel() {
      return winZoomLevel;
    },
    set zoomLevel(v) {
      assert.ok(Number.isFinite(v), `win.zoomLevel set to non-finite value: ${v}`);
      assert.ok(v <= Math.log(5.0) / Math.log(1.2) + 0.001, `zoomLevel exceeded 500%: ${v}`);
      winZoomLevel = v;
      scheduleBlinkCommit();
    },
    cWindow: { tabs: [{ id: 1 }] },
    isFullscreen: fullscreen,
    resizable: !windowSizeLocked,
    window: windowObj,
    on: (type, fn) => windowEvents.set(type, fn),
    reload: () => {},
    toggleFullscreen() { this.isFullscreen = !this.isFullscreen; },
    setResizable(value) { this.resizable = value; },
    setAlwaysOnTop: () => {},
  };

  const nwGlobal = {
    provider,
    manualZoomProviders,
    windowSizeLocked,
    loginRegex: /service\/login/,
    pageRegex: /(play|game)\/cravesaga/,
    wrapperRegex: [/osapi\.(?:[a-z0-9-]+\.)*dmm\.com/i],
    gameRegex: [/https:\/\/gg-client-w\.crave-saga\.net/],
    selector: 'chrome-extension://test/app/selector.html',
    config: { ambient: false },
    localStorage: {
      _m: new Map(),
      getItem(k) {
        return this._m.get(k) ?? null;
      },
      setItem(k, v) {
        this._m.set(k, v);
      },
      removeItem(k) {
        this._m.delete(k);
      },
      clear() {
        this._m.clear();
      },
    },
    notifier: { notify: () => {} },
    DateTime: { local: () => ({ toISO: () => '' }) },
    msgpack: { decode: () => null },
    cacheLoader: false,
  };

  class MockMenuItem {
    constructor(opts) {
      Object.assign(this, opts);
    }
  }
  class MockMenu {
    constructor() {
      this.items = [];
    }
    append(item) {
      this.items.push(item);
    }
    popup() {}
  }

  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.targets = [];
      mutationObservers.push(this);
    }
    observe(target, opts) {
      this.targets.push({ target, opts });
    }
    trigger(records) {
      if (this.targets.length > 0) this.cb(records);
    }
  }

  const nwObj = {
    global: nwGlobal,
    Window: { get: () => winObj },
    Menu: MockMenu,
    MenuItem: MockMenuItem,
    App: { quit: () => {}, clearCache: () => {} },
    Clipboard: { get: () => ({ set: () => {} }) },
    Screen: {
      Init: () => {},
      get screens() {
        return (
          screens || [
            {
              bounds: { x: 0, y: 0, width: 3840, height: 2160 },
              scaleFactor: currentScreenScale,
            },
          ]
        );
      },
    },
  };

  const sandbox = {
    nw: nwObj,
    process: { versions: { 'nw-flavor': 'normal' } },
    window: windowObj,
    document: {
      documentElement: { style: makeStyle({}) },
      body: {
        style: makeStyle({}),
        addEventListener: (t, fn) => {
          if (!bodyListeners.has(t)) bodyListeners.set(t, []);
          bodyListeners.get(t).push(fn);
        },
        appendChild: () => {},
      },
      visibilityState: 'visible',
      querySelector: sel => elementsBySelector[sel] ?? null,
      querySelectorAll: () => [],
      createElement: () => ({ style: makeStyle({}), appendChild: () => {} }),
      addEventListener: () => {},
      dispatchEvent: () => {},
    },
    localStorage: nwGlobal.localStorage,
    cc: {
      view: {
        _visibleRect: { width: 375, height: 667 },
        _resizeEvent: () => {},
      },
      director: { getScene: () => null },
      game: { pause: () => {}, resume: () => {}, step: () => {} },
      renderer: { render: () => {} },
    },
    XMLHttpRequest: function () {},
    CustomEvent: function () {},
    URL,
    chrome: hasChromeTabs
      ? {
          tabs: {
            update: (_id, opts) => {
              if (onNavigate) onNavigate(opts.url);
            },
          },
          privacy: {
            services: {
              passwordSavingEnabled: {
                get: (_opts, cb) => cb({ levelOfControl: 'not_controllable' }),
              },
            },
          },
          runtime: {},
        }
      : undefined,
    MutationObserver: MockMutationObserver,
    Worker: class {},
    requestAnimationFrame: () => {},
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    console: { log: () => {}, warn: () => {}, error: console.error },
    alert: () => {},
    confirm: () => false,
    require: () => {
      throw new Error('no custom module');
    },
  };
  sandbox.XMLHttpRequest.prototype.open = function () {};

  const scriptCode = fs.readFileSync(path.join(REPO_DIR, 'app/script.js'), 'utf-8');
  vm.runInNewContext(scriptCode, sandbox, { filename: 'app/script.js' });

  return {
    sandbox,
    winObj,
    windowEvents,
    windowObj,
    gameCanvas,
    gameDiv,
    nwGlobal,
    dispatchWindow,
    dispatchBody,
    setWindowSize(w, h) {
      currentUnzoomedW = w;
      currentUnzoomedH = h;
      dispatchWindow('resize', {});
    },
    moveWindow(x, y, newDpr, newScale) {
      winX = x;
      winY = y;
      if (newDpr != null) currentBaseDpr = newDpr;
      if (newScale != null) currentScreenScale = newScale;
      dispatchWindow('resize', {});
    },
    getZoomFactor() {
      return Math.pow(1.2, winZoomLevel);
    },
    async settle(ms = 220) {
      await new Promise(r => setTimeout(r, ms));
    },
  };
}

async function testZoomScenarios() {
  console.log('3) Testing all 10 zoom scenarios in app/script.js...');

  {
    const maxZoomLvl = Math.log(5.0) / Math.log(1.2);
    const sSelector = createSimulation({
      url: 'chrome-extension://test/app/selector.html',
      initialZoomLevel: maxZoomLvl,
    });
    assert.strictEqual(sSelector.winObj.zoomLevel, 0, 'Selector page must reset persisted 500% zoom');

    const sLogin = createSimulation({
      url: 'https://www.dmm.com/service/login',
      initialZoomLevel: maxZoomLvl,
    });
    assert.strictEqual(sLogin.winObj.zoomLevel, 0, 'Login page must reset persisted 500% zoom');

    const sGame = createSimulation({
      url: 'https://gg-client-w.crave-saga.net/index.html',
      initialZoomLevel: maxZoomLvl,
      unzoomedWidth: 750,
      unzoomedHeight: 1334,
      canvasWidth: '375px',
      canvasHeight: '667px',
    });
    assert.strictEqual(sGame.winObj.zoomLevel, 0, 'Game page must reset persisted 500% zoom immediately');
    await sGame.settle(250);
    assert.ok(
      Math.abs(sGame.getZoomFactor() - 749 / 375) < 0.02,
      `Expected ~2.0x after self-heal, got ${sGame.getZoomFactor()}`
    );
  }
  console.log('   [1/10] Persisted +500% zoom self-heal OK');

  {
    const sZero = createSimulation({
      canvasWidth: '0px',
      canvasHeight: '0px',
      unzoomedWidth: 750,
      unzoomedHeight: 1334,
    });
    await sZero.settle(50);
    assert.strictEqual(sZero.winObj.zoomLevel, 0);

    const sEmpty = createSimulation({
      canvasWidth: '',
      canvasHeight: '',
      unzoomedWidth: 750,
      unzoomedHeight: 1334,
    });
    await sEmpty.settle(50);
    assert.strictEqual(sEmpty.winObj.zoomLevel, 0);

    sEmpty.gameCanvas.style.width = '375px';
    sEmpty.gameCanvas.style.height = '667px';
    await sEmpty.settle(200);
    assert.ok(Math.abs(sEmpty.getZoomFactor() - 749 / 375) < 0.02);
  }
  console.log('   [2/10] 0px / empty canvas guard OK');

  {
    const sPct = createSimulation({
      canvasWidth: '100%',
      canvasHeight: '100%',
      divWidth: '',
      divHeight: '',
      unzoomedWidth: 1920,
      unzoomedHeight: 1080,
    });
    await sPct.settle(150);
    assert.strictEqual(sPct.winObj.zoomLevel, 0);
    assert.strictEqual(sPct.gameDiv.style.top, '0px');
  }
  console.log('   [3/10] Percentage canvas (100% without fixed GameDiv) stays at 100% OK');

  {
    const sDivPct = createSimulation({
      canvasWidth: '100%',
      canvasHeight: '100%',
      divWidth: '375px',
      divHeight: '667px',
      unzoomedWidth: 750,
      unzoomedHeight: 1334,
    });
    await sDivPct.settle(200);
    assert.ok(Math.abs(sDivPct.getZoomFactor() - 749 / 375) < 0.02);
  }
  console.log('   [4/10] 100% canvas inside fixed #GameDiv zooms accurately OK');

  {
    const sRapid = createSimulation({
      unzoomedWidth: 750,
      unzoomedHeight: 1334,
      canvasWidth: '375px',
      canvasHeight: '667px',
      asyncDelayMs: 40,
    });
    for (let i = 0; i < 5; i++) {
      sRapid.dispatchWindow('resize', {});
    }
    await sRapid.settle(250);
    assert.ok(
      Math.abs(sRapid.getZoomFactor() - 749 / 375) < 0.02,
      `Expected ~2x, got ${sRapid.getZoomFactor()}`
    );
  }
  console.log('   [5/10] Rapid resize during async IPC has zero runaway spiral OK');

  {
    const cases = [
      [375, 667, 374 / 375],
      [750, 1334, 749 / 375],
      [1920, 1080, 1079 / 667],
      [178, 316, 177 / 375],
    ];
    for (const [w, h, expected] of cases) {
      const s = createSimulation({
        unzoomedWidth: w,
        unzoomedHeight: h,
        canvasWidth: '375px',
        canvasHeight: '667px',
      });
      await s.settle(200);
      assert.ok(
        Math.abs(s.getZoomFactor() - expected) < 0.02,
        `At ${w}x${h}: expected ${expected}, got ${s.getZoomFactor()}`
      );
    }

    const sOrient = createSimulation({
      unzoomedWidth: 1280,
      unzoomedHeight: 720,
      canvasWidth: '375px',
      canvasHeight: '667px',
    });
    await sOrient.settle(200);
    assert.ok(Math.abs(sOrient.getZoomFactor() - 719 / 667) < 0.02);
    sOrient.gameCanvas.style.width = '667px';
    sOrient.gameCanvas.style.height = '375px';
    await sOrient.settle(250);
    assert.ok(
      Math.abs(sOrient.getZoomFactor() - Math.min(1279 / 667, 719 / 375)) < 0.02,
      `Landscape zoom mismatch: ${sOrient.getZoomFactor()}`
    );
  }
  console.log('   [6/10] Multiple resolutions and orientation switch OK');

  {
    for (const dpr of [1.5, 2.0]) {
      const sDpi = createSimulation({
        unzoomedWidth: 750,
        unzoomedHeight: 1334,
        baseDpr: dpr,
        screenScale: dpr,
        canvasWidth: '375px',
        canvasHeight: '667px',
      });
      await sDpi.settle(200);
      assert.ok(Math.abs(sDpi.getZoomFactor() - 749 / 375) < 0.02);
    }

    const screens = [
      { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.0 },
      { bounds: { x: 1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.5 },
    ];
    const sMulti = createSimulation({
      unzoomedWidth: 750,
      unzoomedHeight: 1334,
      baseDpr: 1.0,
      screenScale: 1.0,
      screens,
      canvasWidth: '375px',
      canvasHeight: '667px',
    });
    await sMulti.settle(200);
    const z1 = sMulti.getZoomFactor();
    sMulti.moveWindow(2000, 100, 1.5, 1.5);
    await sMulti.settle(200);
    const z2 = sMulti.getZoomFactor();
    assert.ok(Math.abs(z1 - z2) < 0.02, `Monitor DPI change caused zoom drift: ${z1} -> ${z2}`);
  }
  console.log('   [7/10] HiDPI and multi-monitor DPI switch OK');

  {
    const sMin = createSimulation({
      unzoomedWidth: 750,
      unzoomedHeight: 1334,
      canvasWidth: '375px',
      canvasHeight: '667px',
    });
    await sMin.settle(200);
    const before = sMin.getZoomFactor();
    sMin.setWindowSize(0, 0);
    await sMin.settle(100);
    assert.ok(Number.isFinite(sMin.winObj.zoomLevel));
    sMin.setWindowSize(750, 1334);
    await sMin.settle(200);
    assert.ok(Math.abs(sMin.getZoomFactor() - before) < 0.02);
  }
  console.log('   [8/10] Minimized window (0x0) and restore OK');

  {
    const sRatchet = createSimulation({
      unzoomedWidth: 900,
      unzoomedHeight: 600,
      canvasWidth: '600px',
      canvasHeight: '400px',
    });
    await sRatchet.settle(200);
    assert.ok(sRatchet.getZoomFactor() > 1.4, 'Should zoom in initially');
    sRatchet.gameCanvas.style.width = '400px';
    sRatchet.gameCanvas.style.height = '267px';
    await sRatchet.settle(200);
    assert.strictEqual(sRatchet.winObj.zoomLevel, 0, 'Ratchet breaker must reset zoomLevel to 0');

    sRatchet.gameCanvas.style.width = '600px';
    sRatchet.gameCanvas.style.height = '400px';
    sRatchet.dispatchBody('keydown', { key: '0', ctrlKey: true, preventDefault: () => {} });
    await sRatchet.settle(220);
    assert.strictEqual(sRatchet.getZoomFactor(), 1, 'Ctrl+0 must hold 100%');
    const dataMenu = sRatchet.nwGlobal.engine.menu.items.find(i => i.label === 'Data').submenu;
    dataMenu.items.find(i => i.label === 'Auto-fit to window').click();
    await sRatchet.settle(220);
    assert.ok(sRatchet.getZoomFactor() > 1.4, 'Auto-fit must restore zoom scaling');
  }
  console.log('   [9/10] Responsive canvas ratchet breaker & Ctrl+0 reset OK');

  {
    let navigatedTo = null;
    const sOther = createSimulation({
      url: 'https://www.dmm.com/other/page',
      initialZoomLevel: 3.5,
      hasChromeTabs: false,
      onNavigate: u => {
        navigatedTo = u;
      },
    });
    assert.strictEqual(sOther.winObj.zoomLevel, 0, 'Fallback route must reset zoomLevel to 0');

    const sWrap = createSimulation({
      url: 'https://osapi.dmm.com/gadgets/ifr?app_id=1',
      initialZoomLevel: 3.5,
    });
    assert.strictEqual(sWrap.winObj.zoomLevel, 0, 'Wrapper route must reset zoomLevel to 0');

    const sChange = createSimulation({
      url: 'https://gg-client-w.crave-saga.net/index.html',
      unzoomedWidth: 750,
      unzoomedHeight: 1334,
      canvasWidth: '375px',
      canvasHeight: '667px',
      hasChromeTabs: false,
      onNavigate: u => {
        navigatedTo = u;
      },
    });
    await sChange.settle(200);
    assert.ok(sChange.winObj.zoomLevel > 1);
    const changeItem = sChange.nwGlobal.engine.menu.items.find(i => i.label === 'Change provider');
    changeItem.click();
    assert.strictEqual(sChange.winObj.zoomLevel, 0, 'changeProvider must reset zoomLevel to 0');
    assert.ok(navigatedTo && navigatedTo.includes('reselect=1'));
  }
  console.log('   [10/10] Non-game routes & changeProvider zoom reset OK');

  {
    const windowSize = { unzoomedWidth: 1280, unzoomedHeight: 900 };
    const s = createSimulation(windowSize);
    await s.settle(200);
    assert.ok(s.getZoomFactor() > 1.2);
    const dataMenu = s.nwGlobal.engine.menu.items.find(i => i.label === 'Data').submenu;
    dataMenu.items.find(i => i.label === 'Reset zoom').click();
    s.gameCanvas.style.width = '160px';
    s.gameCanvas.style.height = '120px';
    s.setWindowSize(1360, 960);
    await s.settle(250);
    assert.strictEqual(s.getZoomFactor(), 1, 'Reset must hold after reflow and resize');
    assert.strictEqual(s.gameDiv.style.top, '0px');

    const manualZoomProviders = s.nwGlobal.manualZoomProviders;
    const reopened = createSimulation({ ...windowSize, manualZoomProviders, initialZoomLevel: 3 });
    const fanza = createSimulation({
      ...windowSize, manualZoomProviders, provider: 'Crave Saga X (FANZA GAMES)',
    });
    await reopened.settle(250);
    assert.strictEqual(reopened.getZoomFactor(), 1, 'Reset must hold after reopening DMM');
    assert.ok(fanza.getZoomFactor() > 1.2, 'Other providers must keep automatic scaling');
    const reopenedData = reopened.nwGlobal.engine.menu.items.find(i => i.label === 'Data').submenu;
    reopenedData.items.find(i => i.label === 'Auto-fit to window').click();
    await reopened.settle(250);
    assert.ok(reopened.getZoomFactor() > 1.2, 'Explicit Auto-fit must clear the override');
  }
  console.log('   Reset and Auto-fit menus, game reopen, and provider isolation OK');

  {
    const s = createSimulation({
      unzoomedWidth: 1280, unzoomedHeight: 900, canvasWidth: '160px', canvasHeight: '120px',
    });
    await s.settle(250);
    assert.strictEqual(s.getZoomFactor(), 1, 'Tiny canvas must not trigger 500% zoom');
    s.gameCanvas.style.width = '375px';
    s.gameCanvas.style.height = '667px';
    await s.settle(250);
    assert.ok(s.getZoomFactor() > 1.2 && s.getZoomFactor() < 2, 'Recover from tiny layout');
  }
  console.log('   Tiny placeholder canvas and recovery OK');

  {
    const options = { unzoomedWidth: 900, unzoomedHeight: 700 };
    const simulation = createSimulation(options);
    const { winObj, nwGlobal } = simulation;
    const menuItems = sim => sim.nwGlobal.engine.menu.items;
    const lockItem = sim => menuItems(sim).find(i => i.label === 'Lock window size');
    const fullscreenItem = menuItems(simulation).find(i => i.label === 'Fullscreen');
    assert.ok(lockItem(simulation), 'Window size lock must appear in the game menu');
    assert.equal(lockItem(simulation).checked, false);
    const bounds = [winObj.width, winObj.height];
    const zoom = winObj.zoomLevel;
    lockItem(simulation).click();
    assert.equal(winObj.resizable, false);
    assert.equal(lockItem(simulation).checked, true);
    assert.deepEqual([winObj.width, winObj.height], bounds);
    assert.equal(winObj.zoomLevel, zoom);
    assert.equal(fullscreenItem.enabled, false);
    simulation.dispatchBody('keydown', { key: 'f' });
    assert.equal(winObj.isFullscreen, false);
    fullscreenItem.click();
    assert.equal(winObj.isFullscreen, false);

    const reopened = createSimulation({ ...options, windowSizeLocked: nwGlobal.windowSizeLocked });
    assert.equal(lockItem(reopened).checked, true, 'A new game page must reflect the same window lock');
    lockItem(reopened).click();
    assert.equal(reopened.winObj.resizable, true);
    assert.equal(lockItem(reopened).checked, false);
    reopened.dispatchBody('keydown', { key: 'f' });
    assert.equal(reopened.winObj.isFullscreen, true);

    const full = createSimulation({ ...options, fullscreen: true });
    assert.equal(lockItem(full).enabled, false);
    lockItem(full).click();
    assert.equal(full.winObj.resizable, true, 'Fullscreen cannot be locked as a window size');
    full.winObj.isFullscreen = false;
    full.windowEvents.get('restore')();
    assert.equal(lockItem(full).enabled, true);
  }
  console.log('   Window size lock, navigation, fullscreen and unlock OK');
}

(async () => {
  await testDependencies();
  await testCacheProxy();
  await testZoomScenarios();
  console.log('ALL VERIFICATION CHECKS PASSED!');
  process.exit(0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
