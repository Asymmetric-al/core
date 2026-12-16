export const LOCATION_TYPE_LABELS = {
  missionary: "Missionary",
  project: "Project",
  custom: "Custom",
  partner: "Partner",
} as const;

const LOCATION_TYPE_TONES = {
  missionary: "bg-primary",
  project: "bg-info",
  custom: "bg-muted-foreground",
  partner: "bg-warning",
} as const;

export function isLocationType(
  value: string | null,
): value is keyof typeof LOCATION_TYPE_LABELS {
  return value !== null && Object.hasOwn(LOCATION_TYPE_LABELS, value);
}

export const LOCATION_TYPE_OPTIONS = Object.keys(LOCATION_TYPE_LABELS).flatMap(
  (value) =>
    isLocationType(value)
      ? [{ value, label: LOCATION_TYPE_LABELS[value] }]
      : [],
);

export function getLocationTypeLabel(value: string | null) {
  return isLocationType(value) ? LOCATION_TYPE_LABELS[value] : value;
}

export function getLocationTypeTone(value: string | null) {
  return isLocationType(value)
    ? LOCATION_TYPE_TONES[value]
    : "bg-muted-foreground";
}
