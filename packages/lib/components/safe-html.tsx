import parse from "html-react-parser";
import { useMemo } from "react";
import type { HTMLAttributes } from "react";

import { sanitizeRichTextHtml } from "../html/sanitize";
import type { SanitizeRichTextHtmlOptions } from "../html/sanitize";

type SafeHtmlProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  "children" | "dangerouslySetInnerHTML"
> & {
  html: string | null | undefined;
  imagePolicy?: SanitizeRichTextHtmlOptions["imagePolicy"];
};

export function SafeHtml({ html, imagePolicy, ...divProps }: SafeHtmlProps) {
  const sanitizedHtml = useMemo(
    () => sanitizeRichTextHtml(html, { imagePolicy }),
    [html, imagePolicy],
  );

  const parsedHtml = useMemo(() => parse(sanitizedHtml), [sanitizedHtml]);

  return <div {...divProps}>{parsedHtml}</div>;
}
