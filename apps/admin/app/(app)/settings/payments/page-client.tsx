"use client";

import {
  missionaryStatementOf,
  paymentAccountsAnswerSchema,
  paymentOnboardingReceiptSchema,
  paymentTaxIdAnswerSchema,
  savedMissionaryStatement,
} from "@asym/api/admin/payment-accounts/answer";
import type {
  PaymentAccountsAnswer,
  PaymentBindingStatus,
  PaymentLegalEntity,
} from "@asym/api/admin/payment-accounts/answer";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { loadDocument } from "@asym/database/document-reload";
import { useDocumentScope } from "@asym/database/document-scope";
import { ownApiFetch } from "@asym/database/own-api";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  ExternalLink,
  Loader2,
  RefreshCw,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ReactNode, SubmitEvent } from "react";
import { toast } from "sonner";

import { isObjectValue, runDetached } from "../../_lib/route-guards";

import { CardFeeForm } from "./card-fee-form";
import type { CardFeeDraft } from "./card-fee-form";
import { LastCompared } from "./last-compared";
import { MissionaryStatementForm } from "./missionary-statement-form";
import type { StatementDraft } from "./missionary-statement-form";
import { TaxTimeZoneForm } from "./tax-time-zone-form";

import {
  isUnknownOutcome,
  readRouteAnswer,
  RefusedWriteError,
  UNKNOWN_CHANGE,
  UnknownOutcomeError,
  unreadAnswer,
  writeRoute,
} from "@/features/mission-control/route-answer";
import {
  NOT_CONFIRMED,
  UnconfirmedWriteAlert,
} from "@/features/mission-control/unconfirmed-write-alert";
import { useRereadAfterUnknown } from "@/features/mission-control/use-reread-after-unknown";

type BindingStatus = PaymentBindingStatus;

type LegalEntityPaymentAccount = PaymentLegalEntity;

type PaymentAccountsResponse = PaymentAccountsAnswer;

const ACCOUNTS_KEY = ["admin", "payment-accounts"] as const;
const UNREAD_ACCOUNTS = unreadAnswer("Payment accounts");

const UNKNOWN_ONBOARDING =
  "Stripe onboarding may have started, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

type HeldAct = "onboarding" | "taxId" | "taxTimeZone" | "missionaryStatement";

const CARD_FEE_HELD = "cardFee";

type TaxIdError = {
  field: "taxId" | "reason" | "form";
  message: string;
};

const heldKey = (act: HeldAct, entityId: string) => `${act}:${entityId}`;

function without<T>(record: Record<string, T>, ids: Iterable<string>) {
  const excluded = new Set(ids);

  return Object.fromEntries(
    Object.entries(record).filter(([key]) => !excluded.has(key)),
  );
}

function toggled(set: ReadonlySet<string>, id: string, on: boolean) {
  const next = new Set(set);

  if (on) {
    next.add(id);
  } else {
    next.delete(id);
  }

  return next;
}

function failureText(cause: unknown, fallback: string): string {
  return cause instanceof Error ? cause.message : fallback;
}

function validTaxIdReason(reason: string): boolean {
  const length = reason.trim().length;

  return length >= 3 && length <= 500;
}

const STATUS_LABELS: Record<BindingStatus, string> = {
  pending: "Onboarding pending",
  active: "Active",
  restricted: "Restricted",
  disconnected: "Disconnected",
};

function subscribeLocationSearch(onStoreChange: () => void): () => void {
  window.addEventListener("popstate", onStoreChange);

  return () => window.removeEventListener("popstate", onStoreChange);
}

function getOnboardingNoticeSnapshot(): "return" | "refresh" | null {
  const state = new URLSearchParams(window.location.search).get("onboarding");

  return state === "return" || state === "refresh" ? state : null;
}

function getServerOnboardingNoticeSnapshot(): "return" | "refresh" | null {
  return null;
}

type FetchPaymentAccountsResult =
  | { ok: true; data: PaymentAccountsResponse }
  | { ok: false; error: string; noAccess: boolean; transient: boolean };

type AccountsState =
  | { status: "loading"; data: null }
  | { status: "no-access"; data: null }
  | { status: "ready" | "refreshing"; data: PaymentAccountsResponse }
  | { status: "error"; data: PaymentAccountsResponse | null; error: string };

interface TaxIdEntry {
  value: string;
  status: "draft" | "submitted" | "saved";
}

function lostAccountAccess(
  response: Response | undefined,
  refusal: RefusedWriteError | undefined,
) {
  if (response?.status !== 403) {
    return response?.status === 401;
  }

  if (response.headers.get("x-asym-fresh-proof") === "required") {
    return false;
  }

  const payload = refusal?.payload;

  return !(
    isObjectValue(payload) &&
    "code" in payload &&
    payload.code === "FRESH_PROOF_REQUIRED"
  );
}

