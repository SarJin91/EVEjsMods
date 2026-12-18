# hotPathPerf

## For players

- **What you see:** nothing new in the game. The server stalls less, mostly in busy systems and with Living New Eden fleets and sites.
- **Where:** server side only.
- **What to turn on:** only the mod in the launcher. The tested fixes come on by themselves (**Preset** is **Recommended** by default); every other switch is under **Show advanced settings**.

## Overview

EveJS loader mod (tested on 261115.2 and 261108.1). Two kinds of features:

- **Diagnostics without behaviour changes:** wall-clock timing of selected server calls that `[PacketPerf]` does not see, or sees without detail.
- **Optional hot-path fixes:** each one behind its own flag, most off by default. Every fix wraps a vendor function, checks the vendor code it depends on (probe and/or SHA-1 fingerprint) and, on any mismatch or error, disables itself for the rest of the process and falls back to unchanged vendor behaviour.

Fixes that are **on by default**: the eight fixes of the Recommended preset (see below), location pre-warm, scheduler queue limit, scheduler overdue job gate, startup stall watch, owned sov hub echo mask, cyno jammer broadcast filter. Everything else is off by default.

## Recommended preset

One launcher setting, `preset` (`HOTPATH_PRESET`), at the top of the form: `recommended` (default) or `none`. `recommended` turns on the eight fixes the reference server runs: `dungeonIndex`, `careerAbyssalRead`, `careerCombatItemsRead`, `templateReadOnlyView`, `rockRemainderCoalesce`, `structuresSystemFilter`, `dronePersistCoalesce`, `tickStructuresThrottle`. `none` turns the whole set off. Layers: defaults < preset < `settings.json` < environment < in-game override. A value you set yourself always wins over the preset, also an explicit `false`. The launcher form shows the Recommended values in the group **Recommended patches**: to turn off one fix, switch it off and save (or set its variable to `0`). The preset cannot be changed in game; a change works after a server restart. At start the log shows one line, for example `[hotPathPerf] preset recommended (default): 8 of 8 settings applied` or `[hotPathPerf] preset recommended (settings.json): 7 of 8 settings applied; set by the player: dungeonIndex (environment)`. An unknown value prints a `WARN preset ... - ignored` line and keeps the next lower layer (in the end `recommended`).

Launcher form: on top only `preset` and `enabled`; the rest is under **Show advanced settings** in the groups **Recommended patches**, **Startup and scheduler**, **Startup diagnostics**, **Off by default (trial or memory cost)** and **Logging**.

Docker: `compose.yaml` passes `HOTPATH_PRESET: ${HOTPATH_PRESET:-none}`, so a server started from compose keeps `none` unless the root `.env` sets `HOTPATH_PRESET`. Use it together with the livingNewEden `recommended` preset: its sites and live fleets load the paths these fixes relieve.

Common conventions used below:

