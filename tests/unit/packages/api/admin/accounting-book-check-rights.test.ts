import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  CONFIRMATION,
  GET,
  PART,
} from "../../../../../packages/api/src/admin/accounting/book-check";
import { administrator } from "./organization-funds-fixture";
import { staffRequests } from "./staff-requests";

const refusalSchema = z.object({ error: z.string() });

describe("AL-3702: who may look at, run and confirm a check of the books", () => {
  const caller = staffRequests("caller-token", (url) => {
    throw new Error(`Unexpected request ${url.pathname}`);
  });

  const ask = async (handler: typeof GET, method: "GET" | "POST") => {
    const response = await handler(
      new NextRequest(
        "https://admin.example.test/api/admin/accounting/book-check",
        {
          method,
          headers: { ...caller.headers(), "content-type": "application/json" },
        },
      ),
    );

    const { error } = refusalSchema.parse(await response.json());

    return { status: response.status, error };
  };

  it.each([
    ["the read", GET, "GET", "accounting.view"],
    ["a part", PART, "POST", "accounting.manage_setup"],
    ["the confirmation", CONFIRMATION, "POST", "accounting.manage_setup"],
  ] as const)(
    "asks staff for the right that %s needs, before anything is read",
    async (_name, handler, method, capability) => {
      caller.select({
        ...administrator,
        staffRole: "development",
        isTenantAdmin: false,
      });
      await expect(ask(handler, method)).resolves.toStrictEqual({
        status: 403,
        error: `Forbidden: requires ${capability}`,
      });
      caller.select({
        ...administrator,
        role: "donor",
        staffRole: null,
        isTenantAdmin: false,
      });
      await expect(ask(handler, method)).resolves.toStrictEqual({
        status: 403,
        error: "Forbidden: requires a staff membership",
      });
    },
  );
});
