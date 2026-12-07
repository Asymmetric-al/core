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
  mode?: "guest" | "signed_in";
  owner?: string;
};

type KeyRead =
  | { state: "missing" }
  | { state: "unreadable" }
  | { state: "found"; entry: StoredKey };

type Claim = {
  key: string;
  name: string;
  target: string | null;
  mode?: "guest" | "signed_in";
  owner?: string;
  settling: boolean;
  released: boolean;
  signals: Set<AbortSignal>;
  wake: () => void;
  release: () => void;
};

type Listed = { entries: Array<[string, StoredKey]>; unreadable: boolean };

type Acquired =
  | { state: "granted"; letGo: () => void }
  | { state: "busy" }
  | { state: "refused" };

export type GiftLocks = {
  request(
    name: string,
    options: { ifAvailable: boolean },
    callback: (lock: unknown) => Promise<void> | void,
  ): Promise<unknown>;
};

export type GiftClaim =
  | { state: "held"; key: string; reused: boolean; digest: string }
  | { state: "busy" }
  | { state: "unsupported" }
  | { state: "unstorable"; mayHavePayment: boolean };

export type StoredPayment = {
  key: string;
  digest?: string;
  clientSecret: string;
  account: string;
  publishableKey: string;
  checkoutOwner?: string;
  target: { kind: "fund" | "missionary"; id: string } | null;
  mode?: "guest" | "signed_in";
  owner?: string;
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
      ...(value.mode === "guest" || value.mode === "signed_in"
        ? { mode: value.mode }
        : {}),
      ...(typeof value.owner === "string" && value.owner.length > 0
        ? { owner: value.owner }
        : {}),
    },
  };
}

