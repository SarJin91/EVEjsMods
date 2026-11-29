"use strict";

const EVENTS = Object.freeze(["GREET", "HOP", "THREAT", "LEAVE"]);

const PLACEHOLDERS = Object.freeze(["player", "system"]);

const line = (id, text) => Object.freeze({ id, text });

const LINES = Object.freeze({
  GREET: Object.freeze([
    line("mf.greet.1", "o7 {player}, welcome to the belt. Plenty of rock for everyone."),
    line("mf.greet.2", "Evening {player}. We'll be here a while, mind the Orca."),
    line("mf.greet.3", "Hey {player}, if you're mining too, take the far side. We've got this cluster."),
    line("mf.greet.4", "Fleet's on the belt. Keep your guns cold and we're friends."),
    line("mf.greet.5", "o7 capsuleer. Good yield in {system} today, just watch for rats."),
    line("mf.greet.6", "Welcome to the field. Shout if you see anything red on scan."),
  ]),
  HOP: Object.freeze([
    line("mf.hop.1", "Belt's tapped out, moving the fleet. Follow if you like."),
    line("mf.hop.2", "Rocks are getting thin here. Fleet, warp to the next belt."),
    line("mf.hop.3", "Packing up this cluster. {system} has better rocks a few belts down."),
    line("mf.hop.4", "Time to move on. See you at the next belt."),
  ]),
  THREAT: Object.freeze([
    line("mf.threat.1", "Hostiles on the belt! Fleet, align out!"),
    line("mf.threat.2", "We're under fire, everybody out, now!"),
    line("mf.threat.3", "{player}, back off! We're leaving."),
    line("mf.threat.4", "Rats on the barges! Pull out, pull out!"),
  ]),
  LEAVE: Object.freeze([
    line("mf.leave.1", "Holds are full, heading home. Fly safe, o7."),
    line("mf.leave.2", "That's it for today, fleet's going back to station. o7"),
    line("mf.leave.3", "Good haul. We're out of {system}, fly safe."),
    line("mf.leave.4", "Done here. Fly safe out there, capsuleers."),
  ]),
});

const HINTS = Object.freeze({
  GREET: "the commander of an NPC mining fleet greeting a capsuleer who just arrived at the asteroid belt",
  HOP: "the commander of an NPC mining fleet telling the fleet to move to another asteroid belt",
  THREAT: "the commander of an NPC mining fleet under attack ordering the barges to flee",
  LEAVE: "the commander of an NPC mining fleet saying goodbye before the fleet leaves the belt",
});

const STYLE = "contract asteroid miners: calm, practical, blue collar, friendly to capsuleers, short radio talk";

const PROFANITY_CAP = "mild";

module.exports = { EVENTS, PLACEHOLDERS, LINES, HINTS, STYLE, PROFANITY_CAP };
