import type { Database, Json } from "@asym/database/types";
import { z } from "zod";

import {
  DonorCommitment,
  RecurringPausePreview,
} from "../donate/recurring-contract";
import type {
  RecurringDispatchPort,
  RecurringPaymentMethod,
  RecurringSetupAdapter,
  RecurringSetupIntent,
} from "../donate/recurring-contract";
import { cardDetails } from "../donate/recurring-operations/contract";
import { ApiHttpError, logApiError } from "../shared/http-errors";
import { isText } from "../shared/json-coerce";

const revision = z.int().nonnegative();
const command = { revision, key: z.guid() };
const setupId = z.guid();
const setupIntentId = z.string().regex(/^seti_[a-zA-Z0-9]+$/);

const prepared = z.object({
  setup_id: setupId,
  group_id: z.guid(),
  provider_account_id: z.string().regex(/^acct_[a-zA-Z0-9]+$/),
  customer_id: z.string().regex(/^cus_[a-zA-Z0-9]+$/),
  livemode: z.literal(false),
  revision,
});

const answer = z.object({
  outcome: z.string(),
  group_id: z.guid(),
  revision,
  op_id: z.guid(),
  status: z.string().optional(),
  term_rev: z.int().optional(),
  effective_date: z.iso.date().optional(),
  new_total_cents: z.int().positive().optional(),
});

const pauseAnswer = answer.extend({ op_id: z.guid().nullable() });

const CHANGED = "This gift has changed. Reload before trying again.";

const PAUSE_BUSY =
  "An earlier change to this gift is still being confirmed, so nothing was changed. Try again later.";

const REFUSALS = new Map<
  string,
  { status: number; text: string; code?: string }
>([
  [
    "recurring_fee_changed",
    {
      status: 409,
      text: "The card fee changed. Check the new total.",
      code: "fee_changed",
    },
  ],
  [
    "recurring_skip_too_late",
    {
      status: 409,
      text: "This gift is already being processed, so it was not skipped. You can choose to skip the one after it.",
    },
  ],
  [
    "recurring_skip_open",
    {
      status: 409,
      text: "You already asked to skip a gift. You can skip another one after that date.",
    },
  ],
  [
    "recurring_gift_paused",
    {
      status: 409,
      text: "This gift is paused, so there is no gift to skip.",
    },
  ],
  [
    "recurring_not_paused",
    { status: 409, text: "This gift is not paused any more." },
  ],
  [
    "recurring_pause_date_invalid",
    { status: 409, text: "Choose a later day to resume." },
  ],
  [
    "recurring_pause_unchanged",
    { status: 409, text: "This gift is already paused that way." },
  ],
]);

type Options = {
  stripeAccount: string;
  timeout: number;
  maxNetworkRetries: number;
};

type SetupClient = {
  setupIntents: {
    create: (
      params: {
        customer: string;
        payment_method_types: ["card"];
        usage: "off_session";
      },
      opts: Options & { idempotencyKey: string },
    ) => Promise<{ id: string; client_secret: string | null }>;
    retrieve: (
      id: string,
      params: Record<string, never>,
      opts: Options,
    ) => Promise<RecurringSetupIntent>;
  };
  paymentMethods: {
    retrieve: (
      id: string,
      params: Record<string, never>,
      opts: Options,
    ) => Promise<RecurringPaymentMethod>;
  };
};

export function createSetupAdapter(stripe: SetupClient): RecurringSetupAdapter {
  return {
    async createSetupIntent({
      account,
      customerId,
      idempotencyKey,
      timeoutMs,
    }) {
      const intent = await stripe.setupIntents.create(
        {
          customer: customerId,
          payment_method_types: ["card"],
          usage: "off_session",
        },
        {
          stripeAccount: account,
          timeout: timeoutMs,
          maxNetworkRetries: 0,
          idempotencyKey,
        },
      );

      if (!intent.client_secret) {
        throw new Error("Card setup unavailable");
      }

      return { setupIntentId: intent.id, clientSecret: intent.client_secret };
    },
    async retrieveSetupIntent({ account, setupIntentId: id, timeoutMs }) {
      const opts = {
        stripeAccount: account,
        timeout: timeoutMs,
        maxNetworkRetries: 0,
      };

      const intent = await stripe.setupIntents.retrieve(id, {}, opts);
      const method = intent.payment_method;

      if (!isText(method)) {
        return intent;
      }

      return {
        ...intent,
        payment_method: await stripe.paymentMethods.retrieve(method, {}, opts),
      };
    },
  };
}

