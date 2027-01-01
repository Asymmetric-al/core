import { after } from "next/server";
import { z } from "zod";

import { readHeldSupportMail } from "./address-mail";
import { requestSupportMailRelease } from "./address-mail-wake";
import {
  activateAddressSetup,
  cancelAddressSetup,
  letInOlderSupportMail,
  readAddressReview,
  readAddressSetup,
  readAddressSetups,
  readForwardingConfirmation,
  registerAddressSetup,
  saveAddressSetup,
  SupportAddressSetupError,
} from "./address-setup";
import type { SupportAddressSetup } from "./address-setup-answers";
import {
  addressSetupStepSchema,
  letInOlderMailSchema,
  registerAddressSetupSchema,
  saveAddressSetupSchema,
} from "./address-setup-schemas";
import { supportCommandPorts } from "./conflict";
import type { SupportCommandPorts } from "./conflict";
import {
  readJsonBody,
  toApiErrorResponse,
  withSupportHubAccess,
} from "./route-helpers";

type SetupContext = { params: Promise<{ id: string }> };

const NO_STORE = { headers: { "Cache-Control": "private, no-store" } };

const step = addressSetupStepSchema.omit({ setupId: true });
const registration = registerAddressSetupSchema.omit({ setupId: true });
const choice = letInOlderMailSchema.omit({ setupId: true });

async function answers(
  request: Request,
  failure: string,
  run: (ports: SupportCommandPorts) => Promise<Response>,
) {
  return await withSupportHubAccess(request, async () => {
    try {
      return await run(supportCommandPorts());
    } catch (error) {
      if (error instanceof SupportAddressSetupError) {
        const { message, code, details } = error;

        return Response.json(
          { error: message, code, details },
          { status: 409 },
        );
      }

      return toApiErrorResponse(error, failure);
    }
  });
}

async function forSetup(
  { params }: SetupContext,
  run: (setupId: string) => Promise<Response>,
) {
  const { success, data } = z.guid().safeParse((await params).id);

  return success
    ? await run(data)
    : Response.json({ error: "Not found." }, { status: 404 });
}

function reads<Answer>(
  failure: string,
  read: (ports: SupportCommandPorts) => Promise<Answer>,
) {
  return async (request: Request) =>
    await answers(request, failure, async (ports) =>
      Response.json(await read(ports), NO_STORE),
    );
}

function readsSetup<Answer>(
  failure: string,
  read: (ports: SupportCommandPorts, setupId: string) => Promise<Answer>,
) {
  return async (request: Request, context: SetupContext) =>
    await answers(
      request,
      failure,
      async (ports) =>
        await forSetup(context, async (setupId) =>
          Response.json(await read(ports, setupId), NO_STORE),
        ),
    );
}

function takesStep<Input extends object>(
  failure: string,
  schema: z.ZodType<Input>,
  take: (
    ports: SupportCommandPorts,
    input: Input & { setupId: string },
  ) => Promise<SupportAddressSetup>,
  { releasesMail = false } = {},
) {
  return async (request: Request, context: SetupContext) =>
    await answers(
      request,
      failure,
      async (ports) =>
        await forSetup(context, async (setupId) => {
          const body = await readJsonBody(request, schema);

          if (!body.ok) {
            return body.response;
          }

          const setup = await take(ports, { ...body.body, setupId });

          if (releasesMail) {
            after(() => requestSupportMailRelease(ports.tenantId, setup));
          }

          return Response.json(setup);
        }),
    );
}

export const GET = reads(
  "Failed to load the email addresses.",
  readAddressSetups,
);

export async function POST(request: Request) {
  return await answers(request, "Failed to save this setup.", async (ports) => {
    const body = await readJsonBody(request, saveAddressSetupSchema);

    return body.ok
      ? Response.json(await saveAddressSetup(ports, body.body))
      : body.response;
  });
}

export const GET_SETUP = readsSetup(
  "Failed to load this setup.",
  readAddressSetup,
);

export const GET_REVIEW = readsSetup(
  "Failed to load the review of this setup.",
  readAddressReview,
);

export const GET_CONFIRMATION = readsSetup(
  "Failed to load the code of the mail service.",
  readForwardingConfirmation,
);

export const GET_HELD_MAIL = reads(
  "Failed to load the mail that waits.",
  readHeldSupportMail,
);

export const POST_REGISTER = takesStep(
  "Failed to keep mail for this address.",
  registration,
  registerAddressSetup,
);

export const POST_ACTIVATE = takesStep(
  "Failed to activate this address.",
  step,
  activateAddressSetup,
  { releasesMail: true },
);

export const POST_CANCEL = takesStep(
  "Failed to cancel this setup.",
  step,
  cancelAddressSetup,
);

export const POST_OLDER_MAIL = takesStep(
  "Failed to let the older mail in.",
  choice,
  letInOlderSupportMail,
  { releasesMail: true },
);
