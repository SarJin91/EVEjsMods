# POS Anywhere

An EveJS loader mod: a control tower (POS) anchors where it was dropped. It no longer has to sit within anchor range
of a moon, and two towers may stand at the same moon.

## For players

- **What you see:** your control tower anchors where you drop it, also away from a moon, and two towers can stand at one moon.
- **Where:** in every system where EveJS lets you anchor a tower. Force fields of two towers must not overlap.
- **What to turn on:** only the mod in the launcher. A tower without a moon cannot mine the moon.

## What it does

- A tower dropped away from moons, too far from a moon, or at a moon already held by another tower anchors at the drop
  point with no moon.
- A tower dropped at a free moon keeps that moon (moon mining works as in EveJS). It stays at the drop point unless
  `snapToMoon` is on.
- A moon "held" only by a tower without a stored moon (a tower anchored away from moons that EveJS still counts as
  sitting at its nearest moon) is given to the new tower. When the system item list cannot be read, the moon is not
  given away and the new tower anchors with no moon.
- The force fields of two anchored or anchoring towers may not overlap: the distance between them must be at least the
  sum of both shield radii plus `minFieldGapMeters`. Otherwise anchoring is refused with
  `STARBASE_MODULE_TOO_CLOSE_TO_STRUCTURE`.
- Security, sovereignty, charter and corporation rules stay as in EveJS.

The server log shows `[posAnywhere] v<version> active - wrapped starbaseAnchoringPolicy.validateControlTowerPlacement
(probe ok)` when the first control tower code loads.

## Settings

| Setting | Env | Default | Meaning |
|---|---|---|---|
| `enabled` | `EVEJS_POSANYWHERE_ENABLED` | on | Whole mod on/off. |
| `snapToMoon` | `EVEJS_POSANYWHERE_SNAP_TO_MOON` | off | A tower with a free moon moves to the EveJS anchor point at that moon. |
| `allowFieldOverlap` | `EVEJS_POSANYWHERE_ALLOW_FIELD_OVERLAP` | off | Skip the force field spacing check. |
| `minFieldGapMeters` | `EVEJS_POSANYWHERE_MIN_FIELD_GAP_M` | 0 | Extra gap between force fields, 0 to 1000000 m. |

Layers, lowest first: defaults, `settings.json` (launcher), the mod `.env` file, the process environment. See
`.env.example`. An invalid value is logged and the mod installs nothing.

## Limits

- A tower without a moon cannot mine the moon: moon harvesters are refused by EveJS. The moon window shows the nearest
  moon of the system for information only.
- With the mod off, towers anchored away from moons stay anchored, and EveJS may count them as holding their nearest
  moon, so a new tower at that moon gets the EveJS "moon occupied" refusal.
- When the EveJS control tower code changes so that the mod cannot recognise it, the mod stays idle and logs one
  `DRIFT` line; anchoring then follows the EveJS rules.

## Tests

`node mods/posAnywhere/test/run.js` (or `RunTests.bat`), optionally `--only P4`.

## License

AGPL-3.0, like every mod of the EVEjsMods repository (see `LICENSE` and `NOTICE.md` in the repository root).
Sources and patterns: `CREDITS.md`.
