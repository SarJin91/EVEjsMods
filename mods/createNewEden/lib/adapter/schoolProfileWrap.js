"use strict";

const REQUEST = /[\\/]characterCreationData(\.js)?$/;
const FILE = /[\\/]services[\\/]character[\\/]characterCreationData\.js$/;
const EXPORT_NAME = "resolveCharacterCreationSchoolProfile";

/**
 * A character without a known school gets the headquarters of its corporation as home station, which is outside the
 * galaxy. Such a profile gets the start station instead.
 */
function installSchoolProfileWrap({ hookLoad, startOf, logger }) {
  const refuse = (reason) => logger.log(`create new eden: home station of unknown schools not changed - ${reason}`);
  const hooked = hookLoad({
    name: "schoolProfile",
    request: REQUEST,
    file: FILE,
    run(exportsObject) {
      const original = exportsObject && exportsObject[EXPORT_NAME];
      if (typeof original !== "function") {
        refuse("SHAPE_DRIFT");
        return;
      }
      exportsObject[EXPORT_NAME] = function createNewEdenSchoolProfile() {
        const profile = original.apply(this, arguments);
        const stations = profile && profile.startingStations;
        if (!Array.isArray(stations) || stations.length > 0) return profile;
        const start = startOf();
        return start ? { ...profile, startingStations: [start.stationID] } : profile;
      };
    },
  });
  if (!hooked.ok) refuse(hooked.reason);
}

module.exports = { EXPORT_NAME, installSchoolProfileWrap };
