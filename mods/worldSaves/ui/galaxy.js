/* global codeText */
/* exported createHost */

/** What the wizard of Create New Eden asks of World Saves. The server puts this file and i18n.js into one function. */
function createHost() {
  const TOKEN_KEY = "world-saves-token";
  const CHOICE_KEY = "world-saves-new-world";
  const LANGUAGE_KEY = "world-saves-language";
  const KEEP_ALIVE_MS = 60000;
  const JSON_TYPE = { "Content-Type": "application/json" };
  /** Refusals of World Saves itself. The wizard has its own texts for those of the generator. */
  const OWN_CODES = ["BUSY", "BAD_REQUEST", "WRONG_TOKEN", "FOREIGN_HOST", "FOREIGN_ORIGIN", "TOOL_ERROR",
    "GALAXY_UNAVAILABLE"];
  const LOST = "TOOL_ERROR";

  const readChoice = () => {
    try {
      return JSON.parse(sessionStorage.getItem(CHOICE_KEY)) || {};
    } catch (_err) {
      return {};
    }
  };
  const choice = readChoice();
  const language = (choice.language || sessionStorage.getItem(LANGUAGE_KEY)) === "pl" ? "pl" : "en";

  const request = async (action, body) => {
    const token = sessionStorage.getItem(TOKEN_KEY) || "";
    try {
      const response = await fetch(`/api/${action}`, {
        method: body ? "POST" : "GET", cache: "no-store", headers: { "X-World-Saves-Token": token, ...(body && JSON_TYPE) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return await response.json();
    } catch (err) {
      return { ok: false, reason: LOST, detail: String(err) };
    }
  };

  const goBack = (change) => {
    sessionStorage.setItem(CHOICE_KEY, JSON.stringify({ ...choice, ...change, open: true }));
    location.assign("/");
  };

  /** World Saves ends when no page has asked for a long time, and the proposals end with it. */
  setInterval(() => request("state"), KEEP_ALIVE_MS);

  return {
    language,

    async start() {
      const listed = await request("galaxies", {});
      return { proposals: listed.ok ? listed.proposals : [], chosen: choice.galaxy ? choice.galaxy.id : null };
    },

    async propose(wanted) {
      const result = await request("galaxy", wanted);
      return !result.ok && OWN_CODES.includes(result.reason)
        ? { ...result, message: codeText(language, result.reason) } : result;
    },

    choose(chosen) {
      if (!chosen) {
        goBack({ spiral: false });
        return;
      }
      const { id, galaxy, picture } = chosen;
      const { zones, systems } = galaxy.metrics;
      const count = (...names) => names.reduce((sum, name) => sum + (zones[name] || 0), 0);
      goBack({
        spiral: true,
        galaxy: {
          id, seed: galaxy.seed, arms: galaxy.params.arms, systems, high: count("high"),
          low: count("innerLow", "outerLow"), nullSec: count("coreNull", "outerNull"), picture: picture.toDataURL(),
        },
      });
    },

    leave: () => goBack({}),
  };
}
