/**
 * Small in-memory sliding-window rate limiter. Enough for a single-process demo; a multi-instance
 * deployment would keep the counters in a shared store instead.
 */
export function createLimiter(max: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return {
    /** Records a hit for `key`. Returns 0 if allowed, otherwise seconds until the next slot frees up. */
    take(key: string): number {
      const now = Date.now();
      const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= max) {
        hits.set(key, recent);
        return Math.ceil((recent[0] + windowMs - now) / 1000);
      }
      recent.push(now);
      hits.set(key, recent);
      if (hits.size > 10_000) {
        for (const [k, ts] of hits) if (ts.every((t) => now - t >= windowMs)) hits.delete(k);
      }
      return 0;
    },
  };
}

const minutes = (s: number) => Math.max(1, Math.ceil(s / 60));

// Password guessing: limited per account (email), which works no matter which proxy the request came through.
const signIn = createLimiter(10, 15 * 60 * 1000);
export function signInRetryAfter(email: string) {
  return signIn.take(email.toLowerCase());
}

// Questions and summaries call Groq on a free quota shared by everyone: limit each user, and everyone together.
const perUser = createLimiter(10, 60 * 1000);
const global = createLimiter(20, 60 * 1000);
export function llmRetryAfter(userId: string): { seconds: number; message: string } | null {
  const user = perUser.take(userId);
  if (user) return { seconds: user, message: `You're asking very quickly. Please wait ${user} seconds and try again.` };
  const all = global.take("all");
  if (all) return { seconds: all, message: "The app is busy right now. Please try again in a minute." };
  return null;
}

export function signInMessage(seconds: number) {
  return `Too many sign-in attempts for this account. Try again in ${minutes(seconds)} minute${minutes(seconds) === 1 ? "" : "s"}.`;
}
