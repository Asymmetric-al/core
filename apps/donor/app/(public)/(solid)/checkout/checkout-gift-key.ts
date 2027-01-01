import {
  CARD_RATE_BEFORE_THE_CHOICE_BPS,
  isCardRate,
} from "./checkout-card-fee";
import { keptTermsFrom, sameTerms } from "./checkout-fund-terms";
import type { KeptTerms } from "./checkout-fund-terms";

export const GIFT_KEY_PREFIX = "asym.checkout.gift-key.v3:";
export const GIFT_PAYMENT_STORAGE = "asym.checkout.gift-payment.v2";
const KEPT_KEY = "kept";

export type GiftKeyInputs = {
  monthly?: boolean;
  lines: { fundId?: string; missionaryId?: string; amountCents: number }[];
  coverFees: boolean;
  isAnonymous: boolean;
  surface: string;
  mode: "guest" | "signed_in";
  contact: { email: string; firstName?: string; lastName?: string };
  sourceSiteId: string | null;
  restart?: { groupId: string };
};

type StoredKey = {
  key: string;
  anchorDate?: string;
  fundTerms?: KeptTerms[];
  termsRefusal?: string;
  cardRateBps?: number;
  at: number;
  handedOut: boolean;
  known: boolean;
  knownAt?: number;
  sending?: boolean;
  unpaid?: boolean;
  target: string | null;
  mode?: "guest" | "signed_in";
  owner?: string;
  restartOf?: string;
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
  inputs: GiftKeyInputs;
  reviewedRefusals?: ReadonlySet<string>;
  tab: StorageLike | null;
  pressedAt: number;
  settling: boolean;
  released: boolean;
  signals: Set<AbortSignal>;
  wake: () => void;
  release: () => void;
};

type Listed = { entries: [string, StoredKey][]; unreadable: boolean };

type Acquired =
  | { state: "granted"; letGo: () => void }
  | { state: "busy" }
  | { state: "refused" };

type HeldGiftLock = { readonly name?: string } | null | undefined;

export type GiftLocks = {
  request: (
    name: string,
    options: { ifAvailable: boolean },
    onGrant: (lock: HeldGiftLock) => Promise<void> | void,
  ) => Promise<void>;
};

export type GiftClaim =
  | {
      state: "held";
      key: string;
      reused: boolean;
      digest: string;
      anchorDate?: string;
      fundTerms?: KeptTerms[];
      cardRateBps?: number;
    }
  | { state: "busy" }
  | { state: "unsupported" }
  | { state: "terms_changed"; key: string }
  | { state: "unstorable"; mayHavePayment: boolean };

export type OtherFeeAnswer =
  | { key: string; cardRateBps: number }
  | { state: "terms_changed"; key: string }
  | "unreadable"
  | null;

export type StoredPayment = {
  intakeId?: string;
  checking?: boolean;
  key: string;
  anchorDate?: string;
  fundTerms?: KeptTerms[];
  cardRateBps?: number;
  digest?: string;
  clientSecret: string;
  account: string;
  publishableKey: string;
  checkoutOwner?: string;
  target: { kind: "fund" | "missionary"; id: string } | null;
  mode?: "guest" | "signed_in";
  owner?: string;
  restartOf?: string;
};

export type MatchedPayment = StoredPayment & {
  target: NonNullable<StoredPayment["target"]>;
};

export const isMatchedPayment = (
  stored: StoredPayment,
): stored is MatchedPayment => stored.target !== null;

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type ListedStorage = StorageLike & Pick<Storage, "key" | "length">;

type StoredKeptKey = {
  key: string;
  digest: string;
  kept: true;
  mode?: "guest" | "signed_in";
  owner?: string;
};

type StoredRecordPayload =
  | StoredKey
  | StoredKeptKey
  | StoredPayment
  | { unmatched: true };

type StoredJsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly StoredJsonValue[]
  | { readonly [key: string]: StoredJsonValue };

type StoredJsonRecord = { readonly [key: string]: StoredJsonValue };

function isStoredJsonValue(value: unknown): value is StoredJsonValue {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return true;
  }

  if (Array.isArray(value)) {
    return value.every(isStoredJsonValue);
  }

  if (typeof value === "object") {
    return Object.values(value).every(isStoredJsonValue);
  }

  return false;
}

function isStoredJsonRecord(value: unknown): value is StoredJsonRecord {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every(isStoredJsonValue)
  );
}

function isStoredString(value: StoredJsonValue): value is string {
  return typeof value === "string";
}

function isStoredNumber(value: StoredJsonValue): value is number {
  return typeof value === "number";
}

function isStoredBoolean(value: StoredJsonValue): value is boolean {
  return typeof value === "boolean";
}

function isStoredJsonRecordValue(
  value: StoredJsonValue,
): value is StoredJsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const TARGET_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isStoredTarget(
  value: StoredJsonValue,
): value is { kind: "fund" | "missionary"; id: string } {
  if (!isStoredJsonRecordValue(value)) {
    return false;
  }

  return (
    (value.kind === "fund" || value.kind === "missionary") &&
    isStoredString(value.id) &&
    TARGET_ID.test(value.id)
  );
}

