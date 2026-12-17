import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import {
  isLoopbackDatabaseUrl,
  psqlConnection,
} from "../../../../scripts/lib/psql.mjs";

export async function openMailReplay(adminUrl: string, stopBefore?: string) {
  if (!isLoopbackDatabaseUrl(adminUrl)) {
    throw new Error("A local database is required for mail migration replay");
  }

  const directory = path.resolve("supabase/migrations");

  const files = readdirSync(directory)
    .filter((file) => /^\d{14}_.+\.sql$/.test(file))
    .sort();

  const foundation = files.indexOf("20260214090000_foundation_1_schema.sql");

  const stop =
    stopBefore === undefined ? files.length : files.indexOf(stopBefore);

  if (foundation === -1 || stop <= foundation) {
    throw new Error("Missing mail migration replay boundary");
  }

  const url = new URL(adminUrl);

  const prefix = url.pathname
    .slice(1)
    .replaceAll(/[^a-zA-Z0-9-]/g, "")
    .slice(0, 16);

  const name = `${prefix}-mail-${randomUUID()}`;
  url.pathname = `/${name}`;
  const { connection, env } = psqlConnection(url.href);

  const run = (...args: string[]) => {
    const result = spawnSync(
      process.env.PSQL_BIN || "psql",
      [connection, "-Xq", "-v", "ON_ERROR_STOP=1", ...args],
      { encoding: "utf-8", env },
    );

    if (result.error) {
      throw result.error;
    }

    if (result.status !== 0) {
      throw new Error(result.stderr);
    }

    return result.stderr;
  };

  const argsFor = (names: string[]) =>
    names.flatMap((file) => ["-f", path.join(directory, file)]);

  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  let created = false;

  const close = async () => {
    try {
      if (created) {
        await admin.query(`DROP DATABASE "${name}"`);
      }
    } finally {
      await admin.end();
    }
  };

  try {
    await admin.query(`CREATE DATABASE "${name}" TEMPLATE template0`);
    created = true;
    const options = ["-c", "SET synchronous_commit=off"];
    run(
      ...options,
      "-f",
      path.resolve("scripts/sql/supabase-compat-bootstrap.sql"),
      ...argsFor(files.slice(0, foundation)),
    );
    run(
      ...options,
      "--single-transaction",
      ...argsFor(files.slice(foundation, foundation + 1)),
    );
    run(...options, ...argsFor(files.slice(foundation + 1, stop)));

    return {
      url: url.href,
      apply: (file: string) => run(...argsFor([file])),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
