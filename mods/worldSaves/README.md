# World Saves

Saves the whole world of an EveJS server, restores it and builds a new one, for a server in Docker and for one that runs
from its own folder.

**A save is not a backup of your drive.** Saves lie on the same drive as the world: in the `_backup` folder of EveJS, or in
Docker volumes. When that drive breaks, they are gone too. Copy what you cannot lose to another drive.

## For players

- **What you see:** a window in your browser that saves the whole world of the server, restores a save and builds a new world.
- **Where:** double-click **WorldSaves.bat** in the mod folder (needs Node.js 20 or newer).
- **What to turn on:** nothing in the game. Stop the server before a save, a restore or a new world; in Docker the window can do it.
- **Check:** the window lists your saves. A save lies on the same drive as the world, so copy what you cannot lose. Test build.

## The window

Put the mod into `mods/worldSaves` of EveJS and double-click `WorldSaves.bat`. It needs [Node.js](https://nodejs.org) 20 or
newer. A page opens in your browser; a console window stays open beside it.

- **Save world** copies the current world. You can give the save a description.
- **Restore** first keeps the current world as an automatic save, then puts the chosen one in its place.
- **New world** keeps the current world as an automatic save and builds an empty one. See [below](#a-new-world).
- **Delete** removes one save for good, after you type its name. The last save that can be restored cannot be deleted.
  While a restore or a new world is unfinished, nothing can be deleted without Docker. In Docker you can delete every save
  except the one that leads back to the previous world.
- The server must be stopped for a save, a restore and a new world. In Docker the page can stop and start it; stopping
  disconnects everyone who is online. A server without Docker is closed in its own window (Ctrl+C) or in EveJS Launcher.
- If a restore was interrupted, the page offers to go back to the previous world or to finish the restore.
- When both worlds exist, in Docker and in the folder, you choose one. They have separate saves.

You can close the page at any time, also during a copy. Closing the console window ends the program. It also ends by
itself after 30 minutes without an open page, but never during an operation.

The page works only on this computer: the program listens on `127.0.0.1`, on a new port each time, and accepts only
requests with the secret key from the address it printed. The language (English or Polish) and the last chosen world are
in `_backup/world-saves/window.json`.

## A new world

The page asks for the market and builds everything with the scripts of EveJS. The server starts only when you press
**Start server** (Docker) or run `StartServer.bat`.

| Market | What you get |
|---|---|
| Jita and New Caldari | Orders in two trade hubs. The quickest one to build. |
| Real prices from Tranquility | A snapshot of the real market. Needs the internet and the most space. |
| NPC goods only | Only what NPCs sell. Players make everything else. |
| No market for now | You add it later, see below. |

- **Map** is there when the Create New Eden mod, 0.5.0 or newer, is in the `mods` folder. **Normal New Eden** builds the
  world as always. **Spiral galaxy** opens a page where you choose the settings, look at the galaxy and draw others;
  **Choose this map** brings you back. The last build step, `galaxy`, puts exactly that galaxy into the new world and
  turns it on. If the mod does not fit, World Saves refuses before it changes anything. In Docker the mod must also be
  in the image, so build the image after you add or update the mod.
- That page keeps the last 8 galaxies until you close World Saves (`window.galaxyProposals` in
  `worldSaves.config.json`).
- Building needs the internet and takes from several minutes to over an hour. The sizes on the page are estimates.
- Without Docker the market is built with Rust and the Microsoft C++ tools. If they are missing, run
  `tools\InstallRustForMarket.bat` first. The database also needs the client data that EveJS Launcher or
  `tools\ClientSETUP` sets up.
- **Keep my mod settings** copies only the `settings.override.json` of each mod. Everything else that the mods remember
  starts from zero.
- Characters are created again. Character groups in EveJS Launcher may still point to the old ones.
- If a step fails, choose **Try again**, which repeats that step, or **Go back to the previous world**. Do not start the
  server before that. Both choices are still there after you close World Saves and open it again.
- In Docker an incomplete game database is deleted before it is built again; downloaded files stay. When you go back, the
  unfinished world is first copied to an automatic save. If the copy does not fit, the unfinished world is deleted to make
  room. Once going back has begun, only **Go back to the previous world** is left.
- A build in Docker has no **Cancel**. If it hangs, stop its container in Docker Desktop, then choose again.

To add a market later, stop the server and the market, then run one of these in the EveJS folder:

```text
docker compose run --rm --no-deps market-tools rebuild v1
docker compose run --rm --no-deps market-tools rebuild v2 --order-filter market-scope-with-npc --market-solar-system-id 30000142
docker compose run --rm --no-deps market-tools rebuild v4
```

Without Docker use `tools\market-seed\BuildMarketSeed.bat` or `tools\market-seederv2\BuildMarketSeedV2.bat`.

In Docker the service `server` waits for the market, so **Start server** stays disabled until you add one.

## Saves without Docker

A save is the folder `_backup/world-saves/<name>` with the game database, images, skins, chat, the data of the mods and
the market database. Accounts and characters are in the game database. A restore swaps files by renaming, so `_backup`
and the world must be on the same drive.

Delete saves on the page. Other things in that folder:

- `operation.json` belongs to a restore or a new world that is not finished. Never delete it: it knows where the parts of
  your world are.
- `operation*.galaxy-*.json` is the galaxy of a new world that is not finished. Leave it: **Try again** needs it. It goes
  away with the note.
- `.staging-*` and `.deleting-*` are leftovers of a save that was interrupted or only half deleted. When World Saves
  is closed and there is no `operation.json`, you can delete them by hand; on the page you can do it at any time.
- `unfinished-*` is a world, or a part of one, that was put aside when you went back to the previous world or tried again.
  It is on the list of saves, and you can delete it there.
- `lock.json` and `build.lock` only tell other copies of World Saves that an operation runs.

In Docker the note about an unfinished new world is `_backup/world-saves/operation-docker.json`. Leave it too. `docker.lock`
only tells other copies of World Saves that an operation runs.

Several EveJS folders on one computer share the Docker world. An unfinished new world therefore also leaves an empty folder
`.season-new-<UTC>` in the volume `evejs-data`. World Saves in another EveJS folder sees it, does not start the server and
offers only the way back. If you went back there, the first folder still asks you to go back once more; what you played
in the meantime is then in a new automatic save.

If the page warns that another program used the market during the swap, the newest market orders of the old world may be
missing. Close the market server before you restore a world.

## Commands

The rest of this file is about a world in Docker.

```text
node mods/worldSaves/worldSaves.js save <name> [--dry-run]
node mods/worldSaves/worldSaves.js list
node mods/worldSaves/worldSaves.js restore <name> --dry-run | --yes
node mods/worldSaves/worldSaves.js new --dry-run | --yes
```

A name may have `a-z`, `0-9` and `-`. Save `<name>` is the Docker volume `evejs-season-<name>`. The older command
`node tools/season/season.js` does the same.

## Save the world

```text
docker compose stop server market
node mods/worldSaves/worldSaves.js save season-1
docker compose up -d server market
```

## Go back to a saved world

```text
docker compose stop server market
node mods/worldSaves/worldSaves.js list
node mods/worldSaves/worldSaves.js restore season-1 --dry-run
node mods/worldSaves/worldSaves.js restore season-1 --yes
docker compose up -d server market
```

`restore` first saves the current world as `before-restore-<UTC>`. The save you restore stays untouched. The warning
`version differs` means that the world was saved with another server image (commit, EveJS, mods). A newer image may need
`maintenance upgrade-save`; an older one may fail to open a newer database.

## Start a new world from the command line

```text
docker compose stop server market
node mods/worldSaves/worldSaves.js new --dry-run
node mods/worldSaves/worldSaves.js new --yes
docker compose up init
docker compose run --rm --no-deps market-tools rebuild <v1|v2|v3|v4>
docker compose up -d server market
```

`new` first saves the current world as `before-new-<UTC>`, then empties `evejs-data`. On an empty volume `init` downloads
the CCP static data (internet needed) and builds the game database. It does **not** build the market: without
`market-tools rebuild` the service `market` fails and `server` waits for it. `market-tools status` shows the market
version of the current world; check it before `new`. `market-tools engines` describes the versions.

## Interrupted operations and Ctrl+C

- Ctrl+C while the world is being copied to its save stops the copy. The world is unchanged. The partial save is shown as
  `NOT USABLE`.
- A replacement that has started is finished even after Ctrl+C. It runs in the container `evejs-world-saves-agent`, and
  closing the window or pressing Ctrl+C again ends only this tool, not the container.
- So after any interruption, **before** `docker compose up`, wait until this command shows nothing:

  ```text
  docker ps --filter volume=evejs-data
  ```

  Then run `save <name> --dry-run`. If it refuses because of an interrupted operation, it names the save to go back to:
  `restore before-... --yes`. Do not start the server before that.
- Temporary files of an operation that never began to replace the world, or had already replaced it, block nothing. They
  are left out of new saves, and the next finished `restore` or `new` removes them.
- A killed `restore` can leave a full copy of a world among these temporary files. If `restore` or `new` then refuses with
  `NO_SPACE`, remove a save you no longer need (see [Disk space](#disk-space)) and run the command again.
- A stopped container left by a crash is removed by the next command.

## What is in a save

The whole volume `evejs-data`: the game database and images (`gameStore/`), the market (`market/`), the data of the mods
(`mods/`), static data and downloads (`sde/`, `downloads/`). Next to it lies `season.json` with the date, commit, versions
and a digest of the file list. Descriptions of saves are in `_backup/world-saves/labels.json`; losing that file harms no
save. A damaged one is kept as `labels.json.damaged-<UTC>` when the next description is written.

Not in a save, because it is outside `evejs-data` and shared by all worlds: `config/`, `.env`, `_local/certs`, the alliance
logos in `server/src/_secondary/image/generated/Alliance` and the volume `evejs-logs`.

## Safety

- It refuses when `server` or `market` is not stopped, when another running container uses `evejs-data`, or when this
  cannot be checked. Only one operation runs at a time.
- A copy is verified by the number of files, their size and a digest of the list (paths, sizes, times, owners). The content
  of the files is not hashed. `season.json` is written last, so an interrupted copy is never taken for a good one.
- The old files are removed only when the automatic save equals the current world and the new world lies verified in
  `evejs-data`. An earlier error undoes every step.
- `restore` needs room for the current world and the restored one, `save` and `new` for the current world, plus
  `freeSpaceReserveBytes` from `worldSaves.config.json`. Both the Docker disk and its Windows drive are checked.
- `--dry-run` mounts the volumes read-only.

| Exit code | Meaning |
|---|---|
| 0 | ok |
| 1 | usage or tool error, nothing changed |
| 2 | refused, nothing changed |
| 3 | failed or cancelled, the current world is intact (a partial save may be left, `list` shows it) |
| 4 | interrupted replacement: do not start the server, use the printed `restore before-...` |

The window starts the server with `docker compose up -d --no-recreate --no-build`. It creates no containers: if they are
missing, run `docker compose up -d` once yourself. It waits for the server at most 30 minutes (`serverStartTimeoutMs`).

## Disk space

Every save takes as much room as the whole world, also the automatic `before-...` ones. Delete the ones you do not need on
the page, or by hand with `docker volume rm evejs-season-<name>`; the commands above never delete a save. Do not
use `docker volume prune --all`: it removes the saves too.

Tests (no Docker needed): `node mods/worldSaves/test/run.js`.