type ChangeCommand =
  | "change_recurring_amount"
  | "cancel_recurring"
  | "set_recurring_pm"
  | "skip_recurring_gift";

type PauseCommand = "pause_recurring_gift" | "resume_recurring_gift";

type DonorCommand =
  | ChangeCommand
  | PauseCommand
  | "preview_recurring_pause"
  | "donor_recurring_commitments"
  | "donor_live_recurring_commitments"
  | "prepare_recurring_pm_setup"
  | "attach_recurring_setup";

type CommandArgs<Name extends DonorCommand> =
  Database["public"]["Functions"][Name]["Args"];

export type DonorRecurringRpc = <Name extends DonorCommand>(
  name: Name,
  args: CommandArgs<Name>,
) => PromiseLike<{
  data: unknown;
  error: { code?: string; message?: string } | null;
}>;

type Dependencies = {
  tenantId: string;
  rpc: DonorRecurringRpc;
  adapter: RecurringSetupAdapter;
  dispatch?: RecurringDispatchPort;
};

async function provider<T>(call: () => Promise<T>) {
  try {
    return await call();
  } catch {
    throw new ApiHttpError(503, "Card setup is unavailable. Try again.");
  }
}

export function donorRecurring({
  tenantId,
  rpc,
  adapter,
  dispatch,
}: Dependencies) {
  async function call<Name extends DonorCommand>(
    name: Name,
    args: CommandArgs<Name>,
  ) {
    const { data, error } = await rpc(name, args);

    if (!error) {
      return data;
    }

    if (error.code === "P0002" || error.code === "42501") {
      throw new ApiHttpError(404, "Monthly gift not found.");
    }

    const refusal = REFUSALS.get(error.message ?? "");

    if (refusal) {
      throw new ApiHttpError(
        refusal.status,
        refusal.text,
        undefined,
        refusal.code,
      );
    }

    if (error.code === "22023") {
      throw new ApiHttpError(400, "Check the amount and try again.");
    }

    if (
      error.message === "recurring_change_unsendable" &&
      (name === "pause_recurring_gift" ||
        name === "resume_recurring_gift" ||
        name === "preview_recurring_pause")
    ) {
      throw new ApiHttpError(409, PAUSE_BUSY);
    }

    if (error.code === "40001" || error.code === "55000") {
      throw new ApiHttpError(409, CHANGED);
    }

    throw new ApiHttpError(503, "Monthly gifts are unavailable. Try again.");
  }

  function changeArgs(
    groupId: string,
    input: { revision: number; key: string },
  ) {
    return {
      p_tenant: tenantId,
      p_group: groupId,
      p_rev: input.revision,
      p_key: input.key,
    };
  }

  async function sendNow(result: z.infer<typeof pauseAnswer>) {
    if (dispatch && result.op_id && result.outcome === "queued") {
      try {
        await dispatch.sendOperation(result.op_id);
      } catch (error) {
        logApiError("recurring.donor_change.dispatch", error);
      }
    }
  }

  async function enqueue<Name extends ChangeCommand>(
    name: Name,
    args: CommandArgs<Name>,
  ) {
    const result = answer.parse(await call(name, args));
    await sendNow(result);

    return result;
  }

  async function enqueuePause<Name extends PauseCommand>(
    name: Name,
    args: CommandArgs<Name>,
  ) {
    const result = pauseAnswer.parse(await call(name, args));
    await sendNow(result);

    return result;
  }

  async function prepare(groupId: string, rev: number) {
    const row = prepared.parse(
      await call("prepare_recurring_pm_setup", {
        p_tenant: tenantId,
        p_group: groupId,
        p_rev: rev,
      }),
    );

    if (row.group_id !== groupId || row.revision !== rev) {
      throw new ApiHttpError(409, "Reload this gift.");
    }

    return row;
  }

  return {
    async list(limit = 50) {
      return DonorCommitment.array().parse(
        await call("donor_recurring_commitments", {
          p_tenant: tenantId,
          p_limit: limit,
        }),
      );
    },
    async listLive(limit = 50) {
      return DonorCommitment.array().parse(
        await call("donor_live_recurring_commitments", {
          p_tenant: tenantId,
          p_limit: limit,
        }),
      );
    },
    async amount(groupId: string, body: Json) {
      const input = z
        .strictObject({
          ...command,
          lineId: z.guid(),
          cents: z.int().positive().max(99_999_999),
          fee: z.int().nonnegative().max(99_999_999),
        })
        .parse(body);

      return await enqueue("change_recurring_amount", {
        ...changeArgs(groupId, input),
        p_line: input.lineId,
        p_cents: input.cents,
        p_fee: input.fee,
      });
    },
    async cancel(groupId: string, body: Json) {
      return await enqueue(
        "cancel_recurring",
        changeArgs(groupId, z.strictObject(command).parse(body)),
      );
    },
    async skip(groupId: string, body: Json) {
      const input = z
        .strictObject({ ...command, date: z.iso.date() })
        .parse(body);

      return await enqueue("skip_recurring_gift", {
        ...changeArgs(groupId, input),
        p_date: input.date,
      });
    },
    async pause(groupId: string, body: Json) {
      const input = z
        .strictObject({
          ...command,
          startsOn: z.iso.date(),
          resumesOn: z.iso.date().nullable(),
        })
        .parse(body);

      return await enqueuePause("pause_recurring_gift", {
        ...changeArgs(groupId, input),
        p_starts_on: input.startsOn,
        p_resumes_on: input.resumesOn,
      });
    },
    async resume(groupId: string, body: Json) {
      const input = z
        .strictObject({ ...command, endsOn: z.iso.date() })
        .parse(body);

      return await enqueuePause("resume_recurring_gift", {
        ...changeArgs(groupId, input),
        p_ends_on: input.endsOn,
      });
    },
    async preview(
      groupId: string,
      action: "pause" | "resume",
      resumesOn: string | null,
    ) {
      return RecurringPausePreview.parse(
        await call("preview_recurring_pause", {
          p_tenant: tenantId,
          p_group: groupId,
          p_action: action,
          p_resumes_on: z.iso.date().nullable().parse(resumesOn),
        }),
      );
    },
    async setup(groupId: string, body: Json) {
      const input = z.strictObject({ revision }).parse(body);
      const row = await prepare(groupId, input.revision);
      const account = row.provider_account_id;

      const intent = await provider(() =>
        adapter.createSetupIntent({
          account,
          customerId: row.customer_id,
          idempotencyKey: `rec_setup:${row.setup_id}`,
          timeoutMs: 10_000,
        }),
      );

      await call("attach_recurring_setup", {
        p_tenant: tenantId,
        p_setup: row.setup_id,
        p_setup_intent_id: intent.setupIntentId,
      });

      return { account, setupId: row.setup_id, ...intent };
    },
    async confirm(groupId: string, body: Json) {
      const input = z
        .strictObject({ ...command, setupId, setupIntentId })
        .parse(body);

      const row = await prepare(groupId, input.revision);

      if (input.setupId !== row.setup_id) {
        throw new ApiHttpError(409, "Start card setup again.");
      }

      const intent = z
        .object({
          id: z.literal(input.setupIntentId),
          customer: z.literal(row.customer_id),
          status: z.literal("succeeded"),
          usage: z.literal("off_session"),
          livemode: z.literal(false),
          payment_method: z.object({
            id: z.string().regex(/^pm_[a-zA-Z0-9]+$/),
            customer: z.literal(row.customer_id),
            type: z.literal("card"),
            card: cardDetails,
          }),
        })
        .safeParse(
          await provider(() =>
            adapter.retrieveSetupIntent({
              account: row.provider_account_id,
              setupIntentId: input.setupIntentId,
              timeoutMs: 10_000,
            }),
          ),
        );

      if (!intent.success) {
        throw new ApiHttpError(409, "Complete card verification first.");
      }

      const method = intent.data.payment_method;

      return await enqueue("set_recurring_pm", {
        ...changeArgs(groupId, input),
        p_setup: input.setupId,
        p_pm_id: method.id,
        p_card: { ...method.card, setup_intent_id: intent.data.id },
      });
    },
  };
}