function listKeys(shared: ListedStorage | null): Listed | null {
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
  const listed: Listed = { entries: [], unreadable: false };
  for (const name of names) {
    const found = readKey(shared, name);
    if (found.state === "found") listed.entries.push([name, found.entry]);
    else if (found.state === "unreadable") listed.unreadable = true;
  }
  return listed;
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

function acquire(
  locks: GiftLocks,
  name: string,
  ifAvailable = true,
): Promise<Acquired> {
  return new Promise((resolve) => {
    try {
      locks
        .request(name, { ifAvailable }, (lock) => {
          if (!lock) {
            resolve({ state: "busy" });
            return;
          }
          return new Promise<void>((letGo) =>
            resolve({ state: "granted", letGo: () => letGo() }),
          );
        })
        .catch(() => resolve({ state: "refused" }));
    } catch {
      resolve({ state: "refused" });
    }
  });
}

const KEPT_KEY = "kept";

function matchesRecordOwner(
  recordMode: "guest" | "signed_in" | undefined,
  recordOwner: string | undefined,
  mode: "guest" | "signed_in",
  owner?: string,
): boolean {
  if (mode === "signed_in") {
    if (recordMode !== undefined && recordMode !== "signed_in") return false;
    if (typeof owner === "string" && owner.length > 0) {
      return recordOwner === owner;
    }
    return recordOwner === undefined;
  }
  return recordMode !== "signed_in";
}

function adoptsUntagged(
  entry: StoredKey,
  mode: "guest" | "signed_in",
  owner?: string,
): boolean {
  return (
    mode === "signed_in" &&
    owner !== undefined &&
    entry.mode === undefined &&
    entry.owner === undefined
  );
}

function keptKey(
  tab: StorageLike | null,
  digest: string,
  mode: "guest" | "signed_in",
  owner?: string,
): string | null {
  const kept = read<Record<string, unknown>>(tab, GIFT_PAYMENT_STORAGE);
  if (
    !kept ||
    kept[KEPT_KEY] !== true ||
    kept.digest !== digest ||
    typeof kept.key !== "string" ||
    kept.key === ""
  ) {
    return null;
  }
  const keptMode =
    kept.mode === "guest" || kept.mode === "signed_in" ? kept.mode : undefined;
  const keptOwner =
    typeof kept.owner === "string" && kept.owner.length > 0
      ? kept.owner
      : undefined;
  if (mode === "signed_in" && keptMode !== "signed_in") return null;
  return matchesRecordOwner(keptMode, keptOwner, mode, owner) ? kept.key : null;
}

function keepKey(
  tab: StorageLike | null,
  key: string,
  digest: string,
  mode?: "guest" | "signed_in",
  owner?: string,
) {
  write(tab, GIFT_PAYMENT_STORAGE, {
    key,
    digest,
    [KEPT_KEY]: true,
    ...(mode ? { mode } : {}),
    ...(owner ? { owner } : {}),
  });
}

function dropKeptKey(tab: StorageLike | null, key: string) {
  const kept = read<Record<string, unknown>>(tab, GIFT_PAYMENT_STORAGE);
  if (kept?.[KEPT_KEY] === true && kept.key === key) forgetPayment(tab);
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
  const unresolved = new Map<
    string,
    { key: string; mode: "guest" | "signed_in"; owner?: string }
  >();
  const settleMs = options.settleMs ?? GIFT_CLAIM_SETTLE_MS;
  const locksNow = () =>
    options.locks === undefined ? browserLocks() : options.locks;
  const events =
    options.events === undefined
      ? typeof window === "undefined"
        ? null
        : window
      : options.events;
  const byKey = (key: string) =>
    [...claims.values()].find((claim) => claim.key === key);
  const releaseAll = () => {
    for (const claim of [...claims.values()]) claim.release();
  };
  events?.addEventListener("pagehide", releaseAll);

  function open(name: string, target: string | null, letGo: () => void) {
    const claim: Claim = {
      key: "",
      name,
      target,
      settling: true,
      released: false,
      signals: new Set(),
      wake: () => undefined,
      release: () => {
        if (claim.released) return;
        claim.released = true;
        if (claims.get(name) === claim) claims.delete(name);
        letGo();
        claim.wake();
      },
    };
    claims.set(name, claim);
    return claim;
  }

  function settle(claim: Claim) {
    if (settleMs <= 0 || claim.released) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, settleMs);
      claim.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  function bind(claim: Claim, signal: AbortSignal | undefined) {
    if (!signal || claim.signals.has(signal)) return;
    claim.signals.add(signal);
    if (signal.aborted) claim.release();
    else
      signal.addEventListener("abort", () => claim.release(), { once: true });
  }

  async function underLock(
    name: string | undefined,
    act: () => void,
    wait = false,
  ) {
    const locks = locksNow();
    if (!name || !locks) return;
    const got = await acquire(locks, name, !wait);
    if (got.state !== "granted") return;
    try {
      act();
    } finally {
      got.letGo();
    }
  }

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
      mode: inputs.mode,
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
      owner?: string | null;
      now?: number;
      newKey?: () => string;
      signal?: AbortSignal;
    } = {},
  ): Promise<GiftClaim> {
    if (given.signal?.aborted) return { state: "busy" };
    const locks = locksNow();
    if (!locks) return { state: "unsupported" };
    const digest = await digestGiftInputs(inputs);
    if (given.signal?.aborted) return { state: "busy" };
    const name = GIFT_KEY_PREFIX + digest;
    const target = given.target ?? null;
    const owner =
      inputs.mode === "signed_in" &&
      typeof given.owner === "string" &&
      given.owner.length > 0
        ? given.owner
        : undefined;
    let held = claims.get(name);
    if (held?.settling) return { state: "busy" };
    if (!held) {
      const got = await acquire(locks, name);
      if (got.state === "refused") return { state: "unsupported" };
      if (got.state === "busy") return { state: "busy" };
      const fresh = open(name, target, got.letGo);
      bind(fresh, given.signal);
      await settle(fresh);
      fresh.settling = false;
      if (fresh.released) return { state: "busy" };
      held = fresh;
    }
    const claimed = held;
    bind(claimed, given.signal);
    if (claimed.released) return { state: "busy" };
    try {
      return claimFrom(
        claimed,
        shared,
        digest,
        target,
        given,
        inputs.mode,
        owner,
      );
    } catch (error) {
      claimed.release();
      throw error;
    }
  }

  function claimFrom(
    claimed: Claim,
    shared: StorageLike | null,
    digest: string,
    target: string | null,
    given: { tab?: StorageLike | null; now?: number; newKey?: () => string },
    mode: "guest" | "signed_in",
    owner?: string,
  ): GiftClaim {
    const { name } = claimed;
    const tab = given.tab ?? null;
    const remembered = rememberedPayment(tab);
    const tabPayment =
      remembered?.digest === digest &&
      matchesRecordOwner(remembered.mode, remembered.owner, mode, owner)
        ? remembered
        : null;
    const refuse = (
      mayHavePayment: boolean,
      keep: string | null,
    ): GiftClaim => {
      claimed.release();
      if (keep) {
        unresolved.set(name, { key: keep, mode, ...(owner ? { owner } : {}) });
        keepKey(tab, keep, digest, mode, owner);
      } else if (tabPayment) forgetPayment(tab);
      return { state: "unstorable", mayHavePayment };
    };
    let found = readKey(shared, name);
    if (found.state === "unreadable") return refuse(true, null);
    if (found.state === "found" && adoptsUntagged(found.entry, mode, owner)) {
      const tagged: StoredKey = { ...found.entry, mode, owner };
      if (write(shared, name, tagged)) found = readKey(shared, name);
      if (
        found.state !== "found" ||
        found.entry.key !== tagged.key ||
        found.entry.owner !== owner
      )
        return refuse(tagged.handedOut && !tagged.known, null);
    }
    if (found.state === "found") {
      const sameOwner = matchesRecordOwner(
        found.entry.mode,
        found.entry.owner,
        mode,
        owner,
      );
      if (!sameOwner) {
        if (found.entry.handedOut && !found.entry.known) {
          return refuse(true, null);
        }
      } else {
        if (claimed.key && claimed.key !== found.entry.key)
          return refuse(true, null);
        if (tabPayment && tabPayment.key !== found.entry.key)
          forgetPayment(tab);
        unresolved.delete(name);
        dropKeptKey(tab, found.entry.key);
        claimed.key = found.entry.key;
        claimed.target = found.entry.target ?? target;
        claimed.mode = found.entry.mode ?? mode;
        claimed.owner = found.entry.owner ?? owner;
        return { state: "held", key: found.entry.key, reused: true, digest };
      }
    }
    const claimedOwned =
      claimed.key &&
      matchesRecordOwner(claimed.mode, claimed.owner, mode, owner)
        ? claimed.key
        : "";
    const unresolvedEntry = unresolved.get(name);
    const unresolvedOwned =
      unresolvedEntry &&
      matchesRecordOwner(
        unresolvedEntry.mode,
        unresolvedEntry.owner,
        mode,
        owner,
      )
        ? unresolvedEntry.key
        : "";
    const kept =
      claimedOwned ||
      tabPayment?.key ||
      keptKey(tab, digest, mode, owner) ||
      unresolvedOwned ||
      "";
    if (tabPayment && tabPayment.key !== kept) forgetPayment(tab);
    const key = kept || (given.newKey ?? (() => crypto.randomUUID()))();
    const entry: StoredKey = {
      key,
      at: given.now ?? Date.now(),
      handedOut: Boolean(kept),
      known: false,
      target,
      mode,
      ...(owner ? { owner } : {}),
    };
    if (!write(shared, name, entry)) return refuse(Boolean(kept), kept || null);
    const back = readKey(shared, name);
    if (back.state !== "found" || back.entry.key !== key)
      return refuse(true, kept || null);
    unresolved.delete(name);
    dropKeptKey(tab, key);
    claimed.key = key;
    claimed.target = target;
    claimed.mode = mode;
    claimed.owner = owner;
    return { state: "held", key, reused: Boolean(kept), digest };
  }

  function holds(key: string): boolean {
    const held = byKey(key);
    return Boolean(held && !held.released && !held.settling);
  }

  async function markHandedOut(
    shared: StorageLike | null,
    key: string,
  ): Promise<boolean> {
    const held = byKey(key);
    if (!held || held.released) return false;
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
        ...(held.mode ? { mode: held.mode } : {}),
        ...(held.owner ? { owner: held.owner } : {}),
      };
    } else return false;
    if (!write(shared, held.name, { ...base, handedOut: true })) return false;
    const back = readKey(shared, held.name);
    return (
      back.state === "found" && back.entry.key === key && back.entry.handedOut
    );
  }

  const entriesOf = (shared: ListedStorage | null) =>
    listKeys(shared)?.entries ?? [];

  function markKnownAt(shared: StorageLike | null, name: string, key: string) {
    const found = readKey(shared, name);
    if (found.state === "found" && found.entry.key === key)
      write(shared, name, { ...found.entry, known: true });
  }

  function removeAt(shared: StorageLike | null, name: string, key: string) {
    const found = readKey(shared, name);
    if (found.state !== "found" || found.entry.key !== key) return;
    try {
      shared?.removeItem(name);
    } catch {
      return;
    }
  }

  async function markKnown(shared: ListedStorage | null, key: string) {
    const held = byKey(key);
    if (held) {
      markKnownAt(shared, held.name, key);
      held.release();
      return;
    }
    const name = entriesOf(shared).find(([, entry]) => entry.key === key)?.[0];
    await underLock(name, () => markKnownAt(shared, name ?? "", key));
  }

  function release(key: string) {
    byKey(key)?.release();
  }

  function mayHavePayment(shared: ListedStorage | null, key: string): boolean {
    const held = byKey(key);
    if (held) return warns(readKey(shared, held.name), key);
    const listed = listKeys(shared);
    if (listed === null || listed.unreadable) return true;
    const entry = listed.entries.find(([, stored]) => stored.key === key)?.[1];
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
    except: string | null = null,
  ): boolean {
    if (!target) return false;
    const listed = listKeys(shared);
    if (listed === null || listed.unreadable) return true;
    const ownerless = target.slice(target.lastIndexOf("|") + 1);
    return listed.entries.some(
      ([, entry]) =>
        (entry.target === target || entry.target === ownerless) &&
        entry.key !== except &&
        entry.handedOut &&
        !entry.known,
    );
  }

  async function forget(
    shared: ListedStorage | null,
    key: string,
    tab: StorageLike | null = null,
  ) {
    for (const [name, kept] of [...unresolved])
      if (kept.key === key) unresolved.delete(name);
    dropKeptKey(tab, key);
    const held = byKey(key);
    if (held) {
      removeAt(shared, held.name, key);
      held.release();
      return;
    }
    for (const [name] of entriesOf(shared).filter(
      ([, entry]) => entry.key === key,
    ))
      await underLock(name, () => removeAt(shared, name, key), true);
  }

  return {
    claim,
    keyFor,
    holds,
    markHandedOut,
    markKnown,
    release,
    mayHavePayment,
    paymentMayExistFor,
    unknownPaymentFor,
    forget,
    clear: () => {
      releaseAll();
      unresolved.clear();
    },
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
  return (listKeys(shared)?.entries ?? []).map(([, entry]) => entry.key);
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

export function forgetGiftKey(
  shared: ListedStorage | null,
  key: string,
  tab: StorageLike | null = null,
): Promise<void> {
  return pageGifts.forget(shared, key, tab);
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

export function canRestoreHeldPayment(
  stored: StoredPayment | null,
  currentMode: "guest" | "signed_in",
  liveOwner: string | null,
): boolean {
  if (!stored) return false;
  if (stored.mode === "signed_in") {
    return (
      currentMode === "signed_in" &&
      typeof stored.owner === "string" &&
      stored.owner.length > 0 &&
      liveOwner !== null &&
      stored.owner === liveOwner
    );
  }
  if (stored.mode === undefined) {
    return (
      currentMode === "guest" &&
      liveOwner === null &&
      (stored.owner === undefined || stored.owner === "guest")
    );
  }
  return currentMode === "guest";
}

export function clearSignedInCheckoutStorage(
  shared: ListedStorage | null = safeStorage("local"),
  tab: StorageLike | null = safeStorage("session"),
  options: {
    owner?: string | null;
    liveOwner?: string | null;
    explicitSignOut?: boolean;
  } = {},
): void {
  const retiringOwner = options.owner ?? null;
  const liveOwner = options.liveOwner ?? null;
  const hasDifferentLiveSession =
    liveOwner !== null &&
    (retiringOwner === null || liveOwner !== retiringOwner);
  const shouldClearOwner = (recordOwner: unknown) => {
    const entryOwner =
      typeof recordOwner === "string" && recordOwner.length > 0
        ? recordOwner
        : null;
    if (entryOwner) {
      if (
        liveOwner !== null &&
        entryOwner === liveOwner &&
        (retiringOwner === null || retiringOwner !== liveOwner)
      ) {
        return false;
      }
      if (retiringOwner !== null) return entryOwner === retiringOwner;
      return liveOwner === null || entryOwner !== liveOwner;
    }
    return !hasDifferentLiveSession;
  };

  const removedKeys = new Set<string>();
  const listed = listKeys(shared);
  if (shared && listed) {
    for (const [name, entry] of listed.entries) {
      if (entry.mode === "signed_in" && shouldClearOwner(entry.owner)) {
        removedKeys.add(entry.key);
        try {
          shared.removeItem(name);
        } catch {
          continue;
        }
      }
    }
  }
  if (tab) {
    const held = read<Record<string, unknown>>(tab, GIFT_PAYMENT_STORAGE);
    if (held && held.mode !== "guest") {
      const clearSignedIn =
        held.mode === "signed_in" && shouldClearOwner(held.owner);
      const clearUntagged =
        held.mode === undefined &&
        ((options.explicitSignOut === true && !hasDifferentLiveSession) ||
          (typeof held.key === "string" && removedKeys.has(held.key)));
      if (clearSignedIn || clearUntagged) {
        forgetPayment(tab);
      }
    }
  }
}
