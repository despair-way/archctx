export async function mapConcurrent<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(values.length);
  let nextIndex = 0;
  const workerLimit = Number.isNaN(concurrency) ? 1 : concurrency;
  const workers = Math.min(Math.max(1, workerLimit), values.length);
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (nextIndex < values.length) {
        const index = nextIndex++;
        results[index] = await mapper(values[index]!, index);
      }
    })
  );
  return results;
}
