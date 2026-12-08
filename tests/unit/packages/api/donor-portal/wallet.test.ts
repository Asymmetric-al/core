import { describe, expect, it } from "vitest";
import { listDonorWallet } from "../../../../../packages/api/src/donor-portal/wallet";

describe("retired donor wallet", () => {
  it("returns an empty wallet without credentials or a provider client", async () => {
    expect(await listDonorWallet()).toEqual({
      status: "not_linked",
      methods: [],
    });
  });
});
