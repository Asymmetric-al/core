import { ENDPOINT_FOR_CLI } from "./published";
import { expect, test } from "vitest";

test("AL-2898: the command line knows exactly the reads that Core's endpoint offers", async () => {
  await expect(ENDPOINT_FOR_CLI).toMatchFileSnapshot(
    "../../../../packages/cli/src/published.generated.json",
  );
});
