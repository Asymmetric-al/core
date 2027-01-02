import { randomUUID } from "node:crypto";

import { markSharedOriginSessionChange } from "@asym/auth/clipboard-reset";
import { getAuthContext } from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { trustedMutationSource } from "@asym/auth/request-headers";
import {
  sessionCookieClears,
  sessionCookiePolicyForRequest,
} from "@asym/database/session-cookie";
import { NextRequest, after } from "next/server";
import type { NextResponse } from "next/server";
import { z } from "zod";

import {
  closureDigest,
  endSecret,
  keepSecret,
  newCode,
  newSecret,
  readSecret,
} from "./code";
import { closureConnection } from "./connection";
import type { ClosureConnection } from "./connection";
import { closureCodeMail } from "./mail";
import { readOwner } from "./owner";
import { readAuthSender } from "../../auth/auth-mail";
import type { AuthSender } from "../../auth/auth-mail";
import { refuseUnlessCoreName } from "../../auth/core-name-only";
import { surfaceOfRequest } from "../../auth/doorway-page";
import { noStoreJson } from "../../auth/sign-in-answers";
import { mailNotSent } from "../../auth/unsent-link";
import { ensureJsonBody } from "../../shared/http-errors";
import type { CloseOutcome, ClosureOwner } from "../protected-links";

const ANSWERS = {
  off: [404, "UNAVAILABLE", "Closing an account isn’t available here yet."],
  origin: [403, "REFUSED", "Reload the page, then try again."],
  invalid: [400, "INVALID", "Check what you entered, then try again."],
  signedOut: [401, "SIGNED_OUT", "Sign in again to close your account."],
  unavailable: [
    503,
    "TRY_AGAIN",
    "We can’t check your account right now. Try again in a few minutes.",
  ],
  notMember: [
    403,
    "REFUSED",
    "Sign in to this account’s own page to close it.",
  ],
  noMail: [
    503,
    "MAIL_UNAVAILABLE",
    "This organization can’t send email right now, so we couldn’t send a code. Ask the organization for help.",
  ],
  unsent: [
    503,
    "MAIL_NOT_SENT",
    "We couldn’t send a code to your sign-in email. Wait a minute, then try again. If it keeps failing, ask the organization for help.",
  ],
  tooMany: [
    429,
    "TOO_MANY",
    "You can ask for one code a minute, and five an hour. Wait, then try again.",
  ],
  closed: [409, "ALREADY_CLOSED", "This account is already closed."],
  wrongCode: [
    422,
    "CODE_REFUSED",
    "That code didn’t work. Check it, or send a new one.",
  ],
  lastAdministrator: [
    409,
    "LAST_ADMINISTRATOR",
    "You’re the last administrator of an organization. In Mission Control, open Settings, then Teams, and make someone else an administrator. Then close your account.",
  ],
  operator: [
    409,
    "OPERATOR",
    "You’re a platform operator. Ask another operator to take you off the operator list, then close your account.",
  ],
  proofRequired: [
    409,
    "PROOF_REQUIRED",
    "Your code has expired or was not confirmed. Send a new one to go on.",
  ],
  notClosed: [
    503,
    "NOT_CLOSED",
    "We couldn’t confirm the closure. You can safely try again.",
  ],
  uncertain: [
    503,
    "UNCERTAIN",
    "We couldn’t confirm whether your account closed. You can safely try again.",
  ],
} as const satisfies Record<string, readonly [number, string, string]>;

function refuse(answer: keyof typeof ANSWERS): NextResponse {
  const [status, code, error] = ANSWERS[answer];

  return noStoreJson(
    { ok: false, code: `ACCOUNT_CLOSURE_${code}`, error },
    status,
  );
}

const REFUSED_CLOSE = {
  last_administrator: "lastAdministrator",
  operator: "operator",
  proof_required: "proofRequired",
  signed_out: "signedOut",
  not_closed: "notClosed",
  uncertain: "uncertain",
} as const satisfies Record<
  Exclude<CloseOutcome["state"], "closed">,
  keyof typeof ANSWERS
>;

const NOT_ISSUED = {
  closed: "closed",
  no_session: "signedOut",
  too_many: "tooMany",
} as const;

const ROLE_OF_SURFACE = {
  staff: "staff",
  missionary: "missionary",
  donor_account: "donor",
} as const;

const sendBody = z.strictObject({});

const proveBody = z.strictObject({
  code: z
    .string()
    .max(64)
    .transform((code) => code.replaceAll(/[\s-]/g, ""))
    .refine((code) => /^\d{8}$/.test(code)),
});

const closeBody = z.strictObject({ confirm: z.literal(true) });

const BODY_BYTES = 1024;

export interface AccountClosurePorts {
  connect: () => ClosureConnection | null;
  readOwner: () => Promise<ClosureOwner | null | "unavailable">;
  readContext: (
    request: Request,
    options?: { roleClass: "donor"; tenantStatus: "suspended" },
  ) => Promise<{
    assignment?: Pick<
      NonNullable<AuthContext["assignment"]>,
      "userId" | "assignmentId" | "tenantId" | "membershipRole"
    > | null;
  }>;
  readSender: (tenantId: string) => Promise<Pick<AuthSender, "id"> | null>;
}

