import { postgresAdapter } from "../../../../apps/admin/node_modules/@payloadcms/db-postgres/dist/index.js";
import {
  BasePayload,
  buildConfig,
  createPayloadRequest,
} from "../../../../apps/admin/node_modules/payload/dist/index.js";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/**
 * The Web Studio tenant cookie is cleared on sign-out (plan 5.2; AL-2675,
 * WP2b slice C): by the admin app's sign-out route, which every "Sign out"
 * in Mission Control posts to, and by Payload's own logout endpoint under
 * `/web-studio/api`, which Web Studio's "Log out" calls.
 */

const { POST } =
  await import("../../../../apps/admin/app/api/auth/signout/route");

const { PrincipalLinks } =
  await import("../../../../apps/admin/src/cms/collections/principal-links");

const { clearWebStudioTenantOnLogout } =
  await import("../../../../apps/admin/src/cms/auth/web-studio-logout");

const CLEARED =
  /^asym_web_studio_tenant=; Path=\/web-studio; Max-Age=0; HttpOnly; SameSite=[Ss]trict/;

const unexpected = vi.fn(async () => {
  throw new Error("No session to revoke");
});

beforeEach(() => {
  vi.stubGlobal("fetch", unexpected);
});

afterEach(() => {
  vi.unstubAllGlobals();

  if (unexpected.mock.calls.length > 0) {
    throw new Error("Sign-out tried a remote call without a session");
  }
});

describe("signing out of the admin app", () => {
  it("clears the Web Studio cookie on the path it was set for", async () => {
    const response = await POST(
      new Request("http://localhost:3030/api/auth/signout", {
        method: "POST",
        headers: { origin: "http://localhost:3030" },
      }),
    );

    expect(response.status).toBe(200);

    const cleared = response.headers
      .getSetCookie()
      .find((cookie) => cookie.startsWith("asym_web_studio_tenant="));

    expect(cleared).toMatch(CLEARED);
  });

  it("leaves it when the sign-out itself was refused", async () => {
    const response = await POST(
      new Request("http://localhost:3030/api/auth/signout", {
        method: "POST",
        headers: { origin: "https://other.test" },
      }),
    );

    expect(response.status).toBe(403);
    expect(response.headers.getSetCookie().join("\n")).not.toContain(
      "asym_web_studio_tenant",
    );
  });
});

describe("Payload's logout endpoint under /web-studio/api", () => {
  it("clears the Web Studio cookie alongside Payload's own (D-18: WP6 part 2b moves the hook from cms-users to principal-links)", async () => {
    const payload = new BasePayload();
    payload.config = await buildConfig({
      db: postgresAdapter({ pool: {} }),
      collections: [PrincipalLinks],
      secret: "",
      telemetry: false,
    });

    const collection = payload.config.collections.find(
      (entry) => entry.slug === PrincipalLinks.slug,
    );

    assert.isDefined(collection);
    const req = await createPayloadRequest({ payload });
    expect(req.responseHeaders).toBeUndefined();

    await clearWebStudioTenantOnLogout({
      collection,
      context: req.context,
      req,
    });

    expect(req.responseHeaders?.getSetCookie()).toEqual([
      expect.stringMatching(CLEARED),
    ]);
    expect(PrincipalLinks.hooks?.afterLogout).toContain(
      clearWebStudioTenantOnLogout,
    );
  });
});
