import { cn } from "../../lib/utils";

import type { ComponentProps } from "react";

type SkipLinkProps = Omit<ComponentProps<"a">, "href"> & {
  targetId: string;
};

export function SkipLink({
  targetId,
  className,
  children = "Skip to main content",
  ...props
}: SkipLinkProps) {
  return (
    <a
      href={`#${targetId}`}
      className={cn(
        "not-focus:sr-only focus:fixed focus:start-4 focus:top-4 focus:z-100 focus:rounded-lg focus:bg-background focus:px-4 focus:py-2 focus:text-foreground focus:shadow-lg",
        className,
      )}
      {...props}
    >
      {children}
    </a>
  );
}
