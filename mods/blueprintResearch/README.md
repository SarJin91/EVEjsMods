# Blueprint Research

Blueprint research for EveJS. Every character researches item types on its own: scanning and destroying NPCs gives
research points for the items they fly and fit. At 100% the character claims the blueprint original (BPO) once.

## For players

- **What you see:** every character researches item types on its own. Scanning and destroying NPCs gives research points for the ships and modules they fly and fit; at 100% you claim the blueprint original once.
- **Where:** type `!bpr` in Local chat for your progress; `!bpr codex`, `!bpr analyze` and `!bpr lab` open the game windows.
- **What to turn on:** the mod in the launcher, then restart the server. With **Custom Types** and **Custom Types client data** on, the research blueprints of its packs and its shop work too.
- **Check:** `!bpr` answers in Local chat. Test build.

## Commands (Local chat)

| Command | What it does |
|---|---|
| `!bpr` or `!bpr status` | Your most advanced research (up to `statusListLimit`, 5 types), for example `Hobgoblin I (2454): 42% (189/450) BPC 1/5`, then one line for the starter types |
| `!bpr status <typeID>` | Progress of one product or blueprint type |
| `!bpr claim <typeID>` | At 100%: the blueprint original goes to Redeem Items (once per type); open Redeem Items in your station inventory and redeem it to your hangar. Starter types (see below) can be claimed any number of times |
| `!bpr points <typeID> <n>` | Debug only (`debugCommands`): adds research points |
| `!bpr codex` | Opens the Codex window in the client (see "Codex window") |
| `!bpr analyze` | Opens the analysis window in the client (see "Destructive analysis") |
| `!bpr lab [typeID]` | Opens the lab window in the client for a target product or blueprint type (see "Lab") |
| `!bpr probe` | Opens the client probe window (see "Client code") |

The command text is not sent to Local; the answer appears as the chat error line.

The points for 100% follow the value of the materials of one production run: `1000 x (value / 40000) ^ 0.3`, rounded
to 50 and kept between 100 and 50000. For example Antimatter Charge S needs 350, Heavy Missile Launcher I 950, Caldari
Navy Ballistic Control System 1250, Rifter 1750, Cerberus 8250, Megathron 10300 and Avatar 50000. How the value is
found:

- A material without a base price is worth what its own recipe costs per unit, up to `pointsScaleRecipeDepth` (8)
  recipes deep. When no material has a base price, the base price of the product counts if it is higher.
- A recipe of a single material worth at most `pointsScalePlaceholderValue` (50 ISK) in total is a placeholder of the
  game data (Praxis and Gnosis are "built" from 1 Tritanium) and counts as no value.
- Types without any value (mostly rigs) need 1000, ships 5000.
- A Tech II type never needs fewer points than the Tech I type it is made from.

After the claim the type is closed: no more points and no blueprint drops for it. Copies (BPC) drop at most 5 times
per type.

Starter types are at 100% for every character from the start, new and old. Their blueprint original can be claimed
again and again; they get no points and drop no blueprints. `!bpr` sums them up in one line after your research
(`Starter types: 15 - claim any time ...`); the `Starter` tab of the Codex lists them, and `!bpr status 443` answers
`Ship Scanner I: starter - claim any time (!bpr claim 443)`. The default list (`starterTypeIds`) is enough to build
an armed frigate; other mods can add types (see "For other mods"):

| Kind | Types (type ID) |
|---|---|
| Scanner | Ship Scanner I (443) |
| Frigates | Punisher (597), Merlin (603), Incursus (594), Rifter (587) |
| Small weapons | Gatling Pulse Laser I (450), Light Electron Blaster I (562), 125mm Gatling AutoCannon I (484), Rocket Launcher I (10629), Light Missile Launcher I (499) |
| Ammunition | Multifrequency S (246), Antimatter Charge S (222), EMP S (185), Mjolnir Rocket (2512), Mjolnir Light Missile (212) |

## How to research

1. Scan an NPC that flies a real fit (Living New Eden pirates) with a Ship Scanner. Each new item you see on it
   (the hull, fitted modules, charges) gives 25 points once (`scanPoints`). The scan is remembered for 2 hours.
2. Destroy that NPC while the wreck is yours. Every scanned item type gets 50 more points (`killPoints`), and the wreck may hold one
   blueprint of a scanned type: usually a copy (10 runs, ships 1 run), sometimes the original. Only NPCs you scanned
   yourself count, and the scan is forgotten when the server restarts.
