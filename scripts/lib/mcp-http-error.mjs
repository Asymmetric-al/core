export class McpHttpError extends Error {
  constructor(method, status) {
    super(`${method} HTTP ${status}`);
    this.name = "McpHttpError";
    this.status = status;
  }
}
