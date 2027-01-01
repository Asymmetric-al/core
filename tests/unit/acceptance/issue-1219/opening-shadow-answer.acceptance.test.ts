import { openingShadowSchema } from "@asym/api/field-accounts/opening-shadow/answer";
import { describe, expect, it } from "vitest";

import {
  compared,
  matching,
  opening,
} from "../../apps/admin/app/opening-shadow-fixture";

const answerWith = (giftsMinor: string) => ({
  outcome: "found",
  opening,
  shadow: compared({ control: { ...matching.control, giftsMinor } }),
});

describe("AL-1219: the answer of a comparison", () => {
  it.each(["9007199254740991", "-9007199254740991"])(
    "takes %s, the largest amount that a page can show exactly",
    (minor) => {
      expect(openingShadowSchema.safeParse(answerWith(minor)).success).toBe(
        true,
      );
    },
  );

  it.each(["9007199254740992", "-9007199254740992", "12.5", ""])(
    "refuses %j instead of showing another amount",
    (minor) => {
      expect(openingShadowSchema.safeParse(answerWith(minor)).success).toBe(
        false,
      );
    },
  );
});
