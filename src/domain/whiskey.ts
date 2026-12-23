import type { components } from "../generated/api.v0.d.ts";

export type Whiskey = components["schemas"]["Whiskey"];
export type NewWhiskey = components["schemas"]["NewWhiskey"];
export type WhiskeyChanges = components["schemas"]["WhiskeyChanges"];

/** What staff say about a whiskey: everything but its id and when it was recorded and changed. */
export type Details = Pick<Whiskey, "name" | "distillery" | "country" | "type" | "age" | "abv">;

/**
 * Names are unique ignoring case and surrounding spaces; this is the form they
 * are compared in, and a whiskey's place in name order. Upper- then
 * lower-casing folds case fully, so "Straße" and "STRASSE" match.
 */
export function nameKey(name: string): string {
  return name.trim().toUpperCase().toLowerCase();
}

/** The details of a new whiskey as they are recorded: text without surrounding spaces, no age statement as null. */
export function detailsOf(whiskey: NewWhiskey): Details {
  return {
    name: whiskey.name.trim(),
    distillery: whiskey.distillery.trim(),
    country: whiskey.country.trim(),
    type: whiskey.type,
    age: whiskey.age ?? null,
    abv: whiskey.abv,
  };
}

/** A whiskey's details with the changes applied. A detail that is left out stays; an age of null takes the age statement off. */
export function changed(current: Details, changes: WhiskeyChanges): Details {
  return {
    name: changes.name?.trim() ?? current.name,
    distillery: changes.distillery?.trim() ?? current.distillery,
    country: changes.country?.trim() ?? current.country,
    type: changes.type ?? current.type,
    age: changes.age === undefined ? current.age : changes.age,
    abv: changes.abv ?? current.abv,
  };
}
