import { MessageSquareText } from "lucide-react";

export function Logo({ size = "md" }: { size?: "md" | "lg" }) {
  const box = size === "lg" ? "h-9 w-9" : "h-7 w-7";
  const icon = size === "lg" ? "h-5 w-5" : "h-4 w-4";
  return (
    <span className="inline-flex items-center gap-2">
      <span className={`inline-flex ${box} items-center justify-center rounded-lg bg-stone-900 text-white`} aria-hidden>
        <MessageSquareText className={icon} strokeWidth={2} />
      </span>
      <span className={`font-semibold text-stone-900 ${size === "lg" ? "text-2xl" : ""}`}>DocChat</span>
    </span>
  );
}
