import { isLexicalObject } from "@asym/lib/cms/public-page-renderer";

import { renderPageProse } from "./page-prose";
import type {
  CallToActionBlockData,
  CardsBlockData,
  FaqBlockData,
  parseGalleryBlock,
  HeroBlockData,
  ImpactStatsBlockData,
  MediaFeatureBlockData,
  RichTextBlockData,
  TestimonialBlockData,
} from "./block-data";
import type { PublicBlockSurface } from "./surface";

export interface PublicBlockSectionProps<TData> {
  data: TData;
  surface: PublicBlockSurface;
  blockKey: string;
}

export function HeroSection({
  data,
  surface,
}: PublicBlockSectionProps<HeroBlockData>) {
  const image = surface.renderMedia({
    media: data.backgroundImage,
    releaseImage: data.releaseImage,
    slot: "banner",
  });

  return (
    <section className="overflow-hidden rounded-lg border border-border bg-card">
      {image}
      <div className="space-y-4 p-6">
        {data.eyebrow ? (
          <p className="text-sm font-medium text-muted-foreground">
            {data.eyebrow}
          </p>
        ) : null}
        {data.headline ? (
          <h2 className="text-3xl font-semibold tracking-tight">
            {data.headline}
          </h2>
        ) : null}
        {data.subheading ? (
          <p className="max-w-3xl text-muted-foreground">{data.subheading}</p>
        ) : null}
        {data.primaryAction
          ? surface.renderAction({
              ...data.primaryAction,
              emphasis: "primary",
              openInNewTab: false,
            })
          : null}
      </div>
    </section>
  );
}

export function RichTextSection({
  data,
  surface,
  blockKey,
}: PublicBlockSectionProps<RichTextBlockData>) {
  const content = data.body;

  const body = isLexicalObject(content)
    ? renderPageProse(content, blockKey, surface.renderVideo)
    : null;

  return (
    <section className="rounded-lg border border-border bg-card p-6">
      {data.heading ? (
        <h2 className="mb-4 text-2xl font-semibold tracking-tight">
          {data.heading}
        </h2>
      ) : null}
      {body ? <div className="prose prose-zinc max-w-none">{body}</div> : null}
    </section>
  );
}

export function GallerySection({
  data,
  surface,
}: PublicBlockSectionProps<ReturnType<typeof parseGalleryBlock>>) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {data.map(({ id, ...image }, index) => (
        <figure key={`${id}-${index}`}>
          {surface.renderMedia({ ...image, slot: "feature" })}
        </figure>
      ))}
    </div>
  );
}

export function MediaFeatureSection({
  data,
  surface,
}: PublicBlockSectionProps<MediaFeatureBlockData>) {
  const image = surface.renderMedia({
    media: data.media,
    releaseImage: data.releaseImage,
    slot: "feature",
  });

  const hasImage = Boolean(image);

  return (
    <section className="flex flex-col gap-6 rounded-lg border border-border bg-card p-6 md:flex-row md:items-center">
      <div className="min-w-0 space-y-3 md:flex-1">
        {data.title ? (
          <h2 className="text-2xl font-semibold tracking-tight">
            {data.title}
          </h2>
        ) : null}
        {data.body ? (
          <p className="text-muted-foreground">{data.body}</p>
        ) : null}
      </div>
      {hasImage ? (
        <figure className="space-y-2 md:w-96 md:shrink-0">
          {image}
          {data.mediaCaption ? (
            <figcaption className="text-xs text-muted-foreground">
              {data.mediaCaption}
            </figcaption>
          ) : null}
        </figure>
      ) : null}
    </section>
  );
}

export function CallToActionSection({
  data,
  surface,
}: PublicBlockSectionProps<CallToActionBlockData>) {
  return (
    <section className="rounded-lg border border-border bg-card p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-2">
          {data.headline ? (
            <h2 className="text-2xl font-semibold tracking-tight">
              {data.headline}
            </h2>
          ) : null}
          {data.copy ? (
            <p className="text-muted-foreground">{data.copy}</p>
          ) : null}
        </div>
        {data.action
          ? surface.renderAction({
              ...data.action,
              emphasis: "secondary",
              openInNewTab: data.openInNewTab,
            })
          : null}
      </div>
    </section>
  );
}

