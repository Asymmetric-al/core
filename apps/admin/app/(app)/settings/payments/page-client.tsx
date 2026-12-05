"use client";

import {
  paymentAccountsAnswerSchema,
  paymentOnboardingAnswerSchema,
  paymentTaxIdAnswerSchema,
  type PaymentAccountsAnswer,
  type PaymentBindingStatus,
  type PaymentLegalEntity,
} from "@asym/api/admin/payment-accounts/answer";
import { loadDocument } from "@asym/database/document-reload";
import { ownApiFetch } from "@asym/database/own-api";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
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
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { toast } from "sonner";

import {
  isUnknownOutcome,
  readRoute,
  UNKNOWN_CHANGE,
  UnknownOutcomeError,
  unreadAnswer,
  writeRoute,
} from "@/features/mission-control/route-answer";

type BindingStatus = PaymentBindingStatus;
type LegalEntityPaymentAccount = PaymentLegalEntity;
type PaymentAccountsResponse = PaymentAccountsAnswer;

const UNREAD_ACCOUNTS = unreadAnswer("Payment accounts");
const UNKNOWN_ONBOARDING =
  "Stripe onboarding may have started, but its answer couldn’t be read. What is stored is being read again: check it before you try again.";

type HeldAct = "onboarding" | "taxId";

const heldKey = (act: HeldAct, entityId: string) => `${act}:${entityId}`;

type TaxIdInputs =
  { reset: "all" } | { reset: "none" } | { reset: "entity"; entityId: string };

function failureText(caught: unknown, fallback: string): string {
  return caught instanceof Error ? caught.message : fallback;
}

const STATUS_LABELS: Record<BindingStatus, string> = {
  pending: "Onboarding pending",
  active: "Active",
  restricted: "Restricted",
  disconnected: "Disconnected",
};

function subscribeLocationSearch(callback: () => void): () => void {
  window.addEventListener("popstate", callback);
  return () => window.removeEventListener("popstate", callback);
}

function getOnboardingNoticeSnapshot(): "return" | "refresh" | null {
  const state = new URLSearchParams(window.location.search).get("onboarding");
  return state === "return" || state === "refresh" ? state : null;
}

function getServerOnboardingNoticeSnapshot(): "return" | "refresh" | null {
  return null;
}

type FetchPaymentAccountsResult =
  { ok: true; data: PaymentAccountsResponse } | { ok: false; error: string };

async function fetchPaymentAccounts(): Promise<FetchPaymentAccountsResult> {
  try {
    const data = await readRoute(
      () =>
        ownApiFetch("/api/admin/payment-accounts", {
          method: "GET",
          headers: { "Content-Type": "application/json" },
        }),
      paymentAccountsAnswerSchema,
      { refused: "Unable to load payment accounts.", unread: UNREAD_ACCOUNTS },
    );
    return { ok: true, data };
  } catch (caught) {
    return { ok: false, error: failureText(caught, UNREAD_ACCOUNTS) };
  }
}

function statusBadgeVariant(
  status: BindingStatus | null,
): "default" | "secondary" | "destructive" | "outline" {
  if (status === "active") return "default";
  if (status === "restricted" || status === "disconnected") {
    return "destructive";
  }
  if (status === "pending") return "secondary";
  return "outline";
}

