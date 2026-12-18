import { useEffect } from "react";
import { useApp } from "../lib/store";

export function ConfirmDialog() {
  const confirm = useApp((s) => s.confirm);
  const resolve = useApp((s) => s.resolveConfirm);

  useEffect(() => {
    if (!confirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        resolve(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirm, resolve]);

  if (!confirm) return null;
  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) resolve(false);
      }}
    >
      <div
        className="fade-in w-full max-w-[440px] rounded-xl border border-border bg-elev p-5"
        style={{ boxShadow: "var(--shadow)" }}
        role="dialog"
        aria-modal="true"
      >
        <h3 className="text-[15px] font-semibold text-primary">{confirm.title}</h3>
        <p className="mt-2.5 text-[13px] leading-relaxed text-secondary whitespace-pre-wrap selectable">
          {confirm.message}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button className="btn" onClick={() => resolve(false)}>
            取消
          </button>
          <button
            className={confirm.danger ? "btn btn-danger" : "btn btn-primary"}
            onClick={() => resolve(true)}
            autoFocus
          >
            {confirm.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
