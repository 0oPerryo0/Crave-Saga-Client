// @ts-check
/** @type {any} */
var cc;
/** @type {any} */
var chrome;
/** @type {any} */
var __custom;
/** @type {any} */
const anyNW = nw;

const notifier = anyNW.global.notifier;
const DateTime = anyNW.global.DateTime;
const msgpack = anyNW.global.msgpack;

//=============================
// Main
//=============================
(function () {
  if (typeof process === 'undefined' || !process) return;

  const isDev = process.versions['nw-flavor'] === 'sdk';
  // @ts-ignore
  if (!anyNW.global.iconPath) {
    // @ts-ignore
    anyNW.global.iconPath = './app/icon.png';
  }
  // @ts-ignore
  const config = anyNW.global.config || {};

  let resizing = false;

  //=============================
  // Helpers
  //=============================
  const info = label => {
    return new anyNW.MenuItem({
      label: label,
      enabled: false,
    });
  };

  const readSettingString = key => {
    return localStorage.getItem(`csc:${key}`);
  };

  const readSettingToggle = key => {
    return localStorage.getItem(`csc:${key}`) === 'true';
  };

  const writeSetting = (key, value) => {
    if (value === undefined) {
      localStorage.removeItem(`csc:${key}`);
    } else {
      localStorage.setItem(`csc:${key}`, value.toString());
    }
  };

  const configToggle = (label, configKey) => {
    const toggle = new anyNW.MenuItem({
      label: label,
      type: 'checkbox',
      checked: readSettingToggle(configKey),
      click: () => {
        writeSetting(configKey, toggle.checked);
      },
    });
    return toggle;
  };

  const checkbox = (key, label, click) => {
    if (click) {
      return new anyNW.MenuItem({
        type: 'checkbox',
        label: label,
        key,
        click,
        checked: false,
      });
    } else {
      return new anyNW.MenuItem({
        type: 'checkbox',
        key,
        label: label,
        checked: false,
      });
    }
  };

  const item = (key, label, click) => {
    if (click) {
      return new anyNW.MenuItem({
        label: label,
        key,
        click,
      });
    } else {
      return new anyNW.MenuItem({
        label: label,
        key,
      });
    }
  };

  const itemMod = (modifiers, key, label, click) => {
    if (click) {
      return new anyNW.MenuItem({
        label: label,
        key,
        modifiers,
        click,
      });
    } else {
      return new anyNW.MenuItem({
        label: label,
        key,
        modifiers,
      });
    }
  };

  function resetWindowZoom() {
    try {
      const win = anyNW.Window.get(null);
      if (win && (win.zoomLevel || 0) !== 0) {
        win.zoomLevel = 0;
      }
    } catch {}
  }

  function changeProvider() {
    resetWindowZoom();
    const selectorUrl = anyNW.global.selector;
    // append reselect=1 search params
    const url = new URL(selectorUrl);
    url.searchParams.set('reselect', '1');

    // @ts-ignore
    const tabId = anyNW.Window.get(null)?.cWindow?.tabs?.[0]?.id;
    if (typeof chrome !== 'undefined' && chrome?.tabs?.update && tabId != null) {
      // @ts-ignore
      chrome.tabs.update(tabId, { url: url.href });
    } else {
      window.location.href = url.href;
    }
  }

  function checkRegex(url, r) {
    if (Array.isArray(r)) {
      for (const regex of r) {
        if (url.match(regex)) {
          return true;
        }
      }
    } else if (r) {
      return url.match(r);
    }
    return false;
  }

  //=============================
  // Login Page
  //=============================
  function processLoginPage() {
    try {
      if (!chrome?.privacy?.services?.passwordSavingEnabled) return;
      chrome.privacy.services.passwordSavingEnabled.get({}, function (details) {
        if (details?.levelOfControl === 'controllable_by_this_extension') {
          chrome.privacy.services.passwordSavingEnabled.set({ value: false }, function () {
            if (chrome.runtime.lastError === undefined) console.log('Disabled password manager');
            else console.log(chrome.runtime.lastError);
          });
        }
      });
    } catch {}
  }

  //=============================
  // WebGL Page
  //=============================
  function processWebGLPage() {
    const frameSelector = '#game_frame, iframe[role="application"]';
    const start = Date.now();
    let navigating = false;

    function checkFrameAndSwitch(iframe) {
      if (navigating || !anyNW?.global?.provider) return false;
      const url = iframe.src;
      if (!checkRegex(url, anyNW.global.wrapperRegex) && !checkRegex(url, anyNW.global.gameRegex)) {
        return false;
      }

      // The load handler and the readiness check can both see the same frame.
      // Leave the provider document intact until the browser commits navigation.
      navigating = true;
      window.location.href = url;
      return true;
    }

    function trySwitchFrame() {
      if (navigating) return;
      for (const iframe of document.querySelectorAll(frameSelector)) {
        iframe.onload = () => checkFrameAndSwitch(iframe);

        let ready = false;
        try {
          const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;
          ready = iframeDoc?.readyState === 'complete';
        } catch {
          // The load handler still works when the document is cross-origin.
        }

        if (ready && checkFrameAndSwitch(iframe)) return;
      }

      if (Date.now() - start <= 5000) requestAnimationFrame(trySwitchFrame);
    }

    trySwitchFrame();
  }

  //=============================
  // Render Control
  //=============================
  let skipRender = false;
  let lowFrameRateMode = 0;
  let backgroundMode = false;
  let lastRenderTime = 0;
  var renderGl = null;

  function stopRender() {
    if (skipRender) return;
    skipRender = true;

    if (renderGl) {
      renderGl.viewport(0, 0, renderGl.drawingBufferWidth, renderGl.drawingBufferHeight);
      renderGl.clearColor(0.0, 0.0, 0.0, 1.0);
      renderGl.clear(renderGl.COLOR_BUFFER_BIT);
    }
  }

  function resumeRender() {
    if (!skipRender) return;
    skipRender = false;
  }

  //=============================
  // Patches
  //=============================
  function disableBackgroundMute() {
    // Dirty hack to disable background mute. Perfer toggle mute.
    // Also disable pause on blur
    /** @type {any} */
    const anywindow = window;
    try {
      if (anywindow.Grobal.SoundManager) {
        anywindow.Grobal.SoundManager.setMuteAll = () => {};
        var originalPause = cc.game.pause;
        // @ts-ignore
        anyNW.global.pauseGame = () => {
          originalPause.apply(cc.game);
        };
        // @ts-ignore
        anyNW.global.resumeGame = () => {
          cc.game.resume();
        };
        // @ts-ignore
        var originalRender = cc.renderer.render;
        cc.renderer.render = function () {
          if (skipRender) return;

          if (!lowFrameRateMode) {
            // use original render if not in low frame rate mode
            originalRender.apply(cc.renderer, arguments);
            return;
          }

          // otherwise lower the render rate
          if (Date.now() - lastRenderTime < lowFrameRateMode) return;
          lastRenderTime = Date.now();
          originalRender.apply(cc.renderer, arguments);
        };
        if (cc?.game) cc.game.pause = () => {};
      } else {
        requestAnimationFrame(disableBackgroundMute);
      }
    } catch {
      requestAnimationFrame(disableBackgroundMute);
    }
  }

  function canvasInitialize(gameCanvas) {
    // Create game canvas context early to force enable preserveDrawingBuffer
    // This allows both ambient background and screenshot to work
    if (gameCanvas) {
        renderGl = gameCanvas.getContext('webgl', {
        alpha: true,
        antialias: false,
        depth: true,
        desynchronized: false,
        powerPreference: 'default',
        premultipliedAlpha: true,
        preserveDrawingBuffer: true,
        stencil: true,
      });
    }
  }

  function createAmbientCanvas(gameDiv, gameCanvas) {
    if (!config.ambient) return;
    if (!gameDiv || !gameCanvas) return;

    if (gameCanvas) {
      gameCanvas.style.boxShadow = '0px 0px 64px black';
    }

    const ambientCanvas = document.createElement('canvas');
    ambientCanvas.id = 'Ambient';
    ambientCanvas.style.position = 'absolute';
    ambientCanvas.style.width = '100%';
    ambientCanvas.style.height = '100%';
    ambientCanvas.style.filter = 'blur(128px) brightness(75%)';
    ambientCanvas.width = 512;
    ambientCanvas.height = 512;
    gameDiv.parentElement.insertBefore(ambientCanvas, gameDiv);

    const ambientCtx = ambientCanvas.getContext('2d');
    if (!ambientCtx) return;

    const drawAmbient = () => {
      try {
        if (!resizing && !backgroundMode && !skipRender) {
          ambientCtx.drawImage(gameCanvas, 0, 0, 512, 512);
        }
      } catch {}
      requestAnimationFrame(drawAmbient);
    };

    requestAnimationFrame(drawAmbient);
    return ambientCanvas;
  }

  let targetBrightness = 100;
  const blackoutHalfBrightness = 65;
  let brightnessSettingTimeout;

  function setBrightness(brightness, delay) {
    if (brightnessSettingTimeout) {
      clearTimeout(brightnessSettingTimeout);
    }
    if (delay === undefined) {
      targetBrightness = brightness;
      brightnessSettingTimeout = undefined;
      return;
    }
    brightnessSettingTimeout = setTimeout(() => {
      targetBrightness = brightness;
    }, delay);
  }

  function blackoutFadeAnimation(gameCanvas, ambientCanvas) {
    let currentBrightness = 100;
    let lastTime = Date.now();

    const brightnessAnimation = () => {
      if (backgroundMode) return;

      const now = Date.now();
      const delta = now - lastTime;
      lastTime = now;

      if (Math.abs(currentBrightness - 100) < 0.01 && targetBrightness <= blackoutHalfBrightness) {
        currentBrightness = blackoutHalfBrightness;
      }

      const diff = targetBrightness - currentBrightness;
      const step = diff * delta * 0.015;

      if (targetBrightness > currentBrightness) {
        currentBrightness = Math.min(currentBrightness + step, targetBrightness);
      } else {
        currentBrightness = Math.max(currentBrightness + step, targetBrightness);
      }

      if (gameCanvas) {
        if (currentBrightness < 0.1) {
          if (gameCanvas.style.filter) {
            gameCanvas.style.filter = '';
          }
          stopRender();
        } else if (Math.abs(targetBrightness - 100) < 0.01) {
          if (gameCanvas.style.filter) gameCanvas.style.filter = '';
          currentBrightness = 100;
          resumeRender();
        } else {
          gameCanvas.style.filter = `brightness(${currentBrightness.toFixed(2)}%)`;
          resumeRender();
        }

        if (ambientCanvas) {
          ambientCanvas.style.filter = `blur(128px) brightness(${(currentBrightness * 0.75).toFixed(
            2
          )}%)`;
        }
      }
      requestAnimationFrame(brightnessAnimation);
    };

    brightnessAnimation();
  }

  function notify(type, options, timeout) {
    if (!readSettingToggle(type)) return;

    const focusOnClick = (_, type) => {
      if (type == 'activate') {
        anyNW.global.show();
      }
    };

    if (timeout) {
      setTimeout(() => {
        notifier.notify(
          {
            title: 'Crave Saga',
            ...options,
            // @ts-ignore
            icon: anyNW.global.iconPath,
            appName: 'Crave Saga',
          },
          focusOnClick
        );
      }, timeout);
    } else {
      notifier.notify(
        {
          title: 'Crave Saga',
          ...options,
          // @ts-ignore
          icon: anyNW.global.iconPath,
          appName: 'Crave Saga',
        },
        focusOnClick
      );
    }
  }

  //=============================
  // Trackers
  //=============================
  function autoParse(content) {
    try {
      if (typeof content === 'string') {
        return JSON.parse(content);
      } else if (typeof content === 'object') {
        return msgpack.decode(Buffer.from(content));
      }
    } catch (e) {
      console.error(e);
    }
    return null;
  }

  // - Master Data (for checking max stamina)
  const masterData = {};

  function processMasterData(data, url) {
    try {
      const masterDataType = url.match(/\/gg\/(.+)\/getMasterData/)?.[1];
      if (masterDataType) {
        masterData[masterDataType] = data;
      }

      processUserMasterData();
    } catch (e) {
      console.error(e);
    }
  }

  function processUserMasterData() {
    try {
      if (userData.hasData) {
        const levelData = masterData.user?.UserMain?.[userData.userLevel - 1];
        if (levelData) {
          userData.staminaMax = levelData.maxStamina;
          userData.battlePointMax = levelData.maxBattlePoint;
          userData.staminaIsFull = userData.staminaValue >= levelData.maxStamina;
          userData.battlePointIsFull = userData.battlePointValue >= levelData.maxBattlePoint;
          userData.hasMasterData = true;
        }
      }
    } catch (e) {
      console.error(e);
    }
  }

  let referenceGameDate = null;
  let referenceTime = null;
  let referenceTimeDiff = null;

  function parseGameDate(date) {
    return DateTime.local(
      parseInt(date.substr(0, 4)),
      parseInt(date.substr(4, 2)),
      parseInt(date.substr(6, 2)),
      parseInt(date.substr(8, 2)),
      parseInt(date.substr(10, 2)),
      parseInt(date.substr(12, 2))
    );
  }

  function systemDateUpdate(systemDate) {
    if (systemDate) {
      referenceGameDate = parseGameDate(systemDate);
      referenceTime = DateTime.local();
      referenceTimeDiff = referenceGameDate.diff(referenceTime);
      console.log('[CSC] Updating time:');
      console.log(`[CSC] - Game time: ${referenceGameDate.toISO()}`);
      console.log(`[CSC] - System time: ${referenceTime.toISO()}`);
    }
  }

  // - Time Tracker

  function updateTime(data) {
    try {
      let systemDate = data?.systemDate;
      systemDateUpdate(systemDate);
    } catch (e) {
      console.log(e);
    }
  }

  // - stamina Tracker
  /** @type {any} */
  let userData = {
    userLevel: 0,
    staminaMax: 0,
    battlePointMax: 0,

    staminaValue: 0,
    staminaRecoverInterval: 180,
    staminaRecoveryDate: null,
    staminaRemainSec: 0,
    staminaBonus: 0,
    staminaIsFull: false,

    battlePointValue: 0,
    battlePointRecoverInterval: 600,
    battlePointRecoveryDate: null,
    battlePointRemainSec: 0,
    battlePointBonus: 0,
    battlePointIsFull: false,

    estimatedstamina: 0,
    estimatedstaminaRemainSec: 0,
    estimatedBattlePoint: 0,
    estimatedBattlePointRemainSec: 0,

    hasData: false,
    hasMasterData: false,
  };

  function updateUser(data) {
    try {
      // Update Time
      let user = data.user;

      // Update User Level and stamina
      if (!user) return;
      let systemDate = user?.systemDate;
      systemDateUpdate(systemDate);

      userData.userLevel = user.level;

      userData.staminaValue = user.staminaValue;
      userData.staminaBonus = user.staminaBonus;
      userData.staminaRecoveryDate = parseGameDate(user.staminaRecoveryDate);
      userData.staminaRemainSec = user.staminaRemainSec;
      userData.battlePointValue = user.battlePointValue;
      userData.battlePointBonus = user.battlePointBonus;
      userData.battlePointRecoveryDate = parseGameDate(user.battlePointRecoveryDate);
      userData.battlePointRemainSec = user.battlePointRemainSec;
      userData.hasData = true;

      const levelData = masterData.user?.UserMain?.[userData.userLevel - 1];
      if (levelData) {
        userData.staminaMax = levelData.maxStamina;
        userData.battlePointMax = levelData.maxBattlePoint;
        userData.staminaIsFull = user.staminaValue >= levelData.maxStamina;
        userData.battlePointIsFull = user.battlePointValue >= levelData.maxBattlePoint;
        userData.hasMasterData = true;
      }
    } catch (e) {
      console.error(e);
    }
  }

  function gameDateNow() {
    if (!referenceTimeDiff) return null;
    const local = DateTime.local();
    return local.plus(referenceTimeDiff);
  }

  function localDate(gameDate) {
    if (!referenceTimeDiff) return null;
    return gameDate.minus(referenceTimeDiff);
  }

  // - Expeditions Tracker
  const expeditions = {};
  const expeditionGroups = [];
  function updateExpeditions(data) {
    try {
      const gameNow = gameDateNow();
      if (!gameNow) return;

      const expeditionData = data?.expeditions;
      if (!expeditionData) return;
      for (var expedition of expeditionData) {
        if (!expedition) continue;
        if (!expedition.endDate) continue;
        if (!expedition.startDate) continue;
        const endTime = parseGameDate(expedition.endDate);
        if (!endTime) continue;

        const id = expedition.slotId;

        // ignore expired just in case
        if (endTime < gameNow || expedition.receiveDate) {
          if (expeditions[id]) {
            delete expeditions[id];
            console.log(`[CSC] Expedition #${id} finished`);
          }
          continue;
        }

        console.log(`[CSC] Tracking expedition #${id}: ${localDate(endTime).toISO()}`);
        expeditions[id] = endTime;
        groupExpeditions();
      }
    } catch (e) {
      console.error(e);
    }
  }

  function groupExpeditions() {
    expeditionGroups.splice(0, expeditionGroups.length);
    // group expeditions within 1 minute
    for (const id in expeditions) {
      const millis = expeditions[id];
      let existingGroup = null;
      for (const group of expeditionGroups) {
        if (Math.abs(group.endTime - millis) < 60000) {
          existingGroup = group;
          break;
        }
      }
      if (existingGroup) {
        existingGroup.ids.push(id);
        existingGroup.endTime = Math.max(existingGroup.endTime, millis);
      } else {
        expeditionGroups.push({ endTime: millis, ids: [id] });
      }
    }
  }

  // - Raid Tracker
  const raidData = {
    isInRaid: false,
    hasScore: false,
    hp: 0,
    score: 0,
    currentScore: 0,
  };

  function updateRaidBattle(data) {
    try {
      if (data.raidStatus) {
        raidData.hp = data.raidStatus.currentHp;
        raidData.isInRaid = true;
        return;
      }
      if (data.currentHp) {
        raidData.hp = data.currentHp;
        raidData.currentScore = data.score;
        raidData.isInRaid = true;
      } else {
        raidData.isInRaid = false;
        raidData.hasScore = false;
        raidData.hp = 0;
        raidData.score = 0;
        raidData.currentScore = 0;
      }
    } catch (e) {
      console.error(e);
    }
  }

  function endBattle() {
    raidData.isInRaid = false;
    raidData.hasScore = false;
    raidData.hp = 0;
    raidData.score = 0;
    raidData.currentScore = 0;
  }

  function setupRoutineChecker(callback) {
    const statusEntries = [];

    setInterval(() => {
      statusEntries.splice(0, statusEntries.length);

      const now =
        // @ts-ignore
        referenceTimeDiff && nw?.global?.__debugTime
          ? // @ts-ignore
            DateTime.fromMillis(nw?.global?.__debugTime).plus(referenceTimeDiff)
          : gameDateNow();
      if (!now) return;

      // Check whether any expedition is finished
      for (const group in expeditionGroups) {
        const groupData = expeditionGroups[group];
        if (now > groupData.endTime) {
          const ids = groupData.ids.map(id => `#${id}`);
          const count = ids.length;
          const message = count > 1 ? `Expeditions ${ids.join(',')}` : `Expedition ${ids[0]}`;
          notify('noti:expedition', {
            message: `${message} has finished`,
          });
          for (const id of groupData.ids) {
            delete expeditions[id];
          }
          groupExpeditions();
        }
      }

      // Estimate stamina and battle point
      if (userData.hasData && userData.hasMasterData) {
        const staminaStartTime = userData.staminaRecoveryDate.minus({
          seconds: userData.staminaRemainSec,
        });
        const staminaInterval = userData.staminaRecoverInterval;
        const staminaDiff = now.diff(staminaStartTime, 'seconds').seconds;
        const staminaRecoverCount = Math.floor(staminaDiff / staminaInterval);

        userData.estimatedstamina = Math.min(
          userData.staminaMax,
          userData.staminaValue + staminaRecoverCount
        );
        userData.estimatedstaminaRemainSec = Math.ceil(
          staminaInterval - (staminaDiff % staminaInterval)
        );

        const isstaminaFull = userData.estimatedstamina >= userData.staminaMax;

        const battlePointStartTime = userData.battlePointRecoveryDate.minus({
          seconds: userData.battlePointRemainSec,
        });
        const battlePointInterval = userData.battlePointRecoverInterval;
        const battlePointDiff = now.diff(battlePointStartTime, 'seconds').seconds;
        const battlePointRecoverCount = Math.floor(battlePointDiff / battlePointInterval);

        userData.estimatedBattlePoint = Math.min(
          userData.battlePointMax,
          userData.battlePointValue + battlePointRecoverCount
        );
        userData.estimatedBattlePointRemainSec = Math.ceil(
          battlePointInterval - (battlePointDiff % battlePointInterval)
        );

        const isBattlePointFull = userData.estimatedBattlePoint >= userData.battlePointMax;

        const staminaString = isstaminaFull
          ? `AP: ${userData.estimatedstamina + userData.staminaBonus}/${userData.staminaMax}`
          : `AP: ${userData.estimatedstamina + userData.staminaBonus}/${userData.staminaMax} (${
              userData.estimatedstaminaRemainSec
            }s)`;

        const battlePointString = isBattlePointFull
          ? `RP: ${userData.estimatedBattlePoint + userData.battlePointBonus}/${
              userData.battlePointMax
            }`
          : `RP: ${userData.estimatedBattlePoint + userData.battlePointBonus}/${
              userData.battlePointMax
            } (${userData.estimatedBattlePointRemainSec}s)`;

        statusEntries.push(staminaString);
        statusEntries.push(battlePointString);

        if (!userData.staminaIsFull && isstaminaFull) {
          notify('noti:stamina', {
            message: 'AP has fully recovered',
          });
          userData.staminaIsFull = true;
        }

        if (!userData.battlePointIsFull && isBattlePointFull) {
          notify('noti:battlepoint', {
            message: 'RP has fully recovered',
          });
          userData.battlePointIsFull = true;
        }
      }

      if (raidData.isInRaid) {
        if (raidData.currentScore != null) raidData.score = raidData.currentScore;

        statusEntries.push(`Raid Boss HP: ${raidData.hp}`);
        if (raidData.score) statusEntries.push(`Raid Damage: ${raidData.score}`);

        if (!raidData.hasScore && raidData.currentScore != null) {
          raidData.hasScore = true;
        } else if (raidData.hasScore && raidData.currentScore == null) {
          raidData.hasScore = false;
          notify('noti:raidDeath', {
            message: `Your team has been defeated in raid battle.`,
          });
        }
      }

      callback?.(statusEntries);
    }, 1000);
  }

  //=============================
  // Request Process
  //=============================
  /** @param req {XMLHttpRequest} */
  function processRequest(req) {
    if (!req.responseURL) return;
    const url = new URL(req.responseURL);

    const event = new CustomEvent('responseReceived', { detail: { req } });
    document.dispatchEvent(event);

    if (!url.pathname.startsWith('/gg/')) return;

    const pathname = url.pathname;
    const data = autoParse(req.response);
    if (!data) return;

    if (pathname.match(/\/getMasterData$/)) {
      processMasterData(data, req.responseURL);
    } else if (pathname.match(/\/user\/getSystemDate$/)) {
      updateTime(data);
    } else if (pathname.match(/\/raid\/updateBattle$/)) {
      updateRaidBattle(data);
    } else if (
      pathname.match(/\/raid\/joinBattle$/) ||
      pathname.match(/\/raid\/resumeBattle$/) ||
      pathname.match(/\/raid\/appearBattle$/)
    ) {
      updateRaidBattle(data);
    } else if (pathname.match(/endBattle$/)) {
      endBattle();
      // Ending battles
      setTimeout(() => {
        notify('noti:battleEnd', {
          title: 'Crave Saga',
          message: 'Battle has ended',
          appName: 'Crave Saga',
        });
      }, 3500);
    }

    // Update user data if there is any
    updateUser(data);

    // Update expedition data if there is any
    updateExpeditions(data);
  }

  (function (open) {
    XMLHttpRequest.prototype.open = function () {
      this.addEventListener(
        'readystatechange',
        function () {
          if (this.readyState == 4) {
            try {
              processRequest(this);
            } catch (e) {
              console.error(e);
            }
          }
        },
        false
      );
      open.apply(this, arguments);
    };
  })(XMLHttpRequest.prototype.open);

  //=============================
  // Game Page
  //=============================
  function processGamePage() {
    const ogWorker = Worker;

    const autoLongPress = mousePosition => {
      const scene = cc.director.getScene();
      if (!scene) return;
      const recursive = node => {
        if (node._activeInHierarchy && node.getBoundingBoxToWorld().contains(mousePosition)) {
          for (const component of node._components) {
            for (const key of Object.keys(component)) {
              if (
                key.startsWith('_') &&
                key.toLowerCase().indexOf('long') >= 0 &&
                typeof component[key] === 'function'
              ) {
                component[key].apply(component);
              }
            }
          }
        }
        for (const child of node._children) {
          recursive(child);
        }
      };
      recursive(scene);
    };

    // Disable bgWorker since we disabled background throttling. so we use the custom background runner
    // @ts-ignore
    Worker = class {
      postMessage() {}
      terminate() {}
    };

    setInterval(() => {
      if (backgroundMode) {
        cc?.game?.step?.();
      }
    }, 16);

    disableBackgroundMute();

    const win = anyNW.Window.get(null);
    let mouseIsInside = true;

    /** @type {HTMLDivElement?} */
    const background = document.querySelector('#Background');
    /** @type {HTMLDivElement?} */
    const gameDiv = document.querySelector('#GameDiv');
    /** @type {HTMLCanvasElement?} */
    const gameCanvas = document.querySelector('#GameCanvas');

    /** @type {HTMLIFrameElement?} */
    const footer = document.querySelector('#NewsFooter');

    if (footer) {
      // Remove footer
      footer.parentElement?.removeChild(footer);
    }

    // Fun stuff
    canvasInitialize(gameCanvas);
    const aimbientCanvas = createAmbientCanvas(gameDiv, gameCanvas);
    blackoutFadeAnimation(gameCanvas, aimbientCanvas);

    // Context menu
    const menu = new anyNW.Menu();
    const separator = new anyNW.MenuItem({ type: 'separator' });
    const toggleFullscreen = () => {
      if (!anyNW.global.windowSizeLocked) win.toggleFullscreen();
    };
    const fullscreenItem = checkbox('f', 'Fullscreen', toggleFullscreen);
    const lockWindowSizeItem = checkbox(null, 'Lock window size', () => {
      if (!win.isFullscreen) {
        const locked = !anyNW.global.windowSizeLocked;
        win.setResizable(!locked);
        anyNW.global.windowSizeLocked = locked;
      }
      syncWindowMenu();
    });
    const syncWindowMenu = () => {
      const locked = anyNW.global.windowSizeLocked === true;
      lockWindowSizeItem.checked = locked;
      lockWindowSizeItem.enabled = !win.isFullscreen;
      fullscreenItem.checked = !!win.isFullscreen;
      fullscreenItem.enabled = !locked;
    };
    syncWindowMenu();
    const alwaysOnTopItem = checkbox(null, 'Always on top', () =>
      win.setAlwaysOnTop(alwaysOnTopItem.checked)
    );
    const screenshotItem = item('F12', 'Screenshot to clipboard');
    const blackoutItem = checkbox('b', 'Blackout');

    const frameRateMenu = new anyNW.Menu();
    const fpsOriginalItem = checkbox(null, 'Original');
    const fps30Item = checkbox(null, '30 FPS');
    const fps15Item = checkbox(null, '15 FPS');
    const fps5Item = checkbox(null, '5 FPS');
    fpsOriginalItem.checked = true;
    frameRateMenu.append(fpsOriginalItem);
    frameRateMenu.append(fps30Item);
    frameRateMenu.append(fps15Item);
    frameRateMenu.append(fps5Item);
    const frameRateMenuItems = [fpsOriginalItem, fps30Item, fps15Item, fps5Item];

    const muteAllItem = checkbox('m', 'Mute All');
    const muteBgmItem = checkbox(null, 'Mute BGM');
    const muteSeItem = checkbox(null, 'Mute SE');

    const audioMenu = new anyNW.Menu();
    audioMenu.append(muteAllItem);
    audioMenu.append(separator);
    audioMenu.append(muteBgmItem);
    audioMenu.append(muteSeItem);

    const notificationsMenu = new anyNW.Menu();
    notificationsMenu.append(configToggle('Battle end', 'noti:battleEnd'));
    notificationsMenu.append(configToggle('Team death (Raid)', 'noti:raidDeath'));
    notificationsMenu.append(configToggle('Expeditions', 'noti:expedition'));
    notificationsMenu.append(configToggle('AP full', 'noti:stamina'));
    notificationsMenu.append(configToggle('RP full', 'noti:battlepoint'));

    const changeProviderItem = item(null, 'Change provider', () => {
      changeProvider();
    });

    const langItems = [];
    if (anyNW.global.langs) {
      for (const lang of anyNW.global.langs) {
        const langName = lang.name;
        const langUrl = lang.url;

        const langItem = item(null, langName, () => {
          anyNW.Window.get(null).window.location.href = langUrl;
        });
        langItems.push(langItem);
      }
    }

    let langMenuItem = null;

    if (langItems.length > 1) {
      langMenuItem = new anyNW.MenuItem({ label: 'Language', submenu: new anyNW.Menu() });
      for (const langItem of langItems) {
        langMenuItem.submenu.append(langItem);
      }
    } else if (langItems.length === 1) {
      langMenuItem = langItems[0];
      langMenuItem.label = `Change language: ${langMenuItem.label}`;
    }

    const reloadItem = itemMod('ctrl', 'r', 'Reload', () => win.reload());
    const clearCacheItem = item(null, 'Clear cache and reload', () => {
      if (confirm('Are you sure you want to clear cache?')) {
        document.write('<body style="background-color: #000;"></body>');
        anyNW.App.clearCache();
        win.reload();
      }
    });
    const logoutItem = item(null, 'Logout', () => {
      if (confirm('Are you sure you want to logout?')) {
        localStorage.clear();
        if (!anyNW.global.cookieHosts) anyNW.global.cookieHosts = [];

        async function removeCookies(host) {
          const cookies = await new Promise(resolve => {
            win.cookies.getAll({ domain: host }, resolve);
          });

          const promises = [];

          for (var i = 0; i < cookies.length; i++) {
            promises.push(
              new Promise(resolve => {
                win.cookies.remove(
                  {
                    url: 'https://' + host + cookies[i].path,
                    name: cookies[i].name,
                  },
                  resolve
                );
              })
            );
          }

          await Promise.all(promises);
        }

        async function removeAllCookiesAndReload() {
          const promises = [];
          for (const host of anyNW.global.cookieHosts) {
            promises.push(removeCookies(host));
          }
          await Promise.all(promises);
          anyNW.Window.get(null).window.location.href = anyNW.global.entryUrl;
        }

        removeAllCookiesAndReload();
      }
    });

    // Keep a user's 100% override across game reopens, without changing other providers.
    const manualZoomProviders = (anyNW.global.manualZoomProviders ??= new Set());
    const zoomProvider = anyNW.global.provider;
    const isAutoFitEnabled = () => !manualZoomProviders.has(zoomProvider);
    let resetZoomHandler = () => resetWindowZoom();
    let autoFitZoomHandler;
    const resetZoomItem = itemMod('ctrl', '0', 'Reset zoom', () => resetZoomHandler());
    const autoFitZoomItem = new anyNW.MenuItem({
      label: 'Auto-fit to window',
      enabled: Boolean(gameCanvas),
      click: () => autoFitZoomHandler?.(),
    });

    const dataMenu = new anyNW.Menu();
    dataMenu.append(reloadItem);
    dataMenu.append(resetZoomItem);
    dataMenu.append(autoFitZoomItem);
    dataMenu.append(separator);
    dataMenu.append(clearCacheItem);
    dataMenu.append(logoutItem);

    const frameRateItem = new anyNW.MenuItem({ label: 'Frame rate', submenu: frameRateMenu });
    const audioMenuItem = new anyNW.MenuItem({ label: 'Audio', submenu: audioMenu });
    const notificationMenuItem = new anyNW.MenuItem({
      label: 'Notifications',
      submenu: notificationsMenu,
    });

    const providerMenuItem = info(anyNW.global.provider);
    const statusMenuItem = info('Logging in...');

    menu.append(providerMenuItem);
    menu.append(statusMenuItem);
    menu.append(separator);
    menu.append(fullscreenItem);
    menu.append(lockWindowSizeItem);
    menu.append(blackoutItem);
    menu.append(frameRateItem);
    menu.append(alwaysOnTopItem);
    menu.append(screenshotItem);
    menu.append(separator);
    menu.append(audioMenuItem);
    menu.append(notificationMenuItem);
    menu.append(separator);
    menu.append(changeProviderItem);
    if (langMenuItem) menu.append(langMenuItem);
    menu.append(separator);
    menu.append(new anyNW.MenuItem({ label: 'Data', submenu: dataMenu }));

    const quitItem = item(null, 'Quit', () => {
      anyNW.App.quit();
    });

    const trayMenu = new anyNW.Menu();

    trayMenu.append(providerMenuItem);
    trayMenu.append(statusMenuItem);
    trayMenu.append(separator);
    trayMenu.append(audioMenuItem);
    trayMenu.append(notificationMenuItem);
    trayMenu.append(separator);
    trayMenu.append(quitItem);

    // Setup tray menu
    anyNW.global.menu = trayMenu;
    if (anyNW.global.tray) {
      anyNW.global.tray.menu = trayMenu;
    }

    win.on('enter-fullscreen', syncWindowMenu);
    win.on('restore', syncWindowMenu);

    setupRoutineChecker(status => {
      const statusString = status.join(' | ');
      const window = nw.Window.get(null).window;
      if (window && window.document) window.document.title = `Crave Saga | ${statusString}`;
      statusMenuItem.label = statusString;

      if (anyNW.global.tray) {
        anyNW.global.tray.tooltip = `Crave Saga | ${statusString}`;
      }
    });

    //=============================
    // Functionalities
    //=============================
    const toggleBgm = () => {
      /** @type {any} */
      const anywindow = window;
      anywindow.Grobal.SoundManager.setBgmMute(!anywindow.Grobal.SoundManager.bgmMute);
      muteBgmItem.checked = anywindow.Grobal.SoundManager.bgmMute;
      muteAllItem.checked =
        anywindow.Grobal.SoundManager.seMute && anywindow.Grobal.SoundManager.bgmMute;
    };
    muteBgmItem.click = toggleBgm;

    const toggleSe = () => {
      /** @type {any} */
      const anywindow = window;
      const mute = !anywindow.Grobal.SoundManager.seMute;
      anywindow.Grobal.SoundManager.setSeMute(mute);
      anywindow.Grobal.SoundManager.setBattleSeMute(mute);
      anywindow.Grobal.SoundManager.setVoiceMute(mute);
      muteSeItem.checked = anywindow.Grobal.SoundManager.seMute;
      muteAllItem.checked =
        anywindow.Grobal.SoundManager.seMute && anywindow.Grobal.SoundManager.bgmMute;
    };
    muteSeItem.click = toggleSe;

    const toggleMute = () => {
      /** @type {any} */
      const anywindow = window;
      const mute = !anywindow.Grobal.SoundManager.bgmMute;
      anywindow.Grobal.SoundManager.setBgmMute(mute);
      anywindow.Grobal.SoundManager.setSeMute(mute);
      anywindow.Grobal.SoundManager.setBattleSeMute(mute);
      anywindow.Grobal.SoundManager.setVoiceMute(mute);
      muteBgmItem.checked = anywindow.Grobal.SoundManager.bgmMute;
      muteSeItem.checked = anywindow.Grobal.SoundManager.seMute;
      muteAllItem.checked =
        anywindow.Grobal.SoundManager.seMute && anywindow.Grobal.SoundManager.bgmMute;
    };
    muteAllItem.click = toggleMute;

    const blackout = () => {
      if (gameCanvas) {
        const isBlackout = blackoutItem.checked;
        setBrightness(!isBlackout ? 100 : mouseIsInside ? blackoutHalfBrightness : 0);
      }
    };
    blackoutItem.click = blackout;

    const toggleFramerate = (selected, fps) => () => {
      for (var item of frameRateMenuItems) {
        item.checked = false;
      }
      selected.checked = true;
      if (fps == 0) lowFrameRateMode = 0;
      else lowFrameRateMode = 1000 / fps;
    };
    fpsOriginalItem.click = toggleFramerate(fpsOriginalItem, 0);
    fps30Item.click = toggleFramerate(fps30Item, 30);
    fps15Item.click = toggleFramerate(fps15Item, 15);
    fps5Item.click = toggleFramerate(fps5Item, 5);

    const screenshot = () => {
      if (gameCanvas) {
        console.log('[CSC] Attempting screenshot...');
        try {
          const contextAttributes = renderGl?.getContextAttributes();
          console.log('[CSC] Canvas context attributes:', contextAttributes);
          if (contextAttributes && !contextAttributes.preserveDrawingBuffer) {
            console.warn('[CSC] preserveDrawingBuffer is false!');
          }
          gameCanvas.toBlob(function (blob) {
            if (!blob) {
              console.error('[CSC] Screenshot failed: toBlob returned null or undefined.');
              alert('Screenshot failed. The canvas buffer might be empty or invalid.');
              return;
            }
            console.log('[CSC] Screenshot blob created, size:', blob.size);

            // Convert blob to base64 for NW.js Clipboard API
            const reader = new FileReader();
            reader.onloadend = function() {
              try {
                // Ensure reader.result is a string (Data URI)
                if (typeof reader.result !== 'string') {
                  console.error('[CSC] FileReader result is not a string:', typeof reader.result);
                  alert('Screenshot failed: Could not read image data correctly.');
                  return;
                }

                // Use NW.js Clipboard API with the full Data URI and correct type
                anyNW.Clipboard.get().set(reader.result, 'png'); // Use 'png' type
                console.log('[CSC] Screenshot copied to clipboard via NW.js API.');
                // Optional: Notify user of success
                // notify('noti:screenshot', { message: 'Screenshot copied to clipboard!' });
              } catch (err) {
                console.error('[CSC] Failed to copy screenshot using NW.js API:', err);
                alert(`Screenshot failed to copy using NW.js API: ${err.message}`);
              }
            }
            reader.onerror = function(err) {
              console.error('[CSC] FileReader error reading blob:', err);
              alert('Screenshot failed: Error reading image data.');
            }
            reader.readAsDataURL(blob);

          }, 'image/png');
        } catch (e) {
          console.error('[CSC] Error during screenshot process:', e);
          alert(`Screenshot failed with error: ${e.message}`);
        }
      } else {
        console.error('[CSC] Screenshot failed: gameCanvas not found.');
        alert('Screenshot failed: Game canvas element not found.');
      }
    };
    screenshotItem.click = screenshot;

    //=============================
    // Handlers
    //=============================
    document.body.addEventListener('contextmenu', ev => {
      ev.preventDefault();

      if (!gameCanvas || ev.ctrlKey) {
        menu.popup(ev.x, ev.y);
        return false;
      }

      const rect = gameCanvas.getClientRects()[0];
      const visibleRect = cc?.view?._visibleRect;
      if (!rect || !visibleRect) {
        menu.popup(ev.x, ev.y);
        return false;
      }

      const mousePosition = {
        x: ((ev.clientX - rect.left) / rect.width) * visibleRect.width,
        y: ((rect.height - (ev.clientY - rect.top)) / rect.height) * visibleRect.height,
      };

      if (
        mousePosition.x < 0 ||
        mousePosition.y < 0 ||
        mousePosition.x >= rect.width ||
        mousePosition.y >= rect.height
      ) {
        menu.popup(ev.x, ev.y);
        return false;
      }

      if (
        mousePosition.x >= rect.width - 64 &&
        mousePosition.x <= rect.width &&
        mousePosition.y >= rect.height - 64 &&
        mousePosition.y <= rect.height
      ) {
        menu.popup(ev.x, ev.y);
        return false;
      }

      autoLongPress(mousePosition);
      return false;
    });

    document.body.addEventListener('mouseenter', () => {
      mouseIsInside = true;
      if (gameCanvas && blackoutItem.checked) setBrightness(blackoutHalfBrightness);
    });

    document.body.addEventListener('mouseleave', () => {
      mouseIsInside = false;
      if (gameCanvas && blackoutItem.checked) setBrightness(0, 350);
    });

    document.addEventListener('visibilitychange', () => {
      backgroundMode = document.visibilityState === 'hidden';
      if (backgroundMode) {
        stopRender();
      } else {
        resumeRender();
      }
    });

    const keydownHandler = ev => {
      if (ev.key === 'f') {
        toggleFullscreen();
      } else if (ev.key === 'b') {
        blackoutItem.checked = !blackoutItem.checked;
        blackout();
      } else if (ev.key === 'm') {
        toggleMute();
      } else if (ev.key === 'F12') {
        ev.preventDefault();
        screenshot();
      } else if (ev.key === '0' && ev.ctrlKey) {
        ev.preventDefault();
        resetZoomHandler();
      } else if (ev.key === 'r' && ev.ctrlKey) {
        anyNW.Window.get(null).reload();
      } else if (ev.key === 'R' && ev.ctrlKey) {
        anyNW.App.clearCache();
        anyNW.Window.get(null).reload();
      }
    };

    document.body.addEventListener('keydown', keydownHandler);
    gameCanvas?.addEventListener('keydown', keydownHandler);

    //=============================
    // Page Clean up
    //=============================

    document.body.style.margin = '0';
    document.body.style.overflow = 'hidden';
    document.body.style.backgroundColor = '#000';

    if (background) {
      background.style.display = 'none';
    }

    if (gameDiv) {
      gameDiv.style.top = '0px';
    }

    if (gameCanvas) {
      const rightClickDisabler = ev => {
        if (ev.button === 2) {
          ev.stopImmediatePropagation();
        }
      };
      gameCanvas.addEventListener('mousedown', rightClickDisabler);
      gameCanvas.addEventListener('mouseup', rightClickDisabler);

      const ZOOM_BASE = 1.2;
      const LOG_ZOOM_BASE = Math.log(ZOOM_BASE);
      const MIN_ZOOM_FACTOR = 0.25;
      const MAX_ZOOM_FACTOR = 5.0;
      const MIN_ZOOM_LEVEL = Math.log(MIN_ZOOM_FACTOR) / LOG_ZOOM_BASE;
      const MAX_ZOOM_LEVEL = Math.log(MAX_ZOOM_FACTOR) / LOG_ZOOM_BASE;
      const ZOOM_EPSILON = 0.01;

      const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

      const parsePxValue = value => {
        if (typeof value !== 'string') return null;
        const match = value.match(/^\s*(\d+(?:\.\d+)?)px\s*$/i);
        if (!match) return null;
        const parsed = parseFloat(match[1]);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
      };

      const isViewportRelativeValue = value => {
        if (typeof value !== 'string') return false;
        return /^\s*\d+(?:\.\d+)?(%|vw|vh|vmin|vmax)\s*$/i.test(value);
      };

      const getGameCanvasSize = () => {
        const styleWidth = gameCanvas.style.width;
        const styleHeight = gameCanvas.style.height;
        const widthPx = parsePxValue(styleWidth);
        const heightPx = parsePxValue(styleHeight);

        if (widthPx !== null && heightPx !== null) {
          return { width: widthPx, height: heightPx, responsive: false };
        }

        if (isViewportRelativeValue(styleWidth) || isViewportRelativeValue(styleHeight)) {
          const divWidth = gameDiv ? parsePxValue(gameDiv.style.width) : null;
          const divHeight = gameDiv ? parsePxValue(gameDiv.style.height) : null;
          if (divWidth !== null && divHeight !== null) {
            return { width: divWidth, height: divHeight, responsive: false };
          }
          return { width: 0, height: 0, responsive: true };
        }

        return null;
      };

      let fallbackBaseDpr = null;
      let useScreenScale = false;
      let responsiveCanvasDetected = false;
      let lastAppliedZoomFactor = 1;
      let lastFixedCanvasSize = null;
      let awaitingZoomReset = false;
      let screenInited = false;

      const hasForceScaleFlag = (() => {
        try {
          const argv = [
            ...(anyNW?.App?.fullArgv || []),
            ...(anyNW?.App?.argv || []),
            ...(typeof process !== 'undefined' && Array.isArray(process.argv) ? process.argv : []),
          ];
          return argv.some(a => typeof a === 'string' && a.startsWith('--force-device-scale-factor'));
        } catch {
          return false;
        }
      })();

      const getScreenScaleFactor = () => {
        try {
          const screenApi = anyNW?.Screen;
          if (!screenApi) return null;
          if (typeof screenApi.Init === 'function' && !screenInited) {
            screenApi.Init();
            screenInited = true;
          }
          const screens = screenApi.screens;
          if (!Array.isArray(screens) || screens.length === 0) return null;
          const cx = (win.x ?? 0) + (win.width ?? window.outerWidth ?? 0) / 2;
          const cy = (win.y ?? 0) + (win.height ?? window.outerHeight ?? 0) / 2;
          const matched =
            screens.find(s => {
              const b = s?.bounds;
              return b && cx >= b.x && cx < b.x + b.width && cy >= b.y && cy < b.y + b.height;
            }) || screens[0];
          const sf = matched?.scaleFactor;
          return typeof sf === 'number' && Number.isFinite(sf) && sf > 0 ? sf : null;
        } catch {
          return null;
        }
      };

      const calibrateBaseDprIfUnzoomed = (forceFallback = false) => {
        const dpr = window.devicePixelRatio;
        if (!(typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0)) return false;
        if (Math.abs(win.zoomLevel || 0) <= ZOOM_EPSILON) {
          const sf = getScreenScaleFactor();
          if (sf && Math.abs(sf - dpr) > 0.05) {
            if (!hasForceScaleFlag) {
              if (!forceFallback && awaitingZoomReset) {
                return false;
              }
              if (forceFallback) {
                fallbackBaseDpr = sf;
                useScreenScale = true;
                return true;
              }
            }
            if (fallbackBaseDpr === null) {
              fallbackBaseDpr = dpr;
              useScreenScale = false;
            }
            return true;
          }
          fallbackBaseDpr = dpr;
          useScreenScale = Boolean(sf);
          return true;
        }
        return false;
      };

      const getBaseDpr = () => {
        if (useScreenScale) {
          const sf = getScreenScaleFactor();
          if (sf) return sf;
        }
        if (fallbackBaseDpr) return fallbackBaseDpr;
        const sf = getScreenScaleFactor();
        if (sf) return sf;
        return window.devicePixelRatio &&
          Number.isFinite(window.devicePixelRatio) &&
          window.devicePixelRatio > 0
          ? window.devicePixelRatio
          : 1;
      };

      const updateZoom = () => {
        if (!isAutoFitEnabled() || awaitingZoomReset) return;

        if (responsiveCanvasDetected) {
          if (Math.abs(win.zoomLevel || 0) > ZOOM_EPSILON) {
            win.zoomLevel = 0;
          }
          if (gameDiv) {
            gameDiv.style.top = '0px';
          }
          return;
        }

        const canvasSize = getGameCanvasSize();
        if (!canvasSize) return;

        if (canvasSize.responsive) {
          lastAppliedZoomFactor = 1;
          if (Math.abs(win.zoomLevel || 0) > ZOOM_EPSILON) {
            win.zoomLevel = 0;
          }
          if (gameDiv) {
            gameDiv.style.top = '0px';
          }
          return;
        }

        const gameWidth = canvasSize.width;
        const gameHeight = canvasSize.height;
        if (
          !Number.isFinite(gameWidth) ||
          !Number.isFinite(gameHeight) ||
          gameWidth <= 0 ||
          gameHeight <= 0
        ) {
          return;
        }

        if (window.innerWidth <= 0 || window.innerHeight <= 0) {
          return;
        }

        if (
          lastAppliedZoomFactor > 1.05 &&
          lastFixedCanvasSize &&
          gameWidth < lastFixedCanvasSize.width * 0.95 &&
          gameHeight < lastFixedCanvasSize.height * 0.95
        ) {
          const prevAspect = lastFixedCanvasSize.width / lastFixedCanvasSize.height;
          const nextAspect = gameWidth / gameHeight;
          const aspectDiff = Math.abs(prevAspect - nextAspect) / prevAspect;
          if (
            aspectDiff <= 0.05 &&
            gameWidth <= window.innerWidth + 2 &&
            gameHeight <= window.innerHeight + 2
          ) {
            responsiveCanvasDetected = true;
            lastAppliedZoomFactor = 1;
            if (Math.abs(win.zoomLevel || 0) > ZOOM_EPSILON) {
              win.zoomLevel = 0;
            }
            if (gameDiv) {
              gameDiv.style.top = '0px';
            }
            console.log('[CSC] Responsive canvas detected; resetting zoom to 100%.');
            return;
          }
        }

        const dpr = window.devicePixelRatio;
        const appliedZoom =
          typeof dpr === 'number' && Number.isFinite(dpr) && dpr > 0
            ? clamp(dpr / getBaseDpr(), MIN_ZOOM_FACTOR, MAX_ZOOM_FACTOR)
            : clamp(Math.pow(ZOOM_BASE, win.zoomLevel || 0), MIN_ZOOM_FACTOR, MAX_ZOOM_FACTOR);

        const unzoomedWidth = window.innerWidth * appliedZoom;
        const unzoomedHeight = window.innerHeight * appliedZoom;
        if (
          !Number.isFinite(unzoomedWidth) ||
          !Number.isFinite(unzoomedHeight) ||
          unzoomedWidth <= 0 ||
          unzoomedHeight <= 0
        ) {
          return;
        }

        const appliedZoomLevel = Math.log(appliedZoom) / LOG_ZOOM_BASE;
        const slackTolerance = Math.max(2, 1 / appliedZoom + 1);
        const alreadyOptimal =
          appliedZoom < MAX_ZOOM_FACTOR - ZOOM_EPSILON &&
          Math.abs((win.zoomLevel || 0) - appliedZoomLevel) <= ZOOM_EPSILON &&
          window.innerWidth >= gameWidth &&
          window.innerHeight >= gameHeight &&
          (window.innerWidth - gameWidth <= slackTolerance ||
            window.innerHeight - gameHeight <= slackTolerance);

        lastFixedCanvasSize = { width: gameWidth, height: gameHeight };

        if (alreadyOptimal) {
          lastAppliedZoomFactor = appliedZoom;
          if (gameDiv) {
            gameDiv.style.top = `${Math.max(0, (window.innerHeight - gameHeight) / 2.0)}px`;
          }
          return;
        }

        const safeWidth = unzoomedWidth > 2 ? unzoomedWidth - 1 : unzoomedWidth;
        const safeHeight = unzoomedHeight > 2 ? unzoomedHeight - 1 : unzoomedHeight;
        const rawZoom = Math.min(safeWidth / gameWidth, safeHeight / gameHeight);
        if (!Number.isFinite(rawZoom) || rawZoom <= 0) return;

        // Extreme ratios can come from a tiny placeholder canvas during layout.
        // Keep the last safe zoom and retry when its dimensions or the window change.
        if (rawZoom >= MAX_ZOOM_FACTOR) {
          if ((win.zoomLevel || 0) >= MAX_ZOOM_LEVEL - ZOOM_EPSILON) {
            lastAppliedZoomFactor = 1;
            resetWindowZoom();
            if (gameDiv) gameDiv.style.top = '0px';
          }
          return;
        }

        const clampedZoom = clamp(rawZoom, MIN_ZOOM_FACTOR, MAX_ZOOM_FACTOR);
        const targetZoomLevel = clamp(
          Math.log(clampedZoom) / LOG_ZOOM_BASE,
          MIN_ZOOM_LEVEL,
          MAX_ZOOM_LEVEL
        );
        if (!Number.isFinite(targetZoomLevel)) return;

        lastAppliedZoomFactor = clampedZoom;
        if (Math.abs((win.zoomLevel || 0) - targetZoomLevel) > ZOOM_EPSILON) {
          win.zoomLevel = targetZoomLevel;
        }

        if (gameDiv) {
          gameDiv.style.top = `${Math.max(0, (unzoomedHeight / clampedZoom - gameHeight) / 2.0)}px`;
        }
      };

      const updateCanvas = () => {
        cc?.view?._resizeEvent(true);
      };

      const getTrackedCanvasDimensions = () => {
        const size = getGameCanvasSize();
        if (size) {
          return {
            width: size.responsive ? -1 : size.width,
            height: size.responsive ? -1 : size.height,
          };
        }
        return {
          width: gameCanvas.style.width || '',
          height: gameCanvas.style.height || '',
        };
      };

      let lastCanvasSize = getTrackedCanvasDimensions();
      let canvasResizeTimeout = null;
      const scheduleUpdateCanvas = () => {
        if (canvasResizeTimeout) {
          clearTimeout(canvasResizeTimeout);
        }
        canvasResizeTimeout = setTimeout(() => {
          canvasResizeTimeout = null;
          updateCanvas();
        }, 100);
      };

      const canvasChangeDetector = new MutationObserver(() => {
        const currentCanvasSize = getTrackedCanvasDimensions();
        if (
          lastCanvasSize.width === currentCanvasSize.width &&
          lastCanvasSize.height === currentCanvasSize.height
        ) {
          return;
        }

        console.log('[CSC] Canvas Change Detected. Rescaling.');
        lastCanvasSize = currentCanvasSize;
        updateZoom();
        if (!responsiveCanvasDetected) {
          scheduleUpdateCanvas();
        }
      });

      let resizeTimeout = null;
      window.addEventListener('resize', () => {
        if (resizeTimeout) {
          clearTimeout(resizeTimeout);
        }
        resizeTimeout = setTimeout(() => {
          if (!responsiveCanvasDetected) {
            updateCanvas();
          }
          resizeTimeout = null;
          resizing = false;
        }, 100);
        resizing = true;
        if (awaitingZoomReset) {
          const calibrated = calibrateBaseDprIfUnzoomed(false);
          if (calibrated) {
            awaitingZoomReset = false;
          } else {
            return;
          }
        } else {
          calibrateBaseDprIfUnzoomed();
        }
        updateZoom();
      });

      let zoomResetTimer = null;
      const scheduleZoomAfterReset = () => {
        if (zoomResetTimer) {
          clearTimeout(zoomResetTimer);
        }
        zoomResetTimer = setTimeout(() => {
          zoomResetTimer = null;
          if (awaitingZoomReset) {
            awaitingZoomReset = false;
            calibrateBaseDprIfUnzoomed(true);
            updateZoom();
          }
        }, 150);
      };

      resetZoomHandler = () => {
        manualZoomProviders.add(zoomProvider);
        awaitingZoomReset = false;
        if (zoomResetTimer !== null) {
          clearTimeout(zoomResetTimer);
          zoomResetTimer = null;
        }
        resetWindowZoom();
        if (gameDiv) gameDiv.style.top = '0px';
      };

      autoFitZoomHandler = () => {
        manualZoomProviders.delete(zoomProvider);
        responsiveCanvasDetected = false;
        lastAppliedZoomFactor = 1;
        lastFixedCanvasSize = null;
        awaitingZoomReset = true;
        resetWindowZoom();
        scheduleZoomAfterReset();
      };

      canvasChangeDetector.observe(gameCanvas, {
        attributes: true,
        attributeFilter: ['style', 'width', 'height'],
      });
      if (gameDiv) {
        canvasChangeDetector.observe(gameDiv, {
          attributes: true,
          attributeFilter: ['style'],
        });
      }

      const initialSf = getScreenScaleFactor();
      const initialDpr = window.devicePixelRatio;
      const staleDprInFlight =
        !hasForceScaleFlag &&
        initialSf &&
        typeof initialDpr === 'number' &&
        Number.isFinite(initialDpr) &&
        Math.abs(initialSf - initialDpr) > 0.05;

      if (!isAutoFitEnabled()) {
        resetWindowZoom();
      } else if (Math.abs(win.zoomLevel || 0) > ZOOM_EPSILON || staleDprInFlight) {
        awaitingZoomReset = true;
        resetWindowZoom();
        scheduleZoomAfterReset();
      } else {
        calibrateBaseDprIfUnzoomed();
        updateZoom();
      }
    }

    const prepareEngine = async () => {
      anyNW.global.engine = {
        menu,
        trayMenu,
        gameCanvas,
        document,
        masterData,
      };

      const waitForEngine = async () => {
        return new Promise(resolve => {
          const check = () => {
            // Extra check for engine
            try {
              __require('Singleton');
              resolve(null);
            } catch (e) {
              setTimeout(check, 1);
              return;
            }
          };

          check();
        });
      };

      const waitForRequire = async () => {
        return new Promise(resolve => {
          const check = () => {
            // @ts-ignore
            if (typeof __require != 'function') {
              requestAnimationFrame(check);
              return;
            }

            // @ts-ignore
            anyNW.global.engine.require = __require;
            resolve(null);
          };
          check();
        });
      };

      const waitForCC = async () => {
        return new Promise(resolve => {
          const check = () => {
            // @ts-ignore
            if (typeof cc != 'object') {
              requestAnimationFrame(check);
              return;
            }

            // @ts-ignore
            anyNW.global.engine.cc = cc;
            resolve(null);
          };
          check();
        });
      };

      await waitForEngine();

      await Promise.all([waitForRequire(), waitForCC()]);

      try {
        // clear all custom module cache
        const path = require('path');
        const customScript = require.resolve('../custom');
        const customPath = path.dirname(customScript);

        for (const key in require.cache) {
          if (key.startsWith(customPath)) {
            delete require.cache[key];
          }
        }
        // @ts-ignore
        require('../custom');
      } catch (e) {
        console.log(e);
      }

      console.log('[CSC] Engine prepared.');
    };

    prepareEngine();

    try {
      // @ts-ignore
      nw.global.localStorage?.setItem('success', 'true');
    } catch {}
    try {
      anyNW.global.setProviderSuccess?.(true);
    } catch {}

    if (nw.global.cacheLoader) {
      const prepareCacheLoader = async () => {
        const waitForClientLoader = async () => {
          return new Promise(resolve => {
            const check = () => {
              // @ts-ignore
              if (typeof __require != 'function' || typeof cc != 'object') {
                setTimeout(check, 1);
                return;
              }

              try {
                __require('Singleton');
              } catch (e) {
                setTimeout(check, 1);
                return;
              }

              const version = __require('Singleton')?.Environment?.getWebClientVersion();
              if (!version) {
                setTimeout(check, 1);
                return;
              }

              anyNW.global.clientVersion = version;
              anyNW.global.clientHost = `${window.location.protocol}//${window.location.host}/`;
              const pathname = window.location.pathname;
              const path = pathname.substring(0, pathname.lastIndexOf('/')) + '/';
              // setup transformer
              const originalLoad = cc.assetManager.packManager.load;
              const newHost = `http://localhost:${nw.global.resourceProxyPort}/`;
              cc.assetManager.packManager.load = function (t) {
                if (!t || !t.url) return originalLoad.apply(this, arguments);
                if (t.url.startsWith('http')) return originalLoad.apply(this, arguments);
                t.url = `${newHost}client${path}${t.url}`;
                return originalLoad.apply(this, arguments);
              };
              resolve(null);
            };
            check();
          });
        };

        const waitForAssetLoader = async () => {
          return new Promise(resolve => {
            const check = () => {
              const assetLoader = __require('Singleton')?.assetLoader;
              const host = assetLoader?._host;

              // @ts-ignore
              if (!nw.global.resourceProxyPort || !host) {
                setTimeout(check, 1);
                return;
              }

              // Setup resource cache
              // @ts-ignore
              anyNW.global.resourceHost = host;
              const newHost = `http://localhost:${nw.global.resourceProxyPort}/`;
              console.log(`Caching asset server ${host} on port ${nw.global.resourceProxyPort}`);
              assetLoader._host = newHost;
              const hostPath = `${newHost}resources/`;
              assetLoader._hostUrl = assetLoader._hostUrl.replace(host, hostPath);
              assetLoader._loader._hostUrl = assetLoader._loader._hostUrl.replace(host, hostPath);
              resolve(null);
            };
            check();
          });
        };

        const waitForManifest = async () => {
          return new Promise(resolve => {
            const version = __require('Singleton')?.Environment?.getWebClientVersion();

            const check = () => {
              const assetLoader = __require('Singleton')?.assetLoader;
              const manifest = assetLoader?._manifest?._data?._data;

              // @ts-ignore
              if (!manifest) {
                setTimeout(check, 1);
                return;
              }

              // @ts-ignore
              anyNW.global.resourceManifest = manifest;

              // inject a small window at the top right corner to show the download progress
              const div = document.createElement('div');
              div.style.position = 'absolute';
              div.style.top = '0';
              div.style.right = '0';
              div.style.width = '200px';
              div.style.height = '32px';
              div.style.pointerEvents = 'none';
              div.style.backgroundColor = '#000000cc';
              div.style.color = '#fff';
              div.style.fontSize = '12px';
              div.style.padding = '8px';
              div.style.zIndex = '100000';
              div.style.display = 'none';

              // blue progress bar with a line of text at the bottom
              const progress = document.createElement('div');
              progress.style.width = '0%';
              progress.style.height = '8px';
              progress.style.backgroundColor = '#00f';
              div.appendChild(progress);
              const text = document.createElement('div');
              text.style.width = '100%';
              text.style.height = '16px';
              text.style.textAlign = 'center';
              text.style.color = '#fff';
              text.style.marginTop = '4px';
              div.appendChild(text);

              document.body.appendChild(div);

              // Write a async worker queue that uses four fetches max at the same time
              // download all assets
              let downloaded = 0;
              let total = 0;
              let downloading = false;

              const maxFetches = 3;
              const queue = [];
              let running = 0;
              const next = () => {
                if (running >= maxFetches) return;
                const task = queue.shift();
                if (task) {
                  running++;
                  task().then(() => {
                    downloaded++;
                    text.textContent = `Downloading ${downloaded}/${total}`;
                    progress.style.width = `${(downloaded / total) * 100}%`;
                    running--;
                    next();
                  });
                }
              };

              const separator = new anyNW.MenuItem({ type: 'separator' });

              const cacheMenu = new anyNW.Menu();
              cacheMenu.append(
                item(null, 'Download Resources', async () => {
                  if (downloading) return;
                  downloading = true;

                  // collect all assets
                  const assets = [];
                  const manifestAssets = manifest.assets;
                  for (const key in manifestAssets) {
                    try {
                      assets.push(assetLoader.getAssetUrl(key));
                    } catch (e) {}
                  }

                  console.log(`Downloading ${assets.length} assets`);

                  total = assets.length;

                  div.style.display = 'block';
                  text.textContent = `Downloading ${downloaded}/${total}`;
                  progress.style.width = `${(downloaded / total) * 100}%`;

                  try {
                    for (const asset of assets) {
                      try {
                        // await fetch(url, { credentials: 'include' });
                        // make fetch use queue
                        queue.push(() => fetch(asset, { credentials: 'include' }));
                        next();
                      } catch (e) {}
                    }
                  } catch (e) {}

                  // wait for all downloads to finish
                  while (downloaded < total) {
                    await new Promise(resolve => requestAnimationFrame(resolve));
                  }

                  downloaded = 0;
                  div.style.display = 'none';
                  text.textContent = '';
                  downloading = false;
                })
              );

              menu.append(separator);
              menu.append(new anyNW.MenuItem({ label: 'Download', submenu: cacheMenu }));

              console.log(`Resource manifest loaded`);
              resolve(null);
            };
            check();
          });
        };

        // close previous caching connections
        nw.global.resetResourceCache();

        // setup client cache
        await waitForClientLoader();

        // setup resource cache
        await waitForAssetLoader();

        // setup manifest
        await waitForManifest();
      };

      prepareCacheLoader();
    }
  }

  function processWrapperPage() {
    document.body.style.margin = '0';
    document.body.style.overflow = 'hidden';
    document.body.style.backgroundColor = '#000';

    function trySanitizeFrame() {
      /** @type {HTMLElement?} */
      const frame = document.querySelector('#game-iframe, #game_frame, iframe[role="application"]');
      if (frame) {
        frame.style.position = 'absolute';
        frame.style.top = '0';
        frame.style.left = '0';
        frame.style.width = '100vw';
        frame.style.height = '100vh';
        console.log('[CSC] Wrapper page sanitized.');
      } else {
        setTimeout(() => {
          trySanitizeFrame();
        }, 50);
      }
    }

    trySanitizeFrame();
  }

  function injectBackButton() {
    // Inject a big button at the top left corner to redirect to the entry page
    const button = document.createElement('button');
    button.style.position = 'absolute';
    button.style.top = '5px';
    button.style.left = '180px';
    button.style.width = '240px';
    button.style.height = '48px';
    button.style.fontSize = '16px';
    button.style.backgroundColor = '#000b';
    button.style.color = '#fff';
    button.style.border = 'none';
    button.style.outline = 'none';
    button.style.cursor = 'pointer';
    button.style.zIndex = '10000';
    button.style.borderRadius = '8px';
    button.textContent = 'Select Provider';
    button.onclick = () => {
      changeProvider();
    };
    document.body.appendChild(button);
  }

  function Main() {
    const keydownHandler = ev => {
      if (ev.key === 'r' && ev.ctrlKey) {
        anyNW.Window.get(null).reload();
      } else if (ev.key === 'R' && ev.ctrlKey) {
        anyNW.App.clearCache();
        anyNW.Window.get(null).reload();
      } else if (
        ev.key === '0' &&
        ev.ctrlKey &&
        !checkRegex(window.location.href, anyNW?.global?.gameRegex)
      ) {
        ev.preventDefault();
        resetWindowZoom();
      }
    };
    document.body.addEventListener('keydown', keydownHandler);

    const url = window.location.href;
    if (url.startsWith('chrome-extension://')) {
      resetWindowZoom();
      return;
    }

    if (!anyNW?.global?.provider) return;

    if (anyNW.global.wrapperRegex) {
      for (const regex of anyNW.global.wrapperRegex) {
        if (url.match(regex)) {
          resetWindowZoom();
          processWrapperPage();
          return;
        }
      }
    }

    if (checkRegex(url, anyNW.global.loginRegex)) {
      resetWindowZoom();
      processLoginPage();
      injectBackButton();
    } else if (checkRegex(url, anyNW.global.pageRegex)) {
      resetWindowZoom();
      processWebGLPage();
    } else if (checkRegex(url, anyNW.global.gameRegex)) {
      processGamePage();
    } else {
      resetWindowZoom();
      injectBackButton();
    }
  }

  Main();
})();