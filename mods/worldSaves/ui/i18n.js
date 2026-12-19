"use strict";

/** Every text of the window: [English, Polish]. Names in capital letters are the codes of refusals and warnings. */
const PAIRS = {
  docker: ["Docker", "Docker"],
  local: ["Local folder", "Folder lokalny"],
  modeLabel: ["Which world", "Który świat"],
  languageLabel: ["Language", "Język"],
  dockerPlace: ["Docker volume {x}", "Wolumen Dockera {x}"],
  looking: ["Looking for your world…", "Szukanie świata…"],
  reading: ["Reading the world and its saves…", "Odczytywanie świata i zapisów…"],

  world: ["Current world", "Obecny świat"],
  serverOn: ["Server is running", "Serwer działa"],
  serverOff: ["Server is stopped", "Serwer jest zatrzymany"],
  inUse: ["World is in use", "Świat jest w użyciu"],
  serverUnknown: ["Server state unknown", "Nieznany stan serwera"],
  size: ["Size", "Rozmiar"],
  evejs: ["EveJS version", "Wersja EveJS"],
  lastSave: ["Last save", "Ostatni zapis"],
  free: ["Free space", "Wolne miejsce"],
  never: ["Never", "Nigdy"],
  unknown: ["Unknown", "Nieznane"],
  mods: ["Mod versions", "Wersje modów"],
  noMods: ["No mods", "Brak modów"],
  contents: ["What a save contains", "Co zawiera zapis"],
  contentsText: [
    "Characters, items, structures, all mod data and the market database. Server files, .env, certificates and logs are "
      + "not included.",
    "Postacie, przedmioty, struktury, dane wszystkich modów i bazę rynku. Zapis nie zawiera plików serwera, pliku .env, "
      + "certyfikatów ani logów.",
  ],

  save: ["Save world", "Zapisz świat"],
  create: ["New world", "Nowy świat"],
  delete: ["Delete", "Usuń"],
  stop: ["Stop server", "Zatrzymaj serwer"],
  start: ["Start server", "Uruchom serwer"],
  restore: ["Restore", "Przywróć"],
  edit: ["Edit description", "Zmień opis"],
  cancel: ["Cancel", "Anuluj"],
  dismiss: ["Close", "Zamknij"],
  saveText: ["Save", "Zapisz"],
  details: ["Technical details", "Szczegóły techniczne"],

  runningDocker: ["Stop the server to save or restore the world.", "Zatrzymaj serwer, aby zapisać lub przywrócić świat."],
  runningDockerHint: ["Everyone who is online will be disconnected.", "Wszyscy zalogowani gracze zostaną rozłączeni."],
  runningLocal: ["The server is using this world.", "Serwer używa tego świata."],
  runningLocalHint: [
    "Close it first: press Ctrl+C in the server window, or use Stop in EveJS Launcher. This page notices by itself when "
      + "the server is closed.",
    "Najpierw go zamknij: naciśnij Ctrl+C w oknie serwera albo użyj Stop w EveJS Launcherze. Strona sama zauważy, że "
      + "serwer jest zamknięty.",
  ],
  problemTitle: ["The world cannot be read now", "Nie można teraz odczytać świata"],
  savesProblemTitle: ["The saves cannot be read now", "Nie można teraz odczytać zapisów"],
  dockerSilentTitle: ["This is the world in the local folder", "To jest świat w folderze lokalnym"],
  dockerSilent: [
    "Docker does not answer. If you play on the Docker server, start Docker Desktop and choose Docker above.",
    "Docker nie odpowiada. Jeśli grasz na serwerze w Dockerze, uruchom Docker Desktop i wybierz Docker u góry.",
  ],
  dockerSilentKeep: ["This is my world", "To jest mój świat"],
  startBlocked: [
    "The last operation may have left an incomplete world, so the server cannot be started here. Restore a save from the "
      + "list.",
    "Ostatnia operacja mogła zostawić niepełny świat, więc nie można tu uruchomić serwera. Przywróć zapis z listy.",
  ],
  noWorldTitle: ["There is no world here", "Nie ma tu świata"],
  noWorldDocker: [
    "Docker has no volume with a world. Start the server once, or choose the local folder above.",
    "Docker nie ma wolumenu ze światem. Uruchom raz serwer albo wybierz wyżej folder lokalny.",
  ],
  noWorldLocal: [
    "The local folder has no game database. Create a new world, restore one of the saves below, or choose Docker above.",
    "W folderze lokalnym nie ma bazy gry. Utwórz nowy świat, przywróć jeden z zapisów poniżej albo wybierz wyżej Docker.",
  ],

  saves: ["Saves", "Zapisy"],
  total: ["{n} in total, {s}", "Razem: {n}, {s}"],
  noSaves: [
    "No saves yet. Save the world before you try something risky.",
    "Nie ma jeszcze zapisów. Zapisz świat, zanim spróbujesz czegoś ryzykownego.",
  ],
  automatic: ["Automatic", "Automatyczny"],
  incomplete: ["Incomplete", "Niepełny"],
  interrupted: ["Interrupted world", "Przerwany świat"],
  untitled: ["Save without a description", "Zapis bez opisu"],
  beforeRestore: ["World before a restore", "Świat sprzed przywrócenia"],
  beforeNew: ["World before a new one", "Świat sprzed utworzenia nowego"],
  setAside: ["Files set aside after an unfinished operation", "Pliki odłożone po niedokończonej operacji"],
  sameVersions: ["same versions as now", "te same wersje co teraz"],
  otherVersions: ["other versions than now", "inne wersje niż teraz"],

  doingSave: ["Saving the world", "Zapisywanie świata"],
  doingRestore: ["Restoring a save", "Przywracanie zapisu"],
  doingNew: ["Creating a new world", "Tworzenie nowego świata"],
  doingDelete: ["Deleting a save", "Usuwanie zapisu"],
  doingBack: ["Going back to the previous world", "Powrót do poprzedniego świata"],
  doingRetry: ["Finishing the restore", "Kończenie przywracania"],
  doingStop: ["Stopping the server", "Zatrzymywanie serwera"],
  doingStart: ["Starting the server", "Uruchamianie serwera"],
  phaseChecking: ["Checking the world", "Sprawdzanie świata"],
  phaseMeasuring: ["Counting the files", "Liczenie plików"],
  phaseCopying: ["Copying files", "Kopiowanie plików"],
  phaseStaging: ["Copying the save", "Kopiowanie zapisu"],
  phaseVerifying: ["Checking the copy", "Sprawdzanie kopii"],
  phaseSwapping: ["Swapping the worlds", "Zamiana światów"],
  phaseCleaning: ["Removing the old files", "Usuwanie starych plików"],
  phaseFinishing: ["Finishing", "Kończenie"],
  phaseStarting: ["Starting the server", "Uruchamianie serwera"],
  phaseStopping: ["Waiting until the server closes", "Czekanie, aż serwer się zamknie"],
  phaseCancelling: ["Cancelling", "Anulowanie"],
  phaseDeleting: ["Deleting files", "Usuwanie plików"],
  stepDatabase: ["Building the game database", "Budowanie bazy gry"],
  stepMarket: ["Building the market", "Budowanie rynku"],
  stepSettings: ["Copying the mod settings", "Kopiowanie ustawień modów"],
  stepGalaxy: ["Placing the galaxy", "Umieszczanie galaktyki"],
  stepCount: ["step {a} of {b}", "krok {a} z {b}"],
  minutesPassed: ["{n} min so far", "trwa {n} min"],
  amount: ["{a} of {b}", "{a} z {b}"],
  minutesLeft: ["about {n} min left", "zostało około {n} min"],
  lessThanMinute: ["less than a minute left", "została mniej niż minuta"],
  keepOpen: [
    "You can close this page. Keep the World Saves console window open.",
    "Możesz zamknąć tę stronę. Nie zamykaj okna konsoli World Saves.",
  ],

  savedDone: ["The world is saved.", "Świat jest zapisany."],
  restoredDone: ["The save is restored.", "Zapis jest przywrócony."],
  newDone: ["The new world is ready.", "Nowy świat jest gotowy."],
  newDoneDocker: ["You can start the server now.", "Możesz teraz uruchomić serwer."],
  newDoneLocal: [
    "You can start the server now with StartServer.bat or EveJS Launcher.",
    "Możesz teraz uruchomić serwer przez StartServer.bat albo EveJS Launcher.",
  ],
  newDoneCharacters: [
    "Create your characters again. Character groups in EveJS Launcher may still point to the old ones.",
    "Postacie trzeba utworzyć od nowa. Grupy postaci w EveJS Launcherze mogą nadal wskazywać stare.",
  ],
  deletedDone: ["The save is deleted.", "Zapis jest usunięty."],
  backDone: ["The previous world is back.", "Poprzedni świat wrócił."],
  previousKept: ["The world from before is in an automatic save.", "Świat sprzed tej zmiany jest w zapisie automatycznym."],
  serverStarted: ["The server is starting.", "Serwer się uruchamia."],
  cancelledDone: ["Cancelled", "Anulowano"],
  saveFailed: ["The world was not saved", "Świat nie został zapisany"],
  restoreFailed: ["The save was not restored", "Zapis nie został przywrócony"],
  newFailed: ["The new world is not ready", "Nowy świat nie jest gotowy"],
  deleteFailed: ["The save was not deleted", "Zapis nie został usunięty"],
  recoverFailed: ["The operation is still not finished", "Operacja nadal nie jest dokończona"],
  stopFailed: ["The server was not stopped", "Serwer nie został zatrzymany"],
  startFailed: ["The server was not started", "Serwer nie został uruchomiony"],
  failed: ["It did not work", "Nie udało się"],
  worldIntact: ["Your world is unchanged.", "Twój świat się nie zmienił."],
  worldBroken: [
    "The world may be incomplete. Do not start the server.", "Świat może być niepełny. Nie uruchamiaj serwera.",
  ],
  worldSafeIn: ["The previous world is safe in the save {x}.", "Poprzedni świat jest bezpieczny w zapisie {x}."],
  partialLeft: [
    "The incomplete copy stays on the list. It cannot be restored.",
    "Niepełna kopia zostaje na liście. Nie da się jej przywrócić.",
  ],

  unfinishedTitle: ["The last restore did not finish", "Ostatnie przywracanie nie zostało dokończone"],
  unfinishedText: [
    "Your previous world is safe. It was interrupted on {d}. Saving and starting the server are blocked until you choose.",
    "Poprzedni świat jest bezpieczny. Przerwanie nastąpiło: {d}. Zapis i start serwera są zablokowane, dopóki nie "
      + "wybierzesz.",
  ],
  unfinishedNoSave: [
    "It was interrupted on {d}, and its automatic save was not found. Restore a complete save from the list.",
    "Przerwanie nastąpiło: {d}. Nie znaleziono zapisu automatycznego. Przywróć pełny zapis z listy.",
  ],
  buildingTitle: ["The new world is not finished", "Nowy świat nie jest dokończony"],
  buildingText: [
    "It stopped at this step: {x}. Your previous world is safe. Try this step again, or go back to the previous world. Do "
      + "not start the server before that.",
    "Budowa zatrzymała się na kroku: {x}. Poprzedni świat jest bezpieczny. Spróbuj tego kroku ponownie albo wróć do "
      + "poprzedniego świata. Wcześniej nie uruchamiaj serwera.",
  ],
  emptyingText: [
    "It was interrupted on {d}, while the files were being moved. Your previous world is safe. Choose what to do.",
    "Przerwanie nastąpiło: {d}, podczas przenoszenia plików. Poprzedni świat jest bezpieczny. Wybierz, co zrobić.",
  ],
  returningText: [
    "The return to the previous world was interrupted, or the new world was already replaced. Your previous world is safe. "
      + "Go back to it again to finish.",
    "Powrót do poprzedniego świata został przerwany albo nowy świat został już zastąpiony. Poprzedni świat jest "
      + "bezpieczny. Wróć do niego ponownie, aby dokończyć.",
  ],
  elsewhereText: [
    "Another EveJS folder on this computer began it on {d}. Finish it in the World Saves of that folder, or go back to the "
      + "previous world here.",
    "Rozpoczęto go w innym folderze EveJS na tym komputerze: {d}. Dokończ go w World Saves tamtego folderu albo wróć tutaj "
      + "do poprzedniego świata.",
  ],
  again: ["Try again", "Spróbuj ponownie"],
  againQuestion: ["Build the new world further?", "Budować nowy świat dalej?"],
  againText: [
    "The step that failed begins again. Finished steps stay. Incomplete files are set aside, not removed.",
    "Nieudany krok zaczyna się od nowa. Ukończone kroki zostają. Niepełne pliki zostaną odłożone, a nie usunięte.",
  ],
  againDockerText: [
    "The step that failed begins again. Finished steps stay. An incomplete game database is deleted first.",
    "Nieudany krok zaczyna się od nowa. Ukończone kroki zostają. Niepełna baza gry zostanie najpierw usunięta.",
  ],
  back: ["Go back to the previous world", "Wróć do poprzedniego świata"],
  retry: ["Finish the restore", "Dokończ przywracanie"],
  backQuestion: ["Go back to the previous world?", "Wrócić do poprzedniego świata?"],
  backDocker: [
    "The current, incomplete world is first copied to an automatic save. Then the world from before the interruption "
      + "takes its place.",
    "Obecny, niepełny świat zostaje najpierw skopiowany do zapisu automatycznego. Potem wraca świat sprzed przerwania.",
  ],
  backDockerNew: [
    "The unfinished new world is first copied to an automatic save. If there is no room for the copy, the new world is "
      + "deleted. Then the previous world takes its place.",
    "Niedokończony nowy świat zostaje najpierw skopiowany do zapisu automatycznego. Jeśli kopia się nie zmieści, nowy świat "
      + "zostanie usunięty. Potem wraca poprzedni świat.",
  ],
  backLocal: [
    "The files of the previous world return to their places. What is there now is set aside, not removed.",
    "Pliki poprzedniego świata wracają na swoje miejsca. To, co jest tam teraz, zostaje odłożone, a nie usunięte.",
  ],
  retryQuestion: ["Finish the restore?", "Dokończyć przywracanie?"],
  retryText: [
    "The chosen save takes the place of the current world. The previous world goes to an automatic save.",
    "Wybrany zapis zajmuje miejsce obecnego świata. Poprzedni świat trafia do zapisu automatycznego.",
  ],

  spaceTitle: ["Not enough disk space", "Za mało miejsca na dysku"],
  spaceText: [
    "This needs {need} plus a reserve of {reserve}. There are {free} free. Free up space on the drive and try again.",
    "Potrzeba {need} i {reserve} rezerwy. Wolne miejsce: {free}. Zwolnij miejsce na dysku i spróbuj ponownie.",
  ],

  description: ["Description", "Opis"],
  descriptionHint: ["For example: before the new season", "Na przykład: przed nowym sezonem"],
  saveQuestion: ["Save the current world?", "Zapisać obecny świat?"],
  saveExplained: [
    "Copy {s}. The server stays stopped while copying.",
    "Do skopiowania: {s}. Serwer pozostaje zatrzymany podczas kopiowania.",
  ],
  startAfter: ["Start the server afterwards", "Uruchom potem serwer"],
  restoreQuestion: ["Restore “{x}”?", "Przywrócić „{x}”?"],
  restoreExplained: [
    "The world goes back to {d}. Everything that happened later is only in the automatic save.",
    "Świat wróci do stanu z {d}. Wszystko, co wydarzyło się później, zostanie tylko w zapisie automatycznym.",
  ],
  stepDocker1: [
    "The current world is copied to an automatic save.", "Obecny świat zostaje skopiowany do zapisu automatycznego.",
  ],
  stepDocker2: ["The chosen save is copied and checked.", "Wybrany zapis zostaje skopiowany i sprawdzony."],
  stepDocker3: ["The worlds are swapped.", "Światy zostają zamienione."],
  stepLocal1: ["The chosen save is copied and checked.", "Wybrany zapis zostaje skopiowany i sprawdzony."],
  stepLocal2: [
    "The current world is moved to an automatic save.", "Obecny świat zostaje przeniesiony do zapisu automatycznego.",
  ],
  stepLocal3: ["The chosen world takes its place.", "Wybrany świat zajmuje jego miejsce."],
  planChecking: ["Checking the save and the disk space…", "Sprawdzanie zapisu i miejsca na dysku…"],
  planSpace: [
    "Needs {need}, {free} are free. {reserve} must stay free.",
    "Potrzeba {need}, wolne jest {free}. {reserve} musi zostać wolne.",
  ],
  versionsDiffer: [
    "Different versions. Mods may upgrade the data on the next start; an older mod may not open newer data.",
    "Inne wersje. Mody mogą przy starcie zaktualizować dane; starszy mod może nie otworzyć nowszych danych.",
  ],
  versionChange: ["{x}: {a} in the save, {b} installed", "{x}: {a} w zapisie, {b} zainstalowane"],
  serverBuild: ["Server image", "Obraz serwera"],
  absent: ["none", "brak"],
  newQuestion: ["Create a new world?", "Utworzyć nowy świat?"],
  newExplained: [
    "You start from zero: no characters, items or structures. The current world goes to an automatic save and you can "
      + "restore it.",
    "Zaczynasz od zera: bez postaci, przedmiotów i struktur. Obecny świat trafi do zapisu automatycznego i można go "
      + "przywrócić.",
  ],
  newChecking: ["Checking the server, the disk space and the tools…", "Sprawdzanie serwera, miejsca na dysku i narzędzi…"],
  map: ["Map", "Mapa"],
  mapNormal: ["Normal New Eden", "Zwykły New Eden"],
  mapNormalHint: ["The map of EVE without changes.", "Mapa EVE bez zmian."],
  mapSpiral: ["Spiral galaxy", "Galaktyka spiralna"],
  mapSpiralHint: [
    "The factions lie in the arms of a spiral. Draw the galaxy and look at it before you create the world.",
    "Frakcje leżą w ramionach spirali. Wylosuj galaktykę i obejrzyj ją, zanim utworzysz świat.",
  ],
  mapPick: ["Choose a galaxy", "Wybierz galaktykę"],
  mapOther: ["Change the galaxy", "Zmień galaktykę"],
  mapMissing: ["No galaxy is chosen yet.", "Nie wybrano jeszcze galaktyki."],
  mapSeed: ["Seed: {x}", "Ziarno: {x}"],
  mapShape: ["Arms: {a}, systems: {n}", "Ramiona: {a}, systemy: {n}"],
  mapZones: ["High-sec: {h}, low-sec: {l}, null-sec: {n}", "High-sec: {h}, low-sec: {l}, null-sec: {n}"],
  mapExpired: ["The choice of a new world has expired", "Wybór nowego świata wygasł"],
  mapExpiredText: [
    "The page changed in the meantime, so World Saves did not keep the map and the market. Open New world again.",
    "W międzyczasie strona się zmieniła, więc World Saves nie zachował mapy i rynku. Otwórz ponownie Nowy świat.",
  ],
  market: ["Market", "Rynek"],
  marketJita: ["Jita and New Caldari", "Jita i New Caldari"],
  marketJitaHint: ["The quickest market to build.", "Najszybszy rynek do zbudowania."],
  marketTranquility: ["Real prices from Tranquility", "Prawdziwe ceny z Tranquility"],
  marketTranquilityHint: [
    "Downloads a snapshot of the market. Needs the internet and the most space.",
    "Pobiera migawkę rynku. Wymaga internetu i najwięcej miejsca.",
  ],
  marketNpc: ["NPC goods only", "Tylko towary NPC"],
  marketNpcHint: ["Players make everything else.", "Resztę wytwarzają gracze."],
  marketNone: ["No market for now", "Na razie bez rynku"],
  marketNoneHint: ["You can add it later with BuildMarketSeed.bat.", "Możesz go dodać później przez BuildMarketSeed.bat."],
  marketNoneDocker: [
    "The server does not start until you add one with market-tools; the README tells how.",
    "Serwer nie ruszy, dopóki nie dodasz rynku przez market-tools; opis jest w README.",
  ],
  needsRust: [
    "A market is built with Rust and the Microsoft C++ tools, and they are missing here. Run "
      + "tools\\InstallRustForMarket.bat, then open this again.",
    "Rynek buduje się przez Rust i narzędzia C++ Microsoftu, a tu ich brakuje. Uruchom tools\\InstallRustForMarket.bat i "
      + "otwórz to okno ponownie.",
  ],
  needsSources: [
    "The source files of the market server are missing in this EveJS, so a market cannot be built here.",
    "W tym EveJS brakuje plików źródłowych serwera rynku, więc nie da się tu zbudować rynku.",
  ],
  needsPlace: [
    "The settings of the market server name another place of its database. World Saves builds a market only in the "
      + "standard place.",
    "Ustawienia serwera rynku wskazują inne miejsce jego bazy. World Saves buduje rynek tylko w standardowym miejscu.",
  ],
  keepSettings: ["Keep my mod settings", "Zachowaj moje ustawienia modów"],
  newSpace: [
    "Needs about {need}, {free} are free. {reserve} must stay free.",
    "Potrzeba około {need}, wolne jest {free}. {reserve} musi zostać wolne.",
  ],
  newTime: [
    "This takes from several minutes to over an hour. The first market takes the longest.",
    "To potrwa od kilku minut do ponad godziny. Pierwsza budowa rynku trwa najdłużej.",
  ],
  deleteQuestion: ["Delete “{x}”?", "Usunąć „{x}”?"],
  deleteExplained: [
    "The save from {d} disappears for good. It cannot be brought back.",
    "Zapis z {d} zniknie na zawsze. Nie da się go odzyskać.",
  ],
  deleteFrees: ["This frees {s}.", "Zwolni się {s}."],
  deleteName: ["To confirm, type the name of the save:", "Aby potwierdzić, wpisz nazwę zapisu:"],
  understand: [
    "I understand that the current world will be replaced", "Rozumiem, że obecny świat zostanie zastąpiony",
  ],
  stopQuestion: ["Stop the server?", "Zatrzymać serwer?"],
  stopExplained: [
    "Everyone who is online will be disconnected. The server saves its state before it closes.",
    "Wszyscy zalogowani gracze zostaną rozłączeni. Serwer zapisze stan przed zamknięciem.",
  ],

  askTitle: ["Two worlds were found. Which one do you play?", "Znaleziono dwa światy. W którym grasz?"],
  askText: [
    "They are separate worlds with separate saves. You can switch at any time above.",
    "To osobne światy z osobnymi zapisami. W każdej chwili możesz je przełączyć u góry.",
  ],
  askDocker: ["The world of the Docker server", "Świat serwera w Dockerze"],
  askLocal: ["The world in the folder of EveJS", "Świat w folderze EveJS"],
  noneTitle: ["No world was found", "Nie znaleziono świata"],
  noneDockerOff: [
    "Docker does not answer. If your server runs in Docker, start Docker Desktop.",
    "Docker nie odpowiada. Jeśli Twój serwer działa w Dockerze, uruchom Docker Desktop.",
  ],
  noneDocker: ["Docker runs, but it has no world of EveJS.", "Docker działa, ale nie ma w nim świata EveJS."],
  noneLocal: [
    "The folder of EveJS has no game database. Start the server once to create the world.",
    "W folderze EveJS nie ma bazy gry. Uruchom raz serwer, aby utworzyć świat.",
  ],
  noneAgain: ["This page looks again by itself.", "Strona sama szuka ponownie."],

  lostTitle: ["World Saves does not answer", "World Saves nie odpowiada"],
  lostText: [
    "Its console window may be closed. Start WorldSaves.bat again; it opens a new page.",
    "Okno konsoli mogło zostać zamknięte. Uruchom ponownie WorldSaves.bat; otworzy się nowa strona.",
  ],
  footer: [
    "World Saves runs only on this computer. Close the console window to quit.",
    "World Saves działa tylko na tym komputerze. Aby zakończyć, zamknij okno konsoli.",
  ],

  consoleReady: [
    "World Saves is open in your browser. If nothing opened, copy this address into it:\n\n  {url}\n",
    "World Saves jest otwarte w przeglądarce. Jeśli nic się nie otworzyło, wklej do niej ten adres:\n\n  {url}\n",
  ],
  consoleKeepOpen: [
    "Keep this window open. Closing it ends World Saves.", "Nie zamykaj tego okna. Jego zamknięcie kończy World Saves.",
  ],
  consoleWrongFolder: [
    "{folder} is not an EveJS folder. World Saves must be in mods/worldSaves of EveJS.",
    "{folder} to nie jest folder EveJS. World Saves musi być w mods/worldSaves w EveJS.",
  ],
  consoleIdle: ["No page has been open for a long time, so World Saves ends.",
    "Od dawna nie ma otwartej strony, więc World Saves kończy pracę."],
  consoleClosed: ["World Saves is closed.", "World Saves jest zamknięte."],
  consoleCancelling: ["Cancelling the copy. Press Ctrl+C again to end at once.",
    "Anulowanie kopii. Naciśnij Ctrl+C ponownie, aby zakończyć od razu."],
  consoleBusy: [
    "The worlds are being swapped, wait until it ends. Ctrl+C again ends at once and leaves the swap unfinished.",
    "Trwa zamiana światów, zaczekaj na jej koniec. Ponowne Ctrl+C kończy od razu i zostawia niedokończoną zamianę.",
  ],

  consoleBuilding: [
    "The new world is being built, wait until it ends. Ctrl+C again ends at once; you can continue the build later.",
    "Trwa budowanie nowego świata, zaczekaj na koniec. Ponowne Ctrl+C kończy od razu; budowę można potem dokończyć.",
  ],

  GENERAL: [
    "Something unexpected happened. Try again; if it repeats, report the code from the details.",
    "Stało się coś nieoczekiwanego. Spróbuj ponownie; jeśli się powtórzy, zgłoś kod ze szczegółów.",
  ],
  CANCELLED: ["It was stopped on your request.", "Przerwano na Twoje żądanie."],
  BUSY: [
    "Another operation is still running. Wait until it ends.", "Trwa inna operacja. Zaczekaj, aż się skończy.",
  ],
  CANNOT_CANCEL: [
    "This step can no longer be cancelled. Wait until it ends.", "Tego kroku nie da się już anulować. Zaczekaj na koniec.",
  ],
  CONFIRMATION_MISSING: ["This needs your confirmation first.", "To wymaga najpierw Twojego potwierdzenia."],
  BAD_REQUEST: ["The page sent a wrong request. Reload the page.", "Strona wysłała błędne żądanie. Odśwież stronę."],
  MODE_CHANGED: [
    "Another page switched to the other world. Check which world is chosen and try again.",
    "Inna strona przełączyła świat. Sprawdź, który świat jest wybrany, i spróbuj ponownie.",
  ],
  WRONG_TOKEN: [
    "This page is out of date. Open the address from the console window.",
    "Ta strona jest nieaktualna. Otwórz adres z okna konsoli.",
  ],
  FOREIGN_HOST: [
    "This page is out of date. Open the address from the console window.",
    "Ta strona jest nieaktualna. Otwórz adres z okna konsoli.",
  ],
  FOREIGN_ORIGIN: [
    "This page is out of date. Open the address from the console window.",
    "Ta strona jest nieaktualna. Otwórz adres z okna konsoli.",
  ],
  METHOD_REFUSED: ["The page sent a wrong request. Reload the page.", "Strona wysłała błędne żądanie. Odśwież stronę."],
  NOT_FOUND: ["The page sent a wrong request. Reload the page.", "Strona wysłała błędne żądanie. Odśwież stronę."],
  TOOL_ERROR: [
    "World Saves met an error of its own. Close its console window and start it again.",
    "W World Saves wystąpił błąd. Zamknij okno konsoli i uruchom program ponownie.",
  ],

  DOCKER_UNAVAILABLE: [
    "Docker does not answer. Start Docker Desktop and wait until it is ready.",
    "Docker nie odpowiada. Uruchom Docker Desktop i zaczekaj, aż będzie gotowy.",
  ],
  SERVER_RUNNING: ["The server is running. Stop it first.", "Serwer działa. Najpierw go zatrzymaj."],
  SERVER_STATE_UNKNOWN: [
    "It is not certain that the server is stopped, so nothing can be changed. Check the server and try again.",
    "Nie ma pewności, że serwer jest zatrzymany, więc nic nie można zmienić. Sprawdź serwer i spróbuj ponownie.",
  ],
  WORLD_IN_USE: [
    "Another program uses the world. Close the server, the market and any database tool. In Docker it may be a new world "
      + "that is still being built: wait until it ends, or stop the container named in the details in Docker Desktop.",
    "Inny program używa świata. Zamknij serwer, rynek i narzędzia do baz danych. W Dockerze może to być wciąż trwająca "
      + "budowa nowego świata: zaczekaj na jej koniec albo zatrzymaj w Docker Desktop kontener podany w szczegółach.",
  ],
  OPERATION_RUNNING: [
    "Another World Saves or season tool is working on this world. Wait until it ends.",
    "Inne okno World Saves albo narzędzie sezonów pracuje na tym świecie. Zaczekaj na koniec.",
  ],
  UNFINISHED_OPERATION: [
    "An earlier operation is not finished. Go back to the previous world or finish it first.",
    "Wcześniejsza operacja nie jest dokończona. Najpierw wróć do poprzedniego świata albo ją dokończ.",
  ],
  WORLD_MISSING: [
    "There is no world here yet. Start the server once, or choose the other world above.",
    "Nie ma tu jeszcze świata. Uruchom raz serwer albo wybierz drugi świat u góry.",
  ],
  WORLD_UNREADABLE: [
    "The world cannot be read. Check that Docker or the drive works, then try again.",
    "Nie można odczytać świata. Sprawdź, czy Docker albo dysk działa, i spróbuj ponownie.",
  ],
  SAVES_UNREADABLE: [
    "The saves cannot be read. Check that Docker or the drive works, then try again.",
    "Nie można odczytać zapisów. Sprawdź, czy Docker albo dysk działa, i spróbuj ponownie.",
  ],
  WINDOWS_ONLY: [
    "Worlds in a local folder can be saved and restored only on Windows.",
    "Światy w folderze lokalnym można zapisywać i przywracać tylko w Windows.",
  ],
  COMMAND_UNAVAILABLE: ["This works only for a server in Docker.", "To działa tylko dla serwera w Dockerze."],
  NO_RESULT: [
    "The helper container ended without an answer. Check that Docker works and that the image evejs-local exists.",
    "Kontener pomocniczy zakończył się bez odpowiedzi. Sprawdź, czy Docker działa i czy istnieje obraz evejs-local.",
  ],
  AGENT_ERROR: [
    "The helper container met an error. Try again; if it repeats, see the details.",
    "W kontenerze pomocniczym wystąpił błąd. Spróbuj ponownie; jeśli się powtórzy, zobacz szczegóły.",
  ],
  SERVER_STOP_FAILED: [
    "Docker could not stop the server. Look at it in Docker Desktop.",
    "Docker nie zatrzymał serwera. Sprawdź go w Docker Desktop.",
  ],
  SERVER_START_FAILED: [
    "Docker could not start the server. Look at its messages in Docker Desktop.",
    "Docker nie uruchomił serwera. Sprawdź jego komunikaty w Docker Desktop.",
  ],
  SERVER_START_TIMED_OUT: [
    "The server was not ready for a long time, so World Saves stopped waiting. It may still be starting; look at it in "
      + "Docker Desktop.",
    "Serwer długo nie był gotowy, więc World Saves przestało czekać. Serwer może się nadal uruchamiać; sprawdź go w Docker "
      + "Desktop.",
  ],
  CONTAINERS_MISSING: [
    "The server has no containers yet. Start it once the usual way; World Saves does not create them.",
    "Serwer nie ma jeszcze kontenerów. Uruchom go raz zwykłym sposobem; World Saves ich nie tworzy.",
  ],
  SERVER_NOT_STARTED: ["The server was not started afterwards.", "Serwer nie został potem uruchomiony."],

  INVALID_NAME: ["This name cannot be used for a save.", "Tej nazwy nie można użyć dla zapisu."],
  INVALID_LABEL: [
    "The description may have up to 120 characters in one line.", "Opis może mieć do 120 znaków w jednym wierszu.",
  ],
  SAVE_EXISTS: [
    "A save with this name already exists. Try again in a moment.", "Zapis o tej nazwie już istnieje. Spróbuj za chwilę.",
  ],
  SAVE_MISSING: ["This save is no longer there.", "Tego zapisu już nie ma."],
  SAVE_NOT_USABLE: [
    "This save is incomplete or damaged and cannot be restored. Choose another one.",
    "Ten zapis jest niepełny albo uszkodzony i nie da się go przywrócić. Wybierz inny.",
  ],
  SAVE_INCOMPLETE: [
    "This save was interrupted and cannot be restored.", "Ten zapis został przerwany i nie da się go przywrócić.",
  ],
  SAVE_METADATA_INVALID: [
    "The description file of this save is damaged, so it cannot be restored.",
    "Plik opisujący ten zapis jest uszkodzony, więc nie da się go przywrócić.",
  ],
  SAVE_DAMAGED: [
    "The files of this save are not the ones that were saved. It cannot be restored.",
    "Pliki tego zapisu nie są tymi, które zapisano. Nie da się go przywrócić.",
  ],
  SAVE_UNREADABLE: [
    "The files of this save cannot be read. Check the drive, and close programs that use the folder.",
    "Nie można odczytać plików tego zapisu. Sprawdź dysk i zamknij programy używające folderu.",
  ],
  LEFTOVER_COPY: [
    "This is the rest of an interrupted restore. Nothing needs it, you can delete it.",
    "To pozostałość przerwanego przywracania. Nic jej nie potrzebuje, możesz ją usunąć.",
  ],
  DELETE_UNFINISHED: [
    "Deleting this save was interrupted. Delete it again to finish.",
    "Usuwanie tego zapisu zostało przerwane. Usuń go ponownie, aby dokończyć.",
  ],
  NAME_MISMATCH: [
    "The typed name is different. Type the name exactly as it is shown.",
    "Wpisana nazwa jest inna. Wpisz nazwę dokładnie tak, jak jest pokazana.",
  ],
  LAST_SAVE: [
    "This is the last save that can be restored. Make another save first, then delete this one.",
    "To ostatni zapis, który da się przywrócić. Najpierw zrób inny zapis, a potem usuń ten.",
  ],
  SAVE_NEEDED: [
    "This save holds the world from before the unfinished operation. Finish that operation first, or delete another save.",
    "Ten zapis zawiera świat sprzed niedokończonej operacji. Najpierw dokończ tę operację albo usuń inny zapis.",
  ],
  NOT_A_SAVE: [
    "This was not made by World Saves, or it is a link to another place. World Saves does not delete it.",
    "Tego nie utworzyło World Saves albo jest to dowiązanie do innego miejsca. World Saves tego nie usunie.",
  ],
  SAVE_IN_USE: [
    "A Docker container uses this save. Remove that container in Docker Desktop and try again.",
    "Kontener Dockera używa tego zapisu. Usuń ten kontener w Docker Desktop i spróbuj ponownie.",
  ],
  DELETE_FAILED: [
    "The save could not be deleted. Close programs that use it, then delete it again.",
    "Nie udało się usunąć zapisu. Zamknij programy, które go używają, i usuń go ponownie.",
  ],

  BUILD_FAILED: [
    "A program that builds the world ended with an error. The details show its last messages.",
    "Program budujący świat zakończył się błędem. Szczegóły pokazują jego ostatnie komunikaty.",
  ],
  BUILD_TIMED_OUT: [
    "This step took too long and was stopped. Check the internet connection and try again.",
    "Ten krok trwał zbyt długo i został zatrzymany. Sprawdź połączenie z internetem i spróbuj ponownie.",
  ],
  BUILD_RUNNING: [
    "Programs of the earlier build are still working. Wait until they end and try again.",
    "Programy z poprzedniej budowy jeszcze pracują. Zaczekaj, aż skończą, i spróbuj ponownie.",
  ],
  DATABASE_MISSING: [
    "The step ended, but its database was not created. The details tell more; try again.",
    "Krok się zakończył, ale jego baza nie powstała. Więcej jest w szczegółach; spróbuj ponownie.",
  ],
  JOURNAL_NOT_SAVED: [
    "World Saves could not write down the state of the operation. Check the drive with the _backup folder and try again.",
    "Nie udało się zapisać stanu operacji. Sprawdź dysk z folderem _backup i spróbuj ponownie.",
  ],
  EVEJS_FILE_MISSING: [
    "A file of EveJS that builds the world is missing. Install this version of EveJS again.",
    "Brakuje pliku EveJS, który buduje świat. Zainstaluj ponownie tę wersję EveJS.",
  ],
  CLIENT_DATA_MISSING: [
    "The folder of the EVE client was not found, and a new database needs its data. Set EVEJS_CLIENT_PATH in "
      + "tools\\ClientSETUP\\scripts\\EvEJSConfig.bat.",
    "Nie znaleziono folderu klienta EVE, a nowa baza potrzebuje jego danych. Ustaw EVEJS_CLIENT_PATH w "
      + "tools\\ClientSETUP\\scripts\\EvEJSConfig.bat.",
  ],
  NEW_WORLD_ELSEWHERE: [
    "EVEJS_DATA_ROOT names another folder, and the scripts of EveJS build a new world only in _local. Create it by hand.",
    "EVEJS_DATA_ROOT wskazuje inny folder, a skrypty EveJS budują nowy świat tylko w _local. Utwórz go ręcznie.",
  ],
  MARKET_UNAVAILABLE: [
    "This market cannot be built here. Choose “No market for now”.",
    "Tego rynku nie da się tu zbudować. Wybierz „Na razie bez rynku”.",
  ],
  MARKET_MISSING: [
    "This world has no market yet, and the server in Docker waits for one. Add it with market-tools; the README tells how.",
    "Ten świat nie ma jeszcze rynku, a serwer w Dockerze na niego czeka. Dodaj go przez market-tools; opis jest w README.",
  ],
  SETTINGS_NOT_CARRIED: [
    "Some mod settings were not copied. They are still in the automatic save; set them again in the mods.",
    "Części ustawień modów nie skopiowano. Są nadal w zapisie automatycznym; ustaw je ponownie w modach.",
  ],
  GALAXY_UNAVAILABLE: [
    "A galaxy can be made only with the mod Create New Eden, and it is not in this EveJS.",
    "Galaktykę można utworzyć tylko z modem Create New Eden, a nie ma go w tym EveJS.",
  ],
  GALAXY_UNKNOWN: [
    "This galaxy is no longer kept. Choose a galaxy again.", "Tej galaktyki już nie ma w pamięci. Wybierz galaktykę ponownie.",
  ],
  GALAXY_DAMAGED: [
    "The file of the chosen galaxy is missing or was changed, so it is not used. Choose a galaxy again; if the new world is "
      + "already being built, go back to the previous world first.",
    "Brakuje pliku wybranej galaktyki albo został zmieniony, więc nie zostanie użyty. Wybierz galaktykę ponownie; jeśli nowy "
      + "świat jest już w budowie, najpierw wróć do poprzedniego świata.",
  ],
  GALAXY_UNSUPPORTED: [
    "The server has no Create New Eden that can use this galaxy. Turn the mod on or update it; in Docker also build the "
      + "image again. You can also take the normal New Eden.",
    "Na serwerze nie ma moda Create New Eden, który użyje tej galaktyki. Włącz go albo zaktualizuj; w Dockerze zbuduj też "
      + "ponownie obraz. Możesz też wybrać zwykły New Eden.",
  ],
  GALAXY_OTHER_DATA: [
    "The galaxy was made for other game data than this new world has, so the server will show the normal New Eden.",
    "Galaktyka powstała dla innych danych gry niż ten nowy świat, więc serwer pokaże zwykły New Eden.",
  ],
  GENERATOR_FAILED: [
    "The galaxy could not be created. Draw another one.", "Nie udało się utworzyć galaktyki. Wylosuj inną.",
  ],
  ARCHIVE_INCOMPLETE: [
    "This save was interrupted and cannot be restored.", "Ten zapis został przerwany i nie da się go przywrócić.",
  ],
  ARCHIVE_METADATA_INVALID: [
    "The description file of this save is damaged, so it cannot be restored.",
    "Plik opisujący ten zapis jest uszkodzony, więc nie da się go przywrócić.",
  ],
  ARCHIVE_DAMAGED: [
    "The files of this save are not the ones that were saved. It cannot be restored.",
    "Pliki tego zapisu nie są tymi, które zapisano. Nie da się go przywrócić.",
  ],
  ARCHIVE_NOT_EMPTY: [
    "The place for the new save is already taken. Try again in a moment.",
    "Miejsce na nowy zapis jest już zajęte. Spróbuj za chwilę.",
  ],
  VOLUME_CREATE_FAILED: [
    "Docker could not create a volume for the save. Restart Docker Desktop, check the free space and try again.",
    "Docker nie utworzył wolumenu na zapis. Uruchom ponownie Docker Desktop, sprawdź wolne miejsce i spróbuj ponownie.",
  ],
  SAVE_FAILED: [
    "The copy could not be completed. Check the drive and try again.",
    "Nie udało się dokończyć kopii. Sprawdź dysk i spróbuj ponownie.",
  ],
  COPY_FAILED: [
    "Copying stopped with an error. Check the free space and the drive, then try again.",
    "Kopiowanie przerwał błąd. Sprawdź wolne miejsce i dysk, a potem spróbuj ponownie.",
  ],
  COPY_MISMATCH: [
    "The copy differs from the original, so it was not used. Check the drive and try again.",
    "Kopia różni się od oryginału, więc nie została użyta. Sprawdź dysk i spróbuj ponownie.",
  ],
  WORLD_CHANGED: [
    "Something changed the world during the operation. Make sure that the server is closed and try again.",
    "Coś zmieniło świat podczas operacji. Upewnij się, że serwer jest zamknięty, i spróbuj ponownie.",
  ],
  BACKUP_NOT_VERIFIED: [
    "The automatic save could not be checked, so nothing was replaced. Try again.",
    "Nie udało się sprawdzić zapisu automatycznego, więc nic nie zostało zastąpione. Spróbuj ponownie.",
  ],
  BACKUP_DIFFERS: [
    "The automatic save differs from the world, so nothing was replaced. Make sure that the server is closed.",
    "Zapis automatyczny różni się od świata, więc nic nie zostało zastąpione. Upewnij się, że serwer jest zamknięty.",
  ],
  STAMP_IN_USE: ["Two operations began in the same second. Try again.", "Dwie operacje zaczęły się w tej samej sekundzie. "
    + "Spróbuj ponownie."],
  NO_SPACE: [
    "There is not enough disk space. Free up space on the drive and try again.",
    "Na dysku jest za mało miejsca. Zwolnij miejsce i spróbuj ponownie.",
  ],
  SWAP_FAILED: [
    "The worlds could not be swapped, and every step was undone. Close programs that use the folder and try again.",
    "Nie udało się zamienić światów i każdy krok został cofnięty. Zamknij programy używające folderu i spróbuj ponownie.",
  ],
  SWAP_UNDO_FAILED: [
    "The worlds could not be swapped, and the way back also stopped. Go back to the previous world.",
    "Nie udało się zamienić światów, a cofanie też się zatrzymało. Wróć do poprzedniego świata.",
  ],

  PATH_TAKEN: [
    "The world was used after the interruption. First go back to the previous world, then restore the save again.",
    "Świat był używany po przerwaniu. Najpierw wróć do poprzedniego świata, a potem przywróć zapis ponownie.",
  ],
  CONTENT_CHANGED: [
    "The files changed after the interruption. First go back to the previous world, then restore the save again.",
    "Pliki zmieniły się po przerwaniu. Najpierw wróć do poprzedniego świata, a potem przywróć zapis ponownie.",
  ],
  RECOVERY_FAILED: [
    "A file could not be moved. Close programs that use the world and choose the same button again.",
    "Nie udało się przenieść pliku. Zamknij programy używające świata i wybierz ten sam przycisk ponownie.",
  ],
  RECOVERY_UNAVAILABLE: [
    "This way is not possible any more. Go back to the previous world.",
    "Ta droga nie jest już możliwa. Wróć do poprzedniego świata.",
  ],
  NOTHING_TO_RECOVER: ["There is no interrupted operation.", "Nie ma przerwanej operacji."],
  OPERATION_UNREADABLE: [
    "The notes of an interrupted operation cannot be read, so World Saves changes nothing. The details name the folders "
      + "with both worlds.",
    "Nie można odczytać zapisków przerwanej operacji, więc World Saves niczego nie zmienia. Szczegóły podają foldery z "
      + "obydwoma światami.",
  ],
  OPERATION_DAMAGED: [
    "Part of the previous world is not where the interrupted operation left it. Put it back and try again.",
    "Część poprzedniego świata nie leży tam, gdzie zostawiła ją przerwana operacja. Przywróć ją na miejsce i spróbuj "
      + "ponownie.",
  ],

  DIFFERENT_DRIVE: [
    "The world and the _backup folder are on different drives. They must be on the same one.",
    "Świat i folder _backup są na różnych dyskach. Muszą być na tym samym.",
  ],
  AMBIGUOUS_WORLD: [
    "It is not certain which folder holds the world. Check the EVEJS settings named in the details.",
    "Nie ma pewności, który folder zawiera świat. Sprawdź ustawienia EVEJS podane w szczegółach.",
  ],
  LEGACY_STORE: [
    "The world is still in the place of an older EveJS. Run StartServer.bat once to move it.",
    "Świat leży jeszcze w miejscu ze starszego EveJS. Uruchom raz StartServer.bat, aby go przenieść.",
  ],
  LINK_IN_WORLD: [
    "The world contains a link to another place. Replace it with a real folder or file; the details name it.",
    "Świat zawiera dowiązanie do innego miejsca. Zastąp je prawdziwym folderem lub plikiem; nazwa jest w szczegółach.",
  ],
  MARKET_CONFIG_UNREADABLE: [
    "The settings of the market server cannot be read, so the place of its database is unknown. Correct the file named in "
      + "the details.",
    "Nie można odczytać ustawień serwera rynku, więc nie wiadomo, gdzie jest jego baza. Popraw plik podany w "
      + "szczegółach.",
  ],

  UNFINISHED_WORLD: [
    "The current world is the rest of an interrupted operation. It is saved as it is.",
    "Obecny świat to pozostałość przerwanej operacji. Zostanie zapisany taki, jaki jest.",
  ],
  LEFTOVERS_SKIPPED: [
    "Old temporary files are left out of the save and removed after a finished restore.",
    "Stare pliki tymczasowe nie wchodzą do zapisu i znikną po udanym przywróceniu.",
  ],
  SAVE_INTERRUPTED: [
    "This save holds a world from an interrupted operation. It may not work.",
    "Ten zapis zawiera świat z przerwanej operacji. Może nie działać.",
  ],
  HOST_DISK_UNKNOWN: [
    "The drive of Docker Desktop was not found. Check its free space yourself.",
    "Nie znaleziono dysku Docker Desktop. Sprawdź na nim wolne miejsce samodzielnie.",
  ],
  OLD_FILES_LEFT: [
    "Some old files could not be removed. They do no harm; the next restore removes them.",
    "Nie udało się usunąć części starych plików. Nie szkodzą; usunie je następne przywrócenie.",
  ],
  LABELS_SET_ASIDE: [
    "The list of descriptions was damaged. It was set aside and a new one was started.",
    "Lista opisów była uszkodzona. Została odłożona i powstała nowa.",
  ],
  LABEL_NOT_SAVED: [
    "The description could not be written. Check the drive with the _backup folder, then edit the description again.",
    "Nie udało się zapisać opisu. Sprawdź dysk z folderem _backup i zmień opis ponownie.",
  ],
  DOCKER_SERVER_RUNNING: [
    "The Docker server is running. It has its own world, so it does not matter here.",
    "Serwer w Dockerze działa. Ma własny świat, więc nie ma to tu znaczenia.",
  ],
  NEW_WORLD_DELETED: [
    "There was no room to keep a copy of the unfinished new world, so it was deleted.",
    "Nie było miejsca na kopię niedokończonego nowego świata, więc został usunięty.",
  ],
  MARKET_DATA_MISSING: [
    "Another program used the market during the swap and removed its last changes. The newest market orders of the "
      + "previous world may be missing.",
    "Inny program użył rynku podczas zamiany i usunął jego ostatnie zmiany. W poprzednim świecie może brakować "
      + "najnowszych zleceń rynkowych.",
  ],
};

const TEXTS = {
  en: Object.fromEntries(Object.entries(PAIRS).map(([key, [text]]) => [key, text])),
  pl: Object.fromEntries(Object.entries(PAIRS).map(([key, [, text]]) => [key, text])),
};

function translate(language, key, values = {}) {
  const texts = TEXTS[language] || TEXTS.en;
  return (Object.hasOwn(texts, key) ? texts[key] : key)
    .replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(values, name) ? String(values[name]) : whole));
}

/** The text of a refusal or a warning; a code without its own text gets the general one. */
function codeText(language, code) {
  return translate(language, Object.hasOwn(TEXTS.en, code || "") ? code : "GENERAL");
}

if (typeof module !== "undefined") module.exports = { TEXTS, translate, codeText };
