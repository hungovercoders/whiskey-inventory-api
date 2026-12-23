import { expect, test } from "vitest";
import { changed, detailsOf, nameKey, type Details } from "../src/domain/whiskey.ts";

const lagavulin: Details = { name: "Lagavulin 16", distillery: "Lagavulin", country: "Scotland", type: "single_malt", age: 16, abv: 43 };

test.each([
  ["case", "LAGAVULIN 16"],
  ["surrounding spaces", "  Lagavulin 16\t"],
  ["both", " lagavulin 16 "],
])("names that differ only by %s are the same name", (_what, name) => {
  expect(nameKey(name)).toBe(nameKey("Lagavulin 16"));
});

test("names are folded fully, not only lower-cased", () => {
  expect(nameKey("Straße")).toBe(nameKey("STRASSE"));
});

test("names that differ inside are different names", () => {
  expect(nameKey("Lagavulin 16")).not.toBe(nameKey("Lagavulin  16"));
  expect(nameKey("Lagavulin 16")).not.toBe(nameKey("Lagavulin 8"));
});

test("name keys order names ignoring case", () => {
  const names = ["Redbreast 12", "buffalo trace", "Ardbeg Uigeadail", "Lagavulin 16"];
  expect(names.sort((a, b) => (nameKey(a) < nameKey(b) ? -1 : 1))).toEqual(["Ardbeg Uigeadail", "buffalo trace", "Lagavulin 16", "Redbreast 12"]);
});

test("a new whiskey is recorded without surrounding spaces", () => {
  expect(detailsOf({ ...lagavulin, name: " Lagavulin 16 ", distillery: " Lagavulin", country: "Scotland " })).toEqual(lagavulin);
});

test.each([
  ["left out", {}],
  ["null", { age: null }],
])("a new whiskey whose age is %s has no age statement", (_what, age) => {
  const { age: _age, ...rest } = lagavulin;
  expect(detailsOf({ ...rest, ...age }).age).toBeNull();
});

test("a change leaves the details it does not name alone", () => {
  expect(changed(lagavulin, { abv: 43.5 })).toEqual({ ...lagavulin, abv: 43.5 });
});

test("a change can replace every detail, without surrounding spaces", () => {
  const next: Details = { name: "Lagavulin 8", distillery: "Lagavulin Distillery", country: "United Kingdom", type: "blended_malt", age: 8, abv: 48 };
  expect(changed(lagavulin, { ...next, name: " Lagavulin 8 " })).toEqual(next);
});

test("an age of null takes the age statement off", () => {
  expect(changed(lagavulin, { age: null }).age).toBeNull();
});

test("an abv of 0 is a change, not a detail left out", () => {
  expect(changed(lagavulin, { abv: 0 }).abv).toBe(0);
});
