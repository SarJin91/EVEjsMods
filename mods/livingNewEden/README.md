# Living New Eden

## For players

- **What you see:** NPC factions hold systems, fight wars and post buy orders and war contracts. Faction fleets fly in space near you, and you get events, salvage sites, war mail and news.
- **Where:** in space and in Local chat: `!mods` lists the commands (for example `!front`, `!board`, `!map`). On the server PC you can open a status page in the browser at `http://127.0.0.1:26410/`.
- **What to turn on:** the mod in the launcher, then restart the server. **Preset** in the group **Start here** (Configure) is **Recommended** by default; **None** turns those features off.
- **Check:** type `!mods setup` in Local chat: one line per mod, what works and how to turn on what does not. You may also get a short welcome mail.
- **Custom items:** with Custom Types on, `!mods setup` shows the custom items code of the server (for example `ct-1a2b3c4d`). When that code changes, every character gets one mail with the new code and how to update the client data.

## Overview

A living universe for EveJS. NPC factions hold territory, gain and lose
influence, build stations, run an economy, move fleets and fight wars while
you play. Most of this is simulated as records in the mod's own SQLite
database (a fleet far from players is a row, not a ship in space), and battles
far from players are settled by the mod's own resolver. Some effects are
visible in the game.

Version 0.9.1, for EveJS 261130.2. Runs on Node 24 and newer.

## Changes

- 0.9.2: Fuel Station (a Custom Types item) shows as a large fuel tank that
  every pilot in the system sees and can warp to, and it can stand closer than
  50 km to gates and stations. Owners sell fuel and buyers pay from a window in
  the client, with no docking and no chat commands (`fuelDepots.enabled` stays
  off). Local shows only pilots you can meet. Factions short of isotopes keep
  moving with what they hold. A material flow ledger and per-faction shortage
  profiles follow where minerals come from and go (`materials.enabled` stays
  off). Client windows over their size limit log one warning. Population
  pilots docked at a station show in its guest list
  (`population.live.stationGuestsEnabled`, `population.live.maxGuestsPerStation`),
  and under OVERLOADED or SHED the player's system still gets a small garrison
  at the station (`governor.playerFloor.enabled`,
  `fleetExposure.presence.playerFloor.enabled`, 3 ships, once a minute).
- 0.9.1: the status page no longer shows working factions as BLOCKED when all
  their buy offers are open and wait for deliveries, or when hulls are missing
  only because the minerals to build them are still being mined. Rogue Drones
  no longer stop at gates for lack of isotopes they cannot buy (no treasury);
  `survival.fuel.exemptKinds` (default `hive`) sets which faction kinds jump
  without fuel.
- 0.9.0: plays on the galaxy of the Create New Eden mod. Routes and the status
  page map show only that galaxy, Pochven and wormhole space; each faction
  starts in its new capital and guards gates more strongly near it. Nothing to
  set: high-sec, low-sec and null-sec all get an owner. Trade hubs, gank
  systems and starter systems of NPC pilots come from that galaxy too, unless
  you set them yourself. It needs a new world. On a world made for another map,
  or with a galaxy this version cannot read, every service that writes to the
  saved world stays off (only backups still run): its factions, fleets, pilots
  and corporations do not change, and the console line `galaxy: ...` gives the
  reason. Without that mod nothing changes.
  Also in 0.9.0, on any map:
  - Pilots of NPC fits from killmails fly with a character name of their
    faction, and pirate pilots show red (outlaw) in the overview, also after
    the scene around them went to sleep and woke up.
  - Fitted pirates with a microwarpdrive get its signature bloom while they
    chase you, so drones and turrets hit them as they should.
  - With `npcHostility.enabled`, empire navy ships that no other driver
    commands attack pirates near them. Ships already fighting a player, ships
    of live LNE battles and garrisons, and ships commanded by other mods keep
    their orders.
  - On a generated galaxy the start stations of a faction spread over its
    systems, and the territory trim no longer shrinks factions to their
    capital. Systems a world already lost that way come back once at the next
    start, but only those nobody has taken since
    (`strategy.trimRestoreEnabled`, on).
  - The first save of a large pilot population is several times faster.
