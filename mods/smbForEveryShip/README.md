# SMB Rigs (Ship Maintenance Bay)

## For players

- **What you see:** fit an SMB rig and your ship gets a Ship Maintenance Bay sized from its hull, so it can carry other ships. Ships with a bigger bay keep it.
- **Where to get the rig:** buy an SMB rig blueprint (Small, Medium, Large, Capital; I, II and Elite) on the market in the trade hubs (or in the Custom Types shop), build the rig and fit it.
- **Where:** in your ship's inventory, next to the cargo hold.
- **What to turn on:** the mod and **Custom Types** in the launcher, and **Custom Types client data**: without it your client shows no bay, for example on a Raven.
- **Check:** with Living New Eden on, `!mods setup` in Local chat shows what is missing.

## Overview

An EveJS loader mod. A ship (category 6) with a Ship Maintenance Bay rig fitted gets a Ship Maintenance Bay, so it
can store and carry other ships. Ships without an SMB rig keep the bay of their type data. The folder and the mod id
stay `smbForEveryShip`. On as soon as the mod is turned on in the launcher.

## Upgrading to 2.0.0 (breaking)

- The `global` mode (a bay on every ship without a rig) was removed. A ship gets a bay only from an SMB rig.
- Bays from the global mode: ships already stored in the bay of a ship without an SMB rig stay there (nothing is
  lost). That bay can only be emptied: you can launch the ships and board them, but nothing new can be put in. Once
  it is empty, it is gone.
- To get the ships back: take them out of the bay, or fit an SMB rig to that ship (then the bay is a normal rig bay
  again and you can store ships in it).
