"use client";

import { ownApiFetch } from "@asym/database/own-api";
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
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useId, useState } from "react";

interface OperatorDomainItem {
  host: string;
  generation: number;
  site_id: string | null;
  surfaces: string[];
  expected_project: string;
  state: "claimed" | "ready" | "active";
  is_home: boolean;
  attached_at: string | null;
  pointing: {
    visible: boolean;
    records: Array<{ type: string; name: string; value: string }>;
  };
  reviewUrl: string | null;
}

interface OperatorAttemptItem {
  id: string;
  host: string;
  challenge_record_name: string;
  challenge_token: string | null;
  attempt_status: string;
}

interface OperatorSiteItem {
  id: string;
  name: string;
  is_default: boolean;
  status: string;
  primary_domain: string | null;
}

interface OperatorDomainState {
  onboarding_enabled?: boolean;
  tenant_status: string;
  home_primary_domain: string | null;
  sites: OperatorSiteItem[];
  domains: OperatorDomainItem[];
  attempts: OperatorAttemptItem[];
  omitted_rows?: {
    domains: number;
    attempts: number;
  };
}

const HOME_SURFACES = ["donor_account", "staff", "missionary"] as const;

export function OperatorDomainsPanel() {
  const tenantInputId = useId();
  const hostInputId = useId();
  const startReasonId = useId();
  const attachReasonId = useId();
  const homeReasonId = useId();

  const [tenantId, setTenantId] = useState("");
  const [loadedTenantId, setLoadedTenantId] = useState<string | null>(null);
  const [state, setState] = useState<OperatorDomainState | null>(null);
  const [firstHost, setFirstHost] = useState("");
  const [startReason, setStartReason] = useState("");
  const [attachReason, setAttachReason] = useState("");
  const [homeReason, setHomeReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadTenant(
    targetTenantId: string,
    options?: { preserveFeedback?: boolean },
  ) {
    const trimmed = targetTenantId.trim();
    if (!trimmed) return;
    if (trimmed !== loadedTenantId) {
      setLoadedTenantId(null);
      setState(null);
      setFirstHost("");
      setStartReason("");
      setAttachReason("");
      setHomeReason("");
    }
    setBusy(true);
    if (!options?.preserveFeedback) {
      setError(null);
      setMessage(null);
    }
    try {
      const response = await ownApiFetch(
        `/api/operator/domains?tenantId=${encodeURIComponent(trimmed)}`,
        {
          method: "GET",
          credentials: "same-origin",
          headers: { Accept: "application/json" },
        },
      );
      const body = (await response.json().catch(() => null)) as
        (OperatorDomainState & { error?: string }) | null;
      if (!response.ok || !body) {
        setError(body?.error ?? "Could not load organization domains.");
        return;
      }
      setLoadedTenantId(trimmed);
      setState(body);
    } catch {
      setError("Could not load organization domains.");
    } finally {
      setBusy(false);
    }
  }

  async function postAction(
    path: string,
    payload: Record<string, unknown>,
    successText: string,
  ) {
    if (!loadedTenantId || tenantId.trim() !== loadedTenantId) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const response = await ownApiFetch(path, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      const body = (await response.json().catch(() => null)) as {
        error?: string;
        message?: string;
        ok?: boolean;
      } | null;
      if (!response.ok) {
        setError(body?.error ?? body?.message ?? "Operator action failed.");
        return;
      }
      if (body?.ok === false) {
        setError(body.message ?? "Check did not pass yet.");
      } else {
        setMessage(successText);
      }
      await loadTenant(loadedTenantId, { preserveFeedback: true });
    } catch {
      setError("Operator action failed.");
    } finally {
      setBusy(false);
    }
  }

  const defaultSiteId =
    state?.sites.find((s) => s.is_default)?.id ?? state?.sites[0]?.id ?? null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2 className="text-lg font-semibold tracking-tight">
            Domain onboarding
          </h2>
        </CardTitle>
        <CardDescription>
          Load an organization to start its first TXT challenge, record manual
          hosting attachment, verify proofs, or designate its first home.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field>
              <FieldLabel htmlFor={tenantInputId}>Organization ID</FieldLabel>
              <Input
                id={tenantInputId}
                dir="ltr"
                value={tenantId}
                placeholder="00000000-0000-0000-0000-000000000000"
                onChange={(event) => {
                  const nextValue = event.target.value;
                  setTenantId(nextValue);
                  if (
                    loadedTenantId !== null &&
                    nextValue.trim() !== loadedTenantId
                  ) {
                    setLoadedTenantId(null);
                    setState(null);
                    setFirstHost("");
                    setStartReason("");
                    setAttachReason("");
                    setHomeReason("");
                  }
                }}
              />
            </Field>
          </div>
          <Button
            type="button"
            disabled={busy || tenantId.trim().length === 0}
            onClick={() => void loadTenant(tenantId)}
          >
            Load domains
          </Button>
        </div>

        {error ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        {message ? (
          <Alert role="status">
            <AlertTitle>{message}</AlertTitle>
          </Alert>
        ) : null}

        {state && loadedTenantId && tenantId.trim() === loadedTenantId ? (
          state.onboarding_enabled !== true ? (
            <p className="text-sm text-muted-foreground">
              Domain onboarding is not enabled for this organization yet.
            </p>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant="outline">Status: {state.tenant_status}</Badge>
                <Badge variant="secondary">
                  Home: {state.home_primary_domain ?? "Not designated"}
                </Badge>
              </div>

              {(state.omitted_rows?.domains ?? 0) +
                (state.omitted_rows?.attempts ?? 0) >
              0 ? (
                <Alert role="status">
                  <AlertTitle>
                    Some stored domain records could not be displayed.
                  </AlertTitle>
                  <AlertDescription>
                    Unrecognized stored domain or attempt records were omitted
                    from this list.
                  </AlertDescription>
                </Alert>
              ) : null}

              {state.home_primary_domain === null &&
              state.domains.length === 0 ? (
                <div className="flex flex-col gap-3 rounded-lg border p-3">
                  <p className="text-sm font-medium">
                    Start first domain verification
                  </p>
                  <Field>
                    <FieldLabel htmlFor={hostInputId}>First host</FieldLabel>
                    <Input
                      id={hostInputId}
                      dir="ltr"
                      value={firstHost}
                      onChange={(event) => setFirstHost(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={startReasonId}>Reason</FieldLabel>
                    <Input
                      id={startReasonId}
                      value={startReason}
                      onChange={(event) => setStartReason(event.target.value)}
                    />
                  </Field>
                  <div>
                    <Button
                      type="button"
                      size="sm"
                      disabled={
                        busy ||
                        firstHost.trim().length === 0 ||
                        startReason.trim().length === 0
                      }
                      onClick={() =>
                        void postAction(
                          "/api/operator/domains",
                          {
                            tenantId: loadedTenantId,
                            host: firstHost.trim(),
                            siteId: defaultSiteId,
                            surfaces: [
                              "website",
                              "donor_account",
                              "staff",
                              "missionary",
                            ],
                            reason: startReason,
                          },
                          "Started first domain verification.",
                        )
                      }
                    >
                      Start first challenge
                    </Button>
                  </div>
                </div>
              ) : null}

              {state.attempts
                .filter((item) => item.attempt_status === "pending")
                .map((attempt) => (
                  <div
                    key={attempt.id}
                    className="flex flex-col gap-2 rounded-lg border p-3"
                  >
                    <code dir="ltr" className="font-mono text-sm font-semibold">
                      {attempt.host}
                    </code>
                    <code dir="ltr" className="break-all font-mono text-xs">
                      {attempt.challenge_record_name}
                    </code>
                    {attempt.challenge_token ? (
                      <>
                        <code dir="ltr" className="break-all font-mono text-xs">
                          {attempt.challenge_token}
                        </code>
                        <div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busy}
                            onClick={() =>
                              void postAction(
                                "/api/operator/domains/check",
                                {
                                  tenantId: loadedTenantId,
                                  attemptId: attempt.id,
                                  host: attempt.host,
                                },
                                `Checked TXT record for ${attempt.host}.`,
                              )
                            }
                          >
                            Check TXT
                          </Button>
                        </div>
                      </>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Pending verification challenge; TXT value is hidden from
                        platform operators.
                      </p>
                    )}
                  </div>
                ))}

              {state.domains.map((domain) => (
                <div
                  key={domain.host}
                  className="flex flex-col gap-3 rounded-lg border p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <code dir="ltr" className="font-mono text-sm font-semibold">
                      {domain.host}
                    </code>
                    <div className="flex flex-wrap gap-1.5">
                      {domain.expected_project !== "donor" ? (
                        <Badge variant="outline">Read-only</Badge>
                      ) : null}
                      <Badge variant="secondary">{domain.state}</Badge>
                    </div>
                  </div>

                  {domain.expected_project !== "donor" ? (
                    <p className="text-xs text-muted-foreground">
                      Read-only here; operator onboarding actions apply to
                      donor-front domains (project: {domain.expected_project}).
                    </p>
                  ) : domain.attached_at === null ? (
                    <div className="flex flex-col gap-2">
                      <p className="text-xs text-muted-foreground">
                        Awaiting manual attachment to the hosting project.
                      </p>
                      <Field>
                        <FieldLabel
                          htmlFor={`${attachReasonId}-${domain.host}`}
                        >
                          Attachment reason
                        </FieldLabel>
                        <Input
                          id={`${attachReasonId}-${domain.host}`}
                          value={attachReason}
                          onChange={(event) =>
                            setAttachReason(event.target.value)
                          }
                        />
                      </Field>
                      <div>
                        <Button
                          type="button"
                          size="sm"
                          disabled={busy || attachReason.trim().length === 0}
                          onClick={() =>
                            void postAction(
                              "/api/operator/domains/attach",
                              {
                                tenantId: loadedTenantId,
                                host: domain.host,
                                reason: attachReason,
                              },
                              `Recorded manual attachment for ${domain.host}.`,
                            )
                          }
                        >
                          Record manual attachment
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            void postAction(
                              "/api/operator/domains/check",
                              {
                                tenantId: loadedTenantId,
                                host: domain.host,
                                generation: domain.generation,
                                checkStaffLogin:
                                  domain.is_home &&
                                  domain.surfaces.includes("staff"),
                              },
                              `Verified proofs for ${domain.host}.`,
                            )
                          }
                        >
                          Check proofs
                        </Button>
                      </div>

                      {state.home_primary_domain === null &&
                      (domain.state === "ready" || domain.state === "active") &&
                      HOME_SURFACES.every((surface) =>
                        domain.surfaces.includes(surface),
                      ) ? (
                        <div className="flex flex-col gap-2">
                          <Field>
                            <FieldLabel
                              htmlFor={`${homeReasonId}-${domain.host}`}
                            >
                              First home reason
                            </FieldLabel>
                            <Input
                              id={`${homeReasonId}-${domain.host}`}
                              value={homeReason}
                              onChange={(event) =>
                                setHomeReason(event.target.value)
                              }
                            />
                          </Field>
                          <div>
                            <Button
                              type="button"
                              size="sm"
                              disabled={busy || homeReason.trim().length === 0}
                              onClick={() =>
                                void postAction(
                                  "/api/operator/domains/first-home",
                                  {
                                    tenantId: loadedTenantId,
                                    host: domain.host,
                                    reason: homeReason,
                                  },
                                  `Designated ${domain.host} as first home.`,
                                )
                              }
                            >
                              Designate first home
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )
        ) : null}
      </CardContent>
    </Card>
  );
}
