"use client";

import * as React from "react";
import * as RechartsPrimitive from "recharts";

import { cn } from "@asym/ui/lib/utils";

import type { CssVariableStyle } from "../../lib/css-variables";
import { isCallable, isObjectValue, isText } from "../../lib/guards";

// Format: { THEME_NAME: CSS_SELECTOR }
const THEMES = { light: "", dark: ".dark" } as const;

const THEME_NAMES = [
  "light",
  "dark",
] as const satisfies readonly (keyof typeof THEMES)[];

export type ChartConfig = {
  [k in string]: {
    label?: React.ReactNode;
    icon?: React.ComponentType;
  } & (
    | { color?: string; theme?: never }
    | { color?: never; theme: Record<keyof typeof THEMES, string> }
  );
};

const CHART_TOKEN_COUNT = 5;

type ChartKeyPart =
  | RechartsPrimitive.TooltipPayloadEntry["dataKey"]
  | RechartsPrimitive.TooltipPayloadEntry["name"];

type ChartTooltipFormatter = (
  value: RechartsPrimitive.TooltipValueType | undefined,
  name: RechartsPrimitive.TooltipPayloadEntry["name"],
  item: RechartsPrimitive.TooltipPayloadEntry,
  index: number,
  row: RechartsPrimitive.TooltipPayloadEntry["payload"],
) => React.ReactNode;

function isFilledKeyPart(part: ChartKeyPart): boolean {
  if (isCallable(part)) {
    return true;
  }

  return part !== undefined && part !== "" && part !== 0 && !Number.isNaN(part);
}

function chartItemKey(parts: readonly ChartKeyPart[]): string {
  const part = parts.find(isFilledKeyPart);

  if (part === undefined) {
    return "value";
  }

  return isCallable(part) ? part.toString() : String(part);
}

type ChartPayloadItem =
  | RechartsPrimitive.TooltipPayloadEntry
  | RechartsPrimitive.LegendPayload;

function isTextEntry(entry: [string, unknown]): entry is [string, string] {
  return isText(entry[1]);
}

function hasFill(row: unknown): row is { fill: string } {
  return isObjectValue(row) && "fill" in row && isText(row.fill);
}

function getPayloadConfigFromPayload(
  config: ChartConfig,
  item: ChartPayloadItem,
  key: string,
) {
  const row: unknown = item.payload;
  const itemText = new Map(Object.entries(item).filter(isTextEntry));

  const rowText = isObjectValue(row)
    ? new Map(Object.entries(row).filter(isTextEntry))
    : undefined;

  const configLabelKey = itemText.get(key) ?? rowText?.get(key) ?? key;

  return configLabelKey in config ? config[configLabelKey] : config[key];
}

function tooltipLabelValue(
  config: ChartConfig,
  labelText: string | undefined,
  itemLabel: React.ReactNode,
): React.ReactNode {
  if (labelText === undefined) {
    return itemLabel;
  }

  const configuredLabel = config[labelText]?.label;
  const hasConfiguredLabel = Boolean(configuredLabel);

  return hasConfiguredLabel ? configuredLabel : labelText;
}

/**
 * The semantic chart colour for a series by position: `var(--chart-1)` to
 * `var(--chart-5)`, then round again. Use it in a `ChartConfig` so series
 * follow the Maia theme in light and dark.
 */
export function chartColor(index: number): string {
  return `var(--chart-${(index % CHART_TOKEN_COUNT) + 1})`;
}

type ChartContextProps = {
  config: ChartConfig;
};

const ChartContext = React.createContext<ChartContextProps | null>(null);

function useChart() {
  const context = React.use(ChartContext);

  if (!context) {
    throw new Error("useChart must be used within a <ChartContainer />");
  }

  return context;
}

