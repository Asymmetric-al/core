"use client";

import { registerUnsavedWork } from "@asym/database/unsaved-work";
import { appPathname } from "@asym/database/document-reload";
import {
  readLoadFailure,
  useListLoadOptions,
} from "@asym/database/load-failure";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { focusIsLost, focusOn, pageHeading } from "@asym/ui/hooks";
import { useConfig } from "@payloadcms/ui";
import { useForm, useSelector } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";
import { formatAdminURL } from "payload/shared";
import {
  Suspense,
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { z } from "zod";

import { runDetached } from "../../../../lib/detached";
import { pageAddressFromParts } from "../../../cms/page-address";
import { FOLDER_UUID_PATTERN } from "../../../cms/folders/name-rules";
import { normalizeWebAddressSegment } from "../../../cms/web-address";
import { WEB_STUDIO_COLLECTION_CONFIGS } from "../collections/config";
import { rememberEditorFocus } from "../shell/web-studio-open-created";
import { DocumentLeaveGuard } from "../collections/shared/document-workspace/document-leave-guard";
import { usePagePublication } from "../collections/shared/list-workspace/page-publication";
import { ArticleDateInput } from "../pages/document/ArticleDateField";
import { ParentPagePicker } from "../pages/shared/ParentPagePicker";
import { useSitePages } from "../pages/shared/use-site-pages";
import { useRouter, useSearchParams } from "../routing";
import { useTemplateRetry } from "../shell/web-studio-document-create";
import { useWebStudioRefusalNotice } from "../shell/web-studio-refusal-notice";
import { useStudioSites } from "../sites/studio-sites";
import { slugFromTitle } from "./slug";
import {
  StudioFieldError,
  StudioFlowFieldNote,
  StudioFlowFrame,
  StudioRequiredLabel,
  StudioSelectField,
  describedBy,
  studioFieldErrorId,
  useStudioFieldErrors,
} from "./studio-flow-frame";
import { StudioFlowLoading } from "./studio-flow-loading";
import {
  FOLDER_RETRY_ID,
  NewPageFolderLine,
  useNewPageFolder,
} from "./new-page-folder";
import { fetchStudioFunds } from "./studio-funds";
import {
  fetchStudioMissionaries,
  studioMissionaryOptions,
} from "./studio-missionaries";
import {
  STUDIO_TEMPLATES,
  StudioTemplateField,
  useStudioTemplates,
} from "./studio-templates";
import { buildWebStudioCreateFromTemplateUrl } from "./web-studio-create-api";

const formSchema = z.object({
  articleDate: z.string(),
  title: z.string().min(1, "Enter a title."),
  slug: z.string().min(1, "Enter a URL slug."),
});

const FIELD_IDS = {
  template: "page-template",
  site: "page-site",
  parentPage: "page-parent",
  reference: "page-reference",
  title: "title",
  slug: "slug",
} as const;

export const NO_SITE_NOTE =
  "This organization has no website in Web Studio yet, so pages cannot be created.";

type LoadFailurePair = {
  blocking: Error | null;
  retained: Error | null;
};

const RETAINED_REFERENCE_NOTE = {
  missionary:
    "Couldn't refresh the missionary directory. The choices shown may be out of date.",
  project: "Couldn't refresh funds. The choices shown may be out of date.",
} as const;

type ChoiceQuery = Pick<UseQueryResult, "isFetching" | "refetch">;

function elementById(doc: Document, id: string): HTMLElement | null {
  return doc.querySelector<HTMLElement>(
    `[id="${id.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"]`,
  );
}

function popupOf(trigger: Element | null): HTMLElement | null {
  if (!trigger) {
    return null;
  }

  const popupId = trigger.getAttribute("aria-controls");

  return popupId ? elementById(trigger.ownerDocument, popupId) : null;
}

function choiceFocusHolder(fieldId: string): HTMLElement | null {
  const active = document.activeElement;

  if (!(active instanceof HTMLElement)) {
    return null;
  }

  if (active.id === fieldId) {
    return active;
  }

  const trigger = elementById(document, fieldId);

  return popupOf(trigger)?.contains(active) ? trigger : null;
}

function viewOwnsChoiceFocus(
  view: HTMLElement,
  fieldId: string,
  active: Element | null,
): boolean {
  if (!active) {
    return false;
  }

  if (view.contains(active)) {
    return true;
  }

  const trigger = elementById(view.ownerDocument, fieldId);

  return Boolean(
    trigger && view.contains(trigger) && popupOf(trigger)?.contains(active),
  );
}

function useChoiceHandoff(fieldId: string, disabled: boolean) {
  const removedFrom = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!disabled) {
      return;
    }

    const holder = choiceFocusHolder(fieldId);

    if (holder) {
      focusOn(pageHeading(holder));
    }
  }, [disabled, fieldId]);

  useLayoutEffect(() => {
    const from = removedFrom.current;

    if (!from) {
      return;
    }

    if (
      focusIsLost() &&
      !(
        (!disabled && focusOn(elementById(from.ownerDocument, fieldId))) ||
        focusOn(pageHeading(from))
      )
    ) {
      return;
    }

    removedFrom.current = null;
  });

  return useCallback(
    (view: HTMLElement | null): (() => void) | undefined => {
      if (!view) {
        return undefined;
      }

      return () => {
        if (viewOwnsChoiceFocus(view, fieldId, document.activeElement)) {
          removedFrom.current = view.parentElement;
        }
      };
    },
    [fieldId],
  );
}

