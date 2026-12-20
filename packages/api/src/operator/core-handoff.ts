import { createHash } from "node:crypto";

import { trustedMutationSource } from "@asym/auth/request-headers";
import { crossAppHref } from "@asym/database/app-base-path";
import { rpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import { generateProviderToken } from "../auth/auth-links";
import { linkOrigin } from "../auth/link-request";
import {
  CORE_LINK_GENERATION,
  newLinkSecrets,
  sealWithVerifier,
  verifierDigest,
} from "../auth/link-seal";
import {
  releaseLinkIssuanceLease,
  takeLinkIssuanceLease,
} from "../identity/protected-links";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";
import type { RequestSessionClient } from "../shared/request-session-client";
import { withOperatorOperation } from "../shared/with-operator-operation";

const inputSchema = z.strictObject({
  kind: z.enum(["invitation", "recovery"]),
  tenantId: z.guid().toLowerCase(),
  targetId: z.guid().toLowerCase(),
  email: z.email().max(320),
});

const targetSchema = z.object({
  surface: z.enum(["staff", "missionary", "donor_account"]),
  email: z.email(),
  user_id: z.guid().nullable(),
  invitation_selector: z.string().nullable(),
});

const issuedSchema = z.object({
  host: z.string().min(1),
  expires_at: z.string(),
});

const fail = (status: number) =>
  NextResponse.json(
    { error: status === 403 ? "Handoff refused." : "Handoff unavailable." },
    { status },
  );

const bytea = (value: Buffer) => `\\x${value.toString("hex")}`;

function surfaceApp(surface: "staff" | "missionary" | "donor_account") {
  if (surface === "staff") {
    return "admin";
  }

  if (surface === "donor_account") {
    return "donor";
  }

  return "missionary";
}

async function issueHandoff(
  client: RequestSessionClient,
  input: z.infer<typeof inputSchema>,
) {
  const args = {
    p_kind: input.kind,
    p_target_id: input.targetId,
    p_tenant_id: input.tenantId,
    p_email: input.email,
  };

  const before = await client.rpc("operator_handoff_target", args);

  if (before.error) {
    return fail(before.error.code === "42501" ? 403 : 503);
  }

  const target = targetSchema.parse(before.data);
  const { email, surface } = target;
  const lease = await takeLinkIssuanceLease(email);

  if (!lease) {
    return fail(409);
  }

  try {
    let userId = target.user_id;
    let credential: string;
    let innerDigest: string | null = null;

    if (input.kind === "invitation") {
      const selector = target.invitation_selector;

      if (!selector) {
        return fail(403);
      }

      if (!userId) {
        const token = await generateProviderToken("signup", email, null);

        if (
          token === null ||
          token === "unavailable" ||
          token.email.toLowerCase() !== email
        ) {
          return fail(503);
        }

        userId = token.userId;
      }

      const { verifier } = newLinkSecrets();
      credential = JSON.stringify({ email, selector, verifier });
      innerDigest = bytea(
        createHash("sha256")
          .update(`asym-membership-invitation:v1:${selector}:${verifier}`)
          .digest(),
      );
    } else {
      if (!userId) {
        return fail(403);
      }

      const token = await generateProviderToken("recovery", email, null);

      if (
        token === null ||
        token === "unavailable" ||
        token.userId !== userId ||
        token.email.toLowerCase() !== email
      ) {
        return fail(503);
      }

      credential = token.tokenHash;
    }

    const { selector, verifier } = newLinkSecrets();

    const sealed = sealWithVerifier(credential, verifier, {
      tenantId: input.tenantId,
      nameGeneration: CORE_LINK_GENERATION,
      surface,
      kind: input.kind,
      selector,
    });

    const finish = await client.rpc(
      "issue_operator_handoff",
      rpcArgs("issue_operator_handoff", {
        ...args,
        p_user_id: userId,
        p_selector: selector,
        p_digest: bytea(verifierDigest(selector, verifier)),
        p_sealed: bytea(sealed),
        p_invite_digest: innerDigest,
      }),
    );

    if (finish.error) {
      return fail(finish.error.code === "42501" ? 403 : 503);
    }

    const { host } = issuedSchema.parse(finish.data);
    const app = surfaceApp(surface);

    return NextResponse.json(
      {
        url:
          linkOrigin(host) +
          crossAppHref(app, `/auth/link/${selector}#v1.${verifier}`),
      },
      { status: 201 },
    );
  } finally {
    try {
      await releaseLinkIssuanceLease(email, lease);
    } catch (releaseError) {
      console.error("[operator-core-handoff] lease release failed", {
        error:
          releaseError instanceof Error
            ? releaseError.message
            : String(releaseError),
      });
    }
  }
}

export const POST = withOperatorOperation(
  async ({ sessionClient, request }) => {
    if (!trustedMutationSource(request)) {
      return fail(403);
    }

    let body: unknown;

    try {
      body = await ensureJsonBody(request);
    } catch (error) {
      return fail(error instanceof ApiHttpError ? error.status : 400);
    }

    const input = inputSchema.safeParse(body);

    if (!input.success) {
      return fail(400);
    }

    return await issueHandoff(sessionClient, input.data);
  },
);
