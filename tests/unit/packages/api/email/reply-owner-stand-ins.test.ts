import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../../../../..");

const OWNERS = [
  "support_address_generation",
  "support_address_target",
  "support_owns_address",
  "mail_receiving_connections",
  "lock_mail_receiving",
  "mail_receiving_evidence",
];

const filesIn = (folder: string, suffix: RegExp) =>
  readdirSync(path.join(ROOT, folder), { recursive: true, encoding: "utf-8" })
    .filter((file) => !file.includes("node_modules") && suffix.test(file))
    .map((file) => path.join(folder, file));

const textOf = (file: string) => readFileSync(path.join(ROOT, file), "utf-8");

const holding = (files: string[], pattern: RegExp) =>
  files.filter((file) => pattern.test(textOf(file)));

const replyMigrations = filesIn(
  "supabase/migrations",
  /^(?:rollback_)?202703573668\d\d_al1806_(?:reply_mailboxes|validate_reply_check_mail|reply_route_checks)\.sql$/,
);

describe("the owners that a reply proof depends on", () => {
  it("have no stand-in in a file that ships", () => {
    const shipped = [
      ...filesIn("supabase", /\.sql$/),
      ...filesIn("packages/api/src", /\.tsx?$/),
      ...filesIn("scripts", /\.(?:mts|mjs|ts|sh)$/),
    ];

    expect(holding(shipped, /reply_route_doubles/)).toStrictEqual([]);
  });

  it("are never defined or dropped by a reply migration", () => {
    expect(replyMigrations.length).toBeGreaterThan(3);
    expect(
      holding(
        replyMigrations,
        new RegExp(
          String.raw`FUNCTION\s+(?:IF EXISTS\s+)?private\.(?:${OWNERS.join("|")})\b`,
          "i",
        ),
      ),
    ).toStrictEqual([]);
  });

  it.each(OWNERS)("are looked up in each function that calls %s", (owner) => {
    const callers = replyMigrations
      .flatMap((file) =>
        textOf(file).split(/^CREATE (?:OR REPLACE )?FUNCTION /m),
      )
      .map((definition) => ({
        name: definition.slice(0, definition.indexOf("(")),
        call: definition.search(
          new RegExp(String.raw`private\.${owner}\((?!uuid)`),
        ),
        lookUp: definition.search(
          new RegExp(String.raw`to_regprocedure\('private\.${owner}\(uuid`),
        ),
      }))
      .filter(({ call }) => call !== -1);

    expect(callers).not.toStrictEqual([]);
    expect(
      callers
        .filter(({ call, lookUp }) => lookUp === -1 || lookUp > call)
        .map(({ name }) => name),
    ).toStrictEqual([]);
  });
});
