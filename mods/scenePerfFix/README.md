# scenePerfFix

## For players

- **What you see:** nothing new in the game. Systems full of wrecks, containers and idle drones spend less time in the movement step.
- **Where:** server side only.
- **What to turn on:** only the mod in the launcher.

## Overview

An EveJS loader mod that speeds up crowded systems. It does not change gameplay.

## Problem (CPU profile, 2026-10-20)

In a system with 164 wrecks after salvaging, a scene tick took ~10 s (p95) and the server used 100% of one core:

- **61% of the time: the scene movement plan.** `scene/tick.js:2436` calls `advanceEntityForActiveSceneTick` for every object. Each call (`destinyMovementEngine.js:804`) checks and recomputes the movement plan of the whole scene (`nativeSubwarp.js`), so the cost grows as N², stationary wrecks included.
- **15% of the time: wreck type by name.** For every killed NPC, `wreckUtils.js:332` calls `itemTypeRegistry.resolveItemByName`. When the name does not match exactly, it computes the Levenshtein distance to every type, from scratch each time.

## What the mod does

1. **Stationary wrecks out of the movement plan.** On the first object of a tick the mod removes from the plan every wreck in the STOP state with zero speed. It does this with the EveJS function `markEntityMovementAdvancedForActiveTick`, the same one the tractor beam uses. A moving wreck (tractored, pushed) is computed normally.
2. **Cache of type lookups by name.** The same (name, options) returns the same result from the cache (entry limit in the config). On a miss, newer EveJS versions compute the spelling `suggestions` only when someone reads them. The cache keeps them lazy: storing or returning a cached miss never computes them, and a cached entry computes them at most once, on first read.
3. **Resting balls out of Destiny Evolve.** Wrecks, containers, corpses and idle drones that are exactly at rest (STOP, zero velocity in both slots, position equal to the previous one, no target, not a missile, no proximity fuse, nobody following or aiming at them) are left out of the three Evolve passes. For such a ball vanilla Evolve produces bit-identical values, so the result is the same; the tests compare N ticks of the real `evolve.js` with and without the step. The step checks the SHA-256 of `evolve.js` and `carbonIntegration.js` at hook time: after an EveJS update that changes either file it stays off and the probe shows `DRIFT`. A scene with a collision hook is passed through unchanged. Local bench (one Evolve per second): 500 resting wrecks and 20 ships 1.9 ms to 0.5 ms per tick, 2000 resting wrecks 8.4 ms to 2.4 ms.

It does not modify `server/**` files: a `Module._load` hook replaces the exports before `tick.js` and `wreckUtils.js` destructure them. After 60 s the log shows `probe: passed` or `DRIFT: …`. Every `statsLogMinutes` minutes it prints statistics. EveJS helper processes (chatEdge, redshiftEdge, walletAuthority, imageEdge, durableScheduler), which load nothing from `server/src/space/`, log neither the probe nor statistics.

## EveJS 261028.1 and newer

Upstream removed both hot paths itself. Movement is computed by Destiny Evolve (`space/destiny/simulation/evolve.js`) in a few O(N) passes per tick. `advanceEntityForActiveSceneTick` and `nativeSubwarp.js` are gone. `wreckUtils.js` looks up the wreck type with `{ exactOnly: true }` and has its own cache. Other callers still look up names without `exactOnly`, for example `wreckRadius.js` with `"<type> Wreckage"`, which misses for most wreck types. On a miss the registry returns `suggestions` as a lazy getter that scans the whole type catalogue when read; the callers read only `success` and `match`, so without the mod the scan never runs. Mod versions before 1.0.2 copied the result with a spread, which read the getter and ran that scan on every new miss; 1.0.2 copies the property without reading it. When `destinyMovementEngine` has neither of the two functions, the "stationary wrecks" part is inactive: the log then shows a "not needed" line for stationary wrecks and `probe: passed` with the stationary wrecks part marked inactive, not DRIFT. The registry already caches partial-name matches itself, so the name cache gains little on these versions. On these versions the main gain is the resting-balls step (point 3).

## Configuration

`settings.json` or environment variables (they win), see `.env.example`: `skipInertWrecks`, `inertKinds`, `inertSpeedEpsilon`, `skipRestingBalls` (`EVEJS_SCENEPERF_SKIP_RESTING`, default on), `cacheItemNameLookups`, `itemNameCacheMax`, `statsLogMinutes`. The release zip ships `settings.example.json`: `settings.json` is created when you save the mod in the launcher's Configure, or copy the example to `settings.json`.

## Tests

Source repository only: the release zip has no `test/` folder.

```
node mods/scenePerfFix/test/run.js
```
