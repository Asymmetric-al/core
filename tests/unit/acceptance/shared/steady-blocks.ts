const RUNS = 5;

export async function steadiest<T>(
  run: () => Promise<T>,
  blocksOf: (result: T) => number,
): Promise<T> {
  const measured = async () => {
    const result = await run();

    if (!(blocksOf(result) > 0)) {
      throw new Error("A run reported no database blocks.");
    }

    return result;
  };

  let least = await measured();

  for (let n = 1; n < RUNS; n += 1) {
    const result = await measured();

    if (blocksOf(result) < blocksOf(least)) {
      least = result;
    }
  }

  return least;
}

export const fewestBlocks = (run: () => Promise<number>) =>
  steadiest(run, (blocks) => blocks);
