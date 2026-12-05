# SMB for Every Ship

An EveJS loader mod. Every ship (category 6) gets a Ship Maintenance Bay, so it can store and carry other ships.
Off by default.

## Formula

```text
bay = max(type bay, floor(hull volume x volumeRatio))
```

- `hull volume` is the assembled volume of the ship type (`volume` in the type data), not its mass.
- `volumeRatio` is a fraction: `0.75` = three quarters of the hull volume. It must be from `0.001` to `10` with at most
  3 decimals. Inside, the mod keeps the ratio as an integer per mille (`0.75` -> `750`) and computes
  `floor(volume x 750 / 1000)`, so the result has no floating-point rounding error.
- A ship whose type data already has a bigger bay keeps it (Orca, carriers, titans).
- `maxCapacityM3` (> 0) limits the extended bay. The limit never cuts a bay that the type data already has.
- Excluded groups (default `29`, capsule) keep the bay of their type data.

| Ship | Hull volume (m3) | Type bay (m3) | Bay with 0.75 (m3) |
|---|---|---|---|
| Myrmidon | 270 000 | none | 202 500 |
| Orca | 10 250 000 | 400 000 | 7 687 500 |
| Capsule | 1 000 | none | none (group 29) |

## Settings

| Key (`settings.json`, panel) | Environment | Default |
|---|---|---|
| `enabled` | `EVEJS_SMB_ENABLED` | `false` |
| `volumeRatio` | `EVEJS_SMB_VOLUME_RATIO` | `0.75` |
| `excludedGroupIds` | `EVEJS_SMB_EXCLUDED_GROUP_IDS` | `29` (comma-separated; an array in `settings.json`) |
| `maxCapacityM3` | `EVEJS_SMB_MAX_CAPACITY_M3` | `0` (no limit) |
| `fittingService` | `EVEJS_SMB_FITTING_SERVICE` | `false` |
| `verbose` | `EVEJS_SMB_VERBOSE` | `false` |
| `mode` | `EVEJS_SMB_MODE` | `global` (`global` or `rig`) |
| `rigRatios` | `EVEJS_SMB_RIG_RATIOS` | the 12 SMB rigs below (`typeID:ratio,...`; an object in `settings.json` is also accepted) |

Layers (the higher wins): defaults, `settings.json`, `.env` next to the mod, the process environment, the in-game
settings panel of Living New Eden (`<EVEJS_DATA_ROOT>/mods/smbForEveryShip/settings.override.json`).

An invalid value installs nothing: the server keeps the vanilla bays and the log has one line with the reason, for
example `[smbForEveryShip] invalid configuration, SMB not installed: volumeRatio must be a number from 0.001 to 10 ...`.

Start log: `[smbForEveryShip] v1.0.0 active — volume ratio 0.75, excluded groups 29, max 0, fitting service off`.

### Older keys

Earlier this feature was a local change of SoloProgressionBalance. When a new key is empty, the mod reads the older
key and logs `legacy env keys used: ...; rename to EVEJS_SMB_*`:

| Older key | New key |
|---|---|
| `EVEJS_SOLO_SMB_FOR_EVERY_SHIP` | `EVEJS_SMB_ENABLED` |
| `EVEJS_SOLO_SMB_RATIO_PERMILLE` (integer 1..10000) | `EVEJS_SMB_VOLUME_RATIO` (value / 1000, `750` -> `0.75`) |
| `EVEJS_SOLO_SMB_EXCLUDED_GROUP_IDS` | `EVEJS_SMB_EXCLUDED_GROUP_IDS` |
| `EVEJS_SOLO_SMB_MAX_CAPACITY_M3` | `EVEJS_SMB_MAX_CAPACITY_M3` |
| `EVEJS_SOLO_SMB_FITTING_SERVICE` | `EVEJS_SMB_FITTING_SERVICE` |

Settings of the old SoloProgressionBalance panel are not copied. Set them again for this mod.

## Rig mode

With `mode` = `rig` a ship gets the extended bay only when an SMB rig is fitted. The best fitted SMB rig gives the
ratio: bay = max(type bay, floor(hull volume x ratio)). The excluded groups and `maxCapacityM3` apply as in global
mode; `volumeRatio` is not used. Ships without an SMB rig keep the bay of their type data.

| Size | T1 | T2 | Elite |
|---|---|---|---|
| Small | 341650: 0.5 | 341651: 0.75 | 341652: 1 |
| Medium | 341653: 0.6 | 341654: 0.9 | 341655: 1.2 |
| Large | 341656: 0.75 | 341657: 1.1 | 341658: 1.5 |
| Capital | 341659: 0.4 | 341660: 0.6 | 341661: 0.8 |

The rig types come from `mods/customTypes` (pack `hangar-fleet-rigs.json`); turn the pack on there and apply the
client data. The server refuses to destroy an SMB rig when the bay would be left smaller than the ships in it. A
strategic cruiser can move a rig off to a hangar; the same refusal applies to that move. Start log: `... fitting
service off, mode rig (12 SMB rig types)`.

Rig mode does not use `fittingService`. Only the five maintenance bay operations see the rig bay, so a ship with an
SMB rig does not become an in-space refit provider, also with `fittingService` on.

If EveJS changed and a rig seam is missing, the mod logs one line `[smbForEveryShip] rig mode off: <reason>; vanilla
SMB` and every ship keeps the bay of its type data. A bad `rigRatios` or `mode` value installs nothing (see above).
If only the strategic cruiser check is missing, the mod logs one line `rig unfit guard off: ...` and keeps rig mode.

## In-space refit

EveJS makes every ship with a bay an in-space refit provider. With `fittingService` off (default) the mod keeps the
vanilla answer: only the ships whose type data has a bay (carriers, Orca and others) offer refit. If the mod cannot
install this check (EveJS changed), it turns the whole feature off and logs one line. With `fittingService` on, every
ship with a bay offers refit.

## Client

The client shows the bay from its static data. To see the bay in Show Info and in the inventory:

1. In `mods/customTypes/client/dogma-overlays.json` set `"enabled": true` and the same `volumeRatio` as the server.
2. Close the client and run `mods/customTypes/client/ApplyClientData.bat apply`.
3. Run the same command again after each change of `dogma-overlays.json`.

The tool warns when the client ratio is not the server ratio in the root `.env`.

## Before you turn it off

Empty the bays of ships whose type data has no bay. The stored ships stay in the database (flag 90), but the client
does not show them and you cannot board them in space. When you turn the mod on again, they come back.

## Other mods

- Older SoloProgressionBalance with its own SMB feature on: this mod stays inactive and logs
  `soloProgressionBalance already provides SMB for every ship; this mod stays inactive`. Do not turn on two SMB
  features at the same time.
- The Rorqual rule of EveJS (which ships it can store) still applies.
- With Ship Wing, any hull can carry its wing in the bay.

## Docker

Add `--require /app/mods/smbForEveryShip/loader.js` to both blocks of `docker/entrypoint.sh` and the `EVEJS_SMB_*`
keys to `compose.yaml` (`${EVEJS_SMB_ENABLED:-}` and so on). The order of `--require` does not matter.

## Tests

`node mods/smbForEveryShip/test/run.js` (or `RunTests.bat`), less than 2 s, no EveJS required. SM5 and the rig
vendor fact read the EveJS source as text and are skipped without `server/src`.

## License

AGPL-3.0-only (see `LICENSE`). Based on SoloProgressionBalance 0.4.1 by Delta007a, modified 2026-11-30. Contains a copy
of a function from EveJS (AGPL-3.0-only). Sources: `CREDITS.md`.
