const assert = require('assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const REPO_DIR = path.resolve(__dirname, '..');
const NW_BIN = process.env.NW_BIN;

if (!NW_BIN || !fs.existsSync(NW_BIN)) {
  console.error(
    `NW_BIN environment variable must point to an existing NW.js binary (got: ${NW_BIN || '<unset>'})`
  );
  process.exit(1);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(err => (err ? reject(err) : resolve(port)));
    });
    srv.on('error', reject);
  });
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8')));
          } catch (e) {
            reject(e);
          }
        });
      })
      .on('error', reject);
  });
}

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http
      .get(url, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ statusCode: res.statusCode, body: Buffer.concat(chunks) }));
      })
      .on('error', reject);
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.exceptions = [];
    this.consoleErrors = [];
    this.openPromise = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.exceptions.push(msg.params);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.consoleErrors.push(msg.params);
      }
    });
  }

  async connect() {
    await this.openPromise;
    await this.send('Runtime.enable');
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `CDP eval exception: ${res.exceptionDetails.text} ${JSON.stringify(res.exceptionDetails.exception || {})}`
      );
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function waitForTarget(cdpPort, predicate, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const targets = await fetchJson(`http://127.0.0.1:${cdpPort}/json`);
      const found = targets.find(predicate);
      if (found) return found;
    } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error('Timed out waiting for CDP target');
}

