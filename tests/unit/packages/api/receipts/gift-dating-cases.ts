export const SETTLEMENT_CASES = [
  {
    name: "11 pm on New Year's Eve in New York stays in the old year",
    settled_at: "2026-01-01T04:00:00Z",
    time_zone: "America/New_York",
    gift_date: "2025-12-31",
    tax_year: 2025,
  },
  {
    name: "the first second of the new year in New York",
    settled_at: "2026-01-01T05:00:00Z",
    time_zone: "America/New_York",
    gift_date: "2026-01-01",
    tax_year: 2026,
  },
  {
    name: "the same instant is already the new year in Kiritimati",
    settled_at: "2025-12-31T10:00:00Z",
    time_zone: "Pacific/Kiritimati",
    gift_date: "2026-01-01",
    tax_year: 2026,
  },
  {
    name: "Honolulu is the last to leave the old year",
    settled_at: "2026-01-01T09:59:59Z",
    time_zone: "Pacific/Honolulu",
    gift_date: "2025-12-31",
    tax_year: 2025,
  },
  {
    name: "summer time counts: 11.30 pm in New York in July",
    settled_at: "2026-07-01T03:30:00Z",
    time_zone: "America/New_York",
    gift_date: "2026-06-30",
    tax_year: 2026,
  },
  {
    name: "a leap day in Los Angeles",
    settled_at: "2028-03-01T07:59:59Z",
    time_zone: "America/Los_Angeles",
    gift_date: "2028-02-29",
    tax_year: 2028,
  },
] as const;

export const SOURCE_DATE_CASES = [
  { source_date: "2024-12-31", tax_year: 2024 },
  { source_date: "2025-01-01", tax_year: 2025 },
  { source_date: "2024-02-29", tax_year: 2024 },
] as const;