export function CardsSection({
  data,
  surface,
  blockKey,
}: PublicBlockSectionProps<CardsBlockData>) {
  const Title = data.heading ? "h3" : "h2";

  return (
    <section className="flex min-w-0 flex-col gap-4 wrap-anywhere">
      {data.heading ? (
        <h2 dir="auto" className="text-2xl font-semibold tracking-tight">
          {data.heading}
        </h2>
      ) : null}
      {data.introduction ? (
        <p dir="auto" className="text-muted-foreground">
          {data.introduction}
        </p>
      ) : null}
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {data.items.map((item, index) => (
          <li
            key={`${blockKey}-card-${index}`}
            className="flex min-w-0 flex-col items-start gap-3 rounded-lg border border-border bg-card p-6"
          >
            <Title dir="auto" className="text-xl font-semibold tracking-tight">
              {item.title}
            </Title>
            <p
              dir="auto"
              className="flex-1 whitespace-pre-line text-muted-foreground"
            >
              {item.text}
            </p>
            {item.action
              ? surface.renderAction({ ...item.action, emphasis: "secondary" })
              : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function FaqSection({
  data,
  blockKey,
}: PublicBlockSectionProps<FaqBlockData>) {
  if (data.current) {
    return (
      <section className="flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-card p-6 wrap-anywhere">
        {data.heading ? (
          <h2 dir="auto" className="text-2xl font-semibold tracking-tight">
            {data.heading}
          </h2>
        ) : null}
        <div className="divide-y divide-border">
          {data.items.map((item, index) => (
            <details key={`${blockKey}-question-${index}`}>
              <summary
                dir="auto"
                className="cursor-pointer py-3 font-semibold focus-visible:outline-2 focus-visible:outline-ring"
              >
                {item.question}
              </summary>
              <p
                dir="auto"
                className="pb-4 whitespace-pre-line text-muted-foreground"
              >
                {item.answer}
              </p>
            </details>
          ))}
        </div>
      </section>
    );
  }

  return (
    <section className="rounded-lg border border-border bg-card p-6">
      {data.heading ? (
        <h2 className="mb-4 text-2xl font-semibold tracking-tight">
          {data.heading}
        </h2>
      ) : null}
      <div className="space-y-4">
        {data.items.map((item, index) => (
          <div key={`${blockKey}-item-${index}`} className="space-y-1">
            {item.question ? (
              <h3 className="font-semibold">{item.question}</h3>
            ) : null}
            {item.answer ? (
              <p className="text-muted-foreground">{item.answer}</p>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}

export function ImpactStatsSection({
  data,
  blockKey,
}: PublicBlockSectionProps<ImpactStatsBlockData>) {
  if (data.current) {
    return (
      <section className="flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-card p-6 wrap-anywhere">
        {data.heading ? (
          <h2 dir="auto" className="text-2xl font-semibold tracking-tight">
            {data.heading}
          </h2>
        ) : null}
        <dl className="grid gap-4 sm:grid-cols-3">
          {data.items.map((item, index) => (
            <div
              key={`${blockKey}-stat-${index}`}
              className="flex min-w-0 flex-col gap-1"
            >
              <dt dir="auto" className="text-sm font-medium">
                {item.label}
              </dt>
              <dd dir="auto" className="text-3xl font-semibold">
                {item.value}
              </dd>
              {item.description ? (
                <dd dir="auto" className="text-sm text-muted-foreground">
                  {item.description}
                </dd>
              ) : null}
            </div>
          ))}
        </dl>
      </section>
    );
  }

  return (
    <section className="rounded-lg border border-border bg-card p-6">
      {data.heading ? (
        <h2 className="mb-5 text-2xl font-semibold tracking-tight">
          {data.heading}
        </h2>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-3">
        {data.items.map((item, index) => (
          <div key={`${blockKey}-stat-${index}`} className="space-y-1">
            {item.value ? (
              <p className="text-3xl font-semibold">{item.value}</p>
            ) : null}
            {item.label ? (
              <p className="text-sm font-medium">{item.label}</p>
            ) : null}
            {item.description ? (
              <p className="text-sm text-muted-foreground">
                {item.description}
              </p>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}

export function TestimonialSection({
  data,
}: PublicBlockSectionProps<TestimonialBlockData>) {
  return (
    <section className="rounded-lg border border-border bg-card p-6">
      {data.quote ? (
        <blockquote className="text-xl leading-relaxed">
          “{data.quote}”
        </blockquote>
      ) : null}
      {data.attribution || data.role ? (
        <p className="mt-4 text-sm text-muted-foreground">
          {data.attribution ? (
            <span className="font-semibold">{data.attribution}</span>
          ) : null}
          {data.attribution && data.role ? ", " : null}
          {data.role ? <span>{data.role}</span> : null}
        </p>
      ) : null}
    </section>
  );
}
