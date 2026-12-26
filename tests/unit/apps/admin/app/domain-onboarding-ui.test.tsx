// @vitest-environment jsdom
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { DomainOnboardingSection } from "../../../../../apps/admin/app/(app)/settings/sites/domain-onboarding-section";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const SITE_ID = "00000000-0000-4000-8000-00000000c0c1";
const DOMAIN_QUERY_KEY = ["admin", "domain-onboarding"] as const;

const h = {
  fetch: vi.fn<(path: string, init: RequestInit) => Promise<Response>>(),
};

function jsonResponse(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function loadedPayload() {
  return {
    onboarding_enabled: true,
    home_primary_domain: null,
    attempts: [],
    domains: [
      {
        host: "stays.hope-missions.org",
        generation: 10,
        site_id: SITE_ID,
        surfaces: ["website"],
        expected_project: "donor",
        state: "ready",
        is_home: false,
        control_proved_at: "2026-12-01T00:00:00Z",
        attached_at: "2026-12-01T00:01:00Z",
        routing_proved_at: "2026-12-01T00:02:00Z",
        https_proved_at: "2026-12-01T00:03:00Z",
        sign_in_ready_at: "2026-12-01T00:04:00Z",
        activation_proved_at: null,
        claim_attempt_id: null,
        pointing: {
          visible: true,
          records: [{ type: "A", name: "@", value: "76.76.21.21" }],
        },
        reviewUrl: null,
      },
    ],
    omitted_rows: { domains: 0, attempts: 0 },
  };
}

let client: QueryClient;

beforeEach(() => {
  h.fetch.mockReset();

  const request: typeof fetch = (input, init) => {
    const path = z.string().parse(input);

    if (
      !/^\/api\/admin\/domains(?:\/check)?$/.test(path) ||
      init?.cache !== "no-store"
    ) {
      throw new Error("Unexpected domain request");
    }

    return h.fetch(path, init);
  };

  vi.stubGlobal("fetch", request);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
});

function show() {
  return render(
    <QueryClientProvider client={client}>
      <DomainOnboardingSection
        sites={[
          {
            id: SITE_ID,
            name: "Default Site",
            is_default: true,
            status: "active",
            primary_domain: null,
            footer_credit: false,
          },
        ]}
        onSettled={async () => {}}
      />
    </QueryClientProvider>,
  );
}

describe("AL-3339 Unit 5: Domains onboarding keeps loaded domains on failed reads", () => {
  it("keeps the loaded domain and offers Retry when a background read fails with 503", async () => {
    let reads = 0;
    h.fetch.mockImplementation(async (url) => {
      if (url !== "/api/admin/domains") {
        return jsonResponse({ ok: true });
      }

      reads += 1;

      if (reads === 1) {
        return jsonResponse(loadedPayload());
      }

      return jsonResponse({}, 503);
    });

    const view = show();
    await view.findByText("stays.hope-missions.org");

    await act(async () => {
      await client.invalidateQueries({ queryKey: DOMAIN_QUERY_KEY });
    });

    await waitFor(() => expect(reads).toBe(2));
    expect(view.getByText("stays.hope-missions.org")).toBeTruthy();

    const retries = view.queryAllByRole("button", { name: /retry|try again/i });
    expect(retries.length).toBeGreaterThanOrEqual(1);
  });

  it("keeps the loaded domain when the schema cannot parse the answer (unreadable 200)", async () => {
    let reads = 0;
    h.fetch.mockImplementation(async (url) => {
      if (url !== "/api/admin/domains") {
        return jsonResponse({ ok: true });
      }

      reads += 1;

      if (reads === 1) {
        return jsonResponse(loadedPayload());
      }

      return jsonResponse({ unrecognized: "shape" });
    });

    const view = show();
    await view.findByText("stays.hope-missions.org");

    await act(async () => {
      await client.invalidateQueries({ queryKey: DOMAIN_QUERY_KEY });
    });

    await waitFor(() => expect(reads).toBe(2));
    expect(view.getByText("stays.hope-missions.org")).toBeTruthy();
  });

  it("removes the loaded domain when a background read is refused with 403", async () => {
    let reads = 0;
    h.fetch.mockImplementation(async (url) => {
      if (url !== "/api/admin/domains") {
        return jsonResponse({ ok: true });
      }

      reads += 1;

      if (reads === 1) {
        return jsonResponse(loadedPayload());
      }

      return jsonResponse({}, 403);
    });

    const view = show();
    await view.findByText("stays.hope-missions.org");

    await act(async () => {
      await client.invalidateQueries({ queryKey: DOMAIN_QUERY_KEY });
    });

    await waitFor(() => expect(reads).toBe(2));
    await waitFor(() =>
      expect(view.queryByText("stays.hope-missions.org")).toBeNull(),
    );
  });
});
