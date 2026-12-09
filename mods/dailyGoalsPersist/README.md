# Daily Goals Persist (EveJS loader mod)

## For players

- **What you see:** nothing new. On EveJS 261130.2 and newer the game already keeps your daily goal progress across a server restart, and this mod stays idle.
- **Where:** daily goals and the Monthly Reward Track, only on older EveJS builds.
- **What to turn on:** only the mod in the launcher. You can also leave it off on EveJS 261130.2 and newer.

## Overview

**Not needed on EveJS 261130.2 and newer.** From 261130.2 EveJS forces its own
`dailyGoals` root writes (`writeRoot` passes `{ force: true }`), so daily goal
progress survives a restart without this mod. The mod is kept as a safety net
for older builds. On startup it reads `dailyGoalsState.js`; when `writeRoot`
already forces its write, the persistence wrap stays idle and the log says so:

```text
[dailyGoalsPersist] v1.0.3 active - EveJS already writes daily goals to disk, persistence wrap idle, redeem 404 log on (1 line/key per 60000 ms, max 20)
```

The 404 diagnostics line (S2 below) still works on every version. With
`EVEJS_DAILY_GOALS_PERSIST_REDEEM_LOG=0` on a build that saves daily goals
itself, the mod installs nothing and logs that it is idle.

On older builds (0.12.9 to 261126.2) daily goal progress, claimed (`redeemed`)
goals, pending reward settlements and the Monthly Reward Track survive a
server restart only with this mod. Without it those builds write the
`dailyGoals` table to disk only once (the first write on an empty table);
everything after that lives only in memory.

## Why older builds lose the state

- `gameStore.read("dailyGoals", "/")` returns the cache object itself
  (`server/src/gameStore/index.js`, `read`).
- `dailyGoalsState` mutates that object in place and writes it back with
  `database.write(TABLE_NAME, "/", { ...root, version })`
  (`services/dailyGoals/dailyGoalsState.js`, `readRoot` / `writeRoot`).
- `gameStore.write` compares the cache with the new value; they are deep-equal
  (same nested objects), so it returns early without marking the table dirty
  or scheduling a flush. Only `options.force === true` skips that check.

## What it does

1. **Persistence (S1, older builds only).** Wraps the `write` export of `gameStore`: a root write
   (`"/"`) of the `dailyGoals` table gets `force: true`. That is the vanilla
   "value changed" branch: the table is marked dirty and flushed (2 s debounce,
   or at once where `dailyGoalsState` already calls `flushTableSync`). Every
   other table, row-path writes, transient writes and writes that already
   force are passed through untouched; the caller's options object is never
   modified.
2. **404 diagnostics (S2).** When the web gateway answers a daily-goal
   `RedeemRequest` with 404 (`redeemGoal` failed, then `claimMonthlyMilestone`
   failed), one line is logged:

   ```text
   [dailyGoalsPersist] redeem 404 char=140000005 uuid=<goal uuid> daily=GOAL_NOT_FOUND monthly=NOT_EARNED
   ```

   Rate-limited: one line per character + UUID + codes per interval, a global
   cap per interval, repeats shown as `(+N suppressed)`.

No game code is required at preload. A `Module._load` hook wraps the exports
when `gameStore/index.js` and `dailyGoalsState.js` load. A text probe of the
three vendor files runs first (two when EveJS saves daily goals itself:
`gameStore` is then not wrapped); if a seam changed (DRIFT) or an export is
missing at load, the mod logs `DRIFT ...` and stays inert: vanilla EveJS.

## Cost

A forced root write costs what a real change costs in vanilla: the next flush
re-serializes the `dailyGoals` rows and writes only rows that differ from the
last flushed copy. `dailyGoalsState` writes only after an actual change (goal
progress from a kill, mining cycle, jump, scan, salvage, LP or job install; a
redeem; a daily or monthly rollover), and the 2 s debounce coalesces bursts.
No extra throttle: skipping a forced write would lose that change again.

## Settings

Environment variables (a value saved in the launcher's mod settings panel,
`settings.override.json` in the data folder, wins over a real variable, which
wins over `mods/dailyGoalsPersist/.env`; see
`.env.example` for every key, default and range):

| Variable | Default | Meaning |
|---|---|---|
| `EVEJS_DAILY_GOALS_PERSIST` | `1` | whole mod on/off |
| `EVEJS_DAILY_GOALS_PERSIST_REDEEM_LOG` | `1` | 404 log line on/off |
| `EVEJS_DAILY_GOALS_PERSIST_LOG_INTERVAL_MS` | `60000` | per-key interval |
| `EVEJS_DAILY_GOALS_PERSIST_LOG_MAX_PER_INTERVAL` | `20` | global lines per interval |
| `EVEJS_DAILY_GOALS_PERSIST_LOG_MAX_KEYS` | `256` | remembered keys |

## Install

Docker: `docker/entrypoint.sh` preloads
`--require /app/mods/dailyGoalsPersist/loader.js` in both server blocks.
Native launcher: activate as a loader mod (`loader_rename`).

## Tests

Source repository only: the release zip has no `test/` folder or `RunTests.bat`.

`node mods/dailyGoalsPersist/test/run.js` (or `RunTests.bat`). No server needed;
T1 checks the seam tokens and T10 the native persistence probe against the real
`server/src` files.

## Not covered

- The "phantom" Claim button (404 on a goal UUID from a previous period or an
  unearned milestone) is not fixed here; the S2 log line is there to tell the
  two cases apart first.
- Other vendor services with the same read-mutate-write pattern
  (`corpGoalsState`, `missionRewardSettlementState`) are not touched.