(async () => {
  const cacheDir = path.join(REPO_DIR, 'cache');
  const cacheExisted = fs.existsSync(cacheDir);
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'csc-nw-profile-'));
  const cdpPort = await getFreePort();

  const mockGameServer = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    if (req.url === '/game-fixed') {
      res.end(
        '<!doctype html><html><body><div id="GameDiv"><canvas id="GameCanvas" style="width: 375px; height: 667px;"></canvas></div></body></html>'
      );
    } else if (req.url === '/game-pct') {
      res.end(
        '<!doctype html><html><body><div id="GameDiv"><canvas id="GameCanvas" style="width: 100%; height: 100%;"></canvas></div></body></html>'
      );
    } else if (req.url === '/game-zero') {
      res.end(
        '<!doctype html><html><body><div id="GameDiv"><canvas id="GameCanvas" style="width: 0px; height: 0px;"></canvas></div></body></html>'
      );
    } else {
      res.end('<!doctype html><html><body>OK</body></html>');
    }
  });
  await new Promise(resolve => mockGameServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockGameServer.address().port;

  const nwArgs = [
    '--no-sandbox',
    '--disable-gpu',
    '--remote-debugging-address=127.0.0.1',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${userDataDir}`,
    REPO_DIR,
  ];
  const useXvfb = process.platform === 'linux' && !process.env.NO_XVFB;
  const spawnCmd = useXvfb ? 'xvfb-run' : NW_BIN;
  const spawnArgs = useXvfb ? ['-a', '-s', '-screen 0 1920x1080x24', NW_BIN, ...nwArgs] : nwArgs;

  let stdout = '';
  let stderr = '';
  const child = spawn(spawnCmd, spawnArgs, { detached: true });

  child.stdout.on('data', d => {
    stdout += d.toString();
  });
  child.stderr.on('data', d => {
    stderr += d.toString();
  });

  let cdp = null;
  try {
    const selectorTarget = await waitForTarget(
      cdpPort,
      t => t.type === 'page' && typeof t.url === 'string' && t.url.includes('selector.html')
    );
    console.log('Connected to selector target:', selectorTarget.url);

    cdp = new CDPClient(selectorTarget.webSocketDebuggerUrl);
    await cdp.connect();

    const bootState = await cdp.eval(`(() => ({
      proxyPort: nw.global.resourceProxyPort,
      hasNotifier: typeof nw.global.notifier?.notify === 'function',
      hasDateTime: typeof nw.global.DateTime?.local === 'function',
      hasMsgpack: typeof nw.global.msgpack?.decode === 'function',
      zoomLevel: nw.Window.get().zoomLevel,
      dpr: window.devicePixelRatio,
      innerW: window.innerWidth,
      innerH: window.innerHeight
    }))()`);
    console.log('Boot state in NW.js:', bootState);

    assert.ok(bootState.proxyPort > 0, 'resourceProxyPort must be > 0');
    assert.strictEqual(bootState.hasNotifier, true, 'notifier.notify must be a function');
    assert.strictEqual(bootState.hasDateTime, true, 'DateTime.local must be a function');
    assert.strictEqual(bootState.hasMsgpack, true, 'msgpack.decode must be a function');
    assert.strictEqual(bootState.zoomLevel, 0, 'selector.html zoomLevel must be 0');

    // Exercise NW.js's real cookie store in the disposable smoke-test profile.
    const cookieChecks = await cdp.eval(`(async () => {
      const cookies = nw.Window.get().cookies;
      const controller = nw.global.regionCookie;
      const results = [];
      for (const [provider, domain] of [['dmm', 'dmm.com'], ['fanza', 'dmm.co.jp']]) {
        const read = () => new Promise(resolve => cookies.getAll({
          domain, name: 'ckcy_remedied_check'
        }, resolve));
        await controller.start(cookies, true, provider);
        results.push((await read()).some(c => c.value === 'ec_mrnhbtk'));
        await controller.start(cookies, false, provider);
        results.push((await read()).length === 0);
      }
      controller.stop();
      return results;
    })()`);
    assert.deepStrictEqual(cookieChecks, [true, true, true, true], 'DMM and FANZA cookie setup and cleanup');

    const proxyProbe = await httpGet(`http://localhost:${bootState.proxyPort}/resources/test`);
    assert.strictEqual(
      proxyProbe.statusCode,
      404,
      'Proxy server should answer 404 without resourceHost'
    );

    const allTargets = await fetchJson(`http://127.0.0.1:${cdpPort}/json`);
    console.log(
      'Active CDP targets:',
      allTargets.map(t => `${t.type}:${t.url}`)
    );

    await cdp.eval(`(() => {
      nw.global.provider = 'Crave Saga (DMM)';
      nw.global.gameRegex = [/^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/game/];
      nw.global.cacheLoader = false;
      const w = nw.Window.get();
      w.resizeTo(750, 1334);
    })()`);
    await new Promise(r => setTimeout(r, 300));

    await cdp.eval(`window.location.href = 'http://127.0.0.1:${mockPort}/game-fixed'`);
    await new Promise(r => setTimeout(r, 500));
    const fixedState = await cdp.eval(`(() => ({
      url: window.location.href,
      zoomLevel: nw.Window.get().zoomLevel,
      zoomFactor: Math.pow(1.2, nw.Window.get().zoomLevel),
      dpr: window.devicePixelRatio,
      innerW: window.innerWidth,
      innerH: window.innerHeight
    }))()`);
    console.log('Game fixed-canvas state in NW.js:', fixedState);
    assert.ok(
      fixedState.zoomFactor > 1.3 && fixedState.zoomFactor < 2.2,
      `Expected ~1.8-2.0x zoom for fixed 375x667 canvas, got ${fixedState.zoomFactor}`
    );

    await cdp.eval(`window.location.href = 'http://127.0.0.1:${mockPort}/game-pct'`);
    await new Promise(r => setTimeout(r, 400));
    const pctState = await cdp.eval(`(() => ({
      url: window.location.href,
      zoomLevel: nw.Window.get().zoomLevel,
      zoomFactor: Math.pow(1.2, nw.Window.get().zoomLevel)
    }))()`);
    console.log('Game 100%-canvas state in NW.js:', pctState);
    assert.ok(
      Math.abs(pctState.zoomLevel) < 0.02,
      `Expected ~0 zoomLevel for 100% canvas, got ${pctState.zoomLevel}`
    );

    await cdp.eval(`window.location.href = 'http://127.0.0.1:${mockPort}/game-zero'`);
    await new Promise(r => setTimeout(r, 400));
    const zeroState = await cdp.eval(`(() => ({
      url: window.location.href,
      zoomLevel: nw.Window.get().zoomLevel,
      zoomFactor: Math.pow(1.2, nw.Window.get().zoomLevel)
    }))()`);
    console.log('Game 0px-canvas state in NW.js:', zeroState);
    assert.ok(Number.isFinite(zeroState.zoomLevel) && Math.abs(zeroState.zoomLevel) < 0.02);

    await cdp.eval(`(() => {
      nw.Window.get().zoomLevel = Math.log(5.0) / Math.log(1.2);
    })()`);
    await new Promise(r => setTimeout(r, 150));
    await cdp.eval(`window.location.href = 'http://127.0.0.1:${mockPort}/game-fixed'`);
    await new Promise(r => setTimeout(r, 500));
    const healedState = await cdp.eval(`(() => ({
      zoomLevel: nw.Window.get().zoomLevel,
      zoomFactor: Math.pow(1.2, nw.Window.get().zoomLevel),
      dpr: window.devicePixelRatio,
      innerW: window.innerWidth,
      innerH: window.innerHeight
    }))()`);
    console.log('Healed from +500% state in NW.js:', healedState);
    assert.ok(
      healedState.zoomFactor > 1.3 && healedState.zoomFactor < 2.2,
      `Expected self-heal from 500% to ~1.8-2.0x, got ${healedState.zoomFactor}`
    );

    const windowLockState = await cdp.eval(`(() => {
      const win = nw.Window.get();
      const bounds = [win.width, win.height, win.zoomLevel];
      const menu = nw.global.engine.menu.items;
      const lock = menu.find(item => item.label === 'Lock window size');
      const fullscreen = menu.find(item => item.label === 'Fullscreen');
      lock.click();
      const locked = [lock.checked, fullscreen.enabled, nw.global.windowSizeLocked];
      const lockedBounds = [win.width, win.height, win.zoomLevel];
      lock.click();
      return { bounds, locked, lockedBounds, unlocked: [lock.checked, fullscreen.enabled] };
    })()`);
    assert.deepStrictEqual(windowLockState.locked, [true, false, true]);
    assert.deepStrictEqual(windowLockState.lockedBounds, windowLockState.bounds);
    assert.deepStrictEqual(windowLockState.unlocked, [false, true]);
    console.log('Window size menu lock/unlock in NW.js:', windowLockState);

    assert.strictEqual(
      cdp.exceptions.length,
      0,
      `Unexpected CDP exceptions: ${JSON.stringify(cdp.exceptions)}`
    );

    const fatalPatterns = ['Cannot find module', 'ERR_REQUIRE_ESM', 'ReferenceError', 'TypeError'];
    for (const pat of fatalPatterns) {
      assert.strictEqual(stderr.includes(pat), false, `Found "${pat}" in NW.js stderr:\n${stderr}`);
      assert.strictEqual(stdout.includes(pat), false, `Found "${pat}" in NW.js stdout:\n${stdout}`);
    }

    console.log('REAL NW.JS SMOKE TEST PASSED!');
    process.exitCode = 0;
  } finally {
    cdp?.close();
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {}
    try {
      mockGameServer.close();
    } catch {}
    fs.rmSync(userDataDir, { recursive: true, force: true });
    if (!cacheExisted) {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
    if (process.exitCode !== 0) {
      console.log('--- NW.js stdout/stderr summary (last 30 lines) ---');
      console.log((stdout + '\n' + stderr).split('\n').slice(-30).join('\n'));
    }
  }
  process.exit(0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
