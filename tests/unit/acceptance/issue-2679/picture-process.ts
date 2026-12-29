import { writeSync } from "node:fs";

import { z } from "zod";

const [tenantId, userId, assignmentId, assetId, stop] = z
  .tuple([z.guid(), z.guid(), z.guid(), z.guid(), z.string()])
  .parse(process.argv.slice(2));

const origin = new URL(z.url().parse(process.env.WP6_MEDIA_IT_URL));

if (!["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname)) {
  throw new Error("Local Storage required");
}

const request = new AbortController();

function checkpoint(step: string) {
  if (stop === `leave at ${step}`) {
    request.abort();
  }

  if (stop === step) {
    writeSync(1, step);
    process.kill(process.pid, "SIGKILL");
  }
}

const transport = globalThis.fetch;
let writes = 0;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);

  if (url.origin !== origin.origin) {
    throw new Error("Unexpected Storage host");
  }

  const action = url.pathname.endsWith("/rpc/cms_media_preparation")
    ? z
        .object({ p_action: z.string() })
        .parse(JSON.parse(z.string().parse(init?.body))).p_action
    : null;

  const object = url.pathname.includes("/storage/v1/object/");

  if (action === "declare") {
    checkpoint("before declaration");
  }

  if (action === "ready") {
    checkpoint("before commit");
  }

  if (object && init?.method === "DELETE") {
    checkpoint("before cleanup");
  }

  const response = await transport(input, init);

  if (response.ok && action === "begin") {
    checkpoint("begin");
  }

  if (response.ok && object && init?.method === "POST") {
    writes++;
    checkpoint(`stored ${writes}`);
  }

  if (response.ok && action === "ready") {
    checkpoint("after commit");
  }

  return response;
};

async function prepare() {
  const { finalizeMediaUpload } = await import("@asym/api/storage/media-store");
  const started = performance.now();

  const asset = await finalizeMediaUpload(
    {
      userId,
      tenantId,
      email: "editor@example.test",
      role: "admin",
      profileId: userId,
      isAuthenticated: true,
      memberships: [
        {
          tenantId,
          role: "staff",
          staffRole: "development",
          isActive: true,
          isTenantAdmin: false,
        },
      ],
      assignment: {
        assignmentId,
        userId,
        tenantId,
        revision: "rev-1",
        membershipRole: "staff",
        staffRole: "development",
        isTenantAdmin: false,
      },
    },
    { lane: "cms", assetId, signal: request.signal },
  );

  if (stop.startsWith("leave at ") && !request.signal.aborted) {
    throw new Error("The request did not reach the interruption point");
  }

  writeSync(
    1,
    JSON.stringify({
      status: asset.status,
      writes,
      ms: Math.round(performance.now() - started),
      peakKiB: process.resourceUsage().maxRSS,
    }),
  );
}

prepare().catch(() => {
  process.exitCode = 1;
});