function ChartContainer({
  id,
  className,
  children,
  config,
  layout = "aspect",
  ...props
}: React.ComponentProps<"div"> & {
  config: ChartConfig;
  /** Fill a parent with a definite height; ordinary charts keep their aspect ratio. */
  layout?: "aspect" | "fill";
  children: React.ComponentProps<
    typeof RechartsPrimitive.ResponsiveContainer
  >["children"];
}) {
  const uniqueId = React.useId();
  const chartId = `chart-${id || uniqueId.replaceAll(":", "")}`;
  const contextValue = React.useMemo(() => ({ config }), [config]);

  return (
    <ChartContext.Provider value={contextValue}>
      <div
        data-slot="chart"
        data-chart={chartId}
        className={cn(
          "[&_.recharts-cartesian-axis-tick-value]:fill-muted-foreground [&_.recharts-cartesian-grid_line[stroke='#ccc']]:stroke-border/50 [&_.recharts-curve.recharts-tooltip-cursor]:stroke-border [&_.recharts-polar-grid_[stroke='#ccc']]:stroke-border [&_.recharts-radial-bar-background-sector]:fill-muted [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-muted [&_.recharts-reference-line_[stroke='#ccc']]:stroke-border flex justify-center text-xs [&_.recharts-dot[stroke='#fff']]:stroke-transparent [&_.recharts-layer]:outline-hidden [&_.recharts-sector]:outline-hidden [&_.recharts-sector[stroke='#fff']]:stroke-transparent [&_.recharts-surface]:outline-hidden",
          layout === "fill" ? "h-full aspect-auto" : "aspect-video",
          className,
        )}
        {...props}
      >
        <ChartStyle id={chartId} config={config} />
        <RechartsPrimitive.ResponsiveContainer>
          {children}
        </RechartsPrimitive.ResponsiveContainer>
      </div>
    </ChartContext.Provider>
  );
}

const ChartStyle = ({ id, config }: { id: string; config: ChartConfig }) => {
  const colorConfig = Object.entries(config).filter(
    ([, itemConfig]) =>
      itemConfig.theme !== undefined ||
      (itemConfig.color !== undefined && itemConfig.color !== ""),
  );

  if (!colorConfig.length) {
    return null;
  }

  const css = THEME_NAMES.map(
    (theme) => `
${THEMES[theme]} [data-chart=${id}] {
${colorConfig
  .map(([key, itemConfig]) => {
    const color = itemConfig.theme?.[theme] || itemConfig.color;

    return color ? `  --color-${key}: ${color};` : null;
  })
  .join("\n")}
}
`,
  ).join("\n");

  // eslint-disable-next-line shadcn/no-inline-styles -- TODO(integrate-design-system-lint): ChartConfig owns per-chart runtime theme variables.
  return <style>{css}</style>;
};

const ChartTooltip = RechartsPrimitive.Tooltip;