function RefreshChoices({
  ref,
  message,
  label,
  query,
}: {
  ref: React.Ref<HTMLDivElement>;
  message: string;
  label: string;
  query: ChoiceQuery;
}) {
  return (
    <div ref={ref} role="status" className="flex flex-wrap items-center gap-2">
      <StudioFlowFieldNote tone="error">{message}</StudioFlowFieldNote>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={query.isFetching}
        focusableWhenDisabled
        onClick={() => {
          if (!query.isFetching) {
            runDetached(query.refetch({ cancelRefetch: false }));
          }
        }}
      >
        {label}
      </Button>
    </div>
  );
}

function referencePickerNote({
  family,
  failure,
  query,
  noticeRef,
}: {
  family: "missionary" | "project";
  failure: LoadFailurePair;
  query: ChoiceQuery;
  noticeRef: React.Ref<HTMLDivElement>;
}): React.ReactNode {
  if (failure.blocking) {
    return (
      <StudioFlowFieldNote tone="error">
        {failure.blocking.message}
      </StudioFlowFieldNote>
    );
  }

  if (failure.retained) {
    return (
      <RefreshChoices
        ref={noticeRef}
        message={RETAINED_REFERENCE_NOTE[family]}
        label={family === "missionary" ? "Retry missionaries" : "Retry funds"}
        query={query}
      />
    );
  }

  return null;
}

const draftResponseSchema = z.object({
  id: z.union([z.string(), z.number()]),
  collectionSlug: z.string(),
});

const draftRefusalSchema = z.object({
  code: z.string().optional().catch(undefined),
  error: z.string().optional().catch(undefined),
  errors: z
    .array(z.object({ message: z.string() }))
    .optional()
    .catch(undefined),
  fieldErrors: z
    .object({
      slug: z.array(z.string()).optional(),
      parentPage: z.array(z.string()).optional(),
    })
    .optional()
    .catch(undefined),
});

