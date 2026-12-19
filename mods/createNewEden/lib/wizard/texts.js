"use strict";

const TEXTS = Object.freeze({
  en: {
    title: "New world", mapKind: "Map", normal: "Normal New Eden", spiral: "Spiral galaxy",
    intro: "Scroll to zoom, drag to move.", seed: "Seed", again: "Draw again", settings: "Settings",
    more: "More settings", reset: "Restore defaults", plainText: "The map of EVE without changes. There is nothing to set here.",
    history: "Earlier proposals", next: "Choose this map", back: "Go back without a change",
    making: "Creating the galaxy…", armsShort: "arms", perFaction: "per faction", lightYears: "ly",
    reasons: {
      NOT_ENOUGH_SYSTEMS: "There are too few real systems for such a galaxy. Lower the number of systems per faction, the part of "
        + "low-sec or the number of gates.",
      PLACEMENT_FAILED: "The systems do not fit into the arms. Lower their number or make the arms wider.",
      INVALID: "This layout did not pass the check. Draw another one.",
      PARAM_RANGE: "One of the settings is out of its range. Restore the defaults.",
      GENERATOR_FAILED: "The galaxy could not be created. Draw again.",
    },
  },
  pl: {
    title: "Nowy świat", mapKind: "Mapa", normal: "Zwykły New Eden", spiral: "Galaktyka spiralna",
    intro: "Kółko myszy przybliża, przeciąganie przesuwa.", seed: "Ziarno", again: "Losuj od nowa", settings: "Ustawienia",
    more: "Więcej ustawień", reset: "Przywróć domyślne", plainText: "Mapa EVE bez zmian. Nie ma tu nic do ustawienia.",
    history: "Poprzednie propozycje", next: "Wybierz tę mapę", back: "Wróć bez zmian",
    making: "Tworzę galaktykę…", armsShort: "ram.", perFaction: "na frakcję", lightYears: "ly",
    reasons: {
      NOT_ENOUGH_SYSTEMS: "Za mało prawdziwych systemów na taką galaktykę. Zmniejsz liczbę systemów na frakcję, udział low-sec "
        + "albo liczbę bram.",
      PLACEMENT_FAILED: "Systemy nie mieszczą się w ramionach. Zmniejsz ich liczbę albo poszerz ramiona.",
      INVALID: "Ten układ nie przeszedł kontroli. Wylosuj inny.",
      PARAM_RANGE: "Jedno z ustawień jest poza zakresem. Przywróć domyślne.",
      GENERATOR_FAILED: "Nie udało się utworzyć galaktyki. Wylosuj ponownie.",
    },
  },
});

module.exports = { TEXTS };
