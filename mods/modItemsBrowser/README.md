# Mod Items Browser

A read-only list of every item added by other mods through the Custom Types packs, served to the game client by
the service `modItemsBrowserSvc`, and a game window that shows it.

## For players

- **What you see:** a window that lists every item added by other mods, with filters by mod, kind, category and group, a search, a preview and the game's Show Info.
- **Where:** the **Mod Items** button in the Neocom opens and closes the window.
- **What to turn on:** the mod in the launcher, with **Custom Types** (1.8.0 or newer) and **Custom Types client data**, then restart the server.
- **Check:** after login the Neocom has the **Mod Items** button. Test build.

## Window

The server sends the window code to the game client at login (`clientWindowEnabled`). The Neocom button
"Mod Items" opens and closes the window (`clientNeocomEnabled`). The window has filters by mod, kind, category
and group, a search by name or type ID, an "only loaded mods" switch and pages.

Clicking a row opens its detail in the right panel: icon, name, mod and pack, source type, group and category,
market data, description, the attributes and effects the pack sets itself (not the full set of the source type)
and the blueprint activities with material, product and skill names. "Show Info" (or a double click on the row)
opens the game's own info window; "Show Info: source type" opens the vanilla type the item is built from. The
"Blueprint" and "Product" buttons jump between a blueprint and the item it makes.

Show Info works only for types the game client knows, so run Custom Types' `client/ApplyClientData.bat` after a pack
changes. A type missing from the client data is marked "not in client data" in the list and its panel shows
no Show Info button.

The delivery needs the stock `server/src/network/tcp/handshake.js` (hash in
`clientHandshakeHashes`) and this mod loaded after Outlands and before Moon Ore Anomalies, Drone Class Balance and
Solo Progression Balance; otherwise the server log shows `window: off - <reason>` and the server keeps running.

## Requirements

- EveJS 261130.2.
- Custom Types 1.8.0 or newer (the `catalog()` and `catalogType()` API). Without it every call answers
  `NO_CUSTOM_TYPES` and the server keeps running.

## Service

- `GetPage(filter)`: one page of items, sorted by name in the session language. Filter keys (all optional):
  `mod`, `kind`, `category`, `group`, `text` (up to 64 characters, also an exact type ID), `page` (from 0),
  `activeOnly`, `labels` (adds the window texts of the session language). Filter lists (`facets`) count the
  items left by the other filters.
- `GetItem(typeId)`: the detail of one item. `packAttributes` and `packEffects` are the values the pack sets
  itself, not the full set of the source type.
- `Report(...)`: accepted and counted.
- Refusals: `{ok: false, reason}`, for example `RATE_LIMIT` with `retryMs`, `NO_CUSTOM_TYPES`,
  `CUSTOM_TYPES_TOO_OLD`, `TYPES_DISABLED`, `NOT_PLANNED`, `BAD_FILTER`, `BAD_INPUT`, `UNKNOWN_TYPE`.

## Pack owners

`data/pack-owners.json` names the mod folders that use each pack. A pack without an entry is listed under
`customTypes`. The file can be changed without code; the server reads it at the first call.

## Settings

See `.env.example`. Keys: `enabled`, `clientWindowEnabled`, `clientNeocomEnabled`, `pageSize`,
`maxFacetEntries`, `rpcMinIntervalMs`, `maxClientPayloadBytes`, `maxCatalogTypes` (env `EVEJS_MIB_<KEY>`),
`clientHandshakeHashes` (settings file only).

## Tests

`node mods/modItemsBrowser/test/run.js` (or `RunTests.bat`), `--only <fragment>` runs a part.
