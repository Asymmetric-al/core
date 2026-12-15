export abstract class SupabaseQuery<Result> implements PromiseLike<Result> {
  protected abstract result(): Promise<Result>;

  // oxlint-disable-next-line unicorn/no-thenable -- PostgREST queries execute on each await after filters are attached AL-2728
  then<A = Result, B = never>(
    resolve?: ((value: Result) => A | PromiseLike<A>) | null,
    reject?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    // oxlint-disable-next-line promise/prefer-catch -- PromiseLike rejects the query only, never errors thrown by the fulfillment callback AL-2728
    return this.result().then(resolve, reject);
  }
}
