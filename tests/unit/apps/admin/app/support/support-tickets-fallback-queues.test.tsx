// @vitest-environment jsdom

import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, onTestFinished, describe, expect, it, vi } from "vitest";

import { supportHubReadModel } from "@asym/database/collections/support-workspace";
import SupportTicketsPage from "../../../../../../apps/admin/app/(app)/support/tickets/page";
import { NextRequest } from "next/server";
import { isValidElement } from "react";
import { isObjectValue } from "../../../../../../apps/admin/lib/value-guards";

const router = {
  back: vi.fn(),
  forward: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  prefetch: vi.fn(),
  bfcacheId: "admin-test",
};

const request = new NextRequest("https://admin.example.test/support/tickets", {
  headers: { "x-asym-role-class": "staff" },
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The ticket loader reads staff role and session from an App Router request. Vitest has no request store for this refused filter.
vi.mock("next/headers", () => ({
  cookies: async () => request.cookies,
  headers: async () => request.headers,
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The loader awaits connection before resolving the staff session. The direct page call has no incoming Next connection.
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  connection: async () => undefined,
}));

function queueInputs(node: unknown): unknown[] {
  if (Array.isArray(node)) {
    return node.flatMap(queueInputs);
  }

  if (!isValidElement(node) || !isObjectValue(node.props)) {
    return [];
  }

  if ("queues" in node.props) {
    return [node.props.queues];
  }

  return "children" in node.props ? queueInputs(node.props.children) : [];
}

afterEach(() => {
  cleanup();
  request.cookies.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the tickets page's track list after a refused filter", () => {
  it("lists the tracks once, from the support collection that owns them", async () => {
    const userId = "00000000-0000-4000-8000-0000000000c1";

    const session = {
      access_token: "tickets-test-access",
      refresh_token: "tickets-test-refresh",
      expires_at: 4_102_444_800,
      user: { id: userId },
    };

    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://tickets.example.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
    request.cookies.set(
      "__Host-sb-tickets-auth-token",
      `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`,
    );

    const unexpected: string[] = [];

    onTestFinished(() => expect(unexpected).toEqual([]));
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        let read: Request;

        try {
          read = new Request(input, init);
        } catch (error) {
          unexpected.push("Malformed request");
          throw error;
        }

        const call = `${read.method} ${read.url}`;

        if (
          read.headers.get("authorization") === "Bearer tickets-test-access"
        ) {
          if (call === "GET https://tickets.example.test/auth/v1/user") {
            return Response.json(session.user);
          }

          if (
            call ===
            `GET https://tickets.example.test/rest/v1/profiles?select=id&user_id=eq.${userId}`
          ) {
            return Response.json({ id: "profile-1" });
          }

          if (
            call ===
            "POST https://tickets.example.test/rest/v1/rpc/current_user_assignments"
          ) {
            return Response.json([
              {
                id: "00000000-0000-4000-8000-0000000000a1",
                tenant_id: "00000000-0000-4000-8000-000000000001",
                user_id: userId,
                role: "staff",
                staff_role: "development",
                is_tenant_admin: false,
                updated_at: "r",
              },
            ]);
          }
        }

        unexpected.push(call);
        throw new Error(`Unexpected request: ${call}`);
      },
    );

    const page = await SupportTicketsPage({
      searchParams: Promise.resolve({
        queueId: "missionary_support",
        status: "invalid",
      }),
    });

    const queues = queueInputs(page);
    expect(queues).toHaveLength(1);
    expect(queues[0]).toBe(supportHubReadModel.queues);

    render(
      <AppRouterContext.Provider value={router}>
        <PathnameContext.Provider value="/support/tickets">
          {page}
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    );

    expect(screen.getByRole("alert").textContent).toMatch(
      /invalid ticket filters/i,
    );

    expect(
      screen.getByText(
        "Requests for donor care, mobilization and missionary support. Find email in the Inbox.",
      ),
    ).toBeTruthy();
    const track = screen.getByRole("combobox", { name: /support track/i });
    expect(within(track).getByText("Existing Missionary Support")).toBeTruthy();
    fireEvent.click(track);

    const tracks = (await screen.findAllByRole("option")).map((option) =>
      option.textContent?.trim(),
    );

    expect(tracks).toEqual([
      "All tracks",
      "Donor Care",
      "Mobilization / Interested in Joining",
      "Existing Missionary Support",
    ]);
  });
});
