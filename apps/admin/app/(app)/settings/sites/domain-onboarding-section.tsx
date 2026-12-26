"use client";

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
  FieldDescription,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { readKeptLoad, useListLoadOptions } from "@asym/database/load-failure";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import type { SubmitEvent } from "react";
import { toast } from "sonner";

import { hasClipboardWriteText, runDetached } from "../../_lib/route-guards";

import {
  DOMAIN_ONBOARDING_QUERY_KEY,
  DomainOnboardingError,
  activateDomain,
  addDomainVerification,
  cancelDomainVerification,
  checkDomainVerification,
  isWebsiteName,
  loadDomainOnboarding,
} from "./domain-onboarding-api";
import type {
  AttemptView,
  DomainSurface,
  DomainView,
  HostingProviderVerification,
} from "./domain-onboarding-api";

import type { SiteSummary } from "./site-settings-api";

function surfaceLabel(surface: DomainSurface): string {
  switch (surface) {
    case "website": {
      return "Website";
    }

    case "donor_account": {
      return "Donor account";
    }

    case "staff": {
      return "Mission Control";
    }

    case "missionary": {
      return "Missionary workspace";
    }

    default: {
      return surface;
    }
  }
}

function isAttemptExpired(attempt: AttemptView): boolean {
  if (attempt.attempt_status === "expired") {
    return true;
  }

  const expiresMs = Date.parse(attempt.expires_at);

  return !Number.isNaN(expiresMs) && expiresMs <= Date.now();
}

function CopyableCode({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
    const clipboard = globalThis.navigator?.clipboard;

    if (!hasClipboardWriteText(clipboard)) {
      return;
    }

    try {
      await clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(`Could not copy ${label.toLowerCase()}.`);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-xs font-medium text-muted-foreground">
          {label}
        </span>
        <code dir="ltr" className="break-all font-mono text-xs text-foreground">
          {value}
        </code>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => runDetached(handleCopy())}
      >
        {copied ? "Copied" : `Copy ${label.toLowerCase()}`}
      </Button>
    </div>
  );
}

type ProofItem =
  | { label: string; done: boolean }
  | { label: string; failedAt: string };

const proofTimeFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function signInProof(domain: DomainView): ProofItem {
  const check = domain.refusals_check;

  if (check?.result === "failed") {
    return {
      label: "Sign-in refusal check failed",
      failedAt: check.observed_at,
    };
  }

  if (check?.result === "passed") {
    return {
      label: "Sign-in refused",
      done: Boolean(domain.sign_in_ready_at),
    };
  }

  if (domain.sign_in_ready_at) {
    return { label: "Earlier readiness check", done: true };
  }

  return { label: "Sign-in refused", done: false };
}

function ProofBadge({ item }: { item: ProofItem }) {
  if ("failedAt" in item) {
    const when = proofTimeFormat.format(new Date(item.failedAt));

    return (
      <Badge variant="destructive-subtle">
        <span aria-hidden="true">
          {item.label} <time dateTime={item.failedAt}>{when}</time>
        </span>
        <span className="sr-only">
          {item.label}, {when}
        </span>
      </Badge>
    );
  }

  return (
    <Badge variant={item.done ? "secondary" : "outline"}>
      <span aria-hidden="true">{item.label}</span>
      <span className="sr-only">
        {item.label}: {item.done ? "recorded" : "not recorded"}
      </span>
    </Badge>
  );
}

function ProofChecklist({ domain }: { domain: DomainView }) {
  const items: ProofItem[] = [
    { label: "Control", done: Boolean(domain.control_proved_at) },
    { label: "Attached", done: Boolean(domain.attached_at) },
    { label: "Routing", done: Boolean(domain.routing_proved_at) },
    { label: "HTTPS", done: Boolean(domain.https_proved_at) },
    signInProof(domain),
    { label: "Active", done: Boolean(domain.activation_proved_at) },
  ];

  return (
    <div className="flex flex-wrap gap-1.5">
      {items.map((item) => (
        <ProofBadge key={item.label} item={item} />
      ))}
    </div>
  );
}

