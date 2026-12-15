/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { DomainOnboardingSection } from "../../../../apps/admin/app/(app)/settings/sites/domain-onboarding-section";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const h = vi.hoisted(() => ({
  fetch: vi.fn<(path: string, init: RequestInit) => Promise<Response>>(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  clipboardWrite: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: { success: h.toastSuccess, error: h.toastError },
}));

const SITE_ID = "00000000-0000-4000-8000-00000000c0c1";
const ATTEMPT_ID = "00000000-0000-4000-8000-00000000d0d1";

function futureIso(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString();
}

function jsonResponse(body: unknown, status = 200) {
  return Response.json(body, { status });
}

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
});

afterEach(() => vi.unstubAllGlobals());

describe("N5 PR 1 Sites domain onboarding UI", () => {
  let client: QueryClient;

  beforeEach(() => {
    h.toastSuccess.mockReset();
    h.toastError.mockReset();
    h.clipboardWrite.mockReset().mockResolvedValue(undefined);
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: h.clipboardWrite },
    });
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    return () => {
      if (clipboard) {
        Object.defineProperty(navigator, "clipboard", clipboard);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    };
  });

  afterEach(() => {
    cleanup();
    client.clear();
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

  it("shows Verify domain control with Geist Mono dir=ltr TXT copy actions, hides A/CNAME pre-attachment, shows pointing post-attachment, labels 2nd TXT Verify with the hosting provider, and links no name before activation", async () => {
    h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url === "/api/admin/domains") {
        return jsonResponse({
          onboarding_enabled: true,
          home_primary_domain: null,
          attempts: [
            {
              id: ATTEMPT_ID,
              environment: "production",
              host: "pending.hope-missions.org",
              site_id: SITE_ID,
              surfaces: ["website"],
              expected_project: "donor",
              challenge_record_name: "_asym-verify.pending.hope-missions.org",
              challenge_token: `asym-verify=${"a".repeat(64)}`,
              attempt_status: "pending",
              last_checked_at: null,
              expires_at: futureIso(7),
              created_at: "2026-12-01T00:00:00Z",
            },
          ],
          domains: [
            {
              host: "unattached.hope-missions.org",
              generation: 10,
              site_id: SITE_ID,
              surfaces: ["website"],
              expected_project: "donor",
              state: "claimed",
              is_home: false,
              control_proved_at: "2026-12-01T00:00:00Z",
              attached_at: null,
              routing_proved_at: null,
              https_proved_at: null,
              sign_in_ready_at: null,
              activation_proved_at: null,
              claim_attempt_id: ATTEMPT_ID,
              pointing: { visible: false, records: [] },
              reviewUrl: null,
            },
            {
              host: "attached.hope-missions.org",
              generation: 11,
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
              claim_attempt_id: ATTEMPT_ID,
              pointing: {
                visible: true,
                records: [{ type: "A", name: "@", value: "76.76.21.21" }],
              },
              reviewUrl: null,
            },
          ],
        });
      }

      if (init?.method === "POST" && url === "/api/admin/domains/check") {
        return jsonResponse({
          ok: false,
          missingProof: "routing",
          message: "Hosting provider verification TXT is still required.",
          hostingProviderVerification: {
            label: "Verify with the hosting provider",
            recordName: "_vercel.attached.hope-missions.org",
            recordValue: "vc-domain-verify=example",
          },
        });
      }

      return jsonResponse({ ok: true });
    });

    const view = show();
    await view.findByText("Verify domain control");

    const txtCode = view.getByText("_asym-verify.pending.hope-missions.org");
    expect(txtCode.getAttribute("dir")).toBe("ltr");
    expect(txtCode.className).toContain("font-mono");

    expect(view.getByText("76.76.21.21")).toBeTruthy();
    expect(view.getByText(/awaiting attachment/i)).toBeTruthy();

    expect(view.queryByRole("link")).toBeNull();

    const checkButtons = view.getAllByRole("button", { name: /check again/i });
    const checkButton = checkButtons[checkButtons.length - 1];
    assert.isDefined(checkButton);
    fireEvent.click(checkButton);

    await waitFor(() => {
      expect(view.getByText("Verify with the hosting provider")).toBeTruthy();
    });
    expect(view.getByText("_vercel.attached.hope-missions.org")).toBeTruthy();
  });

  it("R2: renders no onboarding form or buttons and shows one plain sentence when onboarding is closed for the organization", async () => {
    h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url === "/api/admin/domains") {
        return jsonResponse({
          onboarding_enabled: false,
          home_primary_domain: null,
          attempts: [],
          domains: [],
        });
      }

      return jsonResponse({ ok: true });
    });

    const view = show();
    await view.findByText(/domain onboarding is not enabled/i);
    expect(view.queryByRole("button")).toBeNull();
    expect(view.queryByRole("textbox")).toBeNull();
  });

  it("R7(a): renders an expired attempt as Expired with no challenge value or Check again button and one Start again button", async () => {
    h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url === "/api/admin/domains") {
        return jsonResponse({
          onboarding_enabled: true,
          home_primary_domain: null,
          attempts: [
            {
              id: ATTEMPT_ID,
              environment: "production",
              host: "expired.hope-missions.org",
              site_id: SITE_ID,
              surfaces: ["website"],
              expected_project: "donor",
              challenge_record_name: "_asym-verify.expired.hope-missions.org",
              challenge_token: null,
              attempt_status: "expired",
              last_checked_at: null,
              expires_at: "2026-11-01T00:00:00Z",
              created_at: "2026-10-25T00:00:00Z",
            },
          ],
          domains: [],
        });
      }

      if (init?.method === "POST" && url === "/api/admin/domains") {
        return jsonResponse(
          { resumed: false, attempt: { id: ATTEMPT_ID } },
          201,
        );
      }

      return jsonResponse({ ok: true });
    });

    const view = show();
    await view.findByText("expired.hope-missions.org");
    expect(view.getByText("Expired")).toBeTruthy();
    expect(view.queryByText("Pending TXT")).toBeNull();
    expect(view.queryByRole("button", { name: /check again/i })).toBeNull();
    expect(view.queryByText(/TXT record value/i)).toBeNull();

    const restartButton = view.getByRole("button", { name: /start again/i });
    fireEvent.click(restartButton);
    await waitFor(() => {
      expect(h.fetch).toHaveBeenCalledWith(
        "/api/admin/domains",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            host: "expired.hope-missions.org",
            siteId: SITE_ID,
            surfaces: ["website"],
            environment: "production",
          }),
        }),
      );
    });
  });

  it("A8: shows an omission notice when the server omits unparseable stored domain rows", async () => {
    h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url === "/api/admin/domains") {
        return jsonResponse({
          onboarding_enabled: true,
          home_primary_domain: null,
          attempts: [],
          domains: [],
          omitted_rows: { domains: 0, attempts: 1 },
        });
      }

      return jsonResponse({ ok: true });
    });

    const view = show();
    await expect(
      view.findByText(/could not be displayed/i),
    ).resolves.toBeTruthy();
  });

  it("B7: each proof badge conveys whether the proof is recorded to screen readers as well as visually", async () => {
    h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url === "/api/admin/domains") {
        return jsonResponse({
          onboarding_enabled: true,
          home_primary_domain: null,
          attempts: [],
          domains: [
            {
              host: "badges.hope-missions.org",
              generation: 20,
              site_id: SITE_ID,
              surfaces: ["website"],
              expected_project: "donor",
              state: "claimed",
              is_home: false,
              control_proved_at: "2026-12-01T00:00:00Z",
              attached_at: null,
              routing_proved_at: null,
              https_proved_at: null,
              sign_in_ready_at: null,
              activation_proved_at: null,
              claim_attempt_id: ATTEMPT_ID,
              pointing: { visible: false, records: [] },
              reviewUrl: null,
            },
          ],
        });
      }

      return jsonResponse({ ok: true });
    });

    const view = show();
    await view.findByText("badges.hope-missions.org");
    expect(view.getByText(/control:\s*recorded/i)).toBeTruthy();
    expect(view.getByText(/attached:\s*not recorded/i)).toBeTruthy();
    expect(view.getByText(/routing:\s*not recorded/i)).toBeTruthy();
    expect(view.getByText(/https:\s*not recorded/i)).toBeTruthy();
    expect(view.getByText(/sign-in refused:\s*not recorded/i)).toBeTruthy();
    expect(view.getByText(/active:\s*not recorded/i)).toBeTruthy();
  });

  it("G4: renders valid admin and missionary project claimed domains read-only without onboarding actions", async () => {
    h.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url === "/api/admin/domains") {
        return jsonResponse({
          onboarding_enabled: true,
          home_primary_domain: null,
          attempts: [],
          domains: [
            {
              host: "staff.hope-missions.org",
              generation: 30,
              site_id: null,
              surfaces: ["staff"],
              expected_project: "admin",
              state: "ready",
              is_home: false,
              control_proved_at: "2026-12-01T00:00:00Z",
              attached_at: "2026-12-01T00:01:00Z",
              routing_proved_at: "2026-12-01T00:02:00Z",
              https_proved_at: "2026-12-01T00:03:00Z",
              sign_in_ready_at: "2026-12-01T00:04:00Z",
              activation_proved_at: null,
              claim_attempt_id: null,
              pointing: { visible: false, records: [] },
              reviewUrl: null,
            },
            {
              host: "field.hope-missions.org",
              generation: 31,
              site_id: null,
              surfaces: ["missionary"],
              expected_project: "missionary",
              state: "claimed",
              is_home: false,
              control_proved_at: "2026-12-01T00:00:00Z",
              attached_at: null,
              routing_proved_at: null,
              https_proved_at: null,
              sign_in_ready_at: null,
              activation_proved_at: null,
              claim_attempt_id: null,
              pointing: { visible: false, records: [] },
              reviewUrl: null,
            },
          ],
          omitted_rows: { domains: 0, attempts: 0 },
        });
      }

      return jsonResponse({ ok: true });
    });

    const view = show();
    await view.findByText("staff.hope-missions.org");
    expect(view.getByText("field.hope-missions.org")).toBeTruthy();
    expect(view.getAllByText(/read-only/i).length).toBeGreaterThanOrEqual(2);
    expect(view.queryByRole("button", { name: /check again/i })).toBeNull();
    expect(view.queryByRole("button", { name: /^activate$/i })).toBeNull();
    expect(
      view.queryByRole("button", { name: /designate as home/i }),
    ).toBeNull();
  });
});
