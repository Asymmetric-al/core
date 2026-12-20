import * as React from "react";

import { cn } from "@asym/ui/lib/utils";

function AspectRatio({
  ratio = 1,
  className,
  style,
  ...props
}: React.ComponentProps<"div"> & { ratio?: number }) {
  const ratioStyle: React.CSSProperties & { "--ratio": number } = {
    "--ratio": ratio,
    ...style,
  };

  return (
    <div
      data-slot="aspect-ratio"
      style={ratioStyle}
      className={cn("relative aspect-(--ratio)", className)}
      {...props}
    />
  );
}

export { AspectRatio };
