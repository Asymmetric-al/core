import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";

import { z } from "zod";

import { isLoopbackDatabaseUrl } from "../../packages/env/src/database-url.mjs";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { compareOrganization } from "./organization-recovery/compare.mts";
import { connectDatabase } from "./organization-recovery/database.mts";
import type { Database } from "./organization-recovery/database.mts";
import {
  missingUpdates,
  planSchema,
  putBackUpdates,
} from "./organization-recovery/updates.mts";
import type { Plan } from "./organization-recovery/updates.mts";

const USAGE = `Usage: node scripts/ops/organization-recovery.mts <compare|put-back> [options]

compare   --organization ID, --plan FILE, --copy-url-env NAME, --live-url-env NAME
put-back  --plan FILE, --copy-url-env NAME, --live-url-env NAME, [--apply]

The copy is a backup, restored into a database that nothing uses.
Options that end in -env name a variable that holds the database's address.
compare changes nothing. It writes the missing ministry updates to the plan.
Take out of the plan what was deleted on purpose, then run put-back.
Without --apply, put-back changes nothing and says what it would do.`;

const text = { type: "string" } as const;

function readOptions(argv: string[], env: NodeJS.ProcessEnv) {
  const [command, ...args] = argv;

  if (command !== "compare" && command !== "put-back") {
    throw new Error(USAGE);
  }

  const { values, tokens } = parseArgs({
    args,
    strict: true,
    tokens: true,
    options: {
      plan: text,
      "copy-url-env": text,
      "live-url-env": text,
      ...(command === "compare" && { organization: text }),
      ...(command === "put-back" && { apply: { type: "boolean" } as const }),
    },
  });

  const names = tokens.flatMap((token) =>
    token.kind === "option" ? [token.name] : [],
  );

  const twice = names.find((name, index) => names.indexOf(name) !== index);

  if (twice) {
    throw new Error(`--${twice} is given more than once.`);
  }

  const given = new Map(Object.entries(values));

  const required = (option: string) => {
    const { data } = z.string().min(1).safeParse(given.get(option));

    if (!data) {
      throw new Error(`--${option} is missing.\n\n${USAGE}`);
    }

    return data;
  };

  const fromEnv = (option: string) => {
    const variable = required(option);
    const value = env[variable];

    if (!value) {
      throw new Error(`--${option} names ${variable}, which is not set.`);
    }

    return value;
  };

  const databases = {
    plan: required("plan"),
    copyUrl: fromEnv("copy-url-env"),
    liveUrl: fromEnv("live-url-env"),
  };

  if (
    !isLoopbackDatabaseUrl(databases.copyUrl) ||
    !isLoopbackDatabaseUrl(databases.liveUrl)
  ) {
    throw new Error("Both databases must be on this machine.");
  }

  if (command === "put-back") {
    return { command, ...databases, apply: given.has("apply") };
  }

  const organization = required("organization");

  if (!planSchema.shape.organization.safeParse(organization).success) {
    throw new Error("--organization must be the id of an organization.");
  }

  return { command, ...databases, organization };
}

async function readPlan(file: string) {
  const found = planSchema.safeParse(JSON.parse(await readFile(file, "utf-8")));

  if (!found.success) {
    throw new Error(`${file} is not a plan that compare wrote.`);
  }

  return found.data;
}

const several = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

async function compare(
  copy: Database,
  live: Database,
  organization: string,
  file: string,
) {
  if (existsSync(file)) {
    throw new Error(`${file} exists already. Name another file for the plan.`);
  }

  const { compared, plan } = await copy.inTransaction("READ ONLY", () =>
    live.inTransaction("READ ONLY", async () => ({
      plan: await missingUpdates(copy, live, organization),
      compared: await compareOrganization(copy, live, organization),
    })),
  );

  await writeFile(file, `${JSON.stringify(plan, null, 2)}\n`, {
    flag: "wx",
    mode: 0o600,
  });

  const lines = [
    `# Organization ${organization}: the copy against the live database`,
    ...compared,
    `Missing ministry updates: ${plan.updates.length}, written to ${file}`,
    "Take out of the plan what was deleted on purpose, then run put-back.",
    "Only ministry updates can be put back. Nothing was changed.",
  ];

  return { lines, status: 0 };
}

async function putBack(
  copy: Database,
  live: Database,
  plan: Plan,
  apply: boolean,
) {
  const { failed, ...outcome } = await copy.inTransaction("READ ONLY", () =>
    putBackUpdates(copy, live, plan, apply),
  );

  const lines = [
    `# Ministry updates of organization ${plan.organization}`,
    `${apply ? "Put back" : "Would put back"}: ${several(outcome.updates, "update")}, ${several(outcome.comments, "comment")}, ${several(outcome.reactions, "reaction")}`,
    `There already: ${outcome.present}`,
    `Not put back: ${failed.length}`,
    ...failed,
    `Comments and reactions left away, because staff deleted them or the login is gone: ${outcome.leftAway}`,
    apply
      ? "Approved updates wait for a new review. Read their comments too: a later correction by staff is lost."
      : "Nothing was changed. Run it with --apply.",
  ];

  return { lines, status: failed.length > 0 ? 1 : 0 };
}

export async function runCli(
  argv: string[],
  {
    env = process.env,
    log = console.log,
  }: { env?: NodeJS.ProcessEnv; log?: (text: string) => void } = {},
) {
  const options = readOptions(argv, env);

  const work =
    options.command === "compare"
      ? (copy: Database, live: Database) =>
          compare(copy, live, options.organization, options.plan)
      : await readPlan(options.plan).then(
          (plan) => (copy: Database, live: Database) =>
            putBack(copy, live, plan, options.apply),
        );

  const copy = await connectDatabase(options.copyUrl);

  try {
    const live = await connectDatabase(options.liveUrl);

    try {
      if (copy.database === live.database) {
        throw new Error("The copy and the live database are the same.");
      }

      const { lines, status } = await work(copy, live);
      log(lines.join("\n"));

      return status;
    } finally {
      await live.close().catch(() => undefined);
    }
  } finally {
    await copy.close().catch(() => undefined);
  }
}

if (invokedDirectly(import.meta.url)) {
  try {
    process.exitCode = await runCli(process.argv.slice(2));
  } catch (error) {
    console.error(
      `organization-recovery: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exitCode = 1;
  }
}
