# Credits - NPC Weapon Disruption Fix

Each row is one source. "Mod files" names the mod file and what it takes from the source.

| Source | Repository | Version | License | Mod files |
|---|---|---|---|---|
| EveJS | EveJS server (`server/src`) | 261130.2 | as distributed with EveJS | `lib/disruption.js` ← attribute ids of the guidance disruptor charge entries (`space/modules/hostileModuleRuntime.js`), the floors and six-decimal rounding of the hull missile fields (`space/npc/npcEquipment.js` `getNpcEntityMissileWeaponSource`) and the turret/missile range rule (`computeNpcWeaponEffectiveRange`); read only, not copied. |
| Scene Performance Fix (mod of this repository) | `mods/scenePerfFix/config.js`, `mods/scenePerfFix/lib/settingsOverride.js`, `mods/scenePerfFix/loader.js` | 1.0.2 | own project code | `config.js` ← configuration layers; `lib/settingsOverride.js` ← copied unchanged; `loader.js` ← install guard and log prefix. |
| Dangerous NPC (mod of this repository) | `mods/dangerNPC/lib/adapter/seams.js`, `mods/dangerNPC/lib/adapter/assistanceHide.js` | 0.2.0 | own project code | `lib/hook.js` ← `requestFile`, `normalizedPath`, `cacheEntryOf` and the consumer check; `lib/equipmentView.js` ← per-consumer `Object.create` view of the exports. |
| POS Anywhere (mod of this repository) | `mods/posAnywhere/evejs-launcher.mod.json`, `mods/posAnywhere/test/run.js` | 1.0.0 | own project code | `evejs-launcher.mod.json` ← launcher `settings` block; `test/run.js` ← runner with `--only`. |
