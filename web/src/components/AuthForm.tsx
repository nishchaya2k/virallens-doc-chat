"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Logo } from "@/components/Logo";
import { api, wakeServer } from "@/lib/api";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  // "slow" once the server hasn't answered for a few seconds: it is waking up from sleep.
  const [server, setServer] = useState<"checking" | "slow" | "ready" | "down">("checking");
  const isSignup = mode === "signup";

  useEffect(() => {
    let alive = true;
    const slow = setTimeout(() => alive && setServer((s) => (s === "checking" ? "slow" : s)), 2500);
    wakeServer().then((ok) => alive && setServer(ok ? "ready" : "down"));
    return () => {
      alive = false;
      clearTimeout(slow);
    };
  }, []);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const email = String(form.get("email") ?? "").trim();
    const password = String(form.get("password") ?? "");
    // Our own checks instead of the browser's validation bubbles, which flicker as the mouse moves.
    if (!email || !password) return setError("Enter your email and password.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return setError("Enter a valid email address.");
    if (isSignup && password.length < 8) return setError("Password must be at least 8 characters.");
    setBusy(true);
    setError("");
    try {
      await api(`/auth/${mode}`, {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      // Full page load so no state from a previous session in this tab survives (see leaveTo in page.tsx).
      window.location.replace("/");
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-stone-50 px-4">
      <div className="w-full max-w-sm">
        <h1 className="mb-2">
          <Logo size="lg" />
        </h1>
        <p className="mb-8 text-sm text-stone-500">
          {isSignup ? "Create an account to chat with your documents." : "Sign in to your documents."}
        </p>
        {server === "slow" && (
          <p className="mb-4 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900" role="status">
            <span className="h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-amber-300 border-t-amber-800" aria-hidden />
            Starting the server. Free hosting sleeps when idle, so the first visit can take up to a minute. You can
            fill in the form meanwhile.
          </p>
        )}
        {server === "down" && (
          <p className="mb-4 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700" role="status">
            The server isn&apos;t responding. Please refresh the page in a minute.
          </p>
        )}
        <form onSubmit={onSubmit} noValidate className="space-y-4 rounded-xl border border-stone-200 bg-white p-6 shadow-sm">
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-stone-700">Email</span>
            <input
              name="email"
              type="email"
              aria-required="true"
              autoComplete="email"
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-900"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-stone-700">Password</span>
            <div className="relative">
              <input
                name="password"
                type={showPassword ? "text" : "password"}
                aria-required="true"
                autoComplete={isSignup ? "new-password" : "current-password"}
                className="w-full rounded-lg border border-stone-300 py-2 pr-10 pl-3 text-sm outline-none focus:border-stone-900"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-1 text-stone-500 hover:text-stone-900"
              >
                {showPassword ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
              </button>
            </div>
            {isSignup && <span className="mt-1 block text-xs text-stone-500">At least 8 characters.</span>}
          </label>
          {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
          <button
            disabled={busy}
            className="w-full rounded-lg bg-stone-900 py-2 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-50"
          >
            {busy ? "Please wait…" : isSignup ? "Create account" : "Sign in"}
          </button>
        </form>
        <p className="mt-4 text-center text-sm text-stone-500">
          {isSignup ? "Already have an account? " : "New here? "}
          <Link href={isSignup ? "/login" : "/signup"} className="font-medium text-stone-900 underline">
            {isSignup ? "Sign in" : "Create an account"}
          </Link>
        </p>
      </div>
    </main>
  );
}

