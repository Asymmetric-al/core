"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { useMC } from "@asym/lib/mission-control/context";
import { PageShell } from "@asym/ui/components/primitives/page-shell";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, ButtonLink } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@asym/ui/components/shadcn/table";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useId, useRef, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";
import { toast } from "sonner";

import { runDetached } from "../../_lib/route-guards";
import { DomainOnboardingSection } from "./domain-onboarding-section";
import { EditSiteIdentityDialog } from "./edit-site-identity-dialog";
import {
  PUBLICATION_REACH_DEFAULT_QUERY_KEY,
  SITE_SETTINGS_QUERY_KEY,
  SiteSettingsError,
  UNAVAILABLE_TEXT,
  createSite,
  errorText,
  isInvalidNameError,
  isNoAccessError,
  loadPublicationReachDefault,
  loadSiteSettings,
  setDonorAccountName,
  setPublicationReachDefault,
  setSiteStatus,
  stripNameEdges,
} from "./site-settings-api";
import type { PublicationReachValue, SiteSummary } from "./site-settings-api";

const TITLE = "Sites";

const DESCRIPTION =
  "Create Sites, turn them off and on, and set the name donors see on their account.";

const NAME_DESCRIPTION = "Up to 160 characters.";

type Settle = () => Promise<void>;

function SitesNoAccess() {
  return (
    <PageShell title={TITLE} description={DESCRIPTION} density="compact">
      <Alert role="note">
        <AlertTitle>No access to Sites</AlertTitle>
        <AlertDescription>
          <p>
            Your active assignment can&apos;t manage Sites. Ask an administrator
            of this organization.
          </p>
          <div className="pt-2">
            <ButtonLink variant="outline" render={<Link href="/" />}>
              Go to home
            </ButtonLink>
          </div>
        </AlertDescription>
      </Alert>
    </PageShell>
  );
}

function SitesLoading() {
  const labelId = useId();

  return (
    <section
      aria-labelledby={labelId}
      aria-busy="true"
      className="flex max-w-4xl flex-col gap-3"
    >
      <p id={labelId} className="sr-only">
        Loading Sites…
      </p>
      <Skeleton className="h-9 w-full max-w-md" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-9 w-full" />
    </section>
  );
}

function SitesLoadFailed({
  onRetry,
  refreshing = false,
}: {
  onRetry: () => void;
  refreshing?: boolean;
}) {
  return (
    <div className="max-w-4xl">
      <Alert variant="destructive">
        <AlertTitle>
          {refreshing
            ? "Couldn’t refresh Sites. Showing the last loaded settings."
            : "Sites can't be loaded right now."}
        </AlertTitle>
        <AlertDescription>
          <div className="pt-2">
            <Button type="button" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          </div>
        </AlertDescription>
      </Alert>
    </div>
  );
}

function DonorAccountNameSection({
  stored,
  readAt,
  currentReadAt,
  onSettled,
}: {
  stored: string | null;
  readAt: number;
  currentReadAt: () => number;
  onSettled: Settle;
}) {
  const headingId = useId();
  const fieldId = useId();
  const descriptionId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<string | null>(null);

  const [committed, setCommitted] = useState<{
    name: string;
    readAt: number;
  } | null>(null);

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const inFlightRef = useRef(false);

  const committedName =
    committed && committed.readAt === readAt ? committed.name : null;

  const baseline = committedName ?? stored ?? "";
  const value = draft ?? baseline;
  const invalid = isInvalidNameError(error);
  const unchanged = stripNameEdges(value) === baseline;

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (inFlightRef.current) {
      return;
    }

    inFlightRef.current = true;
    const displayName = stripNameEdges(value);
    setDraft(displayName);
    setError(null);
    setPending(true);
    let saved: { name: string; readAt: number } | null = null;

    try {
      const brand = await setDonorAccountName(displayName);
      saved = { name: brand.display_name, readAt: currentReadAt() };
      toast.success(`Donor account name saved as ${brand.display_name}.`);
    } catch (error_) {
      setError(error_ instanceof Error ? error_ : new Error(UNAVAILABLE_TEXT));

      if (isInvalidNameError(error_)) {
        inputRef.current?.focus();
      }
    } finally {
      await onSettled();

      if (saved) {
        setCommitted(saved);
        setDraft((current) => (current === displayName ? null : current));
      }

      inFlightRef.current = false;
      setPending(false);
    }
  };

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="text-base font-semibold">
        <label htmlFor={fieldId}>Donor account name</label>
      </h2>
      <form
        onSubmit={(event) => runDetached(handleSubmit(event))}
        className="flex max-w-xl flex-col gap-3"
      >
        <Field data-invalid={invalid || undefined}>
          <div className="flex gap-2">
            <Input
              id={fieldId}
              ref={inputRef}
              value={value}
              autoComplete="off"
              aria-invalid={invalid || undefined}
              aria-describedby={
                invalid ? `${descriptionId} ${errorId}` : descriptionId
              }
              onChange={(event) => setDraft(event.target.value)}
            />
            <Button type="submit" disabled={pending || unchanged}>
              Save
            </Button>
          </div>
          <FieldDescription id={descriptionId}>
            Shown to donors on their account pages. Up to 160 characters.
          </FieldDescription>
          {invalid ? (
            <FieldError id={errorId}>{errorText(error)}</FieldError>
          ) : null}
        </Field>
        {error !== null && !invalid ? (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{errorText(error)}</AlertDescription>
          </Alert>
        ) : null}
      </form>
    </section>
  );
}