- 0.8.0: factions build many more stations: the old low caps no longer stop
  them, a build starts with half of the materials in stock, and a faction with
  no other site builds in its own quiet systems (`construction.fillEnabled`,
  on). The Recommended preset also plans civil structures of the empires and
  pirates. Public structures let every pilot dock, fit and repair. New and off
  by default: faction control towers (`factionPos.enabled`), guard fleets of
  those towers (`guardPosts.enabled`) and live battles with the roles of the
  Dangerous NPC mod (`materialization.dangerNpc.enabled`). The mod now ships
  2046 ship fits from public killmails, and pirate NPCs can fly about 900 of them
  (`realFits.enabled`, off by default) and drop about half of the fit.
- 0.7.0: Recommended is now the default preset: after the update a server
  without an explicit preset turns on the Recommended features. To keep the
  old behavior set Preset to None. The preset also turns on the empowered
  Deathless Circle (`invaderEconomy.deathlessEmpowered`).

## What you see with the default settings

- With the Recommended preset (the default): faction fleets as ships in space
  near you, events and salvage sites, war mail and news, `!front` in Local,
  NPC buy orders and war contracts (see Recommended preset).
- Belt rats in a system held by a pirate faction belong to that faction.
- In empire-held null-sec, empire navy fleets guard the belts. They attack
  pilots with negative standing; attacking them costs standing.
- Killing pirate NPCs in a pirate-held or contested system gives a small
  standing plus with the empire (or CONCORD) fighting them.
- Factions post buy contracts for minerals at their stations; delivering pays ISK.
- Player kills lower the influence of the system holder and can free the system.
- A hostile faction can besiege a player Upwell structure in null-sec (hull
  phase only with asset safety and recent activity of the owner corporation).
- A faction takes a system only after anchoring a sovereignty structure (TCU).
- A read-only status page in your browser: `http://127.0.0.1:26410/`.

Network: by default the server reads Jita prices over HTTPS from
`market.fuzzwork.co.uk` (at most every few hours). Turn it off with
`EVEJS_LNE_TRADE_EXTERNAL_PRICE_ENABLED=0`.

## Off by default

- The **Danger** group of modules: `virtualCorps`, `sovProjection`,
  `structures`. The modules `events`, `sites` and `materialization` default to
  `false` in the table below, but the Recommended preset turns them on; with
  Preset None they stay off. Without `materialization`, mod fleets never appear
  in space as ships and there are no hunts on players.
- Newer features (world bosses, galactic seasons, nemesis captains, NPC pilot
  population, wormhole corporations, faction and native incursions, Triglavian
  bridge, archaeology, in-game map and job board, online backups, webhook
  alerts, and others) each have their own `...enabled` flag, all off. Every flag
  is listed with its description in `.env.example`.
- Experimental: fresh bounty leads from a probe scan near a wanted target
  (`EVEJS_LNE_BOUNTY_LEAD_ENABLED`) and the blurred wanted layer of the
  observer galaxy map (`EVEJS_LNE_BOUNTY_OBSERVER_LAYER_ENABLED`). Both need
  `EVEJS_LNE_BOUNTY_ENABLED=1`.
- AI features: Local chatter lines (`EVEJS_LNE_CHATTER_AI_*`) and the ship AI
  companion (`EVEJS_LNE_SHIP_AI_*`) use an OpenAI-compatible chat completions
  API (default base URL `https://integrate.api.nvidia.com/v1`). They are off by
  default and need your own API key. The key is read **only from the
  environment or `.env`**, never from `settings.json`; no key ships with the mod.
  The optional ship AI voice needs a separate Piper TTS HTTP service that is not
  included.

## Recommended preset

The launcher field **Preset** (group **Start here**; `preset` in
`settings.json`, or `EVEJS_LNE_PRESET` in `.env`) is **Recommended** by
default. It turns on 19 tested switches you can see in the game: faction
fleets as ships in space (live fleets, convoys and miners, fleets at rest,
garrison patrols, pursuit of players, standing colours), events and salvage
sites, war mail, news and `!front`, NPC buy orders, war contracts, a faster
start after a long downtime, civil structures of the empires and pirates
(mod data; their projection into the game is a separate switch) and the
empowered Deathless Circle
(`invaderEconomy.deathlessEmpowered`: raids and defense from its Zarzakh HQ;
it acts only once `invaderEconomy.enabled` and the invasion home base switches
are on, and stays quiet until then). The list with the reason for each switch is in
`docs/guide.html` (Recommended settings). **None** (`EVEJS_LNE_PRESET=none`)
turns the whole set off, also where a launcher switch still shows on.

