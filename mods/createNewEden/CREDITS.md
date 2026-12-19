# Credits

Create New Eden is MIT licensed (see `LICENSE`). Code and patterns taken from other mods of this repository (same
authors):

| Source | License | Used in |
|---|---|---|
| Outlands start and settings (`mods/outlands/loader.js`, `mods/outlands/config.js`, `mods/outlands/lib/log.js`, `mods/outlands/lib/settingsOverride.js`, `mods/outlands/lib/adapter/index.js`, `mods/outlands/lib/adapter/bootWrap.js`) | MIT (`mods/outlands/LICENSE`) | `loader.js`, `config.js`, `lib/log.js`, `lib/settingsOverride.js`, `lib/adapter/index.js`, `lib/adapter/bootWrap.js` |
| Outlands client delivery (`mods/outlands/lib/adapter/handshakeHook.js`, `mods/outlands/lib/adapter/clientDelivery.js`, `mods/outlands/lib/adapter/clientService.js`) | MIT (`mods/outlands/LICENSE`) | `lib/adapter/handshakeHook.js`, `lib/adapter/clientDelivery.js`, `lib/adapter/clientService.js` |
| Outlands galaxy map probe (client overrides with undo, planner rebuild, test harness) | MIT (`mods/outlands/LICENSE`) | `client/createNewEden.py`, `test/clientHarness.py` |
| Outlands test runner and helpers (`mods/outlands/test/run.js`, `mods/outlands/test/helpers.js`) | MIT (`mods/outlands/LICENSE`) | `test/run.js`, `test/helpers.js` |

Outlands lists the earlier sources of these files in `mods/outlands/CREDITS.md`.

EveJS server modules are only read, never copied: the mod wraps the two exported readers of
`server/src/services/_shared/referenceData.js`, the start station of new characters and the school profile in memory. The client code uses
only names of the game client API. The behavior of the route planner was checked against the public source of
`carbonengine/pathfinder` (MIT); no code was copied from it.

`data/universe.json` is made from the public EVE Online static data of CCP Games.