function StandardPageFromTemplateViewContent({ reset }: { reset: () => void }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const templateParam = searchParams.get("template") ?? "";
  const missionaryParam = searchParams.get("missionaryId") ?? "";
  const rawFolderParam = searchParams.get("folder") ?? "";
  const rawSiteParam = searchParams.get("site") ?? "";

  const folderParam = FOLDER_UUID_PATTERN.test(rawFolderParam)
    ? rawFolderParam
    : null;

  const siteParam = FOLDER_UUID_PATTERN.test(rawSiteParam) ? rawSiteParam : "";
  const openRefusal = useWebStudioRefusalNotice();
  const retryMessage = useTemplateRetry();
  const retry = Boolean(retryMessage);
  const submitButton = useRef<HTMLButtonElement>(null);
  const restoreSubmit = useRef(false);

  const [submittedReference, setSubmittedReference] = useState<{
    value: string;
    label: string;
  } | null>(null);

  const [submitError, setSubmitError] = useState<string | null>(null);
  const [chosenTemplateId, setChosenTemplateId] = useState("");
  const [chosenSite, setChosenSite] = useState(siteParam);
  const [chosenParent, setChosenParent] = useState<string | null>(null);
  const [parentPickerOpened, setParentPickerOpened] = useState(false);
  const [reference, setReference] = useState(missionaryParam);
  const [slugEdited, setSlugEdited] = useState(false);
  const [savedPath, setSavedPath] = useState<string | null>(null);
  const isCreated = savedPath !== null;

  useLayoutEffect(() => {
    if (isCreated) {
      return reset;
    }

    return () => undefined;
  }, [isCreated, reset]);

  const fieldErrors = useStudioFieldErrors(FIELD_IDS);
  const templates = useStudioTemplates();
  const preselected = templates.find((item) => item.id === templateParam);

  const template =
    preselected ?? templates.find((item) => item.id === chosenTemplateId);

  const templateId = template?.id ?? "";

  const unavailable =
    !template && STUDIO_TEMPLATES.some((item) => item.id === templateParam)
      ? "This template is unavailable right now. Choose another template or try again later."
      : null;

  const family = template?.family ?? "standard";
  const article = family === "article";
  const ordinary = family === "standard" || article;
  const title = article ? "New article" : "New page";

  const [today] = useState(() =>
    new Intl.DateTimeFormat("sv-SE").format(new Date()),
  );

  const sites = useStudioSites();

  const sitesFailure = readLoadFailure(sites.error, {
    hasRows: sites.data !== undefined,
  });

  const sitesData = sitesFailure.blocking ? undefined : sites.data;
  const [onlySite] = sitesData ?? [];

  const defaultSiteId = sitesData?.length === 1 && onlySite ? onlySite.id : "";

  const activeChosenSite = sitesData?.some((site) => site.id === chosenSite)
    ? chosenSite
    : "";

  const siteId = activeChosenSite || defaultSiteId;

  const folder = useNewPageFolder({
    noun: article ? "article" : "page",
    folderId: ordinary ? folderParam : null,
    folderSiteId: siteParam || siteId,
    chosenSiteId: siteId,
  });

  const noSite = sitesData !== undefined && sitesData.length === 0;
  const siteDisabled = sitesFailure.blocking !== null || noSite;
  const siteHandoff = useChoiceHandoff(FIELD_IDS.site, siteDisabled);

  const sitePages = useSitePages(
    ordinary && siteId && (parentPickerOpened || Boolean(chosenParent))
      ? siteId
      : null,
  );

  const activeParentDoc = useMemo(() => {
    if (!chosenParent) {
      return null;
    }

    const target = chosenParent.toLowerCase();

    return (
      (sitePages.data ?? []).find((page) => page.id.toLowerCase() === target) ??
      null
    );
  }, [chosenParent, sitePages.data]);

  const activeParent = activeParentDoc?.id ?? null;

  const parentPublicationRows = useMemo(
    () =>
      activeParent
        ? [
            {
              id: activeParent,
              updatedAt: activeParentDoc?.updatedAt ?? null,
            },
          ]
        : [],
    [activeParent, activeParentDoc?.updatedAt],
  );

  const parentPublication = usePagePublication(parentPublicationRows);

  const parentLivePath =
    activeParent && parentPublication.status === "ready"
      ? (parentPublication.paths?.[activeParent.toLowerCase()] ?? null)
      : null;

  const missionaries = useQuery({
    ...useListLoadOptions(["web-studio", "admin-missionaries"]),
    queryKey: ["web-studio", "admin-missionaries"],
    queryFn: ({ signal }) => fetchStudioMissionaries(signal),
    enabled: family === "missionary",
  });

  const funds = useQuery({
    ...useListLoadOptions(["web-studio", "admin-funds"]),
    queryKey: ["web-studio", "admin-funds"],
    queryFn: ({ signal }) => fetchStudioFunds(signal),
    enabled: family === "project",
  });

  const missionariesFailure = readLoadFailure(missionaries.error, {
    hasRows: missionaries.data !== undefined,
  });

  const fundsFailure = readLoadFailure(funds.error, {
    hasRows: funds.data !== undefined,
  });

  const missionariesData = missionariesFailure.blocking
    ? undefined
    : missionaries.data;

  const fundsData = fundsFailure.blocking ? undefined : funds.data;

  const referenceReady =
    ordinary ||
    (family === "missionary"
      ? missionariesData !== undefined
      : fundsData !== undefined);

  const referenceDisabled = !referenceReady;

  const referenceNotice = useChoiceHandoff(
    FIELD_IDS.reference,
    referenceDisabled,
  );

  const referenceOptions =
    family === "missionary"
      ? studioMissionaryOptions(missionariesData ?? [])
      : (fundsData ?? []).map((fund) => ({
          value: fund.id,
          label: fund.name?.trim() || fund.id,
        }));

  const currentReference = referenceOptions.find(
    (option) => option.value === reference,
  );

  const activeReference = currentReference?.value ?? "";

  const {
    config: { routes },
  } = useConfig();

  const createUrl = useMemo(
    () =>
      buildWebStudioCreateFromTemplateUrl({
        apiRoute: routes.api,
      }),
    [routes.api],
  );

  const newSubmission = (value: z.input<typeof formSchema>) => {
    const parsed = formSchema.safeParse(value);

    const titleIssue = parsed.success
      ? undefined
      : parsed.error.issues.find((issue) => issue.path[0] === "title")?.message;

    const slugIssue = parsed.success
      ? undefined
      : parsed.error.issues.find((issue) => issue.path[0] === "slug")?.message;

    let referenceError: string | undefined;

    if (!ordinary && !activeReference) {
      referenceError =
        family === "missionary" ? "Choose a missionary." : "Choose a fund.";
    }

    const valid = fieldErrors.report({
      template: template ? undefined : "Choose a template to start from.",
      site: siteId ? undefined : "Choose a website for this page.",
      reference: referenceError,
      title: ordinary ? titleIssue : undefined,
      slug: ordinary ? slugIssue : undefined,
    });

    if (!valid || !template || (ordinary && !parsed.success)) {
      return null;
    }

    let targetPayload:
      | {
          title: string;
          slug: string;
          family: "article" | "standard";
          articleDate?: string | null;
          parentPage?: string;
        }
      | { missionaryId: string }
      | { fundId: string };

    if (ordinary) {
      targetPayload = {
        title: value.title,
        slug: value.slug,
        family,
        articleDate: article ? value.articleDate || null : undefined,
        ...(activeParent ? { parentPage: activeParent } : undefined),
      };
    } else if (family === "missionary") {
      targetPayload = { missionaryId: activeReference };
    } else {
      targetPayload = { fundId: activeReference };
    }

    return {
      data: {
        starterKey: template.templateKey,
        site: siteId,
        ...targetPayload,
      },
      destination: folder?.destination,
    };
  };

  type Submission = NonNullable<ReturnType<typeof newSubmission>>;

  const submission = useRef<Submission | null>(null);

  async function createDraft(first: Submission) {
    let sent = first;
    let retried = false;

    for (;;) {
      submission.current = sent;
      const { data, destination } = sent;

      const response = await fetch(createUrl, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...data,
          folderId: destination?.folderId,
          expectedGeneration: destination?.expectedGeneration,
        }),
      }).catch(() => null);

      if (!response) {
        return null;
      }

      const answer = await readJsonBody(response);

      if (
        !destination ||
        !folder ||
        answer.status !== 409 ||
        draftRefusalSchema.safeParse(answer.body).data?.code !==
          "folder_generation_changed"
      ) {
        return answer;
      }

      const refreshed = await folder.checkAgain();

      if (
        retried ||
        !refreshed ||
        refreshed.folderId !== destination.folderId ||
        refreshed.path !== destination.path ||
        refreshed.expectedGeneration === destination.expectedGeneration
      ) {
        return answer;
      }

      retried = true;
      sent = { data, destination: refreshed };
    }
  }

  const form = useForm({
    defaultValues: {
      title: "",
      slug: "",
      articleDate: today,
    },
    onSubmit: async ({ value }) => {
      setSubmitError(null);
      const sent = retry ? submission.current : newSubmission(value);

      if (sent === null) {
        return;
      }

      if (!retry) {
        setSubmittedReference(currentReference ?? null);
      }

      const result = await createDraft(sent);

      if (!result) {
        setSubmitError(
          "Unable to create draft. Check your connection and try again.",
        );

        return;
      }

      const { ok, status, body } = result;

      if (!ok) {
        if (status === 404 && folder?.destination) {
          await folder.checkAgain();
        }

        const refusal = draftRefusalSchema.safeParse(body).data;
        const slug = refusal?.fieldErrors?.slug?.[0];
        const parentError = refusal?.fieldErrors?.parentPage?.[0];

        if ((slug || parentError) && ordinary) {
          fieldErrors.report({ slug, parentPage: parentError });

          if (
            refusal?.error &&
            refusal.error !== slug &&
            refusal.error !== parentError
          ) {
            setSubmitError(refusal.error);
          }

          return;
        }

        setSubmitError(
          refusal?.error ??
            refusal?.errors?.[0]?.message ??
            slug ??
            parentError ??
            "Create failed",
        );

        return;
      }

      const draft = draftResponseSchema.safeParse(body).data;

      if (draft && draft.id !== 0 && draft.id !== "" && draft.collectionSlug) {
        rememberEditorFocus(draft.id);

        const path = appPathname(
          formatAdminURL({
            adminRoute: routes.admin,
            path: `/collections/${draft.collectionSlug}/${draft.id}`,
          }),
        );

        setSavedPath(path);
        router.push(path);
      }
    },
  });

  const submitting = useSelector(form.store, (state) => state.isSubmitting);
  const isSubmitting = submitting || isCreated;

  const hasTypedText = useSelector(form.store, ({ values }) =>
    Boolean(values.title.trim() || values.slug.trim()),
  );

  const isUnsaved = !isCreated && (retry || isSubmitting || hasTypedText);

  useLayoutEffect(() => registerUnsavedWork(() => isUnsaved), [isUnsaved]);

  useLayoutEffect(() => {
    if (isSubmitting || openRefusal !== null) {
      return;
    }

    const restore = restoreSubmit.current;
    restoreSubmit.current = false;
    const button = submitButton.current;
    const focused = document.activeElement;

    const leavingNotice =
      retry && Boolean(focused?.closest('[role="alertdialog"]'));

    const leavingField = Boolean(focused?.matches(":disabled"));

    if (
      (restore || retry) &&
      (focusIsLost() || leavingNotice || leavingField) &&
      !focusOn(button)
    ) {
      const retryFolder = elementById(document, FOLDER_RETRY_ID);

      if (!focusOn(retryFolder)) {
        focusOn(pageHeading(button));
      }
    }
  }, [retry, isSubmitting, openRefusal]);

  let siteFieldNote = null;

  if (sitesFailure.blocking) {
    siteFieldNote = (
      <StudioFlowFieldNote tone="error">
        {sitesFailure.blocking.message}
      </StudioFlowFieldNote>
    );
  } else if (sitesFailure.retained) {
    siteFieldNote = (
      <RefreshChoices
        ref={siteHandoff}
        message="Couldn't refresh the websites. The choices shown may be out of date."
        label="Retry websites"
        query={sites}
      />
    );
  } else if (noSite) {
    siteFieldNote = <StudioFlowFieldNote>{NO_SITE_NOTE}</StudioFlowFieldNote>;
  }

  return (
    <StudioFlowFrame
      sectionLabel={WEB_STUDIO_COLLECTION_CONFIGS.pages.sectionLabel}
      currentLabel={title}
      title={title}
      description={
        article
          ? "The date appears above the title when you publish."
          : "A template is copied once. Later changes to it don't change your page."
      }
      cancelHref={
        folderParam
          ? `/web-studio/collections/pages?folder=${encodeURIComponent(folderParam)}${
              siteParam ? `&site=${encodeURIComponent(siteParam)}` : ""
            }`
          : "/web-studio/collections/pages"
      }
      error={retryMessage ?? submitError ?? unavailable}
      savedPath={savedPath}
      submitRef={submitButton}
      submitLabel={retry ? "Try again" : "Create draft"}
      isSubmitting={isSubmitting}
      canSubmit={
        retry ||
        (Boolean(template) &&
          !noSite &&
          !folder?.blocked &&
          !sites.isPending &&
          sitesData !== undefined &&
          referenceReady)
      }
      onSubmit={(e) => {
        e.preventDefault();

        if (
          isCreated ||
          form.state.isSubmitting ||
          (!retry && (!referenceReady || folder?.blocked))
        ) {
          return;
        }

        restoreSubmit.current = document.activeElement === submitButton.current;
        runDetached(form.handleSubmit());
      }}
    >
      <DocumentLeaveGuard isUnsaved={isUnsaved} />
      {article ? null : (
        <StudioTemplateField
          id={FIELD_IDS.template}
          disabled={retry || isSubmitting}
          preselectedTemplateId={templateParam}
          value={templateId}
          onValueChange={(id) => {
            setChosenTemplateId(id);
            setReference("");
            fieldErrors.clear("template");
          }}
          galleryHref="/web-studio/templates"
          error={fieldErrors.errors.template}
        />
      )}
      {defaultSiteId ? siteFieldNote : null}
      {sites.isPending || defaultSiteId ? null : (
        <StudioSelectField
          ref={siteHandoff}
          id={FIELD_IDS.site}
          label="Website"
          items={(sitesData ?? []).map(({ id, label }) => ({
            value: id,
            label,
          }))}
          value={siteId}
          onValueChange={(id) => {
            setChosenSite(id);
            setChosenParent(null);
            fieldErrors.clear("site");
            fieldErrors.clear("parentPage");
          }}
          required
          error={fieldErrors.errors.site}
          disabled={siteDisabled || retry || isSubmitting}
          placeholder="Choose a website"
        >
          {siteFieldNote}
        </StudioSelectField>
      )}
      {ordinary ? (
        <>
          <Field
            data-invalid={fieldErrors.errors.parentPage ? true : undefined}
          >
            <FieldLabel
              id={`${FIELD_IDS.parentPage}-label`}
              htmlFor={FIELD_IDS.parentPage}
            >
              Where should this page go?
            </FieldLabel>
            <ParentPagePicker
              id={FIELD_IDS.parentPage}
              value={activeParent}
              pages={sitePages.data ?? []}
              loading={sitePages.isFetching}
              loadError={
                sitePages.isError ? "Couldn’t load the website’s pages." : null
              }
              onRetryLoad={() => runDetached(sitePages.refetch())}
              disabled={!siteId || retry || isSubmitting}
              invalid={Boolean(fieldErrors.errors.parentPage)}
              aria-labelledby={`${FIELD_IDS.parentPage}-label`}
              aria-describedby={describedBy(
                fieldErrors.errors.parentPage &&
                  studioFieldErrorId(FIELD_IDS.parentPage),
              )}
              onOpenChange={(open) => {
                if (open) {
                  setParentPickerOpened(true);
                }
              }}
              onChange={(nextParent) => {
                setChosenParent(nextParent);
                fieldErrors.clear("parentPage");
              }}
            />
            <StudioFieldError
              fieldId={FIELD_IDS.parentPage}
              message={fieldErrors.errors.parentPage}
            />
          </Field>
          <form.Field name="title">
            {(field) => (
              <Field data-invalid={fieldErrors.errors.title ? true : undefined}>
                <FieldLabel htmlFor={FIELD_IDS.title}>
                  <StudioRequiredLabel>Title</StudioRequiredLabel>
                </FieldLabel>
                <Input
                  id={FIELD_IDS.title}
                  required
                  disabled={retry}
                  readOnly={isSubmitting}
                  aria-invalid={fieldErrors.errors.title ? true : undefined}
                  aria-describedby={describedBy(
                    fieldErrors.errors.title &&
                      studioFieldErrorId(FIELD_IDS.title),
                  )}
                  value={field.state.value}
                  onChange={(e) => {
                    field.handleChange(e.target.value);
                    fieldErrors.clear("title");

                    if (!slugEdited) {
                      const slug = slugFromTitle(e.target.value);
                      form.setFieldValue("slug", slug);

                      if (slug) {
                        fieldErrors.clear("slug");
                      }
                    }
                  }}
                  onBlur={field.handleBlur}
                  placeholder="e.g. About us"
                  autoComplete="off"
                />
                <StudioFieldError
                  fieldId={FIELD_IDS.title}
                  message={fieldErrors.errors.title}
                />
              </Field>
            )}
          </form.Field>
          <form.Field name="slug">
            {(field) => (
              <Field data-invalid={fieldErrors.errors.slug ? true : undefined}>
                <FieldLabel htmlFor={FIELD_IDS.slug}>
                  <StudioRequiredLabel>URL slug</StudioRequiredLabel>
                </FieldLabel>
                <Input
                  id={FIELD_IDS.slug}
                  required
                  disabled={retry}
                  readOnly={isSubmitting}
                  aria-invalid={fieldErrors.errors.slug ? true : undefined}
                  value={field.state.value}
                  onChange={(e) => {
                    setSlugEdited(true);
                    field.handleChange(e.target.value);
                    fieldErrors.clear("slug");
                  }}
                  onBlur={field.handleBlur}
                  placeholder="e.g. about-us"
                  autoComplete="off"
                  aria-describedby={describedBy(
                    "slug-description",
                    fieldErrors.errors.slug &&
                      studioFieldErrorId(FIELD_IDS.slug),
                  )}
                />
                <FieldDescription id="slug-description">
                  The page address, suggested from the title.
                  {(() => {
                    const normalized = normalizeWebAddressSegment(
                      field.state.value,
                    );

                    if (!activeParent) {
                      const fullAddress = normalized
                        ? pageAddressFromParts(normalized, null)
                        : null;

                      return fullAddress ? (
                        <span className="mt-1 block break-all">
                          Web address: {fullAddress}
                        </span>
                      ) : null;
                    }

                    if (parentPublication.status === "loading") {
                      return (
                        <span className="mt-1 block">
                          Checking the full address…
                        </span>
                      );
                    }

                    if (parentPublication.status === "unavailable") {
                      return (
                        <span className="mt-1 block">
                          Couldn’t check the parent page’s live address.
                        </span>
                      );
                    }

                    if (!parentLivePath) {
                      const label = activeParentDoc?.title.trim()
                        ? `“${activeParentDoc.title.trim()}”`
                        : "the parent page";

                      return (
                        <span className="mt-1 block wrap-anywhere">
                          Publish {label} first before publishing this page.
                        </span>
                      );
                    }

                    const fullAddress = normalized
                      ? pageAddressFromParts(normalized, parentLivePath)
                      : null;

                    return fullAddress ? (
                      <span className="mt-1 block break-all">
                        Web address: {fullAddress}
                      </span>
                    ) : null;
                  })()}
                </FieldDescription>
                <StudioFieldError
                  fieldId={FIELD_IDS.slug}
                  message={fieldErrors.errors.slug}
                />
              </Field>
            )}
          </form.Field>
          {article ? (
            <form.Field name="articleDate">
              {(field) => (
                <ArticleDateInput
                  id="article-date"
                  value={field.state.value}
                  disabled={retry}
                  readOnly={isSubmitting}
                  onChange={(event) => field.handleChange(event.target.value)}
                  onBlur={field.handleBlur}
                />
              )}
            </form.Field>
          ) : null}
          {folder ? (
            <NewPageFolderLine
              folder={folder}
              submitRef={submitButton}
              disabled={retry || isSubmitting}
            />
          ) : null}
        </>
      ) : (
        <StudioSelectField
          id={FIELD_IDS.reference}
          label={family === "missionary" ? "Missionary" : "Fund"}
          items={
            retry && submittedReference
              ? [submittedReference]
              : referenceOptions
          }
          value={
            retry && submittedReference
              ? submittedReference.value
              : activeReference
          }
          onValueChange={(id) => {
            setReference(id);
            fieldErrors.clear("reference");
          }}
          required
          error={fieldErrors.errors.reference}
          disabled={referenceDisabled || retry || isSubmitting}
          placeholder={
            family === "missionary" ? "Choose a missionary" : "Choose a fund"
          }
        >
          {referencePickerNote({
            family,
            noticeRef: referenceNotice,
            failure:
              family === "missionary" ? missionariesFailure : fundsFailure,
            query: family === "missionary" ? missionaries : funds,
          })}
        </StudioSelectField>
      )}
    </StudioFlowFrame>
  );
}

export function StandardPageFromTemplateView() {
  const [visit, reset] = useReducer((previous: number) => previous + 1, 0);

  return (
    <Suspense fallback={<StudioFlowLoading />}>
      <StandardPageFromTemplateViewContent key={visit} reset={reset} />
    </Suspense>
  );
}
