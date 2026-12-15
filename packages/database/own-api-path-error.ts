export class OwnApiPathError extends TypeError {
  constructor(path: string) {
    super(
      `ownApiFetch calls only the app's own API, a path that starts with /api/; got "${path}".`,
    );
    this.name = "OwnApiPathError";
  }
}
