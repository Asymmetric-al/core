import { getDomain } from "tldts";
import { z } from "zod";

const registry = z.object({
  services: z.array(z.tuple([z.array(z.string()), z.array(z.string())])).min(1),
});

const domainRecord = z.object({
  objectClassName: z.literal("domain"),
  ldhName: z.string(),
  events: z.array(z.object({ eventAction: z.string(), eventDate: z.string() })),
});

type Reader = (url: string, options: RequestInit) => Promise<Response>;

interface PageServices {
  directory?: string;
  proven: Map<string, string> | null;
}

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

async function readBody(url: string, read: Reader, signal: AbortSignal) {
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

    return Buffer.concat(parts).toString("utf-8");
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

async function findService(
  tld: string,
  read: Reader,
  signal: AbortSignal,
  page?: PageServices,
) {
  const response = readBody(
    "https://data.iana.org/rdap/dns.json",
    read,
    signal,
  );

  const directory = await beforeAbort(response, signal);

  if (page?.proven) {
    page.directory ??= directory;

    if (page.directory !== directory) {
      page.proven = null;
    }
  }

  const bootstrap = registry.parse(JSON.parse(directory));

  const service = bootstrap.services
    .find(([names]) => names.includes(tld))?.[1]
    .find((url) => url.startsWith("https://"));

  if (!service) {
    return null;
  }

  const parsed = URL.parse(service);

  return parsed?.username === "" && parsed.password === "" ? service : null;
}

async function lookupExpiry(
  host: string,
  now: number,
  read: Reader,
  page?: PageServices,
) {
  const domain = getDomain(host);
  const tld = domain?.split(".").at(-1);

  if (!domain || !tld) {
    return unknownExpiry;
  }

  const signal = AbortSignal.timeout(lookupTimeoutMs);

  try {
    const base =
      page?.proven?.get(tld) ?? (await findService(tld, read, signal, page));

    if (!base) {
      return unknownExpiry;
    }

    const response = readBody(
      new URL(`domain/${domain}`, base.replace(/\/?$/, "/")).href,
      read,
      signal,
    );

    const body = await beforeAbort(response, signal);
    const record = domainRecord.parse(JSON.parse(body));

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
    page?.proven?.set(tld, base);

    return { status, expiresAt: new Date(expiry).toISOString() };
  } catch {
    return unknownExpiry;
  }
}

export function createPageRegistrationExpiry(read: Reader = fetch) {
  const page: PageServices = { proven: new Map() };

  return (host: string, now = Date.now()) =>
    lookupExpiry(host, now, read, page);
}

export function registrationExpiry(
  host: string,
  now = Date.now(),
  read: Reader = fetch,
) {
  return lookupExpiry(host, now, read);
}