A value you set yourself, in the launcher, `.env` or the environment, always
wins over the preset; the console line `preset recommended (...)` names the
keys you set. The launcher form shows the Recommended values: turn a feature
off with its own switch. Restart the server after a change. Use the
`hotPathPerf` mod with its own preset `recommended` as well: live ships and
sites load the server paths it speeds up.

## Launcher-only install: what is on after install

The Recommended preset is the default, so the three switches of the launcher
group **NPC ships in space** are on after install and faction fleets near you
become ships in space. Fleets far from players stay virtual: a record on the
status page map, not a ship in the game or on the directional scanner. To stop
the ships in space, switch one of these off (Configure) and restart the server:

| Launcher field | Key | Env |
|---|---|---|
| Module: Live fleets | `modules.materialization.enabled` | `EVEJS_LNE_MATERIALIZATION_ENABLED` |
| Live convoys and miners | `fleetExposure.enabled` | `EVEJS_LNE_FLEET_EXPOSURE_ENABLED` |
| Live fleets at rest or passing through | `fleetExposure.presence.enabled` | `EVEJS_LNE_FLEET_EXPOSURE_PRESENCE_ENABLED` |

Live convoys and miners covers convoys crossing your system and mining fleets
STAGED there. Live fleets at rest or passing through covers every other fleet
in your system, including fleets in transit, and also needs
`battle.liveLossImport.enabled` (on by default). While
`modules.materialization.enabled` or `fleetExposure.presence.enabled` is off,
the console prints `fleets stay virtual (no ships in space): turn on ...`, or
`some fleets stay virtual (...)` when only the presence switch is missing,
with the missing keys.

## Modules

Each core module has a switch. A module that is off leaves its tables as they
are; switching it on again continues from the stored state. Services that need
a disabled module stay off with the reason `dependency_disabled`.

| Key | Env | Default | When off |
|---|---|---|---|
| `modules.graph.enabled` | `EVEJS_LNE_GRAPH_ENABLED` | `true` | No galaxy graph: routes and the faction AI have no map; wormhole routing is off too. |
| `modules.world.enabled` | `EVEJS_LNE_WORLD_ENABLED` | `true` | Territory, influence and occupation stand still; occupation, liberation, standings, invasions, salvage, mining, construction and sov projection are off too. |
| `modules.fleets.enabled` | `EVEJS_LNE_FLEETS_ENABLED` | `true` | Virtual fleets stand still and their events wait; battles, hunts, logistics, sieges and invasions are off too. |
| `modules.scheduler.enabled` | `EVEJS_LNE_SCHEDULER_ENABLED` | `true` | No deadline queue passes; due events wait in the table. Nearly every gameplay service is off too. |
| `modules.strategy.enabled` | `EVEJS_LNE_STRATEGY_ENABLED` | `true` | Factions make no reviews (no targets, fronts, upkeep or tribute); stations, economy, sieges and hunts are off too. |
| `modules.battle.enabled` | `EVEJS_LNE_BATTLE_ENABLED` | `true` | Battle events wait, engaged fleets wait, the world state is untouched. |
| `modules.events.enabled` | `EVEJS_LNE_EVENTS_ENABLED` | `false` | The Event Director creates no events near players; queued director pulses wait. |
| `modules.sites.enabled` | `EVEJS_LNE_SITES_ENABLED` | `false` | No new sites in space; sites being cleaned up wait until it is on again. |
| `modules.materialization.enabled` | `EVEJS_LNE_MATERIALIZATION_ENABLED` | `false` | Fleets near players stay virtual, no live ships; live battles of a previous boot are finished virtually. |
| `modules.persistence.enabled` | `EVEJS_LNE_PERSISTENCE_ENABLED` | `true` | The mod does not open its database; every service with state is off. |
| `modules.telemetry.enabled` | `EVEJS_LNE_TELEMETRY_ENABLED` | `true` | No metrics timer, tick sampling or metrics file; the load governor is off too. |
| `modules.presence.enabled` | `EVEJS_LNE_PRESENCE_ENABLED` | `true` | The mod does not know where players are. Read only, nothing changes in the database. |
| `modules.virtualCorps.enabled` | `EVEJS_LNE_VIRTUALCORPS_ENABLED` | `false` | No new EveJS characters and corporations for factions. Identities already created stay in EveJS unchanged. |
| `modules.sovProjection.enabled` | `EVEJS_LNE_SOVPROJECTION_ENABLED` | `false` | No sovereignty writes into EveJS; the last projected sovereignty stays as it is. |
| `modules.structures.enabled` | `EVEJS_LNE_STRUCTURES_ENABLED` | `false` | Faction structures in EveJS are frozen; switching on again adopts them. |

