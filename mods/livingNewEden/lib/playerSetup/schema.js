"use strict";

const WELCOME_TABLE = "lne_player_welcome";
const WELCOME_SETUP_VERSION = 1;
const CLIENT_DATA_NOTICE_TABLE = "lne_client_data_notice";

function upPlayerWelcome(db) {
  db.exec(`
    CREATE TABLE ${WELCOME_TABLE} (
      character_id    INTEGER PRIMARY KEY CHECK (character_id > 0),
      sent_at         INTEGER NOT NULL CHECK (sent_at >= 0),
      setup_version   INTEGER NOT NULL CHECK (setup_version >= 1)
    ) STRICT;
  `);
}

function upClientDataNotice(db) {
  db.exec(`
    CREATE TABLE ${CLIENT_DATA_NOTICE_TABLE} (
      character_id  INTEGER PRIMARY KEY CHECK (character_id > 0),
      code          TEXT NOT NULL CHECK (length(code) BETWEEN 4 AND 16),
      sent_at       INTEGER NOT NULL CHECK (sent_at >= 0)
    ) STRICT;
  `);
}

module.exports = { WELCOME_TABLE, WELCOME_SETUP_VERSION, CLIENT_DATA_NOTICE_TABLE, upPlayerWelcome,
  upClientDataNotice };
