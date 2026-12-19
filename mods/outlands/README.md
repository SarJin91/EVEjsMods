# Outlands

Survival rules for a harsh New Eden on EveJS. It has fast industry, player stations you deploy yourself (services,
hangar limits, a free corporation and alliance, a My stations window), ice anomalies and ice buy orders, stargate
fuel, NPC station repair, an empire market with a sell type check, fog of war, a visited-only map and
risk of loss (ship insurance, full loot, medical clone, implants and skill points). With Living New Eden, NPCs fly
real player fits everywhere.

Outlands needs the blueprintResearch mod: the launcher enables Outlands only together with it.

## For players

- **What you see:** survival rules for a harsh New Eden: fast industry, your own deployable stations, stargate fuel, fog of war, a visited-only map and full risk of loss (insurance, full loot, clones and skill points).
- **Where:** in space and at your stations; the **My stations** window lists the stations you deployed.
- **What to turn on:** the mod in the launcher together with **Blueprint Research**, **Custom Types** and **Custom Types client data**, then restart the server. Best on a new world.
- **Check:** in a frigate or bigger, a stargate jump asks for fuel from the fuel bay (capsules, shuttles and corvettes jump free). Test build.

## Industry speed

Outlands makes industry jobs fast: at server start it sets the EveJS key `industryJobSpeedMultiplier`
(manufacturing, research, copying, invention and reactions) to `industryJobSpeedMultiplier` of Outlands, default
`1000` (a job takes 1/1000 of the normal time). Jobs installed before keep their stored end time. Only the world
process changes the value.

### For server administrators

`industrySpeedOverride` decides when Outlands sets the value:

| Value | Effect |
|---|---|
| `ifDefault` (default) | Only when the EveJS value is still the EveJS default `1`. Another value from `config/mining.json` or `EVEJS_INDUSTRY_JOB_SPEED_MULTIPLIER` stays, and the log says `industry speed x<n> kept from the EveJS config` |
| `always` | The Outlands value replaces any EveJS value; the log names the replaced value |
| `off` | Outlands does not touch the EveJS value |

For retail job speed set `industrySpeedOverride` to `off`, or `industryJobSpeedMultiplier` to `1`. The value is set
in memory of the running world, the EveJS config files stay unchanged; saving the EveJS config while the server runs
restores the EveJS value until the next start. A value of `0` or below, or not a number, is refused with a
`config: warning` line and the EveJS value is left unchanged.

## Stations

Three Upwell citadels for players, shipped by the Custom Types pack `outlands-stations`
(`mods/customTypes/data/outlands-stations.json`, needs the Custom Types mod and its client data):

| Type | Size | Built from | Notes |
|---|---|---|---|
| 341700 Outlands Shelter | medium | Astrahus | a quarter of the Astrahus hit points, 2500 m3 (fits an industrial) |
| 341702 Outlands Station | large | Fortizar | Fortizar hit points |
| 341704 Outlands Citadel | extra large | Keepstar | Keepstar hit points, may be deployed in high-security space |

Blueprints 341701, 341703 and 341705 are sold in the Custom Types shop (5 million, 300 million and 10 billion ISK).
The Shelter blueprint needs only minerals and Industry I; the other two use the components, skills and times of the
Fortizar and Keepstar blueprints. Like every Upwell structure, a station is deployed by a player corporation.

EveJS knows structure types only from its `structureTypes` table, seeded once from the static data. At server start
Outlands adds or corrects the rows of the three types (family citadel, their size, services docking, fitting, repair
and insurance, no quantum core type) and clears the EveJS structure cache. The next start changes nothing. With
`stationsEnabled` off Outlands does not touch the table; rows written before stay, so stations already deployed keep
working as ordinary structures. If the EveJS table has no rows besides the Outlands ones (the EveJS seed did not
run), Outlands refuses with `VENDOR_NOT_SEEDED` and writes nothing.

## Deploying a station

Outlands stations are deployed like any Upwell structure, with these rules (only for the three Outlands types; every
other structure works as in EveJS):

- **Limit per pilot**: a character may have at most `stationMiniPerPilot` Shelters (default 2),
  `stationStandardPerPilot` Stations (1) and `stationHugePerPilot` Citadels (1) deployed at a time; `0` turns the
  size off. Over the limit the client shows a message and the item stays in the cargo hold.
- **Short anchoring**: the time from deployment to online of every Outlands station is `stationAnchoringMinutes`
  (15) instead of about 24 and a half hours, whatever its size. The vulnerable window before anchoring and the
  onlining window after it each get a third of the time, at most the 15 minutes of EveJS, and anchoring gets the
  rest (15 minutes = 5 + 5 + 5). Reinforcement, repair and unanchoring keep the EveJS times. A station in one of
  these phases at server start is shortened too. If the change
  fails the station anchors in the EveJS time and the log says `stations: anchoring of <id> keeps the EveJS time`.
- **No wormholes or Pochven**: there is no asset safety there, so deployment is refused before the item is used.
- **Built-in quantum core**: the core is installed right after deployment; no core item is needed and none drops.
- **Public docking** (`stationPublicDocking`): a station deployed with the corporation default profile gets the
  profile `Outlands public docking` (one per corporation, with the access group `Outlands public docking <corp>`
  holding everyone). A profile chosen by the player stays. The owner may edit the profile; Outlands does not touch
  it again.
- **No offices**: the offices service stays offline and cannot be brought online.
- **No abandonment** (`stationAbandonGuard`): every `stationAbandonRefreshMinutes` (360) Outlands sets the abandon
  time of a station in low power to `stationAbandonHoldHours` (168) from now, so the EveJS abandon warnings never
  start and the station never becomes abandoned while the server runs. The same check installs a missing core and
  sets online offices offline. After a server stop longer than the hold time EveJS may abandon a station on its
  first tick, before the check.

## Built-in services

Every Outlands station that is online (shield vulnerable or later, also in reinforcement) gets from Outlands a
Standup Reprocessing Facility I, a Standup Manufacturing Plant I and a Standup Cloning Center I
(`stationBuiltInServices`, one switch per module: `stationBuiltInReprocessing`, `stationBuiltInManufacturing`,
`stationBuiltInCloneBay`). They go to free service slots and are put online; with no free slot a module is skipped
and the log says so once. A module granted once is not granted again while it exists; a module turned offline by
the owner stays offline. A damaged station cannot online modules: Outlands tries again after
`stationServicesRetryMinutes` (10). When a station enters hull reinforcement EveJS takes every service module
offline, as in EVE. The mod does not bring built-in modules back online; the owner onlines them again (no fuel
needed).

Built-in modules cannot be unfitted, stripped or moved, and they are removed before the loot of a destroyed station
and before an unanchored station hands its assets off, so they never reach a player. When this protection cannot be
installed, no module is granted and the log says `stations: built-in services off - built-in protection is off`.

Fuel 0 needs Custom Types with `dogma.effects` and its pack `outlands-stations` version 3, then ApplyClientData.
The pack gives the three station types a service fuel bonus of -100% for the clone bay, engineering and resource
processing service groups, so reprocessing, manufacturing, clone bay and the service modules the owner fits from
these groups use no fuel. Without ApplyClientData the client may still show the old fuel use; the server uses 0.
At start Outlands checks the station types: when one lacks the bonus for a built-in module, the log says
`stations: built-in <service> at <typeID> needs fuel - customTypes pack outlands-stations version 3 is not loaded`
and the start line adds `fuel needed (<services>)`. Those modules are still granted; with fuel in the station they
work as usual.

## Mini structures

The small outposts of a survival game are services of an Outlands station, the Outlands Shelter included:

- **Refinery**: the built-in reprocessing facility. EveJS reprocesses ore and ice in a structure whenever its
  reprocessing service is online (`stationBuiltInReprocessing`).
- **Printer**: the built-in manufacturing plant. Jobs in the station run at `industryJobSpeedMultiplier` like every
  other industry job (`stationBuiltInManufacturing`, see "Industry speed").
- **Storage**: the personal hangar of the station, with the ship and m3 limits of "Hangar limits"
  (`hangarLimitsEnabled`).