async function fetchPaymentAccounts(): Promise<FetchPaymentAccountsResult> {
  let response: Response;

  try {
    response = await ownApiFetch("/api/admin/payment-accounts", {
      method: "GET",
      headers: { "Content-Type": "application/json" },
    });
  } catch (error) {
    return {
      ok: false,
      error: UNREAD_ACCOUNTS,
      noAccess: false,
      transient: error instanceof TypeError,
    };
  }

  try {
    const data = await readRouteAnswer(response, paymentAccountsAnswerSchema, {
      refused: "Unable to load payment accounts.",
      unread: UNREAD_ACCOUNTS,
    });

    return { ok: true, data };
  } catch (error) {
    return {
      ok: false,
      error: failureText(error, UNREAD_ACCOUNTS),
      noAccess: response.status === 403,
      transient:
        response.status >= 500 || [408, 425, 429].includes(response.status),
    };
  }
}

function statusBadgeVariant(
  status: BindingStatus | null,
): "default" | "secondary" | "destructive" | "outline" {
  if (status === "active") {
    return "default";
  }

  if (status === "restricted" || status === "disconnected") {
    return "destructive";
  }

  if (status === "pending") {
    return "secondary";
  }

  return "outline";
}

function unconfirmedIntent(
  entity: LegalEntityPaymentAccount,
): LegalEntityPaymentAccount["openIntent"] {
  const current = entity.currentBinding;

  return !current || current.status === "disconnected"
    ? entity.openIntent
    : null;
}

type OnboardingContinuation = LegalEntityPaymentAccount[
  | "currentBinding"
  | "openIntent"];

function onboardingContinuation(
  entity: LegalEntityPaymentAccount,
): OnboardingContinuation {
  const binding = entity.currentBinding;

  return binding?.status === "pending" || binding?.status === "restricted"
    ? binding
    : unconfirmedIntent(entity);
}

function onboardingTarget(
  entityId: string,
  continuation: OnboardingContinuation,
) {
  if (!continuation) {
    return { legal_entity_id: entityId };
  }

  const reference = { id: continuation.id, legal_entity_id: entityId };

  if (!("provider_account_ref" in continuation)) {
    return { open_intent: reference };
  }

  return continuation.status === "pending"
    ? { pending_binding: reference }
    : { restricted_binding: reference };
}

function bindingBadgeVariant(
  current: LegalEntityPaymentAccount["currentBinding"],
  intent: LegalEntityPaymentAccount["openIntent"],
): "default" | "secondary" | "destructive" | "outline" {
  return intent ? "secondary" : statusBadgeVariant(current?.status ?? null);
}

function onboardingActionLabel(
  current: LegalEntityPaymentAccount["currentBinding"],
  intent: LegalEntityPaymentAccount["openIntent"],
): string {
  if (intent || current?.status === "pending") {
    return "Continue Stripe onboarding";
  }

  if (current?.status === "restricted") {
    return "Resolve Stripe requirements";
  }

  if (current?.status === "disconnected") {
    return `Reconnect Stripe (v${current.version + 1})`;
  }

  return "Start Stripe onboarding";
}

function bindingBadgeLabel(
  onboardingHeld: boolean,
  current: LegalEntityPaymentAccount["currentBinding"],
  intent: LegalEntityPaymentAccount["openIntent"],
): string {
  if (onboardingHeld) {
    return NOT_CONFIRMED;
  }

  if (intent) {
    return `Onboarding started (v${intent.version})`;
  }

  if (current) {
    return `${STATUS_LABELS[current.status]} (v${current.version})`;
  }

  return "Not connected";
}

type ZoneDraft = { zone: string };

function PaymentAccountsNoAccess() {
  return (
    <Alert role="note">
      <AlertTitle>No access to payment accounts</AlertTitle>
      <AlertDescription>
        <p>
          Your active assignment can&apos;t manage your organization&apos;s
          payment accounts. Ask an administrator of this organization.
        </p>
        <div className="pt-2">
          <ButtonLink variant="outline" render={<Link href="/" />}>
            Go to home
          </ButtonLink>
        </div>
      </AlertDescription>
    </Alert>
  );
}

