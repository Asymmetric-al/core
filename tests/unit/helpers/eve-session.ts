export function eveSession(index: 0 | 1 = 0, sequence = 0) {
  return {
    id: `wrun_01ARYZ6S41TSV4RRFFQ69G5FA${index}`,
    turn: { id: `turn_${sequence}`, sequence },
  };
}
