import { MAILBOX_POLICY } from "@asym/email/mailbox";
import { serverEnv } from "@asym/env";
import { z } from "zod";

import {
  forwardingConfirmationAnswer,
  storedAddressDesk,
  supportAddressDetailsAnswer,
  supportAddressObstacle,
  supportAddressObstacles,
  supportAddressReviewAnswer,
  supportAddressSetupAnswer,
} from "./address-setup-answers";
import type {
  ForwardingConfirmation,
  SupportAddressDesk,
  SupportAddressDetails,
  SupportAddressRefusalDetails,
  SupportAddressReview,
  SupportAddressSetup,
} from "./address-setup-answers";
import { SETUP_REFUSALS } from "./address-setup-words";
import type { SetupRefusal } from "./address-setup-words";
import { commandAnswer, SupportConflictError } from "./conflict";
import type { SupportCommandPorts } from "./conflict";
import type {
  addressSetupStepSchema,
  letInOlderMailSchema,
  registerAddressSetupSchema,
  saveAddressSetupSchema,
} from "./address-setup-schemas";

export class SupportAddressSetupError extends SupportConflictError {
  readonly refusal: SetupRefusal;
  readonly details: SupportAddressRefusalDetails;

  constructor(
    refusal: SetupRefusal,
    details: SupportAddressRefusalDetails = {},
  ) {
    super(`setup_${refusal}`, SETUP_REFUSALS[refusal]);
    this.name = "SupportAddressSetupError";
    this.refusal = refusal;
    this.details = details;
  }
}

export const setsUpAddresses = () =>
  String(serverEnv.SUPPORT_ADDRESS_SETUP_ENABLED) === "true";

function requireAddressSetupOn() {
  if (!setsUpAddresses()) {
    throw new SupportConflictError(
      "address_setup_off",
      "Setting up an email address isn’t available here yet.",
    );
  }
}

const savedSetup = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("saved"), setup: supportAddressSetupAnswer }),
  z.object({
    outcome: z.enum(["changed", "ended", "not_live"]),
    setup: supportAddressSetupAnswer,
  }),
  z.object({
    outcome: z.literal("not_ready"),
    unmet: z.array(supportAddressObstacle),
  }),
  z.object({ outcome: z.literal("older_mail_changed") }),
  ...supportAddressObstacles,
]);

function toSetup(answer: z.output<typeof savedSetup>): SupportAddressSetup {
  if (answer.outcome === "saved") {
    return answer.setup;
  }

  if ("setup" in answer) {
    throw new SupportAddressSetupError(answer.outcome, {
      current: answer.setup,
    });
  }

  const { outcome, ...details } = answer;

  throw new SupportAddressSetupError(outcome, details);
}

export async function readAddressSetups({
  session,
  tenantId,
}: SupportCommandPorts): Promise<SupportAddressDesk> {
  const answer = commandAnswer(
    "read_support_address_setups",
    storedAddressDesk,
    await session.rpc("read_support_address_setups", {
      p_tenant_id: tenantId,
    }),
  );

  return answer.allowed ? { ...answer, canStart: setsUpAddresses() } : answer;
}

export async function saveAddressSetup(
  { session, tenantId }: SupportCommandPorts,
  input: z.output<typeof saveAddressSetupSchema>,
): Promise<SupportAddressSetup> {
  requireAddressSetupOn();

  return toSetup(
    commandAnswer(
      "save_support_address_setup",
      savedSetup,
      await session.rpc("save_support_address_setup", {
        p_tenant_id: tenantId,
        p_request_id: input.requestId,
        p_setup_id: input.setupId,
        p_expected_revision: input.expectedRevision,
        p_inbox_id: input.inboxId,
        p_path: input.path,
        p_public_address: input.publicAddress,
        p_address_policy: input.publicAddress === null ? null : MAILBOX_POLICY,
        p_mail_service: input.mailService,
      }),
    ),
  );
}

