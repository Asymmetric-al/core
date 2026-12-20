import { vi } from "vitest";

export function mockNavigationEntry(
  name: string | null,
  type?: NavigationTimingType,
) {
  const timeline: {
    getEntriesByType: (entryType: string) => PerformanceEntry[];
  } = performance;

  vi.spyOn(timeline, "getEntriesByType").mockImplementation((entryType) => {
    if (entryType !== "navigation" || name === null) {
      return [];
    }

    const details = type === undefined ? { name } : { name, type };

    return [
      {
        ...details,
        entryType,
        startTime: 0,
        duration: 0,
        toJSON: () => details,
      },
    ];
  });
}
