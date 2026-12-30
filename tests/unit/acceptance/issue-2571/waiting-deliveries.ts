import { expect } from "vitest";

import { CHUNK_RETRIES } from "../../../../packages/api/src/workflows/chunk-job";
import type { ChunkJob } from "../../../../packages/api/src/workflows/chunk-job";
import { deliver } from "../issue-2547/harness";
import type { outbox, SentEvent, World } from "../issue-2547/harness";

export const exhaustPauses = async (
  work: World,
  job: ChunkJob,
  box: ReturnType<typeof outbox>,
  event: SentEvent,
) => {
  for (let attempt = 0; attempt < CHUNK_RETRIES; attempt += 1) {
    await expect(deliver(work, job, box, event, attempt)).rejects.toThrow(
      "workflow_chunk_paused",
    );
  }

  await expect(deliver(work, job, box, event, CHUNK_RETRIES)).resolves.toEqual({
    outcome: "paused",
  });
};
