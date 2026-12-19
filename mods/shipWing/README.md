# Ship Wing (EveJS mod)

## For players

- **What you see:** copies of the fitted ships in your ship's Ship Maintenance Bay fly with you as a wing. If an NPC destroys a copy, the real ship is lost. Test build.
- **Where:** type `!wing launch`, `!wing return` or `!wing status` in Local chat; `!wing ui` opens the Ship Wing window.
- **What to turn on:** the mod in the launcher, with **SMB Rigs (Ship Maintenance Bay)**, **Custom Types** and **Custom Types client data**. Your ship needs an SMB rig fitted to carry a wing. No window? Click **Configure** at Ship Wing, turn on **Client window**, restart the server.
- **Check:** with Living New Eden on, `!mods setup` in Local chat shows what is missing.

## Overview

A pilot launches "copies" of the fitted ships in their current ship's Ship Maintenance Bay. Any hull works: the mod has no host or wing-ship type limit. A ship only needs to be assembled and flyable with your skills. A copy follows the pilot, can mine, fight NPCs, salvage and repair, and comes back on command. The real ship stays in the bay and is locked while its copy is in space. If an NPC destroys the copy, the real ship is lost: wreck, killmail, and the ship leaves the bay.

Most hulls have no Ship Maintenance Bay in their type data. The separate mod `smbForEveryShip` (SMB Rigs) gives a hull a bay only with a Ship Maintenance Bay rig fitted; the rig sets the size of the bay.

## Requires

