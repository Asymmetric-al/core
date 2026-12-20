import { randomUUID } from "node:crypto";

import { isRecord } from "../../packages/api/src/shared/json-coerce";
import { isText } from "../../packages/auth/guards";
import { jsonValueSchema } from "../../packages/database/types/json";
import type { Json, JsonObject } from "../../packages/database/types";

type FormValue = string | FormValue[] | FormFields;

type FormFields = { [name: string]: FormValue };

export type FakeHeaders = Record<string, string>;

export type FakeAnswer = {
  status: number;
  body?: unknown;
  rawBody?: string;
  headers?: FakeHeaders;
  hangBody?: boolean;
};

export type FakeRequest = {
  method: string;
  path: string;
  key: string | undefined;
  account: string | undefined;
  version: string | undefined;
  body: FormFields;
  rawBody: string;
  timeout: number;
  replayed: boolean;
  headers: Record<string, string>;
};

export type FakePaymentIntent = {
  id: string;
  object: "payment_intent";
  livemode: false;
  amount: number;
  currency: string;
  metadata: FormValue;
  status: "requires_payment_method" | "canceled";
};

export type FakeObject = FakePaymentIntent & {
  account: string | undefined;
  key: string | undefined;
};

type FakeRefund = {
  id: string;
  object: "refund";
  amount: number;
  currency: string;
  metadata: FormFields;
  payment_intent: string;
  status: "succeeded";
};

export type FakeCall = {
  request: FakeRequest;
  act: () => FakePaymentIntent | FakeRefund;
  wait: (ms: number) => Promise<void>;
};

export type FakeOutcome =
  | { answer: FakeAnswer; store: boolean }
  | { reject: Error; store?: FakeAnswer };

export type FakeBehaviour = {
  beforeSending?: Error;
  hold?: boolean;
  run: (call: FakeCall) => Promise<FakeOutcome>;
};

export type FakeResponse = {
  getStatusCode: () => number;
  getHeaders: () => FakeHeaders;
  toJSON: () => Promise<Json>;
  getRawResponse: () => object;
  toStream: (done: () => void) => null;
};

export type FakeTransport = {
  getClientName: () => string;
  makeRequest: (
    host: string,
    port: string,
    path: string,
    method: string,
    headers: Record<string, string | number | string[]>,
    requestData: string,
    protocol: string,
    timeout: number,
  ) => Promise<FakeResponse>;
};

export type StripeProviderFakeOptions = {
  afterWindow?: "forget" | "remember";
  wait?: (ms: number) => Promise<void>;
};

function decodeRefundMetadata(value: FormValue | undefined): FormFields {
  if (value === undefined) {
    return {};
  }

  if (isText(value) || Array.isArray(value)) {
    throw new TypeError("Refund metadata must be an object.");
  }

  return value;
}

const WINDOW_MS = 24 * 60 * 60 * 1000;

type Stored = {
  answer: FakeAnswer;
  params: string;
  atMs: number;
  executing: boolean;
};

type BehaviourOptions = {
  beforeAnswer?:
    | (() => void)
    | (() => Promise<void>)
    | (() => Promise<readonly object[]>);
};

const stripeError = (
  status: number,
  error: JsonObject,
  headers: FakeHeaders = {},
): FakeAnswer => ({ status, body: { error }, headers });

const transportError = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

export function answer(
  reply: FakeAnswer,
  options: BehaviourOptions & { store?: boolean; acted?: boolean } = {},
): FakeBehaviour {
  return {
    async run(call) {
      if (options.acted) {
        call.act();
      }

      await options.beforeAnswer?.();

      return { answer: reply, store: options.store ?? false };
    },
  };
}

export function succeed(options: BehaviourOptions = {}): FakeBehaviour {
  return {
    async run(call) {
      const intent = call.act();
      await options.beforeAnswer?.();

      return { answer: { status: 200, body: intent }, store: true };
    },
  };
}

export function refundPage(data: unknown[], hasMore = false): FakeBehaviour {
  return answer({
    status: 200,
    body: { object: "list", url: "/v1/refunds", data, has_more: hasMore },
  });
}

export const refuse = (options: BehaviourOptions = {}): FakeBehaviour =>
  answer(
    stripeError(402, {
      type: "card_error",
      code: "card_declined",
      decline_code: "generic_decline",
      message: "Your card was declined.",
    }),
    { ...options, store: true },
  );

