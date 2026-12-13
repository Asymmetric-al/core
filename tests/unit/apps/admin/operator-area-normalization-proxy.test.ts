import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  expectNoSessionRead,
  expectSameAs,
  installProxyHarness,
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

const { frontNotFound, frontRefusal } =
  await import("../../../../packages/auth/front");

installProxyHarness();

const { admitOperatorArea, isEvePath, isOperatorApiPath, isOperatorAreaPath } =
  await import("../../../../packages/auth/operator-area");

const SHARED_STAFF_HOST = "admin.asymmetric.al";
const ORGANIZATION_HOST = "giving.example.org";

const PREFETCH_HEADERS: Record<string, string>[] = [
  { rsc: "1" },
  { "next-router-prefetch": "1" },
  { "next-router-segment-prefetch": "/_tree" },
];

type ProtectedRow = {
  shape: string;
  path: string;
  page: string;
  headers?: Record<string, string>;
  answer: "refused";
};

const encoded = (text: string, times: number) => {
  let value = text;

  for (let round = 1; round < times; round += 1) {
    value = value.replace(/%/g, "%25");
  }

  return value;
};

const ENCODINGS = [2, 3, 4];

const ROOTS = [
  { page: "/operator", word: "/%6Fperator", rest: "" },
  { page: "/operator/domains", word: "/%6Fperator", rest: "/domains" },
  { page: "/api/operator/domains", word: "/api/%6Fperator", rest: "/domains" },
  { page: "/settings/eve", word: "/settings/%65ve", rest: "" },
  {
    page: "/api/admin/eve/governance",
    word: "/api/admin/%65ve",
    rest: "/governance",
  },
];

const PROTECTED_ROWS: ProtectedRow[] = [
  ...ROOTS.flatMap(({ page, word, rest }) =>
    ENCODINGS.flatMap((times): ProtectedRow[] => [
      {
        shape: `encoded ${times} times`,
        path: `${encoded(word, times)}${rest}`,
        page,
        answer: "refused",
      },
      {
        shape: `encoded ${times} times, .rsc`,
        path: `${encoded(word, times)}${rest}.rsc`,
        page,
        answer: "refused",
      },
      {
        shape: `encoded ${times} times, segment prefetch`,
        path: `${encoded(word, times)}${rest}.segments/_full.segment.rsc`,
        page,
        answer: "refused",
      },
    ]),
  ),
  ...[
    ["/OPERATOR", "/operator"],
    ["/Operator/domains", "/operator/domains"],
    ["/API/Operator/domains", "/api/operator/domains"],
    ["/Settings/Eve", "/settings/eve"],
    ["/Settings/EVE.segments/_full.segment.rsc", "/settings/eve"],
    ["/api/Admin/EVE/governance", "/api/admin/eve/governance"],
  ].map(([path, page]): ProtectedRow => ({
    shape: "mixed case",
    path: path!,
    page: page!,
    answer: "refused",
  })),
  ...[
    ["/operator/.rsc", "/operator"],
    ["/operator/index.segments/_tree.segment.rsc", "/operator"],
    ["/api/operator/.rsc", "/api/operator/domains"],
    ["/settings/eve/.rsc", "/settings/eve"],
    ["/settings/eve/.segments/_full.segment.rsc", "/settings/eve"],
  ].map(([path, page]): ProtectedRow => ({
    shape: "a suffix after a trailing slash",
    path: path!,
    page: page!,
    answer: "refused",
  })),
  ...[
    ["//operator", "/operator"],
    ["//api/operator/domains", "/api/operator/domains"],
    ["/settings//eve", "/settings/eve"],
    ["/api//admin/eve/governance", "/api/admin/eve/governance"],
  ].map(([path, page]): ProtectedRow => ({
    shape: "a repeated slash",
    path: path!,
    page: page!,
    answer: "refused",
  })),
  ...[
    ["/operator;x", "/operator"],
    ["/operator;x/domains", "/operator/domains"],
    ["/api/operator;x/domains", "/api/operator/domains"],
    ["/settings;x/eve", "/settings/eve"],
    ["/settings/eve;x", "/settings/eve"],
    ["/api/admin/eve;x/governance", "/api/admin/eve/governance"],
  ].map(([path, page]): ProtectedRow => ({
    shape: "; inside a segment",
    path: path!,
    page: page!,
    answer: "refused",
  })),
  ...[
    ["/operator%2Fdomains", "/operator/domains"],
    ["/api%2Foperator/domains", "/api/operator/domains"],
    ["/settings%2Feve", "/settings/eve"],
    ["/settings%252Feve", "/settings/eve"],
    ["/api/admin%2Feve/governance", "/api/admin/eve/governance"],
  ].map(([path, page]): ProtectedRow => ({
    shape: "%2F inside a segment",
    path: path!,
    page: page!,
    answer: "refused",
  })),
  ...[
    ["/_next/data/build-id/operator.json", "/operator"],
    ["/_next/data/build-id/operator/domains.json", "/operator/domains"],
    ["/_next/data/build-id/settings/eve.json", "/settings/eve"],
  ].map(([path, page]): ProtectedRow => ({
    shape: "the _next/data form",
    path: path!,
    page: page!,
    answer: "refused",
  })),
  ...["/operator", "/settings/eve"].flatMap((page) =>
    PREFETCH_HEADERS.map((headers): ProtectedRow => ({
      shape: `prefetch header ${Object.keys(headers)[0]} on the plain path`,
      path: page,
      page,
      headers,
      answer: "refused",
    })),
  ),
];

