"use client";

import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import {
  FileClock,
  FileText,
  HandHeart,
  LayoutTemplate,
  Newspaper,
  Search,
  Target,
} from "lucide-react";
import { useId } from "react";

import { isNonZeroNumber } from "../../../../lib/value-guards";
import { WEB_STUDIO_COLLECTION_CONFIGS } from "../collections/config";
import {
  PagePublicationBadge,
  PagePublicationProvider,
} from "../collections/shared/list-workspace/page-publication";
import { NOT_SHOWN_LABEL } from "../collections/shared/page-publication-badge";
import { useStudioTemplates } from "../flows/studio-templates";
import { Link } from "../routing";
import { StudioLayout } from "../shell/studio-layout";
import { ViewerDate } from "../shell/viewer-date";
import { YourDocuments } from "./your-documents";

import type { DashboardDocumentPages } from "./dashboard-documents";
import type {
  WebStudioDashboardData,
  WebStudioDashboardRecent,
  WebStudioPagesToCheck,
  WebStudioTakenDown,
} from "./load-dashboard-data";
import type { ComponentType, ReactNode } from "react";

const CREATE_FLOWS = [
  {
    family: "standard",
    title: "New page",
    description: "About, events, campaigns",
    href: "/web-studio/pages/new-from-template",
    icon: FileText,
  },
  {
    family: "article",
    title: "New article",
    description: "A dated story or news item",
    href: "/web-studio/pages/new-from-template?template=article",
    icon: Newspaper,
  },
  {
    family: "missionary",
    title: "Giving page",
    description: "Support for a missionary",
    href: "/web-studio/pages/new-from-template?template=missionary-giving",
    icon: HandHeart,
  },
  {
    family: "project",
    title: "Project page",
    description: "Landing page for a fund",
    href: "/web-studio/pages/new-from-template?template=project",
    icon: Target,
  },
] as const;

/** What a row's count counts, for screen readers ("14 documents"). */
type CountUnit = { one: string; other: string };

const DOCUMENT_UNIT: CountUnit = { one: "document", other: "documents" };

const numberFormatter = new Intl.NumberFormat("en-US");

/** Recently updated documents show the day, in the viewer's time zone. */
const UPDATED_OPTIONS: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  year: "numeric",
};

function DashboardSection({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className={className}>
      <Card className="h-full">
        <CardHeader>
          <CardTitle>
            <h2 id={headingId}>{title}</h2>
          </CardTitle>
          {description ? (
            <CardDescription>{description}</CardDescription>
          ) : null}
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </section>
  );
}

function CreateFlows() {
  const templates = useStudioTemplates();

  const flows = CREATE_FLOWS.filter((flow) =>
    templates.some((template) => template.family === flow.family),
  );

  const headingId = useId();

  return (
    <section
      aria-labelledby={headingId}
      className="@container flex flex-col gap-3"
    >
      <h2 id={headingId} className="text-base font-semibold">
        Create
      </h2>
      <ul className="grid grid-cols-1 gap-3 @3xl:grid-cols-4">
        {flows.map((flow) => (
          <li key={flow.href} className="flex">
            <Item
              variant="outline"
              className="w-full"
              render={<Link href={flow.href} />}
            >
              <ItemMedia variant="icon">
                <flow.icon aria-hidden="true" />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle>{flow.title}</ItemTitle>
                <ItemDescription>{flow.description}</ItemDescription>
              </ItemContent>
            </Item>
          </li>
        ))}
      </ul>
    </section>
  );
}

function CollectionCount({
  total,
  editorsOnly = null,
  editorsOnlyFailed = false,
  unit,
}: {
  total: number | null;
  editorsOnly?: number | null;
  editorsOnlyFailed?: boolean;
  unit: CountUnit;
}) {
  if (total === null) {
    return (
      <span className="text-xs text-muted-foreground">Count unavailable</span>
    );
  }

  return (
    <span className="flex items-center gap-2">
      {editorsOnlyFailed ? (
        <span className="text-xs text-muted-foreground">
          Couldn’t check which are public
        </span>
      ) : null}
      {isNonZeroNumber(editorsOnly) ? (
        <Badge variant="info">
          {numberFormatter.format(editorsOnly)} editors only
        </Badge>
      ) : null}
      <span className="text-sm font-medium tabular-nums">
        {numberFormatter.format(total)}
        <span className="sr-only"> {total === 1 ? unit.one : unit.other}</span>
      </span>
    </span>
  );
}

