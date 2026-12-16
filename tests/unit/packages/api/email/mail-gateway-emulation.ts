type Row = Record<string, unknown>;

export type MailWorld = {
  logs: Row[];
  gift: (tenantId: unknown, giftId: unknown) => Row | undefined;
  gate?: (
    table: string,
    operation: "insert" | "update",
    payload: Row,
  ) => Promise<void> | void;
  ops?: string[];
  now?: () => Date;
};

type Answer = {
  data: unknown;
  error: { code: string; message: string } | null;
};

const refuse = (code: string, message: string): Answer => ({
  data: null,
  error: { code, message },
});

const ENDED_FOR_FOLLOW_UP = new Set(["failed", "not_sent", "suppressed"]);
const OPEN = new Set(["pending", "submitting"]);
const WENT = new Set(["sent", "bounced", "complained"]);
const MINUTE = 60_000;

function answerOf(row: Row, extra: Row = {}) {
  return {
    id: row.id,
    status: row.status,
    submission_key: row.idempotency_key,
    resend_of: row.resend_of ?? null,
    request_digest: row.request_digest ?? null,
    error_code: row.error_code ?? null,
    message_id: row.resend_message_id ?? null,
    requested_at: row.requested_at,
    ...extra,
  };
}

async function writeGift(
  world: MailWorld,
  row: Row,
  fields: Row,
  unlessSent: boolean,
) {
  const gift = world.gift(row.tenant_id, row.staged_gift_id);

  if (!gift) {
    return false;
  }

  if (unlessSent && gift.receipt_status === "sent") {
    return false;
  }

  await world.gate?.("staged_gifts", "update", fields);
  world.ops?.push("update staged_gifts");
  Object.assign(gift, fields, {
    updated_at: (world.now?.() ?? new Date()).toISOString(),
  });

  return true;
}

async function writeLog(world: MailWorld, row: Row, fields: Row) {
  await world.gate?.("email_send_logs", "update", fields);
  world.ops?.push("update email_send_logs");
  Object.assign(row, fields);
}

function sentGift(row: Row): Row {
  return {
    receipt_status: "sent",
    receipt_send_log_id: row.id,
    last_error_code: null,
    last_error_message: null,
  };
}

async function open(world: MailWorld, args: Row): Promise<Answer> {
  const tenant = args.p_expected_tenant_id;
  const r = (args.p_request ?? {}) as Row;
  const consent = r.consent as Row | undefined;

  if (
    !tenant ||
    !r.purpose ||
    !r.submission_key ||
    !r.source_kind ||
    !r.source_id ||
    !r.recipient_kind ||
    !r.recipient_id ||
    typeof consent !== "object" ||
    consent === null ||
    typeof consent.allowed !== "boolean"
  ) {
    return refuse("22023", "mail_request_invalid");
  }

  if (r.source_id !== args.p_source_id) {
    return refuse("42501", "mail_anchor_not_found");
  }

  if (r.staged_gift_id && !world.gift(tenant, r.staged_gift_id)) {
    return refuse("42501", "mail_gift_not_found");
  }

  const same = (l: Row) =>
    l.tenant_id === tenant &&
    l.purpose === r.purpose &&
    l.source_kind === r.source_kind &&
    l.source_id === r.source_id;

  let key = String(r.submission_key);
  let resendOf = (r.resend_of as string | null) ?? null;

  if (resendOf) {
    const prior = world.logs.find((l) => same(l) && l.id === resendOf);

    if (!prior) {
      return refuse("42501", "mail_resend_of_not_found");
    }

    if (OPEN.has(String(prior.status))) {
      return {
        data: answerOf(prior, { created: false, repaired: false }),
        error: null,
      };
    }

    key = `${key}/resend/${String(prior.id)}`;
  } else if (r.follow_up === true) {
    const tips = world.logs.filter(
      (l) => same(l) && !world.logs.some((n) => n.resend_of === l.id),
    );

    const prior = tips.at(-1);

    if (prior && ENDED_FOR_FOLLOW_UP.has(String(prior.status))) {
      key = `${key}/after/${String(prior.id)}`;
      resendOf = String(prior.id);
    } else if (prior) {
      return await repairAnswer(world, prior);
    }
  }

  if (key.length > 256) {
    return refuse("22023", "mail_key_too_long");
  }

  const existing = world.logs.find(
    (l) => l.tenant_id === tenant && l.idempotency_key === key,
  );

  if (existing) {
    if (!same(existing)) {
      return refuse("23505", "mail_key_conflict");
    }

    return await repairAnswer(world, existing);
  }

  const status =
    consent.allowed !== true
      ? "suppressed"
      : r.sender_ready !== true
        ? "not_sent"
        : "pending";

  const errorCode =
    status === "suppressed"
      ? String(consent.reason ?? "consent_refused")
      : status === "not_sent"
        ? "sender_missing"
        : null;

  const row: Row = {
    tenant_id: tenant,
    idempotency_key: key,
    correlation_id: `corr-${world.logs.length + 1}`,
    status,
    resend_message_id: null,
    recipient_count: 1,
    message_type: r.message_type ?? "transactional",
    template_id: r.template_id ?? null,
    template_version_id: r.template_version_id ?? null,
    requested_at: r.requested_at ?? (world.now?.() ?? new Date()).toISOString(),
    sent_at: null,
    error_code: errorCode,
    error_message:
      status === "not_sent"
        ? "No sender is connected for this organization."
        : null,
    retry_count: 0,
    metadata: r.metadata ?? {},
    purpose: r.purpose,
    source_kind: r.source_kind,
    source_id: r.source_id,
    staged_gift_id: r.staged_gift_id ?? null,
    recipient_kind: r.recipient_kind,
    recipient_id: r.recipient_id,
    artifact_id: r.artifact_id ?? null,
    consent,
    resend_of: resendOf,
    request_digest: r.request_digest,
    claimed_at: null,
  };

  await world.gate?.("email_send_logs", "insert", row);

  const raced = world.logs.find(
    (l) => l.tenant_id === tenant && l.idempotency_key === key,
  );

  if (raced) {
    if (!same(raced)) {
      return refuse("23505", "mail_key_conflict");
    }

    return await repairAnswer(world, raced);
  }

  row.id = `mail-${world.logs.length + 1}`;
  world.ops?.push("insert email_send_logs");
  world.logs.push(row);

  if (status === "suppressed" && row.staged_gift_id) {
    await writeGift(
      world,
      row,
      {
        receipt_status: "suppressed",
        receipt_send_log_id: null,
        last_error_code: errorCode,
        last_error_message: r.refusal_message ?? null,
      },
      true,
    );
  }

  return {
    data: answerOf(row, { created: true, repaired: false }),
    error: null,
  };
}

