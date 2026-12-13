# Crave Saga NW.js Client

This repo provides a third-party nw.js wrapper for the game with added QoL features:

* Auto scaling
* Fullscreen toggling
* Window size lock: resize the client, right-click in the game, and select **Lock window size**. Select it again to resize or enter fullscreen. The lock stays on when switching providers and resets when you quit. It does not change game zoom.
* Muting
* Always on top
* Blackout (to reduce distraction)
* Ambient background
* Screenshot
* AP/RP trackers
* Notifications
  * Battle end
  * Expeditions
  * AP full
  * RP full
* Proxy support
* FANZA and DMM region cookie overrides (enabled by default). Set `fanzaRegionCookie` or `dmmRegionCookie` to `false` in `config.ini` and restart that provider to remove its override.
* Provider selector (EROLABS, Johren, nutaku, DMM)
