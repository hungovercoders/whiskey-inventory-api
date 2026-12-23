// Whose a stack is. Cloudflare has no tags to put on a Worker and what it is
// bound to, so a stack says who owns it where a person looks: as vars of the
// Worker, on its settings page, and on every line it logs (src/lib/log.ts).
//   domain, team  the owner's to say, once, in owner.json
//   repo          this repository's URL, from its git remote. Never typed
//   environment   from a stack name ending -dev, -test, -staging or -prod
//   node scripts/owner.ts repo    - the repository's URL
//   node scripts/owner.ts show    - what a stack would carry (NAME=<stack name>), and what is not yet set
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const VALUES = "owner.json";

class Problem extends Error {}
const stop = (message: string): never => {
  throw new Problem(message);
};

/** A git remote as the URL a person opens: no credentials, no .git, https for an ssh remote. Undefined when it is not somewhere a person could open. */
export function repositoryUrl(remote: string): string | undefined {
  const given = remote.trim().replace(/\.git$/, "");
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/.exec(given);
  if (scp && !given.includes("://")) return `https://${scp[1]}/${scp[2]}`;
  try {
    const url = new URL(given);
    if (!url.hostname || !["http:", "https:", "ssh:", "git:"].includes(url.protocol)) return undefined;
    // An ssh or git port is not where the web page is.
    const host = url.protocol === "http:" || url.protocol === "https:" ? url.host : url.hostname;
    return `${url.protocol === "http:" ? "http" : "https"}://${host}${url.pathname}`.replace(/\/$/, "");
  } catch {
    return undefined;
  }
}

export function repo(): string {
  // Said by hand, for a checkout with no remote to read.
  if (process.env.REPO_URL) return process.env.REPO_URL;
  // In GitHub Actions the repository is known without asking git.
  if (process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY) return `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}`;
  const remote = spawnSync("git", ["remote", "get-url", "origin"], { encoding: "utf8" });
  const url = remote.status === 0 ? repositoryUrl(remote.stdout) : undefined;
  return url ?? stop("owner: the stack's `repo` is read from the git remote named origin, and this repository has none that is a URL. Add one, or set REPO_URL to the repository's URL.");
}

/** The stage of its life a stack's name says it is. */
export const environment = (name: string) => /-(dev|test|staging|prod)$/.exec(name)?.[1];

export function values(path = VALUES): { domain: string; team: string } {
  const given = existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>) : {};
  return { domain: String(given.domain ?? "").trim(), team: String(given.team ?? "").trim() };
}

/** What the stack called `name` says of itself, as vars of its Worker. Refuses while the owner has not said who owns it. */
export function ownerVars(name: string, repository: string, path = VALUES): Record<string, string> {
  const { domain, team } = values(path);
  const missing = [!domain && "domain", !team && "team"].filter(Boolean);
  if (missing.length > 0) stop(`${path} does not say the stack's ${missing.join(" or ")}: who owns this API is the owner's to say, and nothing runs or deploys until it is said. Set both and commit the file.`);
  return { OWNER_DOMAIN: domain, OWNER_TEAM: team, REPO: repository, ...(environment(name) ? { ENVIRONMENT: environment(name)! } : {}) };
}

// Run as a script, wherever the checkout is and however it was reached - not when a test imports it.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const [command, ...rest] = process.argv.slice(2);
    if (command === "repo") console.log(repo());
    else if (command === "vars") {
      // The local stack has a repository even where there is no remote to read.
      let repository = "https://localhost/local";
      try {
        repository = repo();
      } catch (error) {
        if (!rest.includes("--local")) throw error;
      }
      console.log(JSON.stringify(ownerVars(rest[0] ?? "", repository)));
    }
    else if (command === "show") {
      const { domain, team } = values();
      const name = process.env.NAME || "";
      const carried = { domain, team, service: name || "<the stack's name: NAME=...>", repo: repo(), ...(environment(name) ? { environment: environment(name)! } : {}) };
      for (const [key, value] of Object.entries(carried)) console.log(`${key.padEnd(12)}${value || `(not set - say it in ${VALUES})`}`);
      if (!domain || !team) process.exit(1);
    } else stop("owner: repo | show | vars <name> [--local]");
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}
