# Credits

Outlands is MIT licensed (see `LICENSE`). Code and patterns taken from other mods of this repository (same authors):

| Source | License | Used in |
|---|---|---|
| Blueprint Research (`mods/blueprintResearch/loader.js`, `mods/blueprintResearch/lib/adapter/index.js`, `mods/blueprintResearch/lib/adapter/bootWrap.js`, `mods/blueprintResearch/lib/log.js`) | MIT (`mods/blueprintResearch/LICENSE`) | `loader.js`, `lib/adapter/index.js`, `lib/adapter/bootWrap.js`, `lib/log.js` |
| Blueprint Research industry speed (`lib/adapter/industrySpeed.js` and its tests, moved out of that mod) | MIT (`mods/blueprintResearch/LICENSE`) | `lib/adapter/industrySpeed.js`, `test/industry/industrySpeed.test.js` |
| Ship Wing (`mods/shipWing/loader.js`, `mods/shipWing/lib/adapter/index.js`, `mods/shipWing/lib/adapter/bootWrap.js`) | MIT (`mods/shipWing/LICENSE`) | `loader.js`, `lib/adapter/index.js`, `lib/adapter/bootWrap.js` |
| Living New Eden contract skills (`mods/livingNewEden/lib/adapter/contractSkills.js`: skill level read, grant and cache) | own code of this repository | `lib/founding/skills.js` |
| Blueprint Research client window and delivery (`mods/blueprintResearch/lib/adapter/handshakeHook.js`, `mods/blueprintResearch/lib/adapter/clientDelivery.js`, `mods/blueprintResearch/lib/adapter/clientService.js`, `mods/blueprintResearch/lib/adapter/chatHook.js`, `mods/blueprintResearch/client/blueprintResearch.py` window helpers, Neocom button and lifecycle, `mods/blueprintResearch/test/client/neocomHarness.py`, `mods/blueprintResearch/loader.js` client settings, `mods/blueprintResearch/config.js` string list) | MIT (`mods/blueprintResearch/LICENSE`) | `lib/adapter/handshakeHook.js`, `lib/adapter/clientDelivery.js`, `lib/adapter/clientService.js`, `lib/adapter/chatHook.js`, `client/outlands.py`, `test/window/neocomHarness.py`, `loader.js`, `config.js` |
| Ship Wing Neocom click (`mods/shipWing/client/wing.py`: an open window gives the click to the game button) | MIT (`mods/shipWing/LICENSE`) | `client/outlands.py` |
| Blueprint Drops (`mods/blueprintDrops/config.js`, `mods/blueprintDrops/lib/settingsOverride.js`, `mods/blueprintDrops/loader.js` request memo) | own code of this repository | `config.js`, `lib/settingsOverride.js`, `loader.js` |
| Market All Regions request scope (`mods/marketAllRegions/lib/wraps.js`: an async local storage opened by the player market handler, the daemon call filtered only inside it; pattern, not copied) | own code of this repository | `lib/adapter/empireMarketWrap.js` |
| Blueprint Research market filter (`mods/blueprintResearch/lib/adapter/marketHook.js`, `mods/blueprintResearch/lib/core/marketFilter.js`: order book and summary rows filtered without changing the input; `mods/blueprintResearch/config.js` integer list) | MIT (`mods/blueprintResearch/LICENSE`) | `lib/market/filter.js`, `lib/adapter/empireMarketWrap.js`, `config.js` |

EveJS server modules are only read, never copied: the mod changes one value of the live EveJS config object and
adds rows to the EveJS `structureTypes` table. The free corporation, free alliance and founding skills wrap three
EveJS service handlers on their class prototypes and call exported EveJS functions; the selected character ID is
read with the exported string and dictionary helpers of the EveJS marshal codec.

The ice buy orders (`lib/ice/buyOrders.js`, `lib/ice/buyOrderPump.js`) adapt the NPC ore buy order of the EveJS AIR
tutorial (`server/src/services/npe/airEconomyRuntime.js`, `ensureOreBuyOrder`: book check and `PlaceOrder` parameters
for an order of the station's NPC corporation). The market calls follow the Living New Eden market adapter
(`mods/livingNewEden/lib/adapter/tradeMarket.js`, own code of this repository).

The station sizes in `lib/stations/types.js` follow the source structures of the Custom Types pack
`outlands-stations` (Astrahus, Fortizar and Keepstar), EVE Online Static Data Export 3724492 (CCP Games, static data).
