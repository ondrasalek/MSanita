export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Výpadek spojení vyhodí TypeError nebo TimeoutError, odpověď serveru s chybou ApiError. */
export const client = (app: 'ridic' | 'dispecink') =>
  async function api<T = void>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
    const response = await fetch(`/api/${app}/${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
    const text = await response.text();
    if (!response.ok) {
      let message = `Chyba serveru (${response.status})`;
      try {
        message = JSON.parse(text).error ?? message;
      } catch { /* odpověď není JSON, třeba z proxy */ }
      throw new ApiError(response.status, message);
    }
    return text ? JSON.parse(text) : (undefined as T);
  };

export const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Není spojení se serverem.');
