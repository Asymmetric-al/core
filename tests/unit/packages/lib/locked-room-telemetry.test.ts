import * as sdk from "@sentry/nextjs";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { isLockedRoomKey } from "../../../../packages/lib/locked-room";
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

const COMPOUND_KEYS = [
  "workerLegalName",
  "worker_legal_name",
  "restrictedLegalName",
  "pLegalName",
  "legal_name[0]",
  "legal_name.value",
  "party.legal_name.0",
  "row[legal_name]",
  "worker-legal-name",
  "workerRealCountry",
  "precise_location.lat",
  "party_restricted.0.note",
];

const KEPT_KEYS = [
  "donor_legal_name",
  "donorLegalName",
  "p_donor_legal_name",
  "donor_legal_name[0]",
  "receipt.issuer_legal_name.value",
  "issuerLegalName",
  "donor_legal_name_missing",
  "needsLegalName",
  "country",
  "location",
];

const Sentry = z
  .object({
    init: z.function({ input: [z.unknown()] }),
    captureException: z.function({ input: [z.unknown(), z.unknown()] }),
    flush: z.function({ input: [z.number()], output: z.promise(z.boolean()) }),
    close: z.function({ input: [z.number()], output: z.promise(z.boolean()) }),
  })
  .parse(sdk);

interface Loop {
  self?: Loop;
  legal_name: string;
}

interface SelfRowOutput {
  row: SelfRow;
  legal_name: string;
}

interface SelfRow {
  legal_name: string;
  readonly self: SelfRow;
  toJSON: () => SelfRowOutput;
}

interface Endless {
  toJSON: () => { next: Endless; legal_name: string };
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

  it.each(COMPOUND_KEYS)("filters the compound key %s", (key) => {
    const payload = { extra: { [key]: "Jane Doe" } };
    const filtered = { extra: { [key]: "[Filtered]" } };

    expect(isLockedRoomKey(key)).toBe(true);
    expect(redactLockedRoomTelemetry(payload)).toEqual(filtered);
    expect(scrubInviteFragmentsDeep(payload)).toEqual(filtered);
  });

  it.each(KEPT_KEYS)("keeps %s", (key) => {
    const payload = { extra: { [key]: "Ada" } };

    expect(isLockedRoomKey(key)).toBe(false);
    expect(redactLockedRoomTelemetry(payload)).toEqual(payload);
    expect(scrubInviteFragmentsDeep(payload)).toEqual({
      extra: { [key]: "Ada" },
    });
  });

  it("filters compound keys in what the real SDK sends", async () => {
    const envelopes: unknown[] = [];

    Sentry.init({
      ...getSentryCompatibilityOptions(),
      dsn: "https://public@example.invalid/1",
      defaultIntegrations: false,
      transport: () => ({
        send: async (envelope: unknown) => {
          envelopes.push(envelope);

          return { statusCode: 200 };
        },
        flush: async () => true,
      }),
    });

    try {
      Sentry.captureException(new Error("fixture"), {
        extra: {
          ...Object.fromEntries(COMPOUND_KEYS.map((key) => [key, "Jane Doe"])),
          donor_legal_name: "Ada",
        },
      });
      await Sentry.flush(1000);
    } finally {
      await Sentry.close(1000);
    }

    const sent = JSON.stringify(envelopes);
    expect(sent).not.toMatch(SECRET);
    expect(sent).toContain('"donor_legal_name":"Ada"');

    for (const key of COMPOUND_KEYS) {
      expect(sent).toContain(`${JSON.stringify(key)}:"[Filtered]"`);
    }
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

  it("redacts the keys, values and entries of maps and sets", () => {
    const source = {
      map: new Map<unknown, unknown>([
        ["legal_name", "Jane Doe"],
        ["row", { legal_name: "Jane Doe", country: "X" }],
        [{ legal_name: "Jane Doe" }, 1],
      ]),
      set: new Set<unknown>([{ legal_name: "Jane Doe" }, "kept"]),
    };

    const safe = redactLockedRoomTelemetry(source);

    expect([...safe.map]).toEqual([
      ["legal_name", "[Filtered]"],
      ["row", { legal_name: "[Filtered]", country: "X" }],
      [{ legal_name: "[Filtered]" }, 1],
    ]);
    expect([...safe.set]).toEqual([{ legal_name: "[Filtered]" }, "kept"]);
    expect(source.map.get("legal_name")).toBe("Jane Doe");
  });

  it("redacts what a getter returns and survives one that throws", () => {
    let reads = 0;

    const source = {
      get worker() {
        return { legal_name: "Jane Doe", country: "X" };
      },
      get real_country() {
        reads += 1;

        return "Placeholder";
      },
      get broken(): string {
        throw new Error("Jane");
      },
    };

    expect(redactLockedRoomTelemetry(source)).toEqual({
      worker: { legal_name: "[Filtered]", country: "X" },
      real_country: "[Filtered]",
      broken: "[Filtered]",
    });
    expect(reads).toBe(0);
    expect(source.worker.legal_name).toBe("Jane Doe");
  });

  it("redacts what toJSON returns, and never carries toJSON over", () => {
    class Row {
      readonly #name = "Jane Doe";

      toJSON() {
        return { legal_name: this.#name, country: "X" };
      }
    }

    const own = {
      note: "kept",
      legal_name: "Jane Doe",
      toJSON() {
        return this;
      },
    };

    const safe = redactLockedRoomTelemetry({
      rows: [new Row()],
      own,
      when: { toJSON: () => new Date(0) },
      broken: {
        toJSON() {
          throw new Error("Jane");
        },
      },
    });

    expect(JSON.stringify(safe)).toBe(
      JSON.stringify({
        rows: [{ legal_name: "[Filtered]", country: "X" }],
        own: { note: "kept", legal_name: "[Filtered]" },
        when: "1970-01-01T00:00:00.000Z",
        broken: "[Filtered]",
      }),
    );
  });

  it("redacts inherited properties", () => {
    const row: unknown = Object.create({
      legal_name: "Jane Doe",
      nested: { real_country: "Placeholder" },
      country: "X",
    });

    const safe = redactLockedRoomTelemetry({ row });

    expect(safe).toEqual({
      row: {
        legal_name: "[Filtered]",
        nested: { real_country: "[Filtered]" },
        country: "X",
      },
    });
  });

  it("never throws on a hostile object and does not walk platform objects", () => {
    const { proxy, revoke } = Proxy.revocable({ legal_name: "Jane Doe" }, {});
    revoke();

    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("Jane");
        },
      },
    );

    const signal = Object.assign(new EventTarget(), { legal_name: "Jane Doe" });

    expect(redactLockedRoomTelemetry({ proxy, hostile, signal })).toEqual({
      proxy: "[Filtered]",
      hostile: {},
      signal: "[object EventTarget]",
    });
  });