- `smbForEveryShip`: copies come from the ships in the bay, and without a bay there is nothing to launch. The manifest lists it in `requires`, so the launcher names it when it is missing or off in the mod list. Turn it on in the launcher (its `enabled` setting is on by default), fit an SMB rig on the host and see [Client data](#client-data).
- The client window is on by default (`clientWindowEnabled=true`): `!wing ui` opens it. With it off, use the `!wing` commands in Local (`!wing launch`, `!wing status`, ...).

## Client data

Most hulls have no Ship Maintenance Bay in the client's own data, so the client shows no bay to launch from. Close the client and enable **Custom Types client data** in the launcher: it applies the client data (the bay of smbForEveryShip: the client lists a small marker bay on every ship, the real size comes from the SMB rig on the server, and nothing fits without a rig) and keeps it in sync before each game start. It is a separate package in the mod list: a launcher update of this mod does not add it, add it yourself once.

Advanced / Docker: without the launcher package, close the client and run `mods/customTypes/client/ApplyClientData.bat apply` (see the smbForEveryShip README, section "Advanced / Docker").

Version 0.9.0 is a test version. The mod is on as soon as it is turned on in the launcher (`enabled=true` by default), starts with the Recommended preset, and every feature has its own switch.

## Warning: test servers first

Turn the mod on for players only after you have tried it on a test server.

1. **Losing a copy loses the ship.** When an NPC destroys a copy, the mod deletes the real ship and its fit, drops part of the modules into a wreck under the normal loot rules and posts a killmail for the pilot. If settling the loss fails (for example the hull is in use), the mod retries every `lossSettleRetryMs`. After `lossSettleMaxAttempts` tries the ship stays locked until a restart, and the log has a `LOSS NOT SETTLED` line.
2. **Repackage and resale.** The loss is settled by ship item ID wherever the ship is (bay, or station hangar after the host ship was repackaged). If the ship was sold before a retry, the record ends as `OWNER_CHANGED`: the mod never destroys another player's ship, and it logs a line for the admin.
3. **Move scan limit.** While any wing record exists on the server (including `LOST`), every item move with more than `guardMaxScannedIds` items (default 4096) is refused, for every player.

## Requirements and basic rules

- The ship must be the pilot's own, assembled (not packaged), and the pilot must have the skills for the hull.
- While a copy is out, its real ship cannot be boarded, launched, refitted or moved (`Ship is deployed as a wing copy. Use !wing return first.`).
- Copies warp with the pilot and land in formation around the pilot (see [Warping with the pilot](#warping-with-the-pilot)); a copy that cannot join the warp returns to the bay.
- A copy returns to the bay by itself when the pilot docks, jumps, logs off or changes ship, when the host ship disappears, or when the copy stays further than `controlRangeMeters` for longer than `outOfRangeGraceMs`. Damage on the copy is written back to the real ship.
- A server restart ends every copy (copies are transient).
- Do not launch copies in a dungeon or in the Abyss: the copy's wreck has no dungeon scope and can end up out of reach.

## Wing rigs

A pilot can have `maxWingPerPilot` copies out (default 10). Each Hangar Wing Coordinator rig fitted to the host ship adds its bonus (`wingRigBonusesEnabled`, on). The rig types come from the `hangar-fleet-rigs` pack of `mods/customTypes`; the bonuses are server settings (`wingRigBonuses`).

| Size | I (calibration 150) | II (200) | Elite (250) |
|---|---|---|---|
| Small | +5 | +7 | +10 |
| Medium | +6 | +9 | +13 |
| Large | +8 | +11 | +16 |
| Capital | +10 | +15 | +22 |

The bonuses add up and there is no upper limit; how many rigs fit is decided by the ship's calibration (400 → at most two). With two rigs a pilot gets at most 25 copies with Small rigs, 29 with Medium, 34 with Large and 42 with Capital rigs, if the bay holds that many ships. Taking a rig off lowers the limit for new launches only; copies already out stay.

## Docked

When you are docked, the window and `!wing status` list the ships in your active ship's Ship Maintenance Bay read-only. Every row shows why it cannot act: `you are docked` for your own ships, `not your ship` in chat (`not yours` in the window) for a ship owned by someone else. Launch, cargo and every other order need you to undock first.

## Chat commands (Local)

The reply goes only to the pilot as a system line. Other players do not see the command. Other chat lines pass through unchanged. The trigger is `chatTrigger` (default `!wing`).

| Command | Effect | Needs |
|---|---|---|
| `!wing launch` | Launches copies from the bay, lowest item ID first, up to the copy limit: `maxWingPerPilot` (10) plus the bonuses of the fitted wing rigs. | |
| `!wing launch <text>` | Launches the first ship whose name contains the text, or whose type or item ID equals it. | |
| `!wing return [text]` | Copies fly to the pilot and go back into the bay within `recallRangeMeters` (or after `recallTimeoutMs`). | |
| `!wing status` | Ships in the bay and copies in space: state, distance, task, refusal reason. | |
| `!wing ui` | Opens the Ship Wing window. `!wing ui auto on\|off` opens it at every login. | `clientWindowEnabled` |
| `!wing hold [text]` | Copies stop their task and follow the pilot. | `miningEnabled` or `combatEnabled` |
| `!wing mine [text]` | Copies pick rocks and mine; ore is unloaded to the pilot. | `miningEnabled` |
| `!wing attack [text]` | Copies attack the pilot's target (or pick an NPC themselves, see Auto target). | `combatEnabled` |
| `!wing salvage [text]` | Copies with a Salvager salvage wrecks; loot goes to the pilot's cargo hold. | `salvageEnabled` |
| `!wing drones auto\|off [text]` | Drone mode of the copies. `auto`: combat drones launch when the copy has a target. `off`: drones come back now. | `dronesEnabled` |
| `!wing board [text]` | Board your own copy: the copy ends and you sit in the real ship at its place. | `boardEnabled` |
| `!wing formation [name]` | Shows or sets the formation: `none`, `wedge`, `line`, `column`, `sphere`. | `formationEnabled` |
| `!wing store [name\|off]` | Sets the hauler: a ship in the bay that takes ore when the copies' own ships are full. Memory only. | `miningRealCargoEnabled`, `miningRealCargoStoreEnabled` |
| `!wing cargo [name\|host]` | Holds of the pilot's ship and of the ships in its bay: hold kind, used/capacity m3, items. | `cargoPanelEnabled` |
| `!wing move <from> to <to\|host> [type]` | Moves stacks between those holds (ore hold, then cargo, then the pilot's Fleet Hangar), as much as fits. | `cargoPanelEnabled` |
| `!wing move all to host [type]` | Collects the ore holds and cargo holds of every ship in the bay into the pilot's ship, stack by stack, until it is full. | `cargoPanelEnabled`, `cargoCollectAllEnabled` |

Common refusals: `no target - shoot or lock an NPC first`, `copies attack only NPC ships and NPC site structures`, `the target is too far from your ship`, `no module of the copy can be used on that target`, `no mining module online`, `no turret online`, `out of ammo - return it to reload`, `this order is not available now` (the feature is on but its hook is missing), `unknown order` (the feature is off or its probe failed).

## Features

Each feature has its own flag (all keys are in `.env.example`). A feature whose server functions changed in an EveJS update turns itself off with one log line `... NOT available - <reason>`; the rest of the mod keeps working.

- **Mining** (`miningEnabled`). Copies mine with their own fit, crystals and the pilot's skills. Ore goes to a virtual hold of the copy and is unloaded to the pilot's ore hold, then Fleet Hangar, within `miningTransferRangeMeters`. Search radius `miningSearchRangeMeters`; an ordered or locked rock may be up to `miningOrderRangeMeters`. Crystals do not wear out. Ore counts in the pilot's mining ledger (`miningLedgerEnabled`). Ore in the virtual hold is lost on a copy loss or a restart.
- **Overflow jetcans** (`miningOverflowCanEnabled`, on). Ore the pilot cannot take goes into the pilot's jetcan next to the copy, at most `miningOverflowMaxCansPerOwner` cans, each living `miningOverflowCanLifetimeMs`. With `miningOverflowOnEnd`, a copy that ends (warp, dock, logoff, out of range) drops its hold into a jetcan instead of losing it.
- **Ore in the real ship** (`miningRealCargoEnabled`). Every `miningRealCargoIntervalMs` the copy's ore moves into its real ship in the bay (ore hold, then cargo with `miningRealCargoUseCargoHold`), then into the hauler set with `!wing store`. A ship with ore inside can be launched and boarded, but cannot go back into the bay until it is empty (server rule).
- **Cargo panel** (`cargoPanelEnabled`). `!wing cargo`, `!wing move` and a separate "Ship Wing Cargo" window (button `Crg`). Each move is one server write: an item moves fully or not at all. The mod checks owners, locations and free space, and never moves ships, fitted modules, drones or other players' items. The `Open` button next to each bay ship in the Cargo window (`cargoOpenButtonEnabled`) is off: it does not open the hold of the chosen ship yet. Use "Open Cargo Hold" in the right-click menu (`clientCargoMenuEnabled`).
- **Cargo moves of ships in space** (`guardCargoMovesEnabled`, off). While a copy is out, the guard lets plain inventory-window moves through between the pilot's ship holds and the cargo or ore hold of that ship in the bay; ships, slots, drone bays, other holds and ships with an unsettled loss stay refused.
- **Collect all** (`cargoCollectAllEnabled`, needs `cargoPanelEnabled`). The `Collect` button of the Cargo window and `!wing move all to host [type]` move the ore holds and cargo holds of every ship in the bay to the pilot's ship, in the order of `!wing move` (ore hold, cargo, Fleet Hangar). Fleet Hangars, drone bays and special holds of the bay ships stay as they are; the hauler set with `!wing store` is collected too. Ships whose copy is out or lost and ships of other players are skipped and named in the report. One collect makes at most `cargoCollectMaxMoves` moves within `cargoCollectBudgetMs` and stops when the ship is full; the report says what is left, and the next collect (after `cargoCollectMinIntervalMs`) goes on. The button needs a second click within `cargoCollectConfirmMs`.
- **Combat** (`combatEnabled`). Copies shoot NPC ships (and NPC site structures with `combatAllowNpcStructureTargets`) within `combatEngageRangeMeters` of the pilot, never players, other copies, drones, player structures or CONCORD; Drifters only with `combatAllowDrifterTargets`. With `combatAssistOnLaunch` a copy assists: it takes the pilot's weapon target, and with `combatDefendWhenAttacked` the nearest NPC that locks it or the pilot. Copies lock before they fire, fly into range of their shortest-range weapon with ammo, and give up an unreachable target after `combatApproachTimeoutMs`. Bounty, killmail, standing and SP go to the pilot. Each shot uses one charge of the copy; the used ammo is taken from the real stack when the copy comes back without a loss (`combatAmmoWriteBack`). With `combatReloadEnabled` (needs `combatAmmoWriteBack`) an empty weapon reloads charges of the same type from the copy's cargo or the pilot's ship and takes its reload time; the card shows `reloading`, or `no ammo in cargo` when none is found. When the copy comes back, each real stack is settled once: charges used beyond those taken are taken from it, unused taken charges go back to it (to the copy's cargo if the stack is gone); a lost copy returns nothing. No overheat, no capacitor use.
- **Auto target** (`combatAutoTargetEnabled`, on). An explicit Attack with no pilot target lets the copy pick NPCs itself (pilot's locks first, then NPCs locking the pilot or copies, nearest first) within `combatAutoTargetRangeMeters`. Passive NPCs (the passive idle behavior profile, or the miner or hauler mining role) are skipped unless the pilot locks them or they lock the pilot or that copy (`combatAutoSkipPassiveNpcs`, on).
- **More weapons**, each needing `combatEnabled`: missiles (`combatMissilesEnabled`), Entropic Disintegrators with spool (`combatPrecursorEnabled`), Vorton Projectors with arcs to allowed NPCs only (`combatVortonEnabled`, `combatVortonArcsEnabled`), smartbombs and point defense hitting allowed NPCs only (`combatAreaEnabled`; not in highsec unless `combatAreaAllowHighsec`; `combatAreaHoldWhenBystander` holds the wave near other players), breacher pods (`combatBreacherEnabled`) and bombs (`combatBombsEnabled`, not in empire space, within `combatBombMaxAngleDeg` of the flight direction). The `ready` log line lists the active weapon kinds in `weapons=`.
- **Active modules** (`activeModulesEnabled`). At launch the mod checks capacitor stability of the fit. Unstable fits follow `activeCapUnstablePolicy`: `shed` (turn modules off until stable: AB/MWD, EWAR, cap transfer, local repair, remote repair, hardeners; never weapons or zero-cost modules), `disable` (all active modules off) or `refuse` (that copy does not launch). Hardeners and damage controls are always on; local repair runs between `activeLocalRepStartPct` and `activeLocalRepStopPct`. In combat nothing uses capacitor. Not supported: cap boosters, sensor boosters, tracking computers, a second AB/MWD.
- **Remote repair** (`logiEnabled`, needs `activeModulesEnabled`). Copies repair only the pilot's ship and the pilot's other copies below `logiRepairThresholdPct`, never themselves or anyone else. Cap transfer to the pilot with `logiCapTransferEnabled`. `activeCapShedRemoteLast` keeps remote repair over hardeners when shedding.
- **AB/MWD** (`activePropEnabled`, needs `activeModulesEnabled`). The propulsion module runs while the copy flies to a target further than `activePropMinDistanceMeters`.
- **EWAR** (`ewarEnabled`, needs `activeModulesEnabled` and `combatEnabled`). Nosferatu, neutralizer, web, scrambler and disruptor work on the combat target. `activeCapNosCreditPct` counts Nosferatu income in the launch balance.
- **Combat drones** (`dronesEnabled`, works with `combatEnabled`). Copies launch real drones from their ship's drone bay at their target, up to `droneMaxPerCopy`, the pilot's drone skills and the hull bandwidth (`droneMaxPerPilot` > 0 adds a per-pilot cap). Idle drones return after `droneIdleRecallMs`. Drones come back before the copy ends; on a copy loss they are abandoned. Repair drones (`droneRepairEnabled`), mining drones (`droneMiningEnabled`, needs `miningEnabled`) and salvage drones (`droneSalvageEnabled`, needs `salvageEnabled`). Drones left in space by a restart return to their bay at the next start (`droneReclaimOnBoot`, journal `wingDrones.json`). When a drone's target is gone, warps off or cloaks, the drone, the pilot's own included, turns back to its ship at once (`droneHomeOnTargetLoss`, which switches only this order).
- **Salvage** (`salvageEnabled`). Copies salvage the wreck targeted or locked by the pilot, otherwise the nearest free wreck within `salvageSearchRangeMeters`. Loot goes to the pilot's cargo hold; with less than `salvageMinFreeCargoM3` free, modules stop and retry every `salvageFullRetryMs`. Wrecks salvaged by copies count toward the pilot's salvage achievement without a synchronous save per wreck (`salvageAchievementMode`).
- **Command mirror** (`commandMirrorEnabled`). The pilot's drone orders reach the copies: Engage (to copies whose F switch is on, `commandMirrorEngageEnabled`, new copies start with `commandMirrorEngageCopyDefault`), Mine repeatedly, and with `commandMirrorReturnEnabled` Return to drone bay and Return and orbit (only when the order covers all of the pilot's drones in space). Fighter abilities with a target and fighter recall work the same way.
- **Command bursts** (`burstEnabled`). The pilot's bursts reach the copies; with `burstShipStatsEnabled` (on) they also change the copies' HP, resists, signature, agility and targeting.
- **NPC aggression** (`npcAggroEnabled`). NPCs lock and shoot copies like player ships and answer their fire. Copies die more often, and a lost copy is a lost real ship. No crimewatch flags for the pilot. Read at server start.
- **Safe logoff** (`safeLogoffAbortOnOrder`, `safeLogoffBlockWhileDeployed`). An accepted copy order aborts a running safe logoff, and copies in space block starting one, like drones.
- **Formations** (`formationEnabled`, on). See below.
- **Boarding** (`boardEnabled`). See below.

Copies do not get: homefront weather, season bonuses, Abyssal effects, NPC EWAR on speed, or help from other players. The owner's implants apply to the copy.

## Client window

`clientWindowEnabled=true` (the default; needs `enabled=true` and a restart; in the launcher: the "Client window" switch in the mod settings) adds the `shipWingSvc` service and sends the client code `client/wing.py` in memory at login (nothing is written on the client's disk). The code needs a known `handshake.js` (`clientWindowHandshakeHashes`).

`!wing ui` opens the "Ship Wing" window; the first launch opens it by itself (`clientWindowAutoOpen`). The header shows `<out>/<limit> out` and the context refusal (for example `you are docked`). Below it is a group bar for the selected ships, then one two-line row per ship: name, state, the last refusal (for `clientWindowRowReasonMs`), shield/armor/hull in % (orange below `hpWarnPct`, red below `hpCriticalPct`), target, and the row buttons the server allows. The window refreshes every `clientWindowPollMs` and reads HP from the client every `clientWindowHpRefreshMs`; a refresh redraws only the texts and rows that changed. It closes on character change and disconnect.

| Button | Where | Meaning |
|---|---|---|
| `All` | bar | Select all |
| `Go` | bar, row | Launch |
| `Bk` | bar, row | Return to bay |
| `Fol` | bar, row | Follow (hold) |
| `Mn` | bar, row | Mine |
| `Atk` | bar, row | Attack |
| `Slv` | bar, row | Salvage |
| `Brd` | row | Board |
| `Dr` / `F` | bar | Drones auto / off, listens to F / ignores F |
| `D:A` / `D:0` | row | Drones auto / drones off |
| `F:1` / `F:0` | row | Listens to the pilot's F / ignores it |
| `Crg` / `Crg-` | bar | Cargo window (`-` = open, click closes) |
| `Mv` | Cargo window | Move to the target ship |
| `Collect` / `Collect?` | Cargo window | Collect the cargo of all bay ships into your ship (`?` = armed, click again) |
| `Dps` / `Dps-` | bar | DPS window (`dpsPanelEnabled`, `-` = open, click closes) |

The server also sends the window state when the task of a copy changes: target, step, wait reason or the cargo fill by `clientHoldPushStepPct` percent (`clientWindowTaskPushEnabled`). The state row of a copy in space has a cargo bar (`hold`) once the copy knows its hold size (after its first mined ore). With `miningRealCargoEnabled` the bar shows the ore buffer of the copy, not the hold of the ship in the bay.

`Attack` and `Mine` use the player's active target. If button colors show as raw tags in your client, set `clientWindowButtonColors=false`.

**Load order.** `shipWing/loader.js` must come before `moonOreAnomalies` and `droneClassBalance` in the `--require` list (Docker). In the launcher the manifest declares `loadBefore` for both mods (`moonoreanomalies`, `droneclassbalance`), so the launcher puts shipWing first when they are installed; a mod that is not installed is ignored. Otherwise the log has `SHIPWING_UI:UNAVAILABLE:LOAD_ORDER` and there is no client code (the game and chat still work). A login in the first seconds after server start may get no client code; the next login does.

Log lines (prefix `[ShipWing]`):

| Line | Meaning |
|---|---|
| `SHIPWING_UI:WRAPPER_READY tail=<n> dcb=<0\|1> moon=<0\|1>` | Client code tail added after the other mods' tails. |
| `ready ... clientWindow=hook:WRAPPED service:ok` | Hook and service ready. Other `hook:` values: `HOOKED`, `CONFLICT`, `OFF:<reason>`. |
| `SHIPWING_UI:PROBE char=... build=... ok=... missing=...` | UI probe result from the client. |
| `SHIPWING_UI:EVENT char=... ok=... missing=...` | Window result or error items from the client (`ui.win`, `ui.open`, `ui.hp:<error>`, `ui.formation...`), at most one line per pilot per `clientWindowEventMinIntervalMs`. |
| `SHIPWING_UI:INTRO char=... build=... proto=1 [part=k/n] items=...` | Client UI class introspection (`clientProbeIntrospectEnabled`), at most one report per pilot per `clientWindowReportMinIntervalMs`, at most 4 lines. |
| `SHIPWING_UI:PERF char=... build=... proto=1 items=periodS=65;win.build=n2:max41.2:sum80.5;...` | Client drawing times in ms over the last `periodS` seconds: `n` calls, the longest one, the sum. `win.build` = whole window, `win.rows` = row and header updates, `cards.build` = whole card row, `cards.sync` = every card refresh on a new state (includes `cards.build`), `cargo.open` = first drawing of the Cargo window. Only the time inside the client code counts, not the layout and drawing the game does later in the frame. Sent with a state update about every 65 s when something was drawn; a `clientWindowReportMinIntervalMs` above 65000 drops some of the lines. |
| `SHIPWING_UI:UNAVAILABLE:<reason>` | No client code: `LOAD_ORDER`, `HANDSHAKE_ALREADY_LOADED`, `HANDSHAKE_UNREADABLE`, `UNKNOWN_HANDSHAKE hash=...`, `SEAM_CHANGED`, `CLIENT_SOURCE`, `CONFLICTING_SOURCE`. |
| `SHIPWING_UI:UNAVAILABLE:WAIT` (client log) | The client code got no session in 120 s and stopped. |
| `SHIPWING_UI:UNAVAILABLE:COMPILE` (client log) | The client code did not compile or the payload is damaged; login goes on without it. A runtime error inside `wing.py` gives `SHIPWING_UI:UNAVAILABLE:DELIVERY` instead. |

### DPS panel

`dpsPanelEnabled=true` (off by default, also with the Recommended preset) adds the `Dps` button to the window bar. It needs `combatEnabled` and `dronesEnabled`; without them the start log has `dps panel NOT available - <reason>; no GetDps` and there is no button. The `ready` line ends with `dps=ok` (or `dps=off:<reason>`).

The "Ship Wing DPS" window has one line per ship of the window (bay and space): name (hull), weapon DPS (`Wpn`), drones `Dr n/max` with their DPS, and the ship sum (`DPS`), with `no ammo` when a weapon has no charge; the second line splits the sum into EM / Th / Kin / Exp. At the bottom are the sums `In space` (copies in space) and `All`. The server computes every number the way a copy fires: from the ship's fit and charges, the owner's skills and implants and the system effects (wormholes too). The window asks again when it opens, on `Refresh` and when a ship of the window changes its state; ships the server had no time for (`dpsBudgetMs`) come later, the window asks again at most 5 times.

- **Counted:** turrets (laser, projectile, hybrid), vorton projectors (main target only, no arcs), precursor weapons (base damage, no spool-up), missile launchers. Drones: the combat drones the copy would launch, up to `min(droneMaxPerCopy, max active drones)` and the bandwidth. Drones off for a copy (`D:0`) are shown with `off` and left out of the sums. Offline modules count as nothing.
- **Not counted:** smartbombs, bombs, point defense, breacher pods, defender missiles, festival launchers, weapons the copy cannot fire (`skipped`), and short effects: overheat, command bursts, remote boosts and target painting.
- **Tactical destroyers** are counted in their default mode, as the copy fires; a copy has no mode of its own.
- **Differences from the fitting window of the game:** the fitting window shows only your active ship and uses the game client's numbers. For the same ship boarded and made active, weapon DPS differs only by rounding, except for a tactical destroyer in a mode other than the default, precursor weapons (the fitting window may show spool-up), vorton projectors (arcs) and smartbombs.

| Key | Default | Meaning |
|---|---|---|
| `dpsPanelEnabled` | `false` | The DPS panel. |
| `dpsBudgetMs` | 15 | Time one DPS request may compute, ms (1..200); the other ships come as pending. |
| `dpsCacheTtlMs` | 60000 | Reuse the DPS of a ship while its fit, skills, implants and system are unchanged and it is younger than this (0..600000, 0 = off). |
| `dpsCacheMaxEntries` | 256 | Ships kept in the DPS cache (8..4096). |
| `dpsRetryMs` | 500 | The window asks again for pending ships after this time (100..10000); it waits at least 1000 ms. |
| `dpsMinIntervalMs` | 1000 | One full answer per pilot per this time; a request within it gets the same answer (0..60000). |

Counters in the `telemetry` line: `dps.rpc`, `dps.ships`, `dps.partial`, `dps.cache.hit`/`miss`/`expired`, `dps.refused.<reason>`, `dps.error`; with `perfStatsEnabled` also `perf.rpc.GetDps.*`.

### HUD cards, space menu and Neocom

These switches need `clientWindowEnabled=true`; the Recommended preset turns `clientCardsEnabled`, `clientSpaceMenuEnabled` and `clientNeocomEnabled` on (off with `preset=none`).

- `clientCardsEnabled`: ship cards left of the HUD buttons, `clientCardsPerRow` cards per row and further rows above, with shield/armor/hull arcs (`clientCardArcMode`, `auto` picks the first arc class the client has; the log line `SHIPWING_UI:EVENT` with `ui.cards.arc.<mode>` names a class that failed; as on the ship HUD the lost part of each arc is red and the rest keeps its colour), the cargo bar and the card menu (`clientCardMenuEnabled`). Under the distance, a copy with drones shows `Dr out/max` (drones in space / most it can have out, the same as `dr` in the window). Next to the cards sit Launch all / Return all / Window and a 2x3 grid of Go, Bk, Mn, Fol, Atk and Slv buttons (`clientCardOrdersEnabled`, width `clientCardOrderCellPx`) that order every copy like the "All" row of the window; `clientCardButtonsSide` puts the buttons right (default) or left of the cards. Every copy in space gets a card; when the screen is narrow, a row holds fewer cards and more rows stack up. The buttons stay next to the bottom row. While the row is shown and no server push came, the client asks for the state every `clientCardsPollMs`; a ship, system or dock change asks at once.
- `clientSpaceMenuEnabled`: a "Ship Wing" entry in the right-click menu of asteroids and gas clouds (mine), NPCs (attack) and wrecks (salvage): all copies or one copy by name (at most `clientSpaceMenuMaxNames` names). On your own copy the entry is its card menu.
- `clientNeocomEnabled`: a Ship Wing button in the Neocom; a click opens or closes the window.
- `clientCargoMenuEnabled` (on): "Open Cargo Hold" in the right-click menu of your own ship in the Ship Maintenance Bay of your active ship, and those ships under the bay in the inventory tree. The game opens that ship's cargo hold in the inventory window. Probe item `inv.cargoMenu`.

A refused or cut card or menu order (busy, ship limit, bad target) shows a short notice.

To turn the window off: `clientWindowEnabled=false` and a restart.

## Formations

A formation places one pilot's copies around the flying host ship: `none` (default, plain follow), `wedge`, `line`, `column`, `sphere`. The choice is per pilot and is saved in `${EVEJS_DATA_ROOT}/mods/shipWing/wingFormations.json`; if the file cannot be written, the choice lasts until a restart (`(until restart, not saved)`). Set it in the window (`Formation:` row) or with `!wing formation <name>`.

- In combat and remote repair a copy holds its slot and acts only on targets in range. When mining, a copy mines from its slot while the rock is within module range minus `formationMineMarginMeters`, otherwise it flies to the rock.
- With a formation other than `none`, copies that end on a gate jump, or on a warp they could not fly with the pilot, launch again after landing or after the jump cloak drops (`formationRelaunchEnabled`, at most `formationRelaunchPerTick` per tick, given up after `formationRelaunchTimeoutMs`). Docking and logoff cancel the relaunch.
- Spacing `formationSpacingMeters`, farthest slot `formationMaxDistanceMeters` (keep it below `controlRangeMeters`).

### Warping with the pilot

With `wingWarpEnabled` (on), copies align together with the pilot, enter warp to the same place (in the same tick as the pilot with `wingWarpSyncEnabled`, right after the pilot without it) and land in their formation slots around the pilot's landing point (`none` lands in a `sphere`). When the align starts, a busy copy pauses its work: drones go back to the bay at once, EWAR effects stop, the prop module turns off, and the task lets go of its rock, target or wreck. Ore in the copy's hold stays there. After landing (or when the pilot stops the align) the copy gets its last order again (`mine`, `attack`, `salvage`, `hold`); if the new grid has nothing for it, the copy follows. Drones launch again by the usual drone rules.

- `wingWarpJoinRangeMeters`: a copy farther from the pilot when the warp starts does not join.
- `wingWarpSpeedMode`: `host` (the pilot's warp speed, they land together) or `own`.
- `wingWarpCatchUpMs`: a heavy copy still aligning this long after the pilot entered warp is put into warp at once (0 = never).
- `wingWarpStartTimeoutMs`, `wingWarpMaxMs`: a copy that does not start its warp in time ends (a copy waiting for the synced start waits at least seven ticks); after the longest warp the usual range checks apply again.
- `wingWarpOrdersPerTick`: most align, warp and catch-up orders per tick for all copies.
- `wingWarpIntoSitesEnabled` (on): copies also follow a warp to an anomaly or a site from outside it and land in formation at the warp-in point.
- `wingWarpSyncEnabled` (on, needs `wingWarpSpeedMode=host`): copies enter warp in the same tick as the pilot, with the same start and speed, each on its own line to its formation slot, so they are visible beside the pilot during the warp. A copy that has not finished aligning is turned onto its warp line at its full speed in that tick. A pilot that is already aligned when the warp order comes takes the copies with him in the same tick too, unless his capacitor would carry him only part of the way (or not at all), he is warp scrambled, or the server has no capacitor check the mod can read; then the copies join his actual warp through the warp-in path five ticks later. Only when server lag makes the server run several ticks at once without the step the mod uses, the copies join through the warp-in path five ticks later on the same curve, or start at once if that moment has passed. With `own` speed or this switch off, each copy starts its warp on its own after the pilot.
- `wingWarpSiteGateRangeMeters` (15000, `.env` only): a pilot within this distance of a site's acceleration gate counts as inside the site.

Copies never follow a warp between rooms of a site or through an acceleration gate (`DUNGEON_ROOM`), into a mission or private site (`DUNGEON_PRIVATE`), or into a site the mod cannot read or with `wingWarpIntoSitesEnabled=false` (`DUNGEON`). They go back to the bay and launch again after you land when a formation is set.

A copy ends as before (back to the bay, relaunch with a formation) when it is returning, too far, scrambled, refused by the server (bubble, too close), stopped while aligning, late to start, or in one of the site cases above. Docking, jumps and logoff end copies during their warp as usual. The `ready` line shows `wingWarp=<status>` (`ok`, `off`, `probe_wingWarp_unavailable`, `no_goto`); with `ok` it ends with `wingWarpSites=<status>` (`ok`, `off`, `probe_wingWarpSites_unavailable`) and `wingWarpSync=<status>` (`ok`, `off`, `probe_wingWarpSync_unavailable`, `hook_failed`).

## Boarding a copy

With `boardEnabled=true`, `!wing board [text]` or the `Brd` button boards your own copy within `boardRangeMeters` (at most 6550 m). The client greys out **Board Ship** on copies, so use the chat command or the button. The copy ends, the server launches the real ship from the bay at the copy's place and puts you in it. The ship keeps the copy's damage, the copy's drones go back to its drone bay, and ore goes to the host. The host stays empty in space. From then on it is a normal server ship. Your other copies end on the next tick, unless `boardOrphanEnabled` is on. Board works on one copy at a time; from the ship of a boarded copy, board the host first, then the next copy.

- **From the capsule** (`boardOrphanEnabled`). When you leave the host in the same scene, the copies hold next to the empty host for `boardOrphanGraceMs`. You can board them from your capsule within `boardHostRangeMeters` (5000 m) of the host. Task orders are refused while the host is empty; `hold` and `return` work. Getting back into the host restores normal control.
- **Back to the host** (`boardBackStowEnabled`). Boarding the host again within 2500 m puts the empty ship back into its bay (within `boardBackStowMaxAgeMs`). The server refuses ships with ore or other cargo it does not allow in the bay; with `boardBackCargoUnloadEnabled` the mod first moves that cargo to the host's ore holds and Fleet Hangar (all or nothing, at most `boardBackCargoMaxStacks` stacks).
- **Scoop on a copy** (`scoopReturnEnabled`). "Scoop to Ship Maintenance Bay" on your living copy works as `return`.
- `boardResendRemoval` clears a leftover copy ball in your client after boarding.

## Losing a copy

- Launching needs the loss hook; without it every launch is refused (`LOSS_UNAVAILABLE`).
- A copy that disappears without combat (for example a GM command) counts as a loss without wreck or killmail (`lossOnMissingTwin=true`); with `false` the ship comes back.
- No insurance payout for a destroyed copy (`lossSkipInsurance=true`).
- The copy's wreck survives a restart (`durableWreck=true`).
- At start the mod settles losses left by the previous process: `lossSettle boot settled=... purged=... failed=...`.

## Recommended preset

One launcher setting, `preset` (`EVEJS_SHIPWING_PRESET`), at the top of the form: `recommended` (default) or `none`. `recommended` turns on 32 switches: `combatEnabled`, `activeModulesEnabled`, `activePropEnabled`, `logiEnabled`, `dronesEnabled`, `miningEnabled`, `commandMirrorEnabled`, `clientCardsEnabled`, `clientSpaceMenuEnabled`, `clientNeocomEnabled`, `wingSetsEnabled`, `boardEnabled`, `boardOrphanEnabled`, `boardBackCargoUnloadEnabled`, `miningRealCargoEnabled`, `cargoPanelEnabled`, `cargoCollectAllEnabled`, `combatMissilesEnabled`, `combatPrecursorEnabled`, `combatVortonEnabled`, `combatAreaEnabled`, `combatBreacherEnabled`, `combatBombsEnabled`, `combatReloadEnabled`, `logiCapTransferEnabled`, `ewarEnabled`, `burstEnabled`, `droneRepairEnabled`, `droneMiningEnabled`, `npcAggroEnabled`, `salvageEnabled` and `droneSalvageEnabled`; `none` leaves them off unless you set them yourself. Still off with the preset: `guardCargoMovesEnabled`, `perfStatsEnabled`, `clientProbeIntrospectEnabled`, `commandMirrorReturnEnabled`, `cargoOpenButtonEnabled`, `dpsPanelEnabled`. `enabled` and `clientWindowEnabled` are not preset keys: both are on by default. Copies come from your Ship Maintenance Bay: also turn `smbForEveryShip` on in the launcher, fit an SMB rig on the host and enable **Custom Types client data** (see [Client data](#client-data)). A value you set yourself always wins over the preset, also an explicit `false`. The launcher form shows only `preset`, `enabled` and `clientWindowEnabled` on top; the main preset keys (the first seven, `cargoPanelEnabled` and `cargoCollectAllEnabled`) are in the advanced group "Wing features" and show the preset value (on), so switching one off and saving turns that feature off; the other preset keys have no form field and are switched off with their `EVEJS_SHIPWING_*` key in the mod's `.env` or the environment. The preset cannot be changed in game (`settings.override.json` ignores it with a warning); a change works after a server restart. With `enabled` on, the start log shows one line after the config warnings, for example `[ShipWing] preset recommended (default): 32 of 32 settings applied`, or `... 31 of 32 settings applied; set by the player: combatEnabled (settings.json)`. While `enabled` is off the preset adds no "has no effect while enabled is off" warnings, and a preset switch whose parent you turned off (for example `combatMissilesEnabled` with `combatEnabled=false`) adds no "has no effect" warning either.

## Configuration

Layers, the higher wins: defaults < preset < `settings.json` (launcher) < `.env` in the mod folder < environment variables `EVEJS_SHIPWING_*` < `${EVEJS_DATA_ROOT}/mods/shipWing/settings.override.json` (ignored with `EVEJS_MOD_SETTINGS_OVERRIDES_IGNORE=1`). Every key with its range and default is in `.env.example`. A launcher update of the mod keeps `settings.json` and the mod's `.env`. A bad value keeps its default and prints a `config: warning` line; a bad `settings.json` or `enabled` value keeps the mod off with one `[ShipWing] not enabled - config error: ...` line.

Main keys:

| Key | Default | Meaning |
|---|---|---|
| `preset` | `recommended` | Turns on the 32 feature switches listed in "Recommended preset", never `enabled`; `none` leaves them off. |
| `enabled` | `true` | Master switch, on as soon as the mod is turned on in the launcher. `false` = no hook at all (restart needed). |
| `maxWingPerPilot` | 10 | Copies out at once per pilot without wing rigs (1..100). |
| `wingRigBonusesEnabled` | `true` | Wing rigs fitted to the host ship add their bonuses to `maxWingPerPilot`, with no upper limit (see [Wing rigs](#wing-rigs)). Off = the mod reads no rigs. A failed rig read keeps `maxWingPerPilot`, logs one `wing rigs not read (<cause>)` line per cause and counts in `rigs.readError`. |
| `wingRigBonuses` | see [Wing rigs](#wing-rigs) | `typeID:bonus,...` of the wing rigs (pack `hangar-fleet-rigs.json` of `mods/customTypes`). |
| `controlRangeMeters` | 20000 | Copies further than this from the host are recalled after `outOfRangeGraceMs` (10000). |
| `recallRangeMeters` | 2500 | Distance at which a returning copy goes into the bay; `recallTimeoutMs` (60000) ends the return anyway. |
| `commandCooldownMs` | 2000 | Minimum time between two launches of one pilot. |
| `tickIntervalMs` | 500 | Mod tick (reaction to dock, jump, warp, logoff). |
| `guardMaxScannedIds` | 4096 | Item limit of one guarded move (see the warning). |
| `guardLocationDepth` | 4 | How many containers up the guard follows a moved item to find a hull with a copy. |
| `telemetryIntervalMs` | 600000 | `telemetry` log line, only when something changed, and at shutdown. |
| `perfStatsEnabled` | `false` | Adds `perf.<name>.calls`, `.perMin`, `.p95Ms`, `.maxMs` and `.slow` per window RPC, push and tick phase to the `telemetry` line; the window resets after every line. |
| `perfSampleWindow` | 512 | Samples kept per name for `p95Ms` (32..8192). |
| `perfSlowMs` | 200 | A call at least this long counts in `.slow` and logs `SHIPWING_PERF slow name=… ms=… at=<ISO>`. |
| `perfSlowLogMinIntervalMs` | 10000 | At most one `SHIPWING_PERF slow` line per name in this interval. |
| `cargoListCacheMaxAgeMs` | 0 | `0` = off. Reuses a pilot's last cargo list while no item or skill changed on the server and the list is younger than this (0..60000); `!wing move` and a stow drop it. |
| `cargoCapacityCacheMs` | 0 | `0` = off. Reuses the hold capacities of a ship for this long (0..600000) instead of recomputing its fitting; a refit can show the old capacity until then. |
| `cargoCacheMaxEntries` | 64 | Pilots kept in the cargo list cache (1..4096); the capacity cache keeps 8 ships per pilot. |
| `droneLimitsCache` | `false` | Reuses the drone limits of a copy's ship (max active drones, bandwidth) while its fit, the pilot's skills, expert systems, implants and boosters are unchanged, instead of building the full fitting on every drone check. Counters `drone.limits.cache.hit`, `.miss`, `.expired`, `.error`. |
| `droneLimitsCacheTtlMs` | 30000 | A cached drone limit is rebuilt after this time even without a change (0..600000). |
| `droneLimitsCacheMax` | 256 | Ships kept in the drone limits cache (1..65536); the oldest goes first. |
| `activePassiveReuse` | `false` | A copy without always-on modules spawns with the passive ship state its launch plan already computed, so the server does not compute it twice. Skipped (counter `active.plan.passiveReuseSkipped.<reason>`) when the plan inputs differ from the spawn inputs; counter `active.plan.passiveReused`. |
| `cargoCollectMaxMoves` | 50 | Server moves of one collect at most (1..500). |
| `cargoCollectMinIntervalMs` | 5000 | One collect per pilot per this time (0..600000). |
| `cargoCollectBudgetMs` | 20 | Time one collect may take (1..1000); checked before each stack after the first move. |
| `cargoCollectConfirmMs` | 4000 | The `Collect` button needs a second click within this time (0..30000); `0` = one click. |
| `chatTrigger` | `!wing` | Chat command prefix. |
| `language` | `auto` | Language of the `!wing` replies, the board notices and the client window. `auto` = `EVEJS_MODS_LANGUAGE`, else the language of the game client, else English. Or one of `en`, `pl`, `de`, `fr`, `ru`, `zh_CN`, `ja`, `ko`, `nl`. The command words, the usage lines and the short button codes (`Go`, `Bk`, `D:A`, ...) stay English. |
| `clientWindowEnabled` | `true` | Client window (launcher field "Client window"). |
| `clientWindowMaxCommandsPerSecond` | 5 | Window calls per pilot per second. |
| `clientWindowMaxShipsPerCommand` | 100 | Ships in one window command (1..500). |
| `clientWindowMaxRows` | 60 | Rows in the window (10..200); copies in space are always listed. |
| `combatMaxVolleysPerTick` / `droneMaxCyclesPerTick` | 32 / 32 | Volleys and drone cycles of all copies per tick; the rest wait for the next tick, and the copies take turns being first. |
| `cycleCatchUpMaxMs` | 4000 | Longest delay of a turn whose weapon and drone shots are made up, one per turn (0..30000 ms, never less than two cycles). After a longer gap the count starts over. |
| `firePassEnabled` | `true` | Copies whose task waits for the next tick still fire the volleys and drone cycles that are due. |
| `assistanceFastPathEnabled` | `true` | Repair cycles between ships of one pilot skip the game's crimewatch check, which always allows them. |
| `wingWarpOrdersPerTick` | 64 | Align, warp and catch-up orders of all copies per tick (1..500). |
| `clientWindowActiveChars` | 24 | Width of the active-modules column of a copy in space, in characters (0..60); `0` = no column. |
| `clientWindowCargoPollMs` | 0 | `0` = the open Cargo window reloads with every window state. Above `0` (minimum 1000) it reloads on server pushes, after a move and every this many ms while the Ship Wing window is open. |
| `combatReloadFromCopyCargo` / `combatReloadHostRangeMeters` | `true` / 0 | Reload sources: the copy's own cargo first, then the pilot's ship within this range (0..250000; `0` = no limit beyond the control range). |
| `combatReloadFallbackMs` / `combatReloadRetryMs` / `combatReloadMaxPerTick` | 10000 / 10000 / 8 | Reload time when the server gives none (0..120000), wait before an empty weapon looks again (1000..600000), reloads with a cargo search of all copies per tick (1..200). |
| `conditionWriteBack` | `true` | Copy damage goes back to the real ship. |
| `salvageCargoCacheMs` | 0 | The free cargo of the pilot's ship is read once per tick for all salvaging copies. Above `0` the read is also reused across ticks for this long (0..60000); a move into that cargo by a copy or its drones reads again. |
| `salvageAchievementMode` | `deferred` | Wrecks salvaged by copies and copy drones: `deferred` = count toward the owner's salvage achievement with a debounced save, `off` = do not count, `vendor` = the game's path with a synchronous save per wreck. |
| `lossSettleRetryMs` / `lossSettleMaxAttempts` | 5000 / 20 | Loss settle retries. |
| `miningEnabled`, `combatEnabled`, `activeModulesEnabled`, `logiEnabled`, `activePropEnabled`, `dronesEnabled`, `commandMirrorEnabled`, `ewarEnabled`, `salvageEnabled`, `burstEnabled`, `npcAggroEnabled`, `cargoPanelEnabled`, `cargoCollectAllEnabled`, `miningRealCargoEnabled`, `boardEnabled` and the other keys listed in "Recommended preset" | `true` with the default preset (`false` with `preset=none`) | Feature switches of the Recommended preset (see Features). |
| `formationEnabled`, `miningOverflowCanEnabled`, `combatAutoTargetEnabled` | `true` | Feature switches that are on by default. |

The texts are in `i18n/<language>.json`. English is the source; the other languages are machine-assisted translations, corrections are welcome.

State: `${EVEJS_DATA_ROOT}/mods/shipWing/wings.json` (Docker: volume `/var/lib/evejs`), never in the mod folder. A damaged file is moved aside as `wings.json.corrupt-<time>`.

## Docker

1. In `docker/entrypoint.sh`, in **both** `--require` blocks, add `--require /app/mods/shipWing/loader.js \` before `--require /app/mods/moonOreAnomalies/loader.js \`. Living New Eden stays last. The position relative to `smbForEveryShip` does not matter: the launcher loads smbForEveryShip first (`requires`), the Docker list loads shipWing first, and both orders work.
2. In `compose.yaml`, service `server`, `environment:`, add `EVEJS_SHIPWING_ENABLED: ${EVEJS_SHIPWING_ENABLED:-0}` (and the feature flags you want, for example `EVEJS_SHIPWING_CLIENT_WINDOW_ENABLED: ${EVEJS_SHIPWING_CLIENT_WINDOW_ENABLED:-0}`), and `EVEJS_SHIPWING_PRESET: ${EVEJS_SHIPWING_PRESET:-none}` to keep the copy features off on that server unless the root `.env` sets `recommended`. Set them in the root `.env`. A compose default `:-0` keeps the switch off until the root `.env` turns it on; a key passed empty or not passed at all leaves the mod default (on).
3. `docker compose build init`, then `docker compose up -d`.
4. `docker compose logs server | grep ShipWing` should show `probe passed (...)`, `bootSweep cleared=0 keptLost=0`, `guards installed (...)`, `chat installed (!wing launch|return|status in Local)` and `ready v0.9.0 ...`.

With `EVEJS_SHIPWING_ENABLED=0` the mod logs nothing and installs no hook.

## Changes

### 0.9.0

- New DPS panel (`dpsPanelEnabled`, off by default, needs combat and drones): the `Dps` button of the wing window opens a window with the weapon and drone DPS of every ship of the wing, split by damage type, and the sums in space and of all ships. The server computes the numbers the way the copies fire. See [DPS panel](#dps-panel).

### 0.8.9

- When the wing window code is left out of a login because the client login code would grow over 256 KB, the server log now says so once at the normal level (`client delivery skipped - signedFunc would be ... bytes`). Later skips stay at debug level.

### 0.8.8

- The right-click menu in space offers the wing Attack again on outlaw pilot ships (security status -5 or lower), such as pirates flown by a pilot. Other ships with a pilot still get no Attack entry.

### 0.8.7

- Drones of a large wing no longer lose shots at the shared limit of a tick (`droneMaxCyclesPerTick`). A drone cycle over the limit stays due and fires in the next tick without taking the place of a new one, so the limit only spreads the shots and never lowers their number. A drone that does not fire in that next tick is no longer due and takes its turn under the limit again.
- Drones no longer fly off when their target warps away or cloaks. As after a kill, every drone that orbited it, the pilot's own and the copies', gets the order to orbit its ship (`droneHomeOnTargetLoss`, on). After the mod is switched off while another mod still wraps the same game calls, these hooks only pass the calls on.

### 0.8.6

- The Ship Wing button stays in the Neocom after the window is closed. Before, closing the window removed the button and the game logged errors on hover.
- After a session reset the client registers the button again without reporting an error for the button the game already dropped.

### 0.8.5

- Ore that does not fit into the ore hold and fleet hangar of your ship now goes into its ordinary cargo hold, so a mining copy with a full hold unloads into your ship instead of waiting as full.

### 0.8.4

- Copies in a large wing no longer lose shots of their weapons and drones when the server is busy. The next shot counts from the planned time, not from the late turn (`cycleCatchUpMaxMs`, 4000 ms), and copies whose task waits for the next tick still fire what is due (`firePassEnabled`, on). A weapon or drone never fires more often than its cycle allows.
- Repair cycles of copies are cheaper: between ships of one pilot the game's crimewatch check is skipped, as it always allows them but reads the whole character record several times per cycle (`assistanceFastPathEnabled`, on). Remote repairs now also respect `tickStepBudgetMs`: a cycle past it waits for the next turn and keeps its effect.
- The telemetry line shows the new numbers: `logi.assist.own`, `logi.assist.vendor`, `tick.fire.copies`, `tick.fire.error`, and the times of `tick.active.logiStart`, `tick.active.logiFinish` and `tick.fire`.

### 0.8.3

- Drones no longer shoot off after a kill. When a target leaves space, the game sends the drones that orbit it straight on at full speed until their next order, and a late server tick runs several seconds of that flight at once. Now every such drone, the pilot's own and the copies', gets the order to orbit its ship at the moment of the removal; a new target still replaces it (`droneHomeOnTargetLoss`, on). The telemetry line counts these orders (`droneHome.ordered`) and errors (`droneHome.errors`), and the first error is logged.
- A copy's drone whose orbit order was refused, or which lost its orbit, gets the order again instead of flying on. This does not depend on `droneHomeOnTargetLoss`.

### 0.8.2

- The "Ship Wing" window changes only what differs: a new text goes into the existing label, other buttons or counters of one ship rebuild that row only, a header change touches the header only. The whole window is rebuilt when the ship list, the bars, the formation, the wings or the button colors change, and after a click on a command.
- HUD cards are not rebuilt when only the ship count of a wing changes.
- The client sends how many times and how long it rebuilt the window, its rows and the HUD cards; the server logs it as `SHIPWING_UI:PERF`.

### 0.8.1

- Auto target no longer picks passive NPCs (the passive idle behavior profile, or the miner or hauler mining role, such as ORE miners and haulers) unless they lock the pilot or the copy (`combatAutoSkipPassiveNpcs`, on). A target the pilot locks, shoots or names is still attacked.
- Salvaging copies read the free cargo of the pilot's ship once per tick together instead of once each (`salvageCargoCacheMs` reuses it longer). When a read takes longer than `tickStepBudgetMs`, the copy still starts one Salvager after it. In a copy's step the part that runs first (the main task or a side task) always gets one piece of work; a spent budget stops the later parts before they start new work, and the first of them that waited runs first in the next step, so every part gets its turn. Copy drones that wait for their next cycle on the same target no longer rebuild their weapon state every tick.

### 0.8.0

- One copy's task step gets `tickStepBudgetMs` (10 ms): past it the step leaves its remaining salvager activations, volleys, target lock, drone launches and drone cycles, and its remaining side tasks (active modules, EWAR, bursts, drones) to the next tick, where it starts with the first one that waited. At least one of them always runs.
- A tick that ran past `tickWorkBudgetMs` takes the overrun off the next tick's budget, and that next tick forces no copy and no launch (`tickWorkRestAfterOverrun`, on). Two such ticks never follow each other, so every copy still gets its turn.
- Ships waiting in the launch queue go back to the bay when the pilot docks or logs off; they no longer launch on their own after undock or login.
- The deployed-ship guard also checks where each moved item lies: an item in the cargo or fitting of a hull with a copy, also inside a container there (`guardLocationDepth`, 4 levels), can no longer be pulled out by a move that names no source container.

### 0.7.0

- Copies launched from the window, the HUD cards or `!wing launch` now leave the bay a couple per tick (`launchesPerTick` 2, shared with formation relaunches) instead of all inside one command, so a big wing no longer stalls the server. A queued ship shows as `LAUNCHING`; `return` on it keeps it in the bay; it is dropped after `launchQueueTimeoutMs` (60 s) without a chance to launch. `launchQueueEnabled=false` launches inside the command as before.
- Copy tasks (mining, combat, salvage, formation) get `tickWorkBudgetMs` (25 ms) per wing tick; copies past it keep their safety checks (warp, dock, range, return) and do their task in the next tick, starting with the first one that waited. At least `tickWorkMinCopies` (1) copy works every tick. `tickBudgetMs` stays the threshold of the `tick.overBudget` counter only and cuts nothing.
- At most `miningMaxActivationsPerTick` (6) mining laser activations per tick for all copies; the other lasers start in the next tick.
- `wings.json` is written once per tick instead of after every change (`storeWriteBehind`); a lost or settled copy is still written at once.
- With `perfStatsEnabled` the `telemetry` line also has the task steps (`perf.tick.step.*`, `perf.tick.side.*`), the mining hook, `store.write`, `tick.launch`, and `rpc.Command` slow lines name the verb and the ship count.

### 0.6.0

- A pilot can have 10 copies out (was 2), and wing rigs are on by default. Every Hangar Wing Coordinator rig adds at least +5, more for T2, Elite and bigger sizes (table in [Wing rigs](#wing-rigs)); the bonuses add up with no upper limit, the ship's calibration decides how many rigs fit.
- Higher per-tick budgets for big wings: `combatMaxVolleysPerTick` 32, `droneMaxCyclesPerTick` 32, `wingWarpOrdersPerTick` 64, `clientWindowMaxRows` 60, `clientWindowMaxShipsPerCommand` 100. The copies take turns being first in each tick, so no copy waits for its budget forever.
- With `perfStatsEnabled` the `telemetry` line also has `perf.launch.*` (time of one launch).
- The Recommended preset now turns on 31 switches (was 7): also HUD cards, space menu and Neocom button, wing sets, boarding (also orphan ships and cargo unload on board back), real mining cargo, the cargo panel with Collect, missiles, Precursor, Vorton, area weapons, breacher pods and bombs, capacitor transfer, EWAR, command bursts, drone repair, drone mining, drone salvage, NPC aggression and salvage. The shipped `settings.json` no longer sets `cargoPanelEnabled` and `cargoCollectAllEnabled` to `false`, and both fields moved to "Wing features" with the default on. A launcher update keeps your own `settings.json`: remove an old `false` there to get the preset value.

Upgrading: `maxWingPerPilotWithRigs` (`EVEJS_SHIPWING_MAX_WING_PER_PILOT_WITH_RIGS`) is removed; an old value prints `unknown key ... - ignored` and has no effect. Rig bonuses are on by default: set `wingRigBonusesEnabled=false` to keep the plain limit. An old `wingRigBonuses` value in `settings.json`, the mod's `.env` or the environment (the +1/+2 table) still wins over the new default: remove it to get the new bonuses. `settings.json` of the mod now ships `maxWingPerPilot: 10`; a launcher update keeps your own `settings.json`, so an old `2` there stays until you change it.

### 0.5.4

- Recommended is now the default preset: a fresh install starts with combat, active modules, AB/MWD, remote repair, drones, mining and command mirroring of the copies on. The launcher form shows Preset, Turn Ship Wing on and Client window on top; the seven preset switches are in the advanced group "Wing features", the other options in "Wing" and "On trial (off by default)". To keep the old behavior set Preset to None.

### 0.5.3

- Texts only: smbForEveryShip 2.0.0 has no `global` mode any more. The host always needs an SMB rig; the client lists a small marker bay on every ship and the rig sets the real size.

### 0.5.2

- Texts only: smbForEveryShip 1.2.0 is now called **SMB Rigs (Ship Maintenance Bay)** and gives a bay by default only to a ship with an SMB rig fitted. The host needs an SMB rig, or smbForEveryShip in its `global` mode.

### 0.5.1

- The client data step names the launcher package **Custom Types client data** first; `ApplyClientData.bat` stays for Docker and manual setups (manifest texts, README).

### 0.5.0

- Turned on in the launcher now means on: `enabled` and `clientWindowEnabled` default to `true`. The recommended preset no longer lists `clientWindowEnabled`. A broken `settings.json` or a bad `enabled` value still keeps the mod off. To keep the old behaviour set `EVEJS_SHIPWING_ENABLED=0` (or switch `enabled` off in the mod settings).

## Tests

Source repository only: the release zip has no `test/` folder or `RunTests.bat`.

`node mods/shipWing/test/run.js` (or `RunTests.bat`). The tests do not start the server.

## License

AGPL-3.0, like every mod of the EVEjsMods repository (see `LICENSE` and `NOTICE.md` in the repository root).
Sources and patterns: `CREDITS.md`.
