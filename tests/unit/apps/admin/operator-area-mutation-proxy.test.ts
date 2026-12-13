import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { describe, expect, it, vi } from "vitest";

import {
  expectNoSessionRead,
  expectSameAs,
  installProxyHarness,
  useMode,
  MODES,
  OPS,
  request,
  state,
  USER,
} from "./operator-area-proxy-harness";

vi.mock("@asym/database/supabase/config", async () =>
  (await import("./operator-area-proxy-harness")).supabaseConfigModule(),
);

vi.mock("@supabase/ssr", async () =>
  (await import("./operator-area-proxy-harness")).supabaseSsrModule(),
);

vi.mock("@supabase/supabase-js", async () =>
  (await import("./operator-area-proxy-harness")).supabaseJsModule(),
);

const { proxy } = await import("../../../../apps/admin/proxy");
const { frontNotFound } = await import("../../../../packages/auth/front");

const { isOperatorApiPath } =
  await import("../../../../packages/auth/operator-area");

installProxyHarness();

const UNRECOGNISED = [
  ["an upper-case API segment", "/API/operator/domains"],
  ["a mixed-case API segment", "/Api/operator/domains"],
  ["an API segment encoded twice", "/%2561pi/operator/domains"],
  ["an encoded upper-case API segment", "/%41PI/operator/domains"],
  ["a parameter on the API segment", "/api;x/operator/domains"],
  ["an upper-case API segment on an MFA action", "/API/operator/mfa/verify"],
] as const;

const RECOGNISED = [
  ["the exact API root", "/api/operator"],
  ["the plain address", "/api/operator/domains"],
  ["an encoded API segment", "/%61pi/operator/domains"],
  ["an upper-case area segment", "/api/OPERATOR/domains"],
  ["the .rsc form", "/api/operator/domains.rsc"],
  ["a parameter on the area segment", "/api/operator;x/domains"],
  [
    "the data route, read as its page",
    "/_next/data/b/api/operator/domains.json",
  ],
] as const;

const FOREIGN = {
  origin: "https://evil.example",
  "sec-fetch-site": "cross-site",
  "content-type": "application/json",
};

const OWN = {
  origin: `http://${OPS}`,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};

describe.each(MODES)(
  "AL-2910 lane A2d: a write to an operator API address the mutation check does not read, switch $name",
  (mode) => {
    useMode(mode);

    it("runs with the selected deployment mode and admin base path", () => {
      expect(isServeUnderPathsEnabled()).toBe(mode.name === "on");
      expect(appBasePath()).toBe(mode.base);
    });

    it.each([...UNRECOGNISED, ...RECOGNISED])(
      "%s: the gate classifies %s as the operator API",
      (_shape, path) => {
        expect(isOperatorApiPath(path)).toBe(true);
      },
    );

    it.each(UNRECOGNISED)(
      "%s: refuses a foreign write to %s before any session read",
      async (_shape, path) => {
        state.user = { id: USER };

        const response = await proxy(
          request(mode, path, { method: "POST", headers: FOREIGN }),
        );

        await expectSameAs(response, frontNotFound());
        expectNoSessionRead();
      },
    );

    it.each(UNRECOGNISED)(
      "%s: refuses a signed-in operator's own write to %s with frontNotFound() before any session read",
      async (_shape, path) => {
        state.user = { id: USER };
        await expectSameAs(
          await proxy(request(mode, path, { method: "POST", headers: OWN })),
          frontNotFound(),
        );
        expectNoSessionRead();
      },
    );

    it.each(UNRECOGNISED)(
      "%s: still holds a signed-in operator's read of %s behind the session and the operator list",
      async (_shape, path) => {
        state.user = { id: USER };
        const response = await proxy(request(mode, path));
        expect(response.status).toBe(200);
        expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);
      },
    );

    it.each(RECOGNISED)(
      "%s: answers a foreign write to %s with the source check's 403 before any session read",
      async (_shape, path) => {
        state.user = { id: USER };

        const response = await proxy(
          request(mode, path, { method: "POST", headers: FOREIGN }),
        );

        expect(response.status).toBe(403);
        expectNoSessionRead();
      },
    );

    it.each(RECOGNISED)(
      "%s: still admits a signed-in operator's own write to %s after the session and the operator list",
      async (_shape, path) => {
        state.user = { id: USER };

        const response = await proxy(
          request(mode, path, { method: "POST", headers: OWN }),
        );

        expect(response.status).toBe(200);
        expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);
      },
    );
  },
);
