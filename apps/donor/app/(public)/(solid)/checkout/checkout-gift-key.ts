export const GIFT_KEY_PREFIX = "asym.checkout.gift-key.v3:";
export const GIFT_PAYMENT_STORAGE = "asym.checkout.gift-payment.v2";

export type GiftKeyInputs = {
  lines: Array<{ fundId?: string; missionaryId?: string; amountCents: number }>;
  coverFees: boolean;
  isAnonymous: boolean;
  surface: string;
  mode: "guest" | "signed_in";
  contact: { email: string; firstName?: string; lastName?: string };
  sourceSiteId: string | null;
};

type StoredKey = { key: string; at: number; handedOut?: true };

export type StoredPayment = {
  key: string;
  clientSecret: string;
  account: string;
  publishableKey: string;
  target: { kind: "fund" | "missionary"; id: string } | null;
};

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type ListedStorage = StorageLike & Pick<Storage, "key" | "length">;

function read<T>(storage: StorageLike | null, name: string): T | null {
  try {
    const raw = storage?.getItem(name);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(storage: StorageLike | null, name: string, value: unknown) {
  try {
    storage?.setItem(name, JSON.stringify(value));
  } catch {
    return;
  }
}

const trimmed = (value: string | undefined) => value?.trim() || null;

export async function digestGiftInputs(inputs: GiftKeyInputs): Promise<string> {
  const canonical = JSON.stringify({
    lines: inputs.lines.map((line) => [
      line.fundId ?? null,
      line.missionaryId ?? null,
      line.amountCents,
    ]),
    coverFees: inputs.coverFees,
    isAnonymous: inputs.isAnonymous,
    surface: inputs.surface,
    mode: inputs.mode,
    contact: [
      inputs.contact.email.trim().toLowerCase() || null,
      trimmed(inputs.contact.firstName),
      trimmed(inputs.contact.lastName),
    ],
    sourceSiteId: inputs.sourceSiteId,
  });
  const bytes = new TextEncoder().encode(canonical);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function storedKey(shared: StorageLike | null, name: string): StoredKey | null {
  const entry = read<Partial<StoredKey>>(shared, name);
  if (
    !entry ||
    typeof entry.key !== "string" ||
    entry.key === "" ||
    typeof entry.at !== "number"
  )
    return null;
  return entry.handedOut === true
    ? { key: entry.key, at: entry.at, handedOut: true }
    : { key: entry.key, at: entry.at };
}

function keyEntries(shared: ListedStorage | null): Array<[string, StoredKey]> {
  const names: string[] = [];
  try {
    for (let i = 0; shared && i < shared.length; i += 1) {
      const name = shared.key(i);
      if (name?.startsWith(GIFT_KEY_PREFIX)) names.push(name);
    }
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const entry = storedKey(shared, name);
    return entry ? [[name, entry] as [string, StoredKey]] : [];
  });
}

export async function giftKeyFor(
  inputs: GiftKeyInputs,
  shared: StorageLike | null,
  now = Date.now(),
  newKey: () => string = () => crypto.randomUUID(),
): Promise<{ key: string; reused: boolean }> {
  const name = GIFT_KEY_PREFIX + (await digestGiftInputs(inputs));
  const known = storedKey(shared, name);
  if (known) return { key: known.key, reused: true };
  const key = newKey();
  write(shared, name, { key, at: now });
  const kept = storedKey(shared, name);
  return kept && kept.key !== key
    ? { key: kept.key, reused: true }
    : { key, reused: false };
}

export function heldGiftKeys(shared: ListedStorage | null): string[] {
  return keyEntries(shared).map(([, entry]) => entry.key);
}

export function markPaymentHandedOut(
  shared: ListedStorage | null,
  key: string,
) {
  for (const [name, entry] of keyEntries(shared))
    if (entry.key === key) write(shared, name, { ...entry, handedOut: true });
}

export function paymentHandedOutFor(
  shared: ListedStorage | null,
  key: string,
): boolean {
  return keyEntries(shared).some(
    ([, entry]) => entry.key === key && entry.handedOut === true,
  );
}

export function holdsAnyHandedOutKey(shared: ListedStorage | null): boolean {
  return keyEntries(shared).some(([, entry]) => entry.handedOut === true);
}

const SECRET_PARAMS = [
  "payment_intent",
  "payment_intent_client_secret",
  "redirect_status",
];

export function takeSecretFromAddress(): string | null {
  try {
    const url = new URL(window.location.href);
    const secret = url.searchParams.get("payment_intent_client_secret");
    if (!SECRET_PARAMS.some((name) => url.searchParams.has(name))) return null;
    for (const name of SECRET_PARAMS) url.searchParams.delete(name);
    window.history.replaceState(
      window.history.state,
      "",
      `${url.pathname}${url.search}${url.hash}`,
    );
    return secret;
  } catch {
    return null;
  }
}

export function forgetGiftKey(shared: ListedStorage | null, key: string) {
  for (const [name, entry] of keyEntries(shared)) {
    if (entry.key !== key) continue;
    try {
      shared?.removeItem(name);
    } catch {
      return;
    }
  }
}

export function rememberPayment(
  tab: StorageLike | null,
  payment: StoredPayment,
) {
  write(tab, GIFT_PAYMENT_STORAGE, payment);
}

export function rememberedPayment(
  tab: StorageLike | null,
): StoredPayment | null {
  const held = read<StoredPayment>(tab, GIFT_PAYMENT_STORAGE);
  return held &&
    typeof held.key === "string" &&
    typeof held.clientSecret === "string" &&
    typeof held.account === "string" &&
    typeof held.publishableKey === "string"
    ? held
    : null;
}

export function forgetPayment(tab: StorageLike | null) {
  try {
    tab?.removeItem(GIFT_PAYMENT_STORAGE);
  } catch {
    return;
  }
}

export function safeStorage(kind: "local" | "session"): ListedStorage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}
