# Credits

Mod Items Browser is MIT licensed (see `LICENSE`). Code and patterns taken from other mods of this repository:

| Source | License | Used in |
|---|---|---|
| Outlands loader and adapter (`mods/outlands/loader.js` world gate, bootWorld hook and request memo, `mods/outlands/lib/adapter/index.js`, `mods/outlands/lib/adapter/bootWrap.js`, `mods/outlands/lib/adapter/gameModules.js` symbol helpers, `mods/outlands/lib/log.js`) | MIT (`mods/outlands/LICENSE`) | `loader.js`, `lib/adapter/index.js`, `lib/adapter/bootWrap.js`, `lib/adapter/gameModules.js`, `lib/log.js` |
| Outlands config and settings override (`mods/outlands/config.js` layers and value checks, `mods/outlands/lib/settingsOverride.js` copied unchanged) | MIT (`mods/outlands/LICENSE`) | `config.js`, `lib/settingsOverride.js` |
| Outlands window rate limit (`mods/outlands/lib/window/index.js`: `createRateLimit`, character of a session) | MIT (`mods/outlands/LICENSE`) | `lib/adapter/rpcGuards.js` |
| Outlands and Blueprint Research client service (`mods/outlands/lib/adapter/clientService.js`, `mods/blueprintResearch/lib/adapter/clientService.js`: BaseService subclass, `fromWire`/`toWire`, service registration) | MIT (`mods/outlands/LICENSE`, `mods/blueprintResearch/LICENSE`) | `lib/adapter/clientService.js` |
| Outlands test runner (`mods/outlands/test/run.js`) | MIT (`mods/outlands/LICENSE`) | `test/run.js` |
| Outlands client delivery (`mods/outlands/lib/adapter/handshakeHook.js`, `mods/outlands/lib/adapter/clientDelivery.js`, client settings and delivery arming in `mods/outlands/loader.js`) | MIT (`mods/outlands/LICENSE`) | `lib/adapter/handshakeHook.js`, `lib/adapter/clientDelivery.js`, `loader.js` |
| Client window and Neocom button (`mods/outlands/client/outlands.py` lifecycle, class ladders and Neocom extension; `mods/livingNewEden/client/fuel.py` Neocom registration; `mods/blueprintResearch/client/blueprintResearch.py` text field ladder and paging; `mods/shipWing/client/wing.py` combo and checkbox fallbacks) | MIT (each mod's `LICENSE`) | `client/browser.py` |

The item list comes only from the read-only catalog API of the Custom Types mod (`catalog()`, `catalogType()`);
EveJS tables are not read. EveJS server modules are only read, never copied: the mod wraps the exported
`bootWorld` and registers one service through the EveJS service manager.

The category to kind table in `lib/catalog/kinds.js` uses category IDs of the EVE Online Static Data Export 3724492
(CCP Games, static data).
