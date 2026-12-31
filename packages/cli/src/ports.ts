export interface Ports {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly out: (text: string) => void;
  readonly err: (text: string) => void;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly home: string;
}