- **Clone point**: the built-in clone bay. A medical clone can be set in a structure only while its clone bay is
  online (`stationBuiltInCloneBay`, `medicalCloneNeedsCloneBay`, see "Medical clone").
- **Mobile depot**: as in EveJS, no change.

`stationBuiltInServices` turns all built-in modules off at once; modules granted earlier stay in the station.

## Hangar limits

Every pilot has a personal hangar limit in each Outlands station (`hangarLimitsEnabled`):

- **Ships**: `stationMiniShipLimit` (5) assembled ships in a Shelter, `stationStandardShipLimit` (10) in a Station,
  `stationHugeShipLimit` (20) in a Citadel. Capsules are not counted.
- **Volume**: `stationMiniHangarVolumeLimit`, `stationStandardHangarVolumeLimit` and `stationHugeHangarVolumeLimit`
  (200,000,000 m3 each) of items in the hangar and the deliveries hangar: the packaged volume of every stack and of
  packaged ships, plus the contents of containers (up to `hangarContainerDepth` levels). Assembled ships and asset
  safety wraps are not counted. The old single key `stationHangarVolumeLimit` still works: it sets the per-size keys
  not given in the same place, and the log warns that it is replaced.

Each pilot uses their own limits, also in a station of another corporation. Only moves made by the pilot are
refused: dragging items into the hangar or a container in it, personal delivery (the recipient's limit), cargo
deposit from space, docking a ship, assembling a ship and unfitting modules and charges into the hangar (one
module, Strip Fitting, or a saved fit that swaps out what is fitted). Strip Fitting and a saved fit are checked
once for everything they would put in the hangar: either nothing moves or all of it does. Moves inside the same
hangar (stacks, containers) always work. When EveJS itself refuses the pilot (no docking access, delivery from
outside the station), its own message comes first. The client shows `Outlands Shelter hangar: 5 ships per pilot.`
or `Outlands Station hangar: 200,000,000 m3 per pilot.` and the item stays where it was.
A capsule always docks; a ship in space cannot dock while the ship limit is full.

A personal industry job with its output in the hangar of an Outlands station (`hangarIndustryCheck`) cannot start
when its output, together with the output of the pilot's running jobs to the same station, would take the hangar
over the volume limit; materials taken from the same hangar are subtracted. The check runs before EveJS takes
materials or ISK, and the client shows the volume message followed by `Job output counts too.` Corporation jobs are
not checked. A finished job is always delivered.

Industry job delivery, market purchases, contracts, trades, reprocessing, asset safety and grants are never refused
and may take a pilot over the limit; then the pilot adds nothing more until the hangar is below it. If the count
fails, the move goes through and the log says `hangar: <move> not checked - <reason>`.

## Free corporation and alliance

A station belongs to a player corporation, so Outlands makes founding one free. It runs only when the station types
were registered at start:

- **Corporation** (`stationFreeCorporation`): the native "Create Corporation" window works as in EveJS; right after
  a successful founding the registration fee goes back to the founder (one refund per corporation). The fee must
  still be on the account for that moment. A founding EveJS defers to later gets no refund.
- **Alliance** (`stationFreeAlliance`): the CEO founds an alliance without the fee and without the ISK EveJS
  requires on the account. All other EveJS conditions stay (Empire Control 5, names, the corporation not in an
  alliance); when one fails EveJS answers as before. `/setalliance` in chat stays paid.
- **Skills** (`stationGrantSkills`): when a character is selected, Corporation Management, Megacorp Management and
  Empire Control are raised to level 5, a new character already at the first login. A failed grant does not block
  the login.

## My stations window

`!stations` (or `!outlands`, `!outlands stations`) in chat, or the Neocom button next to Ship Wing and Blueprint
Research, opens "Outlands - My stations": one card per station you launched, with its picture, system, security
and region, the state with a countdown, the use of your hangar (ships and m3) and the buttons "Set destination",
"Map" and "Info". A destroyed station stays listed for `stationsWindowDestroyedHours`. The window asks the server
again every `stationsWindowPollSeconds` while it is open.

The window code reaches the client at login, like the other client mods of this repository. Load Outlands before
`moonOreAnomalies` and `droneClassBalance`:

```text
--require /app/mods/outlands/loader.js --require /app/mods/moonOreAnomalies/loader.js ...
```

Otherwise the log says `window: client delivery refused reason=LOAD_ORDER` and `!stations` answers that the window
is unavailable. After an EveJS update that changes `handshake.js` the reason is `HANDSHAKE_HASH_MISMATCH`; add the new
hash from that line to `clientHandshakeHashes`.

## Ice anomalies

EveJS spawns ice fields only in the systems of its own ice table. Outlands adds more systems to that table: every
known-space system without EveJS ice gets an ice field with the chance `iceAnomalyDensity` (default `0.5`, so a
little over half of all systems have ice). Wormhole space stays as in EveJS. The choice depends only on
`iceAnomalySeed` and the chance, so the same systems have ice after every restart.

An added system takes its ice mix, its EveJS ice site and its respawn time from an EveJS ice system of the same
security band: one in the same region if there is one, else one of the same faction, else any. A band without any
EveJS ice system gets no added systems (the log counts them as `without donor`). Each added system keeps
`iceAnomalySlotsPerSystem` ice fields. Spawning, depletion and respawn are the EveJS ones.

With `iceAnomaliesEnabled` off, or a chance of `0`, Outlands leaves the EveJS ice table alone. After such a change,
or a new seed or chance, EveJS removes the ice field of a system that is no longer on the list the next time it
checks that system, and adds the fields of the new systems the same way. An EveJS update that adds or removes ice
systems can give an added system another donor, so its ice mix may change after the update.

## Ice buy orders

Every NPC station in known space and Pochven gets a large buy order for each of the seven ice products: Heavy Water,
Liquid Ozone, Strontium Clathrates and Helium, Hydrogen, Nitrogen and Oxygen Isotopes. The order belongs to the NPC
corporation of the station, so EveJS settles a sale like a seeded order: the seller gets the ISK, the goods are gone
and nobody pays. Prices are set per product (`iceBuyPrice<Product>`, `0` = no orders for that product, and
Outlands cancels the ones it placed earlier); each order
asks for `iceBuyOrderQuantity` units and a new one is placed once the station has less than `iceBuyOrderRefillBelow`
units wanted at that price. Any buy order at the station with at least that price and volume counts, also a player's.

Outlands checks the stations in passes: at most `iceBuyOrdersMaxPlacePerPass` new orders every
`iceBuyOrdersPassSeconds` while orders are missing, then a full check every `iceBuyOrdersRefreshMinutes`. The first
fill of all stations takes about an hour and a half with the defaults. The market itself is the only record, so a
restart places nothing twice. When a region sells a product from the EveJS seed at or below the buy price, that
product gets no orders in that region (logged once). Orders placed before a price change to a value above `0` stay
until they are used up.

### Safe removal

With `iceBuyOrdersEnabled` off and the mod still on, Outlands cancels its own ice buy orders at the next start (buy
orders of the station's NPC corporation for the seven products with the 3650-day duration) and leaves all other
orders alone. To remove the mod, turn `iceBuyOrdersEnabled` off, restart the server, wait for
`ice buy orders: cleanup done`, then remove the mod.

## Stargates

### Fuel

Every stargate jump burns isotopes from ice: Helium, Oxygen, Nitrogen or Hydrogen Isotopes (`gateFuelTypeIds`), taken
from the fuel bay first, then from the cargo hold. The amount is the hull mass divided by `gateFuelTonnesPerUnit`
tonnes, rounded up, at least `gateFuelMinUnits` and at most `gateFuelMaxUnits`. A whole jump is paid with one type:
the first type on the list with enough isotopes. With the defaults:

| Ship | Isotopes per jump |
|---|---|
| Venture | 3 |
| Endurance | 4 |
| Badger | 22 |
| Drake | 27 |
| battleship | about 200 |
| Orca | 300 |
| Providence | 1,800 |
| Hel | 3,300 |

Capsules, shuttles and corvettes jump for free (`gateFuelFreeGroupIds`), so a new pilot never gets stuck. Without
enough isotopes of one type the jump is refused with the amount and the ship and its cargo stay as they are. A jump
that EveJS refuses (too far, timers) gives the fuel back. The fuel is taken when the jump starts and the jump is
settled a few seconds later, when EveJS ends it: a jump that ends with the pilot still in the source system (client
disconnected during the jump, destination system not loaded, jump cancelled) gives the fuel back and costs no toll.
This check lives in memory: a server restart during those seconds keeps the fuel burned. A ship type without a known
mass jumps for free. Ansiblex
jump bridges, jump drives and wormholes do not use this fuel.

### Fuel bay

Every ship gets a fuel bay on the server, big enough for the isotopes of `gateFuelBayJumps` jumps (at least
`gateFuelBayMinM3` m3): Venture 0.36 m3 (1 m3 with the default minimum), Drake 3.24 m3, Hel 396 m3. Shuttles and
corvettes get one too. Only ice products fit in it, and a jump takes isotopes from the fuel bay before the cargo hold.
A ship with a larger fuel bay of its own and capsules stay as they are; a fuel bay set by a game master wins. With
`gateFuelBayEnabled` or `gateFuelEnabled` off nothing changes. Shrinking the size never removes isotopes already in a
fuel bay; only adding more is refused until it fits. With Small Mobile Bay for Every Ship both work together.
Isotopes stay in the fuel bay when `gateFuelBayEnabled` or `gateFuelEnabled` is switched off (or outlands is turned
off): the client then shows no fuel bay and cannot reach them, but they are not lost and come back when the fuel bay
is switched on again (they also drop from the wreck). Take them out of the fuel bay before switching it off.

### Toll (optional)

With `gateTollEnabled` on, every stargate jump also costs ISK by the mass of the hull: `gateTollIskPerTonne` per tonne,
rounded up, at least `gateTollMinIsk` and at most `gateTollMaxIsk`. With those defaults a Venture pays 1,200 ISK, a
cruiser about 12,000, a battleship about 100,000 and a freighter about 1 million. Capsules jump for free. The toll
leaves the game; the wallet journal shows it as a stargate jump fee. Without enough ISK the jump is refused with the
amount, the ship stays at the gate and neither the wallet nor the fuel is touched. A jump that EveJS refuses costs
nothing. The toll is charged when the pilot arrives in the destination system, so a jump that does not finish costs
nothing either. The toll works alone or together with the fuel.

## NPC station repair

Repair at NPC stations costs `repairCostMultiplier` times the EveJS price (default 10). The repair window and the
charged ISK grow together, because both come from the same EveJS price. Items without an EveJS price keep the default
EveJS repair price, without the multiplier. Repair in Upwell structures, Outlands stations
included, stays free as in EveJS; Nanite Repair Paste is not changed. A repair prepared before a restart keeps its
amount; a new multiplier works from the next server start.

## Empire market

At NPC stations of every faction except the pirate ones (`empireMarketFreeFactionIds`), the market window shows only
orders for allowed items: by default ore, moon ore and ice, gas, planetary raw materials, ice products, skillbooks
and blueprints (`empireMarketAllowedCategoryIds`, `empireMarketAllowedGroupIds`, `empireMarketExemptTypeIds`).
Sell and buy orders of other items at those stations are hidden, from the EveJS seed and from players alike; the
orders stay in the market and nothing is cancelled. Pirate stations and player structures show everything
(`empireMarketRestrictStructures` = on restricts player structures too). The station, system and region price
summaries hide other items at an empire station and in a system or region without a station with a free market,
unless the best offer of the item is at a pirate station or a free player structure. Only
the market window of a player is filtered: other mods and the Outlands ice buy orders read the market unchanged.
Item types unknown to EveJS are shown.

Buying and selling follow the same rule. An immediate buy or sell matches only the orders the window shows, so a
buy with a range can still reach a pirate station in range and the item is delivered there. Selling a forbidden item
at an empire station, and a standing buy order for it there, are refused with a message before EveJS takes anything:
the item stays in the hangar and no fee is charged (`empireMarketRefuseListings`). A multi-sell with one forbidden
item, or with an entry that cannot be read, is refused as a whole. Orders are read with the reader functions of the
EveJS market code itself, which Outlands makes reachable when that code loads, so the check sees the same items as the
sale. With `empireMarketRefuseListings` off, forbidden
items are only hidden from the market window and from immediate trades. Orders placed before the rule are not cancelled: they are hidden from the market, the
owner still sees them in the own orders list, can change the price and can cancel them as usual. Contracts and direct
trade are not changed, so forbidden items can still change hands at empire stations through a contract.

## Sell type check

EveJS takes the item type of a sale from the sell order sent by the client and does not compare it with the type of
the item being sold. Outlands refuses such a sale with a message before EveJS takes anything, at every station and
structure, when the item is of a different type than the one named in the order, for a multi-sell and a PLEX sale
alike (`sellTypeGuardEnabled`, independent of the empire market). An honest client never sends such an order, so
normal sales are not affected. The first refusal is written to the server log; later ones are only counted.

## Fog of war

The star map shows live data only for systems your character knows (`fogOfWarEnabled`). A system is known when
EveJS has recorded a visit of the character there, or when it is the current system of the session, so a character
docked in its starting system knows that system. EveJS records a visit each time the ship enters space in a system:
undocking, a jump, a login in space. The visits are stored by EveJS, stay after a server restart and are removed only
with the character; Outlands keeps no data of its own, and characters with an earlier history keep what they have
seen. Data of a known system is live, as in EveJS without the mod.

For a system the character does not know, the map gets:

- no map statistics (jumps, ship, NPC and pod kills, pilots, faction warfare values of the statistics view);
- no industry job count and no fleet beacon count;
- in the system objects (Solar System view) only the sun and the stargates (`fogOfWarSystemItemsKeepGroupIds`);
- no sovereignty owner, current or recent;
- no incursion. An incursion is shown when the character knows its staging system or any of its systems, and then it
  is shown with all its systems; the Incursions page of the Journal follows the same rule. Incursion reward reports
  are not changed.

What stays visible:

- stars, stargates, constellations and regions, which the client reads from its own static data;
- NPC stations and the station count of the map, NPC agents and the industry cost index;
- the system info window, the sovereignty panel, faction warfare and insurgency data, which do not come from the map
  service.

Other mods are covered as well: jumps and kills that Living New Eden adds to the map and its incursions are filtered
by the same rule.

If the visits cannot be read, or the session has no character, the map is passed unchanged and one line is written
to the log. Nothing is written to the game state.

Limits:

- The client keeps map statistics for about a minute, so a system you have just entered can show its numbers only
  after that time. A Solar System view opened before your first visit can stay as it was until the client asks again.
- The statistics cache of the client is shared by the characters of one client, so a character logged in less than
  a minute after another one can see the systems of the first character for that time.

## Visited-only map

The star map (F10) shows only the systems your character knows (`mapVisitedOnlyEnabled`). A known system is the same
as in "Fog of war": a system with a recorded visit, or the current system. With `mapVisitedOnlyStyle` `neighbors` (the
default) a system one stargate jump from a known system is a dark dot without a name and every other system is not
drawn at all, so the map shows where you can jump but not what lies further. `dim` draws every unknown system as a dark
dot without a name, `hide` draws none of them. The node of an unknown system is kept, so routes, waypoints and the
autopilot work as in EveJS.

The neighbors come from the stargates of EveJS (`space/worldData`): the server sends them with the known systems, and
the client asks again after each jump to a new system, so the neighbors of that system show up as dark dots a moment
later. After several quick jumps only one request runs at a time and it ends with the neighbors of the last system; with
the default limits that takes up to about 5 seconds. When the stargates cannot be read the start log says so and every
unknown system is drawn as in `dim`.

For a system the character does not know:

- the star is dark (`dim`, a neighbor in `neighbors`) or transparent (`hide`, any other system in `neighbors`), the
  label has no name and the tooltip and the extra mouse-over info are not shown;
- the Solar System map of that system shows only the sun, no planets, moons, belts or stations;
- a stargate line between two unknown systems is drawn much fainter, unless it is part of the current autopilot route.

The client asks the server for the known systems once after the character is selected (at most once every
`mapVisitedOnlyFetchMinIntervalMs` per character) and adds each new system itself after a jump, so an open map shows
the new system at once, without a relog. The current system is always known.

What stays visible (static client data):

- system names in the map search, the route panel, the system info window and chat links;
- a route set through unknown systems lists their names.

The map code is a part of the Outlands client code, so it works only when the "My stations window" is on
(`stationsWindowEnabled`); with the window off the start log says `map fog: off - STATIONS_WINDOW_OFF` and the map is
as in EveJS. Every patched part of the map has its own check of the client build and of the code it changes: a client
whose map code differs keeps that part as in EveJS and logs one line (`OUTLANDS_UI:MAP_FOG:UNSUPPORTED:<part>`).
Without the star colour part nothing is changed. When the list of known systems cannot be read the map stays as in
EveJS (`OUTLANDS_UI:MAP_FOG:NO_DATA:<reason>`). Nothing is written to the game state or to the EVE client folder.

`mapVisitedOnlyProbe` writes `OUTLANDS_UI:MAP_PROBE:` lines about the map code of the client to the client log,
ending with `OUTLANDS_UI:MAP_PROBE:ready=1`; it changes nothing on the map. Turn it on (for example
`EVEJS_OUTLANDS_MAP_VISITED_ONLY_PROBE=1`) after a client update before reporting a problem with the map.

Limits:

- A Solar System map of an unknown system holds only the sun, so its camera can start close to the sun. When the
  client data shows no sun (group 6 or 995), the map stays whole and the client log has
  `OUTLANDS_UI:MAP_FOG:ERROR:system:nosun` once. `OUTLANDS_UI:MAP_FOG:ERROR:system` alone means the map patch
  failed for that view; the map also stays whole.
- When the client cannot redraw an open map after a jump it logs `OUTLANDS_UI:MAP_FOG:REFRESH:reopen`; the new
  system shows after the map is closed and opened again.
- A map view opened before the first answer of the server shows every system until the answer comes.

### Ring galaxy client probe

`ringGalaxyClientProbe` (off by default) is a test for a generated galaxy. After login the server sends a small piece of
a spiral (80 systems around your system) and the client then shows its security, positions and stargate links instead of
the real ones: in the HUD, on the F10 map and in the route planner. Your system takes the place of a system with a
different security, so the change is easy to see. **The server world does not change**: stargates, security rules and
jumps work as before, so a route through the new links cannot be flown and the security shown by the client is not the
one that counts. Turn the setting off and restart the server, then log in again: the client shows the real map. A
disconnect or a character change also brings the real map back until the next login with the probe on.

The EVE client keeps the autopilot destination of each character between logins. When the test ends (log off, character
change, disconnect or client exit) the probe removes a destination set during the test and puts back the one from before
it; a destination set before the test and not changed stays as it is. After a client crash the test destination can stay:
clear it by hand.

The probe needs the stations window (`stationsWindowEnabled`); hiding the other systems needs the visited-only map. While
it is on the client code may be 16384 bytes larger than `maxClientPayloadBytes` (49152 at most).

## Risk of loss

A lost ship costs the whole ship. Each part has its own switch and, when off, works as in EveJS:

- no ship insurance ("Ship insurance", `insuranceBlockEnabled`),
- the wreck keeps all modules and cargo ("Full loot", `fullLootEnabled`),
- the medical clone lives only in player structures with an online clone bay and at pirate stations ("Medical
  clone", `medicalCloneRuleEnabled`, `medicalCloneNeedsCloneBay`),
- implants are lost with the capsule, skill points are never lost ("Implants and skill points").

### Ship insurance

A lost player ship pays nothing (`insuranceBlockEnabled`): no payout of an insurance contract and no basic EveJS
payout for an uninsured ship. The active contract of the lost ship is cancelled without a notification. Buying
insurance is refused with the message "Ship insurance is not available in Outlands.".

Limits:

- The Insurance window still shows prices and contracts bought earlier.
- A loss that EveJS put on hold before Outlands was turned on (while a premium payment was still running) can pay
  once after the start. Premiums paid earlier are not returned.
- The payout guard is set when EveJS first loads its insurance code, so losses settled while the server starts
  (for example a self-destruct that was counting down at shutdown) pay nothing either. If another mod loaded that
  code first, the guard is set only when Outlands starts and the start log says so.

### Full loot

The wreck of a lost player ship keeps everything that EveJS would otherwise destroy at random (`fullLootEnabled`):
fitted modules, drones, charges, cargo and containers with their contents. Rigs and subsystems are destroyed as in
EVE. Capsules, deaths in the Abyss and deaths without a wreck lose everything as before. The killmail lists the same
items as dropped.

Limits:

- NPC wrecks, structure loot and sovereignty hub drops do not change.
- A loss that EveJS planned before the start (for example a self-destruct that was counting down at shutdown) keeps
  the loot of that plan.
- Every pilot that EveJS treats as a player ship gets full loot, also the wing ships of shipWing and the Living New
  Eden pilots.
- If another mod loaded the EveJS ship destruction code before Outlands, full loot stays off and the start log says
  so.

### Medical clone

The home station, where the medical clone wakes up after a capsule death, can be set only in a player structure or
at an NPC station whose corporation belongs to a faction of `empireMarketFreeFactionIds` (the pirate factions by
default; the same list as "Empire market", also when the empire market is off). Setting it at an empire station is
refused with the message "Outlands: a medical clone can only be set in a player structure or at a pirate faction
station.". The Home Station window marks empire stations as invalid candidates.

A player structure also needs an online clone bay (medical service; `medicalCloneNeedsCloneBay`, on by default).
Outlands stations have it built in. A structure without it is refused with the message "Outlands: a medical clone in
a structure needs an online clone bay." and the Home Station window marks it as an invalid candidate. When the
server code of the structure services changed, the start log says `clone bay check off` and any structure is
allowed as before.

Limits:

- A home set earlier, also the school station of a new character, stays until the pilot changes it.
- When the structure holding the home is destroyed, EveJS moves the home back to the school station as before.
- When no NPC station belongs to a faction of `empireMarketFreeFactionIds`, a home can be set only in a player
  structure (with an online clone bay when the check is on) and the start log warns about it.
- A home set earlier stays when the clone bay of its structure goes offline. Jump clones and clone self-destruct do
  not change.

### Implants and skill points

A capsule death destroys the active implants as in EveJS. Skill points are never lost.

## Fitted NPCs everywhere

NPCs in asteroid belts and combat sites fly real player ships with player fits and named pilots
(`fittedNpcsEnabled`). The fits, pilots and spawns come from Living New Eden: Outlands does not change any EveJS code
for this, it only tells Living New Eden how hard the NPCs should be. Without Living New Eden the NPC spawns stay as
in EveJS and the start log says so. With `fittedNpcsEnabled` off the spawns follow the Living New Eden settings.

`fittedNpcsDifficulty` picks a preset. The number of NPCs never changes; a fitted NPC replaces one EveJS NPC.

| Preset | NPCs with fits (highsec / lowsec / nullsec / wormhole) | Most per group | Fits taken from | NPCs at gates, stations and planets (highsec / lowsec / nullsec) |
|---|---|---|---|---|
| `light` | 50% / all / all / all | 6 | their own security band | 25% / 50% / all |
| `hard` (default) | all | 12 | lowsec fits in highsec | all |
| `brutal` | all | 24 | nullsec fits in highsec and lowsec | all |

`fittedNpcsSiteKinds` lists the site kinds whose NPCs get fits (`anomaly`, `signature`, `escalation`, `mission`;
`none` = belts only). An empty value, in `settings.json`, `settings.override.json` or
`EVEJS_OUTLANDS_FITTED_NPCS_SITE_KINDS`, counts as not set and keeps all four kinds, so set it to `none` to turn
fits off in every site kind. Mission objectives and story NPCs stay as in EveJS, so missions complete as before.
`fittedNpcsIncursions` also gives fits to Sansha incursion sites (off by default). `fittedNpcsStandInFactions` lets
a faction without player fits borrow the fits and pilots of another faction, as `from:to` faction ID pairs (for
example `500025:500010`); bounty, loot and faction stay those of EveJS.

Bounty does not change. The wreck keeps the EveJS loot and gets part of the fitted modules. A change of these keys
needs a restart.

Other mods:

- shipWing wing ships attack fitted NPCs like any other NPC.
- blueprintResearch scans the real modules of a fitted NPC.
- blueprintDrops and the EveJS loot do not change; npcWeaponDisruption and dangerNPC work as before.

Limits:

- Factions without player fits (Rogue Drones, Sleepers, Triglavians, Drifters and others) stay as in EveJS unless a
  stand-in faction is set for them.
- Drifters, CONCORD, abyssal and flashpoint NPCs stay as in EveJS.
- When the launcher loads Living New Eden before Outlands, Living New Eden may start without the request; its log
  then says that a restart is needed.

## Rules for other mods

Outlands publishes its survival rules for other mods (Living New Eden reads them) as a read-only object at
`globalThis[Symbol.for("evejs.outlands.rules.v1")]` with `apiVersion: 1`. With Outlands disabled the key is absent.
`snapshot()` returns a fresh frozen object built from the current settings and the rules that actually started:

| Field | Meaning |
|---|---|
| `ready` | `false` until the server has started Outlands; until then every rule below is off |
| `gateFuel` | `on`, `typeIds`, `tonnesPerUnit`, `minUnits`, `maxUnits`, `freeGroupIds`, `bayOn`, `bayJumps` and `quoteForType(typeID)`, the same isotope cost a player pays for that hull (`{ok, units, free}` or `{ok: false, reason}` with `NO_MASS`, `OFF`, `NOT_READY` or `INTERNAL`) |
| `gateToll` | `on` |
| `iceBuyPrice(typeID)` | the Outlands buy price of an ice product, `0` when the ice buy orders are off |
| `empireMarket` | `on` and `isVisibleAt(stationID, typeID)`, `false` when a market order of that type is hidden at that station |
| `insuranceBlock`, `fullLoot`, `hangarLimits` | `true` when the rule runs |
| `medicalClone` | `on`, `needsCloneBay` |
| `repairCostMultiplier` | the NPC station repair multiplier, `1` when the rule is off |
| `industrySpeed` | `applied` and the job speed `multiplier` (or `null`) |
| `stations` | `on` and the Outlands station `typeIds` |

## Starter blueprints

Every character can claim the Ice Mining Laser I Blueprint and the Outlands Shelter Blueprint from the start, as many
times as needed: `!bpr` lists them at 100% and `!bpr claim 37450` or `!bpr claim 341700` sends the BPO to Redeem
Items. Outlands only adds the types to the starter list of blueprintResearch; claiming works there
(`starterEnabled` and `starterExternalEnabled` of blueprintResearch must be on). The Ice Mining Laser I fits only
Expedition Frigates (Prospect, Endurance) and the Perseverance; an admin can add for example the Ice Harvester I
(16278) to `starterKitTypeIds`. `starterKitEnabled` off removes the Outlands entry with both parts below; an empty
list together with both parts off does the same. A change needs a restart.

Two parts add more starter blueprints, each with its own switch:

- Survival (`starterKitSurvivalEnabled`, types in `starterKitSurvivalTypeIds`): Damage Control I (2046), Small Armor
  Repairer I (523), Small Shield Extender I (377), Small Shield Booster I (399), Hobgoblin I (2454) and Warrior I
  (2486). The four tank modules are for the T1 frigates built from the starter BPOs; the light drones fit the Incursus,
  the rookie ship and the Venture.
- Mining (`starterKitMiningEnabled`, types in `starterKitMiningTypeIds`): Venture (32880), Miner I (483) and Mining
  Drone I (10246). The rookie ship fits Miner I ×2; the four tank modules are for T1 frigates.

With both parts on, Outlands offers 11 types. blueprintResearch takes at most `starterMaxTypes` (32) starter types
from all mods together; its own list has 15, so 26 are used. Types an admin adds over that limit are skipped with a
blueprintResearch log line. The skill lists `starterSurvivalSkillLevels` and `starterMiningSkillLevels` belong to the
same parts: the skills of a part are granted only while the blueprint switch of that part is on (see "Starter
skills").

## Starter skills

When a character is selected, Outlands raises the starter skills of the parts that are on (`starterSkillsEnabled`):

- Survival (`starterKitSurvivalEnabled`, levels in `starterSurvivalSkillLevels`): Repair Systems 2 (3393), Shield
  Operation 2 (3416), Light Drone Operation 2 (24241), Drones 2 (3436).
- Mining (`starterKitMiningEnabled`, levels in `starterMiningSkillLevels`): Mining 3 (3386), Mining Frigate 3
  (32918), Mining Drone Operation 2 (3438), Drones 2 (3436).

A skill that appears in both parts gets the higher level, so both parts on give 7 skills. A skill is only raised:
a character with Mining 5 keeps Mining 5, and a skill already at or above its level is left alone. A new character
first gets the EveJS starter skills of its race and then the Outlands ones, all at the first login. When an admin
cleared the skills of a character on purpose, nothing is granted. Starter skills do not need Outlands stations.
`starterSkillsEnabled` off grants nothing new and removes nothing; a part switched off only stops granting its
skills. A type ID in a list that is not a skill is skipped with a log line at start. `starterKitEnabled` does not
switch the skills. A change needs a restart.

## Settings

| Key | Default | Effect |
|---|---|---|
| `enabled` | `true` | Whole mod. Off = nothing is installed |
| `industryJobSpeedMultiplier` | `1000` | Industry job speed set in EveJS at start |
| `industrySpeedOverride` | `ifDefault` | `ifDefault`, `always` or `off` (see "Industry speed") |
| `stationsEnabled` | `true` | Registers the Outlands station types in EveJS (see "Stations") |
| `stationFreeCorporation` | `true` | Corporation registration fee refunded (see "Free corporation and alliance") |
| `stationFreeAlliance` | `true` | Alliance founded without the fee |
| `stationGrantSkills` | `true` | Founding skills at level 5 when a character is selected |
| `stationPublicDocking` | `true` | Public docking profile for new stations (see "Deploying a station") |
| `stationAnchoringMinutes` | `15` | Time from deployment to online of every Outlands station, integer from 3 to 1440 |
| `stationMiniPerPilot` | `2` | Shelters per character, integer from 0 |
| `stationStandardPerPilot` | `1` | Stations per character |
| `stationHugePerPilot` | `1` | Citadels per character |
| `stationAbandonGuard` | `true` | Stations in low power are never abandoned |
| `stationAbandonRefreshMinutes` | `360` | Check interval, 10 to 1440 |
| `stationAbandonHoldHours` | `168` | Abandon time set at each check, 96 to 336; must exceed 72 hours plus the interval |
| `stationBuiltInServices` | `true` | Built-in service modules in online stations (see "Built-in services") |
| `stationBuiltInReprocessing` | `true` | Built-in reprocessing facility |
| `stationBuiltInManufacturing` | `true` | Built-in manufacturing plant |
| `stationBuiltInCloneBay` | `true` | Built-in clone bay |
| `stationServicesRetryMinutes` | `10` | Retry of onlining at a damaged station, 1 to 1440 minutes |
| `hangarLimitsEnabled` | `true` | Personal hangar limits in Outlands stations (see "Hangar limits") |
| `stationMiniShipLimit` | `5` | Assembled ships per pilot in a Shelter, integer from 0 |
| `stationStandardShipLimit` | `10` | Assembled ships per pilot in a Station |
| `stationHugeShipLimit` | `20` | Assembled ships per pilot in a Citadel |
| `stationMiniHangarVolumeLimit` | `200000000` | Item volume per pilot in a Shelter in m3, from 0 |
| `stationStandardHangarVolumeLimit` | `200000000` | Item volume per pilot in a Station |
| `stationHugeHangarVolumeLimit` | `200000000` | Item volume per pilot in a Citadel |
| `hangarIndustryCheck` | `true` | Personal industry jobs checked against the hangar volume before they start |
| `hangarContainerDepth` | `4` | Container levels counted, 1 to 16 |
| `stationsWindowEnabled` | `true` | "My stations" window, `!stations` and the client code (see "My stations window") |
| `clientNeocomEnabled` | `true` | Neocom button of the window |
| `stationsWindowPollSeconds` | `10` | Refresh of an open window, 3 to 120 seconds |
| `stationsWindowDestroyedHours` | `168` | How long a destroyed station stays listed, 0 to 720 hours |
| `rpcMinIntervalMs` | `1000` | Shortest time between two list requests of one character, 0 to 60000 |
| `maxClientPayloadBytes` | `24576` | Largest client code sent at login, up to 49152 |
| `iceAnomaliesEnabled` | `true` | Ice fields in more known-space systems (see "Ice anomalies") |
| `iceAnomalyDensity` | `0.5` | Chance that a system without EveJS ice gets ice, 0 to 1 |
| `iceAnomalySeed` | `1` | Decides which systems get ice, integer from 0 to 2147483647 |
| `iceAnomalySlotsPerSystem` | `1` | Ice fields per added system, 1 to 5 |
| `iceBuyOrdersEnabled` | `true` | Buy orders for ice products at NPC stations (see "Ice buy orders"); off cancels them |
| `iceBuyPriceHeavyWater` | `110` | Buy price in ISK, `0` = no orders (earlier ones are cancelled) |
| `iceBuyPriceLiquidOzone` | `90` | Buy price in ISK, `0` = no orders (earlier ones are cancelled) |
| `iceBuyPriceHeliumIsotopes` | `715` | Buy price in ISK, `0` = no orders (earlier ones are cancelled) |
| `iceBuyPriceStrontiumClathrates` | `4235` | Buy price in ISK, `0` = no orders (earlier ones are cancelled) |
| `iceBuyPriceOxygenIsotopes` | `590` | Buy price in ISK, `0` = no orders (earlier ones are cancelled) |
| `iceBuyPriceNitrogenIsotopes` | `575` | Buy price in ISK, `0` = no orders (earlier ones are cancelled) |
| `iceBuyPriceHydrogenIsotopes` | `545` | Buy price in ISK, `0` = no orders (earlier ones are cancelled) |
| `iceBuyOrderQuantity` | `1000000` | Units per order, 1 to 100000000 |
| `iceBuyOrderRefillBelow` | `100000` | New order when fewer units are wanted, 0 to `iceBuyOrderQuantity` |
| `iceBuyOrdersMaxPlacePerPass` | `200` | New orders per pass, 1 to 5000 |
| `iceBuyOrdersPassSeconds` | `30` | Time between passes while orders are missing, 5 to 3600 seconds |
| `iceBuyOrdersRefreshMinutes` | `60` | Time between full checks, 5 to 1440 minutes |
| `gateFuelEnabled` | `true` | Isotopes burned for every stargate jump (see "Stargates") |
| `gateFuelTypeIds` | `16274, 17887, 17888, 17889` | Fuel types in the order they are tried |
| `gateFuelTonnesPerUnit` | `500` | Hull tonnes paid with one isotope, `1` or more |
| `gateFuelMinUnits` | `1` | Smallest fuel for a paying hull, not above `gateFuelMaxUnits` |
| `gateFuelMaxUnits` | `10000` | Largest fuel for one jump |
| `gateFuelFreeGroupIds` | `29, 31, 237` | Ship groups that jump without fuel (capsule, shuttle, corvette) |
| `gateFuelBayEnabled` | `true` | Fuel bay for every ship (see "Stargates") |
| `gateFuelBayJumps` | `4` | Jumps the fuel bay holds isotopes for, `1` to `1000` |
| `gateFuelBayMinM3` | `1` | Smallest fuel bay in m3 |
| `starterKitEnabled` | `true` | Starter blueprints through Blueprint Research (see "Starter blueprints") |
| `starterKitTypeIds` | `37450, 341700` | Product or blueprint type IDs of the starter blueprints; empty = none. No env key |
| `starterKitSurvivalEnabled` | `true` | Survival part of the starter blueprints (see "Starter blueprints") |
| `starterKitSurvivalTypeIds` | `2046, 523, 377, 399, 2454, 2486` | Type IDs of the survival part. No env key |
| `starterKitMiningEnabled` | `true` | Mining part of the starter blueprints (see "Starter blueprints") |
| `starterKitMiningTypeIds` | `32880, 483, 10246` | Type IDs of the mining part. No env key |
| `starterSkillsEnabled` | `true` | Starter skills of the parts that are on, raised when a character is selected (see "Starter skills") |
| `starterSurvivalSkillLevels` | `3393:2, 3416:2, 24241:2, 3436:2` | Skills of the survival part as `typeID:level`, level `1` to `5`, each skill once. No env key |
| `starterMiningSkillLevels` | `3386:3, 32918:3, 3438:2, 3436:2` | Skills of the mining part as `typeID:level`, level `1` to `5`, each skill once. No env key |
| `gateTollEnabled` | `false` | ISK toll for every stargate jump (see "Stargates") |
| `gateTollIskPerTonne` | `1` | Toll per tonne of hull mass, `0` or more |
| `gateTollMinIsk` | `100` | Smallest toll for a ship other than a capsule, not above `gateTollMaxIsk` |
| `gateTollMaxIsk` | `10000000` | Largest toll for one jump |
| `repairCostEnabled` | `true` | More expensive repair at NPC stations (see "NPC station repair") |
| `repairCostMultiplier` | `10` | Multiplier of the EveJS repair price, above 0 and at most 1000; `1` = unchanged |
| `empireMarketEnabled` | `true` | Market of empire NPC stations limited to raw materials (see "Empire market") |
| `empireMarketFreeFactionIds` | pirate factions | Factions whose NPC stations show everything, list of IDs |
| `empireMarketAllowedCategoryIds` | `9, 16, 25, 42` | Item categories traded everywhere (blueprints, skills, asteroids, planetary resources) |
| `empireMarketAllowedGroupIds` | `423, 711, 4168` | Item groups traded everywhere (ice products, gas, compressed gas) |
| `empireMarketExemptTypeIds` | empty | Extra item types traded everywhere |
| `empireMarketRestrictStructures` | `false` | Player structures follow the same list as empire stations |
| `empireMarketRefuseListings` | `true` | Selling a forbidden item and a standing buy order for it are refused at empire stations |
| `sellTypeGuardEnabled` | `true` | A sale is refused when the item type differs from the type in the sell order (see "Sell type check") |
| `fogOfWarEnabled` | `true` | The map shows data only for systems the character knows (see "Fog of war") |
| `fogOfWarSystemItemsKeepGroupIds` | `6, 10` | Item groups of system objects shown for an unknown system (sun, stargate) |
| `mapVisitedOnlyEnabled` | `true` | The star map shows only known systems (see "Visited-only map"; needs the client code) |
| `mapVisitedOnlyStyle` | `neighbors` | `neighbors` = stargate neighbors of known systems are dark dots without a name, the rest is not drawn; `dim` = every unknown system is a dark dot without a name; `hide` = no unknown system is drawn |
| `mapVisitedOnlyFetchMinIntervalMs` | `5000` | Shortest time between two known-system requests of one character, 1000 to 60000 ms |
| `mapVisitedOnlyProbe` | `false` | Client writes `OUTLANDS_UI:MAP_PROBE:` lines about its map code to its log |
| `clientHandshakeHashes` | EveJS 261130.2 | SHA-256 of `server/src/network/tcp/handshake.js` the delivery accepts (`settings.json` only) |
| `insuranceBlockEnabled` | `true` | A lost ship pays no insurance and buying insurance is refused (see "Ship insurance") |
| `fullLootEnabled` | `true` | The wreck of a lost player ship keeps all modules, drones and cargo (see "Full loot") |
| `medicalCloneRuleEnabled` | `true` | The medical clone can be set only in player structures and at pirate stations (see "Medical clone") |
| `medicalCloneNeedsCloneBay` | `true` | A medical clone in a player structure needs its clone bay online (see "Medical clone") |
| `fittedNpcsEnabled` | `true` | NPCs fly real player fits through Living New Eden (see "Fitted NPCs everywhere") |
| `fittedNpcsDifficulty` | `hard` | `light`, `hard` or `brutal` |
| `fittedNpcsSiteKinds` | all four | Site kinds whose NPCs get fits: `anomaly`, `signature`, `escalation`, `mission`; `none` = belts only, empty = default |
| `fittedNpcsIncursions` | `false` | Sansha incursion sites get fitted NPCs too |
| `fittedNpcsStandInFactions` | empty | `from:to` faction ID pairs; the first faction borrows the fits of the second |
| `ringGalaxyClientProbe` | `false` | Client shows a test piece of a generated galaxy (see "Ring galaxy client probe") |

Every key can be set in `settings.json`, as `EVEJS_OUTLANDS_<KEY_IN_UPPER_SNAKE_CASE>` in the environment, or in
`<EVEJS_DATA_ROOT>/mods/outlands/settings.override.json` (wins over the environment). A list of IDs, site kinds or
faction pairs is a JSON array or text with the items separated by commas.

## Log lines

- `[outlands] probe ok (107 modules)` or `[outlands] DRIFT <file>.<symbol> missing - <pillar> off`
- `[outlands] station rules: on (built-in protection on, built-in services on (reprocessing, manufacturing, clone
  bay))` (`built-in protection off - <reason>`, `built-in services off` or `built-in services off - <reason>`;
  `, fuel needed (<services>)` after the list when the station types lack the fuel bonus) or
  `[outlands] station rules: off - <reason>`; `[outlands] stations: <size> <id> deployed by <character>`
- `[outlands] stations: built-in services on <id>: reprocessing, manufacturing, clone bay`,
  `[outlands] stations: no free service slot for <typeID> at <id>`
- `[outlands] hangar limits: on (8 handlers, industry check on)` (`industry check off` or
  `industry check off - <reason>`) or `[outlands] hangar limits: off - <reason>`
- `[outlands] industry speed x1000 set (EveJS default x1)`, `... kept from the EveJS config ...` or
  `[outlands] industry speed not set - <reason>`
- `[outlands] stations: types added 3`, `... updated <n>`, `... unchanged` or
  `[outlands] stations: types not registered - <reason>; outlands stations off`
- `[outlands] founding: corporation on, alliance on` (`off` or `failed (<reason>)` per part), or
  `[outlands] founding: off - station types not registered`
- `[outlands] skills: founding on, starter on (7 skills)` (`founding off` when `stationGrantSkills` is off or founding
  is off, `starter off` when `starterSkillsEnabled` or both parts are off), `[outlands] skills: off` or
  `[outlands] skills: failed (<reason>)`; `[outlands] skills: type <id> is not a skill - skipped` once at start;
  `[outlands] skills: founding failed - <reason>` or `[outlands] skills: starter failed - <reason>` when a grant at
  a character selection failed; with debug logging `[outlands] skills: <founding|starter> granted <n> to <id>` and
  `[outlands] skills: <founding|starter> deferred - <id> has no skills yet`
- `[outlands] founding: corporation <id> fee refunded`, `[outlands] founding: alliance <id> created free`,
  `[outlands] founding: ... failed - <reason>`
- `[outlands] window: client delivery ready`, `[outlands] window: client delivery refused reason=<reason>` or
  `[outlands] window: off - <reason>`; at login `OUTLANDS_UI:WRAPPER_READY ...`
- `[outlands] ice anomalies: on` or `[outlands] ice anomalies: off - <reason>` (`disabled`, `density 0`,
  `FIRST_LOAD_MISSED` when the EveJS ice table was loaded before Outlands, `SEAM_UNAVAILABLE: probe` when the probe
  found a read of the ice table missing, `NOT_INSTALLED` when the ice table was not wrapped); at the first use of the
  ice table `[outlands] ice anomalies: <n> systems added (density 0.5, seed 1, <m> without donor)`
- `[outlands] ice buy orders: on (7 types, <n> stations)`, `[outlands] ice buy orders: off - <reason>` or
  `[outlands] ice buy orders: off - disabled, cancelling own orders`; after each full check
  `[outlands] ice buy orders: sweep placed=<n> held=<n> skipped=<n> failed=<n> cancelled=<n>` (`cancelled` counts
  earlier orders of products with price `0`);
  `[outlands] ice buy orders: <product> skipped in region <id> - seeded sell <price> at or below bid <price>`;
  `[outlands] ice buy orders: cleanup done cancelled=<n>`
- `[outlands] gate fuel: on (1 isotope per 500 t, 1 - 10000 per jump)` or `[outlands] gate fuel: off - <reason>`;
  `[outlands] gate fuel: <charID> fuel not restored - <reason>` when a jump did not happen and EveJS could not give
  the fuel back; `[outlands] gate fuel: no mass for ship type <typeID> - jump is free` once per type;
  `[outlands] gate travel: check failed - <reason>` when the check itself failed (the jump goes on unchanged);
  `[outlands] gate travel: <charID> jump watch failed - <reason>` when the settlement of a started jump could not run
  (the fuel stays burned, no toll); `[outlands] gate travel: <charID> jump watch not armed - <reason>` when the jump
  is settled at once instead of after it ends;
- `[outlands] fuel bay: on (4 jumps, min 1 m3)` or `[outlands] fuel bay: off - <reason>` (`disabled` when the fuel
  bay or the stargate fuel is off, `FIRST_LOAD_MISSED` when the EveJS fitting code was loaded before Outlands,
  `SEAM_UNAVAILABLE: probe`, `NO_FUEL_VOLUME` when no fuel type has a volume); `[outlands] fuel bay: capacity not
  added - ship keeps its own fuel bay` once when the size could not be worked out
- `[outlands] gate toll: on (1 ISK per tonne, 100 - 10,000,000 ISK)` or `[outlands] gate toll: off - <reason>`;
  `[outlands] gate toll: <charID> not charged - <reason>` when the wallet refused the toll after a started jump;
  `[outlands] gate toll: no mass for ship type <typeID> - jump is free` once per type;
  `[outlands] gate toll: wallet of <charID> unreadable - jump is free` once
- `[outlands] starter kit: 11 blueprints offered through blueprintResearch (survival on, mining on)`,
  `[outlands] starter kit: blueprintResearch not loaded - install and enable it to get the starter blueprints`,
  `[outlands] starter kit: blueprintResearch starter types are off - 11 blueprints not offered` (its `starterEnabled`
  or `starterExternalEnabled` is off) or `[outlands] starter kit: off`
- `[outlands] repair cost: x10 at NPC stations` or `[outlands] repair cost: off - <reason>` (`DISABLED` when off or
  the multiplier is 1, `FIRST_LOAD_MISSED` when the EveJS repair code was loaded before Outlands, `EXPORT_MISSING` when
  the EveJS price function is missing, `NOT_LOADED` when the EveJS repair code was not loaded yet)
- `[outlands] empire market: on (<n> restricted stations, <n> free stations, listings refused)` (without
  `, listings refused` when refusals are off), `[outlands] empire market: off` or
  `[outlands] empire market: off - <reason>`; `[outlands] empire market: filter failed - <reason>; result passed
  unchanged` once; `[outlands] empire market: warning - no NPC station belongs to a free faction, every NPC station
  is restricted`; `[outlands] empire market: listing refusals off - EveJS arguments changed in <handler>`;
  `[outlands] empire market: listing refusals off - EveJS market readers not exposed` (the EveJS market code was
  loaded before Outlands or its reader functions changed; the sell type check is then off with the same reason);
  `[outlands] empire market: listing check failed - <reason>; order passed to EveJS` once
- `[outlands] fog of war: on - map data of visited systems only (system objects kept: groups 6, 10)` or
  `[outlands] fog of war: off - <reason>` (`disabled`, `FIRST_LOAD_MISSED` when the EveJS map service was loaded
  before Outlands, `NOT_INSTALLED`, `SEAM_UNAVAILABLE ...` when a part of the EveJS map code the mod needs is missing,
  `DRIFT <text>` when the EveJS map service code differs from the one the mod knows,
  `HELPERS_NOT_HOOKED: <part> <reason>` when the map helpers, sovereignty or incursion code could not be wrapped,
  `INTERNAL: <message>` when starting the fog of war failed with an error);
  `[outlands] fog of war: visits unreadable - <reason>; map passed unchanged` once;
  `[outlands] fog of war: filter failed, map passed unchanged - <reason>` once
- `[outlands] map fog: on (neighbors, min 5000 ms)` or `[outlands] map fog: off - <reason>` (`disabled`,
  `STATIONS_WINDOW_OFF` when the stations window or its client delivery is off, `UNAVAILABLE: <part>` when the EveJS
  visit reader is missing, `INTERNAL: <message>`); `[outlands] map fog: visits unreadable - <reason>` once. With
  `neighbors` and no stargate reader the first line ends with `- stargates unavailable, neighbors drawn as dim: <part>`;
  `[outlands] map fog: stargates unreadable - <message>` once when a stargate read fails.
  In the client log: `OUTLANDS_UI:MAP_FOG:ok` when the map is patched; `OUTLANDS_UI:MAP_FOG:UNSUPPORTED:<part>`
  (`color`, `label`, `tooltip`, `mouse`, `system`, `celestials`, `lines`) when that part of the client map code
  differs and stays as in EveJS; `OUTLANDS_UI:MAP_FOG:IMPORT:<module>`, `OUTLANDS_UI:MAP_FOG:ERROR:<part>` (also
  `route`, `system`, `refresh`; `system:nosun` when the client data of an unknown system has no sun),
  `OUTLANDS_UI:MAP_FOG:NO_DATA:<reason>` and `OUTLANDS_UI:MAP_FOG:REFRESH:reopen`; with `mapVisitedOnlyProbe`
  the `OUTLANDS_UI:MAP_PROBE:<name>=<value>` lines ending with `OUTLANDS_UI:MAP_PROBE:ready=1`
- `[outlands] ring galaxy client probe: on - client map test, the server world is not changed` or
  `[outlands] ring galaxy client probe: off - <reason>`, only with `ringGalaxyClientProbe` on; after a login
  `[outlands] RING_GALAXY:PROBE:slice:sent <n> systems and <m> links to <charID>` and one
  `[outlands] RING_GALAXY:PROBE:<step>:<result>` per step: `a` security data, `b` security readers, `c` route without
  the real stargates, `d` hidden systems, `e` and `e.flat` positions on the 3D and 2D map, `f`, `f.route`, `f.map` and
  `f.jump` the new links. The result starts with `ok`, `partial`, `skip` or `fail`
- `[outlands] insurance: off for ship losses, purchase refused` or `[outlands] insurance: vendor - <reason>`
  (`disabled`, `SEAM_UNAVAILABLE: probe`, `SEAM_UNAVAILABLE: <part>` when a part of the EveJS insurance code is
  missing, `already_wrapped: <part>`, `INTERNAL: <message>`);
  `[outlands] insurance: payout guard installed at start, losses before it paid - <reason>` (`FIRST_LOAD_MISSED`
  when another mod loaded the EveJS insurance code first); with debug logging
  `[outlands] insurance: payout skipped ship=<id>` for each lost ship;
  `[outlands] insurance: contract of ship <id> not voided - <reason>`;
  `[outlands] insurance: payout guard failed, loss passed to EveJS - <reason>`
- `[outlands] full loot: on (player ship wrecks keep all modules and cargo)` or `[outlands] full loot: off - <reason>`
  (`DISABLED`, `FIRST_LOAD_MISSED` when the EveJS ship destruction code was loaded before Outlands, `EXPORT_MISSING`
  when the EveJS loot functions are missing, `NOT_LOADED` when the EveJS ship destruction code was not loaded yet,
  `SEAM_UNAVAILABLE: probe`, `already_wrapped`, `INTERNAL: <message>`)
- `[outlands] medical clone: player structures and <n> pirate stations only` (followed by
  `[outlands] medical clone: warning - no NPC station belongs to a free faction, homes only in player structures`,
  with ` with an online clone bay` at the end when the clone bay check is on, when no NPC station belongs to a faction of `empireMarketFreeFactionIds`) or
  `[outlands] medical clone: off - <reason>` (`disabled`, `SEAM_UNAVAILABLE: probe`, `SEAM_UNAVAILABLE: <part>` when a
  part of the EveJS home station code is missing, `already_wrapped: <handler>`, `INTERNAL: <message>`); with debug
  logging `[outlands] medical clone: refused station=<id> char=<id>`; `[outlands] medical clone: check failed, change
  passed to EveJS - <reason>` and `[outlands] medical clone: candidates passed unchanged - <reason>` on errors
- `[outlands] fitted NPCs: <preset> via Living New Eden - ready` or
  `[outlands] fitted NPCs: <preset> via Living New Eden - not ready (<reason>)` (the reason comes from Living New
  Eden, for example `NOT_STARTED` when its NPC spawn code was not loaded yet, `LATE_DEMAND` when it started before
  Outlands, `DEMANDS_OFF` or `LNE_DISABLED`; `REFUSED` when Living New Eden is ready but did not accept the Outlands
  demand; Living New Eden logs its own `realFits: demand from outlands - ...`
  line), `[outlands] fitted NPCs: off`, `[outlands] fitted NPCs: off - Living New Eden not loaded, NPC spawns stay
  EveJS` or `[outlands] fitted NPCs: Living New Eden API v<n> not supported - NPC spawns follow its own config`
- `[outlands] active - industrySpeed=<set|kept|unchanged|off|failed>`

## Tests

`node mods/outlands/test/run.js` (`--only <file or test name>`).

## Changes

### 0.10.1

- When the Outlands client code is left out of a login because the client login code would grow over 256 KB, the
  server log now says so once at the normal level (`client delivery skipped - signedFunc would be ... bytes`). Later
  skips stay at debug level.

### 0.10.0

- Starter blueprints: two parts with their own switches. Survival adds Damage Control I, Small Armor Repairer I,
  Small Shield Extender I, Small Shield Booster I, Hobgoblin I and Warrior I; mining adds Venture, Miner I and Mining
  Drone I. Both are on, so Outlands offers 11 starter types through blueprintResearch. The start line names the parts,
  for example `starter kit: 11 blueprints offered through blueprintResearch (survival on, mining on)`.
- New settings for the starter skill levels of both parts (`starterSkillsEnabled`, `starterSurvivalSkillLevels`,
  `starterMiningSkillLevels`); a list with a level outside 1 to 5 or a repeated skill keeps the default with a
  warning.
- Starter skills: a selected character gets the skills of the parts that are on (survival: Repair Systems 2, Shield
  Operation 2, Light Drone Operation 2, Drones 2; mining: Mining 3, Mining Frigate 3, Mining Drone Operation 2,
  Drones 2). Skills are only raised, a new character gets them at the first login, and Outlands stations are not
  needed. New launcher switch "Starter skills".
- Founding skills use the same character selection hook. Only the skills below level 5 are granted, so a higher
  level is never lowered, and a new character gets them at the first login instead of the second. The start line is
  now `skills: founding on, starter on (7 skills)`; the `founding:` line names only the corporation and the alliance.

### 0.9.1

- Founding skills: the character id of a character selection is read by the mod's own decoder (a number, a BigInt
  within the safe range, or a decimal text as a string, Buffer or wstring; then the `charID` or `characterID`
  keyword), with the string and dictionary helpers of the EveJS marshal codec. No argument helper of the EveJS
  character service is copied. Behaviour is unchanged; a test covers every accepted shape.
