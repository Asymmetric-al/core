import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lookUpDonorAccountName } from "../../../packages/auth/donor-account-name";
import type { DonorAccountNameClient } from "../../../packages/auth/donor-account-name";
import { VERIFIED_NAME_TIMEOUT_MS } from "../../../packages/auth/verified-name";

const TA = "00000000-0000-0000-0000-000000000001";
const HOST = "give-hope-demo.donor.asymmetric.al";

const ROW = {
  tenant_id: TA,
  display_name: "GiveHope",
  current_label: "give-hope-demo",
};

type Answer = { data: unknown; error: unknown };

function answering(answer: () => Promise<Answer>) {
  const labels: string[] = [];

  const client: DonorAccountNameClient = {
    rpc: (_fn, { p_label }) => {
      labels.push(p_label);

      return { abortSignal: () => answer() };
    },
  };

  return { client, labels };
}

const rows = (...data: unknown[]) =>
  answering(async () => ({ data, error: null }));

beforeEach(() => {
  vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("which organization a donor account address names", () => {
  it("names the organization and its display name", async () => {
    const { client, labels } = rows(ROW);

    await expect(
      lookUpDonorAccountName("GIVE-hope-demo.Donor.Asymmetric.AL.", client),
    ).resolves.toEqual({
      kind: "named",
      tenantId: TA,
      displayName: "GiveHope",
      movedTo: null,
    });
    expect(labels).toEqual(["give-hope-demo"]);
  });

  it("says where an organization moved to, and nothing that is no label", async () => {
    const movedTo = async (label: unknown) => {
      const { client } = rows({ ...ROW, current_label: label });
      const name = await lookUpDonorAccountName(HOST, client);

      return name.kind === "named" ? name.movedTo : name.kind;
    };

    await expect(movedTo("hope")).resolves.toBe("hope");

    for (const label of [
      undefined,
      null,
      "",
      "give-hope-demo",
      "evil.example/x",
      "a.b",
      "Hope",
      7,
    ]) {
      await expect(movedTo(label), String(label)).resolves.toBeNull();
    }
  });

  it("asks nothing for the bare address or a name outside the zone", async () => {
    const { client, labels } = rows(ROW);

    for (const host of [
      "donor.asymmetric.al",
      "localhost:3000",
      "www.hope-mission.org",
    ]) {
      await expect(lookUpDonorAccountName(host, client)).resolves.toEqual({
        kind: "none",
      });
    }

    expect(labels).toEqual([]);
  });

  it("asks nothing while no zone is set", async () => {
    vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);
    const { client, labels } = rows(ROW);

    await expect(lookUpDonorAccountName(HOST, client)).resolves.toEqual({
      kind: "none",
    });
    expect(labels).toEqual([]);
  });

  it("answers unknown for a label nobody has and for two labels", async () => {
    const { client, labels } = rows();

    await expect(lookUpDonorAccountName(HOST, client)).resolves.toEqual({
      kind: "unknown",
    });
    await expect(
      lookUpDonorAccountName(`www.${HOST}`, client),
    ).resolves.toEqual({ kind: "unknown" });
    expect(labels).toEqual(["give-hope-demo"]);
  });

  it.each([
    ["two rows", [ROW, ROW]],
    ["no organization id", [{ ...ROW, tenant_id: null }]],
    ["an id in another form", [{ ...ROW, tenant_id: "org-1" }]],
    ["no display name", [{ ...ROW, display_name: null }]],
    ["a row that is no object", ["x"]],
  ])("answers unavailable for %s", async (_label, data) => {
    await expect(
      lookUpDonorAccountName(HOST, rows(...data).client),
    ).resolves.toEqual({ kind: "unavailable" });
  });

  it("answers unavailable when the read fails, throws or cannot start", async () => {
    await expect(
      lookUpDonorAccountName(
        HOST,
        answering(async () => ({ data: null, error: { message: "down" } }))
          .client,
      ),
    ).resolves.toEqual({ kind: "unavailable" });
    await expect(
      lookUpDonorAccountName(
        HOST,
        answering(async () => {
          throw new Error("network");
        }).client,
      ),
    ).resolves.toEqual({ kind: "unavailable" });

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    await expect(lookUpDonorAccountName(HOST)).resolves.toEqual({
      kind: "unavailable",
    });
  });

  it("answers unavailable when the read takes too long", async () => {
    vi.useFakeTimers();

    const pending = lookUpDonorAccountName(
      HOST,
      answering(() => new Promise(() => {})).client,
    );

    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS);
    await expect(pending).resolves.toEqual({ kind: "unavailable" });
  });
});
