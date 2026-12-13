// @ts-check
const fs = require('fs');
const path = require('path');

const isDev = process.versions['nw-flavor'] === 'sdk';
const hasReleaseDir = isDev && fs.existsSync(path.resolve('./release/app/ini.js'));

const iniPath = hasReleaseDir
  ? path.resolve('./release/app/ini')
  : fs.existsSync(path.join(__dirname, 'app', 'ini.js'))
    ? path.join(__dirname, 'app', 'ini')
    : path.join(__dirname, 'ini');
const cachePath = hasReleaseDir
  ? path.resolve('./release/app/cache')
  : fs.existsSync(path.join(__dirname, 'app', 'cache.js'))
    ? path.join(__dirname, 'app', 'cache')
    : path.join(__dirname, 'cache');
const ini = require(iniPath);
const icon = hasReleaseDir ? './release/app/icon.png' : './app/icon.png';

const selector = hasReleaseDir ? 'release/app/selector.html' : 'app/selector.html';
const notifierSpec = hasReleaseDir
  ? path.resolve('./release/node_modules/node-notifier')
  : 'node-notifier';
const luxonSpec = hasReleaseDir ? path.resolve('./release/node_modules/luxon') : 'luxon';
const msgpackSpec = hasReleaseDir
  ? path.resolve('./release/node_modules/@msgpack/msgpack')
  : '@msgpack/msgpack';

/** @type {any} */
var anyGlobal = nw.global;

async function init() {
  anyGlobal.notifier = require(notifierSpec);
  anyGlobal.DateTime = require(luxonSpec).DateTime;
  anyGlobal.msgpack = require(msgpackSpec);
  anyGlobal.iconPath = icon;

  /** @type {any} */
  let config = {};

  for (const configFile of [
    './config.ini',
    path.join(__dirname, 'config.ini'),
    path.resolve(__dirname, '..', 'config.ini'),
  ]) {
    try {
      if (fs.existsSync(configFile)) {
        config = ini.parse(fs.readFileSync(configFile, 'utf-8'));
        break;
      }
    } catch {}
  }

  let cache = null;

  if (!config.nocache) {
    cache = require(cachePath);
  }

  let proxyUrl = null;
  let proxyHost = config.proxy?.host;
  let proxyPort = config.proxy?.port;

  if (proxyHost && proxyPort) {
    proxyUrl = `${proxyHost}:${proxyPort}`;
    if (config.proxy.username) {
      const username = encodeURIComponent(config.proxy.username);
      let auth = username;

      if (config.proxy.password) {
        const password = encodeURIComponent(config.proxy.password);
        auth = `${username}:${password}`;
      }

      proxyUrl = `${auth}@${proxyUrl}`;
    }
    nw.App.setProxyConfig(proxyUrl, '');
  }

  if (cache) {
    if (proxyUrl) {
      const httpProxy = `http://${proxyUrl}`;
      process.env.HTTP_PROXY = httpProxy;
      process.env.HTTPS_PROXY = httpProxy;
    }
    await cache.setup();
  }

  anyGlobal.config = config;
  const { createRegionController } = require(path.join(path.dirname(iniPath), 'region-cookie'));
  const api = globalThis.chrome;
  anyGlobal.regionCookie = createRegionController(api?.webRequest, api?.runtime, api?.cookies);

  const providerStateFile = path.join(nw.App.dataPath, 'provider-success.flag');
  anyGlobal.getProviderSuccess = () => {
    try {
      return fs.existsSync(providerStateFile);
    } catch {
      return false;
    }
  };
  anyGlobal.setProviderSuccess = ok => {
    try {
      if (ok) {
        fs.writeFileSync(providerStateFile, '1');
      } else {
        fs.rmSync(providerStateFile, { force: true });
      }
    } catch {}
  };

  /** @type {nw.Window?} */
  let theWindow = null;

  let hidden = false;

  anyGlobal.show = () => {
    if (!theWindow) return;
    theWindow.show();
    hidden = false;
  };

  anyGlobal.hide = () => {
    if (!theWindow) return;
    theWindow.hide();
    hidden = true;
  };

  anyGlobal.toggle = () => {
    if (hidden) {
      anyGlobal.show();
    } else {
      anyGlobal.hide();
    }
  };

  if (config.tray) {
    // @ts-ignore
    anyGlobal.tray = new nw.Tray({ title: 'Crave Saga', tooltip: 'Crave Saga', icon });
    anyGlobal.tray.on('click', () => {
      anyGlobal.toggle();
    });
    if (anyGlobal.menu) {
      anyGlobal.tray.menu = anyGlobal.menu;
    }
  }

  nw.Window.open(selector, { title: 'Crave Saga', id: 'CraveSaga', icon }, function (win) {
    win.setMinimumSize(178, 316);
    try {
      win.zoomLevel = 0;
    } catch {}
    theWindow = win;

    win.on('close', () => {
      if (cache) {
        cache.dispose();
      }
      nw.App.quit();
    });
  });

  nw.App.on('open', cmdline => {
    anyGlobal.show();
  });
}

init().catch(err => console.error('[CSC] Failed to initialize:', err));
