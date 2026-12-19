# Create New Eden

A loader mod for EveJS 261130.2 that lets you play on a new star map. Version 0.6.1 has four parts: a generator of
spiral galaxies with a preview, a page for the World Saves mod that builds a new world on a galaxy, the server on a
galaxy that you approved, and the same galaxy in the game client.

The mod is off by default. It needs no other mod and changes no EveJS files.

## For players

- **What you see:** a new star map: a spiral galaxy built from real systems and stargates, null-sec in the core, high-sec in the middle ring and null-sec on the rim. Wormhole space and Pochven stay.
- **Where:** pick a seed and build the world in the **World Saves** window (**New world**, then **Map** and **Spiral galaxy**); the game map and Living New Eden follow that galaxy.
- **What to turn on:** the mod in the launcher. The easiest way to a new world on a galaxy is the **World Saves** mod; without it see "Play on a galaxy without World Saves". It needs a new world; an existing world keeps its map.
- **Check:** after the new world starts, the star map shows the spiral. Test build.

## Galaxy generator

It builds a spiral galaxy from real star systems and real stargates: null-sec in the core, then low-sec, high-sec,
low-sec and null-sec on the rim. Every faction gets the same number of systems and gets stronger near its capital.
A faction that has NPC stations in the security class of its capital gets a capital with a station of its own. A
galaxy made before that rule (generator version 1) is refused when you approve it again, but an approved world keeps
playing on it. It needs only Node.js, no server:

```text
node mods/createNewEden/tools/galaxy.js generate --seed alpha --out alpha.json
node mods/createNewEden/tools/galaxy.js generate --seed beta --set arms=2 --set pitchDeg=14 --out beta.json
node mods/createNewEden/tools/galaxy.js preview alpha.json beta.json --out galaxies.html --language en
node mods/createNewEden/tools/galaxy.js validate alpha.json
node mods/createNewEden/tools/galaxy.js settings
```

The preview is one HTML page: zoom, drag, point at a system, and switch between faction, security and zone colors. The
same seed and settings give the same galaxy on the same Node.js version. A galaxy with problems is not written; the
command prints the reason.

### Zarzakh

Every new galaxy has Zarzakh next to the disk, linked by its four stargates to two low-sec and two null-sec systems of
the galaxy; galaxies made before have no Zarzakh. Such an old galaxy file is refused by `tools/galaxy.js approve`
(`ZARZAKH_MISSING`), but a world that already has it approved keeps playing on it.

`data/universe.json` holds the real systems, stargates and the factions that own the stations of every system. After an
update of the static data build it again with
`node mods/createNewEden/tools/buildUniverse.js <folder with the game data tables>`.

## With World Saves

The easiest way to a galaxy is the World Saves mod, 0.3.0 or newer. In its window choose **New world**, then **Map** and
**Spiral galaxy**. The page that opens draws the galaxy from your seed and settings. It keeps the last galaxies, so you
can compare them and go back. **Choose this map** takes you back to the new world, which is then built with exactly the
galaxy that you saw. World Saves also turns on `enabled` and `galaxyEnabled` in that world.

The page is `lib/wizard`. World Saves shows it and this mod makes the galaxies. With Docker the image of the server must
contain this version of the mod, so build the image after an update.

## Play on a galaxy without World Saves

Use a new world: characters, ships and other mods of an old world keep their places on the old map. Approve the galaxy
before the first start of the server.

1. Approve the galaxy. This checks it and saves it as it is, as `<EVEJS_DATA_ROOT>/mods/createNewEden/galaxy.json`:

   ```text
   node mods/createNewEden/tools/galaxy.js approve alpha.json
   ```

   With Docker the file belongs to the data volume of the world, so approve it in a container. The server does not start:

   ```text
   docker compose run --rm --no-deps -v "<full path>/alpha.json:/tmp/alpha.json:ro" server node /app/mods/createNewEden/tools/galaxy.js approve /tmp/alpha.json
   ```

2. Turn on `enabled` and `galaxyEnabled` and start the server.
3. Look for `create new eden: on` in the server log.

`--season <file.json>` saves to another place. An approved galaxy is not overwritten without `--replace`, because that
changes the map of a world that may already have players.

What the server changes, in memory only:

- Systems of the galaxy get the security, faction and position of the galaxy, and their stations the same security.
- Their stargates follow the connections of the galaxy. The other stargates of these systems are gone.
- Pochven lies next to the galaxy, 12 light years below it by default (11 at least), and keeps its stargates. No jump drive reaches it.
- All other systems are moved far away, out of the range of jump drives, cynos and bridges.
- Random wormholes of known space lead only to systems of the galaxy.
- New characters start in the capital of the first empire of the galaxy.
- The home station of a school is in the capital of its empire, or in the start system when the galaxy does not have that
  empire. A home station that a character already has in an old world stays where it is.

The server never generates a galaxy. It is all or nothing: when the file is missing or damaged, or does not fit the
static data, the normal New Eden stays and the log has the reason. Turn the setting off to get the normal map back.

### For other mods

