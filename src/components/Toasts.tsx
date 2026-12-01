import { CheckCircle2, X, Undo2 } from "lucide-react";
import { useVault } from "../vault";

export function Toasts() {
  const { toasts, dismissToast } = useVault();

  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed bottom-9 left-1/2 z-50 flex w-full max-w-md -translate-x-1/2 flex-col items-center gap-2 px-4">
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className="anim-toast-in pointer-events-auto flex w-full items-center gap-2.5 rounded-xl border border-white/10 bg-[#1c1c26]/95 py-2.5 pl-3 pr-2 shadow-[0_18px_50px_rgba(0,0,0,0.5)] backdrop-blur-md"
        >
          <CheckCircle2 size={16} className="shrink-0 text-teal-300" />
          <span className="min-w-0 flex-1 truncate text-[12px] text-zinc-200" title={toast.text}>
            {toast.text}
          </span>
          {toast.action && (
            <button
              onClick={() => {
                toast.action!.onClick();
                dismissToast(toast.id);
              }}
              className="flex shrink-0 items-center gap-1.5 rounded-lg border border-violet-400/30 bg-violet-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-violet-200 transition hover:bg-violet-500/25"
            >
              <Undo2 size={12} />
              {toast.action.label}
            </button>
          )}
          <button
            onClick={() => dismissToast(toast.id)}
            className="shrink-0 rounded-md p-1.5 text-zinc-500 transition hover:text-zinc-100"
            aria-label="Скрыть"
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}