3. Check `!bpr`, and `!bpr claim <typeID>` at 100%.

Ordinary NPCs (the usual EveJS spawns without a real fit) count only for ships. Their scan reveals one type: the
player ship with the same model (same `graphicID`, for example Angel Marauder gives the Cynabal), or else the player
ship with the same hull in other colours (for example Outlaw Destructor gives the Kestrel). When several ships share
the model or the hull, the one with the lowest type ID that has a blueprint is used. Their modules give nothing, and
an NPC whose hull has no player ship gives nothing. Scan and kill points and the blueprint drop then work as for a
real-fit hull. Off with `discoveryVanillaShips` (`EVEJS_BPR_DISCOVERY_VANILLA_SHIPS=0`).

The hull names come from `data/hull-graphics.json`. If that file is missing or broken, the log shows one
`hulls: off - <problem>` line and only NPCs with the same `graphicID` count. After an SDE update build it again from
`graphics.jsonl` of the SDE and the item type table of the server:
`node mods/blueprintResearch/tools/hullGraphics.js --graphics <graphics.jsonl> --types <itemTypes data.json>`.

Blueprint copies from wrecks need the `blueprintDrops` mod with its salvage copy fix; without it only originals drop.
While discovery is on, the random blueprint pool of `blueprintDrops` is switched off.

## Market

Blueprint originals and reaction formulas (category 9, `marketFilterCategoryIds`) of the NPC market seed are hidden:
no NPC sell orders to buy them, no NPC buy orders to sell them to (`marketFilterBuys`). Player orders stay, because
only order IDs from the seed range (`marketSeedOrderIdMin`) are removed. Summary rows of the market browser
(`marketFilterSummaries`) carry no order ID, so a category 9 type disappears from the summaries even when a player
sells it; its order list still shows the player orders.

### For server administrators

With this mod blueprint originals come only from research and loyalty point stores. Turn off the market mode of
Custom Types (`shopMarketEnabled` off in the launcher, or `EVEJS_CUSTOMTYPES_SHOP_MARKET_ENABLED=0`): its shop sells
originals of PI and officer blueprints on the market, and their orders would vanish from the summaries anyway.
Custom Types cancels its open shop orders at the next start.

With `marketAllRegions`, put the `--require` of `blueprintResearch` before the one of `marketAllRegions`: the filter
then runs before the foreign rows are ranked and capped. In the other order no seed blueprint shows either, but player
rows of other regions can be cut, and the log says `WARN market filter wraps marketAllRegions`.

## Bought and built items give no analysis points

Items a character buys from the NPC market (Custom Types shop included) or manufactures are counted per character and
item type. Destructive analysis uses up this count first and gives no points for those items, so buying or building
items to destroy them gives no blueprint. Manufactured items count for the character who installed the job. Items
from other players (contracts, trade, player market orders) are not counted. Delivery events are kept for
`noPointsEventRetentionMs` (30 days) and pruned at server start; the count itself stays.

## Client code

At login the server sends `client/blueprintResearch.py` to the game client inside the login code (`signedFunc`), the
same way as Ship Wing. The hook checks the SHA-256 of `server/src/network/tcp/handshake.js` against
`clientHandshakeHashes`; an EveJS update with a changed file turns the client code off until the new hash is added.
Load order of the `--require` lines: `blueprintResearch` before `moonOreAnomalies` and `droneClassBalance` (otherwise
`LOAD_ORDER`, no client code) and before `marketAllRegions`. Ship Wing and Living New Eden can stand before or after
it.

`!bpr probe` opens a test window in the client. It checks item icons, a text field, dropping an item stack from
the hangar and the names of item types, and `Send report` writes the results to the server log as
`[blueprintResearch] probe p.<key>=<value>` (one report per character every `reportMinIntervalMs`, 60 s). Without
client code in the current session the command answers `Client code not loaded, relog.`

## Codex window

`!bpr codex` opens the Codex window. Tabs: `Starter` (starter types, at 100% from the start), `Catalog` (every
researchable type, with a name filter), `In progress`, `Discovered` (claimed originals and dropped copies), `Scans`
(types revealed by your live ship scans) and `Analysis`. A starter row shows `Starter - claim any time` in every tab and
keeps its `Claim blueprint` button after a claim; each click sends another original to Redeem Items. The header shows
the number of starter types next to the research counts.
Each row and the tree show the points and the points needed next to the percent, for example `75 / 5000  1%`.
A selected row shows the type icon, a progress bar, points from kills, scans, analysis and use, blueprint copies `x/5`, the
original state and, at 100%, a `Claim blueprint` button that puts the original into Redeem Items (station inventory). The window
refreshes every `codexPollMs` (5 s) while it is open; `codexPageSize` rows per page. `Open analysis` in the
`Analysis` tab opens the analysis window.

