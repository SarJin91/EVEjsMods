# Credits - Dangerous NPC

Each row is one source. "Mod files" names the mod file and what it takes from the source.

| Source | Repository | Version | License | Mod files |
|---|---|---|---|---|
| EveJS | EveJS server (`server/src`) | 261130.2 | as distributed with EveJS | `lib/fleet/planner.js` ← order of the assistance target comparator (`findNearestNpcAssistanceTarget`: need, distance, id) and the need ratio (`resolveNpcAssistanceNeedRatio`: shield `1 - shieldCharge`, armor `armorDamage`) from `space/npc/npcBehaviorLoop.js`; `lib/roles/data/fits.js` ← module type IDs 448, 527 and the energy neutralizer/nosferatu II type IDs from `space/npc/npcHardwareCatalog.js`; `lib/driver/index.js` ← remote repair start and stop on an NPC (pseudo session, `finalizeTargetLock`, `activateGenericModule`, `deactivateGenericModule`) from the AIR `repair` port in `services/dungeon/dungeonUniverseSiteService.js`. |
| Living New Eden (mod of this repository) | `mods/livingNewEden/lib/realFits/profiles.js` | 2026-12-09 | own project code | `lib/roles/catalog.js` ← shape of the npcLoadouts and npcProfiles rows (`loadoutRowOf`, `profileRowOf`); `lib/adapter/rows.js` ← generated rows wrap with build once, memo per vendor array and carried symbols from `mods/livingNewEden/lib/adapter/npcGeneratedRows.js`; `lib/adapter/hooks.js` ← `Module._load` hook pattern and the module cache check for missed first loads (`missedHooks`) from `mods/livingNewEden/loader.js`. |
| SMB Rigs (mod of this repository) | `mods/smbForEveryShip/config.js` | 2026-12-09 | own project code | `config.js` ← `readEnvFile` and boolean words. |
