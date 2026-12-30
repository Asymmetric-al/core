import { randomBytes } from "node:crypto";

import { Client } from "pg";

import { ADMIN_URL } from "../issue-2674/harness";
import { readRows, readText } from "../issue-2681/postgres-result";

const databaseOn = (name: string) => {
  const address = new URL(ADMIN_URL);
  address.pathname = `/${name}`;

  return address.toString();
};

async function onServer(sql: string) {
  const db = new Client({ connectionString: databaseOn("template1") });
  await db.connect();

  try {
    await db.query(sql);
  } finally {
    await db.end();
  }
}

const COPIES_LEFT_BEHIND = `
SELECT d.datname AS name
  FROM pg_catalog.pg_database AS d
 WHERE d.datname ~ '^al1053_[0-9a-f]{12}$'
   AND (pg_catalog.pg_stat_file('base/' || d.oid::text || '/PG_VERSION', true)).modification
       < pg_catalog.now() - INTERVAL '1 day'`;

async function removeCopiesLeftBehind() {
  const db = new Client({ connectionString: databaseOn("template1") });
  await db.connect();

  try {
    for (const { name } of readRows(
      (await db.query(COPIES_LEFT_BEHIND)).rows,
    )) {
      await db.query(`DROP DATABASE IF EXISTS ${readText(name)} WITH (FORCE)`);
    }
  } finally {
    await db.end();
  }
}

export async function copyWithOwners(...owners: string[]) {
  await removeCopiesLeftBehind();
  const name = `al1053_${randomBytes(6).toString("hex")}`;
  await onServer(
    `CREATE DATABASE ${name} TEMPLATE "${new URL(ADMIN_URL).pathname.slice(1)}"`,
  );
  const url = databaseOn(name);
  const db = new Client({ connectionString: url });
  await db.connect();

  for (const owner of owners) {
    await db.query(owner);
  }

  await db.end();

  return { url, drop: () => onServer(`DROP DATABASE ${name} WITH (FORCE)`) };
}

export const copyOfDatabase = () => copyWithOwners();
