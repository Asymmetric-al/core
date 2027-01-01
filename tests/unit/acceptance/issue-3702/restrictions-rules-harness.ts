import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import { inTx } from "../issue-2681/wp8a-rest2a-harness";
import { month } from "./accounting-periods-harness";
import {
  decideTerms,
  received,
  refusalsOf,
  releaseOf,
  restrictionBooks,
} from "./restrictions-harness";
import type { Restricted, Restriction } from "./restrictions-harness";

export const TODAY = month(0);

export const APPLIED = { outcome: "applied" };

export const refusedBy = (reason: string) => ({ outcome: "refused", reason });

export const byId = ([one]: unknown[], [other]: unknown[]) =>
  String(one).localeCompare(String(other));

export const inBooksOn = (
  db: Client,
  run: (books: Restricted) => Promise<void>,
  choices: JsonObject = {},
) =>
  inTx(db, async () => {
    await run(await restrictionBooks(db, choices));
  });

export const withWellsOn = (
  db: Client,
  run: (books: Restricted, wells: Restriction) => Promise<void>,
  choices: JsonObject = {},
) =>
  inBooksOn(
    db,
    async (books) => {
      const wells = await decideTerms(
        db,
        books.org,
        books.relief,
        "Wells",
        "purpose",
      );

      await received(db, books, wells, 100_010);
      await run(books, wells);
    },
    { earlier_expense: "can_release", ...choices },
  );

export const refusalForOn = async (
  db: Client,
  books: Restricted,
  ...args: Parameters<typeof releaseOf>
) => await refusalsOf(db, books.org, releaseOf(...args));
