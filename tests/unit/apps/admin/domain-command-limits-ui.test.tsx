// @vitest-environment jsdom
import { cleanup, fireEvent, render, within } from "@testing-library/react";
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
import { OperatorDomainsPanel } from "../../../../apps/admin/app/(operator)/operator/operator-domains-panel";
import {
  QueryClient,
  QueryClientProvider,
} from "../../../../apps/admin/node_modules/@tanstack/react-query/build/modern/index.js";

const send = vi.fn<(path: string, init: RequestInit) => Promise<Response>>();

const TENANT_A = "00000000-0000-4000-8000-0000000000a1";
const SITE_ID = "00000000-0000-4000-8000-00000000c0c1";
const ATTEMPT_ID = "00000000-0000-4000-8000-00000000d0d1";
const LEGACY_ATTEMPT_ID = "00000000-0000-4000-8000-00000000d0d2";
const ALL = ["website", "donor_account", "staff", "missionary"];

function futureIso(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * 86_400_000).toISOString();
}

function jsonResponse(body: unknown, status = 200) {
  return Response.json(body, { status });
}

function attempt(id: string, host: string, surfaces: string[]) {
  return {
    id,
    environment: "production",
    host,
    site_id: SITE_ID,
    surfaces,
    expected_project: "donor",
    challenge_record_name: `_asym-verify.${host}`,
    challenge_token: `asym-verify=${"a".repeat(64)}`,
    attempt_status: "pending",
    last_checked_at: null,
    expires_at: futureIso(7),
    created_at: "2026-12-01T00:00:00Z",
  };
}

function withoutProject(record: ReturnType<typeof attempt>) {
  return Object.fromEntries(
    Object.entries(record).filter(([key]) => key !== "expected_project"),
  );
}

function domain(
  host: string,
  state: "claimed" | "ready" | "active",
  surfaces: string[],
) {
  const proved = state === "claimed" ? null : "2026-12-01T00:04:00Z";

  return {
    host,
    generation: 10,
    site_id: SITE_ID,
    surfaces,
    expected_project: "donor",
    state,
    is_home: false,
    control_proved_at: "2026-12-01T00:00:00Z",
    attached_at: "2026-12-01T00:01:00Z",
    attached_by: null,
    routing_proved_at: proved,
    https_proved_at: proved,
    sign_in_ready_at: proved,
    refusals_check: proved ? { result: "passed", observed_at: proved } : null,
    activation_proved_at: state === "active" ? "2026-12-01T00:05:00Z" : null,
    claim_attempt_id: ATTEMPT_ID,
    pointing: { visible: true, records: [] },
    reviewUrl: state === "active" ? `https://${host}/` : null,
  };
}

const STATE = {
  onboarding_enabled: true,
  home_primary_domain: null,
  attempts: [
    attempt(ATTEMPT_ID, "give.hope-missions.org", ["website"]),
    attempt(LEGACY_ATTEMPT_ID, "legacy.hope-missions.org", ALL),
  ],
  domains: [
    domain("ready.hope-missions.org", "ready", ["website"]),
    domain("active.hope-missions.org", "active", ["website"]),
    domain("home.hope-missions.org", "ready", ALL),
  ],
  omitted_rows: { domains: 0, attempts: 0 },
};

beforeEach(() => {
  send.mockReset();

  const request: typeof fetch = (input, init) => {
    const path = z.string().parse(input);

    if (
      !/^\/api\/(?:admin|operator)\/domains(?:\?|$)/.test(path) ||
      init?.cache !== "no-store"
    ) {
      throw new Error("Unexpected domain request");
    }

    return send(path, init);
  };

  vi.stubGlobal("fetch", request);
});

afterEach(() => vi.unstubAllGlobals());

