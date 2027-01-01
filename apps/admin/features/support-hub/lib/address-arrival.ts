let expected: string | null = null;

export function arriveAt(setupId: string) {
  expected = setupId;
}

export function takeArrival(setupId: string) {
  const hasArrived = expected === setupId;
  expected = null;

  return hasArrived;
}
