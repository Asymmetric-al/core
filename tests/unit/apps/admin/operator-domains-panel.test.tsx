// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";
import { OperatorDomainsPanel } from "../../../../apps/admin/app/(operator)/operator/operator-domains-panel";
import {
  NOT_CONFIRMED,
  READ_FAILED_TOO,
} from "../../../../apps/admin/features/mission-control/unconfirmed-write-alert";
import { forgetUnconfirmedWrites } from "../../../../apps/admin/features/mission-control/use-reread-after-unknown";

const send = vi.fn<(path: string, init: RequestInit) => Promise<Response>>();

const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const SITE_A = "00000000-0000-4000-8000-00000000c0c1";
const ATTEMPT_A = "00000000-0000-4000-8000-00000000d0d1";

function jsonResponse(body: unknown, status = 200) {
  return Response.json(body, { status });
}

beforeEach(() => {
  send.mockReset();

  const request: typeof fetch = (input, init) => {
    const path = z.string().parse(input);

    if (
      !/^\/api\/operator\/domains(?:\?|\/(?:attach|check)$|$)/.test(path) ||
      init?.cache !== "no-store"
    ) {
      throw new Error("Unexpected domain request");
    }

    return send(path, init);
  };

  vi.stubGlobal("fetch", request);
});

afterEach(() => vi.unstubAllGlobals());

