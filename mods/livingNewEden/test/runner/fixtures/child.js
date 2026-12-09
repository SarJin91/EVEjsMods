"use strict";

const fs = require("node:fs");
const path = require("node:path");

const data = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "child.json"), "utf8"));
process.stdout.write(`child ${data.value}\n`);