- **Disabled for the rest of the process:** one line `[hotPathPerf] WARN <fix> disabled: <reason> (...)`, then the vendor path. Usual reasons: `order` (another mod wrapped the same function first), `drift` (probe or fingerprint mismatch), `parity` (parity check found a difference), `error` (exception in the mod's own code), `limit`, `obsolete` (EveJS already fixed it, see the EveJS version notes).
- **Parity check:** an optional `...ParityCheck` key that also computes the vendor result on every served call and compares. It costs as much as the vendor path; use it for measurement runs only.
- **Stats lines** are printed every `statsLogMinutes` minutes; the counters cover the last window and are reset after printing.

## Measurements

| Log name | Where in EveJS | Context of the `slow` line |
|---|---|---|
| `dungeonUniverseRuntime.getUniversePersistentLifecycleBoundary` | export, called from `globalSiteSchedulerRuntime.js` | `call=<n>` (number within the process), `boundaryAtMs` |
| `DungeonInstanceCacheMgrService.Handle_*` (15) | prototype methods, `dungeonInstanceCacheMgrService.js` | method name |
| `dungeonRuntime.listInstancesByLifecycle` | export, `dungeonRuntime.js` | no line; stats per `lifecycleState` only, with `maxLength` (result size) |
| `SpaceRuntime.collectEmptySolarSystems` | `SpaceRuntime.prototype` (`spaceRuntime/sceneDisposal.js`) | `scenesBefore`, `collected/retained/attempted` |
| `SpaceRuntime.prepareUniverseSitesForPlayerEntry` | `SpaceRuntime.prototype` (`spaceRuntime/universeSites.js`) | `system`, `prepared`, `reason` |
| `SpaceRuntime.ensureScene` | `SpaceRuntime.prototype` (`spaceRuntime/sceneRegistry.js`) | `system`, `new=true/false` (scene built from scratch), `scenes` |
| `ConfigService.Handle_GetMultiLocationsEx` | prototype method, `configService.js` | `call=<n>` (number within the process), `ids=<ID count>` |

`[hotPathPerf] slow <name> <ms>ms <context>` is printed when a call took at least `slowCallMs`. Every `statsLogMinutes` minutes: `[hotPathPerf] stats <name> n=... sumMs=... maxMs=...`.

The wrappers are transparent: same `this`, arguments, result and exception. A measurement error never reaches the server (counted as `errors` in the stats).

`wormholeRuntime.runLifecycleMaintenanceSlice` is not measured: it is only called locally from the scheduler pump, not through the export. The vendor logs `[Wormholes] Lifecycle slice exceeded hard budget` (>= 25 ms) itself.

## Load order with other mods

`moonOreAnomalies` puts a presentation overlay on `listInstancesByLifecycle` when it first loads `dungeonRuntime`. Put `hotPathPerf` right after `scenePerfFix` and **before** `moonOreAnomalies` in the `--require` list, so the measurement sits under the overlay. The reverse order also works (the measurement then includes the overlay), but the active location index then disables itself with `order`.

`moonOreAnomalies` compiles `dungeonUniverseRuntime.js` itself (`kind: "transform"`) and does not pass that load down the `Module._load` chain. While any point is still waiting to be wrapped, the hook checks `Module._cache` for the known target file names on every require (a few map lookups), so `getUniversePersistentLifecycleBoundary` is wrapped on the next require after the module loads, still during boot, not only by the probe after 60 s.

## Active location index

Flag `dungeonIndex`, **on by default (Recommended preset)**. With `false` the mod wraps only the measurement points.

With `true`: the vendor `listInstancesByLifecycle(state)` returns a JSON clone of every active location in the universe, and the cache mgr (Agency/scanner) and the scheduler boundary call it 3 times per rebuild. The mod keeps an index `instanceID -> summary` (fields and order as the vendor `buildInstanceSummary`, object shallow-frozen, nested objects shared with the vendor cache as in the vendor). Inside the allow-listed scope, i.e. during a synchronous `DungeonInstanceCacheMgrService.Handle_*` or `getUniversePersistentLifecycleBoundary` call:

- `listInstancesByLifecycle("seeded"|"active"|"paused")` without a second argument returns the array from the index (ascending `instanceID`, as the vendor),
- `listUniversePersistentTerminalInstances()` without an argument returns the terminal universe-persistent locations from the index.

Every other call (out of scope, with options, `full: true`, another state) goes to the vendor unchanged.

The index does not listen to emits (the vendor also changes instances without emitting). On every in-scope call it compares the identity of `dungeonRuntimeState.loadState()` (O(1)); after a state change it compares record pointers (O(N)) and rebuilds only the changed summaries, without clones.

Disable reasons: `order` (the reader was already wrapped by another mod, e.g. `moonOreAnomalies` loaded first; the game works, without the speed-up), `parity`, `limit` (the index would reach `dungeonIndexMaxEntries`), `error`, `drift` (the probe found no `dungeonRuntimeState` or active reader).

Stats: `[hotPathPerf] stats dungeonIndex state=<ready|waiting|disabled:<reason>> entries=seeded:...,active:...,paused:...,terminal:... served=... fallback=<reason:n,...> refreshes=... refreshMaxMs=... changedMax=... firstBuildMs=... parityChecks=...`.

| Key | Env | Default | Meaning |
|---|---|---|---|
| `dungeonIndex` | `HOTPATH_DUNGEON_INDEX` | `false` | enables the index |
| `dungeonIndexParityCheck` | `HOTPATH_DUNGEON_INDEX_PARITY` | `false` | parity check |
| `dungeonIndexMaxEntries` | `HOTPATH_DUNGEON_INDEX_MAX_ENTRIES` | `100000` | entry limit (active + terminal), about 0.4 KB per entry |

The launcher shows only the `dungeonIndex` flag; set the others through env or `settings.json`. The release zip ships `settings.example.json`: `settings.json` is created when you save the mod in the launcher's Configure, or copy the example to `settings.json`.

## Scene retention

Flag `sceneRetention`, **off by default**. With `false` nothing extra is wrapped.

Problem: after docking, the system scene is empty and the vendor collects it after 60 s. Undocking after a longer stay rebuilds the scene from scratch (`Live scene bootstrap` 250-1543 ms, `ship.MachoBindObject` up to 1599 ms).

With `true` the mod wraps `SpaceRuntime.prototype.collectEmptySolarSystems` (sweep every 5 s). For the duration of one call it adds the pinned systems to the vendor `config.alwaysOnSolarSystemIDs` and restores the original value (the same array) in `finally`, also when the sweep throws. The vendor records the real time a scene became empty for always-on systems too, so once unpinned, a scene empty for more than 60 s goes away on the next sweep. The mod writes nothing to scenes or to the config on disk.

Rules (recomputed on every sweep):

- **Docked** (`sceneRetentionPinDocked`, default true): the system of every session docked in a station or structure (`stationid`/`structureid` > 0, system from `solarsystemid2`). The pin lasts at most `sceneRetentionPinDockedMaxMinutes` (120, 0 = no limit) from the first sweep that saw the character docked.
- **Recently visited** (`sceneRetentionPinRecent`, default false): systems where the character was in space in the last `sceneRetentionRecentMinutes` (10), excluding the current one, at most `sceneRetentionMaxPinnedPerCharacter` (4) per character.
- Only already-loaded scenes outside the base always-on list are pinned (base always-on systems do not count toward the limit). Logging in while docked does not load the scene, so the first undock still pays the bootstrap; later ones do not.
- Limit `sceneRetentionMaxPinnedTotal` (16): docked first, shortest docked time first (AFK pilots lose their slot first), then recently visited. The rest follows normal vendor rules (`cappedMax`).
- Memory guard `sceneRetentionRssCeilingMb` (0 = off): process RSS above the ceiling means the sweep pins nothing (`rssSkips`).

Cost: each pinned scene goes through the 100 ms tick; an empty scene usually sleeps. Watch `tickDurationMs` p95 and RSS when enabling it.

**Effect on Living New Eden:** a live fight in the system of a docked player no longer ends with scene GC after 60 s. It continues while the NPCs live or until the player logs out or changes system. New live fights still require a player in space. If that is undesirable: `sceneRetention=false`.

Disable reasons: `error` (exception in the retention code, e.g. `getSessions` threw, or while wrapping), `drift` (the probe did not find the sweep wrapper, `sessionRegistry` or the vendor config, or the runtime has no `isSolarSystemSceneLoaded`).

Stats: `[hotPathPerf] stats sceneRetention state=<on|waiting|disabled:<reason>> sweeps=... sweepsWithPins=... pinnedMax=... pinnedNow=... dockedMax=... recentMax=... cappedMax=... released=... rssSkips=... computeMaxMs=... errors=...` (`released` = systems unpinned since the previous sweep).

| Key | Env | Default |
|---|---|---|
| `sceneRetention` | `HOTPATH_SCENE_RETENTION` | `false` |
| `sceneRetentionPinDocked` | `HOTPATH_SCENE_RETENTION_PIN_DOCKED` | `true` |
| `sceneRetentionPinDockedMaxMinutes` | `HOTPATH_SCENE_RETENTION_DOCKED_MAX_MINUTES` | `120` |
| `sceneRetentionPinRecent` | `HOTPATH_SCENE_RETENTION_PIN_RECENT` | `false` |
| `sceneRetentionRecentMinutes` | `HOTPATH_SCENE_RETENTION_RECENT_MINUTES` | `10` |
| `sceneRetentionMaxPinnedPerCharacter` | `HOTPATH_SCENE_RETENTION_MAX_PER_CHARACTER` | `4` |
| `sceneRetentionMaxPinnedTotal` | `HOTPATH_SCENE_RETENTION_MAX_TOTAL` | `16` |
| `sceneRetentionRssCeilingMb` | `HOTPATH_SCENE_RETENTION_RSS_CEILING_MB` | `0` |

The launcher shows only the `sceneRetention` flag. Retention does not depend on `scenePerfFix`.

## Location pre-warm

Flag `prewarmLocations` (`HOTPATH_PREWARM_LOCATIONS`), **on by default**. The first `config.GetMultiLocationsEx` in a process builds the map of all static locations (`configService.js` `getStaticLocationRowsById`, memoised for the process) and can block the game thread for 1-3 s. The mod wraps `SpaceRuntime.prototype.preloadStartupSolarSystems` (called once in `network/tcp/index.js` before `server.listen`) and after the original calls the raw `ConfigService.prototype.Handle_GetMultiLocationsEx([[]], null)` once, discarding the result. The cost moves to server start, before players can connect.

- Log: `[hotPathPerf] prewarm locations took <ms>ms`. Failure: `[hotPathPerf] WARN prewarm locations failed after <ms>ms: <msg>` or `... skipped: CONFIG_SERVICE_NOT_LOADED`. Startup continues.
- The pre-warm calls the original below the measurement, so the `call=<n>` counter of `ConfigService.Handle_GetMultiLocationsEx` counts client calls only.
- The probe expects `SpaceRuntime.preloadStartupSolarSystems#prewarm` and `ConfigService#prewarmDeps`; if missing: `DRIFT`, no pre-warm, the game works as without the mod.
- If slow `call>1` lines still appear with `true`, the first call is not the only slow one; you can turn the flag off.

## Anomaly list pre-warm

Flag `prewarmAnomalyLists` (`HOTPATH_PREWARM_ANOMALY_LISTS`), **on by default**. The first Agency or scanner site list in a process (`DungeonInstanceCacheMgrService.Handle_Get*Instances`) builds the vendor buckets for every active shared anomaly in the universe. Each summary is hydrated with `dungeonAuthority.getTemplateByIDReadOnly`, and the first read of a template makes a deep clone and a deep freeze of the whole template (`dungeonAuthority.js` `readOnlyView`, kept per template record for the process). With many distinct site templates the first call can block the game thread for about 1 s. Later rebuilds (after the vendor cache is invalidated by a site change) reuse the views.

- The mod wraps `SpaceRuntime.prototype.preloadStartupSolarSystems` and after the original calls `Handle_GetCombatAnomalyInstances` once, below the measurement and inside the index and template scopes. Then it calls the vendor `_testing.invalidateCache` and builds the lists again, to log the cost of a normal rebuild. Results are discarded; the vendor cache stays valid.
- Log: `[hotPathPerf] prewarm anomalyLists cold=<ms>ms warm=<ms>ms` (`warm=-` when the vendor has no `_testing.invalidateCache`). Failure: `[hotPathPerf] WARN prewarm anomalyLists failed after <ms>ms: <msg>` or `... skipped: CACHE_MGR_NOT_LOADED`. Startup continues.
- The probe expects `SpaceRuntime.preloadStartupSolarSystems#anomalyPrewarm` and `DungeonInstanceCacheMgrService#anomalyPrewarmDeps`; if missing: `DRIFT`, no pre-warm.
- If `warm` is above `slowCallMs`, normal rebuilds after site changes are slow as well; the pre-warm does not fix that part.

## Abyssal career read

Flag `careerAbyssalRead` (`HOTPATH_CAREER_ABYSSAL_READ`), **on by default (Recommended preset)**. Obsolete on EveJS 261108.1 and later (see the version notes). On older builds, `careerAbyssalSources.readRuns()` on every `careerProgress.syncCharacter` and `dungeonTrackingRuntime` `reconcileRun` calls `gameStore.readPersisted("dungeonRuntimeState", "/")`, which parses the whole table (on a large server 2511 instances, ~130 MB of JSON), while only instances with `siteFamily === "abyssal"` and `siteKind === "abyssal-pocket"` are needed.

- Scope: wrappers on `careerAbyssalSources.reconcile` / `reconcileRun` (depth counter). Gate: `gameStore.readPersisted` in scope, only for the `dungeonRuntimeState` table and a path without segments (`"/"`, `""`, none), arms a one-shot serve for the duration of the original. Serve: `sqliteStore.loadExistingTableObject("dungeonRuntimeState")` returns an object built by the vendor `assembleFromRows` with the table scalars and `instancesByID` holding only the candidates. Reads of `/instancesByID/<id>` and other tables get the full vendor result. Error handling, `ensureSqliteReady` and `READ_ERROR` codes stay with the vendor.
- Reads use a separate read-only connection to the same database (`readonly`, `fileMustExist`, `query_only`, the `better-sqlite3` addon through `createRequire` from `sqliteStore.js`, one read transaction per call). Memory holds only the key classification (candidate yes/no), not content; candidate content is read from the database on every call. New keys are classified by SQL (`instr(json,'"abyssal-pocket"')`, then `json_extract` of family/kind); known keys are reclassified on a rolling basis, `careerAbyssalReadReclassifyPerCall` per call.
- Disable reasons: `order` (someone already wrapped `readPersisted` / `loadExistingTableObject`), `drift` (probe, or a different `ROW_KEY_SEP` / table groups), `limit` (keys >= `careerAbyssalReadMaxKeys`), `legacy` (an `instancesByID` skeleton with a blob from an old install), `parity`, `error`, `obsolete`.
- Parity (`careerAbyssalReadParityCheck`): compares the scalars, the keys and the JSON of the abyssal-pocket instances. A mismatch causes one retry of our read (a commit between the reads); a second mismatch means `disabled: parity` and the vendor result.
- Stats: `[hotPathPerf] stats careerAbyssalRead state=... keys=... candidates=... served=... fallback=<reason:n> classified=... reclassified=... serveMaxMs=... firstBuildMs=... parityChecks=... parityRetries=...`. `firstBuildMs` is the one-off cost of the first classification after a restart.

| Key | Env | Default |
|---|---|---|
| `careerAbyssalRead` | `HOTPATH_CAREER_ABYSSAL_READ` | `false` |
| `careerAbyssalReadParityCheck` | `HOTPATH_CAREER_ABYSSAL_READ_PARITY` | `false` |
| `careerAbyssalReadReclassifyPerCall` | `HOTPATH_CAREER_ABYSSAL_READ_RECLASSIFY` | `64` (0 = off) |
| `careerAbyssalReadMaxKeys` | `HOTPATH_CAREER_ABYSSAL_READ_MAX_KEYS` | `200000` |
| `careerAbyssalReadBusyTimeoutMs` | `HOTPATH_CAREER_ABYSSAL_READ_BUSY_MS` | `5000` |

## Career combat ledger read

Flag `careerCombatItemsRead` (`HOTPATH_CAREER_COMBAT_ITEMS_READ`), **on by default (Recommended preset)**. Obsolete on EveJS 261108.1 and later. On older builds, `careerCombatOutcomes.reconcile` (on every `careerProgress.sync`, e.g. after every mining drone cycle), after the `flushCareerCombatOutcomes()` fence, calls `itemStore.listPendingCareerCombatOutcomes`, which calls `gameStore.readPersisted("items", "/")`. That parses the whole `items` table (about 20% of game thread CPU in one profile), while the vendor only uses the `__evejsCareerCombatOutcomes` key.

- Scope: wrapper on `itemStore.listPendingCareerCombatOutcomes` (export field, depth counter). Gate: `gameStore.readPersisted` in scope, only for the `items` table and a path without segments. Serve: `sqliteStore.loadExistingTableObject("items")` returns the vendor `assembleFromRows` of only the `__evejsCareerCombatOutcomes` rows (and `__evejsCareerCombatOutcomes\u001f...`, should the vendor turn it into a row group), read with one primary-key query. No row = `{}` (vendor: empty ledger). Other paths and tables = full vendor result.
- The gate and serve are **the same wrapper** as the abyssal career read (`lib/careerReadDispatch.js`): `readPersisted` and `loadExistingTableObject` are wrapped once when either flag is on, and each fix has its own scope, table, disable state and stats. The flags work independently.
- No content cache: a separate read-only connection, one read transaction per call. The vendor order stays: fence first, then our read.
- Disable reasons: `order`, `drift` (probe or a different `ROW_KEY_SEP`), `parity`, `error`, `obsolete`.
- Parity (`careerCombatItemsReadParityCheck`): compares the ledger JSON. A mismatch causes one retry; a second means `disabled: parity` and the vendor result.
- Stats: `[hotPathPerf] stats careerCombatItemsRead state=... rows=... served=... fallback=<reason:n> serveMaxMs=... parityChecks=... parityRetries=...`.
- The probe requires `itemStore.listPendingCareerCombatOutcomes#scope`, `gameStore.readPersisted#combatGate`, `sqliteStore#combatDeps`, `sqliteStore.loadExistingTableObject#combatServe` (missing = `DRIFT` and `; careerCombatItemsRead disabled: drift`).

| Key | Env | Default |
|---|---|---|
| `careerCombatItemsRead` | `HOTPATH_CAREER_COMBAT_ITEMS_READ` | `false` |
| `careerCombatItemsReadParityCheck` | `HOTPATH_CAREER_COMBAT_ITEMS_READ_PARITY` | `false` |
| `careerCombatItemsReadBusyTimeoutMs` | `HOTPATH_CAREER_COMBAT_ITEMS_READ_BUSY_MS` | `5000` |

## Read-only templates

Flag `templateReadOnlyView` (`HOTPATH_TEMPLATE_READONLY`), **on by default (Recommended preset)**. `dungeonInstanceCacheMgrService.hydrateSummary` calls `dungeonAuthority.getTemplateByID` (deep JSON clone of the template) for every instance while building buckets, and reads only six scalars. Inside `DungeonInstanceCacheMgrService.prototype.Handle_*` the `getTemplateByID` wrapper returns the vendor `getTemplateByIDReadOnly` (deep-frozen view, memoised per record), but only when the direct caller is `hydrateSummary` in `dungeonInstanceCacheMgrService.js` (checked with CallSite; `Error.stackTraceLimit` and `Error.prepareStackTrace` are restored in `finally`). Every other caller gets a clone as in the vendor.

- Parity (`templateReadOnlyViewParityCheck`, `HOTPATH_TEMPLATE_READONLY_PARITY`): view JSON must equal clone JSON, otherwise `disabled: parity` and the clone.
- Stats: `[hotPathPerf] stats templateReadOnly state=... served=... passthrough=... checkMaxUs=... parityChecks=...` (with rotation, ` servedRotate=...` at the end).
- **Location rotation** (flag `templateReadOnlyRotate`, `HOTPATH_TEMPLATE_READONLY_ROTATE`, **off by default**, works only with `templateReadOnlyView=true`): `dungeonRuntime.rotateUniversePersistentInstances` (job `global-site.lifecycle`) takes the template through `requireTemplate(templateID)` without `readOnly`, i.e. a full clone. The template only goes to `buildInstanceRecordFromOptions`, which the vendor itself already feeds a read-only view in `reconcileUniversePersistentInstances` (`requireTemplate(..., { readOnly: true })`). The export wrapper of `rotateUniversePersistentInstances` (called through the property from `dungeonUniverseRuntime.js`) opens the scope; only `getTemplateByID` called from `requireTemplate` in `dungeonRuntime.js`, itself called directly by `rotateUniversePersistentInstances` (two CallSite frames), gets the view. `emitInstanceChange` listeners in the same scope get a clone. Parity is shared (`templateReadOnlyViewParityCheck`). Probe: `dungeonRuntime.rotateUniversePersistentInstances#templateRotateScope` (missing = DRIFT, templates keep working).
- If the vendor renames `hydrateSummary`, there is no speed-up (passthrough) and no error; the tests catch the drift.

## Dungeon reads without a clone

Two flags, **off by default**. The scene timer `dungeonUniverseSiteService.tickSceneSiteBehaviors`, on every tick and for every materialised location, makes deep JSON clones of the instance (`dungeonRuntime.getInstance` -> `getInstanceSnapshot` -> `cloneValue`) and of the template (`dungeonAuthority.getTemplateByID` -> `clone`), which the consumers only read. Clone chains from a 905 s profile:

| Chain (direct caller <- ...) | ms | Handled |
|---|---|---|
| `getInstance` <- `tickSceneSiteBehaviors` (inline in the loop) | 2714 | partly: three anchor lines |
| `getTemplateByID` <- `resolveTemplate` <- `processGuideApproachTexts` | 1666 | yes, guide scope |
| `getTemplateByID` <- `tickSceneSiteBehaviors` | 1652 | no (~15 template consumers) |
| `getInstance` <- `processGateDefenseHazards` | 477 | yes, by name |
| `getTemplateByID` <- `enrichSiteWithDungeonRuntime` (scanner) | 45 | yes, adapter scope |
| `listInstancesByFamily(full)` <- moon `collectUpgradeRetentionSiteKeys` | ~50 | yes, in moonOreAnomalies (separate flag) |

- `templateReadOnlyCallers` (`HOTPATH_TEMPLATE_READONLY_CALLERS`, works only with `templateReadOnlyView=true`): the guide scope is the export `dungeonTrackingRuntime.processGuideApproachTexts` (one caller, through the property); `resolveTemplate` called directly from it gets the view (two CallSite frames). The template is used for `populationHints.guideAgentID` and a `populationHints.containers` filter (read only, a scalar goes to the client). The adapter scope is the export `dungeonSiteAdapter.enrichSiteWithDungeonRuntime` (4 providers through the property); only its direct `getTemplateByID` calls get the view, and they read scalars only. `resolveTemplateForSite` (arrow `get`) and `guideSiteOfShip` get a clone. SHA-1 fingerprint: `processGuideApproachTexts`, `resolveTemplate`, `guideAgentIDOf`, `enrichSiteWithDungeonRuntime`; a mismatch logs `WARN templateReadOnly callers drift: ... ` once, that scope does not serve, other template paths keep working. The template stats line gets ` servedGuide=... servedAdapter=...` at the end. The points `...#templateGuideScope` and `...#templateAdapterScope` are optional (missing = DRIFT, templates keep working).
- `dungeonInstanceRef` (`HOTPATH_DUNGEON_INSTANCE_REF`): the export wrapper of `dungeonRuntime.getInstance` (under the moonOreAnomalies overlay) returns the vendor `getInstanceRef` (live cache entry; mutating an instance replaces the object, so the ref is a stable snapshot like a clone) when the caller (CallSite; the `moonPresentationReader` frame is skipped) in `dungeonUniverseSiteService.js` is `processGateDefenseHazards`, `maybeAdvanceExplicitlySatisfiedObjective`, or `tickSceneSiteBehaviors` on one of three anchor lines: `processPaidMissionMiningObjective(...)`, `refreshedForObjective`, `processGuideApproachTexts(...)`. Anchors are located in the file text (each exactly once, otherwise `disabled:anchor`); if `getEnclosingLineNumber` differs from the declaration line: `disabled:line-shift`. Incursion/visions calls, mission sync and every other caller get a clone. SHA-1 fingerprint of callers and consumers (7 site functions, 3 tracking, 4 runtime, 2 runtimeState); mismatch = `disabled:drift`. A foreign wrapper or the moon overlay underneath = `disabled:order`. Parity `dungeonInstanceRefParityCheck` (`HOTPATH_DUNGEON_INSTANCE_REF_PARITY`): the ref is compared with the vendor clone, a difference = `disabled:parity` and the clone. Stats: `[hotPathPerf] stats dungeonInstanceRef state=... servedNamed=... servedAnchor=... passthrough=... noEnclosing=... checkUsTotal=... checkMaxUs=... parityChecks=...`; after enabling, compare `servedAnchor` with `passthrough` and `checkUsTotal`. Probe: `dungeonRuntime#instanceRefDeps` and `dungeonRuntime.getInstance#instanceRef` are required (missing = `; dungeonInstanceRef disabled: drift`).
- Cost: one CallSite check (~1-3 us) on every `getInstance` from outside `dungeonRuntime.js`, against a clone of ~45 us.

| Key | Env | Default |
|---|---|---|
| `templateReadOnlyView` | `HOTPATH_TEMPLATE_READONLY` | `false` |
| `templateReadOnlyViewParityCheck` | `HOTPATH_TEMPLATE_READONLY_PARITY` | `false` |
| `templateReadOnlyRotate` | `HOTPATH_TEMPLATE_READONLY_ROTATE` | `false` |
| `templateReadOnlyCallers` | `HOTPATH_TEMPLATE_READONLY_CALLERS` | `false` |
| `dungeonInstanceRef` | `HOTPATH_DUNGEON_INSTANCE_REF` | `false` |
| `dungeonInstanceRefParityCheck` | `HOTPATH_DUNGEON_INSTANCE_REF_PARITY` | `false` |

## Dungeon rock depletion coalescing

Flag `rockRemainderCoalesce` (`HOTPATH_ROCK_REMAINDER_COALESCE`), **on by default (Recommended preset)**. Every mining cycle that changes a dungeon rock calls `dungeonRuntime.mergeSpawnState(instanceID, { miningRockRemainingByID })` from `miningRuntimeState.recordDungeonRockRemainder`. Each call rebuilds the cache of the whole `dungeonRuntimeState` table and emits an instance change (site scheduler scan); about 24% CPU with drones mining in a site.

- The export wrapper of `dungeonRuntime.mergeSpawnState` keeps the latest value per (instance, rock) and writes it with one original call per instance every `rockRemainderCoalesceMs` (default 10 s). The write is `{ ...map from cache, ...buffer }` with the latest `nowMs`.
- Immediate write:
  - a rock mined down to 0 (together with the rest of that instance's buffer); only such rocks are read back from the record by live readers, so a scene rebuild never sees a stale value;
  - a foreign write of the key (a patch with other fields, or `durable`/`force`): the buffer is merged into its map (a key changed by the foreign write = `min`), then the original runs; the caller's object is not changed;
  - before `miningRuntime.handleSceneDisposed` (scene dispose) and `miningResourceSiteService.resetSceneGeneratedResourceSites` (resource site reset/rebuild);
  - in the hook `gameStore.registerShutdownHook("hotPathPerf.rockRemainder")` (SIGTERM/SIGINT, before tables are saved);
  - instances above `rockRemainderCoalesceMaxInstances` (oldest first).
- The AIR site (`evejs.air-tutorial:9245`) is not buffered (`airMiningSettlement.reconcile` rewrites the scene from the record). A patch without the `miningRockRemainingByID` key is unchanged.
- Hard restart (kill, crash, `ownerProcessShutdown` "exit"): loss of at most one window of depletion; after start a rock has slightly more ore. A rock mined to 0 does not come back.
- The wrapper only buffers once the dispose point is wrapped; before that it passes through (`passthrough=noDisposeHook`). A vendor write error during a flush drops the entry (`writeErrors`, one WARN line per stats window, like the vendor best-effort write). An instance removed within the window = `dropped=notFound`. A timer firing after gameStore shutdown started = `dropped=shutdown`.
- Disable reasons (the buffer is written with the original, then passthrough): `order` (someone else wrapped `mergeSpawnState`), `drift`, `error`.
- Stats: `[hotPathPerf] stats rockRemainderCoalesce state=... pending=<instances>/<rocks> intercepted=... buffered=... noop=... flushes=timer:n,zero:n,foreign:n,dispose:n,reset:n,shutdown:n,limit:n written=... dropped=notFound:n,shutdown:n writeErrors=... passthrough=air:n,mission:n,noDisposeHook:n,durable:n flushMaxMs=... maxAgeMs=...`.
- The probe requires `dungeonRuntime.mergeSpawnState#coalesce`, `dungeonRuntime#rockDeps`, `gameStore#rockDeps` (missing = `DRIFT` and `; rockRemainderCoalesce disabled: drift`). `miningRuntime.handleSceneDisposed#rockFlush` and `miningResourceSiteService.resetSceneGeneratedResourceSites#rockFlush` are lazy: module not loaded = `; rockRemainderCoalesce waiting`, loaded and not wrapped = DRIFT.

| Key | Env | Default |
|---|---|---|
| `rockRemainderCoalesce` | `HOTPATH_ROCK_REMAINDER_COALESCE` | `false` |
| `rockRemainderCoalesceMs` | `HOTPATH_ROCK_REMAINDER_COALESCE_MS` | `10000` (0 = no buffering) |
| `rockRemainderCoalesceMaxInstances` | `HOTPATH_ROCK_REMAINDER_COALESCE_MAX_INSTANCES` | `256` |

## System structures

Flag `structuresSystemFilter` (`HOTPATH_STRUCTURES_SYSTEM_FILTER`), **on by default (Recommended preset)**. `structureState.listStructuresForSystem` calls the local `listStructures`, which JSON-clones every structure in the universe and only then filters by system. `scene.syncStructureEntitiesFromState({refresh:false})` does this for every active scene on every 100 ms tick (183 structures, ~0.5 MB JSON: about 14% CPU).

- The export wrapper of `listStructuresForSystem` (worldData and services call it through the exports) first filters the live rows from the vendor `peekStructuresForSystem`, then clones only the matches (`JSON.parse(JSON.stringify)` as the vendor). Result: the same array as the vendor, new objects.
- Vendor semantics are kept: a non-positive id = `[]` without a tick; `refresh !== false` = `tickStructures(Date.now())` before the read (a tick exception propagates); `includeDestroyed`; `null`/non-object options = original.
- Local calls inside `structureState` (e.g. `listStructures` at the end of `tickStructures`) are unchanged.
- Parity (`structuresSystemFilterParityCheck`): result JSON must equal the original with `refresh:false`, otherwise `disabled: parity` and the vendor result.
- Disable reasons: `order` (someone else wrapped `listStructuresForSystem`), `drift`, `error` (a `peekStructuresForSystem` exception; that call goes to the original with `refresh:false`, without a second tick), `parity`.
- **Refresh coalescing** (flag `structuresRefreshCoalesce`, `HOTPATH_STRUCTURES_REFRESH_COALESCE`, **off by default**, works only with `structuresSystemFilter=true`): a call with `refresh !== false` (Living New Eden deployment placement checks, `mobile*Runtime`, `structureDirectoryService`) skips `tickStructures` when the last full pass was less than `structuresRefreshFreshMs` (5000, max 10000) ago. Freshness = max(last own refresh of the filter, `lastRunAtMs` of the structure tick throttle when it is on). The tick only advances timers by `now` and writes go to the cache immediately, so a skipped refresh reads the state as of the last tick (like a scene with `refresh:false`). A timer transition within the window is late by at most the window. A clock that went backwards or a missing marker = refresh. A vendor tick exception propagates without setting the marker. An own exception logs `[hotPathPerf] WARN structuresSystemFilter coalesce disabled: error (...)`; refresh then always runs and the filter keeps working. Without the filter, startup logs a warning that `structuresRefreshCoalesce=true` has no effect.
- Stats: `[hotPathPerf] stats structuresSystemFilter state=... served=... empty=... passthrough=... cloned=... parityChecks=... refreshRan=... refreshSkipped=... refreshAgeMaxMs=... coalesce=<on|off|disabled:error>`.
- The probe requires `structureState#structuresDeps` and `structureState.listStructuresForSystem#systemFilter` (missing = `DRIFT` and `; structuresSystemFilter disabled: drift`).

| Key | Env | Default |
|---|---|---|
| `structuresSystemFilter` | `HOTPATH_STRUCTURES_SYSTEM_FILTER` | `false` |
| `structuresSystemFilterParityCheck` | `HOTPATH_STRUCTURES_SYSTEM_FILTER_PARITY` | `false` |
| `structuresRefreshCoalesce` | `HOTPATH_STRUCTURES_REFRESH_COALESCE` | `false` |
| `structuresRefreshFreshMs` | `HOTPATH_STRUCTURES_REFRESH_FRESH_MS` | `5000` (0 = always refresh, max 10000) |

## Mining drone persist coalescing

Flag `dronePersistCoalesce` (`HOTPATH_DRONE_PERSIST_COALESCE`), **on by default (Recommended preset)**. Obsolete on EveJS 261126.2. On older builds `droneRuntime.tickDroneMining` calls `persistDroneEntityState` on every 100 ms tick, i.e. a full `itemStore.updateInventoryItem` (normalisation, clones, `writeItems`) for every mining drone, although between state transitions only movement changes (one player with mining drones: about 21% CPU).

- The export wrapper of `itemStore.updateInventoryItem` (wrapped on first load, because `droneRuntime` destructures the function) works inside the `droneRuntime.tickScene` scope. Candidate: a scene drone with `droneCommand=MINE` and `activityState` MINING/APPROACHING.
- Real write (vendor result unchanged): the first write of a drone, a write `dronePersistCoalesceMs` (5 s) after the previous one, any change of a non-movement field (location, launcher, `customInfo`, `mode`, `targetEntityID`, AIR/abyssal/dungeon scope metadata). A deferred movement-only write (`position`, `velocity`, `direction`, `targetPoint`, `speedFraction`, `followRange`, `orbitDistance`, `orbitNormal`, `orbitSign`) returns `{ success: true, coalesced: true }`. `emitDroneStateChange` (client notification) stays immediate.
- Deferred movement is written as a `spaceState` patch on the current record: before a foreign write of that item (recall, scoop, abandon, reset to idle), by timer (the drone stopped being ticked), before `SpaceRuntime.disposeScene`, in the hook `gameStore.registerShutdownHook("hotPathPerf.dronePersist")`, at the `dronePersistCoalesceMaxItems` limit (oldest first). Before the patch a CAS check: `locationID, flagID, ownerID, typeID, singleton, launcherID, customInfo` and `spaceState` must match our last write; otherwise the movement is dropped (`dropped=cas`).
- Hard crash: after a restart a drone may stand up to 5 s back on its path. Combat, salvage, repair drones and fighters are unchanged.
- Disable reasons (deferred movement is written, then passthrough): `order` (someone else wrapped `updateInventoryItem`, or `droneRuntime` loaded before the wrap), `drift`, `error`, `obsolete` (the vendor checkpoints drone motion itself, nothing is wrapped).
- Stats: `[hotPathPerf] stats dronePersistCoalesce state=... tracked=... pending=... intercepted=... coalesced=... real=first:n,interval:n,changed:n flushes=timer:n,foreign:n,dispose:n,shutdown:n,limit:n dropped=cas:n,notFound:n,shutdown:n writeErrors=... flushMaxMs=... maxAgeMs=...`.
- The probe requires 7 points: `itemStore#droneDeps`, `itemStore.updateInventoryItem#droneCoalesce`, `itemStore.updateInventoryItemSuccessOnly#droneCoalesce` (261108.1+), `gameStore#droneDeps`, `droneRuntime#droneDeps`, `droneRuntime.tickScene#droneScope`, `SpaceRuntime.disposeScene#droneFlush` (missing = `DRIFT` and `; dronePersistCoalesce disabled: drift`).

| Key | Env | Default |
|---|---|---|
| `dronePersistCoalesce` | `HOTPATH_DRONE_PERSIST_COALESCE` | `false` |
| `dronePersistCoalesceMs` | `HOTPATH_DRONE_PERSIST_COALESCE_MS` | `5000` (0 = no deferral) |
| `dronePersistCoalesceMaxItems` | `HOTPATH_DRONE_PERSIST_COALESCE_MAX_ITEMS` | `256` |

## Structure tick throttle

Flag `tickStructuresThrottle` (`HOTPATH_TICK_STRUCTURES_THROTTLE`), **on by default (Recommended preset)**. `spaceRuntime/tick.js` calls `structureState.tickStructures(now)` every 100 ms. Each call clones all structures, advances their timers and at the end clones them a second time (`listStructures`); with 183 structures and ~170 sov hubs about 15% CPU.

- A wrapper on `SpaceRuntime.prototype.tick` arms a one-shot throttle. The export wrapper of `tickStructures` skips the FIRST call within a tick if less than `tickStructuresMinIntervalMs` (default 5000) has passed since the last pass. The skipped call returns `undefined`; `tick.js` does not use the result.
- Ad-hoc calls (sov/FLEX/auto-state, market, chat, the system structures read, a second call within the same tick) always go to the original and update `lastRunAtMs`. Local `getStructureByID`/`listStructures` inside `structureState` bypass the wrapper.
- **Structure timer granularity <= `tickStructuresMinIntervalMs`.** Fuel, reinforce, anchoring, unanchoring, abandon, moon extractions and timer resume after repair react up to 5 s later (with the default 5000 ms). All vendor thresholds are seconds, minutes or hours. Player actions (anchoring, damage) write the record immediately, without a tick. Visible effect: a structure leaving reinforce accepts damage up to 5 s later. Values above 10000 are clamped to 10000 with a warning.
- An exception from the original propagates and `lastRunAtMs` is not updated, so the next tick retries. A clock that went backwards means a pass.
- Disable reasons: `order` (someone else wrapped `tickStructures`), `drift`, `error`.
- Stats: `[hotPathPerf] stats tickStructuresThrottle state=... ranFromTick=... skipped=... ranAdhoc=... maxGapMs=...`.
- The probe requires `SpaceRuntime.tick#tickStructScope` and `structureState.tickStructures#throttle` (missing = `DRIFT` and `; tickStructuresThrottle disabled: drift`).

| Key | Env | Default |
|---|---|---|
| `tickStructuresThrottle` | `HOTPATH_TICK_STRUCTURES_THROTTLE` | `false` |
| `tickStructuresMinIntervalMs` | `HOTPATH_TICK_STRUCTURES_MIN_INTERVAL_MS` | `5000` (0 = no throttle, max 10000) |

## Owner blueprint list

Flag `blueprintOwnerRead` (`HOTPATH_BLUEPRINT_OWNER_READ`), **off by default**. Obsolete on EveJS 261115.2. On older builds, `industryRuntimeState.listBlueprintInstancesByOwner` (client: `blueprintManager.GetBlueprintDataByOwner`) JSON-clones the whole `industryBlueprintState` table 2-4 times for every blueprint of the owner, and the whole `industryJobs` table for a blueprint with a job (measured: 18 calls of 6-10 s each in 12 h).

- The export wrapper of `listBlueprintInstancesByOwner` (wrapped on first load, because `blueprintManagerService.js` and `industryChatCommands.js` destructure the export) runs the same loop as the vendor and computes each blueprint with the original `getBlueprintByItemID` inside a per-blueprint scope.
- In scope, the wrapper of `gameStore.read(table, "/")` for `industryBlueprintState` and `industryJobs` returns a view with a single record (the scoped blueprint; the job referenced by the live blueprint record). No cache: the view is built from live data on every read. Out of scope, other tables and paths with segments = original.
- Root writes of these tables in scope (lazy creation of a BPO record) go out as per-record writes (`/records/<id>`, `/_meta`); the view is never written as a table.
- SHA-1 fingerprint of 17 functions in `industryRuntimeState.js` and 3 in `starbaseIndustryRuntime.js`. Different code = `disabled: drift` and vendor behaviour.
- Parity (`blueprintOwnerReadParityCheck`): a difference = `disabled: parity (owner=<id> firstItem=<id>)` and the vendor result.
- Disable reasons: `drift` (fingerprint, missing probe point), `order` (someone else wrapped `gameStore.read/write` or the list export first), `parity`, `error` (exception in the loop; that call goes to the vendor), `obsolete`.
- Slow call line: `[hotPathPerf] slow industryRuntimeState.listBlueprintInstancesByOwner <ms>ms owner=<id> items=<n> mode=<fast|vendor|parity>` (>= `slowCallMs`). Stats: `[hotPathPerf] stats blueprintOwnerRead state=... calls=... items=... itemsMax=... sumMs=... maxMs=... scopedReads=... scopedWrites=... fallback=<reason:n,...> parityChecks=...`.
- The probe requires `gameStore.read#bpScopeRead`, `gameStore.write#bpScopeWrite`, `itemStore#bpDeps`, `industryRuntimeState.listBlueprintInstancesByOwner#bpOwnerRead` (missing = `DRIFT` and `; blueprintOwnerRead disabled: drift`).

| Key | Env | Default |
|---|---|---|
| `blueprintOwnerRead` | `HOTPATH_BLUEPRINT_OWNER_READ` | `false` |
| `blueprintOwnerReadParityCheck` | `HOTPATH_BLUEPRINT_OWNER_READ_PARITY` | `false` |

## NPC wreck list

Flag `nativeWreckList` (`HOTPATH_NATIVE_WRECK_LIST`), **off by default**. The EveJS job `global-site.lifecycle`, for every expired/rotated location in a system without a scene, calls `dungeonUniverseSiteService.listStoredDungeonNativeWreckIDs` -> `nativeNpcStore.listNativeWrecks()`. The vendor JSON-clones the whole `npcWrecks/wrecks` collection, and `isPendingMiningWreck` does two `require()` calls per wreck (each through the mods' `Module._load` hook chain); in one profile 195 of the job's 814 ms.

- The export wrapper of `listNativeWrecks` (all vendor consumers call it through the property, no destructuring) evaluates the same pending predicate on the live rows of `gameStore.read("npcWrecks", "/")` (the live vendor cache object). The exports `nativeNpcDeathWrecks.isPendingWreck` and `incursionDeathWrecks.isPending` are taken from `Module._cache` (no `require`), the transfer state from `gameStore.read("npcCargo", "/miningTransfers/<key>")`. Table names come from `nativeNpcStore.TABLE`.
- The direct caller `listStoredDungeonNativeWreckIDs` in `dungeonUniverseSiteService.js` (CallSite) gets the live rows without a clone. Every other caller gets a JSON clone of the filtered and sorted rows, i.e. a result identical to the vendor.
- The first call for every new table root object (process start, a whole-root write) goes to the original, because the vendor `ensureRootShape` shapes the root. A root without a `wrecks` object = original (`fallback=shape`). Pending module not loaded yet = original (`fallback=deps`).
- SHA-1 fingerprint of the bodies of `listNativeWrecks`, `isPendingMiningWreck`, `readCollection`, `readCollectionRaw`, `ensureRootShape` (`nativeNpcStore.js`) and `listStoredDungeonNativeWreckIDs` (`dungeonUniverseSiteService.js`). Different code = `disabled: drift` and vendor behaviour.
- Parity (`nativeWreckListParityCheck`): a JSON difference = `disabled: parity` and the vendor result.
- Disable reasons: `drift`, `order` (someone wrapped the export first), `parity`, `error`.
- Stats: `[hotPathPerf] stats nativeWreckList state=... calls=... scoped=... global=... rows=... rowsMax=... pendingHits=... fallback=<reason:n,...> parityChecks=...`.
- The probe requires `nativeNpcStore#wreckDeps` and `nativeNpcStore.listNativeWrecks#wreckList` (missing = `DRIFT` and `; nativeWreckList disabled: drift`).

| Key | Env | Default |
|---|---|---|
| `nativeWreckList` | `HOTPATH_NATIVE_WRECK_LIST` | `false` |
| `nativeWreckListParityCheck` | `HOTPATH_NATIVE_WRECK_LIST_PARITY` | `false` |

## Config snapshot memo

Flag `configSnapshotMemo` (`HOTPATH_CONFIG_SNAPSHOT_MEMO`), **off by default**. `machoNet/globalConfig.getRuntimeConfig` calls `config.getConfigStateSnapshot()` = `config/manager.loadState` on every call: it synchronously reads and validates 6 domain files and `version.json` (in Docker `./config` is a host bind mount). One login does this 3-5 times (handshake constructor, `start()`, `GetInitVals`, `GetGlobalConfig`); in one profile 371 ms per 120 s, up to 75 ms in a row per connection.

- Wrappers on 5 exports of `globalConfig.js`, installed on **first load** (handshake, `tcp/index`, `machoNetService`, `cacheService` destructure them): `getRuntimeConfig` on a hit returns a `structuredClone` of the memoised `resolvedConfig` (a fresh object as in the vendor; mutating the result does not corrupt the memo), on a miss the vendor result. `normalizeCountryCode`, `buildGlobalConfigEntries`, `buildGlobalConfigDict` and `getRuntimeGlobalConfigValue` with an empty config slot (`undefined`, like a JS default parameter) get the memo object; an explicit argument (also `null`) goes to the vendor unchanged. Default parameters inside `globalConfig.js` call the local `getRuntimeConfig` (bypassing the export), so these 4 wrappers fill the slot themselves before calling the original.
- Invalidation: a `stat` signature (`mtimeNs:size:ino`) of all files in the vendor snapshot (`configFilePaths` + `versionConfigPath`, paths resolved once per process), computed before the read. Within `configSnapshotMemoRevalidateMs` (default 1000, like the vendor token cache) no `stat`; `0` = `stat` on every call. A change from the ConfigEditor (temp file + rename) or a manual edit is visible at most one window later.
- **Env is not part of the key:** a change of `process.env.EVEJS_*` at runtime is not noticed until a file changes. Neither EveJS nor the mods set such variables at runtime; container env is fixed.
- A config validation error (the vendor returns the fallback `config`) = no cache, every call goes to the vendor (`errPass`). If the config is bad from the first call (paths not known yet), the memo returns the vendor fallback without a second read and retries resolving the paths at most once per `configSnapshotMemoRevalidateMs` window.
- A clock moved back before the last `stat` ends the window (the next call does a `stat`).
- SHA-1 fingerprint of the bodies of the 5 functions (`globalConfig.js`) and of `loadState` and `readVersion` in `config/manager.js` (they decide which files form the key). Different code = `disabled: drift:<function>` or `drift:manager.<function>`, exports not wrapped, vendor behaviour. After a server update, refresh the constants in `lib/configSnapshotMemo.js`.
- Parity (`configSnapshotMemoParityCheck`): every hit also does the vendor read; a JSON difference = vendor result and at most one `WARN configSnapshotMemo parity mismatch` line per 60 s. Restores the disk cost; diagnostics only.
- Disable reasons (`[hotPathPerf] WARN configSnapshotMemo disabled: <reason>`): `drift:<function>`, `drift:manager.loadState` / `drift:manager.readVersion`, `deps` (no vendor config), `paths`, `clone`, `order:<function>` (someone wrapped the export first), `error:...`.
- Stats: `[hotPathPerf] stats configMemo=on hits=... misses=... reval=... keyChg=... errPass=... parity=...`.
- The probe requires `config#configMemoDeps` and `globalConfig#configMemo` (missing = `DRIFT` and `; configSnapshotMemo disabled: drift:...`).

| Key | Env | Default |
|---|---|---|
| `configSnapshotMemo` | `HOTPATH_CONFIG_SNAPSHOT_MEMO` | `false` |
| `configSnapshotMemoRevalidateMs` | `HOTPATH_CONFIG_SNAPSHOT_MEMO_REVALIDATE_MS` | `1000` (0 = always `stat`, max 60000) |
| `configSnapshotMemoParityCheck` | `HOTPATH_CONFIG_SNAPSHOT_MEMO_PARITY` | `false` |

## Scheduler queue limit

Key `schedulerMaxPending` (`HOTPATH_SCHEDULER_MAX_PENDING`), **default 4096**. The vendor creates the scheduler process client with `maxPending: 256` (`durableScheduler.js`) and no env override. After ~10 h of downtime the worker sends ~450 overdue jobs at once on start (sovereignty-campaign, ess), each calls `validateLease`, request 257 gets `AUTHORITY_OVERLOADED: Authority queue is full (256)` and startup ends with `[Startup] Failed while starting production owners` (exit code 1).

- The export wrapper of `createOrderedProcessClient` (`services/_shared/orderedProcessClient.js`) raises `maxPending` only for the client with `authorityName: "scheduler"`, and only upwards. Wallet (`wallet`) and edge (`*-edge`) clients are unchanged. It is installed on every `Module._load` of that file (also from the cache), so before `durableScheduler.js` destructures the export.
- The same wrapper also raises `requestTimeoutMs` of the `scheduler` client (vendor `10_000`; `80_000` from EveJS 261130.2), only upwards. Reason: after `scheduler.start()` the startup reconcilers (`productionSchedulerRuntime.js`, e.g. `sovCampaignState.reconcileSovereigntyCampaigns` over all sov systems) and the overdue job handlers run synchronously on the main thread. The event loop stalls for ~35-39 s, IPC replies wait, and the timeout counts from sending, so `schedule` from a reconciler got `AUTHORITY_REQUEST_TIMEOUT` and startup ended with code 1.
- From EveJS 261130.2 the scheduler also gives every command a start deadline (`startByMs`, `40_000` ms by default); the worker rejects a command that waited longer with `AUTHORITY_REQUEST_TIMEOUT "Scheduler command X expired before execution"`. Both deadlines come from the `requestTimeoutMs` option of `createDurableScheduler`, so the mod also wraps that export (`services/scheduler/durableScheduler.js`) and raises the option to `schedulerRequestTimeoutMs`, only upwards. A caller value above it stays. Older EveJS versions read the same option only as the client timeout, which the mod already raised.
- Lines when the scheduler is created: `[hotPathPerf] scheduler deadlines: requestTimeoutMs vendor default -> 120000 (reply and command start, authority=scheduler)` and `[hotPathPerf] scheduler queue: maxPending 256 -> 4096 (authority=scheduler)`. If `durableScheduler.js` loads without the wrapped client export: `[hotPathPerf] DRIFT: orderedProcessClient.createOrderedProcessClient ...` (vendor limits apply). If `createDurableScheduler` is missing or cannot be replaced: `[hotPathPerf] DRIFT: durableScheduler.createDurableScheduler not wrapped ...` (vendor start deadline applies).
- `0` = vendor behaviour (the hook is not installed). Values above the maximum are clamped with a warning. Works only with `enabled=true`.

| Key | Env | Default |
|---|---|---|
| `schedulerMaxPending` | `HOTPATH_SCHEDULER_MAX_PENDING` | `4096` (0 = vendor, max 65536) |
| `schedulerRequestTimeoutMs` | `HOTPATH_SCHEDULER_REQUEST_TIMEOUT_MS` | `120000` (0 = vendor, max 600000) |

## Scheduler overdue job gate

Flag `schedulerDueGate` (`HOTPATH_SCHEDULER_DUE_GATE`), **on by default**. After 11 h of downtime the scheduler worker leases all overdue jobs at once (`durableSchedulerProcess.worker.js` `dispatchDueJobs`, ~6700: `ess.settlement` 6452, `sovereignty.campaign-tick` 283) and publishes `scheduler.due`. Each event is `validateLease` + handler + `ack` in the `scheduler` client queue, ahead of the `schedule` calls of the `productionSchedulerRuntime.start()` reconcilers. Startup took 11 minutes or failed on a timeout.

- The export wrapper of `createProductionSchedulerRuntime` (`services/scheduler/productionSchedulerRuntime.js`, wrapped on load, before `bootstrap.js` destructures it) opens a capture window. The first `scheduler` client created in that window (through the `createOrderedProcessClient` wrapper) gets a wrapped `onEvent` and `call`. The `npcBountySchedulerRuntime` client and other authorities are unchanged.
- Events of the types in `schedulerDueGateTypes` are held in RAM (the same jobID with a new lease replaces the old entry). After `start()` settles (line `scheduler due gate: open (owners_ready) held=N types=...`, on error `owners_failed`, or a safety limit, see below) and after `schedulerDueGateReleaseDelayMs`, a pump releases them to the vendor: at most `schedulerDueGateBatch` per step, at most `schedulerDueGateMaxInFlight` in flight (until `ack`/`retry` or a rejected `validateLease`). A freed in-flight slot releases the next job immediately, so the rate depends on the `validateLease` -> `ack` time, not on the step interval. An entry for which the vendor never called the client (shutdown, scheduler restart) frees its slot after `schedulerDueGateUnseenReleaseMs`. An entry with less than `schedulerDueGateMinLeaseLeftMs` of lease left waits for a new lease (moved to the end of the queue, the pump takes the next one); one expired for longer than `schedulerDueGateStaleDropMs` is dropped (the worker sends it again). When empty: `scheduler due gate: drained released=... replaced=... staleDropped=... overflow=... openedAfter=...s drainMs=...`, then passthrough.
- Safety limit: `schedulerDueGateMaxHoldMs` after the first held event the gate checks whether `start()` still makes progress. Progress is a `schedule`/`cancel`/`list` call on the client during `start()`, a reply to such a call, such a call still in flight, or a late timer (>= 1 s, the main thread is busy with synchronous startup work). `validateLease`, `ack`, `retry` and `get` are not progress. With no `start()` running, or no progress, the line is `scheduler due gate: open (max_hold) ...`. With progress the gate logs `scheduler due gate: max_hold deferred held=... startMs=... calls=... ownerPending=... liveIdleMs=... lateMs=... hardInMs=...` and keeps holding; a check every 5 s opens it with `open (max_hold) ... deferredMs=...` after `schedulerDueGateIdleMs` with no progress. `schedulerDueGateMaxHoldHardMs` after the first held event it opens without conditions: `open (max_hold_hard) ... deferredMs=...`. `schedulerDueGateIdleMs=0` = always open at `schedulerDueGateMaxHoldMs`. A hard limit below `schedulerDueGateMaxHoldMs` is raised to it with a `WARN`.
- The gate never does `ack` or `retry`; job state stays in the vendor `scheduledJobs` (a restart in the middle loses nothing). Each 30 s of holding re-leases a held job and adds one `attempt` (+10 at 300 s, +20 at the default hard limit of 600 s). The vendor moves a job to dead-letter on `retry` at `attempt` 25, so a long hold leaves fewer retries for a job that fails after release.
- `0` = vendor behaviour. An empty type list = gate off (`scheduler due gate: off ...`). Out-of-range values are clamped with a `WARN`. Runtime not wrapped = `DRIFT: productionSchedulerRuntime.createProductionSchedulerRuntime ... due gate inactive (vendor dispatch)`.

| Key | Env | Default |
|---|---|---|
| `schedulerDueGate` | `HOTPATH_SCHEDULER_DUE_GATE` | `true` |
| `schedulerDueGateTypes` | `HOTPATH_SCHEDULER_DUE_GATE_TYPES` | `ess.settlement,sovereignty.campaign-tick` (<= 16, no `*`) |
| `schedulerDueGateReleaseDelayMs` | `HOTPATH_SCHEDULER_DUE_GATE_RELEASE_DELAY_MS` | `30000` (0..600000) |
| `schedulerDueGateMaxHoldMs` | `HOTPATH_SCHEDULER_DUE_GATE_MAX_HOLD_MS` | `300000` (10000..1800000) |
| `schedulerDueGatePumpIntervalMs` | `HOTPATH_SCHEDULER_DUE_GATE_PUMP_INTERVAL_MS` | `100` (10..5000) |
| `schedulerDueGateBatch` | `HOTPATH_SCHEDULER_DUE_GATE_BATCH` | `8` (1..256) |
| `schedulerDueGateMaxInFlight` | `HOTPATH_SCHEDULER_DUE_GATE_MAX_IN_FLIGHT` | `2` (1..64) |
| `schedulerDueGateMinLeaseLeftMs` | `HOTPATH_SCHEDULER_DUE_GATE_MIN_LEASE_LEFT_MS` | `10000` (0..29000) |
| `schedulerDueGateStaleDropMs` | `HOTPATH_SCHEDULER_DUE_GATE_STALE_DROP_MS` | `120000` (1000..600000) |
| `schedulerDueGateMaxHeld` | `HOTPATH_SCHEDULER_DUE_GATE_MAX_HELD` | `100000` (1000..1000000) |
| `schedulerDueGateUnseenReleaseMs` | `HOTPATH_SCHEDULER_DUE_GATE_UNSEEN_RELEASE_MS` | `10000` (1000..600000) |
| `schedulerDueGateIdleMs` | `HOTPATH_SCHEDULER_DUE_GATE_IDLE_MS` | `60000` (0..600000) |
| `schedulerDueGateMaxHoldHardMs` | `HOTPATH_SCHEDULER_DUE_GATE_MAX_HOLD_HARD_MS` | `600000` (60000..1800000) |

## Startup stall watch

Flag `stallWatch` (`HOTPATH_STALL_WATCH`), **on by default**. During startup the world process main thread can be busy synchronously for minutes with no log line from that window, because everything the main thread logs appears only after the block.

- Starts once, in the world process (role `EVEJS_GAMESTORE_OWNER_ROLE=world`, set in `server/index.js` before the first `require`), on the first `Module._load` after the role is set. `*.worker.js` children (scheduler, wallet, edge) and worker threads do not start it. Line: `stallWatch: armed pid=... role=world thresholdMs=... windowMs=...`.
- The main thread writes a heartbeat to a `SharedArrayBuffer` every `stallWatchHeartbeatMs`. A watchdog thread (`lib/stallWatch.worker.js`, `execArgv: []`, no other mods) detects a gap >= `stallWatchThresholdMs` and **during the block** writes directly to stdout:
  - `stallWatch: stall gapMs=... phase=boot|owners|after_owners uptimeS=... last=<crumb>@-<age>s`,
  - `stallWatch: sample n=... frames: <function>@<file>:<line> < ...` (main thread stack sample through `node:inspector`, every `stallWatchSampleEveryMs`, at most `stallWatchMaxSamples` per block, `stallWatchFrames` frames). During a native synchronous call (SQLite, `Atomics.wait`) the sample has no frames: `sample n=... no-js (native or sync I/O) last=...`,
  - after the block: `stallWatch: stall ended gapMs=... samples=... phase=...`.
- The crumb (`last=`) is the last step of the scheduler client: `call:<command>:<type>`, `reply:<command>:<type>` (written before the vendor continues), `due:<type>`, `release:<type>`. Phase: `owners` during `productionSchedulerRuntime.start()`, then `after_owners`.
- Scheduler client timeline during `start()`: one line `scheduler owners: timeline startMs=... calls=... top: <command:type>=<n>@<from>-<to>s rt<max>ms, ...` (up to 12 entries). A round trip >= `schedulerOwnersSlowCallMs` logs `scheduler owners: slow call cmd=... label=... rtMs=... phase=...` (after the block). Works when the overdue job gate (`schedulerDueGate`) is on.
- The debugger is attached only during a block, and every pause ends with a resume. After `stallWatchWindowMs` from start the watchdog exits: `stallWatch: done stalls=... maxGapMs=... samples=...`. Mod stats line: `stallWatch stalls=... maxGapMs=... samples=...`.
- No `inspector` in Node = `stallWatch: no inspector - gaps only` (gaps and crumbs without stacks). Watchdog thread died = `stallWatch: worker exited code=...`, the server keeps running. `0` = no thread and no timer. `HOTPATH_STALL_WATCH_MAX_SAMPLES=0` = no debugger.

| Key | Env | Default |
|---|---|---|
| `stallWatch` | `HOTPATH_STALL_WATCH` | `true` |
| `stallWatchThresholdMs` | `HOTPATH_STALL_WATCH_THRESHOLD_MS` | `5000` (500..600000) |
| `stallWatchSampleEveryMs` | `HOTPATH_STALL_WATCH_SAMPLE_EVERY_MS` | `20000` (1000..600000) |
| `stallWatchMaxSamples` | `HOTPATH_STALL_WATCH_MAX_SAMPLES` | `40` (0..1000, 0 = no debugger) |
| `stallWatchFrames` | `HOTPATH_STALL_WATCH_FRAMES` | `12` (1..50) |
| `stallWatchWindowMs` | `HOTPATH_STALL_WATCH_WINDOW_MS` | `1800000` (60000..86400000) |
| `stallWatchHeartbeatMs` | `HOTPATH_STALL_WATCH_HEARTBEAT_MS` | `250` (50..5000) |
| `schedulerOwnersSlowCallMs` | `HOTPATH_SCHEDULER_OWNERS_SLOW_CALL_MS` | `10000` (0..600000, 0 = no line) |

## Owned sov hub echo mask

Flag `sovCaptureOwnedEchoSkip` (`HOTPATH_SOV_CAPTURE_OWNED_ECHO_SKIP`), **on by default**. On every start `sovCaptureState.reconcilePreparedSovereigntyCaptures` takes the campaign echo of an owned hub (`writeHubMetadata`: score 1, `controllingTeamID` = defender, no receipt) for a blocked winner (observed: 474 s of the `owners` phase). For every such hub it does a full sov table write, a structure write and a cyno jammer check, and the commit is rejected anyway at the epoch fence (`SOVEREIGNTY_CAPTURE_FENCE_CHANGED`). The next `writeHubMetadata` erases what the vendor wrote, so the cost returns on every start.

- Export wrapper on `sovState.listAllSovereigntySystemStates` (first load, because `sovCaptureState` destructures it) and a scope on the export `sovCaptureState.reconcilePreparedSovereigntyCaptures`. In scope, **only the first** list call returns clones without `entosisCapture` for hubs that meet all conditions: type 32458, capture is an object, no receipt, vendor `hasBlockedWinner`, `devFlags.sovereigntyOwnedHubCapture` is an object, `devFlags.sovereigntyCaptureEpoch` non-empty and different from the capture epoch. The vendor would never reach `completed: true` for such a hub. The vendor cache, other list calls and hubs with a `prepared` receipt are unchanged.
- One line per start: `sovCaptureEcho: masked=... scanned=... completed=... blocked=... failed=... errors=<code:n,...> ms=... sample=<system:hub,...>`. Stats line (printed only when it differs from the previous one): `sovCaptureEcho stats state=... masked=... calls=...`. Loaded line: `sovCaptureOwnedEchoSkip=on|off|disabled:<reason>`.
- Differences from the vendor: no writes of doomed receipts and `activeExecutorRequired` markers; masked hubs do not appear in `data.results`, `scannedCandidates`, `blocked`; no cyno calls and no fuel settlement for them (the next reader or the `sovereignty.hub-fuel` job settles it); a masked hub does not get a capture write with `scoringRate: 0, isBlocked: false`, so a rate saved before a restart during entosis stays until the next `writeHubMetadata` (the vendor projection and `ensureRuntime` zero it anyway without runtime links). The result the vendor reads (`data.completed`) is the same.
- Disable reasons: `late_wrap` (list wrapped after `sovCaptureState` loaded, or from the probe sweep), `list_not_called` (the vendor changed the loop), `order` (foreign list wrapper), `drift` (one of the 2 points missing), `error`. A disabled mask is a clean passthrough. `0` = nothing is wrapped.

| Key | Env | Default |
|---|---|---|
| `sovCaptureOwnedEchoSkip` | `HOTPATH_SOV_CAPTURE_OWNED_ECHO_SKIP` | `true` |

## Sov campaign boot skip

Flag `sovBootSkip` (`HOTPATH_SOV_BOOT_SKIP`), **on by default**. At start `sovCampaignState.reconcileSovereigntyCampaigns` runs `ensureOwnedHubVulnerability` and an awaited `scheduleCampaignTick` for every hub in the `secure` or `vulnerable` phase. A hub that already has a live `sovereignty.campaign-tick` job gets the same work from the job handler when the job fires, so the boot pass only repeats it.

- First-load export wrappers on `sovState.listAllSovereigntySystemStates` and `sovSpaceInterop.syncSovereigntyStructureRuntime` (both destructured by `sovCampaignState`) and an export wrapper on `reconcileSovereigntyCampaigns`. Before the call the wrapper reads `scheduled_jobs` once over a read-only connection. Only the list call made synchronously by the reconcile returns systems without the hubs that meet all conditions: type 32458, hub phase `secure` or `vulnerable`, campaign not `terminal-pending` and not `completed` with a result, and a job in state `scheduled` or `running` whose key is the vendor `buildCampaignTickJob(...).jobID` and whose payload `captureEpoch` equals the hub's. Mirror repair still gets the full system. Other list callers get the vendor list.
- One line per start: `sovBootSkip hubs=... skipped=... kept=... jobs=... readMs=... mode=on|dry-run`. A failed read (missing table, busy, no database path) logs `sovBootSkip: no filter (<reason>)` and runs the vendor path. Loaded line: `sovBootSkip=waiting|off|disabled:<reason>` (`waiting` until `sovCampaignState` loads and the wrappers attach; afterwards the state is `on` or `dry-run`).
- Probe (60 s after start, once game modules were seen): if the wrappers never attached (a renamed or moved `sovCampaignState.js`, `sovState.js` or `sovSpaceInterop.js`), one line `WARN sovBootSkip disabled: drift (DRIFT: not hooked: <modules>)` and the vendor path stays.
- Skipped hubs roll their window when the job fires after `owners_ready` (through the due gate) instead of during the boot.
- Mirror repair pacing (`sovBootSkipMirrorSliceMs`, default 250 ms). Without the awaited per-hub work the vendor loop runs `syncSovereigntyStructureRuntime` for every system back to back, and every mirror upsert that is written re-clones, re-normalizes and deep-compares the whole `structures` document. On a world with ~800 hubs that was one main-thread stall of ~30 s: no timers, no lease renewal, no flushes, then a burst of flushes. With the key above 0 the wrapper first runs the same vendor mirror sync (same options) for every system in slices of that many ms and yields to the event loop between slices. Inside the reconcile the vendor call for a system is answered with the presync result when the canonical system is deep-equal to the one that was synced; otherwise the vendor sync runs. The first failed or throwing sync stops the presync, and the vendor loop repeats that system and returns its error. Dry-run and `0` keep the unpaced path.
- Lines per start: `sovBootSkip mirror presync systems=... synced=... slices=... maxSliceMs=... totalMs=... sliceMs=...` plus, when `sharedStorePerfFix` publishes its mirror counters, `upserts skipped=... written=... passed=... (<reason>:<n>,...) errors=...`; after the reconcile `sovBootSkip mirror reuse reused=... resynced=... unused=...`.

| Key | Env | Default |
|---|---|---|
| `sovBootSkip` | `HOTPATH_SOV_BOOT_SKIP` | `true` |
| `sovBootSkipDryRun` | `HOTPATH_SOV_BOOT_SKIP_DRY_RUN` | `false` (count and log only) |
| `sovBootSkipBusyTimeoutMs` | `HOTPATH_SOV_BOOT_SKIP_BUSY_MS` | `2000` (0..30000) |
| `sovBootSkipMirrorSliceMs` | `HOTPATH_SOV_BOOT_SKIP_MIRROR_SLICE_MS` | `250` (0..5000, 0 = no presync) |

## Sov table single copy

Flag `sovStoreSingleCopy` (`HOTPATH_SOV_STORE_SINGLE_COPY`), **off by default**. `sovStore.mergeSovereigntyTableDefaults` deep-copies the whole sovereignty table and then copies every section (`alliances`, `systems`, `hubs`, `skyhooks`, `mercenaryDens`) again from that private copy. Every `readSovereigntyTable` and `writeSovereigntyTable` goes through it, so each sov read and write made two full copies of a table that is several MB on a large world. The patch keeps the first copy and drops the second; the result is the same structure as the vendor result.

- First-load export replacement of `mergeSovereigntyTableDefaults`, `readSovereigntyTable` and `writeSovereigntyTable` (all three, because the vendor read and write call the merge through the local binding). The replacements call the same `gameStore.read`/`write`, `SOVEREIGNTY_TABLE` and `cloneValue` instances that `sovStore` uses. `readSovereigntyTableUpdatedAt` and the other exports are untouched.
- Fingerprints (sha1) of `normalizeInteger`, `buildDefaultSovereigntyTable`, `mergeSovereigntyTableDefaults`, `readSovereigntyTable` and `writeSovereigntyTable` in `sovStore.js` are pinned. Another text, a missing seam, or `sovStore` already loaded when the hook is installed leaves the exports as they are and logs one line `WARN sovStoreSingleCopy disabled: drift|seam|late_wrap (...)`. Probe (60 s after start, once game modules were seen): flag on but `sovStore` never patched gives `WARN sovStoreSingleCopy disabled: drift (not hooked: sovStore)`.
- Stats line every `statsLogMinutes`: `stats sovStoreSingleCopy state=on|off|disabled reads=... writes=... merges=...` (`merges` counts external calls of the merge export; `waiting` until `sovStore` loads). Loaded line: `sovStoreSingleCopy=waiting|off|disabled:<reason>`.

| Key | Env | Default |
|---|---|---|
| `sovStoreSingleCopy` | `HOTPATH_SOV_STORE_SINGLE_COPY` | `false` |
| `sovStateWriteNoCopy` | `HOTPATH_SOV_STATE_WRITE_NO_COPY` | `false` |

Flag `sovStateWriteNoCopy` (`HOTPATH_SOV_STATE_WRITE_NO_COPY`), **off by default**, works only with `sovStoreSingleCopy` on (otherwise one line `WARN sovStateWriteNoCopy needs sovStoreSingleCopy`). `sovState` always writes its own cached table, which after the first write is the same object as the gameStore cache, so the copy in its `writeSovereigntyTable` isolates nothing. For `sovState.js` only, the hook returns the `sovStore` exports with a `writeSovereigntyTable` that builds a new root and `_meta` and keeps the sections by reference; every other module gets the shared exports.

- One behavior change: a system or alliance record that `getSystemState` returned before a sov write still points into the live table after the write (the vendor copy detached it). A caller that kept such a record across a write and changed it later would change sov state without a write. No vendor caller does that in EveJS 261130.2.
- Fingerprints (sha1) of `hydrateTable`, `ensureLoaded`, `persist`, `commitSovereigntyCommandNodeCapture`, `markSovereigntyCampaignDestroyedNotificationDelivered`, `commitSovereigntyStructureDestruction` and `wipeAllSovereigntyState` in `sovState.js` and the count of `writeSovereigntyTable(` calls (8) are pinned. Another text gives `WARN sovStateWriteNoCopy disabled: drift (...)` and `sovState` gets the copying write. Probe: `sovStore` patched but `sovState` never hooked gives `WARN sovStateWriteNoCopy disabled: drift (not hooked: sovState)`.
- Stats line: `stats sovStateWriteNoCopy state=on|waiting|disabled writes=...`. Loaded line: `sovStateWriteNoCopy=off|waiting|on|disabled:<reason>`.

## Fit graph cache

Flag `fitGraphCache` (`HOTPATH_FIT_GRAPH_CACHE`), **off by default**. `fitGraph.buildFitGraphFromContext` builds the whole Dogma graph of a fit on every call: weapon cycles (twice per cycle), module attributes, drones and fighters. The cache keeps built graphs keyed by the fit content and shares them between calls, so a repeated fit costs a key and a lookup instead of a build. Idea after the EveJS community patch `fit-graph-cache-261130.2` by Critta (see `CREDITS.md`); the code here is written from scratch.

- First-load export replacement of `buildFitGraphFromContext` in `services/dogma/evaluator/fitGraph.js` (`liveModuleAttributes` destructures it at load time). `fitGraph.js` or `liveModuleAttributes.js` already loaded when the hook is installed gives `disabled:late_wrap` and the export stays the vendor one.
- Key: ship, hull type, structure flag, base attribute overrides, security status, every fitted and hidden modifier item (`itemID:typeID:flagID:categoryID:online:customInfo`), owned drones and fighters, the module states and the other builder options, and the skill levels. Calls with `options.character`, with live implants (`charID > 0`), with an option the cache does not know, or with a value it cannot key go to the vendor unchanged and are counted in `bypass`.
- The shared graph is read-only. `setItemState` on the returned graph records the state change and the next value read switches to the cached graph for those states; `addItem`, `addLiteralModifier`, `startEffects` or any other graph function make a private copy first (`detach`).
- Census before arming (file text, no require): the `options.<name>` and `context.<field>` reads of `buildFitGraphFromContext` must equal the keyed lists, and `createDogmaGraph` must still return the read functions, `setItemState` and `items`. A difference gives `disabled:drift` with the names and the export stays the vendor one.
- `HOTPATH_FIT_GRAPH_CACHE_DRY_RUN=1` counts keys and hits but always returns a fresh build. `HOTPATH_FIT_GRAPH_CACHE_VERIFY=1` rebuilds every N-th hit (`HOTPATH_FIT_GRAPH_CACHE_VERIFY_SAMPLE`) and compares `getAttributes` of every item; one mismatch gives `disabled:stale` and from then on every call goes to the vendor.
- Memory: about 0.3-0.5 MB per entry, so 256 entries is roughly 80-125 MB. Nothing is stored on disk; a restart starts empty.
- Loaded line: `fitGraphCache=off|waiting|armed|dry-run|verify|disabled:<reason>`. Stats line every `statsLogMinutes`: `fitGraphCache: state=... hits=... builds=... hitRate=...% entries=... evictions=... resolves=... detach=... bypass=character:n,implants:n,option:n(<names>),keyError:n keyMicrosAvg=... verify=ok:n/mismatch:n`.

| Key | Env | Default |
|---|---|---|
| `fitGraphCache` | `HOTPATH_FIT_GRAPH_CACHE` | `false` |
| `fitGraphCacheDryRun` | `HOTPATH_FIT_GRAPH_CACHE_DRY_RUN` | `false` |
| `fitGraphCacheVerify` | `HOTPATH_FIT_GRAPH_CACHE_VERIFY` | `false` |
| `fitGraphCacheVerifySample` | `HOTPATH_FIT_GRAPH_CACHE_VERIFY_SAMPLE` | `1` (1..1000) |
| `fitGraphCacheMaxEntries` | `HOTPATH_FIT_GRAPH_CACHE_MAX` | `256` (16..4096) |
| `fitGraphCachePerHost` | `HOTPATH_FIT_GRAPH_CACHE_PER_HOST` | `48` (4..512) |

## Fitting snapshot per ship

Flag `fittingSnapshotShipScope` (`HOTPATH_FITTING_SNAPSHOT_SHIP_SCOPE`), **off by default**. `fittingRuntime.getShipFittingSnapshot` keeps one snapshot per pilot, ship and fitting mode, but a snapshot counts as current only until the global `dogmaInvalidationVersion` moves. That counter moves whenever any ship anywhere fits, unfits, loads or onlines a module, or any pilot changes implants or boosters, so on a busy server cargo moves (`invBrokerService._calculateCapacity`), module activation and NPC materialization rebuilt their snapshots again and again.

- With the flag on, a snapshot that is out of date only because of that counter (skills and expert systems unchanged) is checked against a print taken right after it was built: the call arguments (without `reason`), the stored ship row, every row in a fitting slot or among the hidden modifiers of that ship (with charges and quantities), the pilot's implants, boosters and security status, and the staff attribute overrides of the ship and those rows. Equal print: the snapshot is kept and marked current, so the vendor returns it. Any difference: the vendor rebuilds it as before.
- The print covers every input the counter stands for, and more, so the kept snapshot has the content the vendor would build at that moment. Pilots with boosters always get a rebuild (a booster runs out without a write). This holds only while the print covers every input the builder reads: an input outside the print would be refreshed by the vendor at the next counter move caused by any ship, but by the mod only when that ship's own print changes. Every file the builder reaches is pinned whole (below), so a server update that changes any of them gives `disabled:drift`. The VERIFY mode checks the print in a running game.
- Only the snapshot's `version`, `builtAt` and `reasons` differ from a rebuild. No vendor code reads them except the diagnostics command.
- First-load export replacement of `getShipFittingSnapshot` and `refreshShipFittingSnapshot` in `_secondary/fitting/fittingRuntime.js` (ten modules destructure them at load time). Already loaded when the hook is installed: `disabled:late_wrap`.
- Fingerprints (sha1 of the whole file, line endings normalized) of 129 `server/src` files are pinned: every file that holds a function reachable by static calls from `getShipFittingSnapshot`, `refreshShipFittingSnapshot` and `peekShipFittingSnapshot`, plus `boosterRuntime.js`, which moves the counter when a booster runs out. A change in any of them, even one that does not touch the snapshot, gives `disabled:drift` and the exports stay the vendor ones. After a server update the list has to be pinned again. The check reads about 3 MB once, when `fittingRuntime.js` is first loaded.
- `HOTPATH_FITTING_SNAPSHOT_SHIP_SCOPE_VERIFY=1` rebuilds every snapshot that would be kept, compares the content and returns the fresh one; one mismatch gives `disabled:stale`.
- Loaded line: `fittingSnapshotShipScope=off|waiting|on|verify|disabled:<reason>`. Stats line every `statsLogMinutes`: `stats fittingSnapshotShipScope state=... calls=... stale=... reused=... changed=call:n,ship:n,rows:n,character:n,overrides:n unprinted=... boosters=... verify=ok:n/mismatch:n`.

| Key | Env | Default |
|---|---|---|
| `fittingSnapshotShipScope` | `HOTPATH_FITTING_SNAPSHOT_SHIP_SCOPE` | `false` |
| `fittingSnapshotShipScopeVerify` | `HOTPATH_FITTING_SNAPSHOT_SHIP_SCOPE_VERIFY` | `false` |

## Bounty list cache

Flag `bountyListCache` (`HOTPATH_BOUNTY_LIST_CACHE`), **on by default**. The client calls `bountyProxy.GetBountiesAndKillRights` (and `GetBounties`) with an empty target list after kills. For an empty list the vendor reads the whole `characters` table, collects every character, corporation and alliance ID, and builds one bounty entry per owner, cloning each character record twice. On a world with many characters that took 0.4-1.4 s per call. The cache keeps the bounty list of that answer and returns a copy until the data behind it changes.

- Only calls whose target list is empty (missing, `null`, `[]`, an empty set, also in the form the game client sends it, or an empty marshal list) are cached: the list is walked the same way as in the vendor and no owner ID is found. Any non-empty target list goes to the vendor unchanged and is counted in `passthrough`.
- Key: the session character, corporation and alliance (the vendor adds them to the list). An entry is valid while the root object and the gameStore write generation (`getTableWriteGeneration`) of `characters`, `playerBounties`, `corporations` and `alliances` are the same as when it was built; any write, removal or reload of `playerBounties`, `corporations` or `alliances` makes the next call a miss. No timer.
- When only `characters` changed, one pass without copying records compares what the answer takes from that table: the character IDs, their order, `corporationID` and `allianceID`. If they are equal, the entry stays and takes the new version (`kept`), so a balance, standing or skill point write costs about 1 ms instead of a full scan. Any difference, or a write that lands during the pass, is a miss. One compact copy of these columns is shared by all entries built from the same data.
- Kill rights are never cached: on a hit `GetBountiesAndKillRights` still runs the vendor handler with a one-element target list `[0]` (no owner scan) and the real kill-right arguments, then puts a copy of the cached bounty list in place of the first element. The answer has the same structure and values as the vendor answer; every hit returns a fresh copy.
- First load of `services/bounty/bountyProxyService.js` wraps both handlers on the service prototype (an already loaded service is wrapped at once). Before arming, fingerprints (sha1) of the empty-list path in `bountyProxyService.js` (`collectRequestedIds`, `extractIdList`, `buildBountyPayload`, `buildBountyPayloadFromPool`, `buildBountyEntries`, `buildKnownBountyOwnerIds`, `resolveRequestedBountyIds` and the two handlers), in `playerBountyState.js` (`readState`, `readCorporationRecord`, `readAllianceRecord`, `inferOwnerKind`, `resolveOwnerAffiliation`, `normalizePool`, `getPool`, `getPools`, `toInteger`, `TABLE_NAME`) and in `characterState.js` (`readCharacters`, `getCharacterRecord`, `readSharedCharacterRecord`, `normalizeCharacterRecord`, `reconcileCharacterLocationFromActiveShip`, `CHARACTERS_TABLE`) are checked. Another text gives `WARN bountyListCache disabled: drift (...)` and the handlers stay the vendor ones. Probe: flag on, game modules seen and the service never wrapped gives `WARN bountyListCache disabled: drift (not hooked: bountyProxyService)`.
- `HOTPATH_BOUNTY_LIST_CACHE_PARITY=1` also runs the vendor handler on every hit and compares the JSON; one difference gives `disabled:parity` and the vendor answer (measurement runs only).
- An error while answering from the cache returns the vendor answer and gives `disabled:error`.
- Memory: one bounty list per session key (about the size of the answer, 135 KB on the measured world). Nothing is stored on disk.
- Loaded line: `bountyListCache=off|waiting|on|disabled:<reason>`. Stats line every `statsLogMinutes`: `stats bountyListCache state=... hits=... misses=... stale=... staleBy=characters:...,playerBounties:...,corporations:...,alliances:... kept=... passthrough=... entries=... evictions=... missMaxMs=... parityChecks=...` (`stale` counts misses where an entry existed but its data had changed, `staleBy` which tables had changed; `kept` counts hits that survived a `characters` write).

| Key | Env | Default |
|---|---|---|
| `bountyListCache` | `HOTPATH_BOUNTY_LIST_CACHE` | `true` |
| `bountyListCacheMaxEntries` | `HOTPATH_BOUNTY_LIST_CACHE_MAX` | `32` (1..1024) |
| `bountyListCacheParityCheck` | `HOTPATH_BOUNTY_LIST_CACHE_PARITY` | `false` |

## Drone attribute reuse

Flag `droneAttributeReuse` (`HOTPATH_DRONE_ATTRIBUTE_REUSE`), **on by default**. On every tick of a player drone that attacks or mines, `droneRuntime.applyDroneOperationalEntityAttributes` writes the same ten numbers to the drone and copies its whole attribute map again, even when nothing changed. With 90 attacking drones that was about a fifth of the tick's main thread CPU and half of the minor garbage collections. The call now returns at once when writing would change nothing.

- The vendor resolves the attribute map first, as before. The write is skipped only when that map is the same object as at the last write (the vendor builds a new one after a change of skills, fit, implants, boosters or active modules, and for every call with weather or projected effects), and mass, inertia, speed, align time, acceleration time, agility, shield, shield recharge, armor and structure still hold the values written then. The mass a drone takes from its type data (its map has none) is read again on every call and must be the same too. The drone's attribute copy must also be the object written then, with the cloak stabilization strength (the one attribute EveJS writes into such a copy on a ship) unchanged. A field changed by anyone else is therefore written again in the same tick as in the vendor.
- `droneDogma.resolveHomefrontForDroneWeather` joins the path of `homefrontHooks.js` once instead of on every call. The checks of the loaded module stay.
- Both files get their change at first load, in memory, on the same lines. The hook sits on module compilation, so it works on the vendor text and on the text already changed by `soloProgressionBalance`, whichever mod is loaded first.
- Before the first change, fingerprints (sha1) are checked: `isDroneEntity`, `applyDroneOperationalEntityAttributes` (`droneRuntime.js`), `buildDroneOperationalAttributes`, `resolveHomefrontForDroneWeather`, `resolveDroneOperationalAttributes` (`droneDogma.js`), `createDroneOperationalMotionCommand` (`space/destiny/commands/drone.js`). Another text gives `WARN droneAttributeReuse disabled: drift (...)` and the files load unchanged. If one of them was loaded before this mod: `disabled: late_load`.
- With `soloProgressionBalance` installed, mining drones gain nothing: that mod scales their attributes into a new map on every call, so the write is never skipped. Their result is the vendor's. Attacking drones are skipped as usual.
- Loaded line: `droneAttributeReuse=off|waiting|on|disabled:<reason>`. Stats line every `statsLogMinutes`: `stats droneAttributeReuse state=... skipped=... applied=...`. `skipped` near 0 after a fight with attacking drones means that the reuse does not work.

## Receipt-only item writes

Flag `receiptOnlyWrite` (`HOTPATH_RECEIPT_ONLY_WRITE`), **on by default**. The item table also holds the receipts of grants and losses. A write that changes only receipts (the sweep of old wreck receipts at the first NPC loot after a server start, a grant that finds the item already there, a settled hazard death) told the rest of `itemStore.js` nothing about what changed. EveJS then dropped the index of all items, copied every item in the game into the scene's inventory copy, and rebuilt the index on the next read. With such a write both stay as they are, because no item row changed.

- A write counts as receipt-only when the caller names its changed paths and every path lies inside the receipt ledger. These are also the paths EveJS saves, so a write with any other path, or with none, goes the vendor way. Saving, receipts, the mutation version, character data and the notice to the customs inspection are the vendor's.
- `services/inventory/itemStore.js` gets the change at first load, in memory, on the same lines. Before that, fingerprints (sha1) are checked: `buildKnownChangedItemPaths`, `writeItems`, `publishSimulationInventoryMutation`, `createItemRowMutationPlan`, `completeSiteHazardDeathIdempotent`, `ensureItemIndexes`, `deleteIdempotentGrantReceipts`, `grantItemToOwnerLocationIdempotent` (`itemStore.js`), `replaceProjection`, `publishItemMutation`, `ensureInitialized` (`simulationInventoryProjection.js`). Another text gives `WARN receiptOnlyWrite disabled: drift (...)` and the file loads unchanged. If it was loaded before this mod: `disabled: late_load`.
- Loaded line: `receiptOnlyWrite=off|waiting|on|disabled:<reason>`. Stats line every `statsLogMinutes`, only when there were such writes: `stats receiptOnlyWrite state=... writes=... indexKept=...`.

## Slow scene tick report

Flag `slowTickLog` (`HOTPATH_SLOW_TICK_LOG`), **on by default**. Measurement only: `SpaceRuntime.tick` is called with the same `this`, arguments, result and exception. Every tick that takes at least `slowTickMs` gives one line with the numbers that tell the causes apart:

`slowTick verdict=MIXED reason=marking_threads wallMs=644 mainCpuMs=469 mainSysMs=12 waitMs=175 processCpuMs=2640 cores=4.1 gcMs=83 gcCount=1 gcMaxMs=83 markingMs=560 majorFaults=0 involuntarySwitches=41 scene=30000142 sceneMs=610 top=npc:320`

- `wallMs`: tick duration. `mainCpuMs`: CPU time of the main thread (`process.threadCpuUsage`), `mainSysMs`: its part spent in the kernel. `waitMs`: the difference, i.e. time when the main thread did not run. `runQueueMs`: the part of it when the thread was ready to run but got no core (`/proc/thread-self/schedstat`). Without that file (Windows, other systems) the field is absent. `processCpuMs` and `cores`: CPU time of all threads of the process, and that time divided by `wallMs`.
- `gcMs`, `gcCount`, `gcMaxMs`: garbage collection pauses inside the tick. `markingMs`: part of the tick during which V8 was marking the heap (from the start of incremental marking to the end of the major collection). V8 does part of the marking on the main thread between pauses and reports no pause for it, so a tick can be slow from marking with a small `gcMs`.
- `majorFaults`, `involuntarySwitches`: page reads from disk and preemptions of the whole process during the tick, Linux only. `scene`, `sceneMs`, `top`: the slowest scene and its longest section from the vendor tick summary. A value that this Node or system does not give is `n/a`.

A firm verdict is given only when the numbers prove it. Everything else is `MIXED`, and `reason` says what blocks a clear answer.

| Verdict | Condition | Meaning |
|---|---|---|
| `CPU_WAIT` | the main thread did not run for >= 50% of the tick, not counting time that could lie inside garbage collection pauses | the thread got no core, or it was blocked; see the reasons below |
| `GC` | pauses with the main thread running take >= 50% of the tick | garbage collection pauses |
| `JS` | the main thread ran in its own code, other threads used < 0.75 core, and pauses, waiting, marking and kernel time are < 25% each | game code; look at `scene` and `top` |
| `MIXED` | anything else | see the reasons below |

| `CPU_WAIT` reason | What it says |
|---|---|
| `no_core` | `runQueueMs` is >= 75% of `waitMs`: the thread was ready, but other threads or programs inside the same Linux system held the cores |
| `blocked` | `runQueueMs` is <= 25% of `waitMs`: the thread was not ready. It waited in a blocking call (disk, lock, child process) or for a memory page from disk (look at `majorFaults`) |
| `no_core_and_blocked` | in between: both took a visible part of the wait |
| `thread_waited` | the system does not give `runQueueMs`, so the wait cannot be split |
| `process_idle` | there is no CPU counter of the thread, but the whole process was idle |

Under WSL2 a core taken away by Windows is in none of these, because Linux does not see it (see `js_or_host_wait`).

| `MIXED` reason | What it says |
|---|---|
| `marking_threads`, `marking_active` | V8 was marking the heap during the tick. Marking runs mostly on other threads, so the tick can still be slow because of game code. To settle it, set `EVEJS_NODE_TRACE_GC` for the Docker server and recreate the container: `1` (default) prints every collection, `2` prints the time of every phase instead; without Docker add `--trace-gc` to the arguments of the server's `node` command (`NODE_OPTIONS` does not accept it). Each `Mark-Compact` line gives `+ X ms in N steps`, the marking time taken from the main thread |
| `gc_pause_waited` | a pause fills the tick, but the main thread mostly waited in it: too few free cores for the garbage collector |
| `js_or_host_wait`, `gc_or_host_wait` | the same numbers as `JS` or `GC`, but the server runs under WSL2 (Docker Desktop on Windows). When Windows takes the core away from the virtual machine, Linux bills that time as CPU of the thread, so waiting for the CPU cannot be told from work. To settle it, watch the CPU load on the Windows side during the fight. The loaded line then says `hostWait=hidden` |
| `part_wait`, `part_gc`, `kernel_time` | waiting, pauses or kernel time take a visible part of the tick |
| `other_threads_busy` | other threads of the process were busy without marking |
| `no_thread_cpu`, `no_process_cpu`, `no_gc_data`, `no_wall_time`, `cpu_clock_too_coarse` | a number is missing, or the tick is shorter than 8 steps of the Windows CPU clock (125 ms) |

- Garbage collection entries arrive after the tick, so the line is written about 100 ms later, outside the tick. Its position in the log can be after lines of the next tick.
- A tick below the threshold writes nothing. It costs two CPU counters, one read of the run queue file (Linux) and two clock reads: about 50 µs per tick at 10 ticks per second in the Docker image, i.e. 0.05% of one core. About half of it is the run queue file.
- At most `slowTickMaxLinesPerMinute` lines per minute; the next line then carries `suppressed=<n>`. Verdicts are counted for every slow tick.
- Stats line every `statsLogMinutes`: `stats slowTick ticks=... slow=... CPU_WAIT=... GC=... JS=... MIXED=... reasons=<reason>:<count>,... maxMs=... thresholdMs=... suppressed=... errors=...`.
- An error while measuring logs one `WARN slowTick measurement error`, the tick runs as usual and the failed counter shows `n/a`. Loaded line: `slowTickLog=on ms=... maxLinesPerMinute=...`. Probe symbol: `SpaceRuntime.tick#slowTick`; missing = `DRIFT` and `; slowTickLog disabled: drift`.

| Key | Env | Default |
|---|---|---|
| `slowTickLog` | `HOTPATH_SLOW_TICK_LOG` | `true` |
| `slowTickMs` | `HOTPATH_SLOW_TICK_MS` | `250` (20..60000) |
| `slowTickMaxLinesPerMinute` | `HOTPATH_SLOW_TICK_LINES_PER_MINUTE` | `20` (0..600, 0 = stats line only) |

## Dungeon authority boot cache

Flag `authorityCache` (`HOTPATH_AUTHORITY_CACHE`), **on by default**. At start `dungeonAuthority.buildCache` reads and clones the `dungeonClientContent` and `dungeonAuthority` tables (`readCoreDungeonAuthorityPayload`) and resolves every installed content pack (`applyDungeonContentPacks`, which also reads `npcProfiles` for Anomic missions). The result depends only on those data files, the vendor code and the installed packs, so the mod keeps it in a v8 file and restores it at the next start.

- First-load export wrappers on `dungeonAuthorityPayload.readCoreDungeonAuthorityPayload` and `contentPackManager.applyDungeonContentPacks`. Both are installed or neither. `moonOreAnomalies` loads later and wraps our `applyDungeonContentPacks`, so its overlay still runs on every start on top of the cached result. If its marker is already on the manager when we wrap, the feature logs `DRIFT` and stays off.
- Only the first argument-free `readCoreDungeonAuthorityPayload()` in the process (the authority build) is handled. It computes the static key: data file fingerprints (`sha256` or `stat`), a hash of `server/src/contentPacks/**` and the other vendor files the apply step reaches, `server/package.json`, the vendor `contentPackCompatibility()`, the Node major and the mod version. When the manifest matches, it returns a placeholder instead of reading the tables. Calls with options (preflight, doctor, resource binding) always go to the vendor.
- The apply wrapper compares the pack receipts (`id`, `version`, `packSha256`, `payloadSha256` from each loaded pack's validation, in load order) and on a match deserializes the file, checks its size and SHA-256, and re-marks the installed Security mission templates with the vendor `markInstalledSecurityMissionBinding`. Any mismatch or read error runs the vendor read and apply and rewrites the file. A placeholder is returned only when the current `applyDungeonContentPacks` export is our wrapper or the `moonOreAnomalies` wrapper.
- The file is written only when the result's `meta.installedContentPacks` equals the pack receipts. Write: `authority-<hash16>.v8` then `authority-cache.json`, each through a temp file, `fsync` and `rename`. A failed write removes its temp file; at start and after each write, temp files of this pid, of a dead pid, or older than `authorityCacheTmpMaxAgeMin` are removed. Directory: `EVEJS_DATA_ROOT/mods/hotPathPerf/authority-cache`.
- One line per start: `authorityCache hit|miss reason=<...> readMs=<t> bytes=<n>` (a miss adds `writeMs=` or `write=skip:<why>`). `HOTPATH_AUTHORITY_CACHE_VERIFY=1` also runs the vendor path on a hit and logs `authorityCache verify match|mismatch`; a mismatch deletes the file and returns the vendor result. Loaded line: `authorityCache=on|verify|off|disabled:<reason>`.

| Key | Env | Default |
|---|---|---|
| `authorityCache` | `HOTPATH_AUTHORITY_CACHE` | `true` |
| `authorityCacheVerify` | `HOTPATH_AUTHORITY_CACHE_VERIFY` | `false` |
| `authorityCacheHashMode` | `HOTPATH_AUTHORITY_CACHE_HASH` | `sha256` (`sha256` or `stat`) |
| `authorityCacheKeepFiles` | `HOTPATH_AUTHORITY_CACHE_KEEP` | `1` (1..4) |
| `authorityCacheMaxMb` | `HOTPATH_AUTHORITY_CACHE_MAX_MB` | `2048` (64..8192) |
| `authorityCacheTmpMaxAgeMin` | `HOTPATH_AUTHORITY_CACHE_TMP_MAX_AGE_MIN` | `60` (1..10080) |
| `packFactsDrop` | `HOTPATH_PACK_FACTS_DROP` | `true` |

### Pack facts drop

Flag `packFactsDrop` (`HOTPATH_PACK_FACTS_DROP`), **on by default**. The `dungeonClientContent` table carries eleven `generatedPack*` fields (client facts for the content packs). Only `contentPacks/generated*Binding.js` reads them, while `applyDungeonContentPacks` merges the packs; the server then keeps them in memory for nothing.

- Export wrapper on `contentPackManager.applyDungeonContentPacks`, under the authority cache and the `moonOreAnomalies` overlay: the vendor merge runs on the full payload, the result is returned without the eleven fields. The input is not changed, and all templates and indexes are the same. A later build reads the fields from the data files again.
- With the authority cache on, the list of dropped fields is part of the cache key. The first start after the update rebuilds the cache file once; later starts hit the new, smaller file. Switching the flag also gives one rebuild.
- Before wrapping, the mod compares fingerprints of `dungeonAuthority.js`, `dungeonAuthorityPayload.js` and the merge functions. Any difference logs `WARN packFactsDrop disabled: drift (changed: ...)` and the vendor payload stays complete. Loaded line: `packFactsDrop=on|off|disabled:<reason>`; `packFactsDrop: armed` when the manager is wrapped.

## Dungeon runtime read cache and preload skip

Flags `dungeonReadCache` (`HOTPATH_DUNGEON_READ_CACHE`) and `preloadSkip` (`HOTPATH_PRELOAD_SKIP`), **on by default**. The `dungeonRuntimeState` preload rebuilds every row from a typed view over about 40 child tables. The mod keeps the view text of each instance row in its own SQLite file and serves it at the next start when the instance root row has not changed.

- Export wrapper on `sqliteStore.loadExistingRows` (index.js calls it through the module object). Only the first `dungeonRuntimeState` call in the process is handled; later calls go to the vendor.
- In one read snapshot of a read-only connection: the schema key (`user_version`, `application_id`, the `sqlite_master` text of the view and every table and view it reads, `server/package.json` version) must equal the cache key; the row list comes from the root tables named in the view, in view order (`row_id` per root). A row is served from the cache when the SHA-1 of its whole root row (with `subtree_digests`) equals the cached one. A root without digests, or with `subtree_digests` NULL, is always read from the view. Misses are point reads from the view. `dungeonReadCacheVerifySample` random hits are read again and compared as text; any difference deletes the cache file and the vendor read runs.
- Cache file: `EVEJS_DATA_ROOT/mods/hotPathPerf/dungeon-read-cache.sqlite` (WAL, tables `meta` and `rows(key, fp, json)`).
- Refresh: after `owners_ready` plus `dungeonReadCacheStartDelayMs`, a worker thread (only in the process whose preload used the wrapper) reads the rows whose fingerprint changed or is missing, in batches of `dungeonReadCacheBatch` with `dungeonReadCachePauseMs` between them. Each batch reads fingerprints and view text in one world snapshot, then writes the cache in one transaction, so each key is consistent. The schema key is written only after the last batch. It also re-reads `dungeonReadCacheVerifySample` unchanged rows; a difference logs `ERROR dungeonReadCache refreshMismatch=<n>`, deletes the file and turns the feature off until restart.
- `preloadAll` wrapper: during the synchronous call, `fs.readdirSync` of the gameStore data directory leaves out the tables in `preloadSkipTables`. The tables load on their first read (`ensureCached`). The authority build reads them from the data files, not from the gameStore cache. The other eight tables of the default list are read by game modules before the preload; the vendor preload parses them again and both copies stay in memory. Left out of the preload, the first copy is the only one, and it is the one the game already uses.
- Lines: `dungeonReadCache rows=<n> hits=<h> misses=<m> noDigest=<z> verify=<k>/<ok> ms=<t>` (or `dungeonReadCache: vendor read (<reason>)`), `dungeonReadCache refresh written=... removed=... verified=...`, `preloadSkip tables=<list>`. Loaded line: `dungeonReadCache=on|off|disabled:<reason>, preloadSkip=on|off|disabled:<reason>`.

| Key | Env | Default |
|---|---|---|
| `dungeonReadCache` | `HOTPATH_DUNGEON_READ_CACHE` | `true` |
| `dungeonReadCacheVerifySample` | `HOTPATH_DUNGEON_READ_CACHE_VERIFY_SAMPLE` | `64` (0..4096) |
| `dungeonReadCacheBatch` | `HOTPATH_DUNGEON_READ_CACHE_BATCH` | `200` (10..5000) |
| `dungeonReadCachePauseMs` | `HOTPATH_DUNGEON_READ_CACHE_PAUSE_MS` | `50` (0..5000) |
| `dungeonReadCacheStartDelayMs` | `HOTPATH_DUNGEON_READ_CACHE_START_DELAY_MS` | `60000` (0..3600000) |
| `dungeonReadCacheBusyTimeoutMs` | `HOTPATH_DUNGEON_READ_CACHE_BUSY_MS` | `5000` (0..30000) |
| `dungeonReadCacheWorkerHeapMb` | `HOTPATH_DUNGEON_READ_CACHE_WORKER_HEAP_MB` | `512` (64..4096, old-space limit of the refresh worker) |
| `dungeonReadCachePackSize` | `HOTPATH_DUNGEON_READ_CACHE_PACK_SIZE` | `500` (50..5000 keys per point-read statement) |
| `preloadSkip` | `HOTPATH_PRELOAD_SKIP` | `true` |
| `preloadSkipTables` | `HOTPATH_PRELOAD_SKIP_TABLES` | `dungeonClientContent,dungeonAuthority,explorationAuthority,itemTypes,npcHostileUtilities,shipDogmaAttributes,skillTypes,solarSystems,stargates,stations` (your own list replaces it) |

## Boot timeline

Flag `bootTimeline` (`HOTPATH_BOOT_TIMELINE`), **on by default**. When the overdue job gate sees the end of `productionSchedulerRuntime.start()` (`after_owners`, right before `owners_ready`), the world process logs one line:

`bootTimeline loadersS=<a> sqliteOpenS=<b> leaseS=<c> recoverS=<d> authorityS=<e> preloadS=<f> ownersS=<g> totalS=<h> unaccountedS=<i>`

- All values are seconds of `process.uptime()`; `-` = the step was not seen.
- `loadersS`: from process start to the first of authority start, `preloadAll` start and `owners` (mod preloads and server module loading, including the early SQLite steps below).
- `sqliteOpenS`, `leaseS`, `recoverS`: the first call of `sqliteStore.init` (with the init hooks of other mods that wrap it earlier), `persistenceWorker.acquireOwner` + `startOwnerLease`, `persistenceWorker.recover`. `gameStore/index.js` calls them through the module objects in `ensureSqliteReady`; later calls are not timed.
- `authorityS`: first `readCoreDungeonAuthorityPayload` call to the return of the first `applyDungeonContentPacks` (needs `authorityCache`). The rest of `dungeonAuthority.buildCache` (sanitize, indexes) is not in it.
- `preloadS`: the first `gameStore.preloadAll` call. `ownersS`: `owners` to `after_owners` (needs `schedulerDueGate`).
- `unaccountedS`: `totalS` minus the union of all intervals above, so overlapping steps are not counted twice.
- Export wrappers only time the first call; later calls go straight to the vendor. `0` = no wrapper and no line. Loaded line: `bootTimeline=on|off`. A missing export logs `WARN bootTimeline: DRIFT <module>.<name> not timed`.

| Key | Env | Default |
|---|---|---|
| `bootTimeline` | `HOTPATH_BOOT_TIMELINE` | `true` |

## Cyno jammer broadcast only for systems with a session

Flag `cynoBroadcastSessionFilter` (`HOTPATH_CYNO_BROADCAST_SESSION_FILTER`), **on by default**. Every `structureState.persistStructures` calls `sovSuppressionState.broadcastCynoJammerChangesForStructureRows` for the changed systems. The vendor computes the cyno jammer state twice for each of them, and after any sov table change that means rebuilding the whole sov cache and settling fuel for all hubs. The result only goes to `broadcastCynoJammerChanged`, which returns 0 and sends nothing in a system without a session. The same path also loads every campaign tick.

- Export wrapper (in place; the only consumer, `structureState.maybeBroadcastCynoJammerStateChanges`, reads it from the module on every call) passes to the vendor only the `options.systemIDs` with >= 1 live session (`sessionRegistry.getSessions()`, `solarsystemid2 || solarsystemid`, as `getTargetSessions`), in the same order and with the same other options. An empty list = `0` without calling the vendor. Non-array `options.systemIDs` = clean passthrough.
- Accuracy: the returned sum and the order and content of the sent `OnCynoJammerChanged` are the same. For systems without a session only reads with no observable result are skipped: the lazy sov cache rebuild (the next reader does it), `settleAllHubFuel({forRead:true})` (amount from the wall clock; the `upgradesLastUpdatedMs` marker may be later) and a possible `warn` `[SovSuppression] POS cyno jammer check failed` or `Cyno jammer notification sync failed`.
- Stats line (only when there was a call in the window): `cynoBroadcast stats calls=... systems=... kept=... skipped=... noop=...`. Loaded line: `cynoBroadcastSessionFilter=on|off|disabled:<reason>`.
- Disable reasons: `sessions_error` / `sessions_shape` (`getSessions` throws or does not return an array), `drift` (no wrapper, or `sessionRegistry#cynoDeps` missing in the probe), `error`. A disabled filter is a clean passthrough. `0` = nothing is wrapped.

| Key | Env | Default |
|---|---|---|
| `cynoBroadcastSessionFilter` | `HOTPATH_CYNO_BROADCAST_SESSION_FILTER` | `true` |

## Incursion tale list memo

Flag `incursionTalesMemo` (`HOTPATH_INCURSION_TALES_MEMO`), **off by default**. Obsolete on EveJS 261115.2. On older builds every `incursionSystemEffects.context(systemID)` (ship modifiers, drone and weapon damage, dogma, bounty, cyno) goes through `incursionPresentation.forSystem` -> `activeTales` -> `getTales` -> `incursionLifecycle.listTales()` -> `incursionLifecycleStore.read()`, i.e. a `structuredClone` of the whole `incursionLifecycle` table (~157 KB) and a SHA-256 of every tale's policy, also in systems without an incursion (in one profile 2.6 s per 306 s).

- Wrappers on three presentation exports (`getTales`, `activeTales`, `forSystem`; the vendor calls them locally, hence all three) serve the list from a memo: one vendor `listTales()` call per table version, result deep-frozen, the `isPrepared` / `!terminal` / system filters applied as in the vendor on every call (new array). `buildSystemTalesDict` and the reconciler paths (`listTales` through lifecycle) stay with the vendor.
- Table version = identity of the root object `gameStore.read("incursionLifecycle", "/")` (root writes and load/recovery replace the object) + a generation bumped by the wrapper on `incursionLifecycleStore.mutate` (success, no change, exception). Reads during `mutate` go to the vendor. Vendor exceptions (`INCURSION_LIFECYCLE_STORE_RECOVERY_REQUIRED`, `INCURSION_FROZEN_POLICY_MISMATCH`) propagate without caching.
- SHA-1 fingerprint (LF): the whole `incursionPresentation.js` and `incursionLifecycleStore.js`, the `listTales` line, `validateTale` and the `store` line in `incursionLifecycle.js`. Different = `WARN incursionTalesMemo disabled: drift (...)`, exports not wrapped.
- Callers cannot change the memo (frozen; a write in strict mode throws `TypeError`). All current consumers of the presentation exports only read (the tests check the list).
- Incursion modules load lazily: until the target is seen, the probe appends `; incursionTalesMemo waiting` (no DRIFT) and the memo passes through to the vendor.
- Stats: `stats incursionTalesMemo state=... hits=... fills=... passthrough=... bumps=... fillMaxMs=... parityChecks=...` (`fills` is about the number of table changes, `hits` >> `fills`). Loaded line: `incursionTalesMemo=off|waiting|ready|disabled:<reason>`.
- Disable reasons: `drift`, `order` (foreign wrapper underneath), `error` (own error; that call goes to the vendor), `parity`, `obsolete`. A disabled memo is a clean passthrough; the `mutate` wrapper stays transparent.

| Key | Env | Default |
|---|---|---|
| `incursionTalesMemo` | `HOTPATH_INCURSION_TALES_MEMO` | `false` |
| `incursionTalesMemoParityCheck` | `HOTPATH_INCURSION_TALES_MEMO_PARITY_CHECK` | `false` |

## Bounty read without clones

Flag `bountyPoolRead` (`HOTPATH_BOUNTY_POOL_READ`), **off by default**. Obsolete on EveJS 261115.2. On older builds the client asks for pilot bounties from Local and the overview (`bountyProxy.GetBounties` / `GetBountiesAndKillRights`). For every ID the vendor calls `playerBountyState.getPool(null, id)`: a JSON clone of the whole bounty state (`readState`) and two JSON clones of the whole character record (`inferOwnerKind`, `resolveOwnerAffiliation` -> `getCharacterRecord`). Living New Eden identities are real character records, so in a Local full of its NPCs almost every ID takes the most expensive branch (one call took 1554 ms).

- Scope = one `Handle_GetBounties` / `Handle_GetBountiesAndKillRights` call (prototype wrapper; the handlers are synchronous, the scope does not outlive `return`, an exception clears it).
- In scope, `getPool(null, id)` gets the state read once per handler (vendor `_testing.readState`), and within the `getPool` window `getCharacterRecord(id)` returns the frozen `readSharedCharacterRecord` record (same cache/normalisation path as the vendor, no clone), memoised per ID for the handler. Kill rights, out-of-scope calls, `getPool` with the caller's own state and nested calls go to the original (clone).
- `getCharacterRecord` is wrapped on the FIRST load of `characterState` (`playerBountyState.js` destructures it). `playerBountyState` loaded earlier, or a wrap from the probe sweep = `disabled: late_wrap` (the wrapper stays transparent).
- SHA-1 fingerprint (LF): `readState`, `normalizeState`, `getPool`, `normalizePool`, `resolveOwnerAffiliation`, `inferOwnerKind`, `getCharacterRecord`, `readSharedCharacterRecord`, `buildBountyEntry`, `buildBountyEntries`. Different = `WARN bountyPoolRead disabled: drift (...)`, nothing wrapped.
- Parity (`bountyPoolReadParityCheck`): every pool is also computed by the vendor; a field difference = `disabled: parity` and the vendor result.
- Disable reasons: `drift`, `late_wrap`, `order` (foreign wrapper underneath), `parity`, `error`, `obsolete`.
- Stats (only windows with a handler call): `[hotPathPerf] stats bountyPoolRead state=... handlers=... ids=... idsMax=... stateReads=... charServed=... charMemoHits=... passthrough=... fallback=<reason:n,...|-> parityChecks=...`. Loaded line: `bountyPoolRead=on|disabled:<reason> parity=...`. After enabling, check `charServed > 0`.
- The probe requires 7 points `...#bountyScope`, `...#bountyDeps`, `playerBountyState.getPool#bountyPool`, `characterState.getCharacterRecord#bountyChar` (missing = `DRIFT` and `; bountyPoolRead disabled: drift`).

| Key | Env | Default |
|---|---|---|
| `bountyPoolRead` | `HOTPATH_BOUNTY_POOL_READ` | `false` |
| `bountyPoolReadParityCheck` | `HOTPATH_BOUNTY_POOL_READ_PARITY` | `false` |

## Corporation memo in career sync

Flag `careerStandingCorpMemo` (`HOTPATH_CAREER_STANDING_CORP_MEMO`), **off by default**. Obsolete on EveJS 261115.2. On older builds the career sync (`careerGoalGatewayService.runPendingCareerSyncs` -> `careerProgress.syncCharacter`) evaluates 4 `corporation-standing` thresholds. For every `mission-reward:*:standing` receipt and every change >= the threshold, `careerStandingSources.observe` calls `corporationState.getCorporationRecord`, and the vendor normalises the whole corporation table on every call (`ensureCorporationsInitialized`); in one profile 237 of 937 ms.

- Scope = one `careerStandingSources.observe` call (export wrapper; synchronous read, no write). In scope the first `getCorporationRecord(id)` goes to the vendor with full semantics; a repeat of the same ID gets the same object (also `null`). A vendor exception is not memoised. Out of scope and with extra arguments: vendor.
- SHA-1 fingerprint (LF): the whole `careerStandingSources.js` and the body of `getCorporationRecord`. Different = `WARN careerStandingCorpMemo disabled: drift (...)`, nothing wrapped.
- Parity (`careerStandingCorpMemoParityCheck`): every hit is also computed by the vendor; a difference = `disabled: parity` and the vendor result.
- Stats (only windows with traffic): `[hotPathPerf] stats careerStandingCorpMemo state=... observes=... calls=... vendorCalls=... hits=... parityChecks=...`. After enabling, check the ratio of `calls` to `vendorCalls`. Loaded line: `careerStandingCorpMemo=on|waiting|disabled:<reason> parity=...`.
- Probe: `corporationState.getCorporationRecord#corpMemo` is required; `careerStandingSources.observe#corpMemoScope` is lazy (the module loads on the first sync); before it loads: `; careerStandingCorpMemo waiting`.

| Key | Env | Default |
|---|---|---|
| `careerStandingCorpMemo` | `HOTPATH_CAREER_STANDING_CORP_MEMO` | `false` |
| `careerStandingCorpMemoParityCheck` | `HOTPATH_CAREER_STANDING_CORP_MEMO_PARITY` | `false` |

## Deferred retire of reprocessing receipts

Flag `reprocessingReceiptRetireDefer` (`HOTPATH_REPROCESSING_RECEIPT_RETIRE_DEFER`), **off by default**. After every reprocessing settlement `reprocessingSettlementState.retireOperationReceipts` calls `reprocessingItemCustody.retireReceipts(keys)`. The vendor removes the receipts with an `items` write without `indexDelta`: a full item projection publish, and the observer fan-out rebuilds the whole index (about 130 ms per settlement, inside the client call). The caller only logs the result.

- The wrapper collects the keys (`Set`) and immediately returns `{ success: true, removed: 0, removedReceiptKeys: [], deferred: n }`. After `reprocessingReceiptRetireDelayMs` the original runs once with all collected keys. Reaching `reprocessingReceiptRetireMaxPendingKeys` = flush immediately; gameStore shutdown (`registerShutdownHook`) = flush the rest.
- Flush failure: the keys are dropped without retry, one `WARN reprocessingReceiptRetireDefer flush failed ...` line per stats window. The vendor boot prune (`pruneFinishedOperationReceipts`) removes them, as it does today after a failed retire or a crash. The receipt ledger is larger by at most one window.
- SHA-1 fingerprint (LF): `retireReceipts` (custody) and `retireOperationReceipts` and `pruneFinishedOperationReceipts` (text of `reprocessingSettlementState.js` from disk). Different = `disabled: drift`. A foreign wrapper underneath = `disabled: order`. No parity mode (the same vendor function, just later).
- Stats: `[hotPathPerf] stats reprocessingReceiptRetireDefer state=... deferredCalls=... keys=... flushes=... flushMaxMs=... flushFailures=... pending=...`. Loaded line: `reprocessingReceiptRetireDefer=on|waiting|disabled:<reason> delayMs=... maxPendingKeys=...`.
- Probe: `gameStore#receiptRetireDeps` is required; `reprocessingItemCustody.retireReceipts#defer` is lazy (`; reprocessingReceiptRetireDefer waiting` until the module loads).

| Key | Env | Default |
|---|---|---|
| `reprocessingReceiptRetireDefer` | `HOTPATH_REPROCESSING_RECEIPT_RETIRE_DEFER` | `false` |
| `reprocessingReceiptRetireDelayMs` | `HOTPATH_REPROCESSING_RECEIPT_RETIRE_DELAY_MS` | `30000` (1000..600000) |
| `reprocessingReceiptRetireMaxPendingKeys` | `HOTPATH_REPROCESSING_RECEIPT_RETIRE_MAX_PENDING_KEYS` | `20000` (100..200000) |

## EveJS version notes

### 261108.1

- **Abyssal career read and career combat ledger read: not needed.** Upstream reads only the rows it needs: `careerAbyssalSources.readRuns` -> `gameStore.readPersistedAbyssalInstances` (SQL, abyssal pockets only), `reconcileRun` -> a single `/instancesByID/<id>` entry; `itemStore.listPendingCareerCombatOutcomes` -> `gameStore.readPersistedPendingCareerCombatOutcomes` (SQL by character). With the flag on, the mod sees the new readers in the `sqliteStore`/`gameStore` exports and disables the fix: `WARN careerAbyssalRead disabled: obsolete (...)` / `WARN careerCombatItemsRead disabled: obsolete (...)`, nothing wrapped, no DRIFT. Leave the flags off.
- **Scheduler boundary:** `getUniversePersistentLifecycleBoundary` no longer calls `listInstancesByLifecycle` (scalar projection `dungeonRuntimeState.listUniversePersistentLifecycleEntries`, no clones). The active location index still works for the cache mgr and ice; the boundary measurement is unchanged.
- **Rock depletion coalescing:** the new reader `dungeon/missionMiningSettlement.js` rewrites the scene rocks from the record on every cycle (like AIR), and career locations with `populationHints.retailResourceRevision === 1` set the live rock state from the record at materialisation. Instances with a `spawnState.missionMining` journal or with that flag pass through (`passthrough=...,mission:n`). A patch that creates the mission journal takes that instance's buffer along (record map + buffer in the same write).
- **Drone persist coalescing:** `persistDroneEntityState` now calls `itemStore.updateInventoryItemSuccessOnly`, which internally calls the local `updateInventoryItem` (an export wrapper would not see it). The mod also wraps that export (point `itemStore.updateInventoryItemSuccessOnly#droneCoalesce`); after a real write it takes the base from `findItemById` and writes deferred movement with a full `updateInventoryItem`. That export missing when `droneRuntime` loads = `disabled: order`.
- `DungeonInstanceCacheMgrService.Handle_GetOreAnomaliesCountInRange(_args, session)`: the wrapper passes the arguments unchanged.
- Owner blueprint list: the 17+3 function fingerprint is unchanged on 261108.1.

### 261115.2

Upstream fixed some of the clones the mod patched. With the flag on, the mod recognises the fix in the vendor text and disables that fix (or part of it) as `obsolete`: nothing is wrapped, the probe shows no DRIFT, and the log shows one line `WARN ... disabled: obsolete (EveJS reads it itself: ...)`. These flags can stay off.

- **Owner blueprint list: obsolete.** `getStoredBlueprintState` and `getJobByID` read the live table object (`readTableView`/`readJobsView` in `industryRuntimeState.js`), so the list loop no longer clones tables per blueprint. A full clone remains only for the one-off lazy BPO write without a record.
- **Incursion tale list memo: obsolete.** `incursionLifecycleStore.readShared` keeps one frozen copy per table version (root identity + `getTableWriteGeneration`). `listTales` reads through it, and the policy hash of frozen values is memoised (`incursionFrozenValues.js`).
- **Bounty read: obsolete.** `bountyProxy.buildBountyEntries` calls `playerBountyState.getPools(ids)`, i.e. one `readState` per request. Nobody calls the `getPool` export any more, so the mod's `getCharacterRecord` window has nothing to cover. Two character record clones per ID (`resolveOwnerAffiliation`/`inferOwnerKind`) remain in the vendor.
- **Corporation memo in career sync: obsolete.** `careerStandingSources.standingEvidence` scans the history once per context and memoises the corporation classification per owner.
- **Read-only templates:** `hydrateSummary` (cache mgr `Handle_*` scopes), rotation (`requireTemplate(..., { readOnly: true })`) and the guide scope (`resolveTemplate` -> `getTemplateByIDReadOnly`) are `obsolete`. Each part has its own WARN line (`hydrate`/`rotate`/`guide disabled: obsolete`), and `status()` shows `hydrate`/`rotate`/`guide`. The adapter scope (`enrichSiteWithDungeonRuntime`, fingerprint unchanged) still works.
- **Dungeon instance ref:** `tickSceneSiteBehaviors` delegates to `tickSceneSiteBehaviorsInPass`, and the three anchor lines there read `getInstanceReadOnly`, so the anchors are `obsolete` (`WARN dungeonInstanceRef anchors disabled: obsolete`). The named callers still call `getInstance` (clone) and get the ref. The fingerprints of `tickSceneSiteBehaviors`, `resolveTemplate` and `getInstanceSnapshot` (`cloneInstanceSharingHints`, still a deep copy) are updated for 261115.2.
- **NPC wreck list:** the scoped consumer `listStoredDungeonNativeWreckIDs` calls `listNativeWrecksMatching`, so the scoped mode is `obsolete` (`WARN nativeWreckList scoped disabled: obsolete`). The global mode still works (`voidSystems`, `nativeNpcWreckService`, `sceneDisposal` call `listNativeWrecks`).
- No behaviour change: the vendor `cloneValue`/`clone` is now `common/clone` (result as a JSON round trip). `persistDroneEntityState` also writes `droneState` (cycle deadlines). Without an active deadline it is `null`, so movement still coalesces; with a deadline every persist is a new object and a real vendor write. Deferred receipt retire: the `retireReceipts`/`retireOperationReceipts`/`pruneFinishedOperationReceipts` fingerprints are unchanged.

### 261126.2

- **Drone persist coalescing: obsolete.** `tickDroneMining` no longer persists on every tick. `tickScene` calls `checkpointDroneMotion` for every drone: a non-movement field change writes at once, movement waits 2 s (`DRONE_MOTION_CHECKPOINT_INTERVAL_MS`), and `flushSceneDroneMotion` writes the rest on `disposeScene` and on `stopTicking`. With the flag on the mod reads `droneRuntime.js` on the first drone target, logs `WARN dronePersistCoalesce disabled: obsolete (EveJS checkpoints it itself: droneRuntime.checkpointDroneMotion)`, wraps nothing and the probe shows no DRIFT.
- **Dungeon instance ref:** `processGateDefenseHazards` filters the gate defense hints before its first `getInstance`, so sites without gate defense no longer clone the instance. Sites with gate defense still clone two or three times per pass and only read the copy, so the named caller keeps the ref; its fingerprint is updated.
- No behaviour change: `careerAbyssalSources.reconcileRun` reads through `gameStore.readDurable` (memory rows, falls back to `readPersisted`); the mission mining journal is created by one `settleExtraction` patch for direct and drone deliveries; the shared schema files only map the `incursionLifecycle` table; `taleMgrService` binds `activeTales` on every call; `server/index.js` sets the world role after the startup save check and before any other `require`, so the stall watch waits through the save check and starts on the next module load.

### 261130.2

- **Career fixes: obsolete.** EveJS removed the career system (`services/career/careerAbyssalSources.js`, `careerStandingSources.js`, `services/inventory/careerCombatOutcomes.js`). With `careerAbyssalRead`, `careerCombatItemsRead` or `careerStandingCorpMemo` on, the first `gameStore`/`sqliteStore`/`itemStore`/`corporationState` load sees the missing file and logs one line `WARN <flag> disabled: obsolete (EveJS removed <file>)`; nothing is wrapped and the probe shows no DRIFT.
- **Scheduler command start deadline.** The scheduler client default `requestTimeoutMs` is 80000 (two 40 s phases) and a command must start within 40000 ms. The mod raises both to `schedulerRequestTimeoutMs` (120000) through the `createDurableScheduler` options, so a command that waits 40-120 s in the worker queue during the startup stall still runs.
- No behaviour change: `incursionLifecycleStore.mutate` no longer flushes synchronously (the tale memo stays obsolete).

## Probe

60 s after start, in the game process: `probe: passed (N measurement points)` or `DRIFT: <symbol>, ...`. DRIFT disables only the affected point; the others keep measuring. With `dungeonIndex=true` the probe also expects the `...#deps`, `...#index`, `...#scope` symbols; a disabled index appends `; dungeonIndex disabled: <reason>` (its symbols are then not reported as DRIFT). With `sceneRetention=true` the probe expects `SpaceRuntime.collectEmptySolarSystems#retention`, `sessionRegistry#deps`, `config#deps`; any missing = `DRIFT: ...` with those symbols and `; sceneRetention disabled: drift`. With `careerAbyssalRead=true` it requires `gameStore.readPersisted#gate`, `sqliteStore.loadExistingTableObject#serve`, `sqliteStore#deps` (missing = `DRIFT` and `; careerAbyssalRead disabled: drift`). The points `careerAbyssalSources.reconcile#scope` / `.reconcileRun#scope` are lazy: the career module loads on the first character sync, so before that the probe appends `; careerAbyssalRead waiting` (no DRIFT); loaded and not wrapped = DRIFT. With `templateReadOnlyView=true` it requires `dungeonAuthority#deps` and `dungeonAuthority.getTemplateByID#readOnly` (missing = `; templateReadOnly disabled: drift`); `...#templateScope` behaves like the index scope. EveJS helper processes (chatEdge, redshiftEdge, walletAuthority, imageEdge, durableScheduler) log neither the probe nor stats.

## Configuration

`settings.json` or environment variables (env wins), see `.env.example`:

- `preset` (`HOTPATH_PRESET`, default `recommended`): see "Recommended preset",
- `enabled` (`HOTPATH_ENABLED`): false = nothing is wrapped,
- `slowCallMs` (`HOTPATH_SLOW_CALL_MS`, default 250),
- `statsLogMinutes` (`HOTPATH_STATS_MINUTES`, default 10, 0 = never),
- measurement point flags, all on by default: `measureSchedulerBoundary` (`HOTPATH_MEASURE_BOUNDARY`), `measureCacheMgrHandlers` (`HOTPATH_MEASURE_CACHE_MGR`), `measureLifecycleLists` (`HOTPATH_MEASURE_LIFECYCLE_LISTS`), `measureCollectEmptySolarSystems` (`HOTPATH_MEASURE_COLLECT_EMPTY`), `measurePrepareUniverseSites` (`HOTPATH_MEASURE_PREPARE_SITES`), `measureEnsureScene` (`HOTPATH_MEASURE_ENSURE_SCENE`), `measureGetMultiLocations` (`HOTPATH_MEASURE_MULTI_LOCATIONS`),
- every fix's keys are listed in its own section above.

Process kill switch: `HOTPATH_NO_INSTALL=1`.

## Changes

### 0.36.0

- Fitting snapshot per ship (`HOTPATH_FITTING_SNAPSHOT_SHIP_SCOPE`, off by default): a ship's fitting snapshot is no longer rebuilt only because another ship somewhere changed its fit, implants or boosters. The kept snapshot has the same content the server would build. See "Fitting snapshot per ship".
- The drift check pins every server file the snapshot builder reaches as a whole file (129 files), so a server update that changes any of them turns the flag off instead of keeping old ship attributes.

### 0.35.0

- Bounty list cache: the empty target list of the game client (an empty Python set) is recognized. The server found no owner ID in it and answered for every owner, but the cache counted it as a list with targets, so in a real game it never stored anything. The stats line says which table made a stored list old (`staleBy`).
- Receipt-only item writes, **on by default** (`HOTPATH_RECEIPT_ONLY_WRITE`): deleting or adding inventory receipts no longer throws away the index and the scene copy of every item in the game. The first loot from NPC wrecks after a server start does this. See "Receipt-only item writes".

### 0.34.0

- The `require` hook remembers every request it has checked, so a `require` inside a scene tick no longer scans the whole list of patched symbols. A patched server module that is loaded again with new exports is patched again.
- Slow scene tick report, **on by default** (`HOTPATH_SLOW_TICK_LOG`): one line per scene tick of 250 ms or more that tells whether the time went to waiting for the CPU, garbage collection or game code, or why the numbers cannot prove it. On Linux waiting is split into "no free core" and "blocked". See "Slow scene tick report".
- Drone attribute reuse, **on by default** (`HOTPATH_DRONE_ATTRIBUTE_REUSE`): an attacking or mining player drone no longer gets the same attributes written and copied on every tick (mining drones only without `soloProgressionBalance`). See "Drone attribute reuse".
- Less memory, so shorter garbage collection pauses: client facts for the content packs are dropped once the packs are merged (`HOTPATH_PACK_FACTS_DROP`, **on by default**, about 280 MB with a cache hit; the cache file is rebuilt once after the update), and eight static tables are no longer kept twice (`HOTPATH_PRELOAD_SKIP_TABLES`, about 40-50 MB). See "Pack facts drop" and "Dungeon runtime read cache and preload skip".

### 0.33.2

- Bounty list cache, **on by default** (`HOTPATH_BOUNTY_LIST_CACHE`): a bounty request with an empty target list no longer scans every character on each kill; the answer is kept until the bounty, corporation or alliance table, the set of characters, or a character's corporation or alliance changes. See "Bounty list cache".

### 0.33.1

- Tests: an unknown `HOTPATH_PRESET` without `settings.json` is checked to fall back to `recommended` with one warning.

### 0.33.0

- Recommended is now the default preset: after the update the eight fixes of the set are on, also for a `settings.json` without the `preset` key. To keep the old behavior set **Preset** to **None** (or `HOTPATH_PRESET=none`). An explicit `"preset": "none"` or an explicit `false` you saved stays as it is.
- Launcher form: only **Preset** and **Enabled** on top, the other settings in five advanced groups.

## Tests

Source repository only: the release zip has no `test/` folder or `RunTests.bat`.

```
node mods/hotPathPerf/test/run.js
```

The tests do not load `server/src` (vendor facts are checked against the source text).
