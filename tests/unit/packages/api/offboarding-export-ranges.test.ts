import { createHash } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { rememberRangeReplies } from "@asym/database/supabase/range-replies";
import type { Database } from "@asym/database/types";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { runOffboardingStep } from "../../../../packages/api/src/operator/offboarding-export/run-step";
import { createTenantExportStorage } from "../../../../packages/api/src/storage/tenant-export-store";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const EXPORT_ID = "00000000-0000-4000-8000-0000000000e1";
const CLAIM = "00000000-0000-4000-8000-0000000000f1";
const LIMIT = 4096;
const KEY = `${TENANT}/picture.png`;
const FILE = Buffer.alloc(9000, "picture ");

interface Asked {
  from: number;
  to: number;
  last: boolean;
}

type Reply = (asked: Asked) => Response | null;

function honest(bytes: Buffer, { from, to }: Asked): Response {
  if (from >= bytes.byteLength) {
    return Response.json(
      { statusCode: "416", error: "invalid_range", message: "invalid range" },
      {
        status: 416,
        headers: { "content-range": `bytes */${bytes.byteLength}` },
      },
    );
  }

  const sent = bytes.subarray(from, to);

  return new Response(new Uint8Array(sent), {
    status: 206,
    headers: {
      "content-range": `bytes ${from}-${from + sent.byteLength - 1}/${bytes.byteLength}`,
    },
  });
}

const rpcSchema = z.object({
  p_part: z.json().optional(),
  p_progress: z.json().optional(),
  p_problem: z.string().nullish(),
});

function exportFrom(reply: Reply) {
  const problems: (string | null | undefined)[] = [];
  const parts: z.infer<typeof rpcSchema>["p_part"][] = [];
  let progress: z.infer<typeof rpcSchema>["p_progress"] = null;
  let broken = true;

  const client = createClient<Database>(
    "https://storage.example.test",
    "service-key",
    {
      global: {
        fetch: rememberRangeReplies(async (input, init) => {
          const request = new Request(input, init);

          if (request.method === "POST") {
            return Response.json({ Id: "1", Key: "stored" });
          }

          const asked = /^bytes=(\d+)-(\d+)$/.exec(
            request.headers.get("range") ?? "",
          );

          const from = Number(asked?.[1] ?? 0);
          const to = Number(asked?.[2] ?? FILE.byteLength - 1) + 1;

          const range = { from, to, last: to >= FILE.byteLength };

          return (broken ? reply(range) : null) ?? honest(FILE, range);
        }),
      },
    },
  );

  const rpc = async (name: string, sent: unknown) => {
    const args = rpcSchema.parse(sent);

    switch (name) {
      case "claim_tenant_offboarding_step": {
        return {
          data: {
            status: "running",
            tenantId: TENANT,
            step: {
              kind: "archive",
              claimId: CLAIM,
              name: "archive:tar:000001",
              manifest: {
                exportId: EXPORT_ID,
                tenantId: TENANT,
                startedAt: "2027-01-02T03:04:05+00:00",
              },
              partSizeBytes: LIMIT,
              parts,
              progress,
            },
          },
          error: null,
        };
      }

      case "tenant_offboarding_entries": {
        return {
          data: {
            status: "running",
            entries: [
              {
                kind: "files",
                files: [
                  {
                    bucket: "cms-media",
                    key: KEY,
                    recordedSha256: null,
                    missing: false,
                    sha256: createHash("sha256").update(FILE).digest("hex"),
                    byteSize: FILE.byteLength,
                  },
                ],
              },
            ],
          },
          error: null,
        };
      }

      case "save_tenant_offboarding_archive": {
        parts.push(args.p_part);
        progress = args.p_progress;

        return { data: { status: "running", saved: true }, error: null };
      }

      default: {
        problems.push(args.p_problem);

        return {
          data: {
            status: args.p_problem === null ? "ready" : "failed",
            recorded: args.p_problem === null,
          },
          error: null,
        };
      }
    }
  };

  const run = async () => {
    for (let turn = 0; turn < 20; turn += 1) {
      const { status } = await runOffboardingStep({
        // @ts-expect-error -- the step calls nothing but rpc
        client: { rpc },
        storage: createTenantExportStorage(client),
        exportId: EXPORT_ID,
      });

      if (status !== "running") {
        return status;
      }
    }

    throw new Error("The export did not finish");
  };

  const mend = () => {
    broken = false;
  };

  return { run, mend, problems };
}

