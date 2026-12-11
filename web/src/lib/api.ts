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

/** POST a FormData upload with progress reporting (0-100). Same error handling as api(). */
export function uploadWithProgress<T>(path: string, form: FormData, onProgress: (percent: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api${path}`);
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onerror = () => reject(new ApiError("Can't reach the server. Check your connection and try again.", 0));
    xhr.onload = () => {
      const isJson = xhr.getResponseHeader("content-type")?.includes("application/json");
      if ([502, 503, 504].includes(xhr.status) && !isJson)
        return reject(
          new ApiError("The server is waking up (free hosting sleeps when idle). Please wait up to a minute and try again.", xhr.status),
        );
      let data: { error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status < 200 || xhr.status >= 300) return reject(new ApiError(data.error ?? `Upload failed (${xhr.status})`, xhr.status));
      resolve(data as T);
    };
    xhr.send(form);
  });
}

/**
 * Free hosting puts the API to sleep after ~15 idle minutes and it takes up to a minute to wake.
 * Ping it early (e.g. when the sign-in page opens) so it is usually awake by the time it's needed.
 * Resolves true once it answers, false after `timeoutMs`.
 */
export async function wakeServer(timeoutMs = 90_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      if (res.ok && res.headers.get("content-type")?.includes("application/json")) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 3000));
  }
  return false;
}
