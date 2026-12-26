import { getDomain } from "tldts";
import { z } from "zod";

function isRegistryUrl(url: string) {
  return url.startsWith("https://") && URL.canParse(url);
}

const registry = z.object({
  services: z
    .array(z.tuple([z.array(z.string()), z.array(z.string())]))
    .refine((services) =>
      services.some(
        ([names, urls]) => names.some(Boolean) && urls.some(isRegistryUrl),
      ),
    ),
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
      .find(isRegistryUrl);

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
  let bootstrap: Promise<Registry> | undefined;
  let validated: Registry | undefined;

  const request = async (signal: AbortSignal) => {
    const response = readJson(
      "https://data.iana.org/rdap/dns.json",
      read,
      signal,
      registry,
    );

    const result = await beforeAbort(response, signal);

    validated ??= result;

    return validated;
  };

  const retrySlowRequest = async (
    pending: Promise<Registry>,
    signal: AbortSignal,
  ) => {
    const fallback = new AbortController();

    try {
      return await Promise.any([
        pending,
        request(AbortSignal.any([signal, fallback.signal])),
      ]);
    } finally {
      fallback.abort();
    }
  };

  const loadRegistry = async (signal: AbortSignal) => {
    if (validated) {
      return validated;
    }

    while (bootstrap) {
      const pending = bootstrap;
      const halfway = AbortSignal.timeout(lookupTimeoutMs / 2);

      try {
        return await beforeAbort(pending, AbortSignal.any([signal, halfway]));
      } catch {
        signal.throwIfAborted();

        if (halfway.aborted) {
          if (pending === bootstrap) {
            bootstrap = retrySlowRequest(pending, signal);
          }

          return await beforeAbort(bootstrap, signal);
        }

        if (pending === bootstrap) {
          bootstrap = undefined;
        }
      }
    }

    bootstrap = request(signal);

    return await bootstrap;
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