describe("the domain screens offer only website names (AL-2671 N5 part 2 PR 1b, test 9)", () => {
  let client: QueryClient;

  beforeEach(() => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    cleanup();
    client.clear();
  });

  function showSection(state: unknown = STATE) {
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      if ((init?.method ?? "GET") === "GET" && url === "/api/admin/domains") {
        return jsonResponse(state);
      }

      return jsonResponse({ ok: true });
    });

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

  it("Sites offers no surface choice and adds a name for the website only", async () => {
    const view = showSection();
    await view.findByText("give.hope-missions.org");
    expect(view.queryByRole("checkbox")).toBeNull();
    fireEvent.change(view.getByLabelText(/domain name/i), {
      target: { value: "new.hope-missions.org" },
    });
    fireEvent.click(view.getByRole("button", { name: /add domain/i }));
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        "/api/admin/domains",
        expect.objectContaining({ method: "POST" }),
      ),
    );

    const request = send.mock.calls.find(
      ([url, call]) => url === "/api/admin/domains" && call?.method === "POST",
    );

    assert.isDefined(request);
    const body = z.string().parse(request[1].body);
    expect(JSON.parse(body)).toHaveProperty("surfaces", ["website"]);
  });

  it("Sites shows no home designation, even for a ready name that serves every surface", async () => {
    const view = showSection();
    await view.findByText("home.hope-missions.org");
    expect(view.queryByRole("button", { name: /designate/i })).toBeNull();
    expect(view.queryByText(/designate/i)).toBeNull();
  });

  it("Sites shows a legacy domain's state and read-only status without a Home badge", async () => {
    const host = "legacy.hope-missions.org";

    const view = showSection({
      ...STATE,
      home_primary_domain: host,
      attempts: [],
      domains: [
        { ...domain(host, "active", ALL), is_home: true, reviewUrl: null },
      ],
    });

    await view.findByText(host);
    expect(view.getByText("active")).toBeTruthy();
    expect(view.getByText("Read-only")).toBeTruthy();
    expect(view.queryByText("Home")).toBeNull();
  });

  it("Sites disables Check and Cancel for an attempt Core no longer supports, and keeps them for a website attempt", async () => {
    const view = showSection();
    await view.findByText("legacy.hope-missions.org");

    const supported = within(
      view.getByRole("group", {
        name: "Verification for give.hope-missions.org",
      }),
    );

    const legacy = within(
      view.getByRole("group", {
        name: "Verification for legacy.hope-missions.org",
      }),
    );

    for (const name of [/check again/i, /cancel/i]) {
      expect(supported.getByRole("button", { name })).toHaveProperty(
        "disabled",
        false,
      );
      expect(legacy.getByRole("button", { name })).toHaveProperty(
        "disabled",
        true,
      );
    }
  });

  it("Sites disables Check and Cancel for a website attempt whose project the read does not show, rather than reading it as the website's", async () => {
    const view = showSection({
      ...STATE,
      attempts: [
        withoutProject(
          attempt(ATTEMPT_ID, "give.hope-missions.org", ["website"]),
        ),
      ],
    });

    await view.findByText("give.hope-missions.org");

    const unknown = within(
      view.getByRole("group", {
        name: "Verification for give.hope-missions.org",
      }),
    );

    for (const name of [/check again/i, /cancel/i]) {
      expect(unknown.getByRole("button", { name })).toHaveProperty(
        "disabled",
        true,
      );
    }
  });

  it("Mission Control's operator panel disables Check TXT for a website attempt whose project the read does not show", async () => {
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_A}`
      ) {
        return jsonResponse({
          ...STATE,
          tenant_status: "active",
          sites: [],
          attempts: [
            withoutProject(
              attempt(ATTEMPT_ID, "give.hope-missions.org", ["website"]),
            ),
          ],
          domains: [],
        });
      }

      return jsonResponse({ ok: true });
    });
    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));
    await view.findByText("give.hope-missions.org");
    expect(view.getByRole("button", { name: /check txt/i })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("Sites shows the refusal proof only for a name whose latest refusals check passed, a failed latest check with its time and never as done, and gives an older active name with no refusals check a neutral label", async () => {
    const failedAt = "2026-12-03T09:30:00.123456+00:00";

    const view = showSection({
      ...STATE,
      attempts: [],
      domains: [
        domain("checked.hope-missions.org", "active", ["website"]),
        {
          ...domain("failed.hope-missions.org", "active", ["website"]),
          refusals_check: { result: "failed", observed_at: failedAt },
        },
        {
          ...domain("older.hope-missions.org", "active", ["website"]),
          refusals_check: null,
        },
      ],
    });

    await view.findByText("older.hope-missions.org");
    expect(view.getAllByText(/sign-in refused: recorded/i)).toHaveLength(1);
    expect(
      view.getAllByText(/earlier readiness check: recorded/i),
    ).toHaveLength(1);

    const failed = view.getAllByText(/sign-in refusal check failed/i, {
      selector: ".sr-only",
    });

    expect(failed).toHaveLength(1);
    expect(failed[0]?.textContent).not.toMatch(/recorded/i);

    const when = view.container.querySelectorAll(
      `time[datetime="${failedAt}"]`,
    );

    expect(when).toHaveLength(1);
    expect(when[0]?.parentElement?.textContent).toMatch(
      /sign-in refusal check failed/i,
    );
  });

  it("Sites shows proof status until activation, then links the active name to https://<host>/ and never to /admin", async () => {
    const view = showSection();
    await view.findByText("active.hope-missions.org");
    const links = view.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "https://active.hope-missions.org/",
    ]);
    expect(view.getAllByText(/sign-in refused: recorded/i)).toHaveLength(3);
  });

  it("Mission Control's operator panel starts a first name for the website only and shows no first-home designation", async () => {
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_A}`
      ) {
        return jsonResponse({
          ...STATE,
          tenant_status: "active",
          sites: [
            {
              id: SITE_ID,
              name: "Default Site",
              is_default: true,
              status: "active",
              primary_domain: null,
            },
          ],
          attempts: [],
          domains: [domain("home.hope-missions.org", "ready", ALL)],
        });
      }

      return jsonResponse({ ok: true });
    });
    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));
    await view.findByText("home.hope-missions.org");
    expect(view.getByText("Status: active")).toBeTruthy();
    expect(view.queryByText(/^Home:/i)).toBeNull();
    expect(view.queryByText(/first home/i)).toBeNull();
    expect(view.queryByRole("button", { name: /designate/i })).toBeNull();
  });

  it("keeps the first challenge unavailable when a legacy home is omitted from the operator's domain list", async () => {
    send.mockResolvedValueOnce(
      jsonResponse({
        ...STATE,
        tenant_status: "active",
        home_primary_domain: "legacy.hope-missions.org",
        sites: [],
        attempts: [],
        domains: [],
        omitted_rows: { domains: 1, attempts: 0 },
      }),
    );

    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));
    await view.findByText("Status: active");
    expect(
      view.queryByRole("button", { name: /start first challenge/i }),
    ).toBeNull();
    expect(view.queryByText(/legacy\.hope-missions\.org/i)).toBeNull();
  });

  it("Mission Control's operator panel sends website-only surfaces when it starts the first challenge, and disables Check TXT for an unsupported attempt", async () => {
    send.mockImplementation(async (url: string, init?: RequestInit) => {
      if (
        (init?.method ?? "GET") === "GET" &&
        url === `/api/operator/domains?tenantId=${TENANT_A}`
      ) {
        return jsonResponse({
          ...STATE,
          tenant_status: "active",
          sites: [
            {
              id: SITE_ID,
              name: "Default Site",
              is_default: true,
              status: "active",
              primary_domain: null,
            },
          ],
          attempts: [
            attempt(LEGACY_ATTEMPT_ID, "legacy.hope-missions.org", ALL),
          ],
          domains: [],
        });
      }

      return jsonResponse({ ok: true });
    });
    const view = render(<OperatorDomainsPanel />);
    fireEvent.change(view.getByLabelText(/organization id/i), {
      target: { value: TENANT_A },
    });
    fireEvent.click(view.getByRole("button", { name: /load domains/i }));
    await view.findByText("legacy.hope-missions.org");
    expect(view.getByRole("button", { name: /check txt/i })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.change(view.getByLabelText(/first host/i), {
      target: { value: "first.hope-missions.org" },
    });
    fireEvent.change(view.getByLabelText(/^reason$/i), {
      target: { value: "First website name" },
    });
    fireEvent.click(
      view.getByRole("button", { name: /start first challenge/i }),
    );
    await vi.waitFor(() =>
      expect(send).toHaveBeenCalledWith(
        "/api/operator/domains",
        expect.objectContaining({ method: "POST" }),
      ),
    );

    const request = send.mock.calls.find(
      ([url, call]) =>
        url === "/api/operator/domains" && call?.method === "POST",
    );

    assert.isDefined(request);
    const body = z.string().parse(request[1].body);
    expect(JSON.parse(body)).toHaveProperty("surfaces", ["website"]);
  });
});
