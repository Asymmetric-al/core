import { randomBytes } from "node:crypto";

import { Client } from "pg";

import { ADMIN_URL } from "../issue-2674/harness";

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

async function installOwners(url: string, owners: string[]) {
  const db = new Client({ connectionString: url });
  await db.connect();

  try {
    for (const owner of owners) {
      await db.query(owner);
    }
  } finally {
    await db.end();
  }
}

export async function copyWithOwners(...owners: string[]) {
  const name = `al1053_${randomBytes(6).toString("hex")}`;
  const url = databaseOn(name);
  const drop = () => onServer(`DROP DATABASE ${name} WITH (FORCE)`);

  await onServer(
    `CREATE DATABASE ${name} TEMPLATE "${new URL(ADMIN_URL).pathname.slice(1)}"`,
  );

  try {
    await installOwners(url, owners);

    return { url, drop };
  } catch (error) {
    try {
      await drop();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Could not set up or remove the accounting test database ${name}`,
        { cause: cleanupError },
      );
    }

    throw error;
  }
}

export const copyOfDatabase = () => copyWithOwners();