Version 0.5.1 adds the `Tree` tab. `Show tree` on a selected row, or a typeID typed into the field of the tab, shows
what the product is made of: components, reaction products and raw materials from the manufacturing and reaction
recipes, `codexTreeMaxDepth` (4) levels down and `codexTreeMaxNodes` (80) nodes at most. Each node has its icon, the
quantity per run, a progress bar and the ways to get its points: `Scan/Loot`, `Flow`, `Lab`, `Starter`, `Shop`,
`Loot (mod)` or `No path`. A raw material has no bar; a type already shown higher in the tree says `see above`, a
recipe loop `cycle` and a node below the depth limit `more...`. A click on a node shows its points by source with
`Open lab` and `Show tree` buttons. The tree is a view only, it changes no rules. Off with `codexTreeEnabled`.

## Destructive analysis

Docked at a station, a character can destroy items from its item hangar there for research points: `analysisPoints`
(10) per production run, up to 100% of the type. Items made in batches count by the units one run of their blueprint
makes: ammo made 100 per run gives 10 points for 100 rounds and 1 point for 10; a stack too small for a whole point
is not destroyed. The whole stack is destroyed but points round down, so units short of a whole point give nothing:
199 rounds give 19 points. With `analysisPointsPerRun` off every unit gives `analysisPoints`. Open the window with `!bpr analyze`, with `Open analysis` in the Codex or with
`Analyze for Blueprint Research` in the right-click menu of a hangar item. Drag item stacks from the hangar into the
window (or use `Add from hangar` and tick them). The right side shows the price of every item before anything
happens: points before and after, copies `x/5`, units that give no points because they were bought or built, and why
an item cannot be analysed (blueprints, assembled ships, containers with contents, items with no blueprint to research,
types already at 100% or claimed). `Analyze` and then `Confirm` destroys the items that give points; at most
`analysisMaxItems` (20) items per analysis. The quote is valid for `analysisQuoteTtlMs` (2 min); when an item changed
in the meantime the window shows a new quote and nothing is destroyed.

Every destroyed stack is written to the data file before the item is removed. When the server stops in between, the
next start finishes or cancels the open entries (`analysis recovery ...` in the log); an entry whose outcome stays
unclear is kept and checked again at the next start.

## Research by use

Modules a pilot cycles in space give research points for that module, and cycles with a loaded charge give points
for the charge: `usageCyclesPerPoint` (20) module cycles or `usageChargeCyclesPerPoint` (50) charge cycles per point;
every module of a grouped weapon bank counts. Weapons and other offensive modules count only on NPC targets. While a
ship fires at NPCs it is in combat, and the hull gets one point per `usageHullMsPerPoint` (one minute) of combat.
Repairers, boosters and propulsion modules count only during combat; modules on other objects (mining, salvaging)
count always. Shooting other players gives nothing unless `usageCountPlayerTargets` is on. Points are saved every
`usageFlushMs` (one minute); use from the last minute before a server stop is lost. Use gives at most
`usageDailyPointsPerType` (50) points per item and `usageDailyPointsPerCharacter` (300) per character in one UTC
day, and takes research of an item at most to `usageMaxPercent` (50%); the rest comes from scans, kills or analysis. The Codex shows these points as `Use`.

Drones and fighters do not count.

Use that has not made a whole point yet is kept per character and item; it is forgotten after `usagePendingIdleMs`
(one hour) without new use of that item. At most `usageMaxPending` (20000) such entries are kept; above that, new
items give nothing until old entries expire, and the log says so once.

Known limitation: grouping or ungrouping weapons while they cycle ends the count for that activation; the remaining
cycles count again after the next activation. Use is then counted too low, never twice.

Version 0.2.0 moves the data file to schema 4 at its first start. An older version (0.1.x) then refuses the data
file (`SCHEMA_FUTURE`) and the mod stays idle until 0.2.0 or later runs again or a copy of the data file from before
the update is put back.

## Points from production

