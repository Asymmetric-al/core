import { DOMAIN_PROBE_PATH, signDomainProbe } from "@asym/auth/domain-probe";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { rpcArgs } from "@asym/database/types";
import { z } from "zod";

import { createDefaultProbeTransportPort } from "../../domains/ports";
import { createPageRegistrationExpiry } from "../../domains/registration-expiry";
import { checkWebsite, websitePorts } from "../../domains/website-health";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";

const pageSchema = z
  .array(
    z.object({
      generation: z.string().regex(/^[1-9][0-9]*$/),
      host: z.string(),
      record_name: z.string().nullable(),
      digest: z.string().nullable(),
      observed_at: z.string(),
    }),
  )
  .max(20);

type Binding = z.infer<typeof pageSchema>[number];

interface Worker {
  rpc: (
    name: "website_recheck_page" | "record_website_recheck",
    args: Record<string, string | boolean | null>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
}

async function frontServes(binding: Binding) {
  const key = process.env.FRONT_STAMP_KEY_ADMIN ?? process.env.FRONT_STAMP_KEY;

  if (!key || !Number.isSafeInteger(Number(binding.generation))) {
    return false;
  }

  const signed = await signDomainProbe({
    host: binding.host,
    target: "front",
    generation: Number(binding.generation),
    key,
    now: Date.now(),
  });

  const result = await createDefaultProbeTransportPort().fetchSignedProbe({
    host: binding.host,
    url: `https://${binding.host}${DOMAIN_PROBE_PATH}`,
    probeHeader: signed.header,
  });

  return (
    result.ok &&
    result.tlsValid &&
    result.tlsHostMatched &&
    result.status === 200 &&
    result.digest === signed.expectedDigest
  );
}

async function observe(
  binding: Binding,
  registrationExpiry: ReturnType<typeof createPageRegistrationExpiry>,
) {
  const control =
    binding.record_name && binding.digest
      ? { name: binding.record_name, digest: binding.digest }
      : null;

  const [health, front, registration] = await Promise.all([
    checkWebsite(binding.host, control, websitePorts()),
    frontServes(binding).catch(() => false),
    registrationExpiry(binding.host),
  ]);

  return {
    p_control: health.control,
    p_https: health.https && front,
    p_refusals: health.refusals,
    p_registration: registration.status,
    p_expires_at: registration.expiresAt,
  };
}

const DECIMAL_BIGINT_RE = /^(?:0|[1-9][0-9]*)$/;

export async function recheckPage(
  after: string,
  client: AdminSupabaseClient | Worker,
  inspect = observe,
) {
  if (!DECIMAL_BIGINT_RE.test(after)) {
    throw new Error("Invalid website recheck cursor");
  }

  const { data, error } =
    "from" in client
      ? await client.rpc(
          "website_recheck_page",
          rpcArgs("website_recheck_page", {
            p_after: after,
          }),
        )
      : await client.rpc("website_recheck_page", { p_after: after });

  if (error !== null) {
    throw new Error("Website recheck listing unavailable");
  }

  const page = pageSchema.parse(data);
  const registrationExpiry = createPageRegistrationExpiry();

  for (let offset = 0; offset < page.length; offset += 4) {
    await Promise.all(
      page.slice(offset, offset + 4).map(async (binding) => {
        const result = await inspect(binding, registrationExpiry);

        const saved =
          "from" in client
            ? await client.rpc(
                "record_website_recheck",
                rpcArgs("record_website_recheck", {
                  p_generation: binding.generation,
                  p_observed_at: binding.observed_at,
                  ...result,
                }),
              )
            : await client.rpc("record_website_recheck", {
                p_generation: binding.generation,
                p_observed_at: binding.observed_at,
                ...result,
              });

        if (
          saved.error !== null ||
          !z.boolean().safeParse(saved.data).success
        ) {
          throw new Error("Website recheck record unavailable");
        }
      }),
    );
  }

  const lastBinding = page.at(19);

  return page.length === 20 && lastBinding ? lastBinding.generation : null;
}

export const websiteRecheck = inngest.createFunction(
  {
    id: "website-recheck",
    triggers: [{ cron: "0 */6 * * *" }],
    concurrency: [{ limit: 1 }],
    retries: 2,
  },
  async ({ step }) => {
    let cursor: string | null = "0";

    while (cursor !== null) {
      const after: string = cursor;
      cursor = await step.run(`website-page-${after}`, () =>
        recheckPage(after, requireWorkflowAdminClient("website_recheck")),
      );
    }
  },
);
