import { z } from "zod";
import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { GET, POST } from "../../../packages/api/src/auth/doorway";
import {
  newLandingId,
  newLinkSecrets,
} from "../../../packages/api/src/auth/link-seal";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-doorway-key");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://doorway.example.test");
});

const unexpected: string[] = [];

const store = vi.hoisted(() => ({
  press: vi.fn(),
  read: vi.fn(),
  confirmation: vi.fn(),
  origin: vi.fn(),
}));

const TENANT = "1f1e2d3c-4b5a-4968-8776-655443322110";
const HOST = "app.asymmetric.al";
const ORIGIN = `https://${HOST}`;

const route = (selector: string) => ({ params: Promise.resolve({ selector }) });

function request(
  selector: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
) {
  return new Request(`${ORIGIN}/admin/auth/link/${selector}`, {
    method: init.method ?? "GET",
    headers: { host: HOST, "x-asym-role-class": "staff", ...init.headers },
    body: init.body,
  });
}

async function pageCsrf(selector: string): Promise<string> {
  const page = await GET(request(selector, {}), route(selector));

  const line = page.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith("asym_doorway_csrf="));

  assert.isDefined(line);

  const [value] = line.slice("asym_doorway_csrf=".length).split(";");
  assert.isDefined(value);

  return value;
}

function press(
  selector: string,
  fields: Record<string, string>,
  cookies: Record<string, string>,
) {
  return POST(
    request(selector, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/x-www-form-urlencoded",
        cookie: Object.entries(cookies)
          .map(([name, value]) => `${name}=${value}`)
          .join("; "),
      },
      body: new URLSearchParams(fields).toString(),
    }),
    route(selector),
  );
}

function changedLastCharacter(value: string): string {
  return value.slice(0, -1) + (value.endsWith("A") ? "B" : "A");
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const query = new Request(input, init);

      if (
        query.method === "POST" &&
        query.headers.get("apikey") === "fixture-doorway-key"
      ) {
        const base = "https://doorway.example.test/rest/v1/rpc/";

        const args = z
          .looseObject({ p_selector: z.string() })
          .parse(await query.json());

        if (query.url === `${base}protected_link_origin`) {
          return Response.json([await store.origin(args.p_selector)]);
        }

        if (query.url === `${base}press_protected_link`) {
          return Response.json(await store.press(args));
        }

        if (query.url === `${base}read_protected_landing`) {
          return Response.json(await store.read(args));
        }

        if (query.url === `${base}open_login_confirmation`) {
          return Response.json(await store.confirmation(args));
        }
      }

      unexpected.push(query.url);
      throw new Error("Unexpected doorway read");
    },
  );
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");

  for (const fn of Object.values(store)) {
    fn.mockReset();
  }

  store.origin.mockResolvedValue({
    tenant_id: TENANT,
    host: HOST,
    surface: "staff",
  });
  store.press.mockResolvedValue({ status: "refused" });
  store.read.mockResolvedValue({ status: "gone" });
  store.confirmation.mockResolvedValue({ status: "refused" });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  assert.deepEqual(unexpected.splice(0), []);
});

const mismatches: readonly (readonly [
  string,
  (cookie: string, other: string) => string,
])[] = [
  ["another doorway page's token", (_cookie, other) => other],
  ["the cookie's token with its last character changed", changedLastCharacter],
  ["the cookie's token with one character more", (cookie) => `${cookie}A`],
  [
    "the cookie's token cut short by one character",
    (cookie) => cookie.slice(0, -1),
  ],
];

describe("AL-2671 A-G9: the doorway's form CSRF value must equal its CSRF cookie, not merely be present beside it", () => {
  it.each(mismatches)(
    "refuses a redeem press whose form value is %s, with 403, before it reads the link or presses",
    async (_label, sentFor) => {
      const { selector, verifier } = newLinkSecrets();
      const kept = await pageCsrf(selector);
      const other = await pageCsrf(newLinkSecrets().selector);
      const sent = sentFor(kept, other);
      expect(sent).not.toBe(kept);

      const response = await press(
        selector,
        { csrf: sent, step: "redeem", verifier },
        { asym_doorway_csrf: kept },
      );

      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe(
        "private, no-store, no-transform, max-age=0",
      );
      expect(store.origin).not.toHaveBeenCalled();
      expect(store.press).not.toHaveBeenCalled();
      expect(store.confirmation).not.toHaveBeenCalled();
    },
  );

  it.each(mismatches)(
    "refuses a landing step whose form value is %s, with 403, before it reads the landing",
    async (_label, sentFor) => {
      const { selector } = newLinkSecrets();
      const kept = await pageCsrf(selector);
      const other = await pageCsrf(newLinkSecrets().selector);

      const response = await press(
        selector,
        { csrf: sentFor(kept, other), step: "password", password: "a phrase" },
        { asym_doorway_csrf: kept, asym_landing: newLandingId() },
      );

      expect(response.status).toBe(403);
      expect(store.origin).not.toHaveBeenCalled();
      expect(store.read).not.toHaveBeenCalled();
      expect(store.confirmation).not.toHaveBeenCalled();
    },
  );

  it("passes a press whose form value equals its cookie on to the link store", async () => {
    const { selector, verifier } = newLinkSecrets();
    const kept = await pageCsrf(selector);

    const response = await press(
      selector,
      { csrf: kept, step: "redeem", verifier },
      { asym_doorway_csrf: kept },
    );

    expect(response.status).toBe(410);
    expect(store.origin).toHaveBeenCalledWith(selector);
    expect(store.press).toHaveBeenCalledOnce();
    expect(store.confirmation).not.toHaveBeenCalled();
  });

  it("passes a landing step whose form value equals its cookie on to the landing read", async () => {
    const { selector } = newLinkSecrets();
    const kept = await pageCsrf(selector);

    const response = await press(
      selector,
      { csrf: kept, step: "password", password: "a phrase" },
      { asym_doorway_csrf: kept, asym_landing: newLandingId() },
    );

    expect(response.status).toBe(410);
    expect(store.read).toHaveBeenCalledTimes(2);
    expect(store.confirmation).toHaveBeenCalledOnce();
    expect(store.confirmation.mock.calls[0]).toEqual(store.read.mock.calls[0]);
    expect(store.read.mock.calls[1]).toEqual(store.read.mock.calls[0]);
  });
});
