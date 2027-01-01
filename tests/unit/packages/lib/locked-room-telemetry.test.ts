import { describe, expect, it } from "vitest";

import {
  getSentryCompatibilityOptions,
  redactLockedRoomTelemetry,
  scrubInviteFragmentsDeep,
} from "../../../../packages/lib/monitoring/sentry-policy";

const SECRET = /Jane|Placeholder|real-photo/;

const identity = () => ({
  legal_name: "Jane Doe",
  legalName: "Jane Doe",
  real_country: "Placeholder Country",
  realCountry: "Placeholder Country",
  precise_location: { lat: "Placeholder", lng: 1 },
  preciseLocation: ["Placeholder Place"],
  real_photo_ref: "real-photo",
  realPhotoRef: "real-photo",
  party_restricted: [{ note: "Jane" }],
  p_legal_name: "Jane Doe",
  "worker.legal_name": "Jane Doe",
});

const kept = {
  donor_legal_name: "Ada",
  issuer_legal_name: "Org",
  country: "X",
};

interface Loop {
  self?: Loop;
  legal_name: string;
}

interface Nested {
  deep?: Nested;
  legal_name?: string;
}

describe("locked-room fields never reach telemetry", () => {
  it.each(Object.keys(identity()))("filters %s whatever its value", (key) => {
    const value = Object.entries(identity()).find(
      ([name]) => name === key,
    )?.[1];

    const event = { extra: { rows: [{ [key]: value }] } };

    expect(scrubInviteFragmentsDeep(event)).toEqual({
      extra: { rows: [{ [key]: "[Filtered]" }] },
    });
  });

  it("filters events, breadcrumbs, transactions and spans", () => {
    const options = getSentryCompatibilityOptions();

    const event = {
      type: undefined,
      extra: { worker: { ...identity(), ...kept } },
      contexts: { party: identity() },
      breadcrumbs: [{ data: { row: identity() } }],
    };

    const transaction = {
      type: "transaction" as const,
      contexts: {
        trace: { trace_id: "a", span_id: "b", data: identity() },
      },
      spans: [
        {
          trace_id: "a",
          span_id: "b",
          start_timestamp: 1,
          status: "ok",
          data: {
            "worker.legal_name": "Jane Doe",
            "party.realCountry": "Placeholder",
          },
        },
      ],
    };

    const sent = [
      options.beforeSend(event),
      options.beforeBreadcrumb({ data: { nested: [identity()] } }),
      options.beforeSendTransaction(transaction),
      options.beforeSendSpan({
        trace_id: "a",
        span_id: "b",
        name: "load worker",
        start_timestamp: 1,
        end_timestamp: 2,
        status: "ok",
        is_segment: false,
        attributes: { "worker.legal_name": "Jane Doe" },
      }),
    ];

    for (const payload of sent) {
      const text = JSON.stringify(payload);
      expect(text).toContain("[Filtered]");
      expect(text).not.toMatch(SECRET);
    }

    expect(JSON.stringify(sent[0])).toContain('"donor_legal_name":"Ada"');
  });

  it("returns a redacted copy of a log payload and leaves the original", () => {
    const payload = Object.freeze({
      message: "saved",
      worker: Object.freeze({ ...identity(), ...kept }),
      list: [[identity()]],
      at: new Date(0),
    });

    const safe = redactLockedRoomTelemetry(payload);

    expect(JSON.stringify(safe)).not.toMatch(SECRET);
    expect(safe).toMatchObject({ message: "saved", worker: kept });
    expect(safe.at).toEqual(new Date(0));
    expect(payload.worker.legal_name).toBe("Jane Doe");
  });

  it("redacts errors, getters, cycles and very deep payloads", () => {
    const error = Object.assign(new Error("failed"), { detail: identity() });
    const copy = redactLockedRoomTelemetry(error);
    expect(copy).toBeInstanceOf(Error);
    expect(copy.message).toBe("failed");
    expect(JSON.stringify(copy)).not.toMatch(SECRET);

    const getter = {
      get legal_name() {
        return "Jane Doe";
      },
    };

    expect(redactLockedRoomTelemetry(getter).legal_name).toBe("[Filtered]");

    const cyclic: Loop = {
      legal_name: "Jane Doe",
    };

    cyclic.self = cyclic;
    const safe = redactLockedRoomTelemetry(cyclic);
    expect(safe.self).toBe(safe);
    expect(safe.legal_name).toBe("[Filtered]");

    let deep: Nested = { legal_name: "Jane Doe" };

    for (let level = 0; level < 200; level += 1) {
      deep = { deep };
    }

    expect(JSON.stringify(redactLockedRoomTelemetry(deep))).not.toMatch(SECRET);
  });

  it("passes plain values through", () => {
    expect(redactLockedRoomTelemetry("text")).toBe("text");
    expect(redactLockedRoomTelemetry(null)).toBeNull();
  });
});