export default function PaymentAccountsPage() {
  const [accounts, setAccounts] = useState<AccountsState>({
    status: "loading",
    data: null,
  });

  const [readAt, setReadAt] = useState(0);

  const readOnly = accounts.status !== "ready";
  const [reasons, setReasons] = useState<Record<string, string>>({});

  const [missingOnboardingReasons, setMissingOnboardingReasons] = useState<
    ReadonlySet<string>
  >(() => new Set());

  const [submittingIds, setSubmittingIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const [taxIds, setTaxIds] = useState<Record<string, TaxIdEntry>>({});
  const [taxIdReasons, setTaxIdReasons] = useState<Record<string, string>>({});

  const [taxIdErrors, setTaxIdErrors] = useState<Record<string, TaxIdError>>(
    {},
  );

  const [taxTimeZones, setTaxTimeZones] = useState<Record<string, ZoneDraft>>(
    {},
  );

  const [statements, setStatements] = useState<Record<string, StatementDraft>>(
    {},
  );

  const [cardFeeDraft, setCardFeeDraft] = useState<CardFeeDraft | null>(null);

  const [savingTaxIds, setSavingTaxIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const [savingZones, setSavingZones] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const readSeq = useRef(0);
  const visible = useRef(false);
  const lastSuccessfulRead = useRef(0);
  const accessVersion = useRef(0);
  const scope = useDocumentScope();
  const tenantId = useRef(scope?.tenantId);
  const unconfirmedTaxTimeZones = useRef<Record<string, ZoneDraft>>({});
  const unconfirmedCardFee = useRef<CardFeeDraft | null>(null);

  const onboardingNotice = useSyncExternalStore(
    subscribeLocationSearch,
    getOnboardingNoticeSnapshot,
    getServerOnboardingNoticeSnapshot,
  );

  const withdrawAccounts = useCallback((error: string, noAccess = false) => {
    accessVersion.current += 1;
    readSeq.current += 1;
    setAccounts(
      noAccess
        ? { status: "no-access", data: null }
        : { status: "error", data: null, error },
    );
    setReasons({});
    setTaxIds({});
    setTaxIdReasons({});
    setTaxIdErrors({});
    setTaxTimeZones({});
    unconfirmedTaxTimeZones.current = {};
    setStatements({});
    setCardFeeDraft(null);
    unconfirmedCardFee.current = null;
  }, []);

  const writeAccount: typeof writeRoute = async (send, ...options) => {
    let response: Response | undefined;

    try {
      return await writeRoute(
        async () => {
          response = await send();

          return response;
        },
        ...options,
      );
    } catch (error) {
      const refusal = error instanceof RefusedWriteError ? error : undefined;

      if (lostAccountAccess(response, refusal)) {
        withdrawAccounts(refusal?.message ?? UNREAD_ACCOUNTS);
      }

      throw error;
    }
  };

  const applyAccountsResult = useCallback(
    (seq: number, result: FetchPaymentAccountsResult) => {
      if (!result.ok && !result.transient && seq > lastSuccessfulRead.current) {
        withdrawAccounts(
          result.error,
          result.noAccess && lastSuccessfulRead.current === 0,
        );

        return false;
      }

      if (!visible.current || seq !== readSeq.current) {
        return false;
      }

      if (!result.ok) {
        setAccounts(({ data }) => ({
          status: "error",
          error: result.error,
          data: data?.legalEntities.length === 0 ? null : data,
        }));

        return false;
      }

      if (
        tenantId.current !== undefined &&
        result.data.tenantId !== tenantId.current
      ) {
        withdrawAccounts(UNREAD_ACCOUNTS);

        return false;
      }

      lastSuccessfulRead.current = seq;
      tenantId.current = result.data.tenantId;
      setTaxIds((prev) =>
        Object.fromEntries(
          Object.entries(prev).filter(([, entry]) => entry.status !== "saved"),
        ),
      );
      setAccounts({ status: "ready", data: result.data });
      setReadAt(Date.now());

      return true;
    },
    [withdrawAccounts],
  );

  const readAccounts = async () => {
    const seq = ++readSeq.current;
    const result = await fetchPaymentAccounts();

    return {
      applied: applyAccountsResult(seq, result),
      data: result.ok ? result.data : undefined,
    };
  };

  const dropZoneDrafts = (
    entityIds: string[],
    sent: Readonly<Record<string, ZoneDraft>>,
  ) => {
    setTaxTimeZones((prev) =>
      without(
        prev,
        entityIds.filter((id) => prev[id] === sent[id]),
      ),
    );
  };

  const dropStatementDrafts = (
    entityIds: string[],
    sent: Readonly<Record<string, StatementDraft>>,
  ) => {
    setStatements((prev) =>
      without(
        prev,
        entityIds.filter((id) => prev[id] === sent[id]),
      ),
    );
  };

  const showSavedBesideDrafts = (
    entityIds: string[],
    read: PaymentAccountsAnswer | undefined,
  ) => {
    for (const entity of read?.legalEntities ?? []) {
      const saved = savedMissionaryStatement(entity);

      if (saved && entityIds.includes(entity.id)) {
        setStatements((prev) => {
          const draft = prev[entity.id];

          if (!draft) {
            return prev;
          }

          return missionaryStatementOf(draft.text) === (saved.text ?? "")
            ? without(prev, [entity.id])
            : { ...prev, [entity.id]: { ...draft, besideSaved: true } };
        });
      }
    }
  };

  const dropCardFeeDraft = (sent: CardFeeDraft | null) => {
    setCardFeeDraft((prev) => (prev === sent ? null : prev));
  };

  const reread = useRereadAfterUnknown(
    ACCOUNTS_KEY,
    {
      refetch: () =>
        readAccounts().then(({ applied, data }) => ({
          isSuccess: applied,
          data,
        })),
    },
    (things, read) => {
      const released = things
        .filter((thing) => thing.startsWith("taxId:"))
        .map((thing) => thing.slice("taxId:".length));

      setTaxIds((prev) =>
        without(
          prev,
          released.filter((id) => prev[id]?.status === "submitted"),
        ),
      );
      setTaxIdErrors((prev) => without(prev, released));

      const releasedZones = things
        .filter((thing) => thing.startsWith("taxTimeZone:"))
        .map((thing) => thing.slice("taxTimeZone:".length));

      const sentZones = { ...unconfirmedTaxTimeZones.current };
      unconfirmedTaxTimeZones.current = without(sentZones, releasedZones);
      dropZoneDrafts(releasedZones, sentZones);

      showSavedBesideDrafts(
        things
          .filter((thing) => thing.startsWith("missionaryStatement:"))
          .map((thing) => thing.slice("missionaryStatement:".length)),
        read,
      );

      if (things.includes(CARD_FEE_HELD)) {
        const sentCardFee = unconfirmedCardFee.current;
        unconfirmedCardFee.current = null;
        dropCardFeeDraft(sentCardFee);
      }
    },
  );

  const isHeld = (act: HeldAct, entityId: string) =>
    reread.held(heldKey(act, entityId));

  const beginMountRead = useEffectEvent(() => {
    const ticket = reread.readStarted();

    return (isSuccess: boolean) => reread.readApplied(ticket, { isSuccess });
  });

  useEffect(() => {
    visible.current = true;
    const seq = ++readSeq.current;
    const applied = beginMountRead();

    const load = async () => {
      const result = await fetchPaymentAccounts();

      if (visible.current) {
        applied(applyAccountsResult(seq, result));
      }
    };

    runDetached(load());

    return () => {
      visible.current = false;
      accessVersion.current += 1;
      setAccounts((current) =>
        current.status === "ready"
          ? { ...current, status: "refreshing" }
          : current,
      );
    };
  }, [applyAccountsResult]);

  const handleRefresh = () => {
    setAccounts(({ data }) =>
      data ? { status: "refreshing", data } : { status: "loading", data: null },
    );
    setTaxIdErrors({});
    setMissingOnboardingReasons(new Set());
    setTaxTimeZones({});
    setStatements({});
    setCardFeeDraft(null);
    reread.readAgain();
  };

  const handleStartOnboarding = async (entity: LegalEntityPaymentAccount) => {
    if (
      readOnly ||
      submittingIds.has(entity.id) ||
      isHeld("onboarding", entity.id)
    ) {
      return;
    }

    const reason = (reasons[entity.id] ?? "").trim();

    const continuation = onboardingContinuation(entity);
    const target = onboardingTarget(entity.id, continuation);

    if (!reason) {
      setMissingOnboardingReasons((prev) => toggled(prev, entity.id, true));

      return;
    }

    const access = accessVersion.current;
    setSubmittingIds((prev) => toggled(prev, entity.id, true));

    try {
      const answer = await writeAccount(
        () =>
          ownApiFetch("/api/admin/payment-accounts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...target, reason }),
          }),
        paymentOnboardingReceiptSchema(entity.id, continuation),
        { refused: "Request failed.", unknown: UNKNOWN_ONBOARDING },
      );

      if (access === accessVersion.current) {
        loadDocument(answer.onboardingUrl);
      }
    } catch (error) {
      if (isUnknownOutcome(error)) {
        toast.error("Stripe onboarding may have started", {
          description: error.message,
        });
        reread.afterWriteError(error, heldKey("onboarding", entity.id));

        return;
      }

      toast.error("Unable to start Stripe onboarding", {
        description: failureText(error, "Request failed."),
      });
    } finally {
      setSubmittingIds((prev) => toggled(prev, entity.id, false));
    }
  };

  const handleSaveTaxId = async (
    event: SubmitEvent<HTMLFormElement>,
    entity: LegalEntityPaymentAccount,
  ) => {
    event.preventDefault();

    if (readOnly || savingTaxIds.has(entity.id) || isHeld("taxId", entity.id)) {
      return;
    }

    const taxId = (taxIds[entity.id]?.value ?? entity.tax_id ?? "").trim();
    const reason = (taxIdReasons[entity.id] ?? "").trim();

    if (!taxId) {
      setTaxIdErrors((prev) => ({
        ...prev,
        [entity.id]: {
          field: "taxId",
          message: "Enter a tax ID before saving.",
        },
      }));

      return;
    }

    if (!validTaxIdReason(reason)) {
      setTaxIdErrors((prev) => ({
        ...prev,
        [entity.id]: {
          field: "reason",
          message: "Enter a tax ID audit reason of 3 to 500 characters.",
        },
      }));

      return;
    }

    const access = accessVersion.current;

    const recordResult = (status: "saved" | "submitted" | null) => {
      setTaxIds((prev) => {
        if (prev[entity.id]?.value.trim() !== taxId) {
          return prev;
        }

        return status
          ? { ...prev, [entity.id]: { value: taxId, status } }
          : without(prev, [entity.id]);
      });
    };

    setTaxIdErrors((prev) => without(prev, [entity.id]));
    setSavingTaxIds((prev) => toggled(prev, entity.id, true));

    try {
      const receipt = await writeAccount(
        () =>
          ownApiFetch("/api/admin/payment-accounts/tax-id", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              legalEntityId: entity.id,
              taxId,
              reason,
            }),
          }),
        paymentTaxIdAnswerSchema,
        { refused: "Request failed." },
      );

      if (receipt.result.legal_entity_id !== entity.id) {
        throw new UnknownOutcomeError(UNKNOWN_CHANGE);
      }

      recordResult(access === accessVersion.current ? "saved" : null);
      setTaxIdReasons((prev) =>
        prev[entity.id]?.trim() === reason ? without(prev, [entity.id]) : prev,
      );

      if (access !== accessVersion.current) {
        return;
      }

      toast.success("Tax ID saved", {
        description: `Updated receipt tax ID for ${entity.legal_name}.`,
      });

      runDetached(readAccounts());
    } catch (error) {
      const message = failureText(error, "Request failed.");

      if (isUnknownOutcome(error)) {
        toast.error("Tax ID may have been saved", {
          description: message,
        });
        recordResult("submitted");
        reread.afterWriteError(error, heldKey("taxId", entity.id));

        return;
      }

      if (access === accessVersion.current) {
        setTaxIdErrors((prev) => ({
          ...prev,
          [entity.id]: { field: "form", message },
        }));
      }

      toast.error("Unable to save tax ID", {
        description: message,
      });
    } finally {
      setSavingTaxIds((prev) => toggled(prev, entity.id, false));
    }
  };

  let contentSection: ReactNode;

  if (accounts.status === "loading") {
    contentSection = (
      <div className="flex flex-col gap-4" role="status">
        <span className="sr-only">Loading payment accounts…</span>
        <Skeleton className="h-44 rounded-xl" />
      </div>
    );
  } else if (accounts.status === "no-access") {
    contentSection = <PaymentAccountsNoAccess />;
  } else if (accounts.data === null) {
    contentSection = (
      <Alert variant="destructive">
        <AlertTriangle aria-hidden="true" className="size-4" />
        <AlertTitle>Unable to load payment accounts</AlertTitle>
        <AlertDescription>
          <p>{accounts.error}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleRefresh}
          >
            <RefreshCw aria-hidden="true" className="size-3.5" />
            Refresh
          </Button>
        </AlertDescription>
      </Alert>
    );
  } else {
    const {
      cardFee,
      configured,
      livemode,
      legalEntities: entities,
    } = accounts.data;

    contentSection = (
      <>
        {accounts.status === "refreshing" ? (
          <p role="status" className="text-sm text-muted-foreground">
            Refreshing payment accounts… Showing the last loaded details.
          </p>
        ) : null}
        {accounts.status === "error" ? (
          <Alert variant="destructive">
            <AlertTriangle aria-hidden="true" className="size-4" />
            <AlertTitle>Unable to refresh payment accounts</AlertTitle>
            <AlertDescription>
              <p>{accounts.error}</p>
              <p>
                Showing the last loaded details. Refresh before making changes.
              </p>
            </AlertDescription>
          </Alert>
        ) : null}
        {configured ? null : (
          <Alert>
            <AlertTriangle aria-hidden="true" className="size-4" />
            <AlertTitle>Stripe Connect not configured</AlertTitle>
            <AlertDescription>
              Set STRIPE_SECRET_KEY in this environment to start onboarding a
              connected Stripe account.
            </AlertDescription>
          </Alert>
        )}

        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <CreditCard aria-hidden="true" className="size-4" />
            <span>Stripe</span>
            <Badge variant="outline">
              {livemode ? "Live mode" : "Test mode"}
            </Badge>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={accounts.status === "refreshing"}
            focusableWhenDisabled
            onClick={handleRefresh}
          >
            <RefreshCw aria-hidden="true" className="size-3.5" />
            Refresh
          </Button>
        </div>

        <p className="text-sm text-muted-foreground">
          Gifts are direct charges on each connected Stripe account. That
          account’s fraud prevention settings in Stripe Radar determine which
          payments are screened or blocked.
        </p>

        <CardFeeForm
          setting={cardFee}
          draft={readOnly ? null : cardFeeDraft}
          readOnly={readOnly}
          write={writeAccount}
          held={reread.held(CARD_FEE_HELD)}
          onDraftChange={setCardFeeDraft}
          onStoredChange={async (sent) => {
            const { applied } = await readAccounts();

            if (applied) {
              dropCardFeeDraft(sent);
            }
          }}
          onUnknown={(error) => {
            unconfirmedCardFee.current = cardFeeDraft;
            reread.afterWriteError(error, CARD_FEE_HELD);
          }}
        />

        {entities.length === 0 ? (
          <Card>
            <CardHeader>
              <CardTitle>No legal entities found</CardTitle>
              <CardDescription>
                Add a legal entity before connecting a Stripe payment account.
              </CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <div className="flex flex-col gap-4">
            {entities.map((entity) => {
              const current = entity.currentBinding;
              const intent = unconfirmedIntent(entity);

              const canStartOnboarding =
                configured && current?.status !== "active";

              const actionLabel = onboardingActionLabel(current, intent);
              const inputId = `onboard-reason-${entity.id}`;
              const continuation = onboardingContinuation(entity);
              const statement = savedMissionaryStatement(entity);
              const onboardingErrorId = `${inputId}-error`;
              const missingReason = missingOnboardingReasons.has(entity.id);
              const taxIdInputId = `tax-id-${entity.id}`;
              const taxIdDescriptionId = `tax-id-desc-${entity.id}`;
              const taxIdReasonInputId = `tax-id-reason-${entity.id}`;
              const taxIdErrorId = `tax-id-error-${entity.id}`;
              const taxIdError = taxIdErrors[entity.id] ?? null;
              const invalidTaxId = taxIdError?.field === "taxId";
              const invalidTaxReason = taxIdError?.field === "reason";
              const savingTaxId = savingTaxIds.has(entity.id);
              const submitting = submittingIds.has(entity.id);
              const taxIdHeld = isHeld("taxId", entity.id);
              const entry = taxIds[entity.id];
              const stored = entity.tax_id ?? "";
              const taxIdValue = readOnly ? stored : (entry?.value ?? stored);
              const onboardingHeld = isHeld("onboarding", entity.id);

              let bindingDetails: ReactNode = null;

              if (onboardingHeld) {
                bindingDetails = (
                  <p className="text-sm text-muted-foreground">
                    Whether Stripe onboarding started for this legal entity is
                    not confirmed until what is stored has been read.
                  </p>
                );
              } else if (current) {
                bindingDetails = (
                  <>
                    <dl className="grid gap-2 text-sm sm:grid-cols-3">
                      <div>
                        <dt className="text-muted-foreground">
                          Connected account
                        </dt>
                        <dd className="font-mono text-xs">
                          {current.provider_account_ref}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">
                          Connection version
                        </dt>
                        <dd>v{current.version}</dd>
                      </div>
                      <div>
                        <dt className="text-muted-foreground">Status</dt>
                        <dd>{STATUS_LABELS[current.status]}</dd>
                      </div>
                    </dl>
                    <LastCompared binding={current} readAt={readAt} />
                  </>
                );
              }

              return (
                <Card key={entity.id}>
                  <CardHeader>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <CardTitle>{entity.legal_name}</CardTitle>
                        <CardDescription>
                          {entity.country_code} ·{" "}
                          {entity.currency.toUpperCase()}
                        </CardDescription>
                      </div>
                      <Badge
                        variant={
                          onboardingHeld
                            ? "outline"
                            : bindingBadgeVariant(current, intent)
                        }
                      >
                        {bindingBadgeLabel(onboardingHeld, current, intent)}
                      </Badge>
                    </div>
                  </CardHeader>

                  <CardContent className="flex flex-col gap-4">
                    {bindingDetails}

                    {intent && !onboardingHeld ? (
                      <p className="text-sm text-muted-foreground">
                        Stripe has not yet confirmed the connected account for
                        onboarding version {intent.version}, started{" "}
                        {new Date(intent.created_at).toLocaleDateString()}.
                      </p>
                    ) : null}

                    <form
                      onSubmit={(event) =>
                        runDetached(handleSaveTaxId(event, entity))
                      }
                      className="flex flex-col gap-3 border-t border-border pt-4"
                    >
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field data-invalid={invalidTaxId || undefined}>
                          <FieldLabel htmlFor={taxIdInputId}>Tax ID</FieldLabel>
                          <Input
                            id={taxIdInputId}
                            value={taxIdValue}
                            maxLength={64}
                            aria-required="true"
                            aria-invalid={invalidTaxId || undefined}
                            aria-describedby={
                              invalidTaxId
                                ? `${taxIdDescriptionId} ${taxIdErrorId}`
                                : taxIdDescriptionId
                            }
                            onChange={(event) => {
                              const nextValue = event.target.value;
                              setTaxIds((prev) => ({
                                ...prev,
                                [entity.id]: {
                                  value: nextValue,
                                  status: "draft",
                                },
                              }));

                              if (invalidTaxId && nextValue.trim()) {
                                setTaxIdErrors((prev) =>
                                  without(prev, [entity.id]),
                                );
                              }
                            }}
                            placeholder={
                              readOnly ? "None recorded" : "e.g. 12-3456789"
                            }
                            disabled={readOnly || savingTaxId}
                          />
                          <FieldDescription id={taxIdDescriptionId}>
                            {readOnly && entry && entry.value !== stored
                              ? `Your ${entry.status} tax ID is ${entry.value.trim() || "blank"}.`
                              : "Printed on donor tax receipts for eligible US entities."}
                          </FieldDescription>
                          {invalidTaxId ? (
                            <FieldError id={taxIdErrorId}>
                              {taxIdError.message}
                            </FieldError>
                          ) : null}
                        </Field>
                        <Field data-invalid={invalidTaxReason || undefined}>
                          <FieldLabel htmlFor={taxIdReasonInputId}>
                            Tax ID audit reason
                          </FieldLabel>
                          <Input
                            id={taxIdReasonInputId}
                            value={taxIdReasons[entity.id] ?? ""}
                            maxLength={500}
                            aria-required="true"
                            aria-invalid={invalidTaxReason || undefined}
                            aria-describedby={
                              invalidTaxReason ? taxIdErrorId : undefined
                            }
                            onChange={(event) => {
                              const nextValue = event.target.value;
                              setTaxIdReasons((prev) => ({
                                ...prev,
                                [entity.id]: nextValue,
                              }));

                              if (
                                invalidTaxReason &&
                                validTaxIdReason(nextValue)
                              ) {
                                setTaxIdErrors((prev) =>
                                  without(prev, [entity.id]),
                                );
                              }
                            }}
                            placeholder="e.g. Recorded IRS EIN for donation receipts"
                            disabled={readOnly || savingTaxId}
                          />
                          {invalidTaxReason ? (
                            <FieldError id={taxIdErrorId}>
                              {taxIdError.message}
                            </FieldError>
                          ) : null}
                        </Field>
                      </div>

                      {taxIdError?.field === "form" ? (
                        <FieldError>{taxIdError.message}</FieldError>
                      ) : null}

                      <div>
                        <Button
                          type="submit"
                          variant="outline"
                          size="sm"
                          disabled={readOnly || savingTaxId || taxIdHeld}
                        >
                          {savingTaxId ? (
                            <Loader2
                              aria-hidden="true"
                              className="size-4 animate-spin"
                            />
                          ) : null}
                          Save tax ID
                        </Button>
                      </div>
                    </form>

                    <TaxTimeZoneForm
                      entity={entity}
                      draft={
                        readOnly
                          ? null
                          : (taxTimeZones[entity.id]?.zone ?? null)
                      }
                      readOnly={readOnly}
                      write={writeAccount}
                      held={isHeld("taxTimeZone", entity.id)}
                      saving={savingZones.has(entity.id)}
                      onSavingChange={(saving) =>
                        setSavingZones((prev) =>
                          toggled(prev, entity.id, saving),
                        )
                      }
                      onDraftChange={(zone) =>
                        setTaxTimeZones((prev) => ({
                          ...prev,
                          [entity.id]: { zone },
                        }))
                      }
                      onSaved={() => {
                        const refreshAfterSave = async () => {
                          const { applied } = await readAccounts();

                          if (applied) {
                            dropZoneDrafts([entity.id], taxTimeZones);
                          }
                        };

                        runDetached(refreshAfterSave());
                      }}
                      onUnknown={(error) => {
                        const draft = taxTimeZones[entity.id];

                        if (draft) {
                          unconfirmedTaxTimeZones.current[entity.id] = draft;
                        }

                        reread.afterWriteError(
                          error,
                          heldKey("taxTimeZone", entity.id),
                        );
                      }}
                    />

                    {statement ? (
                      <MissionaryStatementForm
                        legalEntityId={entity.id}
                        organization={entity.legal_name}
                        saved={statement}
                        draft={
                          readOnly ? null : (statements[entity.id] ?? null)
                        }
                        readOnly={readOnly}
                        write={writeAccount}
                        held={isHeld("missionaryStatement", entity.id)}
                        onDraftChange={(draft) =>
                          setStatements((prev) =>
                            draft
                              ? { ...prev, [entity.id]: draft }
                              : without(prev, [entity.id]),
                          )
                        }
                        onSaved={async () => {
                          const { applied } = await readAccounts();

                          if (applied) {
                            dropStatementDrafts([entity.id], statements);
                          }
                        }}
                        onTaken={async () => {
                          const { applied, data } = await readAccounts();

                          if (applied) {
                            showSavedBesideDrafts([entity.id], data);
                          }
                        }}
                        onUnknown={(error) => {
                          reread.afterWriteError(
                            error,
                            heldKey("missionaryStatement", entity.id),
                          );
                        }}
                      />
                    ) : null}

                    {canStartOnboarding ? (
                      <Field data-invalid={missingReason || undefined}>
                        <FieldLabel htmlFor={inputId}>
                          {continuation
                            ? "Reason for requesting a Stripe link"
                            : "Stripe onboarding audit reason"}
                        </FieldLabel>
                        <Input
                          id={inputId}
                          value={reasons[entity.id] ?? ""}
                          maxLength={500}
                          aria-required="true"
                          aria-invalid={missingReason || undefined}
                          aria-describedby={
                            [
                              continuation ? `${inputId}-description` : null,
                              missingReason ? onboardingErrorId : null,
                            ]
                              .filter(Boolean)
                              .join(" ") || undefined
                          }
                          onChange={(event) => {
                            const nextValue = event.target.value;
                            setReasons((prev) => ({
                              ...prev,
                              [entity.id]: nextValue,
                            }));

                            if (missingReason && nextValue.trim()) {
                              setMissingOnboardingReasons((prev) =>
                                toggled(prev, entity.id, false),
                              );
                            }
                          }}
                          placeholder={
                            continuation
                              ? "e.g. Update verification details"
                              : "e.g. Initial Stripe Connect onboarding for US entity"
                          }
                          disabled={readOnly || submitting}
                        />
                        {continuation ? (
                          <FieldDescription id={`${inputId}-description`}>
                            Only the original onboarding reason is saved in the
                            audit log.
                          </FieldDescription>
                        ) : null}
                        {missingReason ? (
                          <FieldError id={onboardingErrorId}>
                            {continuation
                              ? "Enter a reason to request a Stripe link."
                              : "Enter a reason for Stripe onboarding."}
                          </FieldError>
                        ) : null}
                      </Field>
                    ) : null}
                  </CardContent>

                  {canStartOnboarding ? (
                    <CardFooter>
                      <Button
                        type="button"
                        disabled={readOnly || submitting || onboardingHeld}
                        onClick={() =>
                          runDetached(handleStartOnboarding(entity))
                        }
                      >
                        {submitting ? (
                          <Loader2
                            aria-hidden="true"
                            className="size-4 animate-spin"
                          />
                        ) : (
                          <ExternalLink aria-hidden="true" className="size-4" />
                        )}
                        {actionLabel}
                      </Button>
                    </CardFooter>
                  ) : null}
                </Card>
              );
            })}
          </div>
        )}
      </>
    );
  }

  return (
    <PageShell
      title="Payment accounts"
      description="Connect a Stripe account and set the tax ID for each legal entity."
      density="compact"
    >
      <div className="flex flex-col gap-6">
        <UnconfirmedWriteAlert
          title="Payment account change not confirmed"
          write={reread.write}
          readFailed={reread.readFailed}
        />

        {onboardingNotice === "return" ? (
          <Alert>
            <CheckCircle2 aria-hidden="true" className="size-4" />
            <AlertTitle>Returned from Stripe onboarding</AlertTitle>
            <AlertDescription>
              Stripe notifies Mission Control when account verification changes
              the connection status.
            </AlertDescription>
          </Alert>
        ) : null}

        {onboardingNotice === "refresh" && accounts.status !== "no-access" ? (
          <Alert>
            <RefreshCw aria-hidden="true" className="size-4" />
            <AlertTitle>Onboarding link expired</AlertTitle>
            <AlertDescription>
              The expired link does not identify an account here. Check the
              legal entity and version first. Choose Continue Stripe onboarding
              or Resolve Stripe requirements only for the account you intend to
              update. Starting a new version creates a separate Stripe account.
            </AlertDescription>
          </Alert>
        ) : null}

        {contentSection}
      </div>
    </PageShell>
  );
}