While the galaxy runs, `globalThis[Symbol.for("evejs.createNewEden.galaxy.v1")]` has `apiVersion`, `status()`, `season()`
(the frozen approved file), `isInGalaxy(id)`, `getSystem(id)` and `links()`. It appears at the first read of the static
data, so look it up when you need it and not while your mod loads.

## In the game client

While the galaxy runs, the client gets it after the login of a character. Nothing is installed on the player's computer
and no client file changes. Supported client builds: 3396210 and 3724492.

- The security, faction and distances in light years come from the galaxy, also in the windows that show jump ranges.
- Every stargate has the name of the system that it leads to. The names are English in every client language.
- Systems, regions and constellations outside the galaxy are in no list, for example name suggestions, faction info
  or region filters. Windows that open one of them by its ID still show it.
- A change of the "important names" language option during play keeps the galaxy and all names.
- Routes and the autopilot use only the connections of the galaxy, Pochven and wormhole space.
- The star map, flat or 3D, and the Map Browser window (F11) show only the galaxy, Pochven and Zarzakh. An open map
  closes and opens again once after the login.
- Zarzakh is in the lists, maps, routes and autopilot with its four stargates of the galaxy; its real stargates are not.

The client checks every game function before it changes it. When one step does not fit, only that step stays off and the
server log has the reason. At logout everything is put back in reverse order, so the same client can join a server
without a galaxy. Every login of a character makes the changes again. Until they are ready, a few seconds after the
login, the client shows its own data.

The background of space stays as it is in the real system. Keep the outlands setting `ringGalaxyClientProbe` off, because
both change the route data of the client. The map fog of outlands works together with this mod.

## Settings

| Setting | Env | Default |
|---|---|---|
| `enabled` | `EVEJS_CREATE_NEW_EDEN_ENABLED` | `false` |
| `galaxyEnabled` | `EVEJS_CREATE_NEW_EDEN_GALAXY_ENABLED` | `false` |
| `outsideShiftLy`: how far all other systems are moved | `EVEJS_CREATE_NEW_EDEN_OUTSIDE_SHIFT_LY` | `1000` |
| `outsideMinGapLy`: smallest allowed distance to them | `EVEJS_CREATE_NEW_EDEN_OUTSIDE_MIN_GAP_LY` | `20` |
| `wormholeSkipCapitals` | `EVEJS_CREATE_NEW_EDEN_WORMHOLE_SKIP_CAPITALS` | `true` |
| `maxClientPayloadBytes`: limit of the packed client code (it has about 12 KB) | `EVEJS_CREATE_NEW_EDEN_MAX_CLIENT_PAYLOAD_BYTES` | `32768` |
| `maxClientDataBytes`: limit of the packed galaxy (800 systems have about 35 KB) | `EVEJS_CREATE_NEW_EDEN_MAX_CLIENT_DATA_BYTES` | `98304` |
| `clientHandshakeHashes` (only in `settings.json`) | - | hash of the supported EveJS login module |

Order, the last one wins: defaults, `settings.json`, env, `<EVEJS_DATA_ROOT>/mods/createNewEden/settings.override.json`.
Every change needs a server restart.

## Server log

| Line | Meaning |
|---|---|
| `create new eden: on (seed ..., ... systems, ... links, ...)` | the server plays on the approved galaxy |
| `create new eden: off - NO_SEASON` | no approved galaxy in this world |
| `create new eden: off - SEASON_UNREADABLE`, `SEASON_VERSION`, `SEASON_HASH` | the file is damaged, from another version or was edited; approve the galaxy again |
| `create new eden: off - SEASON_INVALID` | the galaxy has problems or is for other game data; make a new one |
| `create new eden: off - ROWS_FAILED: <reason>` | the static data of the server does not fit the galaxy |
| `create new eden: off - ALREADY_LOADED`, `START_ALREADY_LOADED` | another mod loaded the static data first; check the mod order |
| `create new eden: off - SHAPE_DRIFT`, `START_SHAPE_DRIFT` | EveJS changed a module that the mod needs |
| `create new eden: home station of unknown schools not changed - <reason>` | the galaxy runs, but a character without a known school can get a home outside it |
| `create new eden: client part ready` | the client code is sent at login |
| `create new eden: client part off - <reason>` | the server plays on the galaxy, but the client shows its own map |
| `client delivery skipped - signedFunc would be <n> bytes (limit 262144); ...` | once: the login code would grow over 256 KB, so the client part is left out of this login (later skips at debug level) |
| `CLIENT:<step>:<result>, <time> ms (character <id>)` | a step reported by the client |

The steps are `data`, `security`, `places`, `lists`, `names`, `content`, `map`, `flat`, `starmap`, `route`,
`autopilot` and `refresh`. A good result starts with `ok`. `UNSUPPORTED` means that the client has another version of
that function, and `fail` is an error; both leave only that step off.

The mod must load before every mod that reads the static data. `docker/entrypoint.sh` has it right after the
performance fixes.

## Tests

`node mods/createNewEden/test/run.js` from the repository root, or `RunTests.bat`. The client tests need Python 2.7
(`CREATE_NEW_EDEN_PYTHON27` sets its path) and are skipped without it.

MIT license, see `LICENSE`. Copied code is listed in `CREDITS.md`.
