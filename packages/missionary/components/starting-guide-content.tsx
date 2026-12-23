import type { GuideContent } from "@asym/api/starting-guide/answer";

export function StartingGuideContent({
  guide,
  headings,
}: {
  guide: Pick<GuideContent, "introduction" | "suggestions">;
  headings: "h2" | "h4";
}) {
  const Heading = headings;

  return (
    <div className="flex max-w-prose flex-col gap-6">
      {guide.introduction.trim() ? (
        <p className="text-base leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground">
          {guide.introduction}
        </p>
      ) : null}
      <p className="text-sm leading-relaxed text-muted-foreground">
        Choose what helps you today. You can use these suggestions in any order
        and return whenever you need them.
      </p>
      <ul className="flex flex-col divide-y divide-border border-y border-border">
        {guide.suggestions.map(({ heading, advice }, index) => (
          <li key={index} className="flex flex-col gap-2 py-5">
            <Heading className="text-lg font-semibold tracking-tight wrap-anywhere text-foreground">
              {heading}
            </Heading>
            <p className="text-base leading-relaxed wrap-anywhere whitespace-pre-wrap text-foreground">
              {advice}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
