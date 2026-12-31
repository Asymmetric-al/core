import { createAuthRequests } from "../../auth/next-auth-request";
import { vi, assert, expect } from "vitest";
import { z } from "zod";

export const USER = "00000000-0000-4000-9000-0000000000d1";
export const TENANT = "00000000-0000-4000-8000-000000000001";
export const ROW = "00000000-0000-4000-8000-0000000000d1";
export const SITE = "00000000-0000-4000-8000-0000000000a1";

const session = Buffer.from(
  JSON.stringify({
    access_token: "portal-fixture",
    refresh_token: "refresh-fixture",
    expires_at: 4_102_444_800,
    token_type: "bearer",
    user: { id: USER },
  }),
).toString("base64url");

export function portalRequest() {
  const requests = createAuthRequests();
  const unexpected: string[] = [];

  const seen = {
    links: vi.fn(),
    assignments: vi.fn(),
    suspended: vi.fn(),
    history: vi.fn(),
  };

  interface PortalState {
    role: "donor" | "staff" | "two" | "none" | "out" | "suspended";
    entry: boolean;
    destination: string | null;
    claimed: boolean;
    entryReturn: string;
    arrival: string | null;
    organization: string | null;
    website: string | null;
    cookies: string[];
    account: { host: string; name: string | null } | null;
    accountSite: string | null;
  }

  const state: PortalState = {
    role: "donor",
    entry: true,
    destination: null,
    claimed: true,
    entryReturn: "",
    arrival: null,
    organization: "Harbor Trust",
    website: null,
    cookies: [],
    account: null,
    accountSite: null,
  };

  let activeFetches = 0;
  let fetchCount = 0;

  function begin() {
    state.role = "donor";
    state.entry = true;
    state.destination = null;
    state.claimed = true;
    state.entryReturn = "";
    state.arrival = null;
    state.organization = "Harbor Trust";
    state.website = null;
    state.cookies = [];
    state.account = null;
    state.accountSite = null;
    activeFetches = 0;
    fetchCount = 0;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        activeFetches += 1;
        fetchCount += 1;

        try {
          const request = new Request(input, init);
          const url = new URL(request.url);
          const path = `${request.method} ${url.pathname}`;
          const params = url.searchParams;
          const tenant = request.headers.get("x-asym-tenant");
          const row = request.headers.get("x-asym-assignment");

          if (request.headers.get("apikey") === "portal-service-key") {
            if (path === "POST /rest/v1/rpc/mail_read_tenant_sender") {
              expect(await request.json()).toEqual({ p_tenant_id: TENANT });

              return Response.json(null);
            }

            if (
              path === "GET /rest/v1/tenants" &&
              params.get("id") === `eq.${TENANT}` &&
              params.get("select") === "name"
            ) {
              return state.organization === null
                ? Response.json({ message: "down" }, { status: 503 })
                : Response.json([{ name: state.organization }]);
            }
          }

          if (
            path === "POST /rest/v1/rpc/organization_account_site" &&
            request.headers.get("apikey") === "portal-service-key" &&
            state.account
          ) {
            assert.deepEqual(await request.json(), { p_tenant_id: TENANT });

            return state.accountSite === "down"
              ? Response.json({ message: "down" }, { status: 400 })
              : Response.json(state.accountSite);
          }

          if (
            url.origin === "http://127.0.0.1:54321" &&
            request.headers.get("apikey") === "test-anon-key"
          ) {
            if (path === "POST /rest/v1/rpc/admit_public_request_v2") {
              const asked = z
                .strictObject({
                  p_host: z.string(),
                  p_path: z.string(),
                })
                .parse(await request.json());

              return Response.json(
                asked.p_host === state.website && asked.p_path === "/"
                  ? [
                      {
                        tenant_id: TENANT,
                        site_id: SITE,
                        release_id: "00000000-0000-4000-8000-000000000a01",
                        generation: 1,
                        listed: true,
                      },
                    ]
                  : [],
              );
            }

            if (
              path === "POST /rest/v1/rpc/resolve_donor_account_name" &&
              state.account
            ) {
              const { p_label: label } = z
                .strictObject({ p_label: z.string() })
                .parse(await request.json());

              assert.isTrue(state.account.host.startsWith(`${label}.`));

              return state.account.name === null
                ? Response.json({ message: "down" }, { status: 400 })
                : Response.json([
                    { tenant_id: TENANT, display_name: state.account.name },
                  ]);
            }

            if (
              path === "POST /rest/v1/rpc/check_website_hand_off" &&
              state.entry
            ) {
              const asked = z
                .strictObject({
                  p_site_id: z.literal(SITE),
                  p_host: z.string().nullable(),
                })
                .parse(await request.json());

              return Response.json([
                {
                  tenant_id: TENANT,
                  host_admitted:
                    asked.p_host !== null && asked.p_host === state.website,
                },
              ]);
            }

            if (
              request.headers.get("authorization") === "Bearer portal-fixture"
            ) {
              if (path === "GET /auth/v1/user") {
                return Response.json({
                  id: USER,
                  email: "donor@example.test",
                });
              }

              if (
                path === "POST /rest/v1/rpc/account_claim_status" &&
                tenant === TENANT &&
                (await request.text()) ===
                  JSON.stringify({ p_tenant_id: TENANT })
              ) {
                return Response.json(
                  state.claimed ? [{ status: "verified" }] : [],
                );
              }

              if (
                path === "GET /rest/v1/profiles" &&
                params.get("user_id") === `eq.${USER}` &&
                params.get("select") === "id"
              ) {
                return Response.json({
                  id: "00000000-0000-4000-8000-0000000000d9",
                });
              }

              const assignment = {
                id: ROW,
                user_id: USER,
                tenant_id: TENANT,
                role: "donor",
                staff_role: null,
                is_tenant_admin: false,
                updated_at: "2026-12-01T00:00:00Z",
              };

              if (
                path ===
                "POST /rest/v1/rpc/current_user_suspended_donor_assignments"
              ) {
                seen.suspended();

                return Response.json(
                  state.role === "suspended" ? [assignment] : [],
                );
              }

              if (path === "POST /rest/v1/rpc/current_user_assignments") {
                seen.assignments();

                if (state.role === "none" || state.role === "suspended") {
                  return Response.json([]);
                }

                if (state.role === "staff") {
                  return Response.json([
                    {
                      ...assignment,
                      role: "staff",
                      staff_role: "development",
                    },
                  ]);
                }

                if (state.role === "two") {
                  return Response.json([
                    assignment,
                    {
                      ...assignment,
                      id: "00000000-0000-4000-8000-0000000000d2",
                      tenant_id: "00000000-0000-4000-8000-000000000002",
                    },
                  ]);
                }

                return Response.json([assignment]);
              }

              if (
                path === "GET /rest/v1/account_links" &&
                row === ROW &&
                tenant === TENANT &&
                params.get("user_id") === `eq.${USER}` &&
                params.get("tenant_id") === `eq.${TENANT}` &&
                params.get("select") === "party_id"
              ) {
                seen.links({
                  userId: USER,
                  tenantId: tenant,
                  assignmentId: row,
                });

                return Response.json(
                  state.destination === null ? [{ party_id: "party" }] : [],
                );
              }

              if (
                path === "POST /rest/v1/rpc/donor_own_record" &&
                row === ROW &&
                tenant === TENANT &&
                state.destination === null
              ) {
                return Response.json([{ id: "donor" }]);
              }

              if (
                path === "POST /rest/v1/rpc/caller_is_platform_operator" &&
                (state.role === "none" ||
                  state.role === "staff" ||
                  state.destination !== null)
              ) {
                return Response.json(
                  state.destination === "/no-access" || state.role === "staff",
                );
              }

              if (
                path === "POST /rest/v1/rpc/caller_has_donor_history" &&
                state.role === "none"
              ) {
                seen.history();

                return Response.json(false);
              }
            }
          }

          unexpected.push(path);
          throw new Error(`Unexpected portal request: ${path}`);
        } finally {
          activeFetches -= 1;
        }
      },
    );
  }

  async function inPortal<T>(render: () => Promise<T>) {
    const cookies = [
      ...(state.role === "out" ? [] : [`sb-127-auth-token=base64-${session}`]),
      ...(state.entry
        ? [
            state.arrival ??
              `asym-entry-site=v1.${SITE}.${Buffer.from(state.entryReturn).toString("base64url")}`,
          ]
        : []),
      ...state.cookies,
    ];

    const host = state.account?.host ?? "localhost:3000";

    const request = new Request(`http://${host}/donor-dashboard`, {
      headers: {
        host,
        "x-forwarded-proto": "http",
        cookie: cookies.join("; "),
        ...(state.account && {
          "x-asym-role-class": "donor",
          "x-asym-account-tenant": TENANT,
        }),
      },
    });

    const answer: T[] = [];
    await requests.inRequest(request, async () => {
      answer.push(await render());

      return new Response(null);
    });
    const [result] = answer;
    assert.isDefined(result);

    return result;
  }

  async function drainFetches(previous = -1): Promise<void> {
    if (activeFetches === 0 && previous === fetchCount) {
      return;
    }

    const current = fetchCount;
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });

    await drainFetches(current);
  }

  async function end() {
    try {
      await requests.settle();
      await drainFetches();
    } finally {
      vi.unstubAllGlobals();
    }

    assert.deepEqual(unexpected.splice(0), []);
  }

  return { begin, end, inPortal, seen, state };
}
