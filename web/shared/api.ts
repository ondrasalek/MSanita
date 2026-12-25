export class ApiError extends Error {
  status: number;
  /** Dispečink zařízení odhlásil na dálku. */
  revoked: boolean;
  constructor(status: number, message: string, revoked = false) {
    super(message);
    this.status = status;
    this.revoked = revoked;
  }
}

/** Výpadek spojení vyhodí TypeError nebo TimeoutError, odpověď serveru s chybou ApiError. */
export const client = (app: 'ridic' | 'dispecink' | 'spravce') =>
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
      let revoked = false;
      try {
        const body = JSON.parse(text);
        message = body.error ?? message;
        revoked = body.revoked === true;
      } catch { /* odpověď není JSON, třeba z proxy */ }
      throw new ApiError(response.status, message, revoked);
    }
    return text ? JSON.parse(text) : (undefined as T);
  };

export const errorText = (e: unknown) => (e instanceof ApiError ? e.message : 'Není spojení se serverem.');
