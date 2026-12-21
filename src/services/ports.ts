/** Everything the services need from the outside. Forge supplies one set, tests and the local preview another. */
export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  /** Atomic create. Returns false when the key already exists. This is what makes duplicate prevention hold under races. */
  create<T>(key: string, value: T): Promise<boolean>;
  delete(key: string): Promise<void>;
  list<T>(prefix: string): Promise<{ key: string; value: T }[]>;
}

export interface HttpRequest {
  method?: 'GET' | 'POST' | 'PUT';
  json?: unknown;
  /** Multipart upload of a single file. */
  file?: { name: string; type: string; base64: string };
  timeoutMs?: number;
}
export interface HttpResponse {
  status: number;
  json<T = any>(): Promise<T>;
  base64(): Promise<string>;
  contentType: string;
}
/** Calls run as the signed-in user, so Jira and Confluence enforce that user's own permissions. */
export interface AtlassianClient {
  jira(path: SafePath, req?: HttpRequest): Promise<HttpResponse>;
  confluence(path: SafePath, req?: HttpRequest): Promise<HttpResponse>;
}

export type SafePath = { readonly value: string };
/** Every interpolated value is encoded, so user input cannot alter the path or add query parameters. */
export const path = (parts: TemplateStringsArray, ...values: (string | number)[]): SafePath => ({
  value: parts.reduce((out, part, i) => out + part + (i < values.length ? encodeURIComponent(String(values[i])) : ''), ''),
});

export interface Job {
  kind: 'analysis' | 'docs';
  accountId: string;
  taskId: string;
  roundId: string;
  attemptId: string;
}
export interface Clock {
  now(): Date;
  id(): string;
}

/** An error whose message is safe and useful to show to the user. */
export class UserError extends Error {
  constructor(message: string, readonly code: 'invalid' | 'not_found' | 'forbidden' | 'conflict' | 'unavailable' = 'invalid') {
    super(message);
    this.name = 'UserError';
  }
}
