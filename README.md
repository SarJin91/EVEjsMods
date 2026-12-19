# EVEjsMods

A collection of server mods for [EveJS](https://github.com/V0nCleef/evejs), the
EVE Online server emulator. All mods are Node.js loader mods: they hook EveJS
at startup and change no EveJS file.

[Polska wersja](README.pl.md)

## Start here (players)

You play with the EveJS launcher and want to see the mods in the game. You do
not need to edit files or use a console.

1. **Install the mods.** In the launcher's mod list, add and turn on the mods
   you want. These are the ones you can see in the game:
   - **Living New Eden**: NPC factions hold space, move fleets, fight wars and
     post jobs and news.
   - **Custom Types** and **Custom Types client data**: extra items and
     blueprints. The second one puts their data into your EVE client.
   - **SMB Rigs (Ship Maintenance Bay)**: a ship fitted with an SMB rig gets a
     Ship Maintenance Bay. The rig blueprints come from Custom Types (market in
     the trade hubs); the rig sets the size of the bay.
   - **Ship Wing**: the fitted ships in that bay fly with you as your wing.

   Ship Wing needs SMB Rigs, which needs Custom Types. The launcher tells you
   when a mod it needs is missing or off. The other mods work as soon as they
   are on, and most have nothing to see: they fix bugs or speed up the server.
2. **Pick the preset.** Click **Configure** at **Living New Eden**. In the
   group **Start here**, set **Preset** to **Recommended** and save. Ship Wing
   and Hot Path Performance have the same **Preset** field. A value you change
   yourself always wins over the preset.
3. **Restart.** Close the EVE client and restart the game server. The first
   time you turn on **Custom Types client data** it takes several minutes,
   because it may download the Python tools it needs.
4. **Check in the game.** With Living New Eden on, type `!mods setup` in Local
   chat. You get one line per mod: what works and how to turn on what does
   not. `!mods` lists the chat commands, for example `!front`, `!board`,
   `!map` and `!wing`. You may also get a short welcome mail.
5. **Nothing visible?** These are the most common reasons:

| What you see | What to do |
|---|---|
| A mod is listed as "not loaded" in `!mods setup` | Turn the mod on in the launcher's mod list, then restart the server. |
| Living New Eden runs, but no NPC fleets show up near you | Configure at **Living New Eden**, group **Start here**: set **Preset** to **Recommended**, save, restart the server. |
| No Ship Maintenance Bay on your ship, or custom items show as unknown | Close the EVE client and turn on **Custom Types client data**. It needs EVE Launcher 1.0.61 or newer. If the launcher says your client build is not supported yet, turn it off to play without custom items. |
| A mod is on in the list, but "turned off in its settings" | Click **Configure** at that mod and turn on its main switch: **Custom types and blueprints on the server**, **Ship Maintenance Bay from SMB rigs**, **Turn Ship Wing on (test build)** or **Drills mine P0 at high-sec and low-sec planets**. Save and restart the server. |
| `!wing` answers, but there is no Ship Wing window | Configure at **Ship Wing**: turn on **Client window**, save, restart the server. Then type `!wing ui`. |

If someone else runs the server, ask them for steps 1 to 3. **Custom Types
client data** still runs on your own PC, next to your EVE client.

## Mods

| Mod | Version | What it does |
|---|---|---|
| [livingNewEden](mods/livingNewEden/README.md) | 0.9.2 | A living universe: NPC factions hold territory, move fleets, run an economy and fight wars while you play; civilian traffic, miners, ratters and explorers fill the systems around you. The Recommended preset (the default) shows faction fleets as ships in space, events, news and war mail; `!mods setup` in Local checks every installed mod. |
| [shipWing](mods/shipWing/README.md) | 0.9.0 | The fitted ships in your current ship's Ship Maintenance Bay (given by an SMB rig) fly with you as a wing: 10 copies per pilot plus the bonuses of Hangar Wing Coordinator rigs, HUD cards and named wings. Test build, on as soon as it is turned on in the launcher; needs smbForEveryShip and customTypes. |
| [smbForEveryShip](mods/smbForEveryShip/README.md) | 2.0.0 | Launcher name "SMB Rigs (Ship Maintenance Bay)". A ship with an SMB rig fitted gets a Ship Maintenance Bay sized from its hull volume and the rig; the rig blueprints come from customTypes (market in the trade hubs). The "every ship" mode of 1.x is removed. Needs customTypes, and customTypesClient on each player PC. |
| [hotPathPerf](mods/hotPathPerf/README.md) | 0.39.0 | Measures slow EveJS calls; fixes for long server stalls, the tested set on by default (Recommended preset). |
| [sharedStorePerfFix](mods/sharedStorePerfFix/README.md) | 1.4.2 | Keeps the structures table save linear at startup (one SQLite planner statistic), writes only the changed structures on each save, and skips sovereignty mirror saves that change nothing. Workaround for EveJS bugs. |
| [scenePerfFix](mods/scenePerfFix/README.md) | 1.1.0 | Faster busy systems: wrecks, containers and idle drones at rest skip the movement step with identical results; older fixes apply to older EveJS builds. |
| [planetaryDrill](mods/planetaryDrill/README.md) | 1.3.1 | An Orbital Skyhook outside sov null-sec mines a planet P0 resource. Needs skyhookOrphanFix and customTypes, and customTypesClient on each player PC. |
| [customTypes](mods/customTypes/README.md) | 1.8.0 | Custom item types and industry blueprints from data packs, including the SMB and Hangar Wing Coordinator rigs (T1, T2, Elite); rig blueprints are sold on the trade hub market. Prints a client data code so players know when to update. |
| [customTypesClient](mods/customTypesClient/README.md) | 1.3.0 | Launcher package that applies the Custom Types data to the player's EVE client and keeps it in sync. Runs on the player's PC; needs EVE Launcher 1.0.61 or newer. |
| [blueprintResearch](mods/blueprintResearch/README.md) | 0.6.9 | Blueprint research: scanning and destroying NPCs gives research points for the items they fly and fit; at 100% the character claims the blueprint original. Test build. |
| [outlands](mods/outlands/README.md) | 0.10.1 | Survival rules: fast industry, deployable player stations, stargate fuel, fog of war, a visited-only map and full risk of loss. Needs blueprintResearch; best on a new world. Test build. |
| [modItemsBrowser](mods/modItemsBrowser/README.md) | 0.1.0 | A game window that lists every item added by mods through Custom Types, with filters, a preview and Show Info. Needs Custom Types 1.8.0. Test build. |
| [createNewEden](mods/createNewEden/README.md) | 0.6.1 | Builds a new star map for a new world: a spiral galaxy from real systems with regions, stargates and security. Works with livingNewEden 0.9.0+. Test build. |
| [worldSaves](mods/worldSaves/README.md) | 0.3.0 | A local page to save the world, load a save and start a new world (also on a spiral galaxy) with automatic saves before every change. Test build. |
| [blueprintDrops](mods/blueprintDrops/README.md) | 1.0.3 | NPC wrecks can hold blueprints; optional pirate resonators and faction loot. |
| [posAnywhere](mods/posAnywhere/README.md) | 1.0.1 | Control towers (POS) anchor anywhere in space, not only at moons, and two towers may stand at one moon. Force fields may not overlap. |
| [npcWeaponDisruption](mods/npcWeaponDisruption/README.md) | 1.0.1 | Guidance disruptors work on the hull missiles of ordinary NPCs, and a disrupted NPC stops firing from outside its shortened weapon range. |
| [dangerNPC](mods/dangerNPC/README.md) | 0.2.1 | PvP roles for NPC fleets: focus fire, tackle, energy neutralizers and logistics. Used by other mods; on its own it changes nothing. Living New Eden uses it when `materialization.dangerNpc.enabled` is on. |
| [dailyGoalsPersist](mods/dailyGoalsPersist/README.md) | 1.0.3 | Daily goal progress and claims survive a server restart. Idle on EveJS 261130.2 and newer, which keeps them itself. |
| [industryOrphanCleanup](mods/industryOrphanCleanup/README.md) | 1.0.3 | Removes leftover blueprint state records after a character deletion. |
| [marketAllRegions](mods/marketAllRegions/README.md) | 1.0.3 | The market window lists orders from every region (trading stays regional). |
| [missionStructureRestore](mods/missionStructureRestore/README.md) | 1.0.3 | Restores mission objective structures lost on a server restart. |
| [skyhookOrphanFix](mods/skyhookOrphanFix/README.md) | 1.0.3 | Skyhooks outside sov null-sec open their window instead of a 404. |

## Requirements

- EveJS **261130.2** (the version in `server/package.json`). Other versions
  may work, but are not tested; each mod checks the EveJS code it hooks and
  stays inactive (`DRIFT` in the log) if it does not match.
- EVE Online client build **3724492** (the build EveJS supports).
- Node.js as required by EveJS.

## Installation

Pick one of the three ways. Every mod is a folder under `mods/` of your EveJS
installation; the folder name must stay as in this repository. The release
ZIPs contain the mod folder with its loader disabled (`loader.js.disabled`), as
the launcher expects. For Docker or a manual install either copy the folder
from this repository, or rename `loader.js.disabled` to `loader.js` after
unpacking a ZIP.

### a) EveJS Launcher

1. Download `<Mod>-<version>.zip` from the
   [Releases](https://github.com/SarJin91/EVEjsMods/releases) page.
2. In the launcher open **Mods -> Add ZIP** and pick the file. The mod is added
   disabled.
3. Turn it on and use **Apply & Restart Server**.

Each mod declares this repository as its update source, so **Check mod
updates** in the launcher offers newer releases. Updates in the launcher keep
the `settings.json` written by **Configure**, and the `.env` file inside the mod
folder for releases from 2026-12-09 on.

### b) Docker

1. Copy the mod folder (for example `mods/livingNewEden`) into the `mods/`
   folder of your EveJS checkout.
2. In `docker/entrypoint.sh` add a line to **both** `node` blocks:

   ```sh
   --require /app/mods/<folder>/loader.js \
   ```

   Keep this order between the mods of this collection: sharedStorePerfFix,
   scenePerfFix, hotPathPerf, shipWing, smbForEveryShip, blueprintDrops, marketAllRegions,
   dailyGoalsPersist, industryOrphanCleanup, skyhookOrphanFix, posAnywhere, customTypes,
   planetaryDrill, missionStructureRestore, dangerNPC, npcWeaponDisruption, livingNewEden (its `loader.js`
   last). customTypesClient has no `loader.js`: it is a launcher package
   that runs on each player's PC, next to the EVE client, so it is not part
   of this list. Without the launcher, players apply the client data with
   `ApplyClientData.bat` from customTypes.
3. Rebuild the image and restart: `docker compose build`, then
   `docker compose up -d`.

Keep the mod's persistent data in the data volume (`EVEJS_DATA_ROOT`), not in
the mod folder.

### c) Native, by hand

Copy the mod folder into `mods/` of your EveJS folder and start the server
with the loader preloaded, from the `server` folder:

```sh
node --require ../mods/<folder>/loader.js .
```

Several mods: one `--require` per mod, in the order above. This is what the
launcher does for a native start. A mod copied by hand may need **Adopt** in
the launcher before the launcher can manage it.

The mod folders in this repository are the full development tree: runtime
files, documentation, tests (`test/`, `RunTests.bat`), data generators and
operator tools (`tools/`). Tests, generators and tools are not needed to run a
mod. The release ZIPs leave out the tests (`test/`, `RunTests.bat`); some
developer tools that read test scenarios need a clone of this repository.

## Configuration

Each mod reads, from lowest to highest priority:

1. its built-in defaults;
2. `settings.json` in the mod folder, written by the launcher **Configure**
   dialog (mods that have one). `settings.example.json`, where present, shows
   the format;
3. `.env` in the mod folder (copy `.env.example`; every key is documented there);
4. environment variables (in Docker: the `environment:` of the server service).

Changes apply after a server restart. API keys (Living New Eden AI features)
are read only from `.env` or the environment; none ship with the mods.

## Known issues

- **customTypes:** keep the blueprint shop off on current EveJS
  (`EVEJS_CUSTOMTYPES_SHOP_ENABLED=0`) until a fix is released. Custom types
  and blueprints work without it, and the rig blueprints are sold on the
  trade hub market without the shop.
- **livingNewEden:** the in-game job board and map windows need a second
  preload, `mods/livingNewEden/clientHook.js`, placed before shipWing. The
  launcher preloads only `loader.js`, so those two windows work only with the
  Docker or manual setup.

## Contributing

Pull requests are welcome; please read [`CONTRIBUTING.md`](CONTRIBUTING.md)
first. Branch from the current `main`, keep new features behind a flag that is
off by default, and keep the suite of every mod you touch green.

## Acknowledgements

- **greatguy** (EveJS Discord, [EJS]) - thank you for the ideas and the code
  shared with the community in the Living New Eden packages. What landed in
  Living New Eden from them:
  - durable table flushes, the launcher load order (`loadAfter`), the labels
    of the load governor settings and the sentry deploy timing log (package
    for EveJS 261125.3);
  - gate JumpIn / JumpOut effects of civilian traffic;
  - align before the warp of civilian traffic;
  - mining beams on civilian miners;
  - civilian haulers fleeing by warp after player aggression, and civilians
    near an attacked civilian fleeing too;
  - NPC capsules warping out after a ship is wrecked;
  - gate controller Arrival / Departure events;
  - miners approaching their rock at subwarp before the beam;
  - population activity events (ratting, exploring);
  - civilian ratters patrolling belts;
  - civilian explorers visiting public data and relic sites;
  - a visible warp effect for the instant warps of civilian traffic;
  - the arrival pose at a gate (a ship that jumps in stands still, turned
    away from its first target, before it aligns);
  - names of Living New Eden traffic ships in the directional scanner
    (EVEjsMods pull request #2);
  - cargo in the holds of civilian haulers (the idea of EVEjsMods pull
    request #3).

  The new civilian behaviours and effects are off by default. The file-level
  attribution is in
  [`mods/livingNewEden/CREDITS.md`](mods/livingNewEden/CREDITS.md).
- [EveJS](https://github.com/V0nCleef/evejs) and the
  [EveJS Launcher](https://github.com/V0nCleef/evejs-launcher)
  (AGPL-3.0-only) - the server these mods run on; small helpers are ported
  from it so the mods behave exactly like EveJS.
- [X-Eve Living Universe](https://github.com/kaiwren986/evejs-living-universe)
  (MIT, original patch contributions) - deterministic hashing and RNG, ledger
  fingerprints, the deadline queue, work budgets, telemetry percentiles, the
  load governor, route search, the warp travel model and the conflict
  materialization flow of Living New Eden, plus ideas for gate camps,
  salvage, NPC buy orders and wormhole routes.
- [Elysian Universe Site Seeder](https://github.com/Alanahwellordered661/elysian-universe-site-seeder-eve-online-evejs)
  (AGPL-3.0) and the EveJS content packs - site generation reference and site
  data.
- [Eve Fleet Simulator](https://github.com/MaruMaruOO/eve-fleet-simulator)
  (AGPL-3.0) - research reference for the battle resolver calibration; no
  code included.
- [zKillboard](https://zkillboard.com/) killmail dumps (killmail data by CCP
  Games via ESI) - used offline to calibrate the battle resolver; no killmail
  data ships with the mods.
- [Fuzzwork Market](https://market.fuzzwork.co.uk/) - optional Jita price
  lookup at run time.
- [Piper TTS](https://github.com/OHF-Voice/piper1-gpl) and
  [piper-voices](https://huggingface.co/rhasspy/piper-voices) - optional ship
  AI voice, run as a separate service you install yourself.
- Advanced Utility Drones, DroneClassBalance and MoonOreAnomalies (EveJS mods
  by their authors) and the ciefa EveJS fork - patterns and references (chat
  replies, client delivery, settings panel, read-only templates); no code
  copied unless a mod's `CREDITS.md` says so.
- CCP Games - the EVE Online Static Data Export (build 3396210) behind the
  generated data tables.

Each mod's `CREDITS.md` lists its sources file by file; the licences are
summarised in [`NOTICE.md`](NOTICE.md).

## Licence

AGPL-3.0, see [`LICENSE`](LICENSE). Upstream sources and their licences
(EveJS, X-Eve Living Universe, Elysian Site Seeder, CCP data) are listed in [`NOTICE.md`](NOTICE.md).

Not affiliated with CCP Games. EVE Online is a trademark of CCP hf.
