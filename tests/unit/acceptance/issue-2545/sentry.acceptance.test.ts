import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

import * as sdk from "@sentry/nextjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  createTelemetry,
  identifier,
} from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { captureError } from "../../../../packages/lib/monitoring/sentry";
import { getSentryCompatibilityOptions } from "../../../../packages/lib/monitoring/sentry-policy";
import { IMPORT_ID } from "./harness";

const Sentry = z
  .object({
    init: z.function({ input: [z.unknown()] }),
    flush: z.function({ input: [z.number()], output: z.promise(z.boolean()) }),
    close: z.function({ input: [z.number()], output: z.promise(z.boolean()) }),
  })
  .parse(sdk);

const importId = identifier(IMPORT_ID);
const cellValue = randomUUID();
const importName = randomUUID();

async function sentWhile(report: () => void): Promise<string> {
  let answered: Promise<void> | undefined;

  const server = createServer((incoming, outgoing) => {
    if (incoming.url?.startsWith("/rows")) {
      outgoing.end("[]");

      return;
    }

    const address = `http://${incoming.headers.host}/rows?name=eq.${cellValue}`;

    answered = (async () => {
      await fetch(address);
      report();
      outgoing.end("done");
    })();
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const { port } = z.object({ port: z.number() }).parse(server.address());

  try {
    await fetch(`http://127.0.0.1:${port}/imports?name=${importName}`);
    await answered;
    await Sentry.flush(1000);
  } finally {
    server.closeAllConnections();
    server.close();
  }

  return JSON.stringify(envelopes);
}

const envelopes: unknown[] = [];

beforeEach(() => {
  envelopes.length = 0;

  for (const level of ["error", "warn"] as const) {
    vi.spyOn(console, level).mockReturnValue(undefined);
  }

  Sentry.init({
    ...getSentryCompatibilityOptions(),
    dsn: "https://public@example.invalid/1",
    transport: () => ({
      send: async (envelope: unknown) => {
        envelopes.push(envelope);

        return { statusCode: 200 };
      },
      flush: async () => true,
    }),
  });
});

afterEach(async () => {
  await Sentry.close(1000);
  vi.restoreAllMocks();
});

describe("#2545 what the error tracker receives", () => {
  it("adds the request and its calls to an ordinary report", async () => {
    const sent = await sentWhile(() => {
      captureError(new Error("ordinary"));
    });

    expect(sent).toContain("ordinary");
    expect(sent).toContain(cellValue);
    expect(sent).toContain(importName);
  });

  it("sends a failure without the request or its calls", async () => {
    const sent = await sentWhile(() => {
      createTelemetry().reportFailure("operation_failed", {
        error: new Error(cellValue),
        facts: { importId },
      });
    });

    expect(sent).toContain("unexpected_failure");
    expect(sent).toContain(IMPORT_ID);
    expect(sent).not.toContain(cellValue);
    expect(sent).not.toContain(importName);
    expect(sent).not.toContain("breadcrumbs");
  });

  it("sends a signal with its threshold and without the request or its calls", async () => {
    const sent = await sentWhile(() => {
      createTelemetry().raiseSignal({
        monitorId: "M-Q19-3",
        owner: "engineering_on_call",
        threshold: { comparison: "above", limit: 5, observed: 7 },
        facts: { importId },
      });
    });

    expect(sent).toContain("M-Q19-3 for engineering_on_call");
    expect(sent).toContain('"level":"warning"');
    expect(sent).toMatch(/"extra":\{[^}]*"comparison":"above"/);
    expect(sent).toMatch(/"extra":\{[^}]*"limit":5/);
    expect(sent).toMatch(/"extra":\{[^}]*"observed":7/);
    expect(sent).toMatch(new RegExp(`"extra":\\{[^}]*${IMPORT_ID}`));
    expect(sent).not.toContain(cellValue);
    expect(sent).not.toContain(importName);
    expect(sent).not.toContain("breadcrumbs");
  });
});
