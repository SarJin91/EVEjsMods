# Credits - POS Anywhere

Each row is one source. "Mod files" names the mod file and what it takes from the source.

| Source | Repository | Version | License | Mod files |
|---|---|---|---|---|
| EveJS | EveJS server (`server/src`) | 261130.2 | as distributed with EveJS | `lib/placement.js` ← shape of the `validateControlTowerPlacement` result, the moon error codes, the anchored/anchoring test and the `STARBASE_MODULE_TOO_CLOSE_TO_STRUCTURE` refusal code from `services/starbase/starbaseAnchoringPolicy.js` (read only, not copied). |
| Skyhook Orphan Fix (mod of this repository) | `mods/skyhookOrphanFix/loader.js`, `mods/skyhookOrphanFix/lib/viability.js` | 1.0.3 | own project code | `loader.js` ← `Module._load` hook with the module cache scan and the request memo, disabled runtime, export wrap with a symbol marker; `lib/viability.js` ← vendor source tokens counted exactly once. |
| Dangerous NPC (mod of this repository) | `mods/dangerNPC/config.js`, `mods/dangerNPC/evejs-launcher.mod.json` | 0.2.0 | own project code | `config.js` ← `settings.json` layer under the environment; `evejs-launcher.mod.json` ← launcher `settings` block. |
