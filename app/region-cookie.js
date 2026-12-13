// Limit outgoing navigation overrides to the region gate and game pages.
function isDmmGamePage(url, root = 'dmm.co.jp') {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (parsed.protocol !== 'https:') return false;
    if (host === `special.${root}`)
      return /^\/not-available-in-your-region\/?$/.test(parsed.pathname);
    if (host === `play.games.${root}`) return true;
    if (host === `games.${root}`)
      return true;
    return (host === root || host === `www.${root}`) &&
      /^\/netgame(?:\/|$)/.test(parsed.pathname);
  } catch { return false; }
}

function withRegionCookie(cookieHeader = '') {
  const others = String(cookieHeader).split(';').map((part) => part.trim())
    .filter((part) => part && !/^ckcy_remedied_check\s*=/i.test(part));
  return ['ckcy_remedied_check=ec_mrnhbtk', ...others].join('; ');
}

const COOKIE_NAME = 'ckcy_remedied_check';
const COOKIE_VALUE = 'ec_mrnhbtk';

function isDmmRegionCookie(cookie, root) {
  const domain = cookie.domain?.replace(/^\./, '').toLowerCase();
  return cookie.name === COOKIE_NAME &&
    (domain === root || domain?.endsWith('.' + root));
}

function cookieUrl(cookie) {
  return `https://${cookie.domain.replace(/^\./, '')}${cookie.path || '/'}`;
}

async function syncRegionCookie(cookies, root = 'dmm.co.jp') {
  const existing = (await cookies.get({ name: COOKIE_NAME })).filter(cookie => isDmmRegionCookie(cookie, root));
  if (!existing.some((cookie) => !cookie.hostOnly && cookie.domain.replace(/^\./, '').toLowerCase() === root && cookie.path === '/')) {
    await cookies.set({ url: `https://www.${root}/`, domain: "." + root, path: '/',
      name: COOKIE_NAME, value: COOKIE_VALUE, secure: true });
  }
  for (const cookie of existing) {
    if (cookie.value === COOKIE_VALUE) continue;
    await cookies.set({ url: cookieUrl(cookie), ...(cookie.hostOnly ? {} : { domain: cookie.domain }), path: cookie.path,
      name: COOKIE_NAME, value: COOKIE_VALUE, secure: cookie.secure,
      httpOnly: cookie.httpOnly, sameSite: cookie.sameSite,
      ...(cookie.session ? {} : { expirationDate: cookie.expirationDate }) });
  }
}

async function removeRegionCookie(cookies, root = 'dmm.co.jp') {
  const existing = (await cookies.get({ name: COOKIE_NAME })).filter(
    (cookie) => isDmmRegionCookie(cookie, root) && cookie.value === COOKIE_VALUE,
  );
  for (const cookie of existing) await cookies.remove(cookieUrl(cookie), COOKIE_NAME);
}

// NW.js exposes callback-based Chrome cookie APIs on the window.
function createRegionController(webRequest, runtime, backgroundCookies) {
  let root;
  let active = false;
  let store;
  let pending = Promise.resolve();

  function update() {
    const domain = root;
    const target = store;
    const enabled = active;
    const call = (method, details) => new Promise((resolve, reject) => {
      target[method](details, result => {
        const error = runtime?.lastError;
        if (error) reject(new Error(error.message));
        else resolve(result);
      });
    });
    const cookies = {
      get: filter => call('getAll', filter),
      set: details => call('set', details),
      remove: (url, name) => call('remove', { url, name }),
    };
    pending = pending.then(() => {
      if (domain !== root || target !== store || enabled !== active) return;
      return enabled ? syncRegionCookie(cookies, domain) : removeRegionCookie(cookies, domain);
    })
      .catch(() => console.warn('[CSC] DMM/FANZA region cookie update failed'));
    return pending;
  }

  function changed({ cookie, removed }) {
    if (active && !removed && isDmmRegionCookie(cookie, root) && cookie.value !== COOKIE_VALUE) {
      update();
    }
  }

  function beforeSend({ url, requestHeaders }) {
    if (!active || !isDmmGamePage(url, root)) return {};
    const header = requestHeaders.find(item => item.name.toLowerCase() === 'cookie');
    if (header) header.value = withRegionCookie(header.value);
    else requestHeaders.push({ name: 'Cookie', value: withRegionCookie() });
    return { requestHeaders };
  }

  const event = webRequest?.onBeforeSendHeaders;
  return {
    stop() {
      active = false;
      store?.onChanged.removeListener(changed);
      store = undefined;
      if (event?.hasListener(beforeSend)) event.removeListener(beforeSend);
    },
    start(cookies, enabled, provider) {
      this.stop();
      root = provider === 'dmm' ? 'dmm.com' : 'dmm.co.jp';
      store = backgroundCookies ?? cookies;
      active = enabled;
      if (active) {
        store.onChanged.addListener(changed);
        // Some NW.js builds only expose the cookie store.
        try {
          event?.addListener(beforeSend, {
            urls: [`https://*.${root}/*`],
            types: ['main_frame', 'sub_frame'],
          }, ['blocking', 'requestHeaders', 'extraHeaders']);
        } catch {
          console.warn('[CSC] DMM/FANZA request header override unavailable');
        }
      }
      return update();
    },
  };
}

module.exports = { isDmmGamePage, withRegionCookie, syncRegionCookie, removeRegionCookie, createRegionController };
