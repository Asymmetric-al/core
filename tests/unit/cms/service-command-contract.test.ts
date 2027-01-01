import { expect, test } from "vitest";
import { z } from "zod";

test("registers each runtime function with its scope and repeat behavior", async () => {
  const port = await import("../../../apps/admin/src/cms/ports/service-port");

  const commands = z
    .record(
      z.string(),
      z.object({
        purpose: z.string().min(1),
        collection: z.string().min(1),
        scope: z.string().min(1),
        repeat: z.string().min(1),
        callers: z.array(z.string().min(1)).min(1),
      }),
    )
    .parse(port.SERVICE_COMMANDS);

  const names = Object.keys(port).filter((name) => name !== "SERVICE_COMMANDS");

  expect(names.sort()).toEqual(Object.keys(commands).sort());

  for (const name of [
    "serviceCreate",
    "serviceUpdate",
    "serviceDelete",
    "serviceFind",
  ]) {
    expect(port).not.toHaveProperty(name);
  }
});