Research of an item also researches what it is built from. Points a character gets for an item from scans, kills,
analysis, use or `!bpr points` flow down its manufacturing or reaction recipe: each component gets `flowFactor` (half)
of the points, split by the value of the materials (quantity times base price; equal parts when no material has a
price), and the next level again half of that, down to `flowMaxDepth` (4) levels and at most `flowMaxNodesPerGrant`
(64) components per grant. Only the part of a gain that is below 100% of the item flows. Points that came from the
flow do not flow again, so loops in recipes end. Starter types and claimed items get nothing.

The flow gives at most `flowDailyPointsPerType` (250) points per component and `flowDailyPointsPerCharacter` (2000)
per character in one UTC day, and takes a component at most to `flowMaxPercent` (100%). Which sources flow is
`flowSources` (settings files only). The Codex shows these points as `Flow`.

Claiming an original (`!bpr claim` or the Codex) also gives each direct researchable component
`claimComponentPercent` (25%) of its target, once per claim; `0` turns this off.

Reaction formulas are researched like blueprints while `reactionFormulasEnabled` is on; they drop only as originals,
never as copies.

Version 0.4.0 moves the data file to schema 5 at its first start. An older version then refuses the data file
(`SCHEMA_FUTURE`) and the mod stays idle until 0.4.0 or later runs again or a copy of the data file from before the
update is put back.

## Lab

The lab researches one chosen target with items from the station hangar. Open it with `!bpr lab <typeID>` or the
`Open lab` button of a Codex row, drag items into it or use `Add from hangar`, check the quote and press `Run lab`,
then `Confirm`. The window lists the items the target accepts with their points per 100 units:

- materials of the target's recipe (and one level deeper with `labRecipeDepth` 2): the target times
  `labRecipeEfficiency` (0.1) times the material's share of the recipe value, spread over the quantity of one run;
- datacores (group `labDatacoreGroupIds`) of the invention that makes the target's blueprint: `labDatacorePoints`
  (5) per unit, scaled to the target;
- items of the same group as the target: the target times `labRelatedEfficiency` (0.02) times their price share
  (at most 1);
- entries of `data/lab-overrides.json` (`labOverridesFile` replaces it), mode `add` or `replace`; an entry wins over
  the rules above, and among the rules the highest rate wins.

The lab costs no time and no ISK. It gives at most `labDailyPointsPerType` (200) points per target and
`labDailyPointsPerCharacter` (1000) per character in one UTC day and takes a target at most to `labMaxPercent`
(100%). Only the units needed are taken from a stack; the rest stays in the hangar. The target itself is not accepted
(`Use analysis for this item`). Bought or built items stay counted as no-points stock. Lab points flow to components
like other points and show as `Lab` in the Codex.

Version 0.5.0 moves the data file to schema 6 at its first start; progress and open analysis entries are kept. An
older version then refuses the data file (`SCHEMA_FUTURE`).

## Blueprints of other mods

Since 0.4.1 every blueprint pack of `mods/customTypes` has a declared way to get its blueprints in
`data/pack-paths.json`. The packs themselves stay unchanged.

```json
{ "version": 1, "packs": {
  "pi-blueprints": { "blueprintTypeIdMin": 340365, "blueprintTypeIdMax": 340435, "paths": ["research"] },
  "outlands-stations": { "blueprintTypeIdMin": 341701, "blueprintTypeIdMax": 341705, "paths": ["research", "shop"],
    "types": { "341701": ["starter"] } },
  "season-trophies": { "paths": [] } } }
```

Paths: `research` (the blueprints of the range are researched like any other: scans, kills, analysis, use, flow),
`starter`, `loot` (another mod gives the blueprint), `shop` (Custom Types shop or LP), `excluded` (no research on
purpose). `types` sets the path of single blueprints. Only `research` changes the game; the other paths are used by
the coverage report. Blueprints inside the generated range (`generatedBlueprintTypeIdMin`..`Max`) follow
`generatedBlueprintsEnabled` as before.

`packPathsEnabled` off, or a file that cannot be read or has an error (unknown path, ranges that overlap), means no
pack range is researched (as in 0.4.0); the log then shows `packPaths: error - <problem>`. `packPathsFile` replaces
the file of the mod with a file of the administrator.

## Coverage report

At start, once the catalog is read, the log shows how many blueprints have a way to 100% or to the original:

`[blueprintResearch] coverage: blueprints=<n> covered=<n> flow=<n> lab-only=<n> excluded=<n> orphans=<n> ms=<n>
e.g. <name> (<typeID>), ...`

