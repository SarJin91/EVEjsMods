"use strict";

const TEXTS = Object.freeze({
  en: {
    intro: "Scroll to zoom, drag to move, point at a system for details.", maps: "Galaxy", colorsTitle: "Colors",
    layersTitle: "Show", factsTitle: "Numbers", factionsTitle: "Factions and capitals", zonesTitle: "Zones from the center",
    colors: { faction: "Factions", security: "Security", zone: "Zones" },
    layers: { sky: "Nebula", land: "Borders", lanes: "Stargates", names: "Names" },
    zones: { coreNull: "Core null", innerLow: "Inner low-sec", high: "High-sec", outerLow: "Outer low-sec",
      outerNull: "Outer null" },
    armsShort: "arms", seed: "Seed", arms: "Arms", systems: "Systems", links: "Connections", lane: "Usual distance",
    width: "Width", rim: "Jumps from center to rim", withStations: "Systems with stations", max: "max", lightYears: "ly",
    faction: "Faction", zone: "Zone", toCapital: "Jumps to the capital", toCenter: "Jumps to the center",
    gates: "Stargates", stations: "Stations", region: "Real region",
  },
  pl: {
    intro: "Kółko myszy przybliża, przeciąganie przesuwa, wskazanie systemu pokazuje dane.", maps: "Galaktyka",
    colorsTitle: "Kolory", layersTitle: "Pokaż", factsTitle: "Liczby", factionsTitle: "Frakcje i stolice",
    zonesTitle: "Strefy od środka",
    colors: { faction: "Frakcje", security: "Security", zone: "Strefy" },
    layers: { sky: "Mgławica", land: "Granice", lanes: "Bramy", names: "Nazwy" },
    zones: { coreNull: "Null w rdzeniu", innerLow: "Wewnętrzny low", high: "High-sec", outerLow: "Zewnętrzny low",
      outerNull: "Null na obrzeżach" },
    armsShort: "ram.", seed: "Ziarno", arms: "Ramiona", systems: "Systemy", links: "Połączenia", lane: "Typowa odległość",
    width: "Szerokość", rim: "Skoki ze środka na brzeg", withStations: "Systemy ze stacjami", max: "maks.",
    lightYears: "ly", faction: "Frakcja", zone: "Strefa", toCapital: "Skoki do stolicy", toCenter: "Skoki do środka",
    gates: "Bramy", stations: "Stacje", region: "Prawdziwy region",
  },
});

module.exports = { TEXTS };