export const unexpectedState = (
  options: BehaviourOptions & {
    intent?: JsonObject & { status?: string };
  } = {},
) =>
  answer(
    stripeError(400, {
      type: "invalid_request_error",
      code: "payment_intent_unexpected_state",
      message: `This PaymentIntent's status is ${options.intent?.status ?? "succeeded"}, which does not allow cancellation.`,
      ...(options.intent && { payment_intent: options.intent }),
    }),
    { ...options, store: true },
  );

export const invalid = (
  options: BehaviourOptions & { stored?: boolean } = {},
): FakeBehaviour =>
  answer(
    stripeError(400, {
      type: "invalid_request_error",
      code: "parameter_invalid_integer",
      param: "amount",
      message: "Invalid integer.",
    }),
    { ...options, store: options.stored ?? false },
  );

export const unauthenticated = (options: BehaviourOptions = {}) =>
  answer(
    stripeError(401, {
      type: "invalid_request_error",
      message: "Invalid API Key provided.",
    }),
    options,
  );

export const forbidden = (options: BehaviourOptions = {}) =>
  answer(
    stripeError(403, {
      type: "invalid_request_error",
      code: "account_invalid",
      message: "The provided key does not have access to account.",
    }),
    options,
  );

export const rateLimited = (options: BehaviourOptions = {}) =>
  answer(
    stripeError(
      429,
      {
        type: "invalid_request_error",
        code: "rate_limit",
        message: "Too many requests hit the API too quickly.",
      },
      { "stripe-rate-limited-reason": "global-rate" },
    ),
    options,
  );

export const lockTimeout = (options: BehaviourOptions = {}) =>
  answer(
    stripeError(429, {
      type: "invalid_request_error",
      code: "lock_timeout",
      message: "This object cannot be accessed right now.",
    }),
    options,
  );

export const serverError = (
  options: BehaviourOptions & { acted?: boolean } = {},
) =>
  answer(
    stripeError(500, {
      type: "api_error",
      message: "Something went wrong on Stripe's end.",
    }),
    { ...options, store: true },
  );

export const redirect = (options: BehaviourOptions = {}) =>
  answer(
    {
      status: 307,
      rawBody: "",
      headers: { location: "https://elsewhere.invalid/v1/payment_intents" },
    },
    options,
  );

export function failBeforeSending(code = "ECONNREFUSED"): FakeBehaviour {
  const error = Object.assign(new TypeError("fetch failed"), {
    cause: transportError(code, `connect ${code}`),
  });

  return {
    beforeSending: error,
    async run() {
      return { reject: error };
    },
  };
}

export function loseAfterActing(
  options: BehaviourOptions & { via?: "reset" | "timeout" } = {},
): FakeBehaviour {
  return {
    async run(call) {
      const intent = call.act();
      await options.beforeAnswer?.();
      const stored = { status: 200, body: intent };

      if (options.via === "timeout") {
        await call.wait(call.request.timeout);

        return {
          reject: transportError("ETIMEDOUT", "ETIMEDOUT"),
          store: stored,
        };
      }

      return {
        reject: transportError("ECONNRESET", "socket hang up"),
        store: stored,
      };
    },
  };
}

export function unanswered(): FakeBehaviour {
  return {
    async run(call) {
      await call.wait(call.request.timeout);

      return { reject: transportError("ETIMEDOUT", "ETIMEDOUT") };
    },
  };
}

export function bodyHangs(): FakeBehaviour {
  return {
    async run(call) {
      const intent = call.act();

      return {
        answer: { status: 200, body: intent, hangBody: true },
        store: true,
      };
    },
  };
}

export function hold(then: FakeBehaviour = succeed()): FakeBehaviour {
  return { hold: true, run: (call) => then.run(call) };
}

function decodePart(text: string) {
  return decodeURIComponent(text.replaceAll("+", " "));
}

function setFormField(
  fields: FormFields | FormValue[],
  segments: string[],
  value: string,
) {
  let node = fields;

  for (const [i, segment] of segments.entries()) {
    const last = i === segments.length - 1;
    const nextIsIndex = /^\d+$/.test(segments[i + 1] ?? "");
    let next: FormValue;

    if (Array.isArray(node)) {
      const index = Number(segment);

      if (last) {
        node[index] = value;

        return;
      }

      node[index] ??= nextIsIndex ? [] : {};
      next = node[index];
    } else {
      if (last) {
        node[segment] = value;

        return;
      }

      node[segment] ??= nextIsIndex ? [] : {};
      next = node[segment];
    }

    if (isText(next)) {
      throw new TypeError("Cannot nest a form field inside a string");
    }

    node = next;
  }
}

