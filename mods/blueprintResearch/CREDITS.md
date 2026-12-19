# Credits

Blueprint Research is MIT licensed (see `LICENSE`). Code and patterns taken from other mods of this repository (same authors):

| Source | License | Used in |
|---|---|---|
| Ship Wing (`mods/shipWing/loader.js`, `mods/shipWing/lib/adapter/index.js`, `mods/shipWing/lib/adapter/bootWrap.js`, `mods/shipWing/lib/adapter/chatHook.js`) | MIT (`mods/shipWing/LICENSE`) | `loader.js`, `lib/adapter/index.js`, `lib/adapter/bootWrap.js`, `lib/adapter/chatHook.js` |
| Ship Wing client delivery (`mods/shipWing/lib/adapter/handshakeHook.js`, `mods/shipWing/lib/adapter/clientDelivery.js`, `mods/shipWing/lib/adapter/clientService.js`, `mods/shipWing/client/wing.py` lifecycle) | MIT (`mods/shipWing/LICENSE`) | `lib/adapter/handshakeHook.js`, `lib/adapter/clientDelivery.js`, `lib/adapter/clientService.js`, `client/blueprintResearch.py` |
| Ship Wing Neocom button (`mods/shipWing/client/wing.py` `patch_neocom`, `neocom_extension`, `_sw_neo`, `_sw_wnd_class`) | MIT (`mods/shipWing/LICENSE`) | `client/blueprintResearch.py` |
| Living New Eden (`mods/livingNewEden/lib/adapter/sqliteDriver.js`) | own code of this repository | `lib/adapter/sqliteDriver.js` |
| Living New Eden client windows (`mods/livingNewEden/client/mapProbe.py` class ladders) | own code of this repository | `client/blueprintResearch.py` |
| Blueprint Drops (`mods/blueprintDrops/config.js`, `mods/blueprintDrops/lib/settingsOverride.js`, `mods/blueprintDrops/loader.js` request memo, `mods/blueprintDrops/lib/factionLoot.js` `createSeededRng`) | own code of this repository | `config.js`, `lib/settingsOverride.js`, `loader.js`, `lib/core/rng.js` |

`data/hull-graphics.json` is built by `tools/hullGraphics.js` from CCP's public EVE Online static data (SDE 3724492,
`graphics.jsonl`, field `sofHullName`) and the item type table of EveJS.

EveJS server modules are only called, never copied: `rewardRedeemTokens.grantOnce` delivers the claimed blueprint
original through the redeem queue.