- The removed settings `mode` and `volumeRatio` (in `settings.json` or the in-game panel) and the keys
  `EVEJS_SMB_MODE`, `EVEJS_SMB_VOLUME_RATIO` and `EVEJS_SOLO_SMB_RATIO_PERMILLE` (environment or the mod's `.env`)
  are ignored. The start log names them once: `[smbForEveryShip] removed settings ignored: <list>; global mode was
  removed in 2.0.0, a ship gets a bay only from an SMB rig`. You can delete them.

## Before you start: the client needs its data patched

Turning the mod on changes only the server. The client shows the bay from its own static data, so without the client
step you see no bay, for example on a Raven. Enable **Custom Types client data** in the launcher: it applies the client
data and keeps it in sync with this mod's settings (details in [Client data](#client-data)). The start log repeats
this hint.

## Requires

- `customTypes`: its client half patches the client data (dogma overlay for the bay, SMB rig types). The manifest lists
  it in `requires`, so the launcher names it when it is missing or off in the mod list.

## SMB rigs

A ship gets the extended bay only when an SMB rig is fitted. Several SMB rigs on one ship do not stack: only the
strongest one counts. The best fitted SMB rig gives the ratio:

```text
bay = max(type bay, floor(hull volume x ratio))
```

- `hull volume` is the assembled volume of the ship type (`volume` in the type data), not its mass.
- Inside, the mod keeps the ratio as an integer per mille (`0.6` -> `600`) and computes `floor(volume x 600 / 1000)`,
  so the result has no floating-point rounding error.
- A ship whose type data already has a bigger bay keeps it (Orca, carriers, titans).
- `maxCapacityM3` (> 0) limits the extended bay. The limit never cuts a bay that the type data already has.
- Excluded groups (default `29`, capsule) keep the bay of their type data.

A ship without an SMB rig that still has ships in its bay (for example after the upgrade from 1.x) shows the bay as
full: you can launch the ships and board them, but you cannot put anything in. Once the bay is empty, it is gone
again.

| Size | T1 | T2 | Elite |
|---|---|---|---|
| Small | 341650: 0.5 | 341651: 0.75 | 341652: 1 |
| Medium | 341653: 0.6 | 341654: 0.9 | 341655: 1.2 |
| Large | 341656: 0.75 | 341657: 1.1 | 341658: 1.5 |
| Capital | 341659: 0.4 | 341660: 0.6 | 341661: 0.8 |

Example: a Myrmidon (hull 270 000 m3, no type bay) with a Medium T1 rig gets 162 000 m3.

Where the rigs come from: the rig types and their blueprints (I, II and Elite) are in `mods/customTypes` (pack
`hangar-fleet-rigs.json`). Custom Types sells the blueprints on the market in the trade hubs (on by default) and, when
turned on, in its shop. Buy a blueprint, build the rig and fit it. With Living New Eden on, `!mods setup` says when
Custom Types is not ready or when nobody sells the blueprints.

The server refuses to destroy an SMB rig when the bay would be left smaller than the ships in it. A strategic cruiser
can move a rig off to a hangar; the same refusal applies to that move. When the world has started and no SMB rig type
is known (the Custom Types pack is off or missing), the mod logs once `[smbForEveryShip] rig mode: no SMB rig type is
loaded (customTypes pack hangar-fleet-rigs); no ship gets a bay from a rig` and keeps running (bays that still hold
ships can be emptied).

If EveJS changed and a rig seam is missing, the mod logs one line `[smbForEveryShip] rig mode off: <reason>; vanilla
SMB` and every ship keeps the bay of its type data. A bad `rigRatios` value installs nothing (see
[Settings](#settings)). If only the strategic cruiser check is missing, the mod logs one line `rig unfit guard off:
...` and keeps the rig bays.

Client: the client knows a bay only from its static data, so the client data gives every ship type without a bay of
its own a small marker bay (1 m3 by default, `markerCapacityM3` in `mods/customTypes/client/dogma-overlays.json`).
The bay window shows the real size, which comes from the SMB rig on the server; nothing fits without a rig, and Show
Info shows the marker size. The start log says the same.

## Settings

| Key (`settings.json`, panel) | Environment | Default |
|---|---|---|
| `enabled` | `EVEJS_SMB_ENABLED` | `true` |
| `excludedGroupIds` | `EVEJS_SMB_EXCLUDED_GROUP_IDS` | `29` (comma-separated; an array in `settings.json`) |
| `maxCapacityM3` | `EVEJS_SMB_MAX_CAPACITY_M3` | `0` (no limit) |
| `fittingService` | `EVEJS_SMB_FITTING_SERVICE` | `false` |
| `verbose` | `EVEJS_SMB_VERBOSE` | `false` |
| `rigRatios` | `EVEJS_SMB_RIG_RATIOS` | the 12 SMB rigs above (`typeID:ratio,...`; an object in `settings.json` is also accepted) |

Layers (the higher wins): defaults, `settings.json`, `.env` next to the mod, the process environment, the in-game
settings panel of Living New Eden (`<EVEJS_DATA_ROOT>/mods/smbForEveryShip/settings.override.json`).

An invalid value installs nothing: the server keeps the vanilla bays and the log has one line with the reason, for
example `[smbForEveryShip] invalid configuration, SMB not installed: maxCapacityM3 must be a finite number of 0 or
more ...`. Removed settings are not invalid: they are ignored with one log line (see
[Upgrading to 2.0.0](#upgrading-to-200-breaking)).

A launcher update of the mod keeps `settings.json` and the mod's `.env`. The release zip ships
`settings.example.json`: `settings.json` is created when you save the mod in the launcher's Configure, or copy the
example to `settings.json`.

Start log: a line with the client data hint, then `[smbForEveryShip] v2.0.0 active — excluded groups 29, max 0,
fitting service off, SMB rigs: 12 rig types`.

### Older keys

Earlier this feature was a local change of SoloProgressionBalance. When a new key is empty, the mod reads the older
key and logs `legacy env keys used: ...; rename to EVEJS_SMB_*`:

| Older key | New key |
|---|---|
| `EVEJS_SOLO_SMB_FOR_EVERY_SHIP` | `EVEJS_SMB_ENABLED` |
| `EVEJS_SOLO_SMB_EXCLUDED_GROUP_IDS` | `EVEJS_SMB_EXCLUDED_GROUP_IDS` |
| `EVEJS_SOLO_SMB_MAX_CAPACITY_M3` | `EVEJS_SMB_MAX_CAPACITY_M3` |
| `EVEJS_SOLO_SMB_FITTING_SERVICE` | `EVEJS_SMB_FITTING_SERVICE` |

`EVEJS_SOLO_SMB_RATIO_PERMILLE` is a removed key (ignored, see [Upgrading to 2.0.0](#upgrading-to-200-breaking)).
Settings of the old SoloProgressionBalance panel are not copied. Set them again for this mod.

## In-space refit

EveJS makes every ship with a bay of its type data an in-space refit provider (carriers, Orca and others). A bay from
an SMB rig does not change that: only the five maintenance bay operations see the rig bay, so a ship with an SMB rig
does not become an in-space refit provider, also with `fittingService` on.

## Client data

The client shows the bay from its static data. To see the bay in Show Info and in the inventory, close the client
and enable **Custom Types client data** in the launcher (a separate package in the mod list; a launcher update of
this mod does not add it, add it yourself once). It applies the client data and keeps it in sync: before each game
start it checks the data and applies it again after a change of `enabled`. The client lists a small marker bay
(1 m3 by default, `markerCapacityM3`) on every ship without a bay of its own; the real size comes from the SMB rig on
the server, nothing fits without a rig, and Show Info shows the marker size. Client data applied by an older version
(bay size from the hull volume) is replaced the same way.

### Advanced / Docker

Without the launcher package (a server in Docker, a manual setup):

1. In `mods/customTypes/client/dogma-overlays.json` keep `"enabled": "auto"` (shipped value); `markerCapacityM3`
   is the marker size (default 1). `true` / `false` force the overlay on / off.
2. Close the client and run `mods/customTypes/client/ApplyClientData.bat apply` (or double-click ApplyClientData.bat).
3. Run the same command again after each change of `dogma-overlays.json` and after turning this mod on or off.

The tool reads the server settings of this mod with the same layers as the server (the in-game panel file
`settings.override.json`, the repository root `.env` used by Docker, the mod's `.env`, the launcher's
`settings.json`). With `"auto"` the overlay is on exactly when this mod is installed, turned on in the launcher (its `loader.js`
exists) and `enabled` there (the default) and the server would accept the whole configuration (an invalid value installs nothing, see [Settings](#settings)); the tool
prints the decision and its source, or the first invalid value. With `true` / `false` it warns, naming the source,
when the server gives bays but the overlay is off (the client shows no bay, also with a rig), or the overlay is on but
the server is off. `volumeRatio`, `ratioPermille` and `maxCapacityM3` in an older `dogma-overlays.json` are ignored
with one line.

## Before you turn it off

Empty the bays of ships whose type data has no bay. The stored ships stay in the database (flag 90), but the client
does not show them and you cannot board them in space. When you turn the mod on again, they come back.

## Other mods

- Older SoloProgressionBalance with its own SMB feature on: this mod stays inactive and logs
  `soloProgressionBalance already provides SMB for every ship; this mod stays inactive`. Do not turn on two SMB
  features at the same time.
- The Rorqual rule of EveJS (which ships it can store) still applies.
- With Ship Wing, a hull with an SMB rig can carry its wing in the bay.

## Docker

Add `--require /app/mods/smbForEveryShip/loader.js` to both blocks of `docker/entrypoint.sh` and the `EVEJS_SMB_*`
keys to `compose.yaml` (`${EVEJS_SMB_RIG_RATIOS:-}` and so on). An empty `EVEJS_SMB_ENABLED` leaves the mod on
(default); pin the switch with a default, for example `${EVEJS_SMB_ENABLED:-0}`. The order of `--require` does not
matter: the launcher puts `customTypes` first (`requires` in the manifest), while `docker/entrypoint.sh` loads this mod
before `customTypes`; both orders work.

## Changes

### 2.0.0 (breaking)

- The `global` mode was removed: a ship gets a bay only from an SMB rig. The settings `mode` and `volumeRatio` and
  the keys `EVEJS_SMB_MODE`, `EVEJS_SMB_VOLUME_RATIO` and `EVEJS_SOLO_SMB_RATIO_PERMILLE` are ignored with one log
  line.
- Ships stored in the bay of a ship without an SMB rig stay there and can be taken out; fit an SMB rig to store again.
- Start log: `SMB rigs: N rig types` instead of the volume ratio and the mode.

### 1.2.0 (breaking)

- The default `mode` is now `rig`: a ship gets a bay only with an SMB rig fitted. `global` (a bay on every ship) stays
  as an option: set `mode` to `global` in the launcher or `EVEJS_SMB_MODE=global` to keep the old behaviour.
- A ship without an SMB rig that still holds ships keeps a bay you can only empty (launch and board work, nothing new
  goes in), so no stored ship is locked after the switch.
- New name in the launcher: **SMB Rigs (Ship Maintenance Bay)**. The mod id, the folder and the `EVEJS_SMB_*` keys
  stay the same, so launcher updates and settings carry over; the older `EVEJS_SOLO_SMB_*` keys are still read.
- One log line after the world start when rig mode finds no SMB rig type (Custom Types pack `hangar-fleet-rigs` off).
- The client data tool takes the default `mode` from this mod's manifest when no setting names it.

### 1.1.1

- The client data step names the launcher package **Custom Types client data** first; `ApplyClientData.bat` stays
  for Docker and manual setups (manifest texts, start log, README).

### 1.1.0

- Turned on in the launcher now means on: `enabled` defaults to `true`. With `"enabled": "auto"` the client overlay
  follows: on when this mod is turned on in the launcher, unless `enabled` is set to `false`. To keep the old
  behaviour set `enabled` to off in the mod settings (or `EVEJS_SMB_ENABLED=0`).

## Tests

Source repository only: the release zip has no `test/` folder or `RunTests.bat`.

`node mods/smbForEveryShip/test/run.js` (or `RunTests.bat`), less than 2 s, no EveJS required. SM5 and the rig
vendor fact read the EveJS source as text and are skipped without `server/src`.

## License

AGPL-3.0-only (see `LICENSE`). Based on SoloProgressionBalance 0.4.1 by Delta007a, modified 2026-11-30. Sources:
`CREDITS.md`.