## Configuration

Layers, the higher one wins per key:

1. defaults in `config.js`;
2. the preset (see Recommended preset);
3. `settings.json` next to the mod (written by the EveJS Launcher **Configure** dialog);
4. `.env` next to the mod (copy `.env.example`; every key is documented there);
5. environment variables `EVEJS_LNE_*`.

A setting changes only after a server restart. A bad value logs a
`config: warning` line and the lower layer applies. The status page shows the
effective configuration and where each value comes from;
`node mods/livingNewEden/tools/effectiveConfig.js [--compose <file>] [--json]`
prints it from the command line.

- Whole mod off: `EVEJS_LNE_ENABLED=0` (services do not start) or
  `EVEJS_LNE_NO_INSTALL=1` (no hooks at all).
- Mod data: `${EVEJS_DATA_ROOT}/mods/livingNewEden`, or
  `<EveJS folder>/_local/mods/livingNewEden` on a native install. Back it up
  with the rest of your server data.
- Work limits (fleets in the world, events per scheduler pass, live ships per
  system and in total, new sites per system, sovereignty writes) are the
  `limits.*` keys. Every limit is a setting; none is hard-coded.

## Install notes

- The mod runs its services only in the EveJS world process, after the world
  has booted. Look for `[LivingNewEden] ready (world process)` in the console,
  then a `services: ...` line with the state of every service.
- At start the mod checks the EveJS functions it hooks. A changed EveJS logs
  `DRIFT` and the affected part of the mod stays off; the game keeps running.
  See `docs/evejs-update.md` before updating EveJS.
- Load `loader.js` **after** the other mods of this collection: with Docker
  or a manual `--require` setup, put its `--require` last. The launcher
  manifest lists those mods (and autopilotjumpzero, moonoreanomalies,
  soloprogressionbalance) in `loadAfter`, so the launcher loads it after them.
  Some of those mods compile EveJS files themselves; a hook of this mod whose
  file was compiled that way logs `hook "<name>" not installed` at boot or
  60 s later. A launcher update keeps `mods/livingNewEden/.env`.
- `clientHook.js` is a second, optional preload used only by the in-game job
  board and map windows. With Docker or a manual `--require` setup, add
  `--require <path>/mods/livingNewEden/clientHook.js` **before** `shipWing` and
  other mods that patch the client handshake. The launcher preloads only
  `loader.js`, so those two windows are not available there.
- Docker: add `--require /app/mods/livingNewEden/loader.js` to the server
  command and rebuild the image. Keep the data directory on a volume.

## Operator tools

Run with the server stopped, from the EveJS folder:

- `node mods/livingNewEden/tools/resetWorld.js [--dry-run|--apply]` resets the
  mod's world state (makes a backup first). Free corporations stay. When the new
  world is for a galaxy of the Create New Eden mod, add `--galaxy <file>` with
  its `galaxy.json` (in `mods/createNewEden` of the server data directory): free
  corporations with a home outside that galaxy are closed.
- `node mods/livingNewEden/tools/compactWorld.js [--dry-run|--apply]` compacts
  the mod database (with a backup).
- `node mods/livingNewEden/tools/retentionStats.js` shows table sizes (read only).
- `node mods/livingNewEden/tools/inspectGameStoreSchema.js <world.sqlite copy>`
  checks the integrity of a database copy (never run it on the live file).
