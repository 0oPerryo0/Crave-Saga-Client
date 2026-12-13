const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const script = fs.readFileSync(path.join(__dirname, '../app/script.js'), 'utf8');

function boot({ provider, frames, entryOverride, profile }) {
  const isDmm = provider === 'DMM';
  const entry = entryOverride ?? (isDmm
    ? 'https://portal.example/game/cravesaga/'
    : 'https://portal.example/game/cravesagax');
  const navigations = [];
  const raf = [];
  const mutations = [];
  const document = {
    body: { style: {}, addEventListener() {} },
    documentElement: { style: {} },
    getElementById() {
      return {
        style: {},
        set innerHTML(value) { mutations.push(['clear root', value]); },
      };
    },
    querySelector() { return frames[0] ?? null; },
    querySelectorAll() { return frames; },
    write(value) { mutations.push(['document.write', value]); },
  };
  const window = {
    document,
    stop() { mutations.push(['window.stop']); },
    location: {
      get href() { return entry; },
      set href(url) { navigations.push(url); },
    },
  };
  vm.runInNewContext(script, {
    nw: {
      global: profile ?? {
        provider: isDmm ? 'Crave Saga (DMM)' : 'Crave Saga X (FANZA GAMES)',
        pageRegex: /\/game\/cravesagax?\/?$/,
        gameRegex: /^https:\/\/game\.example\//,
      },
      Window: { get: () => ({ zoomLevel: 0 }) },
    },
    process: { versions: {} },
    window,
    document,
    XMLHttpRequest: class XMLHttpRequest {},
    requestAnimationFrame: fn => raf.push(fn),
  });
  return { navigations, mutations, raf };
}

test('DMM handoff navigates once without rewriting the provider document', () => {
  const first = { src: 'https://game.example/first', contentDocument: { readyState: 'complete' } };
  const second = { src: 'https://game.example/second', contentDocument: { readyState: 'complete' } };
  const state = boot({ provider: 'DMM', frames: [first, second] });
  first.onload?.();
  second.onload?.();
  for (const fn of state.raf.slice()) fn();
  assert.deepEqual(state.navigations, [first.src]);
  assert.deepEqual(state.mutations, []);
});

test('FANZA handoff still handles a game frame whose document cannot be read', () => {
  const unrelated = {
    src: 'https://support.example/help',
    contentDocument: { readyState: 'complete' },
  };
  const game = {
    src: 'https://game.example/fanza',
    get contentDocument() { throw new Error('Cross-origin document'); },
  };
  const state = boot({ provider: 'FANZA', frames: [unrelated, game] });
  assert.deepEqual(state.navigations, []);
  game.onload();
  game.onload();
  for (const fn of state.raf.slice()) fn();
  assert.deepEqual(state.navigations, [game.src]);
  assert.deepEqual(state.mutations, []);
});

const selectorHtml = fs.readFileSync(path.join(__dirname, '../app/selector.html'), 'utf8');
const selectorScript = selectorHtml.match(/<script>([\s\S]*?)<\/script>/)[1];

function selectProvider(options = {}) {
  const globals = { regionCookie: { stop() {} } };
  const storage = new Map();
  const context = vm.createContext({
    URL,
    document: { querySelector: () => ({ addEventListener() {} }) },
    window: { location: { href: 'chrome-extension://app/app/selector.html?reselect=1' } },
    nw: {
      global: globals,
      Window: { get: () => ({ zoomLevel: 0 }) },
      Menu: class Menu { append() {} },
      MenuItem: class MenuItem {},
    },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    ...options,
  });
  vm.runInContext(selectorScript, context);
  return {
    choose(name) {
      vm.runInContext(name + '()', context);
      assert.equal(storage.get('defaultProvider'), name);
      assert.equal(context.window.location.href, globals.entryUrl);
      return { ...globals };
    },
  };
}

const additionalProviders = [
  ['erolabs', 'https://www.ero-labs.com/game.html?id=47', 'https://www.ero-labs.com/login.html',
    'https://www.ero-labs.com/cloud_game.html?id=47', 'https://erolabs-client-en.r.cravesaga.johren.games/index.html'],
  ['johrenSfw', 'https://www.johren.net/games/cravesaga-en/play', 'https://www.johren.net/login',
    'https://www.johren.net/games/cravesaga-en/play', 'https://johren-client-en.g.cravesaga.johren.games/index.html'],
  ['johrenNsfw', 'https://www.johren.games/games/cravesagax-en/play', 'https://www.johren.games/login',
    'https://www.johren.games/games/cravesagax-en/play', 'https://johren-client-en.r.cravesaga.johren.games/index.html'],
  ['nutakuCom', 'https://www.nutaku.com/games/crave-saga/play/', 'https://www.nutaku.com/games/crave-saga/',
    'https://www.nutaku.com/games/crave-saga/play/', 'https://nutaku-client-en.g.cravesaga.johren.games/index.html'],
  ['nutakuNet', 'https://www.nutaku.net/games/crave-saga-x/play/', 'https://www.nutaku.net/games/crave-saga-x/',
    'https://www.nutaku.net/games/crave-saga-x/play/', 'https://nutaku-client-en.r.cravesaga.johren.games/index.html'],
];

for (const [name, entry, login, portal, game] of additionalProviders) {
  test(name + ' keeps its own login and game handoff', () => {
    const profile = selectProvider().choose(name);
    assert.equal(profile.entryUrl, entry);
    assert.ok([profile.loginRegex].flat().some(pattern => pattern.test(login)));
    assert.ok(profile.pageRegex.test(portal));
    const frame = { src: game, contentDocument: { readyState: 'complete' } };
    const state = boot({ provider: name, frames: [frame], entryOverride: portal, profile });
    frame.onload?.();
    assert.deepEqual(state.navigations, [game]);
    assert.deepEqual(state.mutations, []);
  });
}

test('switching from Johren to EROLABS clears the previous provider wrapper', () => {
  const selector = selectProvider();
  assert.ok(selector.choose('johrenSfw').wrapperRegex.length);
  assert.equal(selector.choose('erolabs').wrapperRegex, null);
});

for (const [provider, destination] of [
  ['fanza', 'https://play.games.dmm.co.jp/game/cravesagax'],
  ['dmm', 'https://play.games.dmm.com/game/cravesaga/'],
]) test(provider + ' waits for the region cookie before navigating', async () => {
  const window = { location: { href: 'chrome-extension://app/app/selector.html?reselect=1' } };
  const cookies = {};
  let finish;
  const regionCookie = {
    stop() {},
    start(store, enabled, selected) {
      assert.equal(selected, provider);
      assert.equal(store, cookies);
      assert.equal(enabled, true);
      return new Promise(resolve => { finish = resolve; });
    },
  };
  const context = vm.createContext({
    URL, window,
    nw: {
      global: { regionCookie, config: {} },
      Window: { get: () => ({ cookies }) },
      Menu: class { append() {} }, MenuItem: class {},
    },
    document: { querySelector: () => ({ addEventListener() {} }) },
    localStorage: { getItem() {}, setItem() {}, removeItem() {} },
  });
  vm.runInContext(selectorScript, context);
  const navigation = context[provider]();
  assert.match(window.location.href, /^chrome-extension:/);
  finish();
  await navigation;
  assert.equal(window.location.href, destination);
});
