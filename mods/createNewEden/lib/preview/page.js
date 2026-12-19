/* global createDensity, GALAXIES, SYSTEMS, FACTION_NAMES, TEXT */
(() => {
  "use strict";

  const SKY_SIZE = 1100;
  const REACH = 1.12;
  const THUMBNAIL_SIZE = 104;
  const LAND_SIZE = 420;
  const LAND_REACH = 0.05;
  const STAR_TRIES = 90000;
  const CLOUD_TRIES = 1800;
  const MAX_ZOOM = 14;
  const NAMES_FROM_ZOOM = 3.2;
  const CORE_COLOR = [255, 206, 142];
  const ARM_COLOR = [92, 132, 235];
  const RIDGE_COLOR = [196, 214, 255];
  const CLOUD_COLOR = [236, 92, 150];
  const FACTION_COLORS = ["#ff5d73", "#58a6ff", "#e8703a", "#f4c95d", "#45d19f", "#f08c3c", "#b07cff", "#e0409a", "#9bd44a",
    "#5fd6e8"];
  const ZONE_COLORS = { coreNull: "#e0455e", innerLow: "#f0a03c", high: "#4ec98f", outerLow: "#e6d05a", outerNull: "#a05ad8" };
  const SECURITY_COLORS = [[0.95, "#2c75e1"], [0.85, "#399aeb"], [0.75, "#4ecef8"], [0.65, "#60dba3"], [0.55, "#71e554"],
    [0.45, "#f3fd82"], [0.35, "#dc6c06"], [0.25, "#ce440f"], [0.15, "#bc1117"], [0.0001, "#722020"], [-9, "#8d3264"]];
  const NAME_FONT = "600 13px system-ui, sans-serif";
  const SMALL_FONT = "11px system-ui, sans-serif";

  const byId = (id) => document.getElementById(id);
  const canvas = byId("map");
  const context = canvas.getContext("2d");
  const options = new URLSearchParams(location.hash.slice(1));
  const state = { galaxy: GALAXIES[Number(options.get("map")) || 0] || null, colors: options.get("colors") || "faction",
    hover: null, layers: { sky: true, land: true, lanes: true, names: true } };
  const view = { x: 0, y: 0, zoom: Number(options.get("zoom")) || 1 };
  const prepared = new WeakMap();

  function make(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function randomFrom(seed) {
    let value = seed >>> 0;
    return () => {
      value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
      return value / 4294967296;
    };
  }

  function bitmap(size) {
    const target = make("canvas");
    target.width = size;
    target.height = size;
    return { target, paint: target.getContext("2d") };
  }

  function paintGlow(paint, density, size, unit) {
    const image = paint.createImageData(size, size);
    for (let row = 0; row < size; row += 1) {
      for (let column = 0; column < size; column += 1) {
        const x = column * unit - REACH;
        const y = REACH - row * unit;
        const { core, arm, offset } = density.at(x, y);
        const ridge = Math.min(1, arm * arm * 1.6);
        const dust = 1 - 0.55 * Math.exp(-(((offset + 0.1) / 0.035) ** 2)) * Math.min(1, arm * 2);
        const halo = 0.16 * Math.exp(-(x * x + y * y) * 2.6);
        const bright = Math.min(1, core ** 0.75 * 0.62);
        const at = (row * size + column) * 4;
        for (let channel = 0; channel < 3; channel += 1) {
          image.data[at + channel] = (CORE_COLOR[channel] * bright + ARM_COLOR[channel] * (arm * 0.75 + halo)
            + RIDGE_COLOR[channel] * ridge * 0.32) * dust;
        }
        image.data[at + 3] = 255 * Math.min(1, 6 * (REACH - Math.hypot(x, y)));
      }
    }
    paint.putImageData(image, 0, 0);
  }

  function paintStars(paint, density, random, unit) {
    for (let star = 0; star < STAR_TRIES; star += 1) {
      const x = (random() * 2 - 1) * REACH;
      const y = (random() * 2 - 1) * REACH;
      const { core, total } = density.at(x, y);
      if (random() > 0.01 + total * 0.7) continue;
      const color = core * 2 > total ? CORE_COLOR : RIDGE_COLOR;
      paint.fillStyle = `rgba(${color},${0.12 + random() ** 3 * 0.6})`;
      const dot = 0.6 + random() ** 4 * 1.3;
      paint.fillRect((x + REACH) / unit, (REACH - y) / unit, dot, dot);
    }
  }

  function paintClouds(paint, density, random, unit) {
    for (let cloud = 0; cloud < CLOUD_TRIES; cloud += 1) {
      const x = random() * 2 - 1;
      const y = random() * 2 - 1;
      const { arm, core, offset } = density.at(x, y);
      if (core > 0.2 || Math.abs(offset) > 0.1 || random() > arm) continue;
      const reach = 4 + random() * 11;
      const cx = (x + REACH) / unit;
      const cy = (REACH - y) / unit;
      const glow = paint.createRadialGradient(cx, cy, 0, cx, cy, reach);
      glow.addColorStop(0, `rgba(${CLOUD_COLOR},${0.1 + random() * 0.16})`);
      glow.addColorStop(1, `rgba(${CLOUD_COLOR},0)`);
      paint.fillStyle = glow;
      paint.fillRect(cx - reach, cy - reach, reach * 2, reach * 2);
    }
  }

  function paintSky(shape) {
    const density = createDensity(shape);
    const random = randomFrom(shape.noiseSeed);
    const unit = (2 * REACH) / SKY_SIZE;
    const { target, paint } = bitmap(SKY_SIZE);
    paintGlow(paint, density, SKY_SIZE, unit);
    paint.globalCompositeOperation = "lighter";
    paintStars(paint, density, random, unit);
    paintClouds(paint, density, random, unit);
    return target;
  }

  function influenceOf(systems, factionCount, unit) {
    const size = LAND_SIZE;
    const fields = Array.from({ length: factionCount }, () => new Float32Array(size * size));
    const reach = Math.ceil((LAND_REACH * 2.6) / unit);
    for (const system of systems) {
      const column = Math.round((system.x + REACH) / unit);
      const row = Math.round((REACH - system.y) / unit);
      const field = fields[system.faction];
      for (let r = Math.max(0, row - reach); r <= Math.min(size - 1, row + reach); r += 1) {
        for (let c = Math.max(0, column - reach); c <= Math.min(size - 1, column + reach); c += 1) {
          const distance = Math.hypot(c * unit - REACH - system.x, REACH - r * unit - system.y) / LAND_REACH;
          field[r * size + c] += Math.exp(-distance * distance);
        }
      }
    }
    return fields;
  }

  function paintLand(systems, factionCount) {
    const size = LAND_SIZE;
    const fields = influenceOf(systems, factionCount, (2 * REACH) / size);
    const { target, paint } = bitmap(size);
    const image = paint.createImageData(size, size);
    for (let at = 0; at < size * size; at += 1) {
      const order = fields.map((field, faction) => ({ faction, power: field[at] })).sort((a, b) => b.power - a.power);
      const [first, second] = order;
      const presence = Math.min(1, first.power / 0.9);
      const line = second.power > 0.12 ? Math.max(0, 1 - ((first.power - second.power) / (first.power * 0.16))) : 0;
      const color = FACTION_COLORS[first.faction % FACTION_COLORS.length];
      for (let channel = 0; channel < 3; channel += 1) {
        const own = parseInt(color.slice(1 + channel * 2, 3 + channel * 2), 16);
        image.data[at * 4 + channel] = own + (255 - own) * line * 0.35;
      }
      image.data[at * 4 + 3] = 255 * presence * presence * (0.2 + 0.42 * line);
    }
    paint.putImageData(image, 0, 0);
    return target;
  }

  function prepare(galaxy) {
    if (prepared.has(galaxy)) return prepared.get(galaxy);
    const { radius } = galaxy.shape;
    const factionIndex = new Map(galaxy.factions.map((faction, position) => [faction.factionId, position]));
    const systems = galaxy.systems.map((system) => {
      const [name, region, stations] = SYSTEMS[system.id];
      return { ...system, name, region, stations, x: system.x / radius, y: system.z / radius,
        faction: factionIndex.get(system.factionId), degree: 0 };
    });
    const systemOf = new Map(systems.map((system) => [system.id, system]));
    const links = galaxy.links.map((link) => [systemOf.get(link.a), systemOf.get(link.b)]);
    for (const pair of links) for (const system of pair) system.degree += 1;
    const ready = { galaxy, systems, links, systemOf, sky: paintSky(galaxy.shape), land: paintLand(systems, galaxy.factions.length),
      pochven: galaxy.pochven.map((system) => ({ x: system.x / radius, y: system.z / radius })),
      zarzakh: galaxy.zarzakh ? { x: galaxy.zarzakh.x / radius, y: galaxy.zarzakh.z / radius,
        links: galaxy.zarzakh.links.map((link) => systemOf.get(link.system)).filter(Boolean) } : null };
    prepared.set(galaxy, ready);
    return ready;
  }

  function colorOf(system) {
    if (state.colors === "zone") return ZONE_COLORS[system.zone];
    if (state.colors === "security") return SECURITY_COLORS.find(([from]) => system.security >= from)[1];
    return FACTION_COLORS[system.faction % FACTION_COLORS.length];
  }

  function scale() {
    return (Math.min(canvas.clientWidth, canvas.clientHeight) / 2.1) * view.zoom;
  }

  function toScreen(point) {
    return [canvas.clientWidth / 2 + (point.x - view.x) * scale(), canvas.clientHeight / 2 - (point.y - view.y) * scale()];
  }

  function drawLayer(image) {
    const [left, top] = toScreen({ x: -REACH, y: REACH });
    context.drawImage(image, left, top, 2 * REACH * scale(), 2 * REACH * scale());
  }

  function drawLinks(links) {
    const grow = Math.min(2.2, Math.sqrt(view.zoom));
    for (const border of [false, true]) {
      context.beginPath();
      for (const [from, to] of links) {
        if ((from.factionId !== to.factionId) !== border) continue;
        context.moveTo(...toScreen(from));
        context.lineTo(...toScreen(to));
      }
      context.lineWidth = (border ? 1.5 : 0.9) * grow;
      context.strokeStyle = border ? "rgba(255,255,255,.85)" : "rgba(176,200,240,.5)";
      context.stroke();
    }
  }

  function circle(x, y, radius, fill, stroke, width) {
    context.beginPath();
    context.arc(x, y, radius, 0, 2 * Math.PI);
    if (fill) {
      context.fillStyle = fill;
      context.fill();
    }
    if (stroke) {
      context.strokeStyle = stroke;
      context.lineWidth = width;
      context.stroke();
    }
  }

  function drawSystem(system, grow) {
    const [x, y] = toScreen(system);
    const size = (system.capital ? 5.2 : 1.5 + system.strength * 1.7) * grow;
    const color = colorOf(system);
    context.globalAlpha = 0.2;
    circle(x, y, size * 2.3, color);
    context.globalAlpha = 1;
    circle(x, y, size, color);
    if (system.capital) circle(x, y, size + 3.2, null, "#fff", 1.8);
  }

  function drawText(text, x, y, font, color) {
    context.font = font;
    context.lineWidth = 3.5;
    context.strokeStyle = "rgba(3,5,12,.85)";
    context.strokeText(text, x, y);
    context.fillStyle = color;
    context.fillText(text, x, y);
  }

  function drawPochven(points, grow) {
    if (points.length === 0) return;
    const middle = { x: 0, y: 0 };
    context.fillStyle = "#ff4d5e";
    for (const point of points) {
      const [x, y] = toScreen(point);
      context.fillRect(x - 1.5 * grow, y - 1.5 * grow, 3 * grow, 3 * grow);
      middle.x += point.x / points.length;
      middle.y += point.y / points.length;
    }
    const [x, y] = toScreen(middle);
    context.textAlign = "center";
    drawText("Pochven", x, y + 4, NAME_FONT, "#ff9aa4");
    context.textAlign = "left";
  }

  function drawZarzakh(zarzakh, grow) {
    if (!zarzakh) return;
    const [x, y] = toScreen(zarzakh);
    context.beginPath();
    for (const system of zarzakh.links) {
      context.moveTo(x, y);
      context.lineTo(...toScreen(system));
    }
    context.setLineDash([6, 5]);
    context.lineWidth = 1.2 * grow;
    context.strokeStyle = "rgba(255,190,120,.75)";
    context.stroke();
    context.setLineDash([]);
    circle(x, y, 3.5 * grow, "#ffb070");
    context.textAlign = "center";
    drawText("Zarzakh", x, y - 8 * grow, NAME_FONT, "#ffd0a0");
    context.textAlign = "left";
  }

  function drawNames(systems) {
    for (const system of systems) {
      const [x, y] = toScreen(system);
      if (system.capital) {
        drawText(FACTION_NAMES[system.factionId], x + 12, y - 3, NAME_FONT, "#fff");
        drawText(system.name, x + 12, y + 11, SMALL_FONT, "#c5d0e6");
      } else if (view.zoom >= NAMES_FROM_ZOOM) drawText(system.name, x + 7, y + 4, SMALL_FONT, "#c5d0e6");
    }
  }

  function draw() {
    if (!state.galaxy) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = canvas.clientWidth * ratio;
    canvas.height = canvas.clientHeight * ratio;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = "#03050c";
    context.fillRect(0, 0, canvas.clientWidth, canvas.clientHeight);
    const { systems, links, pochven, zarzakh, sky, land } = prepare(state.galaxy);
    const grow = Math.min(2.4, view.zoom ** 0.6);
    context.globalCompositeOperation = "lighter";
    if (state.layers.sky) drawLayer(sky);
    context.globalCompositeOperation = "source-over";
    if (state.layers.land) drawLayer(land);
    if (state.layers.lanes) drawLinks(links);
    for (const system of systems) drawSystem(system, grow);
    drawPochven(pochven, grow);
    drawZarzakh(zarzakh, grow);
    if (state.layers.names) drawNames(systems);
    if (state.hover) circle(...toScreen(state.hover), 9, null, "#fff", 1.5);
  }

  function systemAt(event) {
    if (!state.galaxy) return null;
    const bounds = canvas.getBoundingClientRect();
    let best = null;
    for (const system of prepare(state.galaxy).systems) {
      const [x, y] = toScreen(system);
      const distance = Math.hypot(x - (event.clientX - bounds.left), y - (event.clientY - bounds.top));
      if (distance < 14 && (!best || distance < best.distance)) best = { system, distance };
    }
    return best && best.system;
  }

  function showTip(event) {
    const system = systemAt(event);
    const tip = byId("tip");
    tip.hidden = !system;
    if (system) {
      const rows = [[TEXT.faction, FACTION_NAMES[system.factionId]], [TEXT.zone, TEXT.zones[system.zone]],
        [TEXT.toCapital, system.distCapital], [TEXT.toCenter, system.distCenter], [TEXT.gates, system.degree],
        [TEXT.stations, system.stations], [TEXT.region, system.region]];
      tip.replaceChildren(make("strong", "", `${system.name}  ${system.security.toFixed(1)}`),
        ...rows.map(([name, value]) => make("div", "", `${name}: ${value}`)));
      tip.style.left = `${Math.min(event.clientX + 16, innerWidth - 270)}px`;
      tip.style.top = `${Math.min(event.clientY + 16, innerHeight - 190)}px`;
    }
    if (system === state.hover) return;
    state.hover = system;
    draw();
  }

  function button(text, active, onClick) {
    const element = make("button", active ? "on" : "", text);
    element.type = "button";
    element.setAttribute("aria-pressed", String(active));
    element.addEventListener("click", () => {
      onClick();
      refresh();
    });
    return element;
  }

  function fillRow(row, color, name, note) {
    const swatch = make("i");
    swatch.style.background = color;
    row.append(swatch, make("span", "", name), make("small", "", note));
    return row;
  }

  function refresh() {
    const { galaxy, systemOf } = prepare(state.galaxy);
    const { metrics, params } = galaxy;
    byId("maps").replaceChildren(...GALAXIES.map((item) => button(item.title, item === state.galaxy, () => {
      Object.assign(view, { x: 0, y: 0, zoom: 1 });
      Object.assign(state, { galaxy: item, hover: null });
    })));
    byId("colors").replaceChildren(...Object.keys(TEXT.colors)
      .map((key) => button(TEXT.colors[key], state.colors === key, () => { state.colors = key; })));
    byId("layers").replaceChildren(...Object.keys(state.layers)
      .map((key) => button(TEXT.layers[key], state.layers[key], () => { state.layers[key] = !state.layers[key]; })));
    byId("factions").replaceChildren(...galaxy.factions.map((faction, position) => {
      const capital = systemOf.get(faction.capitalId);
      return fillRow(button("", false, () => Object.assign(view, { x: capital.x, y: capital.y, zoom: 4 })),
        FACTION_COLORS[position % FACTION_COLORS.length], FACTION_NAMES[faction.factionId],
        `${capital.name} · ${metrics.factions[faction.factionId]}`);
    }));
    byId("zones").replaceChildren(...Object.entries(ZONE_COLORS)
      .map(([zone, color]) => fillRow(make("div"), color, TEXT.zones[zone], metrics.zones[zone])));
    const facts = [[TEXT.seed, galaxy.seed], [TEXT.arms, params.arms], [TEXT.systems, metrics.systems],
      [TEXT.links, metrics.links], [TEXT.lane, `${params.laneLightYears} ${TEXT.lightYears}`],
      [TEXT.width, `${galaxy.widthLightYears} ${TEXT.lightYears}`],
      [TEXT.rim, `${metrics.jumpsToRim.median} (${TEXT.max} ${metrics.jumpsToRim.max})`],
      [TEXT.withStations, metrics.stationSystems]];
    byId("facts").replaceChildren(...facts.flatMap(([name, value]) => [make("dt", "", name), make("dd", "", value)]));
    draw();
  }

  function zoomAt(event) {
    event.preventDefault();
    const bounds = canvas.getBoundingClientRect();
    const dx = event.clientX - bounds.left - canvas.clientWidth / 2;
    const dy = canvas.clientHeight / 2 - (event.clientY - bounds.top);
    const before = scale();
    view.zoom = Math.min(MAX_ZOOM, Math.max(0.7, view.zoom * Math.exp(-event.deltaY * 0.0014)));
    view.x += dx / before - dx / scale();
    view.y += dy / before - dy / scale();
    draw();
  }

  let drag = null;
  canvas.addEventListener("wheel", zoomAt, { passive: false });
  canvas.addEventListener("pointerdown", (event) => {
    drag = { x: event.clientX, y: event.clientY };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointerup", () => { drag = null; });
  canvas.addEventListener("pointermove", (event) => {
    if (!drag) {
      showTip(event);
      return;
    }
    view.x -= (event.clientX - drag.x) / scale();
    view.y += (event.clientY - drag.y) / scale();
    drag = { x: event.clientX, y: event.clientY };
    draw();
  });
  window.addEventListener("resize", draw);
  if (options.has("plain")) document.body.classList.add("plain");
  for (const key of (options.get("hide") || "").split(",").filter(Boolean)) state.layers[key] = false;
  /** For a page that adds and removes galaxies. */
  window.MAP = {
    show(galaxy) {
      Object.assign(view, { x: 0, y: 0, zoom: 1 });
      Object.assign(state, { galaxy, hover: null });
      byId("tip").hidden = true;
      refresh();
    },
    thumbnail(galaxy) {
      const { sky, land } = prepare(galaxy);
      const { target, paint } = bitmap(THUMBNAIL_SIZE);
      paint.fillStyle = "#03050c";
      paint.fillRect(0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);
      for (const layer of [sky, land]) paint.drawImage(layer, 0, 0, THUMBNAIL_SIZE, THUMBNAIL_SIZE);
      return target;
    },
  };
  if (state.galaxy) refresh();
})();