export function DomainOnboardingSection({
  sites,
  onSettled,
}: {
  sites: SiteSummary[];
  onSettled: () => Promise<void>;
}) {
  const headingId = useId();
  const hostInputId = useId();
  const siteSelectId = useId();
  const queryClient = useQueryClient();

  const defaultSiteId =
    sites.find((site) => site.is_default)?.id ?? sites[0]?.id ?? "";

  const [host, setHost] = useState("");
  const [siteId, setSiteId] = useState(defaultSiteId);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const [hostingPrompt, setHostingPrompt] =
    useState<HostingProviderVerification | null>(null);

  const query = useQuery({
    ...useListLoadOptions(DOMAIN_ONBOARDING_QUERY_KEY, 0),
    queryKey: DOMAIN_ONBOARDING_QUERY_KEY,
    queryFn: ({ signal }) => loadDomainOnboarding(signal),
  });

  const kept = readKeptLoad(query);

  async function refreshAll() {
    await queryClient.invalidateQueries({
      queryKey: DOMAIN_ONBOARDING_QUERY_KEY,
    });
    await onSettled();
  }

  async function handleAdd(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();

    if (busyKey) {
      return;
    }

    setBusyKey("add");
    setFeedback(null);
    setHostingPrompt(null);

    try {
      await addDomainVerification({
        host: host.trim(),
        siteId: siteId || defaultSiteId || null,
      });
      setHost("");
      toast.success("Domain verification challenge created.");
      await refreshAll();
    } catch (error) {
      setFeedback(
        error instanceof DomainOnboardingError
          ? error.message
          : "Could not start domain verification.",
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCheckAttempt(attempt: AttemptView) {
    if (busyKey) {
      return;
    }

    setBusyKey(`attempt:${attempt.id}`);
    setFeedback(null);
    setHostingPrompt(null);

    try {
      const answer = await checkDomainVerification({
        attemptId: attempt.id,
        host: attempt.host,
      });

      if (answer.ok) {
        toast.success(`Verified control of ${attempt.host}.`);
      } else {
        setFeedback(
          answer.message ?? "Domain control TXT record was not found yet.",
        );

        if (answer.hostingProviderVerification) {
          setHostingPrompt(answer.hostingProviderVerification);
        }
      }

      await refreshAll();
    } catch (error) {
      setFeedback(
        error instanceof DomainOnboardingError
          ? error.message
          : "Could not check domain verification.",
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCancelAttempt(attempt: AttemptView) {
    if (busyKey) {
      return;
    }

    setBusyKey(`cancel:${attempt.id}`);
    setFeedback(null);

    try {
      await cancelDomainVerification(attempt.id);
      toast.success(`Cancelled verification for ${attempt.host}.`);
      await refreshAll();
    } catch (error) {
      setFeedback(
        error instanceof DomainOnboardingError
          ? error.message
          : "Could not cancel verification.",
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function handleCheckDomain(domain: DomainView) {
    if (busyKey) {
      return;
    }

    setBusyKey(`check:${domain.host}`);
    setFeedback(null);
    setHostingPrompt(null);

    try {
      const answer = await checkDomainVerification({
        host: domain.host,
        generation: domain.generation,
      });

      if (answer.ok) {
        toast.success(`${domain.host} passed all readiness checks.`);
      } else {
        setFeedback(answer.message ?? "Some domain proofs are still pending.");

        if (answer.hostingProviderVerification) {
          setHostingPrompt(answer.hostingProviderVerification);
        }
      }

      await refreshAll();
    } catch (error) {
      if (error instanceof DomainOnboardingError) {
        setFeedback(error.message);

        if (error.hostingProviderVerification) {
          setHostingPrompt(error.hostingProviderVerification);
        }
      } else {
        setFeedback("Could not check domain readiness.");
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function handleActivate(domain: DomainView) {
    if (busyKey) {
      return;
    }

    setBusyKey(`activate:${domain.host}`);
    setFeedback(null);
    setHostingPrompt(null);

    try {
      await activateDomain(domain.host);
      toast.success(`${domain.host} is now active.`);
      await refreshAll();
    } catch (error) {
      if (error instanceof DomainOnboardingError) {
        setFeedback(error.message);

        if (error.hostingProviderVerification) {
          setHostingPrompt(error.hostingProviderVerification);
        }
      } else {
        setFeedback("Could not activate this domain.");
      }
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRestartAttempt(attempt: AttemptView) {
    if (busyKey) {
      return;
    }

    setBusyKey(`restart:${attempt.id}`);
    setFeedback(null);
    setHostingPrompt(null);

    try {
      await addDomainVerification({
        host: attempt.host,
        siteId: attempt.site_id ?? (defaultSiteId || null),
        environment: attempt.environment,
      });
      toast.success(
        `Started a new verification challenge for ${attempt.host}.`,
      );
      await refreshAll();
    } catch (error) {
      setFeedback(
        error instanceof DomainOnboardingError
          ? error.message
          : "Could not start a new verification challenge.",
      );
    } finally {
      setBusyKey(null);
    }
  }

  const data = kept.data;

  const pendingAttempts =
    data?.attempts.filter(
      (item) => item.attempt_status === "pending" && !isAttemptExpired(item),
    ) ?? [];

  const expiredAttempts =
    data?.attempts.filter(
      (item) =>
        item.attempt_status === "expired" ||
        (item.attempt_status === "pending" && isAttemptExpired(item)),
    ) ?? [];

  if (data === undefined && query.isPending) {
    return (
      <section aria-labelledby={headingId} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={headingId} className="text-base font-semibold">
            Domains
          </h2>
        </div>
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      </section>
    );
  }

  if (kept.loadError) {
    return (
      <section aria-labelledby={headingId} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id={headingId} className="text-base font-semibold">
            Domains
          </h2>
        </div>
        <Alert variant="destructive">
          <AlertTitle>Domains could not be loaded right now.</AlertTitle>
          <AlertDescription>
            <div className="pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => runDetached(query.refetch())}
              >
                Try again
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      </section>
    );
  }

  if (!data?.onboarding_enabled) {
    return (
      <section aria-labelledby={headingId} className="flex flex-col gap-2">
        <h2 id={headingId} className="text-base font-semibold">
          Domains
        </h2>
        <p className="text-sm text-muted-foreground">
          {sites.some((site) => site.primary_domain)
            ? "Saved addresses appear in the sites table. Your organization can’t add or verify domains here."
            : "Your organization can’t add or verify domains here."}
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id={headingId} className="text-base font-semibold">
          Domains
        </h2>
        <p className="text-sm text-muted-foreground">
          Add a domain for your website, prove control with a DNS TXT record,
          verify routing, HTTPS and that it refuses sign-in after attachment,
          and activate it when ready.
        </p>
      </div>

      {kept.refreshError ? (
        <Alert role="status">
          <AlertTitle>Domains may be out of date</AlertTitle>
          <AlertDescription>
            <div className="flex flex-wrap items-center gap-2">
              <span>{kept.refreshError.message}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => runDetached(query.refetch())}
              >
                Retry
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      {data.omitted_rows.domains + data.omitted_rows.attempts > 0 ? (
        <Alert role="status">
          <AlertTitle>
            Some stored domain records could not be displayed.
          </AlertTitle>
          <AlertDescription>
            Unrecognized stored domain or attempt records were omitted from this
            list.
          </AlertDescription>
        </Alert>
      ) : null}

      {feedback ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{feedback}</AlertDescription>
        </Alert>
      ) : null}

      {hostingPrompt ? (
        <Alert role="status">
          <AlertTitle>{hostingPrompt.label}</AlertTitle>
          <AlertDescription>
            <div className="mt-2 flex flex-col gap-2">
              <p className="text-sm">
                Add this hosting-provider TXT record at your DNS provider, then
                check again.
              </p>
              <CopyableCode
                label="Record name"
                value={hostingPrompt.recordName}
              />
              <CopyableCode
                label="Record value"
                value={hostingPrompt.recordValue}
              />
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-sm font-semibold">Add domain</CardTitle>
          <CardDescription>
            Start DNS ownership verification for a bare domain or subdomain.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={(event) => runDetached(handleAdd(event))}
            className="flex flex-col gap-4"
          >
            <Field>
              <FieldLabel htmlFor={hostInputId}>Domain name</FieldLabel>
              <Input
                id={hostInputId}
                dir="ltr"
                value={host}
                placeholder="give.example.org"
                autoComplete="off"
                onChange={(event) => setHost(event.target.value)}
              />
              <FieldDescription>
                Use a bare ASCII domain name without https:// or a path.
              </FieldDescription>
            </Field>

            {sites.length > 0 ? (
              <Field>
                <FieldLabel htmlFor={siteSelectId}>Site</FieldLabel>
                <select
                  id={siteSelectId}
                  value={siteId || defaultSiteId}
                  onChange={(event) => setSiteId(event.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                >
                  {sites.map((site) => (
                    <option key={site.id} value={site.id}>
                      {site.name}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}

            <div>
              <Button
                type="submit"
                disabled={busyKey !== null || host.trim().length === 0}
              >
                Add domain
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <div className="flex flex-col gap-4">
        {pendingAttempts.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-semibold">
                Verify domain control
              </CardTitle>
              <CardDescription>
                Publish this TXT record at your DNS provider, then select Check
                again.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {pendingAttempts.map((attempt) => {
                const supported = isWebsiteName(attempt);

                return (
                  <div
                    key={attempt.id}
                    role="group"
                    aria-label={`Verification for ${attempt.host}`}
                    className="flex flex-col gap-3 rounded-lg border p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <code
                        dir="ltr"
                        className="font-mono text-sm font-semibold"
                      >
                        {attempt.host}
                      </code>
                      <Badge variant="outline">Pending TXT</Badge>
                    </div>
                    <CopyableCode
                      label="TXT record name"
                      value={attempt.challenge_record_name}
                    />
                    {attempt.challenge_token ? (
                      <CopyableCode
                        label="TXT record value"
                        value={attempt.challenge_token}
                      />
                    ) : null}
                    {supported ? null : (
                      <p className="text-sm text-muted-foreground">
                        Core now serves an organization&apos;s name only as its
                        website, so this challenge can no longer be checked.
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={busyKey !== null || !supported}
                        onClick={() => runDetached(handleCheckAttempt(attempt))}
                      >
                        Check again
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busyKey !== null || !supported}
                        onClick={() =>
                          runDetached(handleCancelAttempt(attempt))
                        }
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                );
              })}
            </CardContent>
          </Card>
        ) : null}

        {expiredAttempts.length > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm font-semibold">
                Expired verification challenges
              </CardTitle>
              <CardDescription>
                Start again to issue a new verification TXT record.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {expiredAttempts.map((attempt) => (
                <div
                  key={attempt.id}
                  className="flex flex-col gap-3 rounded-lg border p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <code dir="ltr" className="font-mono text-sm font-semibold">
                      {attempt.host}
                    </code>
                    <Badge variant="outline">Expired</Badge>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    This verification challenge has expired. Start again to
                    generate a new TXT record.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={busyKey !== null}
                      onClick={() => runDetached(handleRestartAttempt(attempt))}
                    >
                      Start again
                    </Button>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        ) : null}

        {data.domains.length > 0 ? (
          <div className="flex flex-col gap-3">
            {data.domains.map((domain) => (
              <Card key={domain.host}>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-sm font-semibold">
                      <code dir="ltr" className="font-mono">
                        {domain.host}
                      </code>
                    </CardTitle>
                    <div className="flex flex-wrap gap-1.5">
                      {domain.is_home ? <Badge>Home</Badge> : null}
                      {isWebsiteName(domain) ? null : (
                        <Badge variant="outline">Read-only</Badge>
                      )}
                      <Badge variant="secondary">{domain.state}</Badge>
                    </div>
                  </div>
                  <CardDescription>
                    Surfaces: {domain.surfaces.map(surfaceLabel).join(", ")}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  <ProofChecklist domain={domain} />

                  {isWebsiteName(domain) ? (
                    <>
                      {domain.pointing.visible &&
                      domain.pointing.records.length > 0 ? (
                        <div className="flex flex-col gap-2">
                          <p className="text-xs font-medium text-muted-foreground">
                            DNS pointing records
                          </p>
                          {domain.pointing.records.map((record) => (
                            <div
                              key={`${record.type}-${record.name}-${record.value}`}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2"
                            >
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <Badge variant="outline">{record.type}</Badge>
                                <code dir="ltr" className="font-mono">
                                  {record.name}
                                </code>
                                <code dir="ltr" className="font-mono">
                                  {record.value}
                                </code>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-sm text-muted-foreground">
                          Awaiting attachment to the hosting project. DNS
                          pointing records appear once attached.
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        {domain.state === "active" ? null : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={busyKey !== null}
                            onClick={() =>
                              runDetached(handleCheckDomain(domain))
                            }
                          >
                            Check again
                          </Button>
                        )}

                        {domain.reviewUrl ? (
                          <a
                            href={domain.reviewUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-sm font-medium underline underline-offset-4"
                          >
                            Open {domain.host}
                          </a>
                        ) : null}

                        {domain.state === "ready" ? (
                          <Button
                            type="button"
                            size="sm"
                            disabled={busyKey !== null}
                            onClick={() => runDetached(handleActivate(domain))}
                          >
                            Activate
                          </Button>
                        ) : null}
                      </div>
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      Read-only here; Core now serves an organization&apos;s
                      name only as its website.
                    </p>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