function CreateSiteDialog({
  open,
  onOpenChange,
  onSettled,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSettled: Settle;
}) {
  const fieldId = useId();
  const descriptionId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const inFlightRef = useRef(false);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const invalid = isInvalidNameError(error);

  const handleOpenChange = (next: boolean) => {
    if (!next && inFlightRef.current) {
      return;
    }

    if (!next) {
      setName("");
      setError(null);
    }

    onOpenChange(next);
  };

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (inFlightRef.current) {
      return;
    }

    inFlightRef.current = true;
    const stripped = stripNameEdges(name);
    setName(stripped);
    setError(null);
    setPending(true);
    let created = false;

    try {
      const site = await createSite(stripped);
      created = true;
      toast.success(`${site.name} was created.`);
    } catch (error_) {
      setError(error_ instanceof Error ? error_ : new Error(UNAVAILABLE_TEXT));

      if (isInvalidNameError(error_)) {
        inputRef.current?.focus();
      }
    } finally {
      await onSettled();
      inFlightRef.current = false;
      setPending(false);

      if (created) {
        setName("");
        onOpenChange(false);
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent initialFocus={inputRef}>
        <DialogHeader>
          <DialogTitle>Create a Site</DialogTitle>
          <DialogDescription>
            A new Site starts active, with no domain.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => runDetached(handleSubmit(event))}
          className="flex flex-col gap-4"
        >
          <Field data-invalid={invalid || undefined}>
            <FieldLabel htmlFor={fieldId}>Site name</FieldLabel>
            <Input
              id={fieldId}
              ref={inputRef}
              value={name}
              autoComplete="off"
              aria-invalid={invalid || undefined}
              aria-describedby={
                invalid ? `${descriptionId} ${errorId}` : descriptionId
              }
              onChange={(event) => setName(event.target.value)}
            />
            <FieldDescription id={descriptionId}>
              {NAME_DESCRIPTION}
            </FieldDescription>
            {invalid ? (
              <FieldError id={errorId}>{errorText(error)}</FieldError>
            ) : null}
          </Field>
          {error !== null && !invalid ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{errorText(error)}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => handleOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              Create Site
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeactivateSiteDialog({
  target,
  onClose,
  onSettled,
  finalFocus,
}: {
  target: SiteSummary | null;
  onClose: () => void;
  onSettled: Settle;
  finalFocus: () => HTMLElement | boolean;
}) {
  const inFlightRef = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const handleOpenChange = (next: boolean) => {
    if (next || inFlightRef.current) {
      return;
    }

    setError(null);
    onClose();
  };

  const handleDeactivate = async () => {
    if (inFlightRef.current || !target) {
      return;
    }

    inFlightRef.current = true;
    setError(null);
    setPending(true);
    let changed = false;

    try {
      const site = await setSiteStatus(target.id, "inactive");
      changed = true;
      toast.success(`${site.name} is now inactive.`);
    } catch (error_) {
      setError(error_ instanceof Error ? error_ : new Error(UNAVAILABLE_TEXT));
    } finally {
      await onSettled();
      inFlightRef.current = false;
      setPending(false);

      if (changed) {
        onClose();
      }
    }
  };

  return (
    <AlertDialog open={target !== null} onOpenChange={handleOpenChange}>
      <AlertDialogContent finalFocus={finalFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle>Deactivate {target?.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            While it&apos;s inactive, its pages aren&apos;t shown to visitors.
            You can reactivate it at any time, and its pages come back without
            republishing.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error === null ? null : (
          <Alert variant="destructive" role="alert">
            <AlertDescription>{errorText(error)}</AlertDescription>
          </Alert>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            disabled={pending}
            onClick={() => runDetached(handleDeactivate())}
          >
            Deactivate
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function SitesSection({
  sites,
  onSettled,
}: {
  sites: SiteSummary[];
  onSettled: Settle;
}) {
  const headingId = useId();
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<SiteSummary | null>(null);

  const [deactivateTarget, setDeactivateTarget] = useState<SiteSummary | null>(
    null,
  );

  const editRefs = useRef(new Map<string, HTMLButtonElement>());
  const lastEditTargetRef = useRef<string | null>(null);
  const [reactivating, setReactivating] = useState<string | null>(null);
  const [reactivateError, setReactivateError] = useState<Error | null>(null);
  const reactivateInFlightRef = useRef(false);
  const actionRefs = useRef(new Map<string, HTMLButtonElement>());
  const lastTargetRef = useRef<string | null>(null);

  const handleReactivate = async (site: SiteSummary) => {
    if (reactivateInFlightRef.current) {
      return;
    }

    reactivateInFlightRef.current = true;
    setReactivateError(null);
    setReactivating(site.id);

    try {
      const updated = await setSiteStatus(site.id, "active");
      toast.success(`${updated.name} is now active.`);
    } catch (error) {
      setReactivateError(
        error instanceof Error ? error : new Error(UNAVAILABLE_TEXT),
      );
    } finally {
      await onSettled();
      reactivateInFlightRef.current = false;
      setReactivating(null);
    }
  };

  const finalFocus = useCallback(() => {
    const id = lastTargetRef.current;

    return (id ? actionRefs.current.get(id) : undefined) ?? true;
  }, []);

  const editFinalFocus = useCallback(() => {
    const id = lastEditTargetRef.current;

    return (id ? editRefs.current.get(id) : undefined) ?? true;
  }, []);

  const createButton = (
    <Button type="button" onClick={() => setCreateOpen(true)}>
      Create Site
    </Button>
  );

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id={headingId} className="text-base font-semibold">
          All Sites
        </h2>
        {sites.length > 0 ? createButton : null}
      </div>
      {reactivateError === null ? null : (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{errorText(reactivateError)}</AlertDescription>
        </Alert>
      )}
      {sites.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>No Sites yet</EmptyTitle>
            <EmptyDescription>
              Create a Site to give your organization a public website.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>{createButton}</EmptyContent>
        </Empty>
      ) : (
        <div className="rounded-md border">
          <Table>
            <TableCaption className="sr-only">
              Sites in this organization
            </TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="max-sm:hidden">Domain</TableHead>
                <TableHead className="max-sm:hidden">Footer credit</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sites.map((site) => {
                const active = site.status === "active";

                return (
                  <TableRow key={site.id}>
                    <TableCell>
                      <span className="font-medium max-sm:whitespace-normal max-sm:wrap-anywhere">
                        {site.name}
                      </span>
                      <span className="mt-1 flex flex-col gap-0.5 text-xs whitespace-normal text-muted-foreground sm:hidden">
                        <span className="break-all">
                          {site.primary_domain === null
                            ? "No domain connected"
                            : `Domain ${site.primary_domain}`}
                        </span>
                        <span>
                          Footer credit {site.footer_credit ? "on" : "off"}
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1.5">
                        <Badge variant={active ? "secondary" : "outline"}>
                          {active ? "Active" : "Inactive"}
                        </Badge>
                        {site.is_default ? (
                          <Badge variant="outline">Default</Badge>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="max-sm:hidden">
                      {site.primary_domain ?? (
                        <span className="text-muted-foreground">
                          Not connected
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="max-sm:hidden">
                      <Badge
                        variant={site.footer_credit ? "secondary" : "outline"}
                      >
                        {site.footer_credit ? "On" : "Off"}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center justify-end gap-2 max-sm:flex-col max-sm:items-end">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          ref={(element) => {
                            if (element) {
                              editRefs.current.set(site.id, element);
                            } else {
                              editRefs.current.delete(site.id);
                            }
                          }}
                          onClick={() => {
                            lastEditTargetRef.current = site.id;
                            setEditTarget(site);
                          }}
                        >
                          Edit <span className="sr-only">{site.name}</span>
                        </Button>
                        {site.is_default ? (
                          <span className="text-sm text-muted-foreground">
                            Always active
                          </span>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={!active && reactivating !== null}
                            ref={(element) => {
                              if (element) {
                                actionRefs.current.set(site.id, element);
                              } else {
                                actionRefs.current.delete(site.id);
                              }
                            }}
                            onClick={() => {
                              if (active) {
                                lastTargetRef.current = site.id;
                                setDeactivateTarget(site);
                              } else {
                                runDetached(handleReactivate(site));
                              }
                            }}
                          >
                            {active ? "Deactivate" : "Reactivate"}{" "}
                            <span className="sr-only">{site.name}</span>
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
      <CreateSiteDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onSettled={onSettled}
      />
      <EditSiteIdentityDialog
        target={editTarget}
        onClose={() => setEditTarget(null)}
        onSettled={onSettled}
        finalFocus={editFinalFocus}
      />
      <DeactivateSiteDialog
        target={deactivateTarget}
        onClose={() => setDeactivateTarget(null)}
        onSettled={onSettled}
        finalFocus={finalFocus}
      />
    </section>
  );
}

function DefaultPublicationReachSection() {
  const queryClient = useQueryClient();
  const headingId = useId();
  const listedId = useId();
  const linkOnlyId = useId();
  const reasonId = useId();
  const reasonErrorId = useId();

  const reachQuery = useQuery({
    queryKey: PUBLICATION_REACH_DEFAULT_QUERY_KEY,
    queryFn: ({ signal }) => loadPublicationReachDefault(signal),
    retry: false,
  });

  const [selected, setSelected] = useState<PublicationReachValue | null>(null);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const effectiveReach = selected ?? reachQuery.data?.defaultReach ?? "";
  const formDisabled = pending || !reachQuery.isSuccess;

  const handleSubmit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (formDisabled) {
      return;
    }

    if (effectiveReach !== "listed" && effectiveReach !== "link_only") {
      setSubmitError("Choose Listed or Link only before updating.");

      return;
    }

    const trimmedReason = reason.trim();

    if (!trimmedReason) {
      setReasonError("Enter a reason for setting the default page visibility.");

      return;
    }

    setPending(true);
    setReasonError(null);
    setSubmitError(null);

    try {
      const saved = await setPublicationReachDefault(
        effectiveReach,
        trimmedReason,
      );

      setSelected(saved.defaultReach);
      setReason("");
      await queryClient.invalidateQueries({
        queryKey: PUBLICATION_REACH_DEFAULT_QUERY_KEY,
      });
      toast.success(
        `Default page visibility set to ${saved.defaultReach === "listed" ? "Listed" : "Link only"}.`,
      );
    } catch (error) {
      setSubmitError(errorText(error));
    } finally {
      setPending(false);
    }
  };

  let reachBadge: ReactNode = null;

  if (reachQuery.data?.defaultReach) {
    reachBadge = (
      <Badge variant="secondary">
        {reachQuery.data.defaultReach === "listed" ? "Listed" : "Link only"}
      </Badge>
    );
  } else if (reachQuery.isSuccess) {
    reachBadge = <Badge variant="outline">Not set</Badge>;
  }

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={headingId} className="text-base font-semibold">
          Default page visibility
        </h2>
        {reachBadge}
      </div>
      <p className="max-w-xl text-sm text-muted-foreground">
        Web Studio uses this default across your organization unless you choose
        a different option when publishing a page. Pages about workers marked
        Restricted or High risk can never be listed.
      </p>
      {reachQuery.isPending ? (
        <div
          role="status"
          aria-busy="true"
          className="flex max-w-xl flex-col gap-3"
        >
          <p className="sr-only">Loading default page visibility…</p>
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-9 w-full max-w-md" />
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-9 w-36" />
        </div>
      ) : (
        <>
          {reachQuery.isError ? (
            <div className="max-w-xl">
              <Alert variant="destructive" role="alert">
                <AlertDescription>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>Could not load the default page visibility.</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => runDetached(reachQuery.refetch())}
                    >
                      Retry
                    </Button>
                  </div>
                </AlertDescription>
              </Alert>
            </div>
          ) : null}
          <form
            noValidate
            onSubmit={(event) => runDetached(handleSubmit(event))}
            className="flex max-w-xl flex-col gap-4"
          >
            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm font-medium">
                How can people find published pages?
              </legend>
              <RadioGroup
                value={effectiveReach}
                onValueChange={(value) => {
                  if (value === "listed") {
                    setSelected("listed");
                    setSubmitError(null);
                  } else if (value === "link_only") {
                    setSelected("link_only");
                    setSubmitError(null);
                  }
                }}
              >
                <div className="flex items-start gap-2">
                  <RadioGroupItem
                    id={listedId}
                    value="listed"
                    disabled={formDisabled}
                  />
                  <Label htmlFor={listedId}>
                    Listed — pages can appear in directories and search results
                  </Label>
                </div>
                <div className="flex items-start gap-2">
                  <RadioGroupItem
                    id={linkOnlyId}
                    value="link_only"
                    disabled={formDisabled}
                  />
                  <Label htmlFor={linkOnlyId}>
                    Link only — anyone with the link can view and share the page
                  </Label>
                </div>
              </RadioGroup>
            </fieldset>
            <Field data-invalid={reasonError ? true : undefined}>
              <FieldLabel htmlFor={reasonId}>Reason</FieldLabel>
              <Textarea
                id={reasonId}
                value={reason}
                maxLength={500}
                disabled={formDisabled}
                aria-invalid={reasonError ? true : undefined}
                aria-describedby={reasonError ? reasonErrorId : undefined}
                onChange={(event) => {
                  setReason(event.target.value);

                  if (reasonError) {
                    setReasonError(null);
                  }
                }}
              />
              <FieldDescription>
                Recorded in the organization audit log. Up to 500 characters.
              </FieldDescription>
              {reasonError ? (
                <FieldError id={reasonErrorId}>{reasonError}</FieldError>
              ) : null}
            </Field>
            {submitError ? (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            ) : null}
            <div>
              <Button type="submit" disabled={formDisabled || !effectiveReach}>
                Set default visibility
              </Button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}

function SiteSettingsScreen({
  canSetDefaultReach,
}: {
  canSetDefaultReach: boolean;
}) {
  const queryClient = useQueryClient();

  const settings = useQuery({
    queryKey: SITE_SETTINGS_QUERY_KEY,
    queryFn: ({ signal }) => loadSiteSettings(signal),
    retry: false,
  });

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: SITE_SETTINGS_QUERY_KEY }),
    [queryClient],
  );

  const currentReadAt = useCallback(
    () =>
      queryClient.getQueryState(SITE_SETTINGS_QUERY_KEY)?.dataUpdatedAt ?? 0,
    [queryClient],
  );

  if (settings.isError && isNoAccessError(settings.error)) {
    return <SitesNoAccess />;
  }

  const transientFailure =
    settings.error instanceof TypeError ||
    (settings.error instanceof SiteSettingsError &&
      settings.error.status >= 500);

  let body: ReactNode;

  if (settings.isPending) {
    body = <SitesLoading />;
  } else if (!settings.data || (settings.isError && !transientFailure)) {
    body = <SitesLoadFailed onRetry={() => runDetached(settings.refetch())} />;
  } else {
    const stored = settings.data.brand?.display_name ?? null;
    body = (
      <div className="flex max-w-4xl flex-col gap-8">
        {settings.isRefetchError && (
          <SitesLoadFailed
            refreshing
            onRetry={() => runDetached(settings.refetch())}
          />
        )}
        <DonorAccountNameSection
          stored={stored}
          readAt={settings.dataUpdatedAt}
          currentReadAt={currentReadAt}
          onSettled={refresh}
        />
        <SitesSection sites={settings.data.sites} onSettled={refresh} />
        <DomainOnboardingSection
          sites={settings.data.sites}
          onSettled={refresh}
        />
        {canSetDefaultReach ? <DefaultPublicationReachSection /> : null}
      </div>
    );
  }

  return (
    <PageShell title={TITLE} description={DESCRIPTION} density="compact">
      {body}
    </PageShell>
  );
}

export default function SitesPage() {
  const { capabilities } = useMC();

  if (!capabilities.includes("sites.manage")) {
    return <SitesNoAccess />;
  }

  return (
    <SiteSettingsScreen
      canSetDefaultReach={capabilities.includes("safety.restrict_publication")}
    />
  );
}
