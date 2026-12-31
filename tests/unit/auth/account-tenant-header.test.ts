import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ACCOUNT_TENANT_HEADER,
  accountTenantIdOf,
  NAME_TENANT_HEADER,
  PAGE_SCOPE_HEADERS,
  readAccountTenantState,
  setVerifiedNameHeaders,
  stripTrustedProxyHeaders,
} from "../../../packages/auth/request-headers";

const TA = "00000000-0000-0000-0000-000000000001";

const withHeader = (value: string) =>
  new Headers({ [ACCOUNT_TENANT_HEADER]: value });

beforeEach(() => {
  vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
});

afterEach(() => vi.unstubAllEnvs());

describe("the organization of a donor account address, as a header", () => {
  it.each([undefined, "1"])(
    "reads the same whether dashboards are served under paths or not (%s)",
    (onPaths) => {
      vi.stubEnv("CORE_SERVE_UNDER_PATHS", onPaths);

      expect(readAccountTenantState(new Headers())).toEqual({ kind: "absent" });
      expect(readAccountTenantState(withHeader(TA))).toEqual({
        kind: "valid",
        tenantId: TA,
      });

      for (const value of ["", "core", "org", TA.replaceAll("-", "")]) {
        expect(readAccountTenantState(withHeader(value)), value).toEqual({
          kind: "invalid",
        });
      }
    },
  );

  it.each([undefined, "", "donor.example.org"])(
    "is read by nobody while the zone is %j",
    (zone) => {
      vi.stubEnv("DONOR_ACCOUNT_ZONE", zone);
      const read = vi.fn(() => TA);

      expect(readAccountTenantState({ get: read })).toEqual({ kind: "absent" });
      expect(read).not.toHaveBeenCalled();
    },
  );

  it("gives an id only for a valid value", () => {
    expect(accountTenantIdOf(readAccountTenantState(withHeader(TA)))).toBe(TA);
    expect(
      accountTenantIdOf(readAccountTenantState(withHeader("x"))),
    ).toBeNull();
    expect(accountTenantIdOf(readAccountTenantState(new Headers()))).toBeNull();
  });

  it("is removed with the other headers a client must not send, on pages and on the API", () => {
    expect(PAGE_SCOPE_HEADERS).toContain(ACCOUNT_TENANT_HEADER);

    for (const keepApiScopeClaims of [false, true]) {
      const headers = withHeader(TA);
      stripTrustedProxyHeaders(headers, { keepApiScopeClaims });
      expect(headers.has(ACCOUNT_TENANT_HEADER)).toBe(false);
    }
  });

  it("is written from the proxy's facts and leaves the verified name alone", () => {
    const headers = new Headers();
    setVerifiedNameHeaders(headers, { accountTenantId: TA });
    expect(Object.fromEntries(headers)).toEqual({
      [ACCOUNT_TENANT_HEADER]: TA,
    });

    const named = new Headers();
    setVerifiedNameHeaders(named, { nameTenantId: TA });
    expect(Object.fromEntries(named)).toEqual({ [NAME_TENANT_HEADER]: TA });
  });
});