async function repairAnswer(world: MailWorld, row: Row): Promise<Answer> {
  const repaired =
    WENT.has(String(row.status)) && row.staged_gift_id
      ? await writeGift(world, row, sentGift(row), true)
      : false;

  return { data: answerOf(row, { created: false, repaired }), error: null };
}

function recordOf(world: MailWorld, args: Row) {
  return world.logs.find(
    (l) =>
      l.tenant_id === args.p_expected_tenant_id &&
      l.id === args.p_id &&
      l.source_id === args.p_source_id &&
      l.purpose,
  );
}

async function claim(world: MailWorld, args: Row): Promise<Answer> {
  const consent = args.p_consent as Row | null | undefined;

  if (
    consent !== undefined &&
    consent !== null &&
    (typeof consent !== "object" || typeof consent.allowed !== "boolean")
  ) {
    return refuse("22023", "mail_request_invalid");
  }

  const row = recordOf(world, args);

  if (!row) {
    return refuse("42501", "mail_record_not_found");
  }

  const now = (world.now?.() ?? new Date()).getTime();

  const claimable =
    Date.parse(String(row.requested_at)) > now - 23 * 60 * MINUTE &&
    (row.status === "pending" ||
      (row.status === "submitting" &&
        Date.parse(String(row.claimed_at)) < now - 10 * MINUTE));

  const unclaimed = () => ({
    data: {
      id: row.id,
      claimed: false,
      status: row.status,
      error_code: row.error_code ?? null,
      message_id: row.resend_message_id ?? null,
    },
    error: null,
  });

  if (!claimable) {
    return unclaimed();
  }

  const repeat = row.status === "submitting";

  const refunded =
    row.purpose === "receipt" &&
    Boolean(row.staged_gift_id) &&
    world.gift(row.tenant_id, row.staged_gift_id)?.status === "refunded";

  const withhold =
    typeof args.p_withhold === "string"
      ? args.p_withhold
      : refunded
        ? "gift_refunded"
        : null;

  if (withhold !== null) {
    await writeLog(world, row, {
      status: repeat ? "unknown" : "not_sent",
      error_code: withhold,
      error_message: null,
    });
    const answer = unclaimed();

    return { ...answer, data: { ...answer.data, withheld: true } };
  }

  if (args.p_request_digest !== row.request_digest) {
    await writeLog(world, row, {
      status: "unknown",
      error_code: "request_changed",
      error_message: null,
    });

    return unclaimed();
  }

  if (consent?.allowed === false) {
    const errorCode = repeat
      ? "refused_after_call"
      : String(consent.reason ?? "consent_refused");

    await writeLog(world, row, {
      status: repeat ? "unknown" : "suppressed",
      error_code: errorCode,
      error_message: null,
      consent: { ...consent, at_open: row.consent },
    });

    if (!repeat && row.staged_gift_id) {
      await writeGift(
        world,
        row,
        {
          receipt_status: "suppressed",
          receipt_send_log_id: null,
          last_error_code: errorCode,
          last_error_message: args.p_refusal_message ?? null,
        },
        true,
      );
    }

    const answer = unclaimed();

    return { ...answer, data: { ...answer.data, refused: true } };
  }

  await writeLog(world, row, {
    status: "submitting",
    claimed_at: new Date(now).toISOString(),
    retry_count: Number(row.retry_count ?? 0) + (repeat ? 1 : 0),
  });

  return {
    data: {
      id: row.id,
      claimed: true,
      status: row.status,
      repeat,
      address_format: (row.metadata as Row | undefined)?.address_format ?? null,
      submission_key: row.idempotency_key,
      claimed_at: row.claimed_at,
    },
    error: null,
  };
}