/** One row style for every list inside a dashboard card. */
function DashboardRow({
  href,
  icon: Icon,
  title,
  description,
  badge,
  trailing,
}: {
  href: string;
  icon: ComponentType<{ className?: string }>;
  title: ReactNode;
  description: ReactNode;
  badge?: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <li className="flex">
      <Item size="sm" className="w-full" render={<Link href={href} />}>
        <ItemMedia>
          <Icon aria-hidden="true" className="size-4 text-muted-foreground" />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="w-full">{title}</ItemTitle>
          <ItemDescription className="truncate">{description}</ItemDescription>
          {badge}
        </ItemContent>
        {trailing !== undefined &&
        trailing !== null &&
        trailing !== false &&
        trailing !== "" &&
        trailing !== 0 ? (
          <ItemActions>{trailing}</ItemActions>
        ) : null}
      </Item>
    </li>
  );
}

function DirectoryGroup({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h3 id={headingId} className="text-xs font-medium text-muted-foreground">
        {label}
      </h3>
      <ul className="-mx-4 flex flex-col divide-y">{children}</ul>
    </section>
  );
}

function CollectionDirectory({
  groups,
}: {
  groups: WebStudioDashboardData["groups"];
}) {
  return (
    <div className="flex flex-col gap-6">
      {groups.map((group) => (
        <DirectoryGroup key={group.id} label={group.label}>
          {group.collections.map((collection) => (
            <DashboardRow
              key={collection.slug}
              href={collection.href}
              icon={WEB_STUDIO_COLLECTION_CONFIGS[collection.slug].icon}
              title={collection.title}
              description={collection.description}
              trailing={
                <CollectionCount
                  total={collection.total}
                  editorsOnly={collection.editorsOnly}
                  editorsOnlyFailed={collection.editorsOnlyFailed}
                  unit={DOCUMENT_UNIT}
                />
              }
            />
          ))}
        </DirectoryGroup>
      ))}
    </div>
  );
}

function PagesToCheck({ items, more, unchecked }: WebStudioPagesToCheck) {
  if (items.length === 0 && unchecked === "none") {
    return null;
  }

  return (
    <DashboardSection
      title="Pages to check"
      description="Published pages that visitors can’t see, or can’t give on, right now."
    >
      <div className="flex flex-col gap-3">
        {unchecked === "none" ? null : (
          <p className="text-sm text-muted-foreground">
            {unchecked === "all"
              ? "We couldn’t check whether visitors can see your published pages. Reload to try again."
              : "We couldn’t check some published pages. Reload to try again."}
          </p>
        )}
        {items.length > 0 ? (
          <ul className="-mx-4 flex flex-col divide-y">
            {items.map((page) => (
              <DashboardRow
                key={page.id}
                href={page.href}
                icon={WEB_STUDIO_COLLECTION_CONFIGS.pages.icon}
                title={<span className="truncate">{page.title}</span>}
                description={
                  page.visibility === "not_shown"
                    ? NOT_SHOWN_LABEL
                    : "Giving is off"
                }
              />
            ))}
          </ul>
        ) : null}
        {more > 0 ? (
          <p className="text-sm text-muted-foreground">
            {numberFormatter.format(more)} more. The Pages list shows what
            visitors get from each page.
          </p>
        ) : null}
      </div>
    </DashboardSection>
  );
}

