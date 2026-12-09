"use strict";

module.exports = ({ test, skip }) => {
  test("fixture case passes", () => {});
  skip("fixture case skipped", "fixture reason");
  test("fixture case fails", () => {
    throw new Error("fixture failure");
  });
};