async function settle(world: MailWorld, args: Row): Promise<Answer> {
  const outcome = args.p_outcome;

  if (
    !["sent", "failed", "uncertain", "unknown", "preflight_failed"].includes(
      String(outcome),
    )
  ) {
    return refuse("22023", "mail_outcome_invalid");
  }

  const row = recordOf(world, args);

  if (!row) {
    return refuse("42501", "mail_record_not_found");
  }

  const now = (world.now?.() ?? new Date()).toISOString();

  const own =
    row.status === "submitting" &&
    typeof args.p_claimed_at === "string" &&
    args.p_claimed_at === row.claimed_at;

  if (outcome === "preflight_failed") {
    if (
      own &&
      row.purpose === "receipt" &&
      Number(row.retry_count ?? 0) === 0 &&
      row.resend_message_id === null
    ) {
      await writeLog(world, row, {
        status: "pending",
        claimed_at: null,
      });
    }

    return {
      data: {
        id: row.id,
        status: row.status,
        current_claim: own,
      },
      error: null,
    };
  }

  if (outcome === "sent") {
    if (row.status === "submitting" || row.status === "unknown") {
      await writeLog(world, row, {
        status: "sent",
        resend_message_id: args.p_message_id ?? row.resend_message_id ?? null,
        sent_at: row.sent_at ?? now,
        error_code: null,
        error_message: null,
      });

      if (row.staged_gift_id) {
        await writeGift(world, row, sentGift(row), false);
      }
    }
  } else if (outcome === "failed") {
    if (own) {
      await writeLog(world, row, {
        status: "failed",
        error_code: args.p_error_code ?? null,
        error_message: args.p_error_message ?? null,
      });

      if (row.staged_gift_id) {
        await writeGift(
          world,
          row,
          {
            receipt_status: "failed",
            receipt_send_log_id: row.id,
            last_error_code: args.p_error_code ?? null,
            last_error_message: args.p_error_message ?? null,
          },
          true,
        );
      }
    }
  } else if (own) {
    await writeLog(world, row, {
      ...(outcome === "unknown" ? { status: "unknown" } : {}),
      error_code: args.p_error_code ?? null,
      error_message: args.p_error_message ?? null,
    });
  }

  return {
    data: {
      id: row.id,
      status: row.status,
      error_code: row.error_code ?? null,
      message_id: row.resend_message_id ?? null,
    },
    error: null,
  };
}

async function repair(world: MailWorld, args: Row): Promise<Answer> {
  const sent = world.logs.filter(
    (l) =>
      l.tenant_id === args.p_expected_tenant_id &&
      l.purpose === args.p_purpose &&
      l.staged_gift_id === args.p_gift_id &&
      l.source_id === args.p_source_id &&
      WENT.has(String(l.status)),
  );

  const row = sent.at(-1);

  if (!row) {
    return { data: { repaired: false, id: null }, error: null };
  }

  const repaired = row.staged_gift_id
    ? await writeGift(world, row, sentGift(row), true)
    : false;

  return { data: { repaired, id: row.id }, error: null };
}

export async function mailRpc(
  world: MailWorld,
  name: string,
  args: Row,
): Promise<Answer | null> {
  switch (name) {
    case "tenant_member_profiles": {
      return {
        data:
          args.p_tenant_id === "tenant_1" &&
          args.p_tenant_admin === true &&
          args.p_role === "staff" &&
          Array.isArray(args.p_profile_ids) &&
          args.p_profile_ids.includes("profile_1") &&
          !args.p_after_membership_id
            ? [
                {
                  membership_id: "admin-membership",
                  profile_id: "profile_1",
                  role: "staff",
                  user_id: "user_1",
                  staff_role: "development",
                  is_tenant_admin: true,
                  is_live: true,
                },
              ]
            : [],
        error: null,
      };
    }

    case "mail_prepare_test_request": {
      return args.p_expected_tenant_id === "tenant_1" &&
        args.p_membership_id === "admin-membership" &&
        (args.p_settings_id === null || args.p_settings_id === "saved-settings")
        ? { data: { id: args.p_request_id }, error: null }
        : refuse("42501", "mail_anchor_not_found");
    }

    case "mail_receipt_clock": {
      return { data: (world.now?.() ?? new Date()).toISOString(), error: null };
    }

    case "mail_delivery_open_anchored": {
      return await open(world, args);
    }

    case "mail_delivery_claim_anchored": {
      return await claim(world, args);
    }

    case "mail_delivery_settle_anchored": {
      return await settle(world, args);
    }

    case "mail_delivery_repair_anchored": {
      return await repair(world, args);
    }

    case "mail_suppression_key":
    case "normalize_email": {
      return { data: String(args.raw).trim().toLowerCase(), error: null };
    }

    case "login_ids_at_address": {
      return { data: [], error: null };
    }

    default: {
      return null;
    }
  }
}