export async function cancelAddressSetup(
  { session, tenantId }: SupportCommandPorts,
  input: z.output<typeof addressSetupStepSchema>,
): Promise<SupportAddressSetup> {
  return toSetup(
    commandAnswer(
      "cancel_support_address_setup",
      savedSetup,
      await session.rpc("cancel_support_address_setup", {
        p_tenant_id: tenantId,
        p_request_id: input.requestId,
        p_setup_id: input.setupId,
        p_expected_revision: input.expectedRevision,
      }),
    ),
  );
}

export async function readAddressSetup(
  { session, tenantId }: SupportCommandPorts,
  setupId: string,
): Promise<SupportAddressDetails> {
  return commandAnswer(
    "read_support_address_setup",
    supportAddressDetailsAnswer,
    await session.rpc("read_support_address_setup", {
      p_tenant_id: tenantId,
      p_setup_id: setupId,
    }),
  );
}

export async function registerAddressSetup(
  { session, tenantId }: SupportCommandPorts,
  input: z.output<typeof registerAddressSetupSchema>,
): Promise<SupportAddressSetup> {
  requireAddressSetupOn();

  return toSetup(
    commandAnswer(
      "register_support_address_setup",
      savedSetup,
      await session.rpc("register_support_address_setup", {
        p_tenant_id: tenantId,
        p_request_id: input.requestId,
        p_setup_id: input.setupId,
        p_expected_revision: input.expectedRevision,
        p_takes_from_inbox_id: input.takesFromInboxId,
      }),
    ),
  );
}

export async function readAddressReview(
  { session, tenantId }: SupportCommandPorts,
  setupId: string,
): Promise<SupportAddressReview> {
  return commandAnswer(
    "read_support_address_review",
    supportAddressReviewAnswer,
    await session.rpc("read_support_address_review", {
      p_tenant_id: tenantId,
      p_setup_id: setupId,
    }),
  );
}

export async function readForwardingConfirmation(
  { session, tenantId }: SupportCommandPorts,
  setupId: string,
): Promise<ForwardingConfirmation> {
  return commandAnswer(
    "read_support_forwarding_confirmation",
    forwardingConfirmationAnswer,
    await session.rpc("read_support_forwarding_confirmation", {
      p_tenant_id: tenantId,
      p_setup_id: setupId,
    }),
  );
}

async function requireAddressSetupOnOrLive(
  ports: SupportCommandPorts,
  setupId: string,
) {
  if (setsUpAddresses()) {
    return;
  }

  const details = await readAddressSetup(ports, setupId);

  if (!details.allowed || details.setup.stage !== "active") {
    requireAddressSetupOn();
  }
}

export async function activateAddressSetup(
  ports: SupportCommandPorts,
  input: z.output<typeof addressSetupStepSchema>,
): Promise<SupportAddressSetup> {
  await requireAddressSetupOnOrLive(ports, input.setupId);

  const { session, tenantId } = ports;

  return toSetup(
    commandAnswer(
      "activate_support_address_setup",
      savedSetup,
      await session.rpc("activate_support_address_setup", {
        p_tenant_id: tenantId,
        p_request_id: input.requestId,
        p_setup_id: input.setupId,
        p_expected_revision: input.expectedRevision,
      }),
    ),
  );
}

export async function letInOlderSupportMail(
  { session, tenantId }: SupportCommandPorts,
  input: z.output<typeof letInOlderMailSchema>,
): Promise<SupportAddressSetup> {
  return toSetup(
    commandAnswer(
      "let_in_older_support_mail",
      savedSetup,
      await session.rpc("let_in_older_support_mail", {
        p_tenant_id: tenantId,
        p_request_id: input.requestId,
        p_setup_id: input.setupId,
        p_expected_revision: input.expectedRevision,
        p_until: input.until,
        p_count: input.count,
      }),
    ),
  );
}