describe("N5 PR 1 operator domain onboarding panel", () => {
  afterEach(() => {
    cleanup();
    forgetUnconfirmedWrites();
  });

  it("loads an organization on demand and invokes /api/operator/domains endpoints without unsolicited mount fetches", async () => {
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_A}`
      ) {
        return jsonResponse({
          onboarding_enabled: true,
          tenant_status: "active",
          home_primary_domain: null,
          sites: [
            {
              id: SITE_A,
              name: "Default Site",
              is_default: true,
              status: "active",
              primary_domain: null,
            },
          ],
          attempts: [],
          domains: [
            {
              host: "first.hope-missions.org",
              generation: 51,
              site_id: SITE_A,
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
              claim_attempt_id: ATTEMPT_A,
              pointing: { visible: false, records: [] },
              reviewUrl: null,
            },
          ],
          omitted_rows: { domains: 0, attempts: 0 },
        });
      }

      if (init?.method === "POST" && url === "/api/operator/domains/attach") {
        return jsonResponse({
          domain: {
            host: "first.hope-missions.org",
            tenant_id: TENANT_A,
            generation: 51,
            surfaces: ["website"],
            site_id: SITE_A,
            expected_project: "donor",
            control_proved_at: "2026-12-01T00:00:00Z",
            attached_at: "2026-12-01T00:01:00Z",
            attached_by: null,
            routing_proved_at: null,
            https_proved_at: null,
            sign_in_ready_at: null,
            activation_proved_at: null,
            activation_proved_by: null,
            state: "claimed",
            claim_attempt_id: ATTEMPT_A,
          },
        });
      }

      return jsonResponse({ ok: true });
    });

    const view = render(<OperatorDomainsPanel />);
    expect(send).not.toHaveBeenCalled();

    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));

    await view.findByText("first.hope-missions.org");
    expect(view.getByText(/awaiting manual attachment/i)).toBeTruthy();

    fireEvent.change(view.getByLabelText(/attachment reason/i), {
      target: { value: "Attached manually in Vercel donor project" },
    });
    fireEvent.click(
      view.getByRole("button", { name: /record manual attachment/i }),
    );

    await waitFor(() => {
      expect(send).toHaveBeenCalledWith(
        "/api/operator/domains/attach",
        expect.objectContaining({ method: "POST" }),
      );
    });
  });

  it("A5: shows only the plain closed notice with zero onboarding action controls when onboarding_enabled is false", async () => {
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_A}`
      ) {
        return jsonResponse({
          onboarding_enabled: false,
          tenant_status: "active",
          home_primary_domain: null,
          sites: [
            {
              id: SITE_A,
              name: "Default Site",
              is_default: true,
              status: "active",
              primary_domain: null,
            },
          ],
          attempts: [],
          domains: [],
          omitted_rows: { domains: 0, attempts: 0 },
        });
      }

      return jsonResponse({ ok: true });
    });

    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));

    await expect(
      view.findByText(
        "Domain onboarding is not enabled for this organization yet.",
      ),
    ).resolves.toBeTruthy();
    expect(
      view.queryByRole("button", { name: /start first challenge/i }),
    ).toBeNull();
    expect(view.queryByRole("button", { name: /check txt/i })).toBeNull();
    expect(
      view.queryByRole("button", { name: /record manual attachment/i }),
    ).toBeNull();
    expect(view.queryByRole("button", { name: /check proofs/i })).toBeNull();
    expect(
      view.queryByRole("button", { name: /designate first home/i }),
    ).toBeNull();
  });

  it("A8: shows an omission notice when operator read omits unparseable stored rows", async () => {
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_A}`
      ) {
        return jsonResponse({
          onboarding_enabled: true,
          tenant_status: "active",
          home_primary_domain: null,
          sites: [],
          attempts: [],
          domains: [],
          omitted_rows: { domains: 1, attempts: 0 },
        });
      }

      return jsonResponse({ ok: true });
    });

    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));

    await expect(
      view.findByText(/could not be displayed/i),
    ).resolves.toBeTruthy();
  });

  it("B2: clears the previously loaded organization immediately when loading a different organization fails so actions cannot target the wrong org", async () => {
    const TENANT_B = "00000000-0000-4000-8000-0000000000b2";
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_A}`
      ) {
        return jsonResponse({
          onboarding_enabled: true,
          tenant_status: "active",
          home_primary_domain: null,
          sites: [
            {
              id: SITE_A,
              name: "Org A Site",
              is_default: true,
              status: "active",
              primary_domain: null,
            },
          ],
          attempts: [],
          domains: [],
          omitted_rows: { domains: 0, attempts: 0 },
        });
      }

      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_B}`
      ) {
        return jsonResponse({ error: "Organization B not found." }, 404);
      }

      return jsonResponse({ ok: true });
    });

    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));
    await view.findByRole("button", { name: /start first challenge/i });

    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_B },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));

    await expect(
      view.findByText("Organization B not found."),
    ).resolves.toBeTruthy();
    expect(
      view.queryByRole("button", { name: /start first challenge/i }),
    ).toBeNull();
    expect(view.queryByText(/status: active/i)).toBeNull();
  });

  it("B3: keeps the action result alert visible after the reload that follows Check proofs", async () => {
    let getCount = 0;
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_A}`
      ) {
        getCount += 1;

        return jsonResponse({
          onboarding_enabled: true,
          tenant_status: "active",
          home_primary_domain: null,
          sites: [],
          attempts: [],
          domains: [
            {
              host: "first.hope-missions.org",
              generation: 51,
              site_id: SITE_A,
              surfaces: ["website"],
              expected_project: "donor",
              state: "claimed",
              is_home: false,
              control_proved_at: "2026-12-01T00:00:00Z",
              attached_at: "2026-12-01T00:01:00Z",
              routing_proved_at: null,
              https_proved_at: null,
              sign_in_ready_at: null,
              activation_proved_at: null,
              claim_attempt_id: ATTEMPT_A,
              pointing: { visible: true, records: [] },
              reviewUrl: null,
            },
          ],
          omitted_rows: { domains: 0, attempts: 0 },
        });
      }

      if (init?.method === "POST" && url === "/api/operator/domains/check") {
        return jsonResponse({
          ok: false,
          status: 200,
          missingProof: "https",
          code: "HTTPS_PROOF_MISSING",
          message:
            "HTTPS certificate and front routing probe did not verify yet.",
        });
      }

      return jsonResponse({ ok: true });
    });

    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));
    await view.findByRole("button", { name: /check proofs/i });

    fireEvent.click(view.getByRole("button", { name: /check proofs/i }));

    await waitFor(() => {
      expect(getCount).toBe(2);
    });
    expect(
      view.getByText(
        "HTTPS certificate and front routing probe did not verify yet.",
      ),
    ).toBeTruthy();
  });

  it("B6(T34): renders no first-home designation, even for a ready name that serves every surface, because Core never makes an organization's name its home", async () => {
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_A}`
      ) {
        return jsonResponse({
          onboarding_enabled: true,
          tenant_status: "active",
          home_primary_domain: null,
          sites: [],
          attempts: [],
          domains: [
            {
              host: "web-only.hope-missions.org",
              generation: 60,
              site_id: SITE_A,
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
              claim_attempt_id: ATTEMPT_A,
              pointing: { visible: true, records: [] },
              reviewUrl: null,
            },
            {
              host: "full-home.hope-missions.org",
              generation: 61,
              site_id: SITE_A,
              surfaces: ["website", "donor_account", "staff", "missionary"],
              expected_project: "donor",
              state: "ready",
              is_home: false,
              control_proved_at: "2026-12-01T00:00:00Z",
              attached_at: "2026-12-01T00:01:00Z",
              routing_proved_at: "2026-12-01T00:02:00Z",
              https_proved_at: "2026-12-01T00:03:00Z",
              sign_in_ready_at: "2026-12-01T00:04:00Z",
              activation_proved_at: null,
              claim_attempt_id: ATTEMPT_A,
              pointing: { visible: true, records: [] },
              reviewUrl: null,
            },
          ],
          omitted_rows: { domains: 0, attempts: 0 },
        });
      }

      return jsonResponse({ ok: true });
    });

    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));

    await view.findByText("web-only.hope-missions.org");
    expect(
      view.queryAllByRole("button", { name: /designate first home/i }),
    ).toHaveLength(0);
  });

  it("G3: hides loaded organization actions immediately when the Organization ID input is edited without loading", async () => {
    const TENANT_B = "00000000-0000-4000-8000-0000000000b2";
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_A}`
      ) {
        return jsonResponse({
          onboarding_enabled: true,
          tenant_status: "active",
          home_primary_domain: null,
          sites: [
            {
              id: SITE_A,
              name: "Org A Site",
              is_default: true,
              status: "active",
              primary_domain: null,
            },
          ],
          attempts: [],
          domains: [],
          omitted_rows: { domains: 0, attempts: 0 },
        });
      }

      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_B}`
      ) {
        return jsonResponse({
          onboarding_enabled: true,
          tenant_status: "active",
          home_primary_domain: null,
          sites: [
            {
              id: "00000000-0000-4000-8000-00000000c0c2",
              name: "Org B Site",
              is_default: true,
              status: "active",
              primary_domain: null,
            },
          ],
          attempts: [],
          domains: [],
          omitted_rows: { domains: 0, attempts: 0 },
        });
      }

      return jsonResponse({ ok: true });
    });

    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));
    await view.findByRole("button", { name: /start first challenge/i });

    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_B },
    });

    expect(
      view.queryByRole("button", { name: /start first challenge/i }),
    ).toBeNull();
    expect(view.queryByText(/status: active/i)).toBeNull();

    fireEvent.click(view.getByRole("button", { name: /load domains/i }));
    await view.findByRole("button", { name: /start first challenge/i });
  });

  it("UI-112: names the Organization ID field, sends no read, for an incomplete ID, then loads the corrected exact ID", async () => {
    send.mockImplementation(async (url: string) => {
      if (url === `/api/operator/domains?tenantId=${TENANT_A}`) {
        return jsonResponse({
          onboarding_enabled: false,
          tenant_status: "active",
          home_primary_domain: null,
          sites: [],
          attempts: [],
          domains: [],
          omitted_rows: { domains: 0, attempts: 0 },
        });
      }

      return jsonResponse(
        {
          error: "A valid tenantId query parameter is required.",
          code: "INVALID_INPUT",
          requestId: "synthetic",
        },
        400,
      );
    });

    const view = render(<OperatorDomainsPanel />);
    const field = view.getByLabelText(/organization id/i);

    fireEvent.change(field, { target: { value: TENANT_A.slice(0, -1) } });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));

    const said = await view.findByText("Enter the complete organization ID.");

    expect(view.queryByText(/query parameter/i)).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(field.getAttribute("aria-describedby")).toBe(said.id);

    fireEvent.change(field, { target: { value: ` ${TENANT_A} ` } });

    expect(view.queryByText("Enter the complete organization ID.")).toBeNull();
    expect(field.getAttribute("aria-invalid")).toBeNull();

    fireEvent.click(view.getByRole("button", { name: /load domains/i }));
    await view.findByText(
      "Domain onboarding is not enabled for this organization yet.",
    );
    expect(send).toHaveBeenCalledOnce();
  });

  it("clears a prior server error when submitting an incomplete organization ID", async () => {
    send.mockResolvedValue(
      jsonResponse({ error: "Organization not found." }, 404),
    );

    const view = render(<OperatorDomainsPanel />);
    const field = view.getByLabelText(/organization id/i);

    fireEvent.change(field, { target: { value: TENANT_A } });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));
    await view.findByText("Organization not found.");

    fireEvent.change(field, { target: { value: TENANT_A.slice(0, -1) } });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));

    await view.findByText("Enter the complete organization ID.");
    expect(view.queryByText("Organization not found.")).toBeNull();
    expect(send).toHaveBeenCalledOnce();
  });

  it("N7: says that a fenced name is no longer served and offers no check of it", async () => {
    send.mockImplementation(async () =>
      jsonResponse({
        onboarding_enabled: true,
        tenant_status: "active",
        home_primary_domain: null,
        sites: [],
        attempts: [],
        domains: [
          {
            host: "lost.hope-missions.org",
            generation: 80,
            site_id: null,
            surfaces: ["website"],
            expected_project: "donor",
            state: "fenced",
            is_home: false,
            control_proved_at: "2026-12-01T00:00:00Z",
            attached_at: "2026-12-01T00:01:00Z",
            routing_proved_at: "2026-12-01T00:02:00Z",
            https_proved_at: "2026-12-01T00:03:00Z",
            sign_in_ready_at: "2026-12-01T00:04:00Z",
            activation_proved_at: "2026-12-01T00:05:00Z",
            claim_attempt_id: null,
            pointing: { visible: false, records: [] },
            reviewUrl: null,
          },
        ],
        omitted_rows: { domains: 0, attempts: 0 },
      }),
    );

    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));

    await view.findByText(/core no longer serves this name/i);
    expect(view.getByText("fenced")).toBeTruthy();
    expect(view.queryByRole("button", { name: /check proofs/i })).toBeNull();
  });

  const SITE_B = "00000000-0000-4000-8000-00000000c0c2";

  const site = (id: string, name: string, isDefault: boolean) => ({
    id,
    name,
    is_default: isDefault,
    status: "active",
    primary_domain: null,
  });

  const named = (host: string, siteId: string, state: string) => ({
    host,
    generation: 80,
    site_id: siteId,
    surfaces: ["website"],
    expected_project: "donor",
    state,
    is_home: false,
    control_proved_at: "2026-12-01T00:00:00Z",
    attached_at: "2026-12-01T00:01:00Z",
    routing_proved_at: null,
    https_proved_at: null,
    sign_in_ready_at: null,
    activation_proved_at: null,
    claim_attempt_id: null,
    pointing: { visible: false, records: [] },
    reviewUrl: null,
  });

  const pendingFor = (host: string, siteId: string) => ({
    id: ATTEMPT_A,
    environment: "production",
    host,
    site_id: siteId,
    surfaces: ["website"],
    expected_project: "donor",
    challenge_record_name: `_asym-verify.${host}`,
    challenge_token: `asym-verify=${"a".repeat(64)}`,
    attempt_status: "pending",
    last_checked_at: null,
    expires_at: "2099-01-01T00:00:00Z",
    created_at: "2026-12-01T00:00:00Z",
  });

  async function loadDomains(
    domains: ReturnType<typeof named>[],
    options: {
      sites?: ReturnType<typeof site>[];
      attempts?: ReturnType<typeof pendingFor>[];
      omittedDomains?: number;
    } = {},
  ) {
    send.mockImplementation(async (_url, init) =>
      init.method === "POST"
        ? jsonResponse({}, 500)
        : jsonResponse({
            onboarding_enabled: true,
            tenant_status: "active",
            home_primary_domain: null,
            sites: options.sites ?? [
              site(SITE_A, "Main Site", true),
              site(SITE_B, "Second Site", false),
            ],
            attempts: options.attempts ?? [],
            domains,
            omitted_rows: {
              domains: options.omittedDomains ?? 0,
              attempts: 0,
            },
          }),
    );

    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));
    await view.findByText(domains[0]?.host ?? "");

    return view;
  }

  it.each([
    ["the only Site", [named("lost.hope-missions.org", SITE_A, "fenced")]],
    [
      "one Site while another still serves",
      [
        named("lost.hope-missions.org", SITE_B, "fenced"),
        named("live.hope-missions.org", SITE_A, "active"),
      ],
    ],
  ])(
    "N7: starts a successor for the Site that lost its name: %s",
    async (_, domains) => {
      const view = await loadDomains(domains);

      view.getByText(/start successor domain verification/i);
      fireEvent.change(view.getByLabelText(/successor host/i), {
        target: { value: "next.hope-missions.org" },
      });
      fireEvent.change(view.getByLabelText(/^reason$/i), {
        target: { value: "The old name lapsed" },
      });
      fireEvent.click(
        view.getByRole("button", { name: /start successor challenge/i }),
      );

      await waitFor(() => {
        const post = send.mock.calls.find(([, init]) => init.method === "POST");
        assert(post);
        expect(post[0]).toBe("/api/operator/domains");
        expect(JSON.parse(z.string().parse(post[1].body))).toMatchObject({
          host: "next.hope-missions.org",
          siteId: domains[0]?.site_id,
        });
      });
    },
  );

  it.each(["claimed", "ready", "active"])(
    "N7: offers no successor while the Site also has a %s name",
    async (state) => {
      const view = await loadDomains([
        named("lost.hope-missions.org", SITE_A, "fenced"),
        named("next.hope-missions.org", SITE_A, state),
      ]);

      expect(
        view.queryByRole("button", { name: /start .* challenge/i }),
      ).toBeNull();
    },
  );

  it("N7: lets the operator recover a second lost Site while the first has a pending successor", async () => {
    const SITE_C = "00000000-0000-4000-8000-00000000c0c3";

    const view = await loadDomains(
      [
        named("lost-a.hope-missions.org", SITE_A, "fenced"),
        named("lost-b.hope-missions.org", SITE_B, "fenced"),
        named("lost-c.hope-missions.org", SITE_C, "fenced"),
      ],
      {
        sites: [
          site(SITE_A, "Main Site", true),
          site(SITE_B, "Second Site", false),
          { ...site(SITE_C, "Closed Site", false), status: "inactive" },
        ],
        attempts: [pendingFor("next-a.hope-missions.org", SITE_A)],
      },
    );

    view.getByText("Start successor domain verification for Main Site");
    fireEvent.click(view.getByRole("combobox", { name: "Site" }));
    expect(
      view.getAllByRole("option").map((option) => option.textContent),
    ).toEqual(["Main Site", "Second Site"]);

    const second = view.getByRole("option", { name: "Second Site" });
    fireEvent.pointerDown(second, { pointerType: "mouse" });
    fireEvent.click(second);

    await view.findByText(
      "Start successor domain verification for Second Site",
    );
    fireEvent.change(view.getByLabelText(/successor host/i), {
      target: { value: "next-b.hope-missions.org" },
    });
    fireEvent.change(view.getByLabelText(/^reason$/i), {
      target: { value: "The old name lapsed" },
    });
    send.mockRejectedValue(new TypeError("Failed to fetch"));
    fireEvent.click(
      view.getByRole("button", { name: /start successor challenge/i }),
    );

    await view.findByText("The challenge may have been started");
    const post = send.mock.calls.find(([, init]) => init.method === "POST");
    assert(post);
    expect(JSON.parse(z.string().parse(post[1].body))).toMatchObject({
      host: "next-b.hope-missions.org",
      siteId: SITE_B,
    });
  });

  it("N7: offers no Site whose lost name belongs to an inactive Site", async () => {
    const view = await loadDomains(
      [
        named("live.hope-missions.org", SITE_A, "active"),
        named("lost.hope-missions.org", SITE_B, "fenced"),
      ],
      {
        sites: [
          site(SITE_A, "Main Site", true),
          { ...site(SITE_B, "Closed Site", false), status: "inactive" },
        ],
      },
    );

    expect(
      view.queryByRole("button", { name: /start .* challenge/i }),
    ).toBeNull();
  });

  it("N7: offers no Site as lost while an omitted record could be its live name", async () => {
    const view = await loadDomains(
      [named("lost.hope-missions.org", SITE_A, "fenced")],
      { omittedDomains: 1 },
    );

    view.getByText(/can.t tell which Sites need a new name/i);
    expect(
      view.queryByRole("button", { name: /start .* challenge/i }),
    ).toBeNull();
  });

  it("G4: renders valid admin and missionary project domains read-only without operator action buttons", async () => {
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_A}`
      ) {
        return jsonResponse({
          onboarding_enabled: true,
          tenant_status: "active",
          home_primary_domain: null,
          sites: [],
          attempts: [],
          domains: [
            {
              host: "staff.hope-missions.org",
              generation: 70,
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
              generation: 71,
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

    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));

    await view.findByText("staff.hope-missions.org");
    expect(view.getByText("field.hope-missions.org")).toBeTruthy();
    expect(view.getAllByText(/read-only/i).length).toBeGreaterThanOrEqual(2);
    expect(
      view.queryByRole("button", { name: /record manual attachment/i }),
    ).toBeNull();
    expect(view.queryByRole("button", { name: /check proofs/i })).toBeNull();
    expect(
      view.queryByRole("button", { name: /designate first home/i }),
    ).toBeNull();
  });
});