  it("keeps dates, patterns and binary data intact", () => {
    const bytes = new Uint8Array([1, 2, 3]);

    const safe = redactLockedRoomTelemetry({
      bytes,
      node: Buffer.from("abc"),
      view: new DataView(bytes.buffer),
      buffer: bytes.buffer,
      at: new Date(0),
      pattern: /a+/gi,
    });

    expect(safe.bytes).toBeInstanceOf(Uint8Array);
    expect([...safe.bytes]).toEqual([1, 2, 3]);
    expect(safe.node.toString()).toBe("abc");
    expect(safe.view.getUint8(1)).toBe(2);
    expect(safe.buffer.byteLength).toBe(3);
    expect(safe.at.toISOString()).toBe("1970-01-01T00:00:00.000Z");
    expect(safe.pattern.exec("xAA")?.[0]).toBe("AA");
    expect(safe.pattern.flags).toBe("gi");
  });

  it("redacts nested causes and keeps an error readable", () => {
    const cause = Object.assign(new TypeError("inner"), identity());
    const safe = redactLockedRoomTelemetry(new Error("outer", { cause }));

    expect(safe.message).toBe("outer");
    expect(safe.stack).toContain("outer");
    expect(safe.cause).toBeInstanceOf(Error);
    expect(safe.cause).toMatchObject({
      name: "TypeError",
      message: "inner",
      legal_name: "[Filtered]",
    });
  });

  it("keeps cycles through maps, sets, getters and toJSON", () => {
    const map = new Map<string, unknown>([["legal_name", "Jane Doe"]]);
    const set = new Set<unknown>([map]);
    map.set("set", set);
    map.set("map", map);
    const safe = redactLockedRoomTelemetry(map);

    expect(safe.get("map")).toBe(safe);
    expect(safe.get("set")).toEqual(new Set([safe]));
    expect(safe.get("legal_name")).toBe("[Filtered]");

    const row: SelfRow = {
      legal_name: "Jane Doe",
      get self(): SelfRow {
        return row;
      },
      toJSON() {
        return { row, legal_name: "Jane Doe" };
      },
    };

    const copy: unknown = redactLockedRoomTelemetry(row);
    expect(copy).toMatchObject({ legal_name: "[Filtered]" });
    expect(copy).toHaveProperty("row", copy);
  });

  it("stops at a value that makes a new object on every read", () => {
    const endless = (): Endless => ({
      toJSON: () => ({ next: endless(), legal_name: "Jane Doe" }),
    });

    let level: unknown = redactLockedRoomTelemetry<unknown>(endless());
    const next = z.object({ next: z.unknown(), legal_name: z.string() });

    for (let row = next.safeParse(level); row.success;) {
      expect(row.data.legal_name).toBe("[Filtered]");
      level = row.data.next;
      row = next.safeParse(level);
    }

    expect(level).toBe("[Filtered]");
  });

  it("passes plain values through", () => {
    expect(redactLockedRoomTelemetry("text")).toBe("text");
    expect(redactLockedRoomTelemetry(null)).toBeNull();
  });
});