- `node mods/livingNewEden/tools/account/setGm.js on|off <account> [--dry-run]`
  removes or restores GM rights of an account; `setGm.js status [<account>]`
  shows them.
- Real NPC fits data ships with the mod; players build nothing. To refresh it
  (offline, in this order after an SDE or strength catalogue update):
  `tools/buildKillmailLibrary.js --killmails <folder> --out <file>` with daily
  archives from https://data.everef.net/killmails/ (needs `bzip2`),
  `tools/buildRealFitCatalog.js --library <file>`, `tools/buildRealFitReference.js`,
  then `tools/buildRealFitStrength.js`. The last three take `--check` (exit 0 = the
  committed file is up to date). The battle strength overlay is used only with
  `EVEJS_LNE_REAL_FITS_ENABLED=1` and `EVEJS_LNE_REAL_FITS_STRENGTH_ENABLED=1`.

More documentation:

- `docs/guide.html`: tutorial, recommended settings, FAQ and every setting with its env name (open in a browser; rebuild with `node mods/livingNewEden/tools/buildGuide.js`). Online: https://sarjin91.github.io/EVEjsMods/mods/livingNewEden/docs/guide.html
- `docs/player-guide.md`: what a player sees in the world.
- `docs/operator-runbook.md`: start, switches, backups, restart guard, alerts, status page.
- `docs/evejs-update.md`: checklist for an EveJS update.
- `docs/game-master.md`: the AI Game Master hint sources and steps.
- `tools/downtime/README.md`, `tools/measure/README.md`, `tools/heapAudit/README.md`:
  measurement tools.

## Backups

Stop the server, then copy the mod data directory, always with the
`world.sqlite-wal` and `world.sqlite-shm` files. `compactWorld.js --apply` and
`resetWorld.js --apply` make their own copy first. An optional online backup
(`EVEJS_LNE_BACKUP_ENABLED=1`) copies `world.sqlite` in small steps while the
server runs and keeps the newest copies in `<data dir>/backups/`. It copies only
the mod database: a cold copy of the whole server data is the only state that
is consistent for both EveJS and the mod.

## Chat commands

`!mods` in Local lists the chat commands of the installed mods. With the
matching features on: `!front` (war state here), `!jobs` (front job board),
`!map` (link to the mod map on the status page), `!board` (the job board
window), `!settings` (mod settings panel, allowed characters only).

## Outlands survival rules

When the Outlands mod runs, the mod reads its rules and follows some of them
for NPC factions and virtual pilots. Without Outlands nothing changes. The
status page view `survival` (`/api/views/survival`) shows the contract state,
the rules in use with their values, the isotope reserves of all factions and
the counters of what the rules cost the world.

| Outlands rule | What LNE does | Config keys |
| --- | --- | --- |
| Gate fuel | Virtual fleets pay isotopes per gate jump from the faction reserve; factions buy isotopes, ice miners and buy offers refill it; a fleet without enough isotopes waits, except retreats, trips home and the roles in `survival.fuel.unrefusedRoles`, which travel, pay what the reserve has and count the rest as shortfall | `survival.fuel.*` |
| Fuel bay | Wrecks of NPC ships carry isotopes for the bay size in jumps | `survival.fuel.*` |
| Empire market | NPC trade only uses the stations where Outlands shows the item | `survival.market.enabled` |
| Insurance block | No LNE insurance payouts while Outlands blocks insurance | `survival.enabled` |
| Gate toll (ISK) | Not applied: LNE fleets do not pay it; the log says so once each time the toll turns on | none |
| Repair cost x10 | Not applied: virtual losses are settled by the battle model, not by repairs | none |
| Industry cost x1000 | Not applied: faction production has its own costs and limits | none |
| Medical clone | Not applied: virtual pilots have no clones | none |
| Outlands stations | Not applied: NPC factions keep their own stations and markets | none |
| Full NPC loot | Not applied: LNE wrecks keep their own loot rules | none |

`survival.enabled` off turns all of it off; `survival.refreshMs` sets how
often the rules are read again.

## Fuel stations

