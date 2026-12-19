# EVEjsMods

Zbiór modów serwera dla [EveJS](https://github.com/V0nCleef/evejs), emulatora
serwera EVE Online. Wszystkie mody to mody typu loader dla Node.js: podpinają
się pod EveJS przy starcie i nie zmieniają żadnego pliku EveJS.

[English version](README.md)

## Zacznij tutaj (gracze)

Grasz przez launcher EveJS i chcesz zobaczyć mody w grze. Nie musisz edytować
plików ani używać konsoli.

1. **Zainstaluj mody.** Na liście modów w launcherze dodaj i włącz mody, które
   chcesz. Te widać w grze:
   - **Living New Eden**: frakcje NPC trzymają przestrzeń, przesuwają floty,
     prowadzą wojny, publikują zlecenia i wiadomości.
   - **Custom Types** i **Custom Types client data**: dodatkowe przedmioty i
     blueprinty. Drugi z nich wgrywa ich dane do twojego klienta EVE.
   - **SMB Rigs (Ship Maintenance Bay)**: statek z zamontowanym rigiem SMB
     dostaje Ship Maintenance Bay. Blueprinty rigów pochodzą z Custom Types
     (rynek w hubach handlowych); rig wyznacza rozmiar bay.
   - **Ship Wing**: zafitowane statki z tego bay lecą z tobą jako twoje
     skrzydło.

   Ship Wing wymaga SMB Rigs, a SMB Rigs wymaga Custom Types. Launcher mówi,
   kiedy potrzebny mod jest brakujący albo wyłączony. Pozostałe mody działają
   od razu po włączeniu i w większości nie mają nic do pokazania: naprawiają
   błędy albo przyspieszają serwer.
2. **Wybierz preset.** Kliknij **Configure** przy **Living New Eden**. W
   grupie **Start here** ustaw **Preset** na **Recommended** i zapisz. Ship
   Wing i Hot Path Performance mają takie samo pole **Preset**. Wartość
   zmieniona przez ciebie zawsze wygrywa z presetem.
3. **Restart.** Zamknij klienta EVE i uruchom ponownie serwer gry. Pierwsze
   włączenie **Custom Types client data** trwa kilka minut, bo może pobrać
   potrzebne narzędzia Pythona.
4. **Sprawdź w grze.** Przy włączonym Living New Eden wpisz `!mods setup` na
   czacie Local. Dostaniesz jedną linię na mod: co działa i jak włączyć to,
   co nie działa. `!mods` wypisuje komendy czatu, np. `!front`, `!board`,
   `!map` i `!wing`. Możesz też dostać krótki mail powitalny.
5. **Nic nie widać?** Najczęstsze przyczyny:

| Co widzisz | Co zrobić |
|---|---|
| Mod ma status "not loaded" w `!mods setup` | Włącz mod na liście modów w launcherze i zrestartuj serwer. |
| Living New Eden działa, ale w pobliżu nie ma flot NPC | Configure przy **Living New Eden**, grupa **Start here**: ustaw **Preset** na **Recommended**, zapisz, zrestartuj serwer. |
| Brak Ship Maintenance Bay na statku albo własne przedmioty są widoczne jako nieznane | Zamknij klienta EVE i włącz **Custom Types client data**. Wymaga EVE Launchera 1.0.61 lub nowszego. Jeśli launcher mówi, że twój build klienta nie jest jeszcze obsługiwany, wyłącz go, żeby grać bez własnych przedmiotów. |
| Mod jest włączony na liście, ale "turned off in its settings" | Kliknij **Configure** przy tym modzie i włącz jego główny przełącznik: **Custom types and blueprints on the server**, **Ship Maintenance Bay from SMB rigs**, **Turn Ship Wing on (test build)** albo **Drills mine P0 at high-sec and low-sec planets**. Zapisz i zrestartuj serwer. |
| `!wing` odpowiada, ale nie ma okna Ship Wing | Configure przy **Ship Wing**: włącz **Client window**, zapisz, zrestartuj serwer. Potem wpisz `!wing ui`. |

Jeśli serwer prowadzi ktoś inny, poproś go o kroki 1-3. **Custom Types client
data** i tak działa na twoim PC, obok klienta EVE.

## Mody

| Mod | Wersja | Co robi |
|---|---|---|
| [livingNewEden](mods/livingNewEden/README.md) | 0.9.2 | Żywy wszechświat: frakcje NPC trzymają terytorium, przesuwają floty, prowadzą gospodarkę i wojny, kiedy grasz; ruch cywilny, górnicy, ratterzy i eksploratorzy wypełniają systemy wokół ciebie. Preset Recommended (domyślny) pokazuje floty frakcji jako statki w kosmosie, zdarzenia, wiadomości i maile wojenne; `!mods setup` na Local sprawdza każdy zainstalowany mod. |
| [shipWing](mods/shipWing/README.md) | 0.9.0 | Zafitowane statki z Ship Maintenance Bay twojego obecnego statku (bay z rigu SMB) lecą z tobą jako skrzydło: 10 kopii na pilota plus bonusy rigów Hangar Wing Coordinator, karty na HUD i nazwane skrzydła. Wersja testowa, działa od razu po włączeniu w launcherze; wymaga smbForEveryShip i customTypes. |
| [smbForEveryShip](mods/smbForEveryShip/README.md) | 2.0.0 | Nazwa w launcherze: "SMB Rigs (Ship Maintenance Bay)". Statek z zamontowanym rigiem SMB dostaje Ship Maintenance Bay o rozmiarze zależnym od objętości kadłuba i rigu; blueprinty rigów pochodzą z customTypes (rynek w hubach handlowych). Tryb "każdy statek" z wersji 1.x został usunięty. Wymaga customTypes oraz customTypesClient na PC każdego gracza. |
| [hotPathPerf](mods/hotPathPerf/README.md) | 0.39.0 | Mierzy wolne wywołania EveJS; poprawki długich zawieszeń serwera, przetestowany zestaw domyślnie włączony (preset Recommended). |
| [sharedStorePerfFix](mods/sharedStorePerfFix/README.md) | 1.4.2 | Zapis tabeli struktur przy starcie zostaje liniowy (jedna statystyka planera SQLite), każdy zapis obejmuje tylko zmienione struktury, a zapisy lustra suwerenności bez zmian są pomijane. Obejście błędów EveJS. |
| [scenePerfFix](mods/scenePerfFix/README.md) | 1.1.0 | Szybsze zatłoczone systemy: wraki, kontenery i bezczynne drony w spoczynku pomijają krok ruchu z identycznym wynikiem; starsze poprawki dotyczą starszych wersji EveJS. |
| [planetaryDrill](mods/planetaryDrill/README.md) | 1.3.1 | Orbital Skyhook poza sov null-sec wydobywa surowiec P0 planety. Wymaga skyhookOrphanFix i customTypes oraz customTypesClient na PC każdego gracza. |
| [customTypes](mods/customTypes/README.md) | 1.8.0 | Własne typy przedmiotów i blueprinty z paczek danych, w tym rigi SMB i Hangar Wing Coordinator (T1, T2, Elite); blueprinty rigów są sprzedawane na rynku w hubach handlowych. Wypisuje kod danych klienta, żeby gracze wiedzieli, kiedy je zaktualizować. |
| [customTypesClient](mods/customTypesClient/README.md) | 1.3.0 | Paczka launchera, która wgrywa dane Custom Types do klienta EVE gracza i utrzymuje je w zgodzie z serwerem. Działa na PC gracza; wymaga EVE Launchera 1.0.61 lub nowszego. |
| [blueprintResearch](mods/blueprintResearch/README.md) | 0.6.9 | Badanie blueprintów: skanowanie i niszczenie NPC daje punkty badań za przedmioty, którymi latają; przy 100% postać odbiera oryginał blueprintu. Wersja testowa. |
| [outlands](mods/outlands/README.md) | 0.10.1 | Zasady przetrwania: szybki przemysł, własne stacje gracza, paliwo za skoki przez bramy, mgła wojny, mapa tylko odwiedzonych systemów i pełne ryzyko straty. Wymaga blueprintResearch; najlepiej na nowym świecie. Wersja testowa. |
| [modItemsBrowser](mods/modItemsBrowser/README.md) | 0.1.0 | Okno w grze z listą wszystkich przedmiotów dodanych przez mody przez Custom Types, z filtrami, podglądem i Show Info. Wymaga Custom Types 1.8.0. Wersja testowa. |
| [createNewEden](mods/createNewEden/README.md) | 0.6.1 | Buduje nową mapę gwiazd dla nowego świata: galaktykę spiralną z prawdziwych systemów, z regionami, bramami i statusem bezpieczeństwa. Działa z livingNewEden 0.9.0+. Wersja testowa. |
| [worldSaves](mods/worldSaves/README.md) | 0.3.0 | Lokalna strona do zapisywania świata, wczytywania zapisu i tworzenia nowego świata (także na galaktyce spiralnej), z automatycznym zapisem przed każdą zmianą. Wersja testowa. |
| [blueprintDrops](mods/blueprintDrops/README.md) | 1.0.3 | Wraki NPC mogą zawierać blueprinty; opcjonalnie rezonatory piratów i łupy frakcji. |
| [posAnywhere](mods/posAnywhere/README.md) | 1.0.1 | Wieże kontrolne (POS) można kotwiczyć w dowolnym miejscu w kosmosie, nie tylko przy księżycach, a przy jednym księżycu mogą stać dwie. Pola siłowe nie mogą na siebie zachodzić. |
| [npcWeaponDisruption](mods/npcWeaponDisruption/README.md) | 1.0.1 | Guidance disruptory działają na rakiety zwykłych NPC wystrzeliwane z kadłuba, a zakłócony NPC przestaje strzelać spoza skróconego zasięgu broni. |
| [dangerNPC](mods/dangerNPC/README.md) | 0.2.1 | Role PvP dla flot NPC: wspólny cel, tackle, neutralizatory energii i logistyka. Korzystają z niego inne mody; sam niczego nie zmienia. Living New Eden używa go, gdy włączone jest `materialization.dangerNpc.enabled`. |
| [dailyGoalsPersist](mods/dailyGoalsPersist/README.md) | 1.0.3 | Postęp i odebrane nagrody celów dziennych przetrwają restart serwera. Na EveJS 261130.2 i nowszym nieaktywny, bo EveJS zapisuje je sam. |
| [industryOrphanCleanup](mods/industryOrphanCleanup/README.md) | 1.0.3 | Usuwa osierocone rekordy stanu blueprintów po usunięciu postaci. |
| [marketAllRegions](mods/marketAllRegions/README.md) | 1.0.3 | Okno rynku pokazuje zlecenia ze wszystkich regionów (handel zostaje regionalny). |
| [missionStructureRestore](mods/missionStructureRestore/README.md) | 1.0.3 | Przywraca struktury-cele misji utracone po restarcie serwera. |
| [skyhookOrphanFix](mods/skyhookOrphanFix/README.md) | 1.0.3 | Skyhooki poza sov null-sec otwierają okno zamiast błędu 404. |

Opisy poszczególnych modów (README w folderach) są po angielsku.

## Wymagania

- EveJS **261130.2** (wersja w `server/package.json`). Inne wersje mogą
  działać, ale nie są testowane; każdy mod sprawdza kod EveJS, pod który się
  podpina, i przy niezgodności pozostaje nieaktywny (`DRIFT` w logu).
- Klient EVE Online w buildzie **3724492** (build obsługiwany przez EveJS).
- Node.js w wersji wymaganej przez EveJS.

## Instalacja

Wybierz jeden z trzech sposobów. Każdy mod to folder w `mods/` instalacji
EveJS; nazwa folderu musi zostać taka jak w tym repozytorium. Pliki ZIP z
wydań zawierają folder moda z wyłączonym loaderem (`loader.js.disabled`), tak
jak oczekuje launcher. Przy Dockerze i instalacji ręcznej skopiuj folder z tego
repozytorium albo po rozpakowaniu ZIP zmień nazwę `loader.js.disabled` na
`loader.js`.

### a) EveJS Launcher

1. Pobierz `<Mod>-<wersja>.zip` ze strony
   [Releases](https://github.com/SarJin91/EVEjsMods/releases).
2. W launcherze otwórz **Mods -> Add ZIP** i wybierz plik. Mod zostanie dodany
   jako wyłączony.
3. Włącz go i użyj **Apply & Restart Server**.

Każdy mod wskazuje to repozytorium jako źródło aktualizacji, więc **Check mod
updates** w launcherze pokaże nowsze wydania. Aktualizacja w launcherze
zachowuje `settings.json` zapisany przez **Configure**, a w wydaniach od
2026-12-09 także plik `.env` w folderze moda.

### b) Docker

1. Skopiuj folder moda (np. `mods/livingNewEden`) do folderu `mods/` swojej
   kopii EveJS.
2. W `docker/entrypoint.sh` dopisz linię w **obu** blokach `node`:

   ```sh
   --require /app/mods/<folder>/loader.js \
   ```

   Zachowaj tę kolejność modów z tej kolekcji: sharedStorePerfFix,
   scenePerfFix, hotPathPerf, shipWing, smbForEveryShip, blueprintDrops, marketAllRegions,
   dailyGoalsPersist, industryOrphanCleanup, skyhookOrphanFix, posAnywhere, customTypes,
   planetaryDrill, missionStructureRestore, dangerNPC, npcWeaponDisruption, livingNewEden (jego `loader.js`
   na końcu). customTypesClient nie ma `loader.js`: to paczka launchera
   działająca na PC każdego gracza, obok klienta EVE, więc nie ma jej na tej
   liście. Bez launchera gracze wgrywają dane klienta przez
   `ApplyClientData.bat` z customTypes.
3. Przebuduj obraz i uruchom ponownie: `docker compose build`, potem
   `docker compose up -d`.

Trwałe dane modów trzymaj w wolumenie danych (`EVEJS_DATA_ROOT`), nie w
folderze moda.

### c) Natywnie, ręcznie

Skopiuj folder moda do `mods/` w folderze EveJS i uruchom serwer z
załadowanym loaderem, z folderu `server`:

```sh
node --require ../mods/<folder>/loader.js .
```

Kilka modów: jedno `--require` na mod, w kolejności podanej wyżej. Tak samo
robi launcher przy starcie natywnym. Mod skopiowany ręcznie może wymagać
**Adopt** w launcherze, zanim launcher będzie nim zarządzał.

Foldery modów w tym repozytorium to pełne drzewo deweloperskie: pliki
uruchomieniowe, dokumentacja, testy (`test/`, `RunTests.bat`), generatory
danych i narzędzia operatora (`tools/`). Testy, generatory i narzędzia nie są
potrzebne do działania moda. Pliki ZIP z wydań nie zawierają testów (`test/`,
`RunTests.bat`); część narzędzi deweloperskich, które czytają scenariusze
testowe, wymaga klona tego repozytorium.

## Konfiguracja

Każdy mod czyta, od najniższego do najwyższego priorytetu:

1. wbudowane wartości domyślne;
2. `settings.json` w folderze moda, zapisywany przez okno **Configure**
   launchera (mody, które je mają). `settings.example.json`, jeśli jest,
   pokazuje format;
3. `.env` w folderze moda (skopiuj `.env.example`; tam jest opis każdego klucza);
4. zmienne środowiskowe (w Dockerze: `environment:` usługi serwera).

Zmiany działają po restarcie serwera. Klucze API (funkcje AI w Living New Eden)
są czytane tylko z `.env` albo ze środowiska; mody nie zawierają żadnych kluczy.

## Znane problemy

- **customTypes:** na obecnym EveJS trzymaj sklep z blueprintami wyłączony
  (`EVEJS_CUSTOMTYPES_SHOP_ENABLED=0`) do czasu poprawki. Własne typy i
  blueprinty działają bez niego, a blueprinty rigów są sprzedawane na rynku
  w hubach handlowych także bez sklepu.
- **livingNewEden:** okna tablicy zleceń i mapy w grze wymagają drugiego
  preloadu, `mods/livingNewEden/clientHook.js`, przed shipWing. Launcher
  ładuje tylko `loader.js`, więc te dwa okna działają tylko przy instalacji
  przez Docker albo ręcznej.

## Współpraca

Pull requesty są mile widziane; najpierw przeczytaj
[`CONTRIBUTING.md`](CONTRIBUTING.md) (po angielsku). Gałąź od aktualnego
`main`, nowe funkcje za flagą domyślnie wyłączoną, zielona suita testów
każdego zmienianego moda.

## Podziękowania

- **greatguy** (Discord EveJS, [EJS]) - dziękujemy za pomysły i kod
  udostępnione społeczności w paczkach Living New Eden. Co z nich trafiło do
  Living New Eden:
  - trwały zapis tabel (durable flush), kolejność ładowania w launcherze
    (`loadAfter`), etykiety ustawień governora obciążenia i log czasu deployu
    sentry (paczka dla EveJS 261125.3);
  - efekty JumpIn / JumpOut ruchu cywilnego przy bramach;
  - align przed warpem ruchu cywilnego;
  - wiązki górnicze cywilnych górników;
  - ucieczka cywilnych haulerów warpem po agresji gracza oraz ucieczka
    cywili w pobliżu zaatakowanego cywila;
  - kapsuły NPC odlatujące warpem po zniszczeniu statku;
  - zdarzenia Arrival / Departure kontrolera bramy;
  - podlot górników do skały na subwarpie przed wiązką;
  - zdarzenia aktywności populacji (ratting, eksploracja);
  - patrole cywilnych ratterów po pasach;
  - wizyty cywilnych eksploratorów na publicznych site'ach data i relic;
  - widoczny efekt warpu przy natychmiastowych warpach ruchu cywilnego;
  - poza przylotu przy bramie (statek po skoku stoi odwrócony od pierwszego
    celu, zanim zrobi align);
  - nazwy statków ruchu Living New Eden w skanerze kierunkowym (d-scan)
    (pull request #2 w EVEjsMods);
  - ładunek w ładowniach cywilnych haulerów (pomysł z pull requesta #3
    w EVEjsMods).

  Nowe zachowania i efekty cywili są domyślnie wyłączone. Szczegółowe
  przypisanie (plik po pliku) jest w
  [`mods/livingNewEden/CREDITS.md`](mods/livingNewEden/CREDITS.md).
- [EveJS](https://github.com/V0nCleef/evejs) i
  [EveJS Launcher](https://github.com/V0nCleef/evejs-launcher)
  (AGPL-3.0-only) - serwer, na którym działają mody; drobne helpery są z
  niego przeniesione, żeby mody zachowywały się dokładnie jak EveJS.
- [X-Eve Living Universe](https://github.com/kaiwren986/evejs-living-universe)
  (MIT, własny wkład patcha) - deterministyczne hashowanie i RNG, odciski
  księgi, kolejka terminów, budżety pracy, percentyle telemetrii, governor
  obciążenia, wyszukiwanie tras, model podróży warpem i przebieg
  materializacji konfliktów w Living New Eden, a także pomysły na gate campy,
  salvage, zlecenia kupna NPC i trasy przez wormhole.
- [Elysian Universe Site Seeder](https://github.com/Alanahwellordered661/elysian-universe-site-seeder-eve-online-evejs)
  (AGPL-3.0) i paczki treści EveJS - wzorzec generowania site'ów i dane
  site'ów.
- [Eve Fleet Simulator](https://github.com/MaruMaruOO/eve-fleet-simulator)
  (AGPL-3.0) - materiał badawczy do kalibracji resolvera bitew; bez kodu.
- [zKillboard](https://zkillboard.com/) - zrzuty killmaili (dane killmaili
  CCP Games przez ESI) użyte offline do kalibracji resolvera bitew; mody nie
  zawierają danych killmaili.
- [Fuzzwork Market](https://market.fuzzwork.co.uk/) - opcjonalny odczyt cen
  Jity w czasie działania.
- [Piper TTS](https://github.com/OHF-Voice/piper1-gpl) i
  [piper-voices](https://huggingface.co/rhasspy/piper-voices) - opcjonalny
  głos AI statku, uruchamiany jako osobna usługa, którą instalujesz sam.
- Advanced Utility Drones, DroneClassBalance i MoonOreAnomalies (mody EveJS
  ich autorów) oraz fork EveJS ciefa - wzorce i odniesienia (odpowiedzi na
  czacie, dostarczanie do klienta, panel ustawień, szablony tylko do
  odczytu); bez kopiowania kodu, chyba że `CREDITS.md` moda mówi inaczej.
- CCP Games - EVE Online Static Data Export (build 3396210), z którego
  wygenerowano tabele danych.

`CREDITS.md` każdego moda wymienia źródła plik po pliku; licencje są zebrane w
[`NOTICE.md`](NOTICE.md).

## Licencja

AGPL-3.0, patrz [`LICENSE`](LICENSE). Źródła zewnętrzne i ich licencje (EveJS,
X-Eve Living Universe, Elysian Site Seeder, dane CCP) są w
[`NOTICE.md`](NOTICE.md).

Projekt niezwiązany z CCP Games. EVE Online jest znakiem towarowym CCP hf.
