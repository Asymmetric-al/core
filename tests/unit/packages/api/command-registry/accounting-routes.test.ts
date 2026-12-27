import { scopedClient } from "../admin/staff-clients";
import { staffRequests, staffRpc } from "../admin/staff-requests";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { POST } from "../../../../../packages/api/src/admin/accounting/periods";
import {
  GAPS,
  GET,
} from "../../../../../packages/api/src/admin/accounting/reports";
import { COMMAND_REGISTRY } from "../../../../../packages/api/src/command-registry";
import { administrator } from "../admin/organization-funds-fixture";
import { CLOSING, LAST_MONTH, MONTHS, RECORDED } from "./accounting-answers";
import type { Handler, Recorded } from "./accounting-answers";

const finance = { ...administrator, isTenantAdmin: false };

const rpc =
  vi.fn<(name: string, args: JsonObject) => Promise<Recorded["database"]>>();

const staff = staffRequests(
  "caller-token",
  async (url, request) =>
    await staffRpc(url, request, finance.userId, finance.tenantId, rpc),
);

const read =
  (path: string, handler: typeof GET) => async (given: JsonObject) => {
    const url = new URL(
      `https://admin.example.test/api/admin/accounting${path}`,
    );

    for (const [name, value] of Object.entries(given)) {
      url.searchParams.set(name, z.string().parse(value));
    }

    return await handler(new NextRequest(url, { headers: staff.headers() }));
  };

const ROUTES: Record<Handler, (given: JsonObject) => Promise<Response>> = {
  "accounting.report.read": read("/reports", GET),
  "accounting.report_gaps.read": read("/reports/gaps", GAPS),
  "accounting.month.change": async (given) =>
    await POST(
      new NextRequest(
        "https://admin.example.test/api/admin/accounting/periods",
        {
          method: "POST",
          headers: { ...staff.headers(), "content-type": "application/json" },
          body: JSON.stringify(given),
        },
      ),
    ),
};

const entryNamed = (name: Handler) => {
  const entry = COMMAND_REGISTRY.find((candidate) => candidate.name === name);

  if (!entry) {
    throw new Error(`No entry ${name}`);
  }

  return entry;
};

const bodyOf = async (response: Response) =>
  (await response.text()).replace(
    /"requestId":"[0-9a-f-]{36}"/u,
    '"requestId":"<id>"',
  );

describe("AL-2898: the three routes behind the first entries answer as they did before the list", () => {
  beforeEach(() => {
    rpc.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
    staff.select(finance);
  });

  it.each(RECORDED)(
    "$handler, $outcome",
    async ({ handler, given, database, status, body }) => {
      rpc.mockResolvedValue(database);

      const response = await ROUTES[handler](given);

      expect(entryNamed(handler).input.safeParse(given).success).toBe(true);
      expect(rpc).toHaveBeenCalledOnce();
      await expect(bodyOf(response)).resolves.toBe(body);
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toContain("no-store");
    },
  );

  it.each([
    ["accounting.report.read", { ...MONTHS, lastMonth: "2026-02-30" }, 404],
    ["accounting.report.read", { ...MONTHS, firstMonth: "0000-01-01" }, 404],
    ["accounting.report.read", { ...MONTHS, tenantId: "1" }, 404],
    ["accounting.report_gaps.read", {}, 404],
    ["accounting.report_gaps.read", { lastMonth: "0000-01-01" }, 404],
    ["accounting.report_gaps.read", { ...LAST_MONTH, month: "1" }, 404],
    ["accounting.month.change", { ...CLOSING, action: "hard_close" }, 400],
    ["accounting.month.change", { ...CLOSING, periodStart: "0000-01-01" }, 400],
    ["accounting.month.change", { ...CLOSING, tenantId: "1" }, 404],
  ] as const)(
    "%s refuses what its input doesn't take, before any database call: %o",
    async (handler, given, status) => {
      expect(entryNamed(handler).input.safeParse(given).success).toBe(false);
      expect((await ROUTES[handler](given)).status).toBe(status);
      expect(rpc).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["accounting.report.read", MONTHS],
    ["accounting.report_gaps.read", LAST_MONTH],
    ["accounting.month.change", CLOSING],
  ] as const)(
    "%s asks for the right and the membership of its entry, before a session opens",
    async (handler, given) => {
      const sessions = scopedClient.mock.calls.length;
      const { capability, roleClasses } = entryNamed(handler);

      staff.select({ ...finance, staffRole: "development" });
      await expect(
        ROUTES[handler](given).then((response) => response.json()),
      ).resolves.toMatchObject({ error: `Forbidden: requires ${capability}` });

      staff.select({ ...finance, role: "missionary", staffRole: null });
      await expect(
        ROUTES[handler](given).then((response) => response.json()),
      ).resolves.toMatchObject({
        error: `Forbidden: requires a ${roleClasses.join(" or ")} membership`,
      });

      expect(scopedClient).toHaveBeenCalledTimes(sessions);
    },
  );
});