const livePorts: AccountClosurePorts = {
  connect: closureConnection,
  readOwner,
  readContext: getAuthContext,
  readSender: readAuthSender,
};

interface Step<Body> {
  request: Request;
  body: Body;
  owner: ClosureOwner;
  connection: ClosureConnection;
}

async function readBody<Body>(
  request: Request,
  schema: z.ZodType<Body>,
): Promise<z.ZodSafeParseResult<Body> | null> {
  try {
    return schema.safeParse(
      await ensureJsonBody(request, { maxBytes: BODY_BYTES }),
    );
  } catch {
    return null;
  }
}

async function followUp(
  { finishClosure }: ClosureConnection,
  obligationId: string,
): Promise<void> {
  try {
    await finishClosure(obligationId);
  } catch {
    console.error("[auth] account_closure_follow_up_deferred");
  }
}

function endSession(request: Request, response: NextResponse): NextResponse {
  const policy = sessionCookiePolicyForRequest(request);

  if (policy) {
    const held = new NextRequest(request.url, {
      headers: request.headers,
    }).cookies.getAll();

    for (const { name, value, options } of sessionCookieClears(policy, held)) {
      response.cookies.set(name, value, options);
    }
  }

  const ended = markSharedOriginSessionChange(response);
  ended.headers.append("set-cookie", endSecret(request));

  return ended;
}

export function createAccountClosure(overrides: Partial<AccountClosurePorts>) {
  const ports = { ...livePorts, ...overrides };

  const step =
    <Body>(
      schema: z.ZodType<Body>,
      run: (step: Step<Body>) => Promise<NextResponse>,
    ) =>
    async (request: Request): Promise<Response> => {
      const refusal = refuseUnlessCoreName(request);

      if (refusal) {
        return refusal;
      }

      const connection = ports.connect();

      if (!connection || !surfaceOfRequest(request)) {
        return refuse("off");
      }

      if (!trustedMutationSource(request)) {
        return refuse("origin");
      }

      const body = await readBody(request, schema);

      if (!body?.success) {
        return refuse("invalid");
      }

      const owner = await ports.readOwner();

      if (owner === "unavailable") {
        return refuse("unavailable");
      }

      if (!owner) {
        return refuse("signedOut");
      }

      try {
        return await run({ request, body: body.data, owner, connection });
      } catch {
        console.error("[auth] account_closure_unavailable");

        return refuse("unavailable");
      }
    };

  async function status(request: Request): Promise<Response> {
    const refusal = refuseUnlessCoreName(request);

    return (
      refusal ??
      noStoreJson({
        available:
          surfaceOfRequest(request) !== null && ports.connect() !== null,
      })
    );
  }

  const sendCode = step(
    sendBody,
    async ({ request, owner, connection: { issueCode, mail } }) => {
      const surface = surfaceOfRequest(request);
      const active = await ports.readContext(request);

      const { assignment } =
        !active.assignment && surface === "donor_account"
          ? await ports.readContext(request, {
              roleClass: "donor",
              tenantStatus: "suspended",
            })
          : active;

      if (
        !surface ||
        assignment?.userId !== owner.userId ||
        assignment.membershipRole !== ROLE_OF_SURFACE[surface]
      ) {
        return refuse("notMember");
      }

      const { tenantId, assignmentId } = assignment;

      if (!(await ports.readSender(tenantId))) {
        return refuse("noMail");
      }

      const code = newCode();
      const secret = newSecret();
      const issued = await issueCode(owner, closureDigest(secret, code));

      if (!issued.issued) {
        return refuse(NOT_ISSUED[issued.reason]);
      }

      let delivery: "sent" | "uncertain" = "uncertain";

      try {
        const outcome = await mail.deliver(
          {
            tenantId,
            membershipId: assignmentId,
            requestId: randomUUID(),
            userId: owner.userId,
            mailbox: issued.mailbox,
          },
          closureCodeMail(code),
        );

        if (mailNotSent(outcome)) {
          return refuse("unsent");
        }

        delivery = outcome.status === "sent" ? "sent" : "uncertain";
      } catch {
        console.error("[auth] account_closure_mail_uncertain");
      }

      const sent = noStoreJson({ ok: true, delivery });
      sent.headers.append("set-cookie", keepSecret(request, secret));

      return sent;
    },
  );

  const proveCode = step(
    proveBody,
    async ({ request, body, owner, connection: { proveCode: prove } }) => {
      const secret = readSecret(request);

      return secret !== null &&
        (await prove(owner, closureDigest(secret, body.code)))
        ? noStoreJson({ ok: true })
        : refuse("wrongCode");
    },
  );

  const close = step(closeBody, async ({ request, owner, connection }) => {
    const outcome = await connection.closeAccount(owner);

    if (outcome.state !== "closed") {
      return refuse(REFUSED_CLOSE[outcome.state]);
    }

    after(() => followUp(connection, outcome.obligationId));

    return endSession(
      request,
      noStoreJson({
        ok: true,
        status: "closed",
        stopsMonthlyGifts: outcome.stopsMonthlyGifts,
      }),
    );
  });

  return { status, sendCode, proveCode, close };
}

const live = createAccountClosure({});

export const GET = live.status;
export const POST = live.close;
export const codePOST = live.sendCode;
export const proofPOST = live.proveCode;