describe("the operator domains panel reads its routes' answers through their schemas, and an unknown outcome holds only its act until a read (AL-2674)", () => {
  const HOST = "first.hope-missions.org";
  const OTHER_HOST = "give.hope-missions.org";

  const UNREAD =
    "The organization’s domains couldn’t be read. Select Load domains to try again.";

  const START_UNKNOWN = "The first challenge may have been started";
  const ATTACH_UNKNOWN = "The attachment may have been recorded";
  const CHECK_UNKNOWN = "The check may have been recorded";

  const ATTACHED = {
    attached_at: "2026-12-01T00:01:00Z",
    pointing: { visible: true, records: [] },
  };

  type Reply = { status?: number; body: unknown } | "offline";

  function domainView(
    overrides: {
      host?: string;
      generation?: number;
      state?: string;
      attached_at?: string;
      pointing?: typeof ATTACHED.pointing;
    } = {},
  ) {
    return {
      host: HOST,
      generation: 51,
      site_id: SITE_A,
      surfaces: ["website"],
      expected_project: "donor",
      state: "claimed",
      is_home: false,
      control_proved_at: "2026-12-01T00:00:00Z",
      attached_at: null,
      attached_by: null,
      routing_proved_at: null,
      https_proved_at: null,
      sign_in_ready_at: null,
      refusals_check: null,
      activation_proved_at: null,
      claim_attempt_id: ATTEMPT_A,
      pointing: { visible: false, records: [] },
      reviewUrl: null,
      ...overrides,
    };
  }

  function attemptRecord() {
    return {
      id: ATTEMPT_A,
      environment: "production",
      host: HOST,
      site_id: SITE_A,
      surfaces: ["website"],
      expected_project: "donor",
      challenge_record_name: `_asym-verify.${HOST}`,
      challenge_token: `asym-verify=${"a".repeat(64)}`,
      attempt_status: "pending",
      last_checked_at: null,
      expires_at: "2099-01-01T00:00:00Z",
      created_at: "2026-12-01T00:00:00Z",
    };
  }

  function domainsRead(domains: unknown[], attempts: unknown[] = []) {
    return {
      body: {
        onboarding_enabled: true,
        tenant_status: "active",
        home_primary_domain: null,
        sites: [
          {
            id: SITE_A,
            name: "Default Site",
            is_default: true,
            status: "active",
            primary_domain: null,
          },
        ],
        domains,
        attempts,
        omitted_rows: { domains: 0, attempts: 0 },
      },
    };
  }

  function serve(reads: Reply[], writes: Record<string, Reply> = {}) {
    let read = 0;
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      const reply =
        (init?.method ?? "GET") === "GET"
          ? reads[Math.min(read++, reads.length - 1)]
          : writes[url];

      if (reply === undefined || reply === "offline") {
        throw new TypeError("Failed to fetch");
      }

      return jsonResponse(reply.body, reply.status ?? 200);
    });
  }

  function readsSent() {
    return send.mock.calls.filter(
      ([, init]) => (init.method ?? "GET") === "GET",
    ).length;
  }

  function loadOrganization(view: ReturnType<typeof render>) {
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));
  }

  function recordAttachment(view: ReturnType<typeof render>) {
    fireEvent.change(view.getByLabelText(/attachment reason/i), {
      target: { value: "Attached in the donor project" },
    });
    fireEvent.click(
      view.getByRole("button", { name: /record manual attachment/i }),
    );
  }

  function startFirstChallenge(view: ReturnType<typeof render>) {
    fireEvent.change(view.getByLabelText(/first host/i), {
      target: { value: HOST },
    });
    fireEvent.change(view.getByLabelText(/^reason$/i), {
      target: { value: "First website name" },
    });
    fireEvent.click(
      view.getByRole("button", { name: /start first challenge/i }),
    );
  }

  afterEach(() => {
    cleanup();
    forgetUnconfirmedWrites();
  });

  it.each<[string, { host: string }]>([
    ["a domain of the wrong shape", { host: "stray.hope-missions.org" }],
    [
      "a domain state the panel does not know",
      domainView({ host: "stray.hope-missions.org", state: "retired" }),
    ],
  ])(
    "says the organization's domains couldn't be read, and shows no domain, when the read gives %s",
    async (_, stray) => {
      serve([
        {
          body: {
            ...domainsRead([]).body,
            domains: [stray],
          },
        },
      ]);
      const view = render(<OperatorDomainsPanel />);
      loadOrganization(view);

      await expect(view.findByText(UNREAD)).resolves.toBeTruthy();
      expect(view.queryByText("stray.hope-missions.org")).toBeNull();
      expect(view.queryByText("retired")).toBeNull();
      expect(view.queryByText(/status: active/i)).toBeNull();
    },
  );

  it.each<[string, Reply]>([
    ["no answer arrives", "offline"],
    ["the answer is not the route's", { body: { domain: { host: HOST } } }],
    ["the server fails without an answer", { status: 502, body: null }],
  ])(
    "an attachment whose outcome is unknown because %s says it may have been recorded, never that it is awaited, and holds only that act until a newer read",
    async (_, reply) => {
      const other = domainView({
        ...ATTACHED,
        host: OTHER_HOST,
        generation: 52,
      });

      serve(
        [
          domainsRead([domainView(), other]),
          "offline",
          domainsRead([domainView(ATTACHED), other]),
        ],
        { "/api/operator/domains/attach": reply },
      );
      const view = render(<OperatorDomainsPanel />);
      loadOrganization(view);
      await view.findByText(/awaiting manual attachment/i);

      recordAttachment(view);

      await expect(view.findByText(ATTACH_UNKNOWN)).resolves.toBeTruthy();
      await expect(view.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
      expect(view.queryByText(/awaiting manual attachment/i)).toBeNull();
      expect(view.getByText(`Attachment: ${NOT_CONFIRMED}`)).toBeTruthy();
      expect(
        view.getByRole("button", { name: /record manual attachment/i }),
      ).toHaveProperty("disabled", true);
      expect(
        view.getByRole("button", { name: /check proofs/i }),
      ).toHaveProperty("disabled", false);
      expect(view.queryByText("Operator action failed.")).toBeNull();

      fireEvent.click(
        view.getByRole("button", { name: "Reload domain status" }),
      );

      await waitFor(() =>
        expect(
          view.getAllByRole("button", { name: /check proofs/i }),
        ).toHaveLength(2),
      );
      expect(view.queryByText(ATTACH_UNKNOWN)).toBeNull();
      expect(view.queryByText(`Attachment: ${NOT_CONFIRMED}`)).toBeNull();
    },
  );

  it("a proof check whose record the route could not confirm says it may have been recorded, not the old state, and keeps that hold across a remount until a newer read", async () => {
    const attached = domainView(ATTACHED);
    serve(
      [
        domainsRead([attached]),
        "offline",
        domainsRead([attached]),
        "offline",
        domainsRead([domainView({ ...ATTACHED, state: "ready" })]),
      ],
      {
        "/api/operator/domains/check": {
          status: 503,
          body: {
            ok: false,
            status: 503,
            code: "CHECK_RECORD_UNCONFIRMED",
            missingProof: "https",
            message:
              "The check finished, but its record was not confirmed. It may still have been saved: reload this domain before you check again.",
          },
        },
      },
    );
    const view = render(<OperatorDomainsPanel />);
    loadOrganization(view);
    fireEvent.click(await view.findByRole("button", { name: /check proofs/i }));

    await expect(view.findByText(CHECK_UNKNOWN)).resolves.toBeTruthy();
    await expect(view.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
    expect(view.getByText(NOT_CONFIRMED)).toBeTruthy();
    expect(view.queryByText("claimed")).toBeNull();
    expect(view.getByRole("button", { name: /check proofs/i })).toHaveProperty(
      "disabled",
      true,
    );
    view.unmount();

    const again = render(<OperatorDomainsPanel />);
    loadOrganization(again);
    await waitFor(() => expect(readsSent()).toBe(4));
    await expect(again.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
    expect(again.getByText(NOT_CONFIRMED)).toBeTruthy();
    expect(again.queryByText("claimed")).toBeNull();

    fireEvent.click(
      again.getByRole("button", { name: "Reload domain status" }),
    );

    await expect(again.findByText("ready")).resolves.toBeTruthy();
    expect(again.queryByText(CHECK_UNKNOWN)).toBeNull();
    expect(again.getByRole("button", { name: /check proofs/i })).toHaveProperty(
      "disabled",
      false,
    );
  });

  it("a TXT check whose outcome is unknown marks that challenge not confirmed and holds its check until a read", async () => {
    serve([domainsRead([], [attemptRecord()]), "offline"], {
      "/api/operator/domains/check": "offline",
    });
    const view = render(<OperatorDomainsPanel />);
    loadOrganization(view);
    fireEvent.click(await view.findByRole("button", { name: /check txt/i }));

    await expect(view.findByText(CHECK_UNKNOWN)).resolves.toBeTruthy();
    await expect(view.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
    expect(view.getByText(NOT_CONFIRMED)).toBeTruthy();
    expect(view.getByRole("button", { name: /check txt/i })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it.each<[string, number, string, string]>([
    [
      "a refused claim",
      409,
      "CLAIM_REFUSED",
      "This name could not be claimed for this organization.",
    ],
    [
      "a DNS lookup that failed before anything was recorded",
      503,
      "DNS_LOOKUP_FAILED",
      "The DNS lookup failed. Try again in a few minutes.",
    ],
  ])(
    "%s keeps the route's words and holds nothing",
    async (_, status, code, message) => {
      serve([domainsRead([], [attemptRecord()])], {
        "/api/operator/domains/check": {
          status,
          body: { ok: false, status, code, missingProof: "control", message },
        },
      });
      const view = render(<OperatorDomainsPanel />);
      loadOrganization(view);
      fireEvent.click(await view.findByRole("button", { name: /check txt/i }));

      await expect(view.findByText(message)).resolves.toBeTruthy();
      expect(view.queryByText(CHECK_UNKNOWN)).toBeNull();
      expect(view.queryByText(NOT_CONFIRMED)).toBeNull();
      await waitFor(() =>
        expect(view.getByRole("button", { name: /check txt/i })).toHaveProperty(
          "disabled",
          false,
        ),
      );
    },
  );

  it.each<[string, unknown]>([
    ["no answer body", null],
    [
      "the route's INTERNAL_ERROR, which may follow a commit",
      {
        error: "Operator domain request failed.",
        code: "INTERNAL_ERROR",
        requestId: "req-1",
      },
    ],
  ])(
    "a first challenge whose 500 has %s says it may have been started and holds Start until a read",
    async (_, body) => {
      serve([domainsRead([]), "offline"], {
        "/api/operator/domains": { status: 500, body },
      });
      const view = render(<OperatorDomainsPanel />);
      loadOrganization(view);
      await view.findByRole("button", { name: /start first challenge/i });

      startFirstChallenge(view);

      await expect(view.findByText(START_UNKNOWN)).resolves.toBeTruthy();
      await expect(view.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
      expect(
        view.getByRole("button", { name: /start first challenge/i }),
      ).toHaveProperty("disabled", true);
      expect(view.queryByText("Operator action failed.")).toBeNull();
      expect(view.queryByText("Operator domain request failed.")).toBeNull();
    },
  );

  it("a first challenge the route resumed says it was resumed, not started", async () => {
    serve([domainsRead([]), domainsRead([], [attemptRecord()])], {
      "/api/operator/domains": {
        status: 201,
        body: { resumed: true, attempt: attemptRecord() },
      },
    });
    const view = render(<OperatorDomainsPanel />);
    loadOrganization(view);
    await view.findByRole("button", { name: /start first challenge/i });

    startFirstChallenge(view);

    await expect(
      view.findByText("Resumed the pending first domain verification."),
    ).resolves.toBeTruthy();
    expect(view.queryByText("Started first domain verification.")).toBeNull();
  });

  it("a read that says stored rows were left out does not release a held act, and says it is still not confirmed", async () => {
    const omitted = domainsRead([domainView()]);

    serve(
      [
        domainsRead([domainView()]),
        {
          body: { ...omitted.body, omitted_rows: { domains: 1, attempts: 0 } },
        },
        domainsRead([domainView(ATTACHED)]),
      ],
      { "/api/operator/domains/attach": "offline" },
    );
    const view = render(<OperatorDomainsPanel />);
    loadOrganization(view);
    await view.findByText(/awaiting manual attachment/i);
    recordAttachment(view);

    await expect(view.findByText(READ_FAILED_TOO)).resolves.toBeTruthy();
    expect(view.getByText(ATTACH_UNKNOWN)).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Reload domain status" }));

    await expect(
      view.findByRole("button", { name: /check proofs/i }),
    ).resolves.toBeTruthy();
    expect(view.queryByText(ATTACH_UNKNOWN)).toBeNull();
  });

  function readsHeldAfterTheFirst() {
    const answers: ((body: unknown) => void)[] = [];
    send.mockImplementation(async (_url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") !== "GET") {
        throw new TypeError("Failed to fetch");
      }

      if (readsSent() === 1) {
        return jsonResponse(domainsRead([domainView()]).body);
      }

      return await new Promise((resolve) => {
        answers.push((body) => resolve(jsonResponse(body)));
      });
    });

    return answers;
  }

  it("keeps Load domains unavailable while the read that follows an unknown act is outstanding", async () => {
    const answers = readsHeldAfterTheFirst();
    const view = render(<OperatorDomainsPanel />);
    loadOrganization(view);
    await view.findByText(/awaiting manual attachment/i);
    recordAttachment(view);
    await waitFor(() => expect(answers).toHaveLength(1));
    await view.findByText(ATTACH_UNKNOWN);

    expect(view.getByRole("button", { name: /load domains/i })).toHaveProperty(
      "disabled",
      true,
    );

    const [answer] = answers;
    assert.isDefined(answer);
    await act(async () => answer(domainsRead([domainView(ATTACHED)]).body));
    await waitFor(() =>
      expect(
        view.getByRole("button", { name: /load domains/i }),
      ).toHaveProperty("disabled", false),
    );
  });

  it("applies no answer for an organization that is no longer selected", async () => {
    const otherTenant = "00000000-0000-4000-8000-0000000000b2";
    const answers = readsHeldAfterTheFirst();
    const view = render(<OperatorDomainsPanel />);
    loadOrganization(view);
    await view.findByText(/awaiting manual attachment/i);
    recordAttachment(view);
    await waitFor(() => expect(answers).toHaveLength(1));

    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: otherTenant },
    });
    const [answer] = answers;
    assert.isDefined(answer);
    await act(async () => answer(domainsRead([domainView(ATTACHED)]).body));
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });

    expect(view.queryByText(/status: active/i)).toBeNull();
    expect(view.queryByRole("button", { name: /check proofs/i })).toBeNull();
  });

  it("Load domains for the same organization is a newer read that releases a held act", async () => {
    serve(
      [
        domainsRead([domainView()]),
        "offline",
        domainsRead([domainView(ATTACHED)]),
      ],
      { "/api/operator/domains/attach": "offline" },
    );
    const view = render(<OperatorDomainsPanel />);
    loadOrganization(view);
    await view.findByText(/awaiting manual attachment/i);
    recordAttachment(view);
    await view.findByText(READ_FAILED_TOO);

    fireEvent.click(view.getByRole("button", { name: /load domains/i }));

    await expect(
      view.findByRole("button", { name: /check proofs/i }),
    ).resolves.toBeTruthy();
    expect(view.queryByText(ATTACH_UNKNOWN)).toBeNull();
  });
});