Off by default (`fuelDepots.enabled`). A player sells isotopes from a deployed
Mobile Depot or Fuel Station without docking.

- **Getting a station:** the Fuel Station (type 340560) comes with the
  customTypes mod. Buy its blueprint 340561 in the customTypes blueprint shop
  and build it with the Mobile Depot materials, or spawn it as a GM. Apply the
  customTypes client data first, otherwise the client does not know the type.
- **Look:** in space it shows a large storage tank instead of the small Mobile
  Depot (`fuelDepots.look.graphicId`, default 2007; 0 keeps the Mobile Depot
  model). Show Info and the hangar keep the Mobile Depot look. The menu, the
  hold, reinforce and scoop work as for a Mobile Depot.
- **Beacon:** the station is a global ball (`fuelDepots.look.global`), so every
  pilot in the system sees it in the overview and can warp to it without
  probes. If the overview profile hides the Mobile Depot group, turn that group
  on. `fuelDepots.look.typeIds` lists the types that get the look and the
  beacon; a vanilla Mobile Depot stays small and needs probes. Stations in
  systems the server loads before the mod starts (Jita, always-on systems) get
  the look once at start, up to `fuelDepots.look.refreshMax`.
- **Placement:** a Fuel Station may be launched near stargates and stations
  (`fuelDepots.placement.anywhere`), down to `fuelDepots.placement.minSurfaceMeters`
  (default 5000 m) from the placed station, 2500 m ahead of the ship, to the
  gate or station surface. A Mobile Depot
  keeps the 50 km rule. The 6 km to another depot, 40 km to a tower and the ESS
  field still apply to both. One system takes at most
  `fuelDepots.placement.maxPerSystem` stations in space (default 10, 0 = no
  limit), so the overview does not fill up.
- **Selling:** put isotopes into the station hold, right-click the station,
  pick "Fuel station", set the price and press "Open sale". The Neocom button
  "Fuel stations" opens the same window; its "My stations" tab lists your
  stations with stock, sold units and ISK, and lets you change the price or
  close the sale.
- **Buying:** the Neocom window lists stations in the system and nearby. Fly
  within `fuelDepots.accessRangeMeters` (default 2500 m), press "Buy" or "Buy
  to full", then "Confirm". The fuel goes into the fuel bay, the rest into the
  cargo hold; the buyer pays the owner directly.
- **Owner mail:** when a sale finishes, the owner gets an EVE mail with the
  units, ISK and system, batched with the other Living New Eden notices
  (needs `notices.enabled`). The buyer sees the result in the window.
- **Sweep:** every `fuelDepots.sweepIntervalMs` the mod checks up to
  `fuelDepots.sweepPageSize` open stations. A station that is gone (destroyed,
  scooped) closes, and its unfinished sales refund the buyer; a reinforced
  station pauses and reopens after reinforce. A purchase that lost its step
  is resumed, a reservation older than `fuelDepots.quoteTtlMs` that never
  charged is cancelled, and finished sales older than
  `fuelDepots.saleRetentionMs` are deleted together with their item receipts.
- **Status:** the observer view "Fuel depots" shows the counters; telemetry
  has the `fuelDepots.*` metrics.

## Known limits

- Catch-up after a long downtime is bounded, not complete.
- No guaranteed number of virtual NPCs without a benchmark on your hardware.
  The limit is the scheduler throughput, not the server tick.
- Wormhole space has no sovereignty like null-sec.
- Some tables grow without retention; use `compactWorld.js` offline. The
  server never runs `VACUUM`.
- The battle resolver is the mod's own model, calibrated offline; EFS is not a
  dependency.
- `--require` is baked into a Docker image: enabling or disabling the mod
  there means a rebuild, or `EVEJS_LNE_NO_INSTALL=1` in the environment.

## Tests

Source repository only: the release zip has no `test/` folder or `RunTests.bat`.

`node mods/livingNewEden/test/run.js` (or `RunTests.bat`). Tests that use
SQLite need `better-sqlite3`; without it, preload the `node:sqlite` shim:
`node --require ./mods/livingNewEden/tools/liveSim/sqliteShim/preload.js mods/livingNewEden/test/run.js`.

Credits for ported code: `CREDITS.md`.