const NEIGHBOURS = [
  "/operators",
  "/operatorx",
  "/Operators",
  "/operators;x",
  "/api/operators",
  "/api/operatorx/domains",
  "/settings/eve-something",
  "/settings/everyone",
  "/settings/eve-something.rsc",
  "/api/admin/evening",
  "/api/admin/evening.segments/_full.segment.rsc",
];

describe.each(MODES)(
  "AL-2910 fix round item 1: one bounded normalization for /operator, /api/operator and Eve, switch $name",
  (mode) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    it.each(PROTECTED_ROWS.map((row) => [row.shape, row.path, row] as const))(
      "%s: %s is refused like its page on the shared staff address and an organization's address, before any session read",
      async (_shape, _path, row) => {
        expect(row.answer).toBe("refused");
        state.user = { id: USER };

        for (const host of [SHARED_STAFF_HOST, ORGANIZATION_HOST]) {
          const page = await proxy(request(mode, row.page, { host }));
          expect(page.status, `${host} ${row.page}`).not.toBe(200);
          expect(page.status, `${host} ${row.page}`).toBeLessThan(500);
          await expectSameAs(
            await proxy(
              request(mode, row.path, { host, headers: row.headers }),
            ),
            await proxy(request(mode, row.page, { host })),
          );
        }

        expectNoSessionRead();
      },
    );

    it.each(NEIGHBOURS)(
      "lets %s, which only resembles a protected root, through the gate",
      async (path) => {
        expect(isOperatorAreaPath(path)).toBe(false);
        expect(isOperatorApiPath(path)).toBe(false);
        expect(isEvePath(path)).toBe(false);
        state.user = { id: USER };

        const control = path.replace(/operator|eve/i, (word) =>
          "z".repeat(word.length),
        );

        const response = await proxy(
          request(mode, path, { host: SHARED_STAFF_HOST }),
        );

        const ordinary = await proxy(
          request(mode, control, { host: SHARED_STAFF_HOST }),
        );

        expect(response.status).toBe(ordinary.status);

        if (mode.name === "on") {
          await expectSameAs(response, frontRefusal());
        }
      },
    );
  },
);

const UPPER_TENANT = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
const LOWER_TENANT = UPPER_TENANT.toLowerCase();
const MIXED_TENANT = "AaAaAaAa-aAaA-4AaA-8aAa-AaAaAaAaAaAa";

const TENANT_CONTAINED = [
  ["upper case", `/${UPPER_TENANT}/operator`],
  ["lower case", `/${LOWER_TENANT}/operator`],
  ["mixed case", `/${MIXED_TENANT}/operator`],
  ["upper case, an upper-case area", `/${UPPER_TENANT}/OPERATOR`],
  ["upper case, a trailing slash", `/${UPPER_TENANT}/operator/`],
  ["upper case, a deeper path", `/${UPPER_TENANT}/operator/domains/x`],
  ["upper case, an encoded slash", `/${UPPER_TENANT}%2Foperator`],
  ["lower case, an encoded slash", `/${LOWER_TENANT}%2foperator`],
  ["upper case, encoded letters in the area", `/${UPPER_TENANT}/%6Fperator`],
  ["an encoded letter in the id", `/%41${UPPER_TENANT.slice(1)}/operator`],
  [
    "an encoded lower letter in the id",
    `/%61${LOWER_TENANT.slice(1)}/operator`,
  ],
  ["the id encoded twice", `/%2541${UPPER_TENANT.slice(1)}/operator`],
  ["upper case with a sub-role", `/${UPPER_TENANT}~finance/operator`],
  ["an upper-case sub-role", `/${LOWER_TENANT}~FINANCE/operator`],
  ["upper case, .rsc", `/${UPPER_TENANT}/operator.rsc`],
  [
    "upper case, segment prefetch",
    `/${UPPER_TENANT}/operator.segments/_full.segment.rsc`,
  ],
  ["upper case, the operator API", `/${UPPER_TENANT}/api/operator/domains`],
] as const;

