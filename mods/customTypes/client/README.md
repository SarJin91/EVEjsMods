# customTypes client data

The EVE client must know every custom type the `customTypes` mod adds on the
server, with **identical** blueprint data: the server rejects an industry job
whose materials, time or cost differ from what the client computed
(`MISMATCH_MATERIAL`, `MISMATCH_TIME`, `MISMATCH_COST`). This tool writes the
client half from the same pack files the server reads (every
`mods/customTypes/data/*.json`: `archaeology-relics.json`, `fuel-station.json`,
`heavy-sentries.json`, `listening-post.json`, `mobile-sentries.json`,
`officer-blueprints.json`, `outlands-stations.json`, `pi-blueprints.json`, `planetary-drill.json`,
`research-blueprints-extra.json`, `research-blueprints.json`, `season-trophies.json` and `trig-bridge.json`), so both sides come from one
source. All packs go to the client **together**, in one plan, one apply, one
index backup and one rollback: one command does it all.

## Client data with the launcher

Players with the EveJS launcher do not run this tool by hand: close the EVE
client and enable **Custom Types client data** in the launcher. The package
calls this tool (`apply` when turned on, `status --json` before each game
start, `rollback` when turned off), applies the data again after a pack update
or when SMB Rigs is turned on or off, and installs the Python tools it needs. It is
a separate package in the mod list: a launcher update of Custom Types does not
add it, add it yourself once. Details: `../../customTypesClient/README.md`.

The rest of this README is the advanced way: `ApplyClientData.bat` for a
server in Docker, a manual setup, client profiles and troubleshooting.

## What it changes in the client

