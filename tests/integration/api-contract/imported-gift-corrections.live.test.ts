import { afterAll, beforeAll, expect, test } from "vitest";

import { createImportedGiftsFixture } from "./imported-gifts-fixture";
import type { ImportedGiftsFixture } from "./imported-gifts-fixture";
import { describeLive } from "./live-stack";
import { getAdminCrmDonorDetail } from "../../../packages/api/src/admin/crm/detail/service";
import { staffAssignment } from "../../../packages/api/tests/fixtures/staff-person-communications";

describeLive(
  "R66: corrections of gifts recorded outside Asym on the person record",
  (stack) => {
    let f: ImportedGiftsFixture;

    beforeAll(async () => {
      f = await createImportedGiftsFixture(stack);
    }, 300_000);

    afterAll(async () => {
      await f?.db.end();
    });

    async function factsFor(who: "finance" | "development") {
      const { giftHistory } = await getAdminCrmDonorDetail({
        sessionClient: await f.session(f[who]),
        tenantId: f.A.tenant,
        assignment: staffAssignment(f.A.tenant),
        donorId: f.donor.id,
        isTenantAdministrator: false,
        viewerCapabilities: [],
      });

      return new Map(
        giftHistory.map((gift) => [
          gift.id,
          [gift.fundName, gift.missionaryName, gift.correctionState],
        ]),
      );
    }

    test("name the corrected designation and its worker, and say that a correction was applied", async () => {
      const facts = await factsFor("finance");

      expect(facts.get(f.gift.moved)).toEqual([
        "Ndlovu Support",
        "Grace Ndlovu",
        "applied",
      ]);
      expect(facts.get(f.gift.renamed)).toEqual([
        "Well project",
        null,
        "applied",
      ]);
      expect(facts.get(f.gift.plain)?.at(-1)).toBe("none");
      expect(facts.get(f.gift.workerFund)?.at(1)).toBe("Grace Ndlovu");
      expect(facts.get(f.gift.split)?.at(0)).toBe("2 designations");
    });

    test("show a waiting correction only to the staff who may see it", async () => {
      const finance = await factsFor("finance");
      const development = await factsFor("development");

      expect(finance.get(f.gift.waiting)?.at(-1)).toBe("pending");
      expect(development.get(f.gift.waiting)?.at(-1)).toBe("none");
      expect(development.size).toBe(finance.size);
    });
  },
);
