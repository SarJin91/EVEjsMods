# Credits - Custom Types client data

| Source | Repository | Version | License | Mod files |
|---|---|---|---|---|
| EveJS Launcher, example `client-receipt-demo` | local `EveJS-Launcher-V1/_internal/examples/mods/client-receipt-demo/` (EveJS Launcher, https://github.com/V0nCleef/evejs-launcher) | 1.0.69 | GPL-3.0-only (`EveJS-Launcher-V1/_internal/LICENSE`); `helper.ps1` is therefore `AGPL-3.0-only AND GPL-3.0-only` | `helper.ps1` ← named `-RequestPath` / `-ResultPath` parameters, request parsing, the reply fields and the failed reply with the request ID, the receipt fields and its replacement through a temporary file. `launcher_helper.py` follows the same reply and receipt contract (written in this repository). |
| Custom Types (mod of this repository) | `mods/customTypes/` | 1.3.0 | AGPL-3.0-only | `launcher_helper.py` calls `mods/customTypes/client/apply_client_data.py` (not copied); the overlay file follows `mods/customTypes/client/dogma-overlays.json`; `ratio_permille` follows its `volume_ratio_permille`; the SMB setting layers are read through the tool's own `smb_server_layers`. |
| Elysian Tool Suite bootstrap (EveJS) | local `../../tools/ElysianToolSuite/Bootstrap.ps1` | 261130.2 | AGPL-3.0-only | `helper.ps1` runs it unchanged (`-Tool ItemForge -NoLaunch`) to install the Python tools. |
