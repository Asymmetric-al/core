// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import {
  getURLFromRedirectError,
  getRedirectStatusCodeFromError,
} from "next/dist/client/components/redirect";
import {
  administrator,
  callerFetch,
} from "../../../../packages/api/admin/organization-funds-fixture";
import { afterEach, expect, test, vi, onTestFinished } from "vitest";

import ContactsPage from "../../../../../../apps/admin/app/(app)/support/contacts/page";
import MacrosPage from "../../../../../../apps/admin/app/(app)/support/macros/page";
import ReportsRoot from "../../../../../../apps/admin/app/(app)/support/reports/page";
import { resolveAsyncElement } from "../../../../helpers/resolve-async-element";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: Contact loading awaits Next connection before reading the staff session, with no render request in jsdom.
vi.mock("next/server", () => ({ connection: async () => undefined }));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The contacts page needs the staff role and session cookie while the support redirects need an unprefixed request.
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({
      host: "localhost:3030",
      "x-asym-role-class": "staff",
    }),
  cookies: async () => ({
    getAll: () => [
      {
        name: "sb-admin-auth-token",
        value: JSON.stringify({
          access_token: "fixture",
          refresh_token: "offline",
          expires_at: 4_102_444_800,
        }),
      },
    ],
  }),
}));

function contacts(
  rows: { id: string; name: string; email: string; organization?: string }[],
) {
  const allowed = new Set([
    "GET /auth/v1/user",
    "GET /rest/v1/profiles",
    "POST /rest/v1/rpc/current_user_assignments",
  ]);

  let contactReads = 0;

  const respond = callerFetch(administrator, async (url) => {
    if (
      url.pathname !== "/rest/v1/support_contacts" ||
      url.searchParams.get("tenant_id") !== `eq.${administrator.tenantId}` ||
      url.searchParams.get("order") !== "id.asc"
    ) {
      throw new Error("Unexpected contact query");
    }

    contactReads += 1;
    const after = url.searchParams.get("id") ?? "gt.";

    return Response.json(
      rows
        .filter((row) => `gt.${row.id}` > after)
        .toSorted((a, b) => (a.id < b.id ? -1 : 1)),
    );
  });

  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://admin.invalid");
  const unexpected: string[] = [];

  const offline: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const key = `${request.method} ${url.pathname}`;

    try {
      if (
        url.origin !== "https://admin.invalid" ||
        (!allowed.delete(key) && key !== "GET /rest/v1/support_contacts")
      ) {
        throw new Error(`Unexpected request ${key}`);
      }

      return await respond(request);
    } catch (error) {
      unexpected.push(key);
      throw error;
    }
  };

  vi.stubGlobal("fetch", offline);
  onTestFinished(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    expect(unexpected, unexpected.join(",")).toEqual([]);
    expect([...allowed]).toEqual([]);
    expect(contactReads).toBe(2);
  });
}

async function redirectOf(action: Promise<unknown>, status: number) {
  const result: unknown = await action.catch((error: unknown) => error);

  if (!isRedirectError(result)) {
    throw new Error("Expected a Next redirect", { cause: result });
  }

  expect(getRedirectStatusCodeFromError(result)).toBe(status);

  return getURLFromRedirectError(result);
}

afterEach(cleanup);

test("searches saved contacts and links to real ticket and CRM searches", async () => {
  contacts([
    {
      id: "saved",
      name: "Mina",
      email: "mina@example.org",
      organization: "Hope",
    },
    { id: "other", name: "Other", email: "other@example.org" },
  ]);

  const element = ContactsPage({
    searchParams: Promise.resolve({ search: "Hope" }),
  });

  render(await resolveAsyncElement(element));
  expect(screen.getByRole("status").textContent).toContain(
    "Showing 1 of 2 contacts",
  );
  expect(
    screen.getByRole("link", { name: "View tickets" }).getAttribute("href"),
  ).toBe("/support/tickets?search=mina%40example.org");
  expect(
    screen.getByRole("link", { name: "Find in CRM" }).getAttribute("href"),
  ).toBe(
    `/crm?email=mina%40example.org&filter=${encodeURIComponent('{"and":[]}')}`,
  );
  expect(screen.queryByText("Other")).toBeNull();
});

test("finds a saved contact without typing the accents (FR-76)", async () => {
  contacts([
    { id: "saved", name: "Ana Quiñones", email: "ana@example.org" },
    { id: "other", name: "Other", email: "other@example.org" },
  ]);

  const element = ContactsPage({
    searchParams: Promise.resolve({ search: "quinones" }),
  });

  render(await resolveAsyncElement(element));
  expect(screen.getByText("Ana Quiñones")).toBeTruthy();
  expect(screen.queryByText("Other")).toBeNull();
});

test("accepts repeated contact search parameters without crashing", async () => {
  contacts([
    {
      id: "saved",
      name: "Mina",
      email: "mina@example.org",
      organization: "Hope",
    },
  ]);

  const element = ContactsPage({
    searchParams: Promise.resolve({ search: ["Hope", "other"] }),
  });

  render(await resolveAsyncElement(element));
  expect(screen.getByRole("status").textContent).toContain(
    "Showing 1 of 1 contacts",
  );
});

test("preserves repeated and unknown report query parameters", async () => {
  const element = ReportsRoot({
    searchParams: Promise.resolve({
      scopeKind: "team",
      scopeId: "care",
      from: "2026-11-01",
      label: ["first", "second"],
      extra: "keep",
    }),
  });

  const target = await redirectOf(resolveAsyncElement(element), 307);
  const url = new URL(target, "https://example.org");

  expect(url.pathname).toBe("/support/reports/overview");
  expect(url.searchParams.getAll("label")).toEqual(["first", "second"]);
  expect(url.searchParams.get("scopeId")).toBe("care");
  expect(url.searchParams.get("extra")).toBe("keep");
});

test("redirects the retired sample macro library to the canonical settings route", async () => {
  await expect(redirectOf(MacrosPage(), 308)).resolves.toBe(
    "/support/settings/macros",
  );
});