describe.each(MODES)(
  "AL-2910 review round 3: an /operator address inside a tenant address in any casing or encoding, switch $name",
  (mode) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    it.each(TENANT_CONTAINED)(
      "%s: refuses %s with frontNotFound() before any session read, signed out and signed in, on the operations host and off it",
      async (_shape, path) => {
        for (const user of [null, { id: USER }]) {
          state.user = user;

          for (const host of [OPS, "unlisted.example"]) {
            await expectSameAs(
              await proxy(request(mode, path, { host })),
              frontNotFound(),
            );
          }
        }

        expectNoSessionRead();
      },
    );

    it("still holds a direct /operator request to the session and the operator list", async () => {
      const signedOut = await proxy(request(mode, "/operator"));
      expect(signedOut.status).toBe(307);
      state.user = { id: USER };
      const admitted = await proxy(request(mode, "/operator"));
      expect(admitted.status).toBe(200);
      expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);
    });
  },
);

const SUB_ROLE_FORMS = [
  ["the plain form", "/~finance/operator", "/~finance/operator"],
  ["an encoded tilde", "/%7Efinance/operator", "/~finance/operator"],
  [
    "an encoded tilde in lower case",
    "/%7efinance/operator",
    "/~finance/operator",
  ],
  ["the tilde encoded twice", "/%257Efinance/operator", "/~finance/operator"],
  ["an upper-case sub-role", "/~FINANCE/operator", "/~finance/operator"],
  ["a mixed-case sub-role", "/~Finance/operator", "/~finance/operator"],
  [
    "an encoded letter in the sub-role",
    "/~%66inance/operator",
    "/~finance/operator",
  ],
  [
    "another sub-role in mixed case",
    "/~Member_Care/operator",
    "/~member_care/operator",
  ],
  [
    "an encoded slash after the sub-role",
    "/~finance%2Foperator",
    "/~finance/operator",
  ],
  ["an upper-case area", "/%7Efinance/OPERATOR", "/~finance/operator"],
  [
    "the operator API",
    "/%7Efinance/api/operator/domains",
    "/~finance/api/operator/domains",
  ],
] as const;

const SUB_ROLE_TRANSPORTS = [
  ["as written", (path: string) => path],
  [".rsc", (path: string) => `${path}.rsc`],
  ["segment prefetch", (path: string) => `${path}.segments/_full.segment.rsc`],
  ["the data route", (path: string) => `/_next/data/b${path}.json`],
] as const;

const SUB_ROLE_CONTAINED = SUB_ROLE_FORMS.flatMap(([shape, path, plain]) =>
  SUB_ROLE_TRANSPORTS.map(
    ([transport, carry]) =>
      [`${shape}, ${transport}`, carry(path), carry(plain)] as const,
  ),
);

async function answerOf(response: Response | null) {
  if (response === null) {
    return null;
  }

  return {
    status: response.status,
    headers: [...response.headers.entries()].sort(),
    body: await response.text(),
  };
}

describe.each(MODES)(
  "AL-2910 lane A2d: a sub-role address for the operator area in any casing or encoding, switch $name",
  (mode) => {
    beforeEach(() => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", mode.name === "on" ? "1" : "0");
      vi.stubEnv("CORE_APP_BASE_PATH", mode.base);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    it.each(SUB_ROLE_CONTAINED)(
      "%s: the host gate answers %s as it answers %s, signed out and signed in, on the operations host and off it",
      async (_shape, path, plain) => {
        for (const user of [null, { id: USER }]) {
          state.user = user;

          for (const host of [OPS, "unlisted.example"]) {
            expect(
              await answerOf(
                await admitOperatorArea(
                  request(mode, path, { host }),
                  process.env,
                ),
              ),
              `${path} on ${host}`,
            ).toEqual(
              await answerOf(
                await admitOperatorArea(
                  request(mode, plain, { host }),
                  process.env,
                ),
              ),
            );
          }
        }
      },
    );

    it.runIf(mode.name === "on").each(SUB_ROLE_CONTAINED)(
      "%s: refuses %s with 404 before any session read, the host gate with frontNotFound()",
      async (_shape, path) => {
        for (const user of [null, { id: USER }]) {
          state.user = user;

          for (const host of [OPS, "unlisted.example"]) {
            expect((await proxy(request(mode, path, { host }))).status).toBe(
              404,
            );
            await expectSameAs(
              (await admitOperatorArea(
                request(mode, path, { host }),
                process.env,
              ))!,
              frontNotFound(),
            );
          }
        }

        expectNoSessionRead();
      },
    );

    it.runIf(mode.name === "off").each(SUB_ROLE_CONTAINED)(
      "%s: the host gate still holds %s behind the session and the operator list",
      async (_shape, path) => {
        const signedOut = await admitOperatorArea(
          request(mode, path),
          process.env,
        );

        expect([307, 401]).toContain(signedOut?.status);
        state.user = { id: USER };

        const admitted = await admitOperatorArea(
          request(mode, path),
          process.env,
        );

        expect(admitted?.status).toBe(200);
        expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);
      },
    );

    it("still holds a direct /operator request to the session and the operator list", async () => {
      const signedOut = await proxy(request(mode, "/operator"));
      expect(signedOut.status).toBe(307);
      state.user = { id: USER };
      const admitted = await proxy(request(mode, "/operator"));
      expect(admitted.status).toBe(200);
      expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);
    });
  },
);
