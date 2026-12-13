# Dangerous NPC

An EveJS loader mod that gives NPC fleets PvP roles: damage ships focus one primary target, tackle holds a fleeing
target with a warp scrambler and a webifier, energy neutralizers drain targets that still have capacitor, and
logistics repairs only its own fleet.

## For players

- **What you see:** enemy fleets fight like a player fleet: damage ships shoot one target together, tackle ships stop your warp, others drain your capacitor or repair their own side.
- **Where:** in live faction battles and at guarded faction control towers of Living New Eden. Ordinary rats do not change.
- **What to turn on:** this mod and **Living New Eden** in the launcher, then the live battle roles in Living New Eden. Alone this mod changes nothing.
- **Check:** the server log has a line that starts with `[dangerNPC] loaded`.

## Status

The mod hooks the EveJS module loader, adds the role fits as `npcLoadouts` rows (`dangernpc_<fitId>`) and runs a fleet
driver every `driver.intervalMs`. Only fleets that another mod registers are driven; without such a mod the game behaves
as without this one. The server log shows `[dangerNPC] loaded v<version> (api v1, driver every <ms> ms)`.

A fit whose type is missing from the server data, or whose module lacks the effect of its family, is skipped with a
`fit <fitId> invalid` warning. A server change that removes a hooked symbol turns off only the part that needs it
(`seam <name> drift` warning, `seamDrift` in `stats()`); the server still starts.

## Settings

Launcher fields: `enabled`, the four role switches (`roles.focusFire`, `roles.tackle`, `roles.neut`,
`roles.logistics`) and `fits.dpsEnabled`. Every other key is set in `settings.json` or in the environment; see
`.env.example` for names, defaults and ranges. Layers: defaults < `settings.json` < mod `.env` < environment.
Unknown keys and values outside the range are logged as warnings; out-of-range values are clamped.

## For mod authors: API v1

Read the API from `globalThis[Symbol.for("evejs.dangerNPC.api")]` and check `apiVersion === 1`. It is published by the
preload, also when the mod is turned off (then `status().enabled` is `false` and `registerFleet` returns
`{ ok: false, reason: "DISABLED" }`). Methods never throw; refusals are `{ ok: false, reason }`.

- `status()`: `enabled`, `driver` (`running`/`stopped`), `seams` (`pending`/`ok`/`drift`), `seamStates`,
  `loadoutsInjected`.
- `stats()`: registry counters plus `driverPasses`, `ordersIssued`, `ordersFailed`, `ordersRenewed`, `repsStarted`,
  `repsStopped`, `repsDeactivated`, `sceneMissing`, `fleetsEmpty`, `fleetsExpired`, `driverErrors`, `fitInvalid`,
  `fitUnavailable`, `loadoutRows`, `seamDrift`.
- `fitFor({ role, sizeClass, race?, tank? })`, `profileRowOf(fitId, identity)`, `loadoutIdOf(fitId)`: spawn the ship
  with your own `npcProfiles` row that points at the `dangernpc_<fitId>` loadout. Only fits whose loadout row was
  injected are handed out: a rejected fit gives `FIT_INVALID`, and without injected rows (mod off, worker thread, seam
  drift) the answer is `LOADOUTS_UNAVAILABLE`.
- `registerFleet({ key, client, systemId, members: [{ entityId, role, fitId?, hold? }], enemyIds })`,
  `updateFleet(key, patch)`, `releaseFleet(key)`, `roleOf(entityId)`. Roles: `dps`, `logistics`, `tackle`, `neut`.
  A member with `hold: true` (API minor version 1) gets no `attack` or `follow` orders from the driver, so the calling
  mod can steer it; a held logistics member still runs its repair modules on the fleet.
  Register a fleet after its ships are spawned: a member that is not in the scene counts as dead, and a fleet without a
  living member is released in the next pass. `registerFleet` returns `DRIVER_UNAVAILABLE` when a seam the driver needs
  has drifted.
- `fleetStrength(members)`.

The driver orders `attack` and `follow` through the EveJS NPC service and issues them again when the NPC controller
dropped or replaced them (`ordersRenewed`). It runs the remote repair modules of logistics members itself: the EveJS NPC
brain does not see them while the driver can run, and they only ever target a living ship of the same fleet. Other
readers of `getNpcAssistanceModules` (other mods, killmail scoring) still see the full module list. A fleet whose members
are all dead is released automatically; `releaseFleet` switches off running repair modules first. Fleets in a system
without a loaded scene are skipped (`sceneMissing`) and released after `driver.sceneMissingExpireMs` (`fleetsExpired`).

## Tests

```text
node mods/dangerNPC/test/run.js [--only <fragment>[,<fragment>]]
```

## License

AGPL-3.0, like every mod of the EVEjsMods repository (see `LICENSE` and `NOTICE.md` in the repository root).
Sources and patterns: `CREDITS.md`.
