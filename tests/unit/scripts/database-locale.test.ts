import { describe, expect, it } from "vitest";

import {
  DATABASE_LOCALE_PROBE,
  HOSTED_LIKE_CREATE_DATABASE,
  HOSTED_LIKE_INITDB_ARGS,
  databaseLocaleProblem,
} from "../../../scripts/lib/database-locale.mjs";

const HOSTED = "i|en-US|en_US.UTF-8|en_US.UTF-8";

describe("FR-26: the migration database must sort and fold text like hosted (ICU en-US, en_US.UTF-8)", () => {
  it("reads provider, ICU locale, collate and ctype of the database it was given, as one line", () => {
    expect(DATABASE_LOCALE_PROBE).toBe(
      [
        "-- migration-target-locale-probe:v1",
        "SELECT pg_catalog.concat_ws('|', datlocprovider, coalesce(datlocale, ''), datcollate, datctype) FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database();",
      ].join("\n"),
    );
  });

  it("names the creation that matches hosted: from template0, ICU en-US, en_US.UTF-8", () => {
    expect(HOSTED_LIKE_CREATE_DATABASE).toBe(
      "TEMPLATE template0 LOCALE_PROVIDER icu ICU_LOCALE 'en-US' LC_COLLATE 'en_US.UTF-8' LC_CTYPE 'en_US.UTF-8'",
    );
    expect(HOSTED_LIKE_INITDB_ARGS).toBe(
      "--locale-provider=icu --icu-locale=en-US --locale=en_US.UTF-8",
    );
  });

  it("goes on only for a database created like hosted", () => {
    expect(databaseLocaleProblem(HOSTED)).toBeNull();
    expect(databaseLocaleProblem(`${HOSTED}\n`)).toBeNull();
  });

  it.each([
    ["libc C.UTF-8, the developer default", "c||C.UTF-8|C.UTF-8", "libc"],
    [
      "libc en_US.utf8 on musl, CI's database before FR-26",
      "c||en_US.utf8|en_US.utf8",
      "libc",
    ],
    [
      "libc en_US.UTF-8 (glibc linguistic, not ICU)",
      "c||en_US.UTF-8|en_US.UTF-8",
      "libc",
    ],
    ["builtin C.UTF-8", "b|C.UTF-8|C.UTF-8|C.UTF-8", "builtin"],
    ["ICU root", "i|und|en_US.UTF-8|en_US.UTF-8", "icu locale und"],
    ["ICU en-US with a C ctype", "i|en-US|en_US.UTF-8|C", "LC_CTYPE C"],
    ["ICU en-US with a C collate", "i|en-US|C|en_US.UTF-8", "LC_COLLATE C"],
  ])(
    "refuses %s, naming what it found and how to create it",
    (_label, answer, found) => {
      const problem = databaseLocaleProblem(answer);

      expect(problem).toContain("Refusing to run migration verification");
      expect(problem).toContain(found);
      expect(problem).toContain(
        "CREATE DATABASE <name> TEMPLATE template0 LOCALE_PROVIDER icu ICU_LOCALE 'en-US' LC_COLLATE 'en_US.UTF-8' LC_CTYPE 'en_US.UTF-8'",
      );
      expect(problem).toContain(
        'POSTGRES_INITDB_ARGS="--locale-provider=icu --icu-locale=en-US --locale=en_US.UTF-8"',
      );
      expect(problem).toContain('supabase/AGENTS.md, "Database collation"');
    },
  );

  it.each([
    [""],
    ["i|en-US"],
    ["x||C|C"],
    ["ERROR: column datlocale does not exist"],
  ])("refuses an answer it cannot read (%j)", (answer) => {
    expect(databaseLocaleProblem(answer)).toContain(
      "Could not tell how the target database sorts and compares text",
    );
  });
});