| Client resource | Change |
|---|---|
| `res:/staticdata/types.fsdbinary`, `typedogma.fsdbinary` | per pack type, a clone of its source type (for example Spatial Attunement Unit Blueprint 33196 for the 68 PI blueprints 340365-340435, Orbital Skyhook 81080 for 340100 and the 15 Planetary Drill (<P0>) variants 340102-340116, 33196 with group 1045 for 340101 and the variant blueprints 340202-340216, the small starbase batteries 16631/16690/17167/16696 for Mobile Sentry 340500-340503 (group kept; no iconID in the source, so the client keeps the battery look) and 33196 with the battery blueprint groups 854/855/853/871 for 340510-340513, 33196 with the parent module's blueprint group and the officer's icon for the 595 officer blueprints 341000-341594, Organic Mortar Applicators 2870 (group kept) for Triglavian Conduit Core 341640 and 33196 for its blueprint 341641; every source needs a `typeDogma` record, the tool refuses one without it up front: `source <id> has no typeDogma record`) with the new typeID, name ID, group and base price, compiled by the tool's own encoder (`fsd/`) and read back by the client's own FSD loader before anything is written |
| `res:/localizationfsd/localization_fsd_*.pickle` | the name and description of the new type (message IDs from 2000000) |
| `res:/staticdata/blueprints.static` (SQLite) | one `cache` row per blueprint (clone of the 971 row: the pack's activities only, `blueprintTypeID`, `maxProductionLimit`) and one `indexes` row `productTypeID.<product>` |
| `tq/resfileindex.txt`, `tq/resfileindex_prefetch.txt` | the entries above point at the new files (new hash and size) |

The pack `hangar-fleet-rigs.json` (Ship Maintenance Bay rigs 341650-341661 and
wing rigs 341662-341669 and 341690-341693 with their blueprints) goes to the
client the same way.
The bay size of a ship with an SMB rig is computed by the server
(`mods/smbForEveryShip`).

New payloads are new content-addressed files under `ResFiles\`; no existing
file in `ResFiles\` is changed. Only the two index files are replaced, after a
backup.

The tool is standalone: the cFSD reader and encoder, the resource index, the
localization patch and the native read-back live in `fsd/` (ported from the
Elysian FSD and Item Forge tools shipped with EveJS, see `../CREDITS.md`); it
imports nothing from `tools\` or another mod. It does not touch EveJS server
data or the market database.

## Client builds (profiles)

The tool writes only to a client build it has a profile for:
`profiles/build-<build>.json` (the build number comes from `tq\start.ini`).
A profile lists the five item tables (`types`, `typedogma`,
`requiredskillsfortypes`, `typematerials`, `iconids`) with their logical
path, generated loader and schema fingerprint, and the result of the encoder
proof. `plan`/`apply` refuse a build without a profile, a table whose loader,
path or fingerprint differs from the profile, and a fingerprint the encoder
has no native layout for:

- `REFUSED: no profile for client build <n> ... run ApplyClientData.bat profile`
- `REFUSED: client build <n> is not supported: typedogma: schema fingerprint ... has no known native layout`

Shipped: 3396210 (24.01) and 3724492 (24.02). Build 3724492 has 151 FSD
tables (149 in 3396210; new `academyship`, `fittings`; changed schema
`dungeons`, `itemtraderrecipes`, `missions`, `spacecomponentsbytype`), but the
five item tables keep the 3396210 schemas, loaders and content hash.

After a client update to a new build, derive its profile (writes only to
`profiles\`, nothing to the client; about 20 s):

```bat
ApplyClientData.bat profile --client "D:\EVE Online"
```

`profile` checks the layouts and the stored content hash of each table, then
clones type 447 (and icon 3433) into all five tables twice in a temporary
folder and reads the copies back with the client's own loaders (identity,
dogma overrides, effects, skills, materials, icon file). A changed schema
fingerprint is refused: that build needs a code change in `fsd/`, not only a
profile.

`profile` runs on Windows only: it needs the client's own loaders and Python
2.7. On Linux the tool uses the shipped profiles and refuses a client build
without one.

## Before you start

- Close the EVE client (and the launcher). The tool refuses while
  `exefile.exe` runs.
- Python 3.11+ with Pillow: `ApplyClientData.bat` uses `CUSTOMTYPES_PYTHON`
  or `tools\.elysian-suite\venv` (start `tools\Launch-Elysian-Tools.bat` once
  if it is missing).
- Python 2.7 for the client loaders (native read-back): `--python27 <exe>`,
  env `EVEJS_CLIENT_PYTHON27`, default
  `tools\.elysian-suite\runtime\python27\python.exe`.
- Disk: about 600 MB free in `_local\customTypes-client\` during a run (the
  localization files are staged there; removed after the run) and about 600 MB
  in the client's `ResFiles\` (the new payloads).

## Commands

Double-click: `ApplyClientData.bat` takes the client folder from
`tools\ClientSETUP\scripts\EvEJSConfig.bat` (EveJS Client Setup), offers to
install the Python tools when they are missing (`tools\ElysianToolSuite\Bootstrap.ps1`,
several minutes, needs internet), checks the client first (`status --verdict`,
one sentence) and runs `apply` only when the data is missing or out of date,
ends with one line (`Done: ...` or `Failed: ...`) and waits for a key. A
client whose data the launcher package applied is left to the package.

From `cmd` it runs the command you give, without questions or waiting. Run
from `mods\customTypes\client\` (paths are examples):

```bat
ApplyClientData.bat plan  --client "D:\EVE Online"
ApplyClientData.bat apply --client "D:\EVE Online"
ApplyClientData.bat status
ApplyClientData.bat rollback
```

- `plan` builds everything, checks it (build profile, native read of the new
  types), writes `plan.json`, the new index files and the new
  `blueprints.static` under `_local\customTypes-client\plan-<time>\`.
  **Nothing is written to the client.**
- `apply` does the same, then backs up both index files to
  `_local\customTypes-client\backup-<time>\`, writes the new payload files and
  the new index files. The state is in `_local\customTypes-client\state.json`
  with the client build. A state of another build (the client was updated
  since) is moved to `state.<build>.json` by the next `apply`, which then
  starts fresh. See "Re-apply" for a second `apply`.
- `status` starts with one sentence (up to date, out of date with the new,
  changed and removed packs, not applied, ...) and the client data code
  `ct-xxxxxxxx`, then shows what is applied and whether the client index still
  matches. `status --verdict` prints only that sentence and exits with 0 (up to
  date), 3 (`apply` needed), 4 (managed by the launcher package) or 5 (needs a
  fix by hand, the sentence says which).
  `status --json --client <folder>` prints one JSON object (`applied`, `build`,
  `profileKnown`, `indexMatches`, `packsMatch`, `overlayMatches`,
  `formatMatches`, `packsCode`, `appliedPacksCode`, `packsAdded`,
  `packsRemoved`, `packsChanged`, `verdict`, `stateDir`, ...) for the launcher
  package `mods/customTypesClient`; it compiles and writes nothing.
- `rollback` puts the backed-up index files back (the client sees vanilla data
  again) and deletes the payload files the tool created. It refuses when the
  index changed after `apply` (client update, launcher repair, another tool),
  because the backup would undo that change. `--force` overrides it. A state
  of another client build is never rolled back, not even with `--force` (its
  backup is an index of the old build).
- `profile` derives `profiles/build-<build>.json` (see "Client builds").

Options: `--client <dir>` (default: env `EVEJS_CLIENT_PATH`), `--pack <file>`
(repeatable; only these packs instead of every `data/*.json`),
`--state-dir <dir>`, `--dogma-overlays <file>` (default: `dogma-overlays.json`
next to the tool), `--sde <dir>` (SDE folder for the dogma overlay, see
below), `--skip-proof` (skip the native read of the compiled tables; not
recommended), `--force` (rollback, and the rollback step of a re-apply, even
when the index changed after apply), `--python27 <exe>`, `--profiles-dir <dir>`,
`--check auto|native|offline` (how the compiled tables are checked: `native`
reads them back with the client's own loaders and Python 2.7, `offline` keeps
only the checks in Python 3; `auto`, the default, is `native` on Windows and
`offline` elsewhere).

### Linux

`apply-client-data.sh` is the Linux counterpart of `ApplyClientData.bat`, for
the command line only (no double-click mode). It needs Python 3.11 or newer
(`CUSTOMTYPES_PYTHON`, else `python3.14` ... `python3.11`, else `python3`);
no Pillow, Python 2.7 or Wine. Close the EVE client and the launcher first,
then run from `mods/customTypes/client/` (paths are examples):

```bash
bash apply-client-data.sh plan  --client "$HOME/Games/eve-online/drive_c/EVE"
bash apply-client-data.sh apply --client "$HOME/Games/eve-online/drive_c/EVE"
bash apply-client-data.sh status
bash apply-client-data.sh rollback
```

The data is checked with `--check offline` (see above); the client data and
its code are the same as on Windows.

Two packs that declare the same typeID, packID or blueprint product are refused
together before anything is built (the server would refuse the later one).

## After every Custom Types update

An update of Custom Types can add or change pack files (new items,
blueprints). The client then needs its data applied again, or the new items
have no name and their industry jobs fail.

- **With the launcher package Custom Types client data:** nothing to do; the
  package checks before every game start. Double-clicking
  `ApplyClientData.bat` only says that the package manages this client.
- **Without the launcher package:** close the EVE client and double-click
  `ApplyClientData.bat`. It says in one sentence whether the data is up to
  date (`Done: nothing to do.`) or which packs are new, changed or removed,
  and then applies them.

The client data code `ct-xxxxxxxx` comes from the pack files and the version
of this tool. `ApplyClientData.bat status` shows the code of the packs next to
it and the code that was applied; the server shows its code in `!mods setup`.
When the server's code differs from yours, your copy of Custom Types and the
server's copy are not the same version: update Custom Types and apply again.

## Re-apply

`apply` while a previous apply is active:

- same pack files (packID and content, sha256), the index still as applied and
  the same client data format of the tool: `Already applied ... nothing to
  do`, nothing written;
- otherwise (a pack added, removed or edited, another `--pack` set, or a tool
  update that writes different client data): the
  tool runs `rollback` first (same drift refusal, `--force` overrides), then a
  fresh apply of all selected packs from the vanilla index. An in-place
  rewrite is not possible: the encoder and `blueprints.static` refuse a type
  or a blueprint already in the client data. If the fresh apply fails after the
  rollback, the client is left with vanilla data (state `rolled_back` or
  `failed`); fix the cause and run `apply` again.

A state file of the older single-pack version (`pi-blueprints` only) is read
too: the next `apply` rolls it back and applies all packs.

Every new pack, every new pack version and every regeneration of a generated
pack (spec change, new SDE, `--allocate`) changes the pack sha256: rebuild the
server image and run `ApplyClientData.bat apply` again; it rolls back and
applies all packs. Without it (and without a server restart) the Industry
window shows `MISMATCH_MATERIAL` / `MISMATCH_TIME`.

`plan` warns `type 34050x: source has no iconID, the client keeps the source's
look` for the 4 Mobile Sentries (expected: the batteries carry no iconID; the
pack's `iconID` only feeds the server row).

**Speed**: the types, typedogma, requiredskillsfortypes, typematerials and
iconids tables are cloned in one batch per table (one split and one content
hash per table instead of one per type), so `plan`/`apply` cost about one pass
over each table instead of one per type. `plan.json` has `timings` (seconds
per phase: `encoder`, `nativeCheck`, `dogmaOverlays`, `localization`,
`blueprints`, `indexes`, `total`); `plan` prints them, `apply` prints them
after `Applied packs`. Measured on client 3396210 with about 700 types:
`apply` 141 s total (encoder 48 s, nativeCheck 0.8 s, dogmaOverlays 18 s,
localization 64 s, blueprints 0.2 s, indexes 3.4 s); on client 3724492 with
the 9 packs and the SMB overlay: `apply` (on a copy) 109 s.

`plan` while an apply is active reads the current (already patched) index and
therefore refuses the applied types; use it on a vanilla client or after
`rollback`.

## Known limits

- **PI blueprints** (`pi-blueprints.json`, generated): clones of Spatial
  Attunement Unit Blueprint 33196 (group 447). Its client record has an
  `iconID`, so each PI blueprint gets its product's icon (`plan` on client
  3396210: no icon warning, native read OK). It has no market group, so the PI
  blueprints have none on either side. The blueprint row in
  `blueprints.static` is still a clone of the Vexor Blueprint 971 row (only the
  row template; activities come from the pack).
- **Sources need a `typeDogma` record**: the encoder clones the `typedogma`
  record of every source (`compile_tables`), so a source without one
  (e.g. Orbital Skyhook Blueprint 81086, SDE 3396210) is refused before
  encoding: `REFUSED: source 81086 has no typeDogma record - ...`. The drill
  blueprint 340101 is therefore a clone of 33196 with `groupID` 1045
  (Sovereignty Structure Blueprint), like the PI blueprints; `plan` on client
  3396210 with the default pack set: native read OK.
- **Icon (drill pack)**: the Orbital Skyhook record in the client has no
  `iconID` (the client draws it from `graphicID`), and the encoder can only
  change fields the source record carries. "Planetary Drill" therefore looks
  like an Orbital Skyhook in the hangar; `plan` prints this as a warning. The
  blueprint 340101 (source 33196) gets icon 26063. The packs still need an
  `overrides.iconID` (the tool requires one).
- **Market group (drill pack)**: the encoder cannot clear a market group, so
  the client keeps the source's for the drill (1410 Orbital Skyhook); 33196
  has none, so the blueprint has none on either side. There are no orders.
- **Market group needs a source that has one**: a type record only carries a
  market group when its source does, so `overrides.marketGroupID` works only
  with such a source. The tool reads the source records back with the client
  loader and refuses before writing anything: `type ...: overrides.marketGroupID
  ..., but the source type ... has no market group - pick a source that has
  one`; the read-back of every custom type must show the planned market group.
  The rig blueprints 341670-341689 and 341694-341697 (`hangar-fleet-rigs.json`) are clones of the
  Cargohold Optimization I / Drone Control Range Augmentor I blueprints, which
  sit in the rig blueprint market groups 1240-1245, 1720 and 1721. With
  `--skip-proof` there is no read-back and no such check.
- `res:/staticdata/blueprintsbymaterialtypeids.pickle` ("used in" lists in Show
  Info) is not updated: cosmetic.
- A client update or "repair" from the CCP launcher replaces the index files:
  run `apply` again afterwards (`status` shows `CHANGED since apply`). After
  an update to a new build, `apply` moves the old state aside itself (a new
  build without a profile needs `profile` first); after a repair of the same
  build, `rollback --force` only if the backup is still the right base,
  otherwise delete `state.json` and apply again.
- Item Forge / Serenity bundles applied **after** this tool make `rollback`
  refuse (drift). Roll back in reverse order.

## Dogma overlays (Ship Maintenance Bay)

`dogma-overlays.json` (next to this README, **not** in `data/`: the server
never reads it) changes attributes of existing client records. It has two
overlays: the client half of the `smbForEveryShip` mod
(`mods/smbForEveryShip`), below, and the fuel bay of `outlands` (see Fuel bay
for every ship):

```json
{ "schema": 1, "smbForEveryShip": { "enabled": "auto", "markerCapacityM3": 1, "excludedGroupIds": [29] } }
```

`enabled`: `"auto"` (the shipped value) = the overlay is on exactly when
`mods\smbForEveryShip` is installed, turned on in the launcher (its
`loader.js` exists; the launcher renames it to `loader.js.disabled` when the
mod is off) and its settings turn it on - on by default, so a mod turned on in
the launcher counts as on (the layers are listed below) - and the server
would accept them all (an invalid value, an
unknown key or a broken `settings.json` make it off and the line names the
first problem); `true` / `false` force the overlay on / off. `plan` and
`apply` print one line with the decision and its source, for
example `SMB overlay: auto -> on (smbForEveryShip enabled=true (enabled in
...\mods\smbForEveryShip\settings.json))`. Turning SMB on or off on the
server makes the next `apply` re-apply the client data.

The client lists a Ship Maintenance Bay only for a ship type whose type data
has one, so the overlay gives every other ship type a small **marker bay**:
the client lists a small marker bay (1 m3) on every ship; the real size comes
from the SMB rig on the server; nothing fits without a rig; Show Info shows
1 m3. `markerCapacityM3` is the marker size, a number above 0 and at most
1000 (default 1).

With the overlay on, `plan`/`apply` set on every ship record (category 6
from the SDE, except the excluded groups) of `typedogma.fsdbinary` that has
no bay of its own: attribute 907 `hasShipMaintenanceBay` = 1 and 908
`shipMaintenanceBayCapacity` = `markerCapacityM3`. Types with their own bay
(Orca, Bowhead, carriers) keep their values. Ships without a typedogma
record are skipped (count in `plan.json`, `dogmaOverlays`). The ship list
comes from the SDE of the client build (`--sde <dir>`, default
`_local\sde\eve-online-static-data-<client build>-jsonl`). After the overlay, the
changed records are read back (all of them by the tool, up to 40 by the
client's own FSD loader).

Older files can still have `volumeRatio`, `ratioPermille` or
`maxCapacityM3` (a bay size from the hull volume): these fields are ignored
and `plan`/`apply` print one line about it; the marker size applies.

- The overlay goes into the same apply as the packs (one backup, one
  rollback). It is recorded in `state.json` as pack `overlay:smbForEveryShip`
  with the sha256 of `dogma-overlays.json`, so changing the file (marker
  size, enabled) makes the next `apply` roll back and apply again (see
  Re-apply). Client data applied with an older file therefore goes back to
  the original client data first and then gets the marker bay.
- **Same on/off as the server.** The tool reads the `smbForEveryShip`
  settings with the server's layers, highest first: the in-game panel file
  `<EVEJS_DATA_ROOT or _local>\mods\smbForEveryShip\settings.override.json`,
  the root `.env` (Docker passes it to the server; the older
  `EVEJS_SOLO_SMB_*` keys when the new one is not set), `.env` of
  `mods\smbForEveryShip`, its launcher `settings.json`; default `enabled`
  on. The removed server settings `mode` and `volumeRatio` are ignored.
- With `true` / `false` the tool also warns when the server gives bays but
  the overlay is off, or the overlay is on but `smbForEveryShip` is off,
  turned off in the launcher or not installed (with `"auto"` these cannot
  differ).
- A launcher update of `customTypes` keeps your copy of
  `dogma-overlays.json`.
- A disabled overlay changes nothing: the same bytes as without it, and
  `apply` of the packs alone needs no SDE.

### Fuel bay for every ship (outlands)

The second overlay, `outlandsFuelBay`, is the client half of the Outlands
fuel bay (`mods/outlands`, settings `gateFuelEnabled` and
`gateFuelBayEnabled`):

```json
"outlandsFuelBay": { "enabled": "auto", "markerCapacityM3": 1, "excludedGroupIds": [29] }
```

The client lists a Fuel Bay only for a ship type whose type data has
attribute 1549 `specialFuelBayCapacity` above 0. With the overlay on, every
ship record without its own fuel bay (except the excluded groups, by default
capsules) gets 1549 = `markerCapacityM3`; ships with their own fuel bay keep
their value. The size the bay window shows comes from the server.

`"auto"` = on exactly when `mods\outlands` is installed, turned on in the
launcher (its `loader.js` exists) and its settings keep `enabled`,
`gateFuelEnabled` and `gateFuelBayEnabled` on (all on by default). The
layers, highest first: the in-game panel file
`<EVEJS_DATA_ROOT or _local>\mods\outlands\settings.override.json`, then
its launcher `settings.json`; a value the server ignores is ignored here too.
`plan` and `apply` print one line, for example `Fuel bay overlay: auto -> on
(outlands enabled=true, gateFuelEnabled=true, gateFuelBayEnabled=true)`.

Both overlays go into one pass over the ship records; a ship can get 907,
908 and 1549 at once. The overlay is recorded in `state.json` as pack
`overlay:outlandsFuelBay`, so turning the fuel bay on or off, or changing the
section, makes the next `apply` roll back and apply again. Without the
section the client data is the same as before. `dogmaOverlays` in
`plan.json` has one report per overlay.

### Commands (the EVE client and the launcher closed)

From the repo root (paths are examples):

```bat
rem 1. overlay: "enabled": "auto" follows smbForEveryShip; "enabled": true forces it on
rem 2. look first (writes only to _local\customTypes-client\plan-<time>\):
mods\customTypes\client\ApplyClientData.bat plan  --client "D:\EVE Online"
rem 3. write to the client (rolls back the previous apply of the packs first, then applies packs + overlay):
mods\customTypes\client\ApplyClientData.bat apply --client "D:\EVE Online"
mods\customTypes\client\ApplyClientData.bat status
rem undo everything this tool applied (packs and overlay) - vanilla client index:
mods\customTypes\client\ApplyClientData.bat rollback
rem undo only the overlay, keep the packs: set "enabled": false, then
mods\customTypes\client\ApplyClientData.bat apply --client "D:\EVE Online"
```

`plan` on a client with an active apply refuses the applied pack types (see
Re-apply); to look at the overlay alone there, use `apply` directly or
`rollback` first.

## Pack v2: dogma, fields, icons

Pack keys are a closed list; any other key (top level, type, `overrides`,
`dogma`, blueprint, icon) is refused before anything is built, by name
(`unknown key foo`), because a field only one side understands would give a
client/server mismatch:

- pack: `packID, version, types, blueprints, icons, source, description`
- type: `typeID, sourceTypeID, overrides, dogma`
- `overrides`: `name, groupID, iconID, basePrice, published, marketGroupID,
  description, mass, volume, capacity, radius`
- `dogma`: `attributes, effects`; blueprint: `blueprintTypeID, productTypeID,
  maxProductionLimit, activities, shop` (`shop` is server only)

New in v2:

- `overrides.mass/volume/capacity/radius` (finite numbers > 0) are written
  into the cloned `types` record and compared on the native read (with
  `groupID` and `basePrice`).
- `dogma.attributes` (`{"<attributeID>": value}`) overwrites attributes of the
  cloned typeDogma record. Only attributes the source record already carries:
  `REFUSED: type <id>: dogma.attributes <ids> not on source <id> - only
  attributes the source record carries can be overridden`. Every value is read
  back from the result before staging.
- `dogma.effects` (list of effect IDs, positive integers without duplicates)
  adds effects to the cloned typeDogma record: its effects vector
  (`<I effectID><I isDefault>`, 8 bytes, sorted by effectID; layout checked on
  client build 3724492 against the SDE) is rewritten with the source's effects
  plus the added ones, not default. An effect the source already carries is
  refused: `REFUSED: type <id>: dogma.effects <ids> already on source <id>`.
  The result is read back before staging and, with the native check, by the
  client's FSD loader (effects of the clone = source effects + added ones). The
  server checks the rest (effect exists, passive).
- `icons[]` (`iconID` 950000-959999, `templateIconID` = an existing client
  icon, usually the source's, `file` relative to this folder, e.g.
  `icons/950000.png`, `sha256`): a 64x64 RGBA PNG. The tool clones the
  template's `iconids` record to the new iconID with
  `iconFile = res:/ui/texture/icons/customtypes/<iconID>.png`, writes the PNG
  as a new ResFiles payload and adds one line to `resfileindex.txt` (not to the
  prefetch index). `rollback` removes both like every other payload. A type
  uses its icon with `overrides.iconID` = that iconID; every icon must be used
  by a type of its pack. Refused: wrong size, no alpha, a sha256 different
  from the file, an iconID already in the client, a template not in the client,
  a source type without an `iconID` (ships keep their 3D picture from
  `graphicID`; `overrides.iconID: null` is allowed for them and stays a
  warning).
- The pack's sha256 covers the icons' sha256, so a new PNG (with its new sha
  in the pack) makes the next `apply` roll back and apply again.

## Changing the pack

Server and client must change together: edit the pack, rebuild the server
image, then `apply` here (it rolls the old apply back itself, see Re-apply).
A pack applied to only one side gives `MISMATCH_*` refusals in the Industry
window.

## Tests

`tools\.elysian-suite\venv\Scripts\python.exe -B mods\customTypes\client\test_apply_client_data.py`
(from the repo root, about 1 s): default pack set and order,
the Planetary Drill Blueprint client row, refusal of a typeID or product in
two packs, re-apply detection (also for an old single-pack state), the SMB
dogma overlay on a synthetic typedogma table (CO1-CO4: attributes added in
order and byte-identical to `append_type_dogma_attributes`, larger value kept,
disabled overlay = same bytes, overlay file change = re-apply), pack v2
(CT1-CT6: batch clones byte-identical to a sequence of single
`clone_integer_record` calls, unknown keys refused, dogma overrides only on
carried attributes, icon PNG checks and the new index line, icon change =
re-apply), standalone (ST1: no `elysian*` import), build profiles (BP1-BP3:
unknown build, changed layout or loader refused, shipped profiles), state per
build (SB1), and with a 3724492 client at `EVEJS_CLIENT_PATH` (default
`H:\EVE Online - 3396210`, skipped without it) an encoder round trip on its
`typedogma` and `types` tables (CB1).
