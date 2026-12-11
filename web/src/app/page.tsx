"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ChatPanel, type ChatControl } from "@/components/ChatPanel";
import { DocumentsPanel } from "@/components/DocumentsPanel";
import { api, type User } from "@/lib/api";
import type { DocumentRow } from "@/lib/types";

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [documents, setDocuments] = useState<DocumentRow[]>([]);
  const chat = useRef<ChatControl | null>(null);

  useEffect(() => {
    api<{ user: User }>("/auth/me")
      .then((d) => setUser(d.user))
      .catch(() => router.replace("/login"));
  }, [router]);

  async function logout() {
    await api("/auth/logout", { method: "POST" });
    router.replace("/login");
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
        <span className="font-semibold text-stone-900">DocChat</span>
        <div className="flex items-center gap-4 text-sm text-stone-600">
          <span>{user.email}</span>
          <button onClick={logout} className="underline hover:text-stone-900">
            Sign out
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