function readJsonRecord(
  storage: StorageLike | null,
  name: string,
): StoredJsonRecord | null {
  try {
    const raw = storage?.getItem(name);

    if (!raw) {
      return null;
    }

    const parsed: unknown = JSON.parse(raw);

    return isStoredJsonRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function write(
  storage: StorageLike | null,
  name: string,
  value: StoredRecordPayload,
): boolean {
  if (!storage) {
    return false;
  }

  try {
    storage.setItem(name, JSON.stringify(value));

    return true;
  } catch {
    return false;
  }
}

function removeStorageItem(storage: StorageLike | null, key: string): boolean {
  try {
    storage?.removeItem(key);

    return true;
  } catch {
    return false;
  }
}

const returnMarker = (scope: string) =>
  `asym.checkout.unmatched-return.${scope}`;

export function hasUnmatchedReturn(tab: StorageLike | null, scope: string) {
  return readJsonRecord(tab, returnMarker(scope))?.unmatched === true;
}

export function markUnmatchedReturn(tab: StorageLike | null, scope: string) {
  write(tab, returnMarker(scope), { unmatched: true });
}

export function clearUnmatchedReturn(tab: StorageLike | null, scope: string) {
  removeStorageItem(tab, returnMarker(scope));
}

export function forgetPayment(tab: StorageLike | null) {
  removeStorageItem(tab, GIFT_PAYMENT_STORAGE);
}

export function isMonthlyDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00Z`);

  return (
    Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function storedTerms(value: StoredJsonValue): KeptTerms[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const terms = keptTermsFrom(value);

  return terms.length === value.length ? terms : undefined;
}

export function rememberedPayment(
  tab: StorageLike | null,
): StoredPayment | null {
  const held = readJsonRecord(tab, GIFT_PAYMENT_STORAGE);

  if (
    !held ||
    !isStoredString(held.key) ||
    !isStoredString(held.clientSecret) ||
    !isStoredString(held.account) ||
    !isStoredString(held.publishableKey)
  ) {
    return null;
  }

  const payment: StoredPayment = {
    key: held.key,
    clientSecret: held.clientSecret,
    account: held.account,
    publishableKey: held.publishableKey,
    target: isStoredTarget(held.target) ? held.target : null,
  };

  if (isStoredString(held.intakeId)) {
    payment.intakeId = held.intakeId;
  }

  if (held.checking === true) {
    payment.checking = true;
  }

  if (isStoredString(held.digest)) {
    payment.digest = held.digest;
  }

  if (isMonthlyDate(held.anchorDate)) {
    payment.anchorDate = held.anchorDate;
  }

  const fundTerms = storedTerms(held.fundTerms);

  if (fundTerms) {
    payment.fundTerms = fundTerms;
  }

  if (isCardRate(held.cardRateBps)) {
    payment.cardRateBps = held.cardRateBps;
  }

  if (isStoredString(held.checkoutOwner)) {
    payment.checkoutOwner = held.checkoutOwner;
  }

  if (held.mode === "guest" || held.mode === "signed_in") {
    payment.mode = held.mode;
  }

  if (isStoredString(held.owner)) {
    payment.owner = held.owner;
  }

  if (isStoredString(held.restartOf)) {
    payment.restartOf = held.restartOf;
  }

  return payment;
}

function holdsKeptKey(tab: StorageLike | null): boolean {
  const kept = readJsonRecord(tab, GIFT_PAYMENT_STORAGE);

  return (
    kept?.[KEPT_KEY] === true &&
    isStoredString(kept.key) &&
    kept.key !== "" &&
    isStoredString(kept.digest)
  );
}

export function hasUnreadablePayment(tab: StorageLike | null): boolean {
  try {
    return (
      Boolean(tab?.getItem(GIFT_PAYMENT_STORAGE)) &&
      !rememberedPayment(tab) &&
      !holdsKeptKey(tab)
    );
  } catch {
    return false;
  }
}

export function rememberPayment(
  tab: StorageLike | null,
  payment: StoredPayment,
) {
  const previous = rememberedPayment(tab);

  if (previous?.owner?.startsWith("login:") && previous.key !== payment.key) {
    return;
  }

  write(tab, GIFT_PAYMENT_STORAGE, payment);
}

const trimmed = (value: string | undefined) => value?.trim() || null;

export async function digestGiftInputs(inputs: GiftKeyInputs): Promise<string> {
  const canonical = JSON.stringify({
    lines: inputs.lines.map((line) => [
      line.fundId ?? null,
      line.missionaryId ?? null,
      line.amountCents,
    ]),
    cadence: inputs.monthly ? "monthly" : undefined,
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
    restart: inputs.restart ? [inputs.restart.groupId] : undefined,
  });

  const bytes = new TextEncoder().encode(canonical);
  const hash = await crypto.subtle.digest("SHA-256", bytes);

  return Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function readKey(shared: StorageLike | null, name: string): KeyRead {
  if (!shared) {
    return { state: "unreadable" };
  }

  let raw: string | null;

  try {
    raw = shared.getItem(name);
  } catch {
    return { state: "unreadable" };
  }

  if (raw === null) {
    return { state: "missing" };
  }

  let value: unknown;

  try {
    value = JSON.parse(raw);
  } catch {
    return { state: "unreadable" };
  }

  if (
    !isStoredJsonRecord(value) ||
    !isStoredString(value.key) ||
    value.key === "" ||
    !isStoredNumber(value.at)
  ) {
    return { state: "unreadable" };
  }

  const entry: StoredKey = {
    key: value.key,
    at: value.at,
    handedOut: value.handedOut === true,
    known: value.known === true,
    target: isStoredString(value.target) ? value.target : null,
  };

  if (isStoredBoolean(value.sending)) {
    entry.sending = value.sending;
  }

  if (isStoredNumber(value.knownAt)) {
    entry.knownAt = value.knownAt;
  }

  if (value.unpaid === true) {
    entry.unpaid = true;
  }

  if (isMonthlyDate(value.anchorDate)) {
    entry.anchorDate = value.anchorDate;
  }

  const fundTerms = storedTerms(value.fundTerms);

  if (fundTerms) {
    entry.fundTerms = fundTerms;
  }

  if (value.termsRefusal !== undefined) {
    if (!isStoredString(value.termsRefusal) || !value.termsRefusal) {
      return { state: "unreadable" };
    }

    entry.termsRefusal = value.termsRefusal;
  }

  if (isCardRate(value.cardRateBps)) {
    entry.cardRateBps = value.cardRateBps;
  }

  if (value.mode === "guest" || value.mode === "signed_in") {
    entry.mode = value.mode;
  }

  if (isStoredString(value.owner) && value.owner.length > 0) {
    entry.owner = value.owner;
  }

  if (isStoredString(value.restartOf)) {
    entry.restartOf = value.restartOf;
  }

  return { state: "found", entry };
}

function listKeys(shared: ListedStorage | null): Listed | null {
  if (!shared) {
    return null;
  }

  const names: string[] = [];

  try {
    for (let i = 0; i < shared.length; i += 1) {
      const name = shared.key(i);

      if (name?.startsWith(GIFT_KEY_PREFIX)) {
        names.push(name);
      }
    }
  } catch {
    return null;
  }

  const listed: Listed = { entries: [], unreadable: false };

  for (const name of names) {
    const found = readKey(shared, name);

    if (found.state === "found") {
      listed.entries.push([name, found.entry]);
    } else if (found.state === "unreadable") {
      listed.unreadable = true;
    }
  }

  return listed;
}

function browserLocks(): GiftLocks | null {
  try {
    const locks =
      typeof navigator === "undefined" ? undefined : navigator.locks;

    if (!locks) {
      return null;
    }

    return {
      request: (name, options, onGrant) =>
        locks.request(name, options, onGrant),
    };
  } catch {
    return null;
  }
}

type DeferredRelease = {
  promise: Promise<void>;
  letGo: () => void;
};

type UnresolvedKeyRecord = {
  key: string;
  mode: "guest" | "signed_in";
  owner?: string;
};

type SignedInKeyTag = {
  mode: "signed_in";
  owner?: string;
};

function createDeferredRelease(): DeferredRelease {
  let letGo: () => void = () => undefined;

  const promise = new Promise<void>((resolve) => {
    letGo = () => {
      resolve();
    };
  });

  return { promise, letGo };
}

function acquire(
  locks: GiftLocks,
  name: string,
  ifAvailable = true,
): Promise<Acquired> {
  return new Promise((resolve) => {
    try {
      locks
        .request(name, { ifAvailable }, async (lock) => {
          if (lock === null || lock === undefined) {
            resolve({ state: "busy" });

            return;
          }

          const deferred = createDeferredRelease();
          resolve({ state: "granted", letGo: deferred.letGo });
          await deferred.promise;
        })
        .catch(() => {
          resolve({ state: "refused" });
        });
    } catch {
      resolve({ state: "refused" });
    }
  });
}

export function canRestoreHeldPayment(
  stored: StoredPayment | null,
  currentMode: "guest" | "signed_in",
  liveOwner: string | null,
): boolean {
  if (!stored) {
    return false;
  }

  if (stored.mode === "signed_in") {
    return (
      currentMode === "signed_in" &&
      stored.owner !== undefined &&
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

function matchesRecordOwner(
  recordMode: "guest" | "signed_in" | undefined,
  recordOwner: string | undefined,
  mode: "guest" | "signed_in",
  owner?: string,
): boolean {
  if (mode === "signed_in") {
    if (recordMode !== undefined && recordMode !== "signed_in") {
      return false;
    }

    if (owner !== undefined && owner.length > 0) {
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
  const kept = readJsonRecord(tab, GIFT_PAYMENT_STORAGE);

  if (
    !kept ||
    kept[KEPT_KEY] !== true ||
    kept.digest !== digest ||
    !isStoredString(kept.key) ||
    kept.key === ""
  ) {
    return null;
  }

  const keptMode =
    kept.mode === "guest" || kept.mode === "signed_in" ? kept.mode : undefined;

  const keptOwner =
    isStoredString(kept.owner) && kept.owner.length > 0
      ? kept.owner
      : undefined;

  if (mode === "signed_in" && keptMode !== "signed_in") {
    return null;
  }

  return matchesRecordOwner(keptMode, keptOwner, mode, owner) ? kept.key : null;
}

function keepKey(
  tab: StorageLike | null,
  key: string,
  digest: string,
  mode?: "guest" | "signed_in",
  owner?: string,
) {
  const previous = rememberedPayment(tab);

  if (previous && previous.key !== key) {
    return;
  }

  const keptRecord: StoredKeptKey = {
    key,
    digest,
    [KEPT_KEY]: true,
  };

  if (mode) {
    keptRecord.mode = mode;
  }

  if (owner) {
    keptRecord.owner = owner;
  }

  write(tab, GIFT_PAYMENT_STORAGE, keptRecord);
}

function dropKeptKey(tab: StorageLike | null, key: string) {
  const kept = readJsonRecord(tab, GIFT_PAYMENT_STORAGE);

  if (kept?.[KEPT_KEY] === true && kept.key === key) {
    forgetPayment(tab);
  }
}

const rateOf = (...records: ({ cardRateBps?: number } | null)[]) =>
  records.find((record) => record?.cardRateBps !== undefined)?.cardRateBps ??
  CARD_RATE_BEFORE_THE_CHOICE_BPS;

const unsettled = (entry: StoredKey) =>
  entry.sending || (entry.handedOut && !entry.known);

const maybePaid = (entry: StoredKey) =>
  unsettled(entry) && (entry.sending || !entry.unpaid);

const paidSince = (entry: StoredKey, pressedAt: number) =>
  entry.known && entry.knownAt !== undefined && entry.knownAt >= pressedAt;

const neverSent = (entry: StoredKey) =>
  !entry.handedOut && !entry.sending && !entry.known;

function scopesOf(targets: readonly (string | null)[]): string[] {
  return targets
    .filter((scope): scope is string => Boolean(scope))
    .flatMap((scope) => [scope, scope.slice(scope.lastIndexOf("|") + 1)]);
}

function warns(found: KeyRead, key: string): boolean {
  if (found.state !== "found" || found.entry.key !== key) {
    return true;
  }

  return unsettled(found.entry);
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

  const unresolved = new Map<string, UnresolvedKeyRecord>();

  const settleMs = options.settleMs ?? GIFT_CLAIM_SETTLE_MS;

  const locksNow = () =>
    options.locks === undefined ? browserLocks() : options.locks;

  const defaultEvents = typeof window === "undefined" ? null : window;

  const events = options.events === undefined ? defaultEvents : options.events;

  const byKey = (key: string) =>
    [...claims.values()].find((activeClaim) => activeClaim.key === key);

  const releaseAll = () => {
    for (const activeClaim of claims.values()) {
      activeClaim.release();
    }
  };

  events?.addEventListener("pagehide", releaseAll);

  function open(
    name: string,
    gift: Pick<Claim, "target" | "inputs" | "tab" | "pressedAt">,
    letGo: () => void,
  ) {
    const activeClaim: Claim = {
      ...gift,
      key: "",
      name,
      settling: true,
      released: false,
      signals: new Set(),
      wake: () => undefined,
      release: () => {
        if (activeClaim.released) {
          return;
        }

        activeClaim.released = true;

        if (claims.get(name) === activeClaim) {
          claims.delete(name);
        }

        letGo();
        activeClaim.wake();
      },
    };

    claims.set(name, activeClaim);

    return activeClaim;
  }

  function settle(activeClaim: Claim) {
    if (settleMs <= 0 || activeClaim.released) {
      return Promise.resolve();
    }

    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, settleMs);
      activeClaim.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  function bind(activeClaim: Claim, signal: AbortSignal | undefined) {
    if (!signal || activeClaim.signals.has(signal)) {
      return;
    }

    activeClaim.signals.add(signal);

    if (signal.aborted) {
      activeClaim.release();
    } else {
      signal.addEventListener("abort", () => activeClaim.release(), {
        once: true,
      });
    }
  }

  async function underLock(
    name: string | undefined,
    act: () => void,
    wait = false,
  ) {
    const locks = locksNow();

    if (!name || !locks) {
      return;
    }

    const got = await acquire(locks, name, !wait);

    if (got.state !== "granted") {
      return;
    }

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

    if (found.state === "found") {
      return { key: found.entry.key, reused: true };
    }

    const key = (given.newKey ?? (() => crypto.randomUUID()))();

    const entry: StoredKey = {
      key,
      at: given.now ?? Date.now(),
      handedOut: false,
      known: false,
      sending: false,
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

  async function storedDigest(
    inputs: GiftKeyInputs,
    shared: StorageLike | null,
    tab: StorageLike | null,
    target: string | null,
  ) {
    const previous = await digestGiftInputs(inputs);

    if (inputs.mode !== "signed_in" || !target) {
      return previous;
    }

    const owner = target.slice(0, target.lastIndexOf("|"));

    const identity = await digestGiftInputs({
      ...inputs,
      contact: {
        ...inputs.contact,
        email: owner,
      },
    });

    if (readKey(shared, GIFT_KEY_PREFIX + identity).state === "found") {
      return identity;
    }

    const held = rememberedPayment(tab);

    if (
      trimmed(inputs.contact.firstName) !== null ||
      trimmed(inputs.contact.lastName) !== null
    ) {
      const ownerOnly = await digestGiftInputs({
        ...inputs,
        contact: { email: owner },
      });

      const priorOwnerOnly = readKey(shared, GIFT_KEY_PREFIX + ownerOnly);

      if (
        (priorOwnerOnly.state === "found" &&
          priorOwnerOnly.entry.target === target &&
          unsettled(priorOwnerOnly.entry)) ||
        (held &&
          (held.checkoutOwner ?? held.owner) === owner &&
          held.digest === ownerOnly &&
          (priorOwnerOnly.state === "missing" ||
            (priorOwnerOnly.state === "found" &&
              priorOwnerOnly.entry.key === held.key &&
              unsettled(priorOwnerOnly.entry))))
      ) {
        return ownerOnly;
      }
    }

    const legacy = readKey(shared, GIFT_KEY_PREFIX + previous);

    if (
      (legacy.state === "found" && legacy.entry.target === target) ||
      (held &&
        (held.checkoutOwner ?? held.owner) === owner &&
        held.digest === previous &&
        (legacy.state === "missing" ||
          (legacy.state === "found" && legacy.entry.key === held.key)))
    ) {
      return previous;
    }

    return identity;
  }

  function claimFrom(
    claimed: Claim,
    shared: StorageLike | null,
    digest: string,
    target: string | null,
    given: {
      tab?: StorageLike | null;
      recoverKey?: string;
      now?: number;
      newKey?: () => string;
      anchorDate?: string;
      fundTerms?: KeptTerms[];
      reviewedRefusals?: ReadonlySet<string>;
      cardRateBps?: number;
    },
    mode: "guest" | "signed_in",
    owner?: string,
    restartOf?: string,
  ): GiftClaim {
    const { name } = claimed;
    const tab = given.tab ?? null;
    const remembered = rememberedPayment(tab);
    const targetOwner = target?.slice(0, target.lastIndexOf("|"));

    const tabPayment =
      remembered?.digest === digest &&
      (!targetOwner ||
        (remembered.checkoutOwner ?? remembered.owner ?? "guest") ===
          targetOwner) &&
      matchesRecordOwner(remembered.mode, remembered.owner, mode, owner)
        ? remembered
        : null;

    const ownOrShown = (own: KeptTerms[] | undefined) =>
      own && own.length > 0 ? own : given.fundTerms;

    const refuse = (
      paymentUnresolved: boolean,
      keep: string | null,
    ): GiftClaim => {
      claimed.release();

      if (keep) {
        const keptMeta: UnresolvedKeyRecord = { key: keep, mode };

        if (owner) {
          keptMeta.owner = owner;
        }

        unresolved.set(name, keptMeta);
        keepKey(tab, keep, digest, mode, owner);
      } else if (tabPayment) {
        forgetPayment(tab);
      }

      return { state: "unstorable", mayHavePayment: paymentUnresolved };
    };

    let found = readKey(shared, name);

    if (found.state === "unreadable") {
      return refuse(true, null);
    }

    if (found.state === "found" && adoptsUntagged(found.entry, mode, owner)) {
      const tagged: StoredKey = { ...found.entry, mode, owner };

      if (write(shared, name, tagged)) {
        found = readKey(shared, name);
      }

      if (
        found.state !== "found" ||
        found.entry.key !== tagged.key ||
        found.entry.owner !== owner
      ) {
        return refuse(unsettled(tagged), null);
      }
    }

    if (found.state === "found") {
      const sameOwner = matchesRecordOwner(
        found.entry.mode,
        found.entry.owner,
        mode,
        owner,
      );

      if (sameOwner) {
        if (
          (claimed.key && claimed.key !== found.entry.key) ||
          (given.recoverKey && given.recoverKey !== found.entry.key)
        ) {
          return refuse(true, null);
        }

        if (tabPayment && tabPayment.key !== found.entry.key) {
          forgetPayment(tab);
        }

        const storedWords = found.entry.fundTerms;
        const refusal = mode === "guest" ? found.entry.termsRefusal : undefined;

        if (refusal && !given.reviewedRefusals?.has(refusal)) {
          claimed.release();

          return { state: "terms_changed", key: found.entry.key };
        }

        const unsent =
          neverSent(found.entry) && tabPayment?.key !== found.entry.key;

        const words = ownOrShown(
          unsent || refusal
            ? undefined
            : (storedWords ?? tabPayment?.fundTerms),
        );

        const newRate = unsent ? given.cardRateBps : undefined;

        const shownNow: StoredKey = {
          ...found.entry,
          fundTerms: words,
          termsRefusal: undefined,
          cardRateBps: newRate ?? found.entry.cardRateBps,
        };

        if (
          (refusal ||
            (words && !(storedWords && sameTerms(storedWords, words))) ||
            shownNow.cardRateBps !== found.entry.cardRateBps) &&
          !write(shared, name, shownNow) &&
          (unsent || refusal)
        ) {
          return refuse(!unsent, null);
        }

        unresolved.delete(name);
        dropKeptKey(tab, found.entry.key);
        claimed.key = found.entry.key;
        claimed.target = found.entry.target ?? target;
        claimed.mode = found.entry.mode ?? mode;
        claimed.owner = found.entry.owner ?? owner;

        return {
          state: "held",
          key: found.entry.key,
          reused: true,
          digest,
          anchorDate: found.entry.anchorDate ?? tabPayment?.anchorDate,
          fundTerms: words,
          cardRateBps: rateOf(shownNow, tabPayment),
        };
      }

      if (unsettled(found.entry)) {
        return refuse(true, null);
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

    if (tabPayment && tabPayment.key !== kept) {
      forgetPayment(tab);
    }

    if (given.recoverKey && kept !== given.recoverKey) {
      return refuse(true, null);
    }

    const key = kept || (given.newKey ?? (() => crypto.randomUUID()))();

    const entry: StoredKey = {
      key,
      at: given.now ?? Date.now(),
      handedOut: Boolean(kept),
      anchorDate: tabPayment?.anchorDate ?? given.anchorDate,
      fundTerms: ownOrShown(tabPayment?.fundTerms),
      cardRateBps: tabPayment ? rateOf(tabPayment) : given.cardRateBps,
      known: false,
      sending: false,
      target,
      mode,
    };

    if (owner) {
      entry.owner = owner;
    }

    if (restartOf) {
      entry.restartOf = restartOf;
    }

    if (!write(shared, name, entry)) {
      return refuse(Boolean(kept), kept || null);
    }

    const back = readKey(shared, name);

    if (back.state !== "found" || back.entry.key !== key) {
      return refuse(true, kept || null);
    }

    unresolved.delete(name);
    dropKeptKey(tab, key);
    claimed.key = key;
    claimed.target = target;
    claimed.mode = mode;
    claimed.owner = owner;

    return {
      state: "held",
      key,
      reused: Boolean(kept),
      digest,
      anchorDate: entry.anchorDate,
      fundTerms: entry.fundTerms,
      cardRateBps: entry.cardRateBps,
    };
  }

  async function claim(
    inputs: GiftKeyInputs,
    shared: StorageLike | null,
    given: {
      tab?: StorageLike | null;
      recoverKey?: string;
      target?: string | null;
      owner?: string | null;
      anchorDate?: string;
      fundTerms?: KeptTerms[];
      reviewedRefusals?: ReadonlySet<string>;
      cardRateBps?: number;
      now?: number;
      pressedAt?: number;
      newKey?: () => string;
      signal?: AbortSignal;
    } = {},
  ): Promise<GiftClaim> {
    if (given.signal?.aborted) {
      return { state: "busy" };
    }

    const locks = locksNow();

    if (!locks) {
      return { state: "unsupported" };
    }

    const target = given.target ?? null;
    const tab = given.tab ?? null;
    const pressedAt = given.pressedAt ?? Date.now();
    const digest = await storedDigest(inputs, shared, tab, target);

    if (given.signal?.aborted) {
      return { state: "busy" };
    }

    const name = GIFT_KEY_PREFIX + digest;

    const owner =
      inputs.mode === "signed_in" &&
      given.owner !== undefined &&
      given.owner !== null &&
      given.owner.length > 0
        ? given.owner
        : undefined;

    let held = claims.get(name);

    if (held?.settling) {
      return { state: "busy" };
    }

    if (!held) {
      const got = await acquire(locks, name);

      if (got.state === "refused") {
        return { state: "unsupported" };
      }

      if (got.state === "busy") {
        return { state: "busy" };
      }

      const fresh = open(name, { target, inputs, tab, pressedAt }, got.letGo);

      bind(fresh, given.signal);
      await settle(fresh);
      fresh.settling = false;

      if (fresh.released) {
        return { state: "busy" };
      }

      held = fresh;
    }

    const claimed = held;
    claimed.pressedAt = pressedAt;
    claimed.reviewedRefusals = given.reviewedRefusals;
    bind(claimed, given.signal);

    if (claimed.released) {
      return { state: "busy" };
    }

    try {
      return claimFrom(
        claimed,
        shared,
        digest,
        target,
        given,
        inputs.mode,
        owner,
        inputs.restart?.groupId,
      );
    } catch (error) {
      claimed.release();
      throw error;
    }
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

    if (!held || held.released) {
      return false;
    }

    const found = readKey(shared, held.name);
    let base: StoredKey;

    if (found.state === "found") {
      if (found.entry.key !== key) {
        return false;
      }

      if (
        found.entry.handedOut &&
        !found.entry.sending &&
        !found.entry.known &&
        !found.entry.unpaid
      ) {
        return true;
      }

      base = found.entry;
    } else if (found.state === "missing") {
      base = {
        key,
        at: Date.now(),
        handedOut: false,
        known: false,
        sending: false,
        target: held.target,
      };

      if (held.mode) {
        base.mode = held.mode;
      }

      if (held.owner) {
        base.owner = held.owner;
      }
    } else {
      return false;
    }

    if (
      !write(shared, held.name, {
        ...base,
        handedOut: true,
        sending: false,
        known: false,
        unpaid: false,
      })
    ) {
      return false;
    }

    const back = readKey(shared, held.name);

    return (
      back.state === "found" && back.entry.key === key && back.entry.handedOut
    );
  }

  const entriesOf = (shared: ListedStorage | null) =>
    listKeys(shared)?.entries ?? [];

  function sharedHeldKey(shared: ListedStorage | null, target: string | null) {
    return target
      ? (entriesOf(shared).find(
          ([, e]) => e.target === target && unsettled(e),
        )?.[1].key ?? null)
      : null;
  }

  async function verifyOwner(
    shared: ListedStorage | null,
    key: string,
    target: string,
    oldTarget: string | null,
    sessionOwner: string | null,
    retired: () => boolean,
    digest?: string,
  ) {
    const item = entriesOf(shared).find(
      ([, entry]) =>
        entry.key === key &&
        (entry.target === target || entry.target === oldTarget),
    );

    if (
      item?.[1].target === target &&
      item[1].mode === "signed_in" &&
      item[1].owner === sessionOwner
    ) {
      return;
    }

    const name = item?.[0] ?? GIFT_KEY_PREFIX + (digest || `held:${key}`);

    const update = () => {
      if (retired()) {
        return;
      }

      const tag: SignedInKeyTag = {
        mode: "signed_in",
      };

      if (sessionOwner) {
        tag.owner = sessionOwner;
      }

      const existing = readKey(shared, name);

      if (existing.state === "missing") {
        write(shared, name, {
          key,
          target,
          ...tag,
          at: Date.now(),
          handedOut: true,
          sending: false,
          known: false,
        });
      } else if (
        existing.state === "found" &&
        existing.entry.key === key &&
        existing.entry.mode !== "guest" &&
        (!existing.entry.owner || existing.entry.owner === sessionOwner) &&
        (existing.entry.target === target ||
          existing.entry.target === oldTarget)
      ) {
        write(shared, name, { ...existing.entry, ...tag, target });
      }
    };

    if (holds(key)) {
      update();
    } else {
      await underLock(name, update, true);
    }
  }

  async function holdsDifferentGift(
    shared: ListedStorage | null,
    tab: StorageLike | null,
    scope: string,
    inputs: GiftKeyInputs,
  ) {
    const digest = await storedDigest(inputs, shared, tab, scope);
    const owner = scope.slice(0, scope.lastIndexOf("|"));
    const current = rememberedPayment(tab);

    if (
      current &&
      (current.checkoutOwner ?? current.owner) === owner &&
      current.target &&
      scope === `${owner}|${current.target.kind}:${current.target.id}` &&
      current.digest !== digest &&
      !entriesOf(shared).some(
        ([name, e]) =>
          e.key === current.key &&
          (e.known || name === GIFT_KEY_PREFIX + digest),
      )
    ) {
      return true;
    }

    const name = GIFT_KEY_PREFIX + digest;

    return entriesOf(shared).some(
      ([slot, e]) => e.target === scope && unsettled(e) && slot !== name,
    );
  }

  async function otherFeeSlot(
    shared: StorageLike | null,
    tab: StorageLike | null,
    inputs: GiftKeyInputs,
    scope: string | null,
  ) {
    const other = { ...inputs, coverFees: !inputs.coverFees };

    return GIFT_KEY_PREFIX + (await storedDigest(other, shared, tab, scope));
  }

  async function earlierAttempt(
    shared: StorageLike | null,
    tab: StorageLike | null,
    inputs: GiftKeyInputs,
    pressedAt: number,
    account: { scope: string; owner: string | null } | null,
    reviewedRefusals?: ReadonlySet<string>,
  ): Promise<OtherFeeAnswer> {
    const digest = await storedDigest(
      inputs,
      shared,
      tab,
      account?.scope ?? null,
    );

    const slot = GIFT_KEY_PREFIX + digest;
    const found = readKey(shared, slot);

    if (found.state === "unreadable") {
      return "unreadable";
    }

    if (found.state === "found") {
      const { entry } = found;

      if (
        account &&
        (entry.target !== account.scope ||
          entry.mode === "guest" ||
          (entry.owner && entry.owner !== account.owner))
      ) {
        return null;
      }

      const pending = account ? unsettled(entry) : maybePaid(entry);

      if (pending || paidSince(entry, pressedAt)) {
        return { key: entry.key, cardRateBps: rateOf(entry) };
      }

      if (
        inputs.mode === "guest" &&
        entry.termsRefusal &&
        !reviewedRefusals?.has(entry.termsRefusal)
      ) {
        return { state: "terms_changed", key: entry.key };
      }

      return null;
    }

    const held = rememberedPayment(tab);

    if (!held?.digest || GIFT_KEY_PREFIX + held.digest !== slot) {
      return null;
    }

    if (account) {
      const owner = held.checkoutOwner ?? held.owner;

      if (
        !held.target ||
        account.scope !== `${owner}|${held.target.kind}:${held.target.id}` ||
        !canRestoreHeldPayment(held, "signed_in", account.owner)
      ) {
        return null;
      }
    }

    return { key: held.key, cardRateBps: rateOf(held) };
  }

  function withOtherFeeAnswer(
    shared: StorageLike | null,
    tab: StorageLike | null,
    inputs: GiftKeyInputs,
    pressedAt: number,
    account: { scope: string; owner: string | null } | null = null,
    reviewedRefusals?: ReadonlySet<string>,
  ): Promise<OtherFeeAnswer> {
    return earlierAttempt(
      shared,
      tab,
      { ...inputs, coverFees: !inputs.coverFees },
      pressedAt,
      account,
      reviewedRefusals,
    );
  }

  function updateHeld(
    shared: StorageLike | null,
    key: string,
    change: Partial<
      Pick<
        StoredKey,
        "sending" | "fundTerms" | "termsRefusal" | "cardRateBps" | "unpaid"
      >
    >,
  ): boolean {
    const held = byKey(key);

    if (!held || held.released) {
      return false;
    }

    const found = readKey(shared, held.name);

    if (found.state !== "found" || found.entry.key !== key) {
      return false;
    }

    return write(shared, held.name, { ...found.entry, ...change });
  }

  function markSending(shared: StorageLike | null, key: string): boolean {
    return updateHeld(shared, key, { sending: true });
  }

  async function beginSending(
    shared: ListedStorage | null,
    key: string,
    scope: string | null,
    verifiedKey: string | null,
  ): Promise<
    "sent" | "unresolved" | "unstorable" | NonNullable<OtherFeeAnswer>
  > {
    const locks = locksNow();
    const held = byKey(key);
    const account = scope?.startsWith("user:") ? scope : null;

    const name =
      account ??
      (held && (await digestGiftInputs({ ...held.inputs, coverFees: false })));

    if (!locks || !name) {
      return "unstorable";
    }

    const got = await acquire(locks, `asym.checkout.sending:${name}`, false);

    if (got.state !== "granted") {
      return "unstorable";
    }

    try {
      if (!held) {
        return "unstorable";
      }

      await settle(held);

      if (account) {
        const other = await otherFeeSlot(
          shared,
          held.tab,
          held.inputs,
          account,
        );

        const records = listKeys(shared);

        if (!records || records.unreadable) {
          return "unstorable";
        }

        if (
          records.entries.some(
            ([, entry]) =>
              entry.key !== key &&
              unsettled(entry) &&
              (entry.target === account || entry.key === verifiedKey),
          )
        ) {
          return "unresolved";
        }

        const paid = records.entries.find(
          ([slot, entry]) =>
            slot === other &&
            entry.target === account &&
            paidSince(entry, held.pressedAt),
        );

        if (paid) {
          return { key: paid[1].key, cardRateBps: rateOf(paid[1]) };
        }
      } else {
        const other = await withOtherFeeAnswer(
          shared,
          held.tab,
          held.inputs,
          held.pressedAt,
          null,
          held.reviewedRefusals,
        );

        if (other !== null) {
          return other;
        }
      }

      return markSending(shared, key) ? "sent" : "unstorable";
    } finally {
      got.letGo();
    }
  }

  function clearSendingAt(
    shared: StorageLike | null,
    name: string,
    key: string,
  ) {
    const found = readKey(shared, name);

    if (
      found.state === "found" &&
      found.entry.key === key &&
      found.entry.sending
    ) {
      write(shared, name, { ...found.entry, sending: false });
    }
  }

  async function markAnswered(shared: ListedStorage | null, key: string) {
    const held = byKey(key);

    if (held && !held.released) {
      clearSendingAt(shared, held.name, key);

      return;
    }

    const name = entriesOf(shared).find(([, entry]) => entry.key === key)?.[0];
    await underLock(name, () => clearSendingAt(shared, name ?? "", key));
  }

  function markKnownAt(shared: StorageLike | null, name: string, key: string) {
    const found = readKey(shared, name);

    if (found.state === "found" && found.entry.key === key) {
      write(shared, name, {
        ...found.entry,
        known: true,
        knownAt: Date.now(),
        sending: false,
      });
    }
  }

  function removeAt(shared: StorageLike | null, name: string, key: string) {
    const found = readKey(shared, name);

    if (found.state !== "found" || found.entry.key !== key) {
      return;
    }

    removeStorageItem(shared, name);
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

  function guestTermsRefusals(
    shared: ListedStorage | null,
  ): ReadonlySet<string> {
    return new Set(
      entriesOf(shared).flatMap(([, entry]) =>
        entry.termsRefusal ? [entry.termsRefusal] : [],
      ),
    );
  }

  function dropTerms(
    shared: StorageLike | null,
    key: string,
    answered = false,
  ): boolean {
    if (byKey(key)?.inputs.mode !== "guest") {
      return updateHeld(shared, key, { fundTerms: undefined });
    }

    return updateHeld(shared, key, {
      fundTerms: undefined,
      termsRefusal: crypto.randomUUID(),
      ...(answered && { sending: false }),
    });
  }

  function replaceCardRate(
    shared: StorageLike | null,
    key: string,
    cardRateBps: number,
  ): boolean {
    return updateHeld(shared, key, { cardRateBps });
  }

  function markUnpaid(shared: StorageLike | null, key: string): boolean {
    return updateHeld(shared, key, { unpaid: true });
  }

  function release(key: string) {
    byKey(key)?.release();
  }

  function mayHavePayment(shared: ListedStorage | null, key: string): boolean {
    const held = byKey(key);

    if (held) {
      return warns(readKey(shared, held.name), key);
    }

    const listed = listKeys(shared);

    if (listed === null || listed.unreadable) {
      return true;
    }

    const entry = listed.entries.find(([, stored]) => stored.key === key)?.[1];

    return entry ? unsettled(entry) : false;
  }

  async function paymentMayExistFor(
    inputs: GiftKeyInputs,
    shared: StorageLike | null,
  ): Promise<boolean> {
    const found = readKey(
      shared,
      GIFT_KEY_PREFIX + (await digestGiftInputs(inputs)),
    );

    if (found.state === "missing") {
      return false;
    }

    return found.state === "unreadable" || unsettled(found.entry);
  }

  function isTargetList(
    target: string | null | readonly (string | null)[],
  ): target is readonly (string | null)[] {
    return Array.isArray(target);
  }

  function unknownPaymentFor(
    shared: ListedStorage | null,
    target: string | null | readonly (string | null)[],
    except: string | null = null,
  ): boolean {
    let rawTargets: readonly (string | null)[];

    if (target === null) {
      rawTargets = [];
    } else if (isTargetList(target)) {
      rawTargets = target;
    } else {
      rawTargets = [target];
    }

    const scopes = scopesOf(rawTargets);

    if (scopes.length === 0) {
      return false;
    }

    const listed = listKeys(shared);

    if (listed === null || listed.unreadable) {
      return true;
    }

    return listed.entries.some(
      ([, entry]) =>
        entry.target !== null &&
        scopes.includes(entry.target) &&
        entry.key !== except &&
        unsettled(entry),
    );
  }

  function mayBePaid(
    shared: ListedStorage | null,
    key: string,
    targets: readonly (string | null)[],
  ): boolean {
    const listed = listKeys(shared);

    if (
      listed === null ||
      listed.unreadable ||
      !listed.entries.some(([, entry]) => entry.key === key)
    ) {
      return true;
    }

    const scopes = scopesOf(targets);

    return listed.entries.some(
      ([, entry]) =>
        maybePaid(entry) &&
        (entry.key === key ||
          (entry.target !== null && scopes.includes(entry.target))),
    );
  }

  async function forget(
    shared: ListedStorage | null,
    key: string,
    tab: StorageLike | null = null,
  ) {
    for (const [name, kept] of unresolved) {
      if (kept.key === key) {
        unresolved.delete(name);
      }
    }

    dropKeptKey(tab, key);
    const held = byKey(key);

    if (held) {
      removeAt(shared, held.name, key);
      held.release();

      return;
    }

    for (const [name] of entriesOf(shared).filter(
      ([, entry]) => entry.key === key,
    )) {
      await underLock(name, () => removeAt(shared, name, key), true);
    }
  }

  async function forgetSettledRestarts(
    shared: ListedStorage | null,
    scope: string,
    groupId: string,
  ) {
    const settled = entriesOf(shared).filter(
      ([, entry]) =>
        entry.target === scope &&
        entry.restartOf === groupId &&
        entry.known &&
        !unsettled(entry),
    );

    for (const [, entry] of settled) {
      await forget(shared, entry.key);
    }
  }

  function sentRestart(shared: ListedStorage | null, groupId: string) {
    const listed = listKeys(shared);

    return (
      listed === null ||
      listed.unreadable ||
      listed.entries.some(
        ([, entry]) => entry.restartOf === groupId && !neverSent(entry),
      )
    );
  }

  return {
    claim,
    forgetSettledRestarts,
    sentRestart,
    keyFor,
    holds,
    markHandedOut,
    markSending,
    beginSending,
    holdsDifferentGift,
    earlierAttempt,
    withOtherFeeAnswer,
    sharedHeldKey,
    verifyOwner,
    markAnswered,
    markKnown,
    markUnpaid,
    guestTermsRefusals,
    dropTerms,
    replaceCardRate,
    release,
    mayHavePayment,
    paymentMayExistFor,
    unknownPaymentFor,
    mayBePaid,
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

    if (!SECRET_PARAMS.some((name) => url.searchParams.has(name))) {
      return null;
    }

    for (const name of SECRET_PARAMS) {
      url.searchParams.delete(name);
    }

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

export function keepAnonymousInAddress(anonymous: boolean) {
  const url = new URL(window.location.href);
  const flag = anonymous ? "1" : null;

  if (url.searchParams.get("anonymous") === flag) {
    return;
  }

  if (flag) {
    url.searchParams.set("anonymous", flag);
  } else {
    url.searchParams.delete("anonymous");
  }

  window.history.replaceState(
    window.history.state,
    "",
    `${url.pathname}${url.search}${url.hash}`,
  );
}

export function forgetGiftKey(
  shared: ListedStorage | null,
  key: string,
  tab: StorageLike | null = null,
): Promise<void> {
  return pageGifts.forget(shared, key, tab);
}

export function safeStorage(kind: "local" | "session"): ListedStorage | null {
  try {
    return kind === "local" ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}