A blueprint is covered by `combat` (the product category is in `coverageCombatCategoryIds`, default ships, modules,
charges, drones and fighters, while scans, analysis or use are on; an approximation, because NPC fits are not
static), `starter`, a declared `starter`, `loot` or `shop` path, or `flow`: the most points that can flow to the item
from combat items that use it (`flowFactor` per level down to `flowMaxDepth`, capped at `flowMaxPercent`) plus
`claimComponentPercent` for each direct combat item that uses it reach the target, or `lab` (while `labEnabled` is on
and the lab accepts at least one item for it; `lab-only` counts blueprints whose only way is the lab). `excluded`
blueprints are counted apart. An orphan has no way at all.

`node mods/blueprintResearch/tools/coverage.js` prints the full orphan list from the SDE
(`_local/sde/eve-online-static-data-3724492-jsonl`, `--sde <dir>`) and the packs (`mods/customTypes/data`,
`--packs <dir>`); `--json` prints JSON. Without the SDE it uses `test/coverage/vanilla-facts.json`. The test
`--only coverage` fails on a pack without a declared path, on a pack blueprint outside its declared range and on an
orphan that is not in `test/coverage/orphan-exceptions.json`. After an SDE update refresh the facts with
`tools/coverage.js --write-facts`.

## Tech tree gating

Version 0.6.0 adds an optional rule, off by default (`gatingEnabled`). While it is on, a type needs its required parts
before its original can be claimed: the direct researchable parts of its recipe with at least `gatingMinShare` (5%) of
the recipe value, at most `gatingMaxPrerequisites` (3), and for a Tech II blueprint also the Tech I item it is invented
from (`gatingInventionPrerequisite`). A part counts once it has `gatingRequirePercent` (50%) of research, is claimed or
is a starter type; `gatingCategoryPercents` sets another percent per product category (`0` = no gating there).

Points still come in from every source. A type at 100% with a missing part is `LOCKED` instead of `READY`: `!bpr claim`
answers `Locked - research first: <part> <percent>/<need>%; ...`, `!bpr status` ends the line with `locked`, the Codex
row has the state `LOCKED` and the missing parts, and the Codex header counts locked types apart from ready ones. Loot
gives no original of a locked type; copies still drop. Once the parts are researched the type is `READY` again at
once. Starter types (settings and other mods) are never locked and are never a required part.

The rule is built again from the catalog, the recipes and the coverage report at every catalog read. A required part
with no way to its percent except the claim bonus of the type that needs it is left out (`droppedUncovered`), so no
type stays locked for good. `tools/coverage.js --gating` prints the numbers for the game data.

Version 0.6.1 shows the rule in the Codex window. A locked type has the state `Locked` and the details list the
missing parts (`Requires: <part> <percent>/<need>%; ...`), also while it is still researching; the claim button stays
for `Ready to claim` only, and a refused claim shows the same list. In the `Tree` tab a part that holds its parent back
is marked in the locked color with `needs <need>%`, and a locked root shows `Locked by <n> parts`. `GetTree` nodes carry
`locked`, `need` and `blocks` (all `0` while `gatingEnabled` is off).

## Settings

