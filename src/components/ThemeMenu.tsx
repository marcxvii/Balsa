import { useEffect, useRef, useState } from "react";
import { Check, Palette } from "lucide-react";
import { THEMES, useApp, type Theme } from "../lib/store";

const SWATCH: Record<Theme, { bg: string; panel: string; accent: string }> = {
  claude: { bg: "#faf8f5", panel: "#2b2724", accent: "#cd6f47" },
  light: { bg: "#ffffff", panel: "#f1f2f5", accent: "#6c5ce7" },
  dark: { bg: "#0d1117", panel: "#10141c", accent: "#6b9bff" },
};

export function ThemeMenu({ className = "relative", menuAlign = "right" }: { className?: string; menuAlign?: "left" | "right" }) {
  const theme = useApp((s) => s.theme);
  const setTheme = useApp((s) => s.setTheme);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={ref} className={className}>
      <button className="icon-btn" title="切换主题" onClick={() => setOpen((v) => !v)}>
        <Palette size={15} />
      </button>
      {open && (
        <div
          className={`popover fade-in absolute top-full z-50 mt-1 w-[196px] p-1.5 ${
            menuAlign === "right" ? "right-0" : "left-0"
          }`}
        >
          {THEMES.map((t) => {
            const sw = SWATCH[t.id];
            const active = t.id === theme;
            return (
              <button
                key={t.id}
                className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-hover ${
                  active ? "bg-hover" : ""
                }`}
                onClick={() => {
                  setTheme(t.id);
                  setOpen(false);
                }}
              >
                <span
                  className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-border"
                  style={{ background: `linear-gradient(135deg, ${sw.panel} 0 50%, ${sw.bg} 50% 100%)` }}
                >
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: sw.accent }} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[12px] font-medium text-primary">{t.label}</span>
                  <span className="block truncate text-[10.5px] text-muted">{t.hint}</span>
                </span>
                {active && <Check size={13} className="shrink-0 text-accent" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
