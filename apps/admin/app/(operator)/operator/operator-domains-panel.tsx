"use client";

import { organizationIdSchema } from "@asym/api/domains/operator-answers";
import { isWebsiteName } from "@asym/api/domains/website-name";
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
import {
  Field,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { useId, useRef, useState } from "react";

import {
  ACTION_REFUSED,
  checkDomain,
  operatorDomainsKey,
  readOperatorDomains,
  recordAttachment,
  startFirstChallenge,
} from "./operator-domains-api";

import type { OperatorDomains } from "@asym/api/domains/operator-answers";

import {
  NOT_CONFIRMED,
  UnconfirmedWriteAlert,
} from "@/features/mission-control/unconfirmed-write-alert";
import {
  isUnconfirmedWrite,
  useRereadAfterUnknown,
} from "@/features/mission-control/use-reread-after-unknown";
import { runDetached } from "@/lib/detached";

const START = "start";

const INCOMPLETE_ID = "Enter the complete organization ID.";

function attachThing(host: string) {
  return `attach:${host}`;
}

function checkThing(host: string) {
  return `check:${host}`;
}

function unknownTitle(thing: string) {
  if (thing.startsWith("attach:")) {
    return "The attachment may have been recorded";
  }

  if (thing.startsWith("check:")) {
    return "The check may have been recorded";
  }

  return "The first challenge may have been started";
}

interface ActOutcome {
  passed: boolean;
  said: string;
}

function checked(
  answer: Awaited<ReturnType<typeof checkDomain>>,
  passed: string,
): ActOutcome {
  return answer.ok
    ? { passed: true, said: passed }
    : { passed: false, said: answer.message };
}

export function OperatorDomainsPanel() {
  const tenantInputId = useId();
  const tenantErrorId = useId();
  const hostInputId = useId();
  const startReasonId = useId();
  const attachReasonId = useId();

  const [tenantId, setTenantId] = useState("");
  const [incompleteId, setIncompleteId] = useState(false);
  const [loadedTenantId, setLoadedTenantId] = useState<string | null>(null);
  const [state, setState] = useState<OperatorDomains | null>(null);
  const [firstHost, setFirstHost] = useState("");
  const [startReason, setStartReason] = useState("");
  const [attachReason, setAttachReason] = useState("");
  const [acting, setActing] = useState(false);
  const [loading, setLoading] = useState(false);
  const busy = acting || loading;
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lastLoad = useRef(0);
  const selectedTenantId = useRef("");

  async function loadTenant(
    targetTenantId: string,
    options?: { preserveFeedback?: boolean },
  ): Promise<OperatorDomains | null> {
    const trimmed = targetTenantId.trim();

    if (!trimmed) {
      return null;
    }

    if (trimmed !== loadedTenantId) {
      setLoadedTenantId(null);
      setState(null);
      setFirstHost("");
      setStartReason("");
      setAttachReason("");
    }

    const load = ++lastLoad.current;

    const current = () =>
      load === lastLoad.current && selectedTenantId.current === trimmed;

    setLoading(true);

    if (!options?.preserveFeedback) {
      setError(null);
      setMessage(null);
    }

    try {
      const read = await readOperatorDomains(trimmed);

      if (current()) {
        setLoadedTenantId(trimmed);
        setState(read);
      }

      return read;
    } catch (error_) {
      if (current()) {
        setError(
          error_ instanceof Error
            ? error_.message
            : "Could not load organization domains.",
        );
      }

      return null;
    } finally {
      if (load === lastLoad.current) {
        setLoading(false);
      }
    }
  }

  const reread = useRereadAfterUnknown(operatorDomainsKey(loadedTenantId), {
    refetch: async () => {
      const read = loadedTenantId ? await loadTenant(loadedTenantId) : null;

      return read ? { isSuccess: true, data: read } : { isSuccess: false };
    },
  });

  async function act(
    thing: string,
    send: (tenant: string) => Promise<ActOutcome>,
  ) {
    if (!loadedTenantId || tenantId.trim() !== loadedTenantId) {
      return;
    }

    setActing(true);
    setError(null);
    setMessage(null);

    try {
      const outcome = await send(loadedTenantId);

      if (outcome.passed) {
        setMessage(outcome.said);
      } else {
        setError(outcome.said);
      }

      await loadTenant(loadedTenantId, { preserveFeedback: true });
    } catch (error_) {
      if (isUnconfirmedWrite(error_)) {
        reread.afterWriteError(
          error_,
          thing,
          (read) =>
            read !== undefined &&
            read.omitted_rows.domains + read.omitted_rows.attempts === 0,
        );
      } else {
        setError(error_ instanceof Error ? error_.message : ACTION_REFUSED);
      }
    } finally {
      setActing(false);
    }
  }

  const defaultSiteId =
    state?.sites.find((s) => s.is_default)?.id ?? state?.sites[0]?.id ?? null;

  const lostSite = state?.sites.find((site) => {
    const names = state.domains.filter((name) => name.site_id === site.id);

    return names.length > 0 && names.every((name) => name.state === "fenced");
  });

  const canStart =
    state?.home_primary_domain === null &&
    (lostSite !== undefined ||
      state.domains.every((name) => name.state === "fenced"));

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
          hosting attachment or verify proofs. Core serves an
          organization&apos;s name only as its website.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <Field data-invalid={incompleteId || undefined}>
              <FieldLabel htmlFor={tenantInputId}>Organization ID</FieldLabel>
              <Input
                id={tenantInputId}
                dir="ltr"
                value={tenantId}
                aria-invalid={incompleteId || undefined}
                aria-describedby={incompleteId ? tenantErrorId : undefined}
                placeholder="00000000-0000-0000-0000-000000000000"
                onChange={(event) => {
                  const nextValue = event.target.value;
                  setTenantId(nextValue);
                  setIncompleteId(false);
                  selectedTenantId.current = nextValue.trim();

                  if (
                    loadedTenantId !== null &&
                    nextValue.trim() !== loadedTenantId
                  ) {
                    setLoadedTenantId(null);
                    setState(null);
                    setFirstHost("");
                    setStartReason("");
                    setAttachReason("");
                  }
                }}
              />
            </Field>
          </div>
          <Button
            type="button"
            disabled={busy || tenantId.trim().length === 0}
            onClick={() => {
              if (!organizationIdSchema.safeParse(tenantId.trim()).success) {
                setError(null);
                setMessage(null);
                setIncompleteId(true);

                return;
              }

              if (tenantId.trim() === loadedTenantId) {
                reread.readAgain();
              } else {
                runDetached(loadTenant(tenantId));
              }
            }}
          >
            Load domains
          </Button>
        </div>

        {incompleteId ? (
          <FieldError id={tenantErrorId}>{INCOMPLETE_ID}</FieldError>
        ) : null}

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

        {reread.write ? (
          <UnconfirmedWriteAlert
            title={unknownTitle(reread.write.thing)}
            write={reread.write}
            readFailed={reread.readFailed}
            readLabel="Reload domain status"
            onReadAgain={reread.readAgain}
          />
        ) : null}

        {state &&
        loadedTenantId &&
        tenantId.trim() === loadedTenantId &&
        !state.onboarding_enabled ? (
          <p className="text-sm text-muted-foreground">
            Domain onboarding is not enabled for this organization yet.
          </p>
        ) : null}

        {state &&
        loadedTenantId &&
        tenantId.trim() === loadedTenantId &&
        state.onboarding_enabled ? (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant="outline">Status: {state.tenant_status}</Badge>
            </div>

            {state.omitted_rows.domains + state.omitted_rows.attempts > 0 ? (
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

            {canStart ? (
              <div className="flex flex-col gap-3 rounded-lg border p-3">
                <p className="text-sm font-medium">
                  {lostSite
                    ? `Start successor domain verification for ${lostSite.name}`
                    : "Start first domain verification"}
                </p>
                <Field>
                  <FieldLabel htmlFor={hostInputId}>
                    {lostSite ? "Successor host" : "First host"}
                  </FieldLabel>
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
                      reread.held(START) ||
                      firstHost.trim().length === 0 ||
                      startReason.trim().length === 0
                    }
                    onClick={() => {
                      runDetached(
                        act(START, async (tenant) => {
                          const started = await startFirstChallenge({
                            tenantId: tenant,
                            host: firstHost.trim(),
                            siteId: lostSite?.id ?? defaultSiteId,
                            reason: startReason,
                          });

                          return {
                            passed: true,
                            said: started.resumed
                              ? `Resumed the pending ${lostSite ? "successor" : "first"} domain verification.`
                              : `Started ${lostSite ? "successor" : "first"} domain verification.`,
                          };
                        }),
                      );
                    }}
                  >
                    {lostSite
                      ? "Start successor challenge"
                      : "Start first challenge"}
                  </Button>
                </div>
              </div>
            ) : null}

            {state.attempts
              .filter((item) => item.attempt_status === "pending")
              .map((attempt) => {
                const checkHeld = reread.held(checkThing(attempt.host));

                return (
                  <div
                    key={attempt.id}
                    className="flex flex-col gap-2 rounded-lg border p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <code
                        dir="ltr"
                        className="font-mono text-sm font-semibold"
                      >
                        {attempt.host}
                      </code>
                      {checkHeld ? (
                        <Badge variant="outline">{NOT_CONFIRMED}</Badge>
                      ) : null}
                    </div>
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
                            disabled={
                              busy || checkHeld || !isWebsiteName(attempt)
                            }
                            onClick={() => {
                              runDetached(
                                act(checkThing(attempt.host), async (tenant) =>
                                  checked(
                                    await checkDomain({
                                      tenantId: tenant,
                                      attemptId: attempt.id,
                                      host: attempt.host,
                                    }),
                                    `Checked TXT record for ${attempt.host}.`,
                                  ),
                                ),
                              );
                            }}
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
                );
              })}

            {state.domains.map((domain) => {
              const attachHeld = reread.held(attachThing(domain.host));
              const checkHeld = reread.held(checkThing(domain.host));
              const websiteName = isWebsiteName(domain);
              const fenced = domain.state === "fenced";

              return (
                <div
                  key={domain.host}
                  className="flex flex-col gap-3 rounded-lg border p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <code dir="ltr" className="font-mono text-sm font-semibold">
                      {domain.host}
                    </code>
                    <div className="flex flex-wrap gap-1.5">
                      {websiteName ? null : (
                        <Badge variant="outline">Read-only</Badge>
                      )}
                      <Badge variant={checkHeld ? "outline" : "secondary"}>
                        {checkHeld ? NOT_CONFIRMED : domain.state}
                      </Badge>
                    </div>
                  </div>

                  {websiteName && !fenced && domain.attached_at === null ? (
                    <div className="flex flex-col gap-2">
                      <p className="text-xs text-muted-foreground">
                        {attachHeld
                          ? `Attachment: ${NOT_CONFIRMED}`
                          : "Awaiting manual attachment to the hosting project."}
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
                          disabled={
                            busy ||
                            attachHeld ||
                            attachReason.trim().length === 0
                          }
                          onClick={() => {
                            runDetached(
                              act(attachThing(domain.host), async (tenant) => {
                                await recordAttachment({
                                  tenantId: tenant,
                                  host: domain.host,
                                  reason: attachReason,
                                });

                                return {
                                  passed: true,
                                  said: `Recorded manual attachment for ${domain.host}.`,
                                };
                              }),
                            );
                          }}
                        >
                          Record manual attachment
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {websiteName && !fenced && domain.attached_at !== null ? (
                    <div className="flex flex-col gap-2">
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busy || checkHeld}
                          onClick={() => {
                            runDetached(
                              act(checkThing(domain.host), async (tenant) =>
                                checked(
                                  await checkDomain({
                                    tenantId: tenant,
                                    host: domain.host,
                                    generation: domain.generation,
                                  }),
                                  `Verified proofs for ${domain.host}.`,
                                ),
                              ),
                            );
                          }}
                        >
                          Check proofs
                        </Button>
                      </div>
                    </div>
                  ) : null}

                  {fenced ? (
                    <p className="text-xs text-muted-foreground">
                      Core no longer serves this name. The claim stays until
                      Core releases it.
                    </p>
                  ) : null}

                  {websiteName ? null : (
                    <p className="text-xs text-muted-foreground">
                      Read-only here; Core now serves an organization&apos;s
                      name only as its website.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
