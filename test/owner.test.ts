// Whose a stack is (scripts/owner.ts): where its `repo` comes from, and that
// nothing runs or deploys until the owner has said the domain and the team.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { environment, ownerVars, repositoryUrl, values } from "../scripts/owner.ts";

test("the repo is the remote as a person would open it", () => {
  expect(repositoryUrl("https://github.com/acme/beer-api.git\n")).toBe("https://github.com/acme/beer-api");
  expect(repositoryUrl("git@github.com:acme/beer-api.git")).toBe("https://github.com/acme/beer-api");
  expect(repositoryUrl("ssh://git@gitlab.example.com:2222/acme/beer-api.git")).toBe("https://gitlab.example.com/acme/beer-api");
  expect(repositoryUrl("https://git.example.com:8443/acme/beer-api")).toBe("https://git.example.com:8443/acme/beer-api");
  // Never the credentials a remote was cloned with.
  expect(repositoryUrl("https://someone:token@github.com/acme/beer-api")).toBe("https://github.com/acme/beer-api");
  // Nowhere a person could open.
  expect(repositoryUrl("not a remote")).toBeUndefined();
  expect(repositoryUrl("file:///srv/git/beer-api.git")).toBeUndefined();
  expect(repositoryUrl("/srv/git/beer-api.git")).toBeUndefined();
});

const file = (owner: Record<string, string>) => {
  const path = join(mkdtempSync(join(tmpdir(), "owner-test-")), "owner.json");
  writeFileSync(path, JSON.stringify(owner));
  return path;
};

test("the owner's values are read from the committed file, and a missing one is empty, never a placeholder", () => {
  expect(values(file({ domain: " brewing ", team: "" }))).toEqual({ domain: "brewing", team: "" });
  expect(values(join(tmpdir(), "no-such-owner.json"))).toEqual({ domain: "", team: "" });
});

test("a stack says whose it is, where it is built from, and the stage its name ends with", () => {
  const owned = file({ domain: "brewing", team: "catalogue" });
  expect(ownerVars("beers-prod", "https://github.com/acme/beers", owned)).toEqual({ OWNER_DOMAIN: "brewing", OWNER_TEAM: "catalogue", REPO: "https://github.com/acme/beers", ENVIRONMENT: "prod" });
  expect(ownerVars("beers", "https://github.com/acme/beers", owned)).not.toHaveProperty("ENVIRONMENT");
  expect(environment("beers-production")).toBeUndefined();
});

test("nothing is written for a stack whose owner has not been said", () => {
  expect(() => ownerVars("beers", "https://github.com/acme/beers", file({ domain: "brewing", team: "" }))).toThrow(/does not say the stack's team/);
  expect(() => ownerVars("beers", "https://github.com/acme/beers", file({}))).toThrow(/domain or team/);
});
