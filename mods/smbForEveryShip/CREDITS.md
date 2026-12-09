# Credits - SMB Rigs (Ship Maintenance Bay)

Each row is one source. "Mod files" names the mod file and what it takes from the source.

| Source | Repository | Version | License | Mod files |
|---|---|---|---|---|
| SoloProgressionBalance (Delta007a) | `Delta007a/EveJS-SoloProgressionBalance` | 0.4.1 | AGPL-3.0-only | `loader.js` ← pattern of the Solo loader (`canonicalize`, install flag, refusal when a target is cached before the hook); `config.js` ← `readEnvFile`, boolean words, settings layers. The SMB logic was written in this repository as a local change of Solo (2026-11-05/06) and moved to `lib/capacity.js` and `lib/hooks.js`. |
| Ship Wing (mod of this repository) | `mods/shipWing/` | 2026-11-30 | own project code | `lib/settingsOverride.js` ← copy of `mods/shipWing/lib/settingsOverride.js`. |
