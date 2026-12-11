export type User = { id: string; email: string };

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

/** JSON fetch against our own /api (proxied to Express). Throws ApiError with the server's message. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const isForm = init.body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      ...init,
      credentials: "same-origin",
      headers: isForm ? init.headers : { "Content-Type": "application/json", ...init.headers },
    });
  } catch {
    throw new ApiError("Can't reach the server. Check your connection and try again.", 0);
  }
  // The free hosting tier puts the API to sleep when idle; the proxy then answers 502/503/504
  // with an HTML page instead of our JSON.
  if ([502, 503, 504].includes(res.status) && !res.headers.get("content-type")?.includes("application/json")) {
    throw new ApiError("The server is waking up (free hosting sleeps when idle). Please wait up to a minute and try again.", res.status);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status);
  return data as T;
}
