import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";
import {
  D_A,
  D_B,
  donorRequest,
  expectRefused,
  READY_B,
  REFUSED_PROBES,
  resetOnMode,
  UNKNOWN,
  USER_D,
} from "./fixtures";

import type { AdmissionState } from "./fixtures";

const state = vi.hoisted<AdmissionState>(() => ({
  userId: null,
  rows: [],
  refreshCookie: true,
  sessionReads: 0,
  lookups: [],
  lookupClients: 0,
  offMode: false,
  answer: () => ({ data: [], error: null }),
}));

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: An accidental session read on a refused name must be observable both in the counter and in the refresh cookie it would emit.
vi.mock("@supabase/ssr", async () => {
  const { sessionClient } = await import("./mock-clients");

  return sessionClient(state);
});

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The refusal matrix needs distinct verified-name answers for the supplied hosts, independent of any deployed domain records.
vi.mock("@supabase/supabase-js", async () => {
  const { lookupClient } = await import("./mock-clients");

  return lookupClient(state);
});

const donorModule = await import("../../../../apps/donor/proxy");

beforeEach(() => {
  stubSupabasePublicEnv();
  resetOnMode(state);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("on: refused names return 404 no-store with empty body, no Set-Cookie and zero session reads", () => {
  describe.each([UNKNOWN, READY_B])("%s", (host) => {
    it.each(REFUSED_PROBES)(`${host}: %s`, async (label, path, init) => {
      state.userId = USER_D;
      state.rows = [D_A, D_B];
      const response = await donorModule.proxy(donorRequest(host, path, init));
      await expectRefused(response, `${host} ${label}`);
      expect(state.sessionReads).toBe(0);
      expect(state.lookups).toEqual(
        path === "/privacy" || path === "/terms" ? [host] : [],
      );
    });
  });
});
