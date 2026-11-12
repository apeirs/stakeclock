// JSON over HTTP with a timeout and errors that say which URL failed and how.

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export class HttpError extends Error {
  readonly url: string;
  /** 0 when there was no HTTP answer at all (timeout, DNS, refused). */
  readonly status: number;
  retryAfter: string | null = null;
  constructor(url: string, status: number, message: string) {
    super(message);
    this.url = url;
    this.status = status;
  }
  /** Worth asking another node: no answer, rate limited or a server error. A 404 is an answer. */
  get retryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

export interface HttpOptions {
  fetch?: Fetch;
  timeoutMs?: number;
  /** Override the wait before retrying a 429 (tests use 0). */
  retryDelayMs?: number;
}

/** Like getJsonOnce, but a 429 is retried once after the server's Retry-After (at most 5 s, default 1 s). */
export async function getJson<T>(url: string, opts: HttpOptions = {}): Promise<T> {
  try {
    return await getJsonOnce<T>(url, opts);
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 429) throw e;
    const wait = Math.min(5, Number(e.retryAfter ?? 1) || 1) * 1000;
    await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? wait));
    return getJsonOnce<T>(url, opts);
  }
}

export async function getJsonOnce<T>(url: string, opts: HttpOptions = {}): Promise<T> {
  const f = opts.fetch ?? fetch;
  let res: Response;
  try {
    res = await f(url, {
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      headers: { accept: 'application/json', 'user-agent': 'stakeclock' },
    });
  } catch (e) {
    const err = e as Error;
    const why = err.name === 'TimeoutError' || err.name === 'AbortError' ? 'timed out' : err.message;
    throw new HttpError(url, 0, `${url}: ${why}`);
  }
  const text = await res.text();
  if (!res.ok) {
    // Node errors are short JSON; proxies answer with HTML pages nobody wants in a terminal.
    const detail = text && !text.trimStart().startsWith('<') ? ` ${text.trim().slice(0, 200)}` : '';
    const err = new HttpError(url, res.status, `${url}: HTTP ${res.status}${detail}`);
    err.retryAfter = res.headers.get('retry-after');
    throw err;
  }
  if (text === '') return null as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(url, res.status, `${url}: answer is not JSON`);
  }
}
