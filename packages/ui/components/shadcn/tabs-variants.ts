import { cva } from "class-variance-authority";

export const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-[orientation=horizontal]/tabs:h-9 group-data-[orientation=vertical]/tabs:h-fit group-data-[orientation=vertical]/tabs:flex-col data-[variant=line]:rounded-none",
  {
    variants: {
      touchSize: {
        wrapped:
          "flex-wrap group-data-[orientation=horizontal]/tabs:h-auto *:h-auto *:min-h-11",
        comfortable: "pointer-coarse:min-h-12.5",
        compact:
          "pointer-coarse:min-h-12.5 pointer-coarse:*:min-w-11 pointer-coarse:*:px-1.5",
      },
      variant: {
        default: "bg-muted",
        line: "gap-1 bg-transparent",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);
