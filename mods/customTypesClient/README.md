# Custom Types client data

## For players

- **What you see:** the custom items of Custom Types get their names, icons and blueprints in your client, and with SMB Rigs (Ship Maintenance Bay) your ships show their Ship Maintenance Bay.
- **Where:** in your EVE client, after the next game start.
- **What to turn on:** close the EVE client, turn on **Custom Types**, then **Custom Types client data** in the launcher. The first time takes several minutes. Needs EVE Launcher 1.0.61 or newer.
- **If the launcher says your client build is not supported yet:** turn **Custom Types client data** off to play without custom items.

## Overview

Puts the custom items of [Custom Types](../customTypes/README.md) into your EVE client: the item names,
icons and blueprints of the packs in `mods/customTypes/data/`, and, when
[SMB Rigs (Ship Maintenance Bay)](../smbForEveryShip/README.md) is on, the Ship Maintenance Bay. The client
lists a small marker bay (1 m3) on every ship; the real size comes from the SMB rig on the server, so nothing
fits without a rig. Show Info shows 1 m3.
Without this data the server knows the items, but your client shows them as unknown.

## Turning it on

1. Close the EVE client.
2. In the launcher, turn on **Custom Types**, then **Custom Types client data**.
3. Wait. The first time takes several minutes: the package may install the Python tools it needs
   (Python 3.12 and a small Python 2.7 runtime, from the internet) and then builds the client data.
4. Start the game.

This is a separate package in the mod list: a launcher update of Custom Types, SMB Rigs (Ship Maintenance Bay), Ship Wing or
Planetary Drill does not add it, add it yourself once. After that the launcher updates it like any other mod.

Before each game start the launcher checks the data. After a Custom Types update, or when SMB Rigs (Ship
Maintenance Bay) is turned on or off, it applies the data again by itself (close the client first). Client data
applied by an older version with a bay size from the hull volume is replaced the same way.
This also covers packs added, changed or removed by a Custom Types update: the launcher message names
them, and you do not need to run anything yourself.
When the data is applied, the launcher message shows the code of the packs (for example `code ct-1a2b3c4d`).
It is the same code `!mods setup` shows in game for the server packs: when both match, your client has
the server's custom items.
Whether SMB Rigs (Ship Maintenance Bay) is on, and its excluded ship groups, are read the same way the
server reads them: the in-game settings panel first, then the EveJS `.env` (when present), the mod's `.env`
and the mod's `settings.json`. The marker size is `markerCapacityM3` in
`mods/customTypes/client/dogma-overlays.json` (default 1).

Turning the package off restores the original client files.

If the launcher says your client build is not supported yet, turn **Custom Types client data** off to
play without custom items, and wait for a mod update.

Needs EVE Launcher 1.0.61 or newer, Windows, and the client folder set in the launcher.

## What it changes

- In the EVE client: new content files in `ResFiles` and the index files `tq\resfileindex.txt` /
  `tq\resfileindex_prefetch.txt` (backed up first).
- `_local\customTypes-client\` in the client folder the launcher uses: backups, the state of the client
  tool, the overlay file built from the SMB settings and `helper-*.log` files (the last ten).
- `_local\mod-receipts\customTypesClient.json` in the same folder: the record the launcher checks.

The work is done by the client tool of Custom Types, `mods/customTypes/client/apply_client_data.py`
(see its [README](../customTypes/client/README.md)). This package only calls it: `apply` when turned on,
`status --json` before each start, `rollback` when turned off.

Data applied earlier with `ApplyClientData.bat` (state in `_local\customTypes-client` of EveJS) is
rolled back once and applied again with the state beside the client. If that old state has no
client build recorded, turning the package off fails with a hint: check the old data with
`ApplyClientData.bat status` and roll it back there.

## Docker and manual setups

The package runs on the PC with the EVE client, also when the server runs in Docker. Without the
launcher, use `mods/customTypes/client/ApplyClientData.bat` as before (double-click).

## License

AGPL-3.0-only (`LICENSE`). `helper.ps1` also adopts parts of the GPL-3.0-only EveJS Launcher example, see
`CREDITS.md`.

## Tests

`RunTests.bat`, or:

```text
node mods/customTypesClient/test/run.js
tools\.elysian-suite\venv\Scripts\python.exe -B mods\customTypesClient\test_launcher_helper.py
```