function TakenDownForSafety({ items, more, failed }: WebStudioTakenDown) {
  if (items.length === 0 && more === 0 && !failed) {
    return null;
  }

  return (
    <DashboardSection
      title="Taken down for worker safety"
      description="These were public. They stay down until someone publishes them again."
    >
      <div className="flex flex-col gap-3">
        {failed ? (
          <p className="text-sm text-muted-foreground">
            We couldn’t check which pages were taken down. Reload to try again.
          </p>
        ) : null}
        {items.length > 0 ? (
          <ul className="-mx-4 flex flex-col divide-y">
            {items.map((item) => (
              <DashboardRow
                key={item.href}
                href={item.href}
                icon={WEB_STUDIO_COLLECTION_CONFIGS[item.collectionSlug].icon}
                title={<span className="truncate">{item.title}</span>}
                description={
                  <>
                    Taken down{" "}
                    <ViewerDate
                      value={item.takenDownAt}
                      options={UPDATED_OPTIONS}
                    />
                  </>
                }
                badge={
                  item.safetyHoldLifted ? (
                    <Badge variant="info">No longer held back</Badge>
                  ) : null
                }
              />
            ))}
          </ul>
        ) : null}
        {more > 0 ? (
          <p className="text-sm text-muted-foreground">
            {numberFormatter.format(more)} more. The Pages list marks each such
            page “Withdrawn automatically” or “Withdrawn”.
          </p>
        ) : null}
      </div>
    </DashboardSection>
  );
}

function RecentDocuments({
  recent,
  failedCollections,
}: {
  recent: WebStudioDashboardRecent[];
  failedCollections: number;
}) {
  if (recent.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <FileClock aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>
            {failedCollections
              ? "Recent documents could not load"
              : "No documents yet"}
          </EmptyTitle>
          <EmptyDescription>
            {failedCollections
              ? "Reload to try again."
              : "New and edited documents will show up here."}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <>
      {failedCollections > 0 ? (
        <p className="mb-3 text-sm text-muted-foreground">
          Some collections could not load. Reload to try again.
        </p>
      ) : null}
      <PagePublicationProvider
        pages={recent.filter((doc) => doc.collectionSlug === "pages")}
      >
        <ul className="-mx-4 flex flex-col divide-y">
          {recent.map((doc) => (
            <DashboardRow
              key={doc.href}
              href={doc.href}
              icon={WEB_STUDIO_COLLECTION_CONFIGS[doc.collectionSlug].icon}
              title={<span className="truncate">{doc.title}</span>}
              description={
                <>
                  {doc.collectionLabel}
                  <span aria-hidden="true"> · </span>
                  <ViewerDate value={doc.updatedAt} options={UPDATED_OPTIONS} />
                </>
              }
              trailing={
                doc.collectionSlug === "pages" ? (
                  <PagePublicationBadge id={doc.id} />
                ) : null
              }
            />
          ))}
        </ul>
      </PagePublicationProvider>
    </>
  );
}

/**
 * The Web Studio home: create flows, the collection directory (with the
 * stock admin lists this user may read), the user's pinned and recently
 * viewed documents, and the team's latest saved changes.
 */
export function WebStudioDashboard({
  data,
  initialPages,
}: {
  data: WebStudioDashboardData;
  initialPages?: DashboardDocumentPages;
}) {
  const pages = data.groups
    .flatMap((group) => group.collections)
    .find((collection) => collection.slug === "pages");

  return (
    <StudioLayout>
      <PageShell
        title="Web Studio"
        description="Create, edit and publish your public website."
        density="compact"
        actions={
          <>
            {pages ? (
              <Link
                href={pages.href}
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <Search aria-hidden="true" />
                Find a page
              </Link>
            ) : null}
            <Link
              href="/web-studio/templates"
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <LayoutTemplate aria-hidden="true" />
              Template gallery
            </Link>
          </>
        }
      >
        <div className="flex flex-col gap-8">
          <CreateFlows />

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-5 xl:items-start">
            <div className="flex flex-col gap-6 xl:col-span-2">
              <PagesToCheck {...data.pagesToCheck} />
              <TakenDownForSafety {...data.takenDown} />
              <YourDocuments initialPages={initialPages} />
              <DashboardSection
                title="Recently updated"
                description="The latest saved changes, across your team."
              >
                <RecentDocuments
                  recent={data.recent}
                  failedCollections={data.recentFailedCollections}
                />
              </DashboardSection>
            </div>
            <DashboardSection
              title="Collections"
              description="Everything in Web Studio, by area."
              className="xl:col-span-3"
            >
              <CollectionDirectory groups={data.groups} />
            </DashboardSection>
          </div>
        </div>
      </PageShell>
    </StudioLayout>
  );
}
