import { getDomain } from "tldts";
import { z } from "zod";

function isServiceUrl(url: string) {
  const parsed = URL.parse(url);

  return (
    (url.startsWith("http://") || url.startsWith("https://")) &&
    parsed?.username === "" &&
    parsed.password === ""
  );
}

const registry = z.object({
  services: z.array(z.tuple([z.array(z.string()), z.array(z.string())])).min(1),
});

const domainRecord = z.object({
  objectClassName: z.literal("domain"),
  ldhName: z.string(),
  events: z.array(z.object({ eventAction: z.string(), eventDate: z.string() })),
});

type Reader = (url: string, options: RequestInit) => Promise<Response>;

type Registry = z.infer<typeof registry>;

const lookupTimeoutMs = 8000;
const unknownExpiry = { status: "unknown", expiresAt: null } as const;

async function beforeAbort<T>(work: Promise<T>, signal: AbortSignal) {
  let onAbort: (() => void) | undefined;

  const expired = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(new Error("RDAP timed out"));

    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });

  try {
    return await Promise.race([expired, work]);
  } finally {
    if (onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  }
}

async function readJson<T>(
  url: string,
  read: Reader,
  signal: AbortSignal,
  schema: z.ZodType<T>,
): Promise<T> {
  signal.throwIfAborted();

  const response = await read(url, {
    signal,
    redirect: "error",
    headers: { accept: "application/rdap+json, application/json" },
  });

  if (signal.aborted || !response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("RDAP unavailable");
  }

  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;

  const stopReading = () => {
    void reader.cancel().catch(() => undefined);
  };

  signal.addEventListener("abort", stopReading, { once: true });

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) {
        break;
      }

      length += value.byteLength;

      if (length > 262_144) {
        await reader.cancel();
        throw new Error("RDAP response too large");
      }

      parts.push(value);
    }

    signal.throwIfAborted();

    return schema.parse(JSON.parse(Buffer.concat(parts).toString("utf-8")));
  } finally {
    signal.removeEventListener("abort", stopReading);
    reader.releaseLock();
  }
}

function expiryStatus(days: number): "critical" | "warning" | "ok" {
  if (days <= 7) {
    return "critical";
  }

  if (days <= 30) {
    return "warning";
  }

  return "ok";
}

async function lookupExpiry(
  host: string,
  now: number,
  read: Reader,
  loadRegistry: (signal: AbortSignal) => Promise<Registry>,
) {
  const domain = getDomain(host);

  if (!domain) {
    return unknownExpiry;
  }

  const signal = AbortSignal.timeout(lookupTimeoutMs);

  try {
    const bootstrap = await loadRegistry(signal);

    const tld = domain.split(".").at(-1);

    if (!tld) {
      return unknownExpiry;
    }

    const base = bootstrap.services
      .find(([names]) => names.includes(tld))?.[1]
      .find((url) => url.startsWith("https://") && isServiceUrl(url));

    if (!base) {
      return unknownExpiry;
    }

    const response = readJson(
      new URL(`domain/${domain}`, base.replace(/\/?$/, "/")).href,
      read,
      signal,
      domainRecord,
    );

    const record = await beforeAbort(response, signal);

    if (record.ldhName.toLowerCase() !== domain) {
      return unknownExpiry;
    }

    const dates = record.events
      .filter((e) => e.eventAction === "expiration")
      .map((e) => Date.parse(e.eventDate))
      .filter(Number.isFinite);

    if (!dates.length) {
      return unknownExpiry;
    }

    const expiry = Math.min(...dates);
    const days = (expiry - now) / 86_400_000;
    const status = expiryStatus(days);

    return { status, expiresAt: new Date(expiry).toISOString() };
  } catch {
    return unknownExpiry;
  }
}

export function createPageRegistrationExpiry(read: Reader = fetch) {
  const pending = new Set<Promise<Registry>>();
  let validated: Registry | undefined;
  const cancelRetries = new AbortController();

  const request = async (signal: AbortSignal) => {
    const deadline =
      pending.size > 0
        ? AbortSignal.any([signal, cancelRetries.signal])
        : signal;

    const response = readJson(
      "https://data.iana.org/rdap/dns.json",
      read,
      deadline,
      registry,
    );

    const attempt = beforeAbort(response, deadline);
    pending.add(attempt);

    try {
      const result = await attempt;

      if (
        result.services.every(
          ([names, urls]) =>
            names.some(Boolean) && urls.length > 0 && urls.every(isServiceUrl),
        )
      ) {
        validated ??= result;

        const [oldest] = pending;

        if (oldest === attempt) {
          cancelRetries.abort();
        }
      }

      return validated ?? result;
    } catch (error) {
      if (validated && deadline.aborted && !signal.aborted) {
        return validated;
      }

      throw error;
    } finally {
      pending.delete(attempt);
    }
  };

  const loadRegistry = async (signal: AbortSignal) => {
    const expires = performance.now() + lookupTimeoutMs;
    let halfway: AbortSignal | undefined;

    for (;;) {
      if (validated) {
        return validated;
      }

      if (
        pending.size === 0 ||
        (pending.size === 1 && halfway?.aborted === true)
      ) {
        return await request(signal);
      }

      halfway ??= AbortSignal.any([
        signal,
        AbortSignal.timeout(lookupTimeoutMs / 2),
      ]);

      try {
        await beforeAbort(
          Promise.race(pending),
          halfway.aborted ? signal : halfway,
        );
      } catch (error) {
        if (signal.aborted || performance.now() >= expires) {
          throw error;
        }
      }
    }
  };

  return (host: string, now = Date.now()) =>
    lookupExpiry(host, now, read, loadRegistry);
}

export function registrationExpiry(
  host: string,
  now = Date.now(),
  read: Reader = fetch,
) {
  return createPageRegistrationExpiry(read)(host, now);
}