| Key | Default | Effect |
|---|---|---|
| `enabled` | `true` | Whole mod. Off = nothing is installed and no data file is created |
| `discoveryEnabled` | `true` | Points and drops from scans and kills |
| `claimEnabled` | `true` | `!bpr claim` |
| `debugCommands` | `false` | `!bpr points` |
| `starterEnabled` | `true` | Starter types: at 100% for everyone, claimed any number of times |
| `starterTypeIds` | `[443, 597, 603, 594, 587, 450, 562, 484, 10629, 499, 246, 222, 185, 2512, 212]` | Starter product or blueprint type IDs (settings files only, no environment variable). Types of other mods' ranges are allowed here |
| `starterExternalEnabled` | `true` | Types added by other mods count too |
| `starterMaxTypes` | `32` | Most starter types; the rest is skipped with a log line |
| `starterClaimCooldownMs` | `0` | Minimum time between two claims of the same starter blueprint by one character (0 = no limit; kept in memory only) |
| `pointsToBpo` | `1000` | Points for 100% of an item worth `pointsScaleReferenceValue`; without the scale and for types without a value every item needs this (ships: times `shipPointsMultiplier`, default 5) |
| `pointsScaleEnabled` | `true` | Points for 100% follow the material value of one run |
| `pointsScaleReferenceValue` | `40000` | Value in ISK that needs exactly `pointsToBpo` |
| `pointsScaleExponent` | `0.3` | Strength of the scale (0 to 1; 0.25 flatter, 0.5 steeper) |
| `pointsScaleMin` | `100` | Fewest points for 100% on the scale |
| `pointsScaleMax` | `50000` | Most points for 100% on the scale |
| `pointsScaleStep` | `50` | Scaled points are rounded to this step (settings files only, no launcher field) |
| `pointsScaleRecipeDepth` | `8` | Recipes followed to value a material without a base price (0–16, 0 = such a material counts as 0; no launcher field) |
| `pointsScalePlaceholderValue` | `50` | A single-material recipe worth at most this many ISK counts as no value (0 = off; no launcher field) |
| `scanPoints` | `25` | Points per new item type seen in a scan |
| `killPoints` | `50` | Points per scanned item type when the scanned NPC is destroyed |
| `dropChance` | `0.02` | Chance of a blueprint drop per destroyed NPC |
| `bpoShare` | `0.10` | Share of originals among the drops |
| `marketFilterEnabled` | `true` | Seed blueprints hidden on the NPC market |
| `noPointsEnabled` | `true` | Bought and built items counted, no analysis points for them |
| `clientWindowEnabled` | `true` | Client code sent at login and the `blueprintResearchSvc` service |
| `clientProbeEnabled` | `true` | `!bpr probe` |
| `clientNeocomEnabled` | `true` | Blueprint Research button in the Neocom; a click opens or closes the Codex |
| `analysisEnabled` | `true` | Destructive analysis: window, `!bpr analyze` and the item menu entry. Works only while `noPointsEnabled` is on and its hooks are applied |
| `analysisPoints` | `10` | Points per analysed production run (per unit when `analysisPointsPerRun` is off) |
| `analysisPointsPerRun` | `true` | Analysis points count per production run of the blueprint, not per unit |
| `analysisMaxItems` | `20` | Item stacks per analysis |
| `labEnabled` | `true` | Lab: window, `!bpr lab` and the Codex button; off = no window and the lab refuses |
| `labRecipeEfficiency` | `0.1` | Share of the target given for recipe materials |
| `labRecipeDepth` | `1` | Recipe levels accepted (1–2) |
| `labDatacorePoints` | `5` | Points per datacore for a target of `pointsToBpo` |
| `labDatacoreGroupIds` | `[333]` | Datacore groups (settings files only) |
| `labRelatedEfficiency` | `0.02` | Share of the target given for items of the same group |
| `labDailyPointsPerType` | `200` | Lab points per character and target per UTC day |
| `labDailyPointsPerCharacter` | `1000` | Lab points per character per UTC day |
| `labMaxPercent` | `100` | The lab alone takes a target at most to this percent |
| `labMaxItems` | `20` | Item stacks per lab run (1–50) |
| `labQuoteTtlMs` | `120000` | How long a lab quote stays valid |
| `labInputsPageSize` | `40` | Accepted items listed per page (5–200) |
| `labOverridesFile` | `""` | Path of a lab override file that replaces `data/lab-overrides.json` |
| `codexTreeEnabled` | `true` | `Tree` tab of the Codex and its `GetTree` call; off = no tab |
| `codexTreeMaxDepth` | `4` | Recipe levels shown in the tree (1–6) |
| `codexTreeMaxNodes` | `80` | Nodes shown in one tree (10–128) |
| `gatingEnabled` | `false` | Tech tree gating: an original needs its direct parts researched first (see "Tech tree gating") |
| `gatingRequirePercent` | `50` | Research percent each required part needs (1–100) |
| `gatingMaxPrerequisites` | `3` | Required parts per blueprint at most (1–16) |
| `gatingMinShare` | `0.05` | Smallest value share of a recipe material that makes it a required part (0–1) |
| `gatingInventionPrerequisite` | `true` | A Tech II blueprint also requires the Tech I item it is invented from |
| `gatingCategoryPercents` | `[]` | Required percent per product category, entries `"<categoryId>:<0-100>"`, 0 = no gating (settings files only) |
| `usageEnabled` | `true` | Research by use (modules, charges, hulls in combat against NPCs) |
| `usageCountPlayerTargets` | `false` | Modules used on other players' ships count like on NPCs |
| `usageCyclesPerPoint` | `20` | Module cycles per point (each module of a grouped bank counts) |
| `usageChargeCyclesPerPoint` | `50` | Cycles with a loaded charge per point of the charge |
| `usageHullMsPerPoint` | `60000` | Milliseconds of combat per point of the hull |
| `usageDailyPointsPerType` | `50` | Points from use per character and item per UTC day |
| `usageDailyPointsPerCharacter` | `300` | Points from use per character per UTC day |
| `usageMaxPercent` | `50` | Use alone takes research of an item at most to this percent |
| `usagePendingIdleMs` | `3600000` | Use short of a whole point is forgotten after this long without new use of the item |
| `flowEnabled` | `true` | Points flow down recipes to components |
| `flowFactor` | `0.5` | Share of the points each recipe level passes on (0–1) |
| `flowMaxDepth` | `4` | Recipe levels the flow goes down (1–8) |
| `flowMaxNodesPerGrant` | `64` | Components reached by one grant at most (1–512) |
| `flowDailyPointsPerType` | `250` | Flow points per character and component per UTC day |
| `flowDailyPointsPerCharacter` | `2000` | Flow points per character per UTC day |
| `flowMaxPercent` | `100` | Flow alone takes research of a component at most to this percent |
| `flowSources` | `["scan","kill","analysis","usage","lab","debug"]` | Sources whose points flow (settings files only; `flow` is dropped with a warning) |
| `claimComponentPercent` | `25` | Percent of the target each direct component gets when an original is claimed (0 = off) |
| `reactionFormulasEnabled` | `true` | Reaction formulas can be researched |
| `packPathsEnabled` | `true` | Blueprint packs with the `research` path in `data/pack-paths.json` are researched |
| `packPathsFile` | `""` | Path of a pack path file that replaces the file of the mod (empty = the file of the mod) |
| `coverageReportEnabled` | `true` | `coverage:` line in the log at start |
| `coverageLogExamples` | `5` | Orphans named in the `coverage:` line (0–20) |
| `coverageCombatCategoryIds` | `[6,7,8,18,87]` | Product categories counted as `combat` in the coverage report (settings files only) |
| `catalogRetryMs` | `60000` | Wait before the blueprint catalog is read again after a failed read |
| `generatedBlueprintsEnabled` | `true` | Generated blueprints (typeIDs `generatedBlueprintTypeIdMin`..`generatedBlueprintTypeIdMax`, default 342000–346999) can be researched |

