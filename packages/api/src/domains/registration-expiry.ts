import { getDomain } from "tldts";
import { z } from "zod";

const registry = z.object({
  services: z.array(z.tuple([z.array(z.string()), z.array(z.string())])),
});

const domainRecord = z.object({
  objectClassName: z.literal("domain"),
  ldhName: z.string(),
  events: z.array(z.object({ eventAction: z.string(), eventDate: z.string() })),
});

type Reader = (url: string, options: RequestInit) => Promise<Response>;

const unknownExpiry = { status: "unknown", expiresAt: null } as const;

async function readJson<T>(
  url: string,
  read: Reader,
  signal: AbortSignal,
  schema: z.ZodType<T>,
): Promise<T> {
  const response = await read(url, {
    signal,
    redirect: "error",
    headers: { accept: "application/rdap+json, application/json" },
  });

  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error("RDAP unavailable");
  }

  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let length = 0;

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

    return schema.parse(JSON.parse(Buffer.concat(parts).toString("utf-8")));
  } finally {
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

export async function registrationExpiry(
  host: string,
  now = Date.now(),
  read: Reader = fetch,
) {
  const domain = getDomain(host);

  if (!domain) {
    return unknownExpiry;
  }

  const signal = AbortSignal.timeout(8000);

  try {
    const bootstrap = await readJson(
      "https://data.iana.org/rdap/dns.json",
      read,
      signal,
      registry,
    );

    const tld = domain.split(".").at(-1);

    if (!tld) {
      return unknownExpiry;
    }

    const base = bootstrap.services
      .find(([names]) => names.includes(tld))?.[1]
      .find((url) => url.startsWith("https://"));

    if (!base) {
      return unknownExpiry;
    }

    const record = await readJson(
      new URL(`domain/${domain}`, base.replace(/\/?$/, "/")).href,
      read,
      signal,
      domainRecord,
    );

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