function ChartTooltipContent({
  active,
  payload,
  className,
  indicator = "dot",
  hideLabel = false,
  hideIndicator = false,
  label,
  labelFormatter,
  labelClassName,
  formatter,
  color,
  nameKey,
  labelKey,
}: Omit<Partial<RechartsPrimitive.TooltipContentProps>, "formatter"> &
  React.ComponentProps<"div"> & {
    formatter?: ChartTooltipFormatter;
    hideLabel?: boolean;
    hideIndicator?: boolean;
    indicator?: "line" | "dot" | "dashed";
    nameKey?: string;
    labelKey?: string;
  }) {
  const { config } = useChart();

  if (!active || payload === undefined || payload.length === 0) {
    return null;
  }

  const tooltipLabel = (() => {
    if (hideLabel || !payload?.length) {
      return null;
    }

    const [item] = payload;
    const key = chartItemKey([labelKey, item?.dataKey, item?.name]);

    const itemConfig =
      item === undefined
        ? undefined
        : getPayloadConfigFromPayload(config, item, key);

    const value = tooltipLabelValue(
      config,
      !labelKey && isText(label) ? label : undefined,
      itemConfig?.label,
    );

    if (labelFormatter) {
      return (
        <div className={cn("font-medium", labelClassName)}>
          {labelFormatter(value, payload)}
        </div>
      );
    }

    const hasValue = Boolean(value);

    if (!hasValue) {
      return null;
    }

    return <div className={cn("font-medium", labelClassName)}>{value}</div>;
  })();

  const nestLabel = payload.length === 1 && indicator !== "dot";

  const visiblePayload = payload.filter((item) => item.type !== "none");

  return (
    <div
      className={cn(
        "border-border/50 bg-popover text-popover-foreground grid min-w-32 items-start gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs shadow-xl",
        className,
      )}
    >
      {nestLabel ? null : tooltipLabel}
      <div className="grid gap-1.5">
        {visiblePayload.map((item, index) => {
          const key = chartItemKey([nameKey, item.name, item.dataKey]);
          const itemConfig = getPayloadConfigFromPayload(config, item, key);
          const row: unknown = item.payload;
          const rowFill = hasFill(row) ? row.fill : undefined;
          const indicatorColor = color || rowFill || item.color;

          const indicatorStyle: CssVariableStyle = {
            "--color-bg": indicatorColor,
            "--color-border": indicatorColor,
          };

          const configuredSeriesLabel = itemConfig?.label;
          const hasConfiguredSeriesLabel = Boolean(configuredSeriesLabel);

          return (
            <div
              key={
                isCallable(item.dataKey)
                  ? (item.name ?? index)
                  : (item.dataKey ?? item.name ?? index)
              }
              className={cn(
                "[&>svg]:text-muted-foreground flex w-full flex-wrap items-stretch gap-2 [&>svg]:h-2.5 [&>svg]:w-2.5",
                indicator === "dot" && "items-center",
              )}
            >
              {formatter &&
              item.value !== undefined &&
              isFilledKeyPart(item.name) ? (
                formatter(item.value, item.name, item, index, item.payload)
              ) : (
                <>
                  {itemConfig?.icon ? (
                    <itemConfig.icon />
                  ) : (
                    !hideIndicator && (
                      <div
                        className={cn(
                          "shrink-0 rounded-xs border-(--color-border) bg-(--color-bg)",
                          {
                            "size-2.5": indicator === "dot",
                            "w-1": indicator === "line",
                            "w-0 border-[1.5px] border-dashed bg-transparent":
                              indicator === "dashed",
                            "my-0.5": nestLabel && indicator === "dashed",
                          },
                        )}
                        style={indicatorStyle}
                      />
                    )
                  )}
                  <div
                    className={cn(
                      "flex flex-1 justify-between leading-none",
                      nestLabel ? "items-end" : "items-center",
                    )}
                  >
                    <div className="grid gap-1.5">
                      {nestLabel ? tooltipLabel : null}
                      <span className="text-muted-foreground">
                        {hasConfiguredSeriesLabel
                          ? configuredSeriesLabel
                          : item.name}
                      </span>
                    </div>
                    {item.value !== undefined && item.value !== null && (
                      <span className="text-foreground font-mono font-medium tabular-nums">
                        {item.value.toLocaleString()}
                      </span>
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ChartLegend({
  itemSorter = null,
  ...props
}: React.ComponentProps<typeof RechartsPrimitive.Legend>) {
  // Recharts 3 alphabetizes by default; keep Core's declared series order.
  return <RechartsPrimitive.Legend itemSorter={itemSorter} {...props} />;
}

function ChartLegendContent({
  className,
  hideIcon = false,
  payload,
  verticalAlign = "bottom",
  nameKey,
}: React.ComponentProps<"div"> &
  Pick<RechartsPrimitive.DefaultLegendContentProps, "payload"> & {
    hideIcon?: boolean;
    nameKey?: string;
    verticalAlign?: "top" | "middle" | "bottom";
  }) {
  const { config } = useChart();

  if (payload === undefined || payload.length === 0) {
    return null;
  }

  return (
    <div
      className={cn(
        "flex items-center justify-center gap-4",
        verticalAlign === "top" ? "pb-3" : "pt-3",
        className,
      )}
    >
      {payload.flatMap((item) => {
        if (!(item.type !== "none")) {
          return [];
        }

        const key = chartItemKey([nameKey, item.dataKey]);
        const itemConfig = getPayloadConfigFromPayload(config, item, key);
        const legendStyle: CssVariableStyle = { "--legend-color": item.color };

        return [
          <div
            key={item.value}
            className={cn(
              "[&>svg]:text-muted-foreground flex items-center gap-1.5 [&>svg]:h-3 [&>svg]:w-3",
            )}
          >
            {itemConfig?.icon && !hideIcon ? (
              <itemConfig.icon />
            ) : (
              <div
                className="size-2 shrink-0 rounded-xs bg-(--legend-color)"
                style={legendStyle}
              />
            )}
            {itemConfig?.label}
          </div>,
        ];
      })}
    </div>
  );
}

export {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  ChartLegend,
  ChartLegendContent,
  ChartStyle,
};
