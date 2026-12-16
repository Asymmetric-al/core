import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

const ROOT = process.cwd();

describe("zod in the browser, under the content policy", () => {
  afterEach(() => {
    z.config({ jitless: false });
  });

  it("is switched to jitless by the first import of each app's client entry", () => {
    for (const app of ["admin", "donor", "missionary"]) {
      const source = readFileSync(
        path.join(ROOT, "apps", app, "instrumentation-client.ts"),
        "utf-8",
      );

      expect(source.split("\n")[0]).toBe('import "@asym/env/zod-jitless";');
    }
  });

  it("then builds and parses an object schema without constructing a Function, so no eval probe raises a report", async () => {
    const constructed: unknown[][] = [];
    const RealFunction = globalThis.Function;
    globalThis.Function = new Proxy(RealFunction, {
      construct(target, args, newTarget) {
        constructed.push(args);

        const instance: unknown = Reflect.construct(target, args, newTarget);

        if (!(instance instanceof RealFunction)) {
          throw new TypeError("Expected Function instance");
        }

        return instance;
      },
    });

    try {
      await import("@asym/env/zod-jitless");
      const schema = z.object({ name: z.string(), count: z.number() });
      expect(schema.parse({ name: "a", count: 1 })).toEqual({
        name: "a",
        count: 1,
      });
      expect(constructed).toEqual([]);
    } finally {
      globalThis.Function = RealFunction;
    }
  });
});
