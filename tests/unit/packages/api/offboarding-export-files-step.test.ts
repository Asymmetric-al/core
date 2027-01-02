import { describe, expect, it, vi } from "vitest";

import { runOffboardingStep } from "../../../../packages/api/src/operator/offboarding-export/run-step";
import { MemoryExportStorage } from "../../acceptance/issue-2683/memory-export-storage";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const EXPORT_ID = "00000000-0000-4000-8000-0000000000e1";
const CLAIM = "00000000-0000-4000-8000-0000000000f1";

describe("AL-2683: a page of files with keys no export may ask for", () => {
  it("reads the others, and reports each refused key without asking for it", async () => {
    const storage = new MemoryExportStorage();
    const planted = `avatars/${TENANT}/x/../../../cms-media/${OTHER}/secret.webp`;
    const foreign = `avatars/${OTHER}/a.png`;
    const own = `avatars/${TENANT}/a.png`;

    for (const key of [planted, foreign, own]) {
      storage.put({ bucket: "profiles", key, bytes: Buffer.from(key) });
    }

    const file = (key: string) => ({
      bucket: "profiles",
      key,
      recordedSha256: null,
    });

    const rpc = vi.fn(async (name: string, _args: unknown) => ({
      data:
        name === "claim_tenant_offboarding_step"
          ? {
              status: "running",
              tenantId: TENANT,
              step: {
                kind: "files",
                claimId: CLAIM,
                name: "files:storage:000001",
                files: [
                  file(planted),
                  file(foreign),
                  file(own),
                  {
                    bucket: "profiles",
                    refused: "unsafe_key",
                    keySha256: "a".repeat(64),
                  },
                ],
              },
            }
          : { status: "running", recorded: true },
      error: null,
    }));

    await runOffboardingStep({
      // @ts-expect-error -- the step calls nothing but rpc
      client: { rpc },
      storage,
      exportId: EXPORT_ID,
    });

    expect(storage.reads).toEqual([`profiles/${own}`]);
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({
      p_files: [
        { refused: "unsafe_key" },
        { refused: "outside_organization" },
        { missing: false, byteSize: own.length },
        { refused: "unsafe_key" },
      ],
    });
  });
});
