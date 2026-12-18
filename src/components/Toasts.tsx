import { CircleAlert, CircleCheck, Info, X } from "lucide-react";
import { useApp } from "../lib/store";

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismissToast);
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-9 right-4 z-[80] flex flex-col gap-2 pointer-events-none max-w-[440px]">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="fade-in pointer-events-auto flex items-start gap-2 rounded-lg border border-border bg-elev px-3 py-2.5 text-[12.5px] leading-snug shadow-lg"
          style={{ boxShadow: "var(--shadow)" }}
        >
          {t.kind === "success" ? (
            <CircleCheck size={15} className="mt-0.5 shrink-0 text-ok" />
          ) : t.kind === "error" ? (
            <CircleAlert size={15} className="mt-0.5 shrink-0 text-danger" />
          ) : (
            <Info size={15} className="mt-0.5 shrink-0 text-info" />
          )}
          <span className="whitespace-pre-wrap break-words flex-1">{t.text}</span>
          <button className="icon-btn -mr-1 -mt-1 h-5 w-5" onClick={() => dismiss(t.id)} title="关闭">
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
