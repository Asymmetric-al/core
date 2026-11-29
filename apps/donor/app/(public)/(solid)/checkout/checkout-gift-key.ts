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

type StoredKey = {
  key: string;
  at: number;
  handedOut: boolean;
  known: boolean;
  target: string | null;
};

type KeyRead =
  | { state: "missing" }
  | { state: "unreadable" }
  | { state: "found"; entry: StoredKey };

type Claim = {
  key: string;
  name: string;
  target: string | null;
  release: () => void;
};

export type GiftLocks = {
  request(
    name: string,
    options: { ifAvailable: boolean },
    callback: (lock: unknown) => Promise<void> | void,
  ): Promise<unknown>;
};

export type GiftClaim =
  | { state: "held"; key: string; reused: boolean }
  | { state: "busy" }
  | { state: "unsupported" }
  | { state: "unstorable"; mayHavePayment: boolean };

export type StoredPayment = {
  key: string;
  digest?: string;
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

function write(
  storage: StorageLike | null,
  name: string,
  value: unknown,
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(name, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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

function readKey(shared: StorageLike | null, name: string): KeyRead {
  if (!shared) return { state: "unreadable" };
  let raw: string | null;
  try {
    raw = shared.getItem(name);
  } catch {
    return { state: "unreadable" };
  }
  if (raw === null) return { state: "missing" };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { state: "unreadable" };
  }
  if (
    !isRecord(value) ||
    typeof value.key !== "string" ||
    value.key === "" ||
    typeof value.at !== "number"
  )
    return { state: "unreadable" };
  return {
    state: "found",
    entry: {
      key: value.key,
      at: value.at,
      handedOut: value.handedOut === true,
      known: value.known === true,
      target: typeof value.target === "string" ? value.target : null,
    },
  };
}

function listKeys(
  shared: ListedStorage | null,
): Array<[string, StoredKey]> | null {
  if (!shared) return null;
  const names: string[] = [];
  try {
    for (let i = 0; i < shared.length; i += 1) {
      const name = shared.key(i);
      if (name?.startsWith(GIFT_KEY_PREFIX)) names.push(name);
    }
  } catch {
    return null;
  }
  return names.flatMap((name): Array<[string, StoredKey]> => {
    const found = readKey(shared, name);
    return found.state === "found" ? [[name, found.entry]] : [];
  });
}

function browserLocks(): GiftLocks | null {
  try {
    const locks =
      typeof navigator === "undefined" ? undefined : navigator.locks;
    if (!locks) return null;
    return {
      request: (name, options, callback) =>
        locks.request(name, options, callback),
    };
  } catch {
    return null;
  }
}

function acquire(locks: GiftLocks, name: string): Promise<(() => void) | null> {
  return new Promise((resolve) => {
    try {
      locks
        .request(name, { ifAvailable: true }, (lock) => {
          if (!lock) {
            resolve(null);
            return;
          }
          return new Promise<void>((letGo) => resolve(() => letGo()));
        })
        .catch(() => resolve(null));
    } catch {
      resolve(null);
    }
  });
}

function warns(found: KeyRead, key: string): boolean {
  if (found.state !== "found" || found.entry.key !== key) return true;
  return found.entry.handedOut && !found.entry.known;
}

export const GIFT_CLAIM_SETTLE_MS = 50;

export type GiftBook = ReturnType<typeof createGiftBook>;

export function createGiftBook(
  options: {
    locks?: GiftLocks | null;
    events?: EventTarget | null;
    settleMs?: number;
  } = {},
) {
  const claims = new Map<string, Claim>();
  const settleMs = options.settleMs ?? GIFT_CLAIM_SETTLE_MS;
  const locksNow = () =>
    options.locks === undefined ? browserLocks() : options.locks;
  const events =
    options.events === undefined
      ? typeof window === "undefined"
        ? null
        : window
      : options.events;
  const settle = () =>
    settleMs > 0
      ? new Promise<void>((resolve) => setTimeout(resolve, settleMs))
      : Promise.resolve();
  const byKey = (key: string) =>
    [...claims.values()].find((claim) => claim.key === key);
  const releaseAll = () => {
    for (const claim of [...claims.values()]) claim.release();
  };
  events?.addEventListener("pagehide", releaseAll);

  async function keyFor(
    inputs: GiftKeyInputs,
    shared: StorageLike | null,
    given: { now?: number; newKey?: () => string } = {},
  ): Promise<{ key: string; reused: boolean }> {
    const name = GIFT_KEY_PREFIX + (await digestGiftInputs(inputs));
    const found = readKey(shared, name);
    if (found.state === "found") return { key: found.entry.key, reused: true };
    const key = (given.newKey ?? (() => crypto.randomUUID()))();
    const entry: StoredKey = {
      key,
      at: given.now ?? Date.now(),
      handedOut: false,
      known: false,
      target: null,
    };
    if (found.state === "missing" && write(shared, name, entry)) {
      const back = readKey(shared, name);
      return back.state === "found" && back.entry.key !== key
        ? { key: back.entry.key, reused: true }
        : { key, reused: false };
    }
    throw new Error("the gift's record could not be stored");
  }

  async function claim(
    inputs: GiftKeyInputs,
    shared: StorageLike | null,
    given: {
      tab?: StorageLike | null;
      target?: string | null;
      now?: number;
      newKey?: () => string;
    } = {},
  ): Promise<GiftClaim> {
    const locks = locksNow();
    if (!locks) return { state: "unsupported" };
    const digest = await digestGiftInputs(inputs);
    const name = GIFT_KEY_PREFIX + digest;
    const target = given.target ?? null;
    let held = claims.get(name);
    if (!held) {
      const letGo = await acquire(locks, name);
      if (!letGo) return { state: "busy" };
      const fresh: Claim = {
        key: "",
        name,
        target,
        release: () => {
          if (claims.get(name) === fresh) claims.delete(name);
          letGo();
        },
      };
      held = fresh;
      await settle();
    }
    const claimed = held;
    const tab = given.tab ?? null;
    const remembered = rememberedPayment(tab);
    const tabPayment = remembered?.digest === digest ? remembered : null;
    const refuse = (mayHavePayment: boolean): GiftClaim => {
      claimed.release();
      if (tabPayment) forgetPayment(tab);
      return { state: "unstorable", mayHavePayment };
    };
    const found = readKey(shared, name);
    if (found.state === "unreadable") return refuse(true);
    if (found.state === "found") {
      if (claimed.key && claimed.key !== found.entry.key) return refuse(true);
      if (tabPayment && tabPayment.key !== found.entry.key) forgetPayment(tab);
      claimed.key = found.entry.key;
      claimed.target = found.entry.target ?? target;
      claims.set(name, claimed);
      return { state: "held", key: found.entry.key, reused: true };
    }
    if (claimed.key) return refuse(true);
    const key =
      tabPayment?.key ?? (given.newKey ?? (() => crypto.randomUUID()))();
    const entry: StoredKey = {
      key,
      at: given.now ?? Date.now(),
      handedOut: Boolean(tabPayment),
      known: false,
      target,
    };
    if (!write(shared, name, entry)) return refuse(Boolean(tabPayment));
    const back = readKey(shared, name);
    if (back.state !== "found" || back.entry.key !== key) return refuse(true);
    claimed.key = key;
    claimed.target = target;
    claims.set(name, claimed);
    return { state: "held", key, reused: Boolean(tabPayment) };
  }

  async function markHandedOut(
    shared: StorageLike | null,
    key: string,
  ): Promise<boolean> {
    const held = byKey(key);
    if (!held) return false;
    const found = readKey(shared, held.name);
    let base: StoredKey;
    if (found.state === "found") {
      if (found.entry.key !== key) return false;
      if (found.entry.handedOut) return true;
      base = found.entry;
    } else if (found.state === "missing") {
      base = {
        key,
        at: Date.now(),
        handedOut: false,
        known: false,
        target: held.target,
      };
    } else return false;
    if (!write(shared, held.name, { ...base, handedOut: true })) return false;
    const back = readKey(shared, held.name);
    return (
      back.state === "found" && back.entry.key === key && back.entry.handedOut
    );
  }

  function nameOf(shared: ListedStorage | null, key: string) {
    return (
      byKey(key)?.name ??
      (listKeys(shared) ?? []).find(([, entry]) => entry.key === key)?.[0]
    );
  }

  async function markKnown(shared: ListedStorage | null, key: string) {
    const name = nameOf(shared, key);
    if (name) {
      const found = readKey(shared, name);
      if (found.state === "found" && found.entry.key === key)
        write(shared, name, { ...found.entry, known: true });
    }
    byKey(key)?.release();
  }

  function release(key: string) {
    byKey(key)?.release();
  }

  function mayHavePayment(shared: ListedStorage | null, key: string): boolean {
    const held = byKey(key);
    if (held) return warns(readKey(shared, held.name), key);
    const listed = listKeys(shared);
    if (listed === null) return true;
    const entry = listed.find(([, stored]) => stored.key === key)?.[1];
    return entry ? entry.handedOut && !entry.known : false;
  }

  async function paymentMayExistFor(
    inputs: GiftKeyInputs,
    shared: StorageLike | null,
  ): Promise<boolean> {
    const found = readKey(
      shared,
      GIFT_KEY_PREFIX + (await digestGiftInputs(inputs)),
    );
    if (found.state === "missing") return false;
    return (
      found.state === "unreadable" ||
      (found.entry.handedOut && !found.entry.known)
    );
  }

  function unknownPaymentFor(
    shared: ListedStorage | null,
    target: string | null,
  ): boolean {
    if (!target) return false;
    const listed = listKeys(shared);
    if (listed === null) return true;
    return listed.some(
      ([, entry]) => entry.target === target && entry.handedOut && !entry.known,
    );
  }

  function forget(shared: ListedStorage | null, key: string) {
    for (const [name, entry] of listKeys(shared) ?? []) {
      if (entry.key !== key) continue;
      try {
        shared?.removeItem(name);
      } catch {
        break;
      }
    }
    byKey(key)?.release();
  }

  return {
    claim,
    keyFor,
    markHandedOut,
    markKnown,
    release,
    mayHavePayment,
    paymentMayExistFor,
    unknownPaymentFor,
    forget,
    clear: releaseAll,
  };
}

export const pageGifts = createGiftBook();

export function forgetPageGifts() {
  pageGifts.clear();
}

export function giftKeyFor(
  inputs: GiftKeyInputs,
  shared: StorageLike | null,
  now = Date.now(),
  newKey: () => string = () => crypto.randomUUID(),
): Promise<{ key: string; reused: boolean }> {
  return pageGifts.keyFor(inputs, shared, { now, newKey });
}

export function heldGiftKeys(shared: ListedStorage | null): string[] {
  return (listKeys(shared) ?? []).map(([, entry]) => entry.key);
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
  pageGifts.forget(shared, key);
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
