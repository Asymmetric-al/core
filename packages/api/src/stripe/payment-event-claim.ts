import type { getAdminClient } from "@asym/database/supabase/admin";
import { z } from "zod";

import type { RecurringInvoice } from "../donate/recurring-contract";
import {
  ACCOUNT_BUSY_WAIT_MS,
  FINAL_EVENT_STATUSES,
  INVOICE_READ_TIMEOUT_MS,
  PAYMENT_EVENT_LEASE_SECONDS,
  PAYMENT_EVENT_REQUEST_BUDGET_MS,
} from "./payment-event-types";

type AdminClient = NonNullable<ReturnType<typeof getAdminClient>["client"]>;

type StoredEventState = {
  processing_status: string;
  next_attempt_at: string | null;
  lease_expires_at: string | null;
};

export type PaidInvoiceRead =
  | { state: "not_needed" | "not_allowed" | "failed" }
  | { state: "read"; invoice: RecurringInvoice };

const LAST_READ_RESERVE_MS = 500;

const rateLimited = z.object({ statusCode: z.literal(429) });

const accountBusy = z.object({ outcome: z.literal("account_busy") });

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const isLater = (at: string | null) =>
  at !== null && Date.parse(at) > Date.now();

export function answerFromStoredEvent(event: StoredEventState) {
  if (FINAL_EVENT_STATUSES.has(event.processing_status)) {
    return { terminal: true, outcome: event.processing_status };
  }

  if (
    event.processing_status === "processing" &&
    isLater(event.lease_expires_at)
  ) {
    return { terminal: false, outcome: "lease_active" };
  }

  if (event.processing_status === "failed" && isLater(event.next_attempt_at)) {
    return { terminal: false, outcome: "not_due" };
  }

  return null;
}

export async function readPaidInvoice(
  read: (timeoutMs: number) => Promise<RecurringInvoice>,
): Promise<PaidInvoiceRead> {
  const deadline = Date.now() + INVOICE_READ_TIMEOUT_MS;

  for (let tries = 0; ; tries += 1) {
    try {
      return { state: "read", invoice: await read(deadline - Date.now()) };
    } catch (error) {
      const wait = Math.min(2000, 250 * 2 ** tries) * (0.5 + Math.random() / 2);

      if (
        !rateLimited.safeParse(error).success ||
        Date.now() + wait + LAST_READ_RESERVE_MS >= deadline
      ) {
        return { state: "failed" };
      }

      await pause(wait);
    }
  }
}

async function accountLooksFree(
  db: AdminClient,
  accountId: string,
  deadline: number,
) {
  const late = new AbortController();

  const timer = setTimeout(() => {
    late.abort();
  }, deadline - Date.now());

  try {
    const { data, error } = await db
      .from("payment_provider_accounts")
      .select("sync_lease_event_id, sync_lease_expires_at")
      .eq("provider_account_id", accountId)
      .eq("livemode", false)
      .abortSignal(late.signal)
      .maybeSingle();

    return (
      error === null &&
      (data === null ||
        data.sync_lease_event_id === null ||
        !isLater(data.sync_lease_expires_at))
    );
  } finally {
    clearTimeout(timer);
  }
}

async function accountFreeBefore(
  db: AdminClient,
  accountId: string,
  deadline: number,
) {
  for (;;) {
    const wait = 50 + Math.random() * 100;

    if (Date.now() + wait >= deadline) {
      return false;
    }

    await pause(wait);

    if (await accountLooksFree(db, accountId, deadline)) {
      return Date.now() < deadline;
    }
  }
}

export async function claimWhenAccountFree(
  db: AdminClient,
  eventId: string,
  accountId: string | null,
  requestStarted: number,
) {
  const deadline = Math.min(
    Date.now() + ACCOUNT_BUSY_WAIT_MS,
    requestStarted + PAYMENT_EVENT_REQUEST_BUDGET_MS,
  );

  for (;;) {
    const claim = await db.rpc("claim_provider_event", {
      p_event_id: eventId,
      p_lease_seconds: PAYMENT_EVENT_LEASE_SECONDS,
    });

    if (
      accountId === null ||
      !accountBusy.safeParse(claim.data).success ||
      !(await accountFreeBefore(db, accountId, deadline))
    ) {
      return claim;
    }
  }
}