const contentRange = (value: string | null, { from, to }: Asked) =>
  new Response(new Uint8Array(FILE.subarray(from, to)), {
    status: 206,
    headers: value === null ? {} : { "content-range": value },
  });

const onLast =
  (reply: (asked: Asked) => Response): Reply =>
  (asked) =>
    asked.last ? reply(asked) : null;

describe("AL-2683: what Storage answers when an archive asks for part of a file", () => {
  it.each<[string, Reply]>([
    [
      "the whole file (200) for its last slice",
      onLast(() => new Response(new Uint8Array(FILE))),
    ],
    [
      "the whole file (200) for its first slice",
      ({ from }) => (from === 0 ? new Response(new Uint8Array(FILE)) : null),
    ],
    [
      "206 with fewer bytes than it names, in the last slice",
      onLast(
        ({ from, to }) =>
          new Response(new Uint8Array(FILE.subarray(from, to - 10)), {
            status: 206,
            headers: {
              "content-range": `bytes ${from}-${FILE.byteLength - 1}/${FILE.byteLength}`,
            },
          }),
      ),
    ],
    [
      "206 with more bytes than it names",
      onLast(
        ({ from }) =>
          new Response(
            new Uint8Array(
              Buffer.concat([FILE.subarray(from), Buffer.from("more")]),
            ),
            {
              status: 206,
              headers: {
                "content-range": `bytes ${from}-${FILE.byteLength - 1}/${FILE.byteLength}`,
              },
            },
          ),
      ),
    ],
    [
      "206 for a shorter range of a file of the same size",
      onLast(({ from }) => honest(FILE, { from, to: from + 5, last: false })),
    ],
    [
      "206 for other bytes",
      onLast(({ from, to }) =>
        honest(FILE, { from: from - 1, to, last: true }),
      ),
    ],
    ["206 without Content-Range", onLast((asked) => contentRange(null, asked))],
    [
      "206 with a Content-Range that names no size",
      onLast((asked) =>
        contentRange(`bytes ${asked.from}-${FILE.byteLength - 1}/*`, asked),
      ),
    ],
    [
      "a server error",
      onLast(() => Response.json({ message: "slow down" }, { status: 503 })),
    ],
  ])(
    "keeps the export running after %s, and finishes it on a retry",
    async (_case, reply) => {
      const { run, mend, problems } = exportFrom(reply);

      await expect(run()).rejects.toThrow("File storage is unavailable");
      expect(problems).toEqual([]);

      mend();
      await expect(run()).resolves.toBe("ready");
      expect(problems).toEqual([null]);
    },
  );

  const changed = Buffer.from(FILE).fill("x", 8999);

  it.each<[string, Reply]>([
    [
      "a size in Content-Range that is larger",
      onLast((asked) => honest(Buffer.concat([FILE, Buffer.from("x")]), asked)),
    ],
    [
      "a size in Content-Range that is smaller",
      onLast((asked) => honest(FILE.subarray(0, -1), asked)),
    ],
    [
      "416, because the file is now too short",
      onLast((asked) => honest(FILE.subarray(0, 100), asked)),
    ],
    [
      "404, because the file is gone",
      onLast(() =>
        Response.json(
          {
            statusCode: "404",
            error: "not_found",
            message: "Object not found",
          },
          { status: 400 },
        ),
      ),
    ],
    ["other bytes of the same size", onLast((asked) => honest(changed, asked))],
  ])("fails the export for good after %s", async (_case, reply) => {
    const { run, problems } = exportFrom(reply);

    await expect(run()).resolves.toBe("failed");
    expect(problems).toEqual([
      expect.stringMatching(
        /picture\.png (?:changed after it was read|is no longer stored)$/,
      ),
    ]);
  });
});
