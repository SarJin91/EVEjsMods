"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { ACTIONS } = require("./controller");

const HOST = "127.0.0.1";
const TOKEN_HEADER = "x-world-saves-token";
const MAX_BODY_BYTES = 4096;
const UI_DIR = path.join(__dirname, "..", "ui");
const FILES = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/app.css": ["app.css", "text/css; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/i18n.js": ["i18n.js", "text/javascript; charset=utf-8"],
};
/** The wizard of Create New Eden is here, under a key of its own: a browser opens a page without the token header. */
const GALAXY = "/galaxy";
const GALAXY_PAGE = /^\/galaxy\/([^/]+)\/(.*)$/;
const STATE = "/api/state";
const COMMANDS = new Map(ACTIONS.map((action) => [`/api/${action}`, action]));
const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
    + "frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};
const STATUS_OF = { BUSY: 409, BAD_REQUEST: 400, CONFIRMATION_MISSING: 400, NAME_MISMATCH: 400 };

function sameToken(given, token) {
  const a = Buffer.from(String(given || ""));
  const b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Every request passes here first. The browser of the player also runs pages of strangers, and those can send requests
 * to this port.
 * @returns {[number, string]|null} the refusal
 */
function refusalFor(req, { host, token, galaxyKey, galaxyFiles }) {
  const { headers, method, url } = req;
  if (headers.host !== host) return [403, "FOREIGN_HOST"];
  if (headers.origin !== undefined && headers.origin !== `http://${host}`) return [403, "FOREIGN_ORIGIN"];
  if (method !== "GET" && method !== "POST") return [403, "METHOD_REFUSED"];
  if (Object.hasOwn(FILES, url)) return method === "GET" ? null : [405, "METHOD_REFUSED"];
  if (url.startsWith(GALAXY)) {
    const [, key, name] = GALAXY_PAGE.exec(url) || [];
    if (!sameToken(key, galaxyKey)) return [403, "WRONG_TOKEN"];
    if (!Object.hasOwn(galaxyFiles, name)) return [404, "NOT_FOUND"];
    return method === "GET" ? null : [405, "METHOD_REFUSED"];
  }
  if (url !== STATE && !COMMANDS.has(url)) return [404, "NOT_FOUND"];
  if (!sameToken(headers[TOKEN_HEADER], token)) return [403, "WRONG_TOKEN"];
  if (method !== (url === STATE ? "GET" : "POST")) return [405, "METHOD_REFUSED"];
  if (method === "GET") return null;
  if (headers.origin === undefined) return [403, "FOREIGN_ORIGIN"];
  if (headers["content-type"] !== "application/json") return [415, "BAD_REQUEST"];
  return Number(headers["content-length"]) > MAX_BODY_BYTES ? [413, "BAD_REQUEST"] : null;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (_err) {
    return null;
  }
}

const uiFile = (name) => fs.readFileSync(path.join(UI_DIR, name));

/** The page of the wizard calls the object HOST, which belongs to this program. */
const hostScript = () => `const HOST = (() => {\n${uiFile("i18n.js")}\n${uiFile("galaxy.js")}\nreturn createHost();\n})();\n`;

/**
 * The page and its requests, only for this computer.
 * @param {{controller:object, galaxyPage?:Object<string, {type:string, content:string}>|null}} options galaxyPage: the
 *   files of the wizard
 * @returns {Promise<{url:string, origin:string, close:()=>Promise<void>}>} the token is in the part of url after #
 */
function startServer({ controller, galaxyPage = null, onRequest = () => {}, port = 0 }) {
  const token = crypto.randomBytes(32).toString("base64url");
  const galaxyKey = crypto.randomBytes(32).toString("base64url");
  const galaxyFiles = galaxyPage ? { ...galaxyPage, "host.js": { type: FILES["/app.js"][1], content: hostScript() } } : {};
  const files = Object.fromEntries(Object.entries(FILES)
    .map(([url, [name, type]]) => [url, { type, content: uiFile(name) }])
    .concat(Object.entries(galaxyFiles).map(([name, file]) => [`${GALAXY}/${galaxyKey}/${name}`, file])));
  let host = null;

  const send = (res, status, type, content) => {
    res.writeHead(status, { ...HEADERS, "Content-Type": type });
    res.end(content);
  };
  const reply = (res, status, value) => send(res, status, "application/json; charset=utf-8", JSON.stringify(value));

  const answer = async (req, res) => {
    const refusal = refusalFor(req, { host, token, galaxyKey, galaxyFiles });
    if (refusal) {
      res.shouldKeepAlive = false;
      reply(res, refusal[0], { ok: false, reason: refusal[1], detail: null });
      return;
    }
    const file = files[req.url];
    if (file) {
      send(res, 200, file.type, file.content);
      return;
    }
    onRequest();
    if (req.url === STATE) {
      reply(res, 200, { ...controller.state(), ...(galaxyPage ? { galaxyPage: `${GALAXY}/${galaxyKey}/` } : {}) });
      return;
    }
    const result = await controller.handle(COMMANDS.get(req.url), await readBody(req));
    reply(res, result.ok ? 200 : STATUS_OF[result.reason] || 200, result);
  };

  const server = http.createServer((req, res) => {
    answer(req, res).catch((err) => {
      if (res.headersSent) res.destroy();
      else reply(res, 500, { ok: false, reason: "TOOL_ERROR", detail: String((err && err.stack) || err) });
    });
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => {
      host = `${HOST}:${server.address().port}`;
      resolve({
        origin: `http://${host}`, url: `http://${host}/#t=${token}`,
        close: () => new Promise((closed) => {
          server.close(() => closed());
          server.closeAllConnections();
        }),
      });
    });
  });
}

module.exports = { startServer };
