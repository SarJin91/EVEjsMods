# Custom Types client data

## For players

- **What you see:** the custom items of Custom Types get their names, icons and blueprints in your client, and with SMB Rigs (Ship Maintenance Bay) your ships show their Ship Maintenance Bay.
- **Where:** in your EVE client, after the next game start.
- **What to turn on:** close the EVE client, turn on **Custom Types**, then **Custom Types client data** in the launcher. The first time takes several minutes. Needs EVE Launcher 1.0.61 or newer.
- **What you need first:** Windows and the internet the first time you turn it on. Without Python 3.11 or newer on the PC the package downloads its own portable Python 3.12 (nothing is installed in Windows). On Linux: Python 3.11 or newer (`python3`), see **Linux (Steam/Proton, Bazzite)** below.
- **If the launcher says your client build is not supported yet:** turn **Custom Types client data** off to play without custom items.

## Overview

Puts the custom items of [Custom Types](../customTypes/README.md) into your EVE client: the item names,
icons and blueprints of the packs in `mods/customTypes/data/`, and, when
[SMB Rigs (Ship Maintenance Bay)](../smbForEveryShip/README.md) is on, the Ship Maintenance Bay. The client
lists a small marker bay (1 m3) on every ship; the real size comes from the SMB rig on the server, so nothing
fits without a rig. Show Info shows 1 m3.
When the fuel bay of [Outlands](../outlands/README.md) is on, every ship also lists a Fuel Bay (a 1 m3 marker
in the client data; the real size comes from the server).
Without this data the server knows the items, but your client shows them as unknown.

## Turning it on

1. Close the EVE client.
2. In the launcher, turn on **Custom Types**, then **Custom Types client data**.
3. Wait. The first time takes several minutes: the package installs the Python tools it needs from the
   internet (a Python 2.7 runtime, about 20 MB, Pillow and, when needed, a portable Python 3.12, about
   14 MB) and then builds the client data.
4. Start the game.

The Python tools go to `_local\customTypes-client\python\` in the EveJS folder (`venv\` with Pillow,
`python27\`, `python3\`, `downloads\`), outside the mod folder, so a mod update keeps them. Python 3 is
taken in this order: the package's own environment, the Elysian Tools (`tools\.elysian-suite\` with its
venv and Python 2.7 runtime; then nothing is downloaded), the package's portable Python 3.12, Python 3.11
or newer installed on the PC, and only then a download of the portable Python 3.12 (the official
CPython package `python` 3.12.10 from nuget.org, checked against a fixed SHA256). The portable Python is
only unpacked into `python3\`: no installer runs, and Windows settings (PATH, registry, installed
programs, the `py` launcher) stay as they are. If the Python that the environment was built with is
removed, turning the package on again rebuilds the environment.

If the installation fails, the launcher message says what is missing, and `helper-*-python-tools.log`
in `_local\customTypes-client\` of the client folder has the details. If the download keeps failing,
install 64-bit Python 3.12 from [python.org](https://www.python.org/downloads/) (tick "Add python.exe
to PATH") and turn the package on again.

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
Whether the Outlands fuel bay is on is read from the in-game settings panel first, then the Outlands
`settings.json` (`enabled`, `gateFuelEnabled`, `gateFuelBayEnabled`, all on by default); turning it on or off
applies the data again before the next game start. The marker size and excluded groups are the
`outlandsFuelBay` section of the same overlay file.

Turning the package off restores the original client files.

If the launcher says your client build is not supported yet, turn **Custom Types client data** off to
play without custom items, and wait for a mod update.

Needs EVE Launcher 1.0.61 or newer, Windows or Linux, and the client folder set in the launcher.

### Linux (Steam/Proton, Bazzite)

Linux support is experimental. Please tell us on Discord whether it worked for you.

1. Check `python3 --version` in a terminal: it must be 3.11 or newer. Most systems already have it
   (Fedora and Bazzite: `/usr/bin/python3`; Debian and Ubuntu: `sudo apt install python3`).
2. Close the EVE client.
3. In the launcher, turn on **Custom Types**, then **Custom Types client data**.
4. Start the game. `!mods setup` in game shows the same code as the launcher message.

Nothing is installed or downloaded on Linux: no Python 2.7, no Wine, no extra packages. On Windows the
package also reads the built data back with the client's own loaders as an extra check; on Linux it
skips that check and keeps all the other checks. The client data and its code are the same as on
Windows. If something fails, the details are in `_local/customTypes-client/helper-*.log` in the client
folder. If Custom Types is too old for Linux, the launcher asks you to update it first.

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
launcher, use `mods/customTypes/client/ApplyClientData.bat` as before (double-click), or on Linux
`bash apply-client-data.sh` in `mods/customTypes/client` (command line only).

## License

AGPL-3.0-only (`LICENSE`). `helper.ps1` also adopts parts of the GPL-3.0-only EveJS Launcher example, see
`CREDITS.md`.

## Tests

`RunTests.bat`, or:

```text
node mods/customTypesClient/test/run.js
_local\customTypes-client\python\venv\Scripts\python.exe -B mods\customTypesClient\test_launcher_helper.py
```

Without the package's own runtime, use `tools\.elysian-suite\venv\Scripts\python.exe` instead.

## Changelog

- **1.3.0:** for Custom Types 1.7.0: with the Outlands fuel bay on, every ship lists a Fuel Bay in the client
  (overlay `outlandsFuelBay`). Turning the fuel bay on or off in the Outlands settings applies the client data
  again. Without Outlands the client data stays as before.
- **1.2.1:** for Custom Types 1.6.0: the client data also gets the dogma effects that a pack adds to a
  type (`dogma.effects`, written by the Custom Types client tool), so the client shows the same bonuses
  as the server.
- **1.2.0:** the launcher starts the package through a Node helper (`helper.js`); on Windows it runs
  the same PowerShell helper as before. Linux support (experimental): the system `python3` 3.11 or
  newer builds the client data without Python 2.7 or Wine; hints name `bash apply-client-data.sh`.
- **1.1.0:** the package installs its own Python tools (`python_tools.ps1`: a Python 2.7 runtime and
  Pillow in `_local\customTypes-client\python\` of EveJS) and no longer needs the separate Elysian Tools
  package. An existing Elysian Tools installation is still used. Without Python 3.11 or newer it
  downloads a portable Python 3.12 (CPython 3.12.10 from nuget.org, fixed SHA256) into `python3\`
  without installing anything in Windows; if that fails, the launcher message points to python.org.
  An environment whose base Python was removed is rebuilt when the package is turned on again.
  `PYTHONHOME` and `PYTHONPATH` of the player are ignored from the start, so they cannot hide an
  installed Python. When files of the environment are locked by another program (for example an
  antivirus), the launcher asks to close it and enable the package again instead of downloading
  Python 3.12.