export function decodeForm(raw: string) {
  const root: FormFields = {};

  for (const pair of raw.split("&")) {
    if (!pair) {
      continue;
    }

    const at = pair.indexOf("=");
    const name = decodePart(at === -1 ? pair : pair.slice(0, at));
    const value = at === -1 ? "" : decodePart(pair.slice(at + 1));
    const path = [name.replace(/\[.*$/, "")];

    for (const m of name.matchAll(/\[([^\]]*)\]/g)) {
      path.push(m[1] ?? "");
    }

    setFormField(root, path, value);
  }

  return root;
}

export function formValues(value: unknown): FormValue {
  if (Array.isArray(value)) {
    return value.map(formValues);
  }

  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, formValues(v)]),
    );
  }

  return String(value);
}

function formText(value: FormValue | undefined): string {
  if (value === undefined || isText(value)) {
    return String(value);
  }

  if (Array.isArray(value)) {
    return value.map(formText).join(",");
  }

  return Object.prototype.toString.call(value);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }

  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  }

  return JSON.stringify(value);
}

function headerOf(
  headers: Record<string, string | number | string[]>,
  name: string,
) {
  const hit = Object.entries(headers).find(
    ([k]) => k.toLowerCase() === name.toLowerCase(),
  );

  const value = hit?.[1];

  if (Array.isArray(value)) {
    return value.join(",");
  }

  return hit ? String(value) : undefined;
}

function responseOf(
  reply: FakeAnswer,
  replayed: boolean,
  method = "POST",
): FakeResponse {
  const headers = {
    "request-id": `req_${randomUUID().replaceAll("-", "").slice(0, 14)}`,
    ...Object.fromEntries(
      Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
    ),
    ...(replayed && { "idempotent-replayed": "true" }),
  };

  const text =
    reply.rawBody ??
    (reply.body === undefined ? "" : JSON.stringify(reply.body));

  return {
    getStatusCode: () => reply.status,
    getHeaders: () => headers,
    toJSON: async () => {
      if (reply.hangBody) {
        return await Promise.withResolvers<never>().promise;
      }

      return jsonValueSchema.parse(JSON.parse(text));
    },
    getRawResponse: () => (method === "GET" ? { status: reply.status } : {}),
    toStream: () => null,
  };
}

