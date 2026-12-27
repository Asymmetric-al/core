import { buttonVariants } from "@asym/ui/components/shadcn/button";
import { ExternalLink } from "lucide-react";
import { useId } from "react";

import type { OfferedResource } from "@asym/api/resource-library/answer";

type ResourceWords = Omit<OfferedResource, "id">;

const FACTS = [
  ["Category", "category"],
  ["Language", "language"],
  ["Format", "format"],
  ["Size", "size"],
] as const;

const destinationOf = (link: string) =>
  link.startsWith("https://") && URL.canParse(link)
    ? new URL(link).hostname
    : null;

const enteredFacts = (resource: ResourceWords) =>
  FACTS.flatMap(([label, key]) => {
    const value = resource[key].trim();

    return value ? [{ label, value }] : [];
  });

export function ResourceSummary({ resource }: { resource: ResourceWords }) {
  const facts = enteredFacts(resource);
  const destination = destinationOf(resource.link);

  return (
    <>
      <span className="line-clamp-2 whitespace-pre-line">
        {resource.description}
      </span>
      {facts.length > 0 ? (
        <span className="block">
          {facts.map(({ value }) => value).join(" · ")}
        </span>
      ) : null}
      {destination ? <span className="block">Opens {destination}</span> : null}
    </>
  );
}

export function ResourceContent({ resource }: { resource: ResourceWords }) {
  const destinationId = useId();
  const destination = destinationOf(resource.link);
  const facts = enteredFacts(resource);

  return (
    <div className="flex max-w-prose flex-col gap-6">
      {resource.description.trim() ? (
        <p className="text-base leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground">
          {resource.description}
        </p>
      ) : null}
      {facts.length > 0 ? (
        <dl className="flex flex-col divide-y divide-border border-y border-border text-sm">
          {facts.map(({ label, value }) => (
            <div key={label} className="flex flex-wrap gap-x-4 gap-y-1 py-3">
              <dt className="w-24 text-muted-foreground">{label}</dt>
              <dd className="min-w-0 flex-1 wrap-anywhere text-foreground">
                {value}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {destination ? (
        <div className="flex flex-col items-start gap-2">
          <a
            href={resource.link}
            target="_blank"
            rel="noopener noreferrer"
            aria-describedby={destinationId}
            className={buttonVariants({ size: "multiline" })}
          >
            Open resource
            <ExternalLink aria-hidden="true" />
          </a>
          <p
            id={destinationId}
            className="text-sm wrap-anywhere text-muted-foreground"
          >
            Opens {destination} in a new tab.
          </p>
        </div>
      ) : null}
    </div>
  );
}
