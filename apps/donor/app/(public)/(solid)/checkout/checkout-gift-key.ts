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

type Held = {
  key: string;
  name: string;
  target: string | null;
  stored: boolean;
  handedOut: boolean;
  known: boolean;
  lost: boolean;
};

export type GiftLocks = {
  request<T>(name: string, callback: () => Promise<T>): Promise<T>;
};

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
      request: async (name, callback) => locks.request(name, callback),
    };
  } catch {
    return null;
  }
}

export const GIFT_KEY_SETTLE_MS = 50;

export type GiftBook = ReturnType<typeof createGiftBook>;

export function createGiftBook(
  options: { locks?: GiftLocks | null; settleMs?: number } = {},
) {
  const held = new Map<string, Held>();
  const settleMs = options.settleMs ?? GIFT_KEY_SETTLE_MS;
  const locksNow = () =>
    options.locks === undefined ? browserLocks() : options.locks;
  const exclusive = <T>(name: string, run: () => Promise<T>): Promise<T> => {
    const locks = locksNow();
    return locks ? locks.request(name, run) : run();
  };
  const settle = () =>
    settleMs > 0
      ? new Promise<void>((resolve) => setTimeout(resolve, settleMs))
      : Promise.resolve();
  const byKey = (key: string) =>
    [...held.values()].find((entry) => entry.key === key);
  const keep = (entry: Held) => {
    held.set(entry.name, entry);
    return entry;
  };

  async function keyFor(
    inputs: GiftKeyInputs,
    shared: StorageLike | null,
    given: {
      tab?: StorageLike | null;
      target?: string | null;
      now?: number;
      newKey?: () => string;
    } = {},
  ): Promise<{ key: string; reused: boolean }> {
    const digest = await digestGiftInputs(inputs);
    const name = GIFT_KEY_PREFIX + digest;
    const mine = held.get(name);
    if (mine) return { key: mine.key, reused: true };
    const remembered = rememberedPayment(given.tab ?? null);
    if (remembered?.digest === digest) {
      const found = readKey(shared, name);
      keep({
        key: remembered.key,
        name,
        target: given.target ?? null,
        stored: found.state === "found" && found.entry.key === remembered.key,
        handedOut: true,
        known: found.state === "found" && found.entry.known,
        lost: false,
      });
      return { key: remembered.key, reused: true };
    }
    return exclusive(name, async () => {
      const found = readKey(shared, name);
      if (found.state === "found") {
        keep({
          key: found.entry.key,
          name,
          target: found.entry.target ?? given.target ?? null,
          stored: true,
          handedOut: found.entry.handedOut,
          known: found.entry.known,
          lost: false,
        });
        return { key: found.entry.key, reused: true };
      }
      const key = (given.newKey ?? (() => crypto.randomUUID()))();
      const target = given.target ?? null;
      const entry: StoredKey = {
        key,
        at: given.now ?? Date.now(),
        handedOut: false,
        known: false,
        target,
      };
      if (found.state === "missing" && write(shared, name, entry)) {
        await settle();
        const back = readKey(shared, name);
        if (back.state === "found" && back.entry.key !== key) {
          keep({
            key: back.entry.key,
            name,
            target: back.entry.target ?? target,
            stored: true,
            handedOut: back.entry.handedOut,
            known: back.entry.known,
            lost: false,
          });
          return { key: back.entry.key, reused: true };
        }
        keep({
          key,
          name,
          target,
          stored: back.state === "found",
          handedOut: false,
          known: false,
          lost: false,
        });
        return { key, reused: false };
      }
      keep({
        key,
        name,
        target,
        stored: false,
        handedOut: false,
        known: false,
        lost: false,
      });
      return { key, reused: false };
    });
  }

  async function markHandedOut(
    shared: ListedStorage | null,
    key: string,
  ): Promise<boolean> {
    const mine = byKey(key);
    if (!mine) return false;
    mine.handedOut = true;
    if (!mine.stored) return true;
    return exclusive(mine.name, async () => {
      const found = readKey(shared, mine.name);
      if (found.state === "found" && found.entry.key === key) {
        if (found.entry.handedOut) return true;
        write(shared, mine.name, { ...found.entry, handedOut: true });
        const back = readKey(shared, mine.name);
        if (
          back.state === "found" &&
          back.entry.key === key &&
          back.entry.handedOut
        )
          return true;
      }
      mine.lost = true;
      return false;
    });
  }

  function mayHavePayment(shared: ListedStorage | null, key: string): boolean {
    const mine = byKey(key);
    if (!mine) {
      const listed = listKeys(shared);
      return (
        listed === null ||
        listed.some(([, entry]) => entry.key === key && entry.handedOut)
      );
    }
    if (mine.handedOut || mine.lost || !mine.stored) return true;
    const found = readKey(shared, mine.name);
    return !(
      found.state === "found" &&
      found.entry.key === key &&
      !found.entry.handedOut
    );
  }

  async function paymentMayExistFor(
    inputs: GiftKeyInputs,
    shared: ListedStorage | null,
  ): Promise<boolean> {
    const name = GIFT_KEY_PREFIX + (await digestGiftInputs(inputs));
    const mine = held.get(name);
    if (mine) return mayHavePayment(shared, mine.key);
    const found = readKey(shared, name);
    if (found.state === "missing") return false;
    return found.state === "unreadable" || found.entry.handedOut;
  }

  async function markKnown(shared: ListedStorage | null, key: string) {
    const mine = byKey(key);
    if (mine) mine.known = true;
    if (mine && !mine.stored) return;
    const name =
      mine?.name ??
      (listKeys(shared) ?? []).find(([, entry]) => entry.key === key)?.[0];
    if (!name) return;
    await exclusive(name, async () => {
      const found = readKey(shared, name);
      if (found.state === "found" && found.entry.key === key)
        write(shared, name, { ...found.entry, known: true });
    });
  }

  function unknownPaymentFor(
    shared: ListedStorage | null,
    target: string | null,
  ): boolean {
    if (!target) return false;
    const unsettled = (entry: {
      target: string | null;
      handedOut: boolean;
      known: boolean;
    }) => entry.target === target && entry.handedOut && !entry.known;
    if ([...held.values()].some(unsettled)) return true;
    return (listKeys(shared) ?? []).some(
      ([name, entry]) => !held.has(name) && unsettled(entry),
    );
  }

  function forget(shared: ListedStorage | null, key: string) {
    for (const [name, entry] of held) if (entry.key === key) held.delete(name);
    for (const [name, entry] of listKeys(shared) ?? []) {
      if (entry.key !== key) continue;
      try {
        shared?.removeItem(name);
      } catch {
        return;
      }
    }
  }

  return {
    keyFor,
    markHandedOut,
    mayHavePayment,
    paymentMayExistFor,
    markKnown,
    unknownPaymentFor,
    forget,
    clear: () => held.clear(),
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