export default function PaymentAccountsPage() {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [configured, setConfigured] = useState(false);
  const [livemode, setLivemode] = useState(false);
  const [entities, setEntities] = useState<LegalEntityPaymentAccount[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [taxIds, setTaxIds] = useState<Record<string, string>>({});
  const [taxIdReasons, setTaxIdReasons] = useState<Record<string, string>>({});
  const [taxIdErrors, setTaxIdErrors] = useState<Record<string, string>>({});
  const [savingTaxIdFor, setSavingTaxIdFor] = useState<string | null>(null);
  const [heldUntilRead, setHeldUntilRead] = useState<Record<string, number>>(
    {},
  );
  const readSeq = useRef(0);
  const appliedRead = useRef(0);
  const onboardingNotice = useSyncExternalStore(
    subscribeLocationSearch,
    getOnboardingNoticeSnapshot,
    getServerOnboardingNoticeSnapshot,
  );

  const applyAccountsResult = (
    seq: number,
    result: FetchPaymentAccountsResult,
    inputs: TaxIdInputs,
  ) => {
    if (seq < appliedRead.current) return;
    appliedRead.current = seq;
    if (!result.ok) {
      setLoadError(result.error);
      setLoading(false);
      return;
    }
    const nextEntities = result.data.legalEntities;
    const stored = Object.fromEntries(
      nextEntities.map((entity) => [entity.id, entity.tax_id ?? ""]),
    );
    setConfigured(result.data.configured);
    setLivemode(result.data.livemode);
    setEntities(nextEntities);
    if (inputs.reset === "all") {
      setTaxIds(stored);
      setTaxIdErrors({});
    } else if (inputs.reset === "entity") {
      setTaxIds((prev) => ({
        ...prev,
        [inputs.entityId]: stored[inputs.entityId] ?? "",
      }));
    }
    setHeldUntilRead((prev) =>
      Object.fromEntries(
        Object.entries(prev).filter(([, readAfter]) => readAfter > seq),
      ),
    );
    setLoadError(null);
    setLoading(false);
  };

  const readAccounts = async (inputs: TaxIdInputs) => {
    const seq = ++readSeq.current;
    applyAccountsResult(seq, await fetchPaymentAccounts(), inputs);
  };

  const rereadAfterUnknown = (
    act: HeldAct,
    entityId: string,
    inputs: TaxIdInputs,
  ) => {
    const seq = ++readSeq.current;
    setHeldUntilRead((prev) => ({ ...prev, [heldKey(act, entityId)]: seq }));
    void fetchPaymentAccounts().then((result) =>
      applyAccountsResult(seq, result, inputs),
    );
  };

  const isHeld = (act: HeldAct, entityId: string) =>
    Object.hasOwn(heldUntilRead, heldKey(act, entityId));

  useEffect(() => {
    let active = true;
    const seq = ++readSeq.current;
    void fetchPaymentAccounts().then((result) => {
      if (!active) return;
      applyAccountsResult(seq, result, { reset: "all" });
    });
    return () => {
      active = false;
    };
  }, []);

  const handleRefresh = async () => {
    setLoading(true);
    setLoadError(null);
    await readAccounts({ reset: "all" });
  };

  const handleStartOnboarding = async (entity: LegalEntityPaymentAccount) => {
    const reason = (reasons[entity.id] ?? "").trim();
    if (!reason) {
      toast.error("Reason required", {
        description:
          "Enter a brief audit reason before starting Stripe onboarding.",
      });
      return;
    }

    setSubmittingId(entity.id);
    try {
      const answer = await writeRoute(
        () =>
          ownApiFetch("/api/admin/payment-accounts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              legal_entity_id: entity.id,
              reason,
            }),
          }),
        paymentOnboardingAnswerSchema,
        { refused: "Request failed.", unknown: UNKNOWN_ONBOARDING },
      );
      loadDocument(answer.onboardingUrl);
    } catch (caught) {
      if (isUnknownOutcome(caught)) {
        toast.error("Stripe onboarding may have started", {
          description: caught.message,
        });
        rereadAfterUnknown("onboarding", entity.id, { reset: "none" });
        return;
      }
      toast.error("Unable to start Stripe onboarding", {
        description: failureText(caught, "Request failed."),
      });
    } finally {
      setSubmittingId(null);
    }
  };

  const handleSaveTaxId = async (
    event: FormEvent<HTMLFormElement>,
    entity: LegalEntityPaymentAccount,
  ) => {
    event.preventDefault();
    const taxId = (taxIds[entity.id] ?? "").trim();
    const reason = (taxIdReasons[entity.id] ?? "").trim();
    if (!taxId) {
      const message = "Enter a tax identifier before saving.";
      setTaxIdErrors((prev) => ({ ...prev, [entity.id]: message }));
      toast.error("Tax identifier required", { description: message });
      return;
    }
    if (reason.length < 3 || reason.length > 500) {
      const message = "Enter an audit reason of at least 3 characters.";
      setTaxIdErrors((prev) => ({ ...prev, [entity.id]: message }));
      toast.error("Reason required", { description: message });
      return;
    }

    setTaxIdErrors((prev) => {
      const next = { ...prev };
      delete next[entity.id];
      return next;
    });
    setSavingTaxIdFor(entity.id);
    try {
      const receipt = await writeRoute(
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
      setTaxIdReasons((prev) => ({ ...prev, [entity.id]: "" }));
      toast.success("Tax identifier saved", {
        description: `Updated receipt tax identifier for ${entity.legal_name}.`,
      });
      void readAccounts({ reset: "entity", entityId: entity.id });
    } catch (caught) {
      const message = failureText(caught, "Request failed.");
      setTaxIdErrors((prev) => ({ ...prev, [entity.id]: message }));
      if (isUnknownOutcome(caught)) {
        toast.error("Tax identifier may have been saved", {
          description: message,
        });
        rereadAfterUnknown("taxId", entity.id, {
          reset: "entity",
          entityId: entity.id,
        });
        return;
      }
      toast.error("Unable to save tax identifier", {
        description: message,
      });
    } finally {
      setSavingTaxIdFor(null);
    }
  };

  return (
    <PageShell
      title="Payment accounts"
      description="Connect a Stripe account for each legal entity and review its binding version and status."
      density="compact"
    >
      <div className="flex flex-col gap-6">
        {onboardingNotice === "return" ? (
          <Alert>
            <CheckCircle2 aria-hidden="true" className="size-4" />
            <AlertTitle>Returned from Stripe onboarding</AlertTitle>
            <AlertDescription>
              Stripe notifies Mission Control once account verification updates
              the binding status.
            </AlertDescription>
          </Alert>
        ) : null}

        {onboardingNotice === "refresh" ? (
          <Alert>
            <RefreshCw aria-hidden="true" className="size-4" />
            <AlertTitle>Onboarding link expired</AlertTitle>
            <AlertDescription>
              Start or continue onboarding below to generate a fresh hosted
              Stripe link.
            </AlertDescription>
          </Alert>
        ) : null}

        {loading ? (
          <div className="flex flex-col gap-4" role="status">
            <span className="sr-only">Loading payment accounts…</span>
            <Skeleton className="h-44 rounded-xl" />
          </div>
        ) : loadError ? (
          <Alert variant="destructive">
            <AlertTriangle aria-hidden="true" className="size-4" />
            <AlertTitle>Unable to load payment accounts</AlertTitle>
            <AlertDescription>{loadError}</AlertDescription>
          </Alert>
        ) : (
          <>
            {!configured ? (
              <Alert>
                <AlertTriangle aria-hidden="true" className="size-4" />
                <AlertTitle>Stripe Connect not configured</AlertTitle>
                <AlertDescription>
                  Set STRIPE_SECRET_KEY in this environment to start onboarding
                  a connected Stripe account.
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="flex items-center justify-between gap-4">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <CreditCard aria-hidden="true" className="size-4" />
                <span>Stripe mode:</span>
                <Badge variant="outline">
                  {livemode ? "Live mode" : "Test mode"}
                </Badge>
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleRefresh()}
              >
                <RefreshCw aria-hidden="true" className="size-3.5" />
                Refresh
              </Button>
            </div>

            <p className="text-sm text-muted-foreground">
              Gifts are direct charges on each connected Stripe account, so that
              account&apos;s Radar settings decide which payments are screened
              or blocked.
            </p>

            {entities.length === 0 ? (
              <Card>
                <CardHeader>
                  <CardTitle>No legal entities found</CardTitle>
                  <CardDescription>
                    Add a legal entity before connecting a Stripe payment
                    account.
                  </CardDescription>
                </CardHeader>
              </Card>
            ) : (
              <div className="flex flex-col gap-4">
                {entities.map((entity) => {
                  const current = entity.currentBinding;
                  const canStartOnboarding =
                    configured &&
                    (!current ||
                      current.status === "pending" ||
                      current.status === "disconnected");
                  const actionLabel =
                    current?.status === "pending"
                      ? "Continue Stripe onboarding"
                      : current?.status === "disconnected"
                        ? `Onboard version ${current.version + 1}`
                        : "Start Stripe onboarding";
                  const inputId = `onboard-reason-${entity.id}`;
                  const taxIdInputId = `tax-id-${entity.id}`;
                  const taxIdDescriptionId = `tax-id-desc-${entity.id}`;
                  const taxIdReasonInputId = `tax-id-reason-${entity.id}`;
                  const taxIdErrorId = `tax-id-error-${entity.id}`;
                  const taxIdError = taxIdErrors[entity.id] ?? null;
                  const savingTaxId = savingTaxIdFor === entity.id;
                  const taxIdHeld = isHeld("taxId", entity.id);
                  const onboardingHeld = isHeld("onboarding", entity.id);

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
                            variant={statusBadgeVariant(
                              current?.status ?? null,
                            )}
                          >
                            {current
                              ? `${STATUS_LABELS[current.status]} (v${current.version})`
                              : "Not connected"}
                          </Badge>
                        </div>
                      </CardHeader>

                      <CardContent className="flex flex-col gap-4">
                        {current ? (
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
                                Binding version
                              </dt>
                              <dd>v{current.version}</dd>
                            </div>
                            <div>
                              <dt className="text-muted-foreground">Status</dt>
                              <dd>{STATUS_LABELS[current.status]}</dd>
                            </div>
                          </dl>
                        ) : (
                          <p className="text-sm text-muted-foreground">
                            No Stripe connected account is bound to this legal
                            entity yet.
                          </p>
                        )}

                        <form
                          onSubmit={(event) =>
                            void handleSaveTaxId(event, entity)
                          }
                          className="flex flex-col gap-3 border-t border-border pt-4"
                        >
                          <div className="grid gap-3 sm:grid-cols-2">
                            <Field
                              data-invalid={Boolean(taxIdError) || undefined}
                            >
                              <FieldLabel htmlFor={taxIdInputId}>
                                Tax identifier
                              </FieldLabel>
                              <Input
                                id={taxIdInputId}
                                value={taxIds[entity.id] ?? ""}
                                maxLength={64}
                                aria-invalid={Boolean(taxIdError) || undefined}
                                aria-describedby={
                                  taxIdError
                                    ? `${taxIdDescriptionId} ${taxIdErrorId}`
                                    : taxIdDescriptionId
                                }
                                onChange={(event) => {
                                  const nextValue = event.target.value;
                                  setTaxIds((prev) => ({
                                    ...prev,
                                    [entity.id]: nextValue,
                                  }));
                                }}
                                placeholder="e.g. 12-3456789"
                                disabled={savingTaxId}
                              />
                              <FieldDescription id={taxIdDescriptionId}>
                                Printed on donor tax receipts for eligible US
                                entities.
                              </FieldDescription>
                            </Field>
                            <Field
                              data-invalid={Boolean(taxIdError) || undefined}
                            >
                              <FieldLabel htmlFor={taxIdReasonInputId}>
                                Tax ID audit reason
                              </FieldLabel>
                              <Input
                                id={taxIdReasonInputId}
                                value={taxIdReasons[entity.id] ?? ""}
                                maxLength={500}
                                aria-invalid={Boolean(taxIdError) || undefined}
                                aria-describedby={
                                  taxIdError ? taxIdErrorId : undefined
                                }
                                onChange={(event) => {
                                  const nextValue = event.target.value;
                                  setTaxIdReasons((prev) => ({
                                    ...prev,
                                    [entity.id]: nextValue,
                                  }));
                                }}
                                placeholder="e.g. Recorded IRS EIN for donation receipts"
                                disabled={savingTaxId}
                              />
                            </Field>
                          </div>

                          {taxIdError ? (
                            <FieldError id={taxIdErrorId}>
                              {taxIdError}
                            </FieldError>
                          ) : null}

                          <div>
                            <Button
                              type="submit"
                              variant="outline"
                              size="sm"
                              disabled={savingTaxId || taxIdHeld}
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

                        {canStartOnboarding ? (
                          <Field>
                            <FieldLabel htmlFor={inputId}>
                              Audit reason
                            </FieldLabel>
                            <Input
                              id={inputId}
                              value={reasons[entity.id] ?? ""}
                              onChange={(event) =>
                                setReasons((prev) => ({
                                  ...prev,
                                  [entity.id]: event.target.value,
                                }))
                              }
                              placeholder="e.g. Initial Stripe Connect onboarding for US entity"
                              disabled={submittingId === entity.id}
                            />
                          </Field>
                        ) : null}
                      </CardContent>

                      {canStartOnboarding ? (
                        <CardFooter>
                          <Button
                            type="button"
                            disabled={
                              submittingId === entity.id || onboardingHeld
                            }
                            onClick={() => void handleStartOnboarding(entity)}
                          >
                            {submittingId === entity.id ? (
                              <Loader2
                                aria-hidden="true"
                                className="size-4 animate-spin"
                              />
                            ) : (
                              <ExternalLink
                                aria-hidden="true"
                                className="size-4"
                              />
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
        )}
      </div>
    </PageShell>
  );
}
