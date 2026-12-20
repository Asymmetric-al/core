export type DurationUnit = "minutes" | "hours" | "days";

export interface DurationParts {
  amount: string;
  unit: DurationUnit;
}

const MINUTES = { minutes: 1, hours: 60, days: 1440 };
export const DURATION_ERROR = "Enter a time of at least 1 minute.";

export function toDurationParts(minutes: number): DurationParts {
  let unit: DurationUnit = "minutes";

  if (minutes % 1440 === 0) {
    unit = "days";
  } else if (minutes % 60 === 0) {
    unit = "hours";
  }

  return { amount: String(minutes / MINUTES[unit]), unit };
}

export function durationPartsToMinutes(parts: DurationParts): number | null {
  const minutes = Number(parts.amount) * MINUTES[parts.unit];

  return parts.amount.trim() && Number.isSafeInteger(minutes) && minutes > 0
    ? minutes
    : null;
}