Types of other mods (typeIDs `excludeTypeIdMin`..`excludeTypeIdMax`, default 340000–349999) are not researched. The
exceptions are the research blueprint packs of `mods/customTypes` (researched while `generatedBlueprintsEnabled` is
on) and the packs with the `research` path in `data/pack-paths.json` (see "Blueprints of other mods"). Without those
packs installed there is nothing to add. A product inside the excluded range is researched only when its blueprint
is in a `research` pack.

Every key can be set in `settings.json`, as `EVEJS_BPR_<KEY_IN_UPPER_SNAKE_CASE>` in the environment, or in
`<EVEJS_DATA_ROOT>/mods/blueprintResearch/settings.override.json` (wins over the environment). The full key list is
`SPEC` in `config.js`.

Fast industry jobs are not part of this mod; they are in `mods/outlands`.

## For other mods

A mod adds starter types without requiring this mod. The list of each mod replaces its previous list; the order of
`--require` does not matter, the list is read on every lookup.

```js
const KEY = Symbol.for("evejs.blueprintResearch.starterTypes");
const box = globalThis[KEY] instanceof Map ? globalThis[KEY] : (globalThis[KEY] = new Map());
box.set("<modId>", [37450, 341700]);          // product or blueprint type IDs, replaces this mod's previous list
const consumer = globalThis[Symbol.for("evejs.blueprintResearch.starterConsumer")]; // { version: 1, active, external } or undefined
```

`consumer` is set when this mod loads; `active: false` means starter types are off, `external: false` means lists of
other mods are ignored. A type needs a blueprint definition in the game data; a type without one is skipped with a log
line.

## Data

Progress is stored in `<EVEJS_DATA_ROOT>/mods/blueprintResearch/blueprintResearch.sqlite` (natively
`_local/mods/blueprintResearch/`). The mod needs `better-sqlite3` from `server/node_modules`; without it the mod stays
idle and the server runs.

## Log lines

- `[blueprintResearch] probe ok (22 modules)` or `[blueprintResearch] DRIFT <file>.<symbol> missing - <pillar> off`
  (`<pillar> kept (optional)` for `itemTypeRegistry.listItemTypes` and the custody receipt cleanup)
