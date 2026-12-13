const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isDmmGamePage, withRegionCookie, syncRegionCookie, removeRegionCookie } = require('../app/region-cookie');

test('restricts the override to HTTPS dmm.co.jp region gate and game pages', () => {
  for (const url of ['https://games.dmm.co.jp/game/cravesagax',
    'https://games.dmm.co.jp/top/zh-CHT', 'https://play.games.dmm.co.jp/game/123',
    'https://special.dmm.co.jp/not-available-in-your-region/',
    'https://www.dmm.co.jp/netgame']) assert.equal(isDmmGamePage(url), true, url);
  for (const url of ['https://evil-dmm.co.jp/netgame/', 'https://dmm.co.jp.evil.com/netgame',
    'http://games.dmm.co.jp/game/cravesagax',
    'https://accounts.dmm.co.jp/service/login/password',
    'https://special.dmm.co.jp/other', 'https://www.dmm.com/netgame',
    'https://www.dmm.co.jp/']) {
    assert.equal(isDmmGamePage(url), false, url);
  }
});

test('replaces only the region flag in the outgoing Cookie header', () => {
  assert.equal(withRegionCookie('sid=abc; ckcy_remedied_check=ktkrt_argt; theme=dark'),
    'ckcy_remedied_check=ec_mrnhbtk; sid=abc; theme=dark');
  assert.equal(withRegionCookie('CKCY_REMEDIED_CHECK=old; ckcy_remedied_check=other; ckcy=0'),
    'ckcy_remedied_check=ec_mrnhbtk; ckcy=0');
  assert.equal(withRegionCookie(), 'ckcy_remedied_check=ec_mrnhbtk');
});

test('updates the stored DMM region cookie without changing unrelated cookies', async () => {
  const items = [
    { name: 'ckcy_remedied_check', value: 'ktkrt_argt', domain: '.dmm.co.jp', path: '/',
      secure: true, httpOnly: false, sameSite: 'unspecified', session: true },
    { name: 'ckcy_remedied_check', value: 'other', domain: '.notdmm.co.jp', path: '/', session: true },
  ];
  const calls = [];
  const cookies = {
    get: async () => items,
    set: async (details) => { calls.push(details); items[0].value = details.value; },
    remove: async (url, name) => calls.push({ url, name }),
  };
  await syncRegionCookie(cookies);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].domain, '.dmm.co.jp');
  assert.equal(calls[0].value, 'ec_mrnhbtk');
  assert.equal(calls[0].expirationDate, undefined);
  await syncRegionCookie(cookies);
  assert.equal(calls.length, 1, 'already-correct cookie should not be rewritten');
  await removeRegionCookie(cookies);
  assert.deepEqual(calls[1], { url: 'https://dmm.co.jp/', name: 'ckcy_remedied_check' });
});

test('creates a shared .dmm.co.jp cookie when none exists', async () => {
  let created;
  await syncRegionCookie({ get: async () => [], set: async (details) => { created = details; } });
  assert.equal(created.domain, '.dmm.co.jp');
  assert.equal(created.path, '/');
  assert.equal(created.value, 'ec_mrnhbtk');
});

test('creates a shared cookie even when a host-only region cookie exists', async () => {
  const calls = [];
  await syncRegionCookie({
    get: async () => [{ name: 'ckcy_remedied_check', value: 'ktkrt_argt',
      domain: 'special.dmm.co.jp', path: '/', session: true }],
    set: async (details) => { calls.push(details); },
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].domain, '.dmm.co.jp');
  assert.equal(calls[1].domain, 'special.dmm.co.jp');
});

test('NW.js synchronizes FANZA changes and detaches both listeners on provider switch', async () => {
  const { createRegionController } = require('../app/region-cookie');
  function event() {
    return {
      addListener(fn) { this.fn = fn; },
      hasListener(fn) { return this.fn === fn; },
      removeListener(fn) { if (this.fn === fn) delete this.fn; },
    };
  }
  const headers = event();
  const controller = createRegionController({ onBeforeSendHeaders: headers });
  let stored;
  const cookies = {
    onChanged: event(),
    getAll(filter, done) { done(stored ? [stored] : []); },
    set(details, done) { stored = details; done(details); },
    remove(details, done) { assert.equal(details.name, stored.name); stored = undefined; done(details); },
  };
  await controller.start(cookies, true, 'fanza');
  assert.equal(stored.value, 'ec_mrnhbtk');
  const requestHeaders = [{ name: 'cookie', value: 'sid=abc' }];
  assert.deepEqual(headers.fn({ url: 'https://play.games.dmm.com/game/cravesaga/', requestHeaders }), {});
  headers.fn({ url: 'https://play.games.dmm.co.jp/game/cravesagax', requestHeaders });
  assert.equal(requestHeaders[0].value, 'ckcy_remedied_check=ec_mrnhbtk; sid=abc');
  stored.value = 'changed';
  cookies.onChanged.fn({ cookie: stored, removed: false });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stored.value, 'ec_mrnhbtk');
  controller.stop();
  assert.equal(headers.fn, undefined);
  assert.equal(cookies.onChanged.fn, undefined);
  await controller.start(cookies, false, 'fanza');
  assert.equal(stored, undefined);
});

test('DMM uses its own cookie domain and excludes FANZA and login pages', async () => {
  const writes = [];
  await syncRegionCookie({
    get: async () => [{ domain: '.dmm.co.jp', name: 'ckcy_remedied_check', value: 'other' }],
    set: async details => writes.push(details),
  }, 'dmm.com');
  assert.deepEqual(writes.map(item => item.domain), ['.dmm.com']);
  assert.equal(isDmmGamePage('https://play.games.dmm.com/game/cravesaga/', 'dmm.com'), true);
  assert.equal(isDmmGamePage('https://play.games.dmm.co.jp/game/cravesagax', 'dmm.com'), false);
  assert.equal(isDmmGamePage('https://accounts.dmm.com/login', 'dmm.com'), false);
});
