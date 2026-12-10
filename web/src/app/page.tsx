"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, type User } from "@/lib/api";

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    api<{ user: User }>("/auth/me")
      .then((d) => setUser(d.user))
      .catch(() => router.replace("/login"));
  }, [router]);

  async function logout() {
    await api("/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  if (!user) return <main className="p-8 text-sm text-stone-500">Loading…</main>;

  return (
    <main className="min-h-screen bg-stone-50">
      <header className="flex items-center justify-between border-b border-stone-200 bg-white px-6 py-3">
        <span className="font-semibold text-stone-900">DocChat</span>
        <div className="flex items-center gap-4 text-sm text-stone-600">
          <span>{user.email}</span>
          <button onClick={logout} className="underline hover:text-stone-900">
            Sign out
          </button>
        </div>
      </header>
      <p className="p-6 text-sm text-stone-500">Documents and chat are coming in the next steps.</p>
    </main>
  );
}
