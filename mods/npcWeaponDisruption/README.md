# NPC Weapon Disruption Fix

An EveJS loader mod. Guidance disruptors work on the hull missiles of ordinary NPCs, and NPC weapons check their range
with active tracking and guidance disruption.

## For players

- **What you see:** your guidance and tracking disruptors work on rats: their missiles fly shorter and hit weaker, and a disrupted rat stops firing when you are out of its reduced range.
- **Where:** in every fight with NPCs.
- **What to turn on:** only the mod in the launcher.

## What it fixes

- **Hull missiles of NPCs.** Most rats fire missiles from their hull (`missileLaunchingForEntity`), not from fitted
  launchers. EveJS builds that missile from static type attributes only, so a guidance disruptor on the rat changed
  nothing. With the mod, missile velocity, flight time, explosion velocity and explosion radius use the same disruptor
  entries and the same Dogma arithmetic (stacking penalties included) as fitted launchers. Range follows velocity and
  flight time.
- **Range check of NPC weapons.** The NPC brain decides whether a fitted weapon is in range from its undisrupted
  optimal and falloff (turrets) or missile range. With the mod, that range includes active tracking and guidance
  disruption, so a disrupted NPC stops firing from outside its shortened range.

Without a disruptor on the NPC the game behaves exactly as without the mod. NPC movement is unchanged: an NPC on a long
orbit stops firing instead of closing in.

The mod does not change `server/**` files. A `Module._load` hook gives the NPC brain (`npcBehaviorLoop`) its own view of
the `npcEquipment` exports with the two functions wrapped. Every other module gets the EveJS exports. Another mod's view
of the same exports (for example Dangerous NPC) keeps working in either load order.

## Settings

| Setting | Env | Default | Meaning |
|---|---|---|---|
| `enabled` | `EVEJS_NPCWD_ENABLED` | on | Whole mod on/off. Off = no hook. |
| `entityMissiles` | `EVEJS_NPCWD_ENTITY_MISSILES` | on | Guidance disruptors change NPC hull missiles. |
| `rangeGate` | `EVEJS_NPCWD_RANGE_GATE` | on | NPC weapon range includes tracking and guidance disruption. |
| `statsLogMinutes` | `EVEJS_NPCWD_STATS_MINUTES` | 10 | Minutes between statistics lines (0 = never). |

Layers, lowest first: defaults, `settings.json` (launcher), the process environment, the in-game settings override. See
`.env.example`. A change takes effect when the game server restarts.

## Log

- `[npcWeaponDisruption] v<version> loaded (missiles=on, rangeGate=on)` at start, or `v<version> disabled`.
- `equipment view served to npcBehaviorLoop (...)` when the NPC brain loads.
- After 60 s: `probe: passed`, or `DRIFT: missing <module.symbol> - adjustments pass through`.
- `DRIFT: npcBehaviorLoop was loaded before the hook - fix inactive` when another preload loaded the NPC brain first.
- Every `statsLogMinutes`, only when the counters changed: `missiles=<n> ranges=<builds>/<cache hits> depsMissing=<n>
  errors=<n>`.

## Limits

- Capital NPC doctrine keeps its own range estimate, which does not include disruption.
- Bounty, wreck loot and NPC profiles read the undisrupted missile, so a disruptor never changes rewards.

## Tests

`node mods/npcWeaponDisruption/test/run.js` (or `RunTests.bat`), optionally `--only hook`.

## License

AGPL-3.0, like every mod of the EVEjsMods repository (see `LICENSE` and `NOTICE.md` in the repository root).
Sources and patterns: `CREDITS.md`.
