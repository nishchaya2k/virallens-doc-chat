"use client";

import { useEffect, useRef, useState } from "react";
import { ChatPanel, type ChatControl } from "@/components/ChatPanel";
import { DocumentsPanel } from "@/components/DocumentsPanel";
import { Logo } from "@/components/Logo";
import { LogOut } from "lucide-react";
import { api, type User } from "@/lib/api";
import type { DocumentRow } from "@/lib/types";

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const chat = useRef<ChatControl | null>(null);

  useEffect(() => {
    api<{ user: User }>("/auth/me")
      .then((d) => setUser(d.user))
      .catch(() => leaveTo("/login"));
  }, []);

  const [signingOut, setSigningOut] = useState(false);

  // Keep the free-tier API awake while someone is actively using the app (tab visible), so they
  // don't hit a one-minute cold start in the middle of a session.
  useEffect(() => {
    const ping = () => {
      if (document.visibilityState === "visible") fetch("/api/health", { cache: "no-store" }).catch(() => {});
    };
    const t = setInterval(ping, 10 * 60 * 1000);
    return () => clearInterval(t);
  }, []);

  async function logout() {
    setSigningOut(true);
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    leaveTo("/login");
  }

  if (!user)
    return (
      <main className="flex h-screen items-center justify-center bg-stone-50" aria-busy="true">
        <div className="flex flex-col items-center gap-3 text-sm text-stone-500">
          <span className="h-8 w-8 animate-spin rounded-full border-2 border-stone-300 border-t-stone-900" aria-hidden />
          Loading your documents…
        </div>
      </main>
    );

  return (
    <main className="flex h-screen flex-col bg-stone-50">
      <header className="flex items-center justify-between border-b border-stone-200 bg-white px-6 py-3">
        <Logo />
        <div className="flex items-center gap-4 text-sm text-stone-600">
          <span>{user.email}</span>
          <button
            onClick={logout}
            disabled={signingOut}
            className="inline-flex items-center gap-1.5 underline hover:text-stone-900 disabled:no-underline disabled:opacity-60"
          >
            {signingOut ? (
              <span className="h-3 w-3 animate-spin rounded-full border-2 border-stone-300 border-t-stone-700" aria-hidden />
            ) : (
              <LogOut className="h-3.5 w-3.5" aria-hidden />
            )}
            {signingOut ? "Signing out…" : "Sign out"}
          </button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <aside className="w-80 shrink-0 border-r border-stone-200 bg-stone-50">
          <DocumentsPanel onChange={setDocuments} onSummarise={(doc) => chat.current?.summarise(doc)} />
        </aside>
        <ChatPanel documents={documents} controlRef={chat} />
      </div>
    </main>
  );
}

/**
 * Full page load, not a client-side navigation. Next.js keeps visited pages' state alive between
 * client navigations, so without this the next person to sign in on the same tab would see the
 * previous user's chat (and a stale "Signing out…").
 */
function leaveTo(path: string) {
  window.location.replace(path);
}