- `[blueprintResearch] active - discovery=on claim=on market=on noPoints=on analysis=on usage=on flow=on lab=on tree=on gating=off store=<path>`
  (`usage=off` when `usageEnabled` or all three use sources are off, `usage=drift` with `usage off - <reason>` when the
  scene module methods are missing; `market=drift` when the market daemon could not be wrapped; when the daemon loads
  after start, `market=on` only means the filter is set up, and a later `market daemon not wrapped - <reason>` line
  means it is off; `analysis=drift` with
  `analysis off - <reason>` when the item seams are missing or `noPoints` is not `on`; the client then gets no
  analysis menu entry or button)
- `[blueprintResearch] starter: on (<n> types: <names>)` at start and when the list changes, or `starter: off`;
  `starter: type <id> has no blueprint - skipped` once per missing type
- `[blueprintResearch] recipes: products=<n> edges=<n> ms=<n>` when the catalog is first read (while `flowEnabled`,
  `labEnabled`, `codexTreeEnabled` or `gatingEnabled` is on or `claimComponentPercent` is above 0)
- `[blueprintResearch] points: scaled=<n> fallback=<n> min=<n> max=<n>` when the catalog is first read: types whose
  points follow their value, types on the flat points, and the lowest and highest points for 100% (` (scale off)`
  while `pointsScaleEnabled` is off)
- `[blueprintResearch] packPaths: on (<n> packs, <n> research ranges)` at start, `packPaths: off`, or
  `packPaths: error - <problem>` and `packPaths: off - blueprints of other mods' packs are not researched`
- `[blueprintResearch] coverage: blueprints=<n> covered=<n> flow=<n> lab-only=<n> excluded=<n> orphans=<n> ms=<n>
  e.g. ...` when the catalog is first read (while `coverageReportEnabled` is on)
- `[blueprintResearch] gating: on gated=<n> edges=<n> invention=<n> droppedUncovered=<n> ms=<n> e.g. <type> needs
  <part>, ...` when the catalog is first read, `gating: off` while `gatingEnabled` is off, or `gating: off - <reason>`
  when the rule cannot be built (nothing is locked then)
- `[blueprintResearch] summary ... lockedClaims=<n> lockedBpoSkipped=<n>`: claims refused as `LOCKED` and originals
  left out of loot because their type was locked
- `[blueprintResearch] flow: pruned <n> old daily rows` at start; `flow: error <reason> ... - further errors this
  minute are only counted` when a flow write fails (the grant itself is kept)
- `[blueprintResearch] usage flush characters=<n> points=<n> capped=<n>` (with `log`, when points were given)
- `[blueprintResearch] usage: <n> pending entries reached - ...` once, when `usageMaxPending` is full
- `[blueprintResearch] analysis character=<id> quote=<id> done=<n> aborted=<n> pending=<n> points=<n>` (with `log`)
- `[blueprintResearch] analysis recovery done=<n> aborted=<n> ambiguous=<n> first=<op>` at start when entries were
  open; `analysis ambiguous op=<op> ...` when the item removal gave no clear answer
- `[blueprintResearch] lab character=<id> target=<typeID> quote=<id> done=<n> aborted=<n> pending=<n> points=<n>`
  (with `log`); lab entries open at start are settled by the `analysis recovery` line
- `[blueprintResearch] lab: related off - <reason>` once, when the item type list cannot be read; the lab then
  accepts no items of the target's group, recipe materials and datacores still work
- `[blueprintResearch] custody receipts not retired - <reason>` when the item ledger could not drop the receipts of
  settled analysis or lab entries (costs only ledger size)
- client: `BPR_UI:MENU:invitemmenu` (menu entry installed) or `BPR_UI:MENU:missing`
- `[blueprintResearch] BPR_UI:WRAPPER_READY ...` at the first login, then `[blueprintResearch] client delivery ready`
  or `[blueprintResearch] client delivery refused reason=<reason>`; the client prints `BPR_UI:DELIVERED:build=<build>`
- `[blueprintResearch] client delivery skipped - signedFunc would be <n> bytes (limit 262144); ...` once, when the
  login code would grow over 256 KB and the window code is left out (later skips at debug level)
- `[blueprintResearch] drop BPC character=<id> npc=<id> blueprint=<typeID> runs=<n> points=<n>` (with `log`)
- `[blueprintResearch] codex claim character=<id> type=<typeID> ok blueprint=<typeID> duplicate=<bool>` or
  `... refused reason=<reason>` (with `log`)
- `[blueprintResearch] WARN blueprintDrops salvage copy fix inactive - blueprint copies will not drop`

## Tests

`node mods/blueprintResearch/test/run.js` (`--only <file or test name>`).