export function createStripeProviderFake(
  options: StripeProviderFakeOptions = {},
) {
  const afterWindow = options.afterWindow ?? "forget";

  const wait =
    options.wait ??
    ((ms: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }));

  const script: FakeBehaviour[] = [];
  const recorded: FakeRequest[] = [];
  const created: FakeObject[] = [];
  const refunds: { account: string | undefined; refund: FakeRefund }[] = [];
  const store = new Map<string, Stored>();
  let nowMs = 0;
  let calls = 0;
  const pendingHolds: (() => void)[] = [];
  const heldWaiters: { count: number; done: () => void }[] = [];

  const wakeHeldWaiters = () => {
    for (const waiter of heldWaiters.splice(0)) {
      if (pendingHolds.length >= waiter.count) {
        waiter.done();
      } else {
        heldWaiters.push(waiter);
      }
    }
  };

  const transport: FakeTransport = {
    getClientName: () => "stripe-provider-fake",
    async makeRequest(
      _host,
      _port,
      path,
      method,
      headers,
      requestData,
      _protocol,
      timeout,
    ) {
      calls += 1;
      const behaviour = script[0] ?? succeed();

      if (behaviour.beforeSending) {
        script.shift();
        throw behaviour.beforeSending;
      }

      const request: FakeRequest = {
        method,
        path,
        key: headerOf(headers, "Idempotency-Key"),
        account: headerOf(headers, "Stripe-Account"),
        version: headerOf(headers, "Stripe-Version"),
        body: decodeForm(requestData ?? ""),
        rawBody: requestData ?? "",
        timeout,
        replayed: false,
        headers: Object.fromEntries(
          Object.entries(headers).map(([k, v]) => [
            k.toLowerCase(),
            Array.isArray(v) ? v.join(", ") : String(v),
          ]),
        ),
      };

      recorded.push(request);

      if (
        !script.length &&
        method === "GET" &&
        path.startsWith("/v1/refunds?")
      ) {
        const query = new URLSearchParams(path.slice(path.indexOf("?") + 1));

        const rows = refunds.flatMap(({ account, refund }) =>
          account === request.account &&
          refund.payment_intent === query.get("payment_intent")
            ? [refund]
            : [],
        );

        const cursor = query.get("starting_after");

        const start = cursor
          ? rows.findIndex((row) => row.id === cursor) + 1
          : 0;

        if (cursor && !start) {
          throw new Error("Unknown fake refund cursor");
        }

        const end = start + Number(query.get("limit") ?? 10);

        return responseOf(
          {
            status: 200,
            body: {
              object: "list",
              url: "/v1/refunds",
              data: rows.slice(start, end),
              has_more: end < rows.length,
            },
          },
          false,
          method,
        );
      }

      const slot = `${request.account ?? ""}|${request.key ?? ""}`;
      const params = canonical(request.body);
      const kept = request.key ? store.get(slot) : undefined;

      const live =
        kept && (afterWindow === "remember" || nowMs - kept.atMs < WINDOW_MS);

      if (kept && live) {
        if (kept.executing) {
          return responseOf(
            stripeError(409, {
              type: "idempotency_error",
              code: "idempotency_key_in_use",
              message:
                "There is currently another in-progress request using this Idempotent Key.",
            }),
            false,
          );
        }

        if (kept.params !== params) {
          return responseOf(
            stripeError(400, {
              type: "idempotency_error",
              message:
                "Keys for idempotent requests can only be used with the same parameters they were first used with.",
            }),
            false,
          );
        }

        request.replayed = true;

        return responseOf(kept.answer, true);
      }

      script.shift();

      const call: FakeCall = {
        request,
        wait,
        act() {
          if (request.method === "POST" && request.path === "/v1/refunds") {
            const payment = formText(request.body.payment_intent);

            const refund: FakeRefund = {
              id: `re_${randomUUID().replaceAll("-", "")}`,
              object: "refund",
              amount: Number(request.body.amount),
              currency:
                created.find(
                  (row) =>
                    row.id === payment && row.account === request.account,
                )?.currency ?? "usd",
              payment_intent: payment,
              metadata: decodeRefundMetadata(request.body.metadata),
              status: "succeeded",
            };

            refunds.unshift({ account: request.account, refund });

            return refund;
          }

          const cancel =
            /^\/v1\/payment_intents\/(pi_[A-Za-z0-9]+)\/cancel$/.exec(
              request.path,
            );

          if (cancel?.[1]) {
            const known = created.find((o) => o.id === cancel[1]);

            const intent: FakePaymentIntent = {
              id: cancel[1],
              object: "payment_intent",
              livemode: false,
              amount: known?.amount ?? 0,
              currency: known?.currency ?? "usd",
              metadata: known?.metadata ?? {},
              status: "canceled",
            };

            created.push({
              ...intent,
              account: request.account,
              key: request.key,
            });

            return intent;
          }

          const metadata = request.body.metadata ?? {};

          const intent: FakePaymentIntent = {
            id: `pi_${randomUUID().replaceAll("-", "").slice(0, 24)}`,
            object: "payment_intent",
            livemode: false,
            amount: Number(request.body.amount),
            currency: formText(request.body.currency),
            metadata,
            status: "requires_payment_method",
          };

          created.push({
            ...intent,
            account: request.account,
            key: request.key,
          });

          return intent;
        },
      };

      if (request.key) {
        store.set(slot, {
          answer: { status: 0 },
          params,
          atMs: nowMs,
          executing: true,
        });
      }

      if (behaviour.hold) {
        await new Promise<void>((resolve) => {
          pendingHolds.push(resolve);
          wakeHeldWaiters();
        });
      }

      let outcome: FakeOutcome;

      try {
        outcome = await behaviour.run(call);
      } catch (error) {
        if (request.key) {
          store.delete(slot);
        }

        throw error;
      }

      let toStore: FakeAnswer | undefined;

      if ("reject" in outcome) {
        toStore = outcome.store;
      } else if (outcome.store) {
        toStore = outcome.answer;
      }

      if (request.key) {
        if (toStore) {
          store.set(slot, {
            answer: { ...toStore, hangBody: false },
            params,
            atMs: nowMs,
            executing: false,
          });
        } else {
          store.delete(slot);
        }
      }

      if ("reject" in outcome) {
        throw outcome.reject;
      }

      return responseOf(outcome.answer, false, method);
    },
  };

  return {
    transport,
    script(...behaviours: FakeBehaviour[]) {
      script.push(...behaviours);
    },
    requests: () => recorded.map((r) => ({ ...r })),
    objects: () => created.map((o) => ({ ...o })),
    calls: () => calls,
    advanceMs(ms: number) {
      nowMs += ms;
    },
    held: (count = 1) =>
      pendingHolds.length >= count
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            heldWaiters.push({ count, done: resolve });
          }),
    release() {
      pendingHolds.shift()?.();
    },
  };
}

export type StripeProviderFake = ReturnType<typeof createStripeProviderFake>;
