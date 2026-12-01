import { useCallback, useEffect, useState } from "react";
import { VaultProvider, useVault } from "./vault";
import { Sidebar } from "./components/Sidebar";
import { EditorPane, EmptyState, ViewSwitcher } from "./components/EditorPane";
import { GraphView } from "./components/GraphView";
import { RightPanel } from "./components/RightPanel";
import { CommandPalette } from "./components/CommandPalette";
import { Toasts } from "./components/Toasts";
import { StatusBar } from "./components/StatusBar";

function Workspace() {
  const {
    view,
    setView,
    activeNote,
    createNote,
    rightPanelOpen,
    toast,
  } = useVault();
  const [paletteOpen, setPaletteOpen] = useState(false);

  const togglePalette = useCallback(() => setPaletteOpen((v) => !v), []);
  const openPalette = useCallback(() => setPaletteOpen(true), []);

  // глобальные сочетания клавиш
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      if (key === "k") {
        e.preventDefault();
        togglePalette();
        return;
      }
      if (key === "n") {
        e.preventDefault();
        createNote();
        return;
      }
      if (key === "g") {
        e.preventDefault();
        setView(view === "graph" ? "edit" : "graph");
        return;
      }
      if (key === "e") {
        e.preventDefault();
        setView(view === "edit" ? "preview" : view === "preview" ? "edit" : "edit");
        return;
      }
      if (key === "s") {
        // textarea сама покажет тост; дублируем для других фокусов
        const target = e.target as HTMLElement | null;
        if (target?.tagName !== "TEXTAREA") {
          e.preventDefault();
          toast("Все изменения сохранены локально");
        }
        return;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, setView, createNote, togglePalette, toast]);

  const isGraph = view === "graph";

  return (
    <div className="flex h-screen w-full overflow-hidden bg-[#0c0c10] text-zinc-200">
      <Sidebar onOpenPalette={openPalette} />

      {/* центральная колонка */}
      <div className="relative flex min-w-0 flex-1 flex-col">
        <main className="flex min-h-0 min-w-0 flex-1">
          {isGraph ? (
            <GraphView />
          ) : activeNote ? (
            <EditorPane />
          ) : (
            <EmptyState />
          )}
          {!isGraph && rightPanelOpen && activeNote && <RightPanel />}
        </main>
        <StatusBar />

        {/* в режиме графа — плавающий переключатель видов сверху по центру */}
        {isGraph && (
          <div className="pointer-events-auto absolute left-1/2 top-4 z-20 -translate-x-1/2">
            <ViewSwitcher compact />
          </div>
        )}
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      <Toasts />

      {/* подсказка о горячих клавишах при первом запуске */}
      <ShortcutHint />
    </div>
  );
}

const HINT_KEY = "onyx.hint.v1";

function ShortcutHint() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (localStorage.getItem(HINT_KEY)) return;
    } catch {
      /* noop */
    }
    const t = window.setTimeout(() => setVisible(true), 1600);
    return () => window.clearTimeout(t);
  }, []);

  if (!visible) return null;

  const dismiss = () => {
    setVisible(false);
    try {
      localStorage.setItem(HINT_KEY, "1");
    } catch {
      /* noop */
    }
  };

  return (
    <button
      onClick={dismiss}
      className="anim-fade-up group fixed bottom-12 right-4 z-40 max-w-[230px] rounded-2xl border border-violet-400/25 bg-[#17171f]/95 p-3 text-left shadow-[0_20px_60px_rgba(0,0,0,0.5)] backdrop-blur-md transition hover:border-violet-400/45"
      title="Нажмите, чтобы скрыть"
    >
      <div className="text-[9px] font-bold uppercase tracking-[0.2em] text-violet-300/80">
        Горячие клавиши
      </div>
      <ul className="mt-1.5 space-y-1 text-[10.5px] leading-4 text-zinc-400">
        <li><kbd className="text-zinc-200">Ctrl</kbd>+<kbd className="text-zinc-200">K</kbd> — палитра команд</li>
        <li><kbd className="text-zinc-200">Ctrl</kbd>+<kbd className="text-zinc-200">N</kbd> — новая заметка</li>
        <li><kbd className="text-zinc-200">Ctrl</kbd>+<kbd className="text-zinc-200">G</kbd> — граф связей</li>
        <li><kbd className="text-zinc-200">Ctrl</kbd>+<kbd className="text-zinc-200">E</kbd> — редактор ⇄ просмотр</li>
      </ul>
      <div className="mt-2 text-[9px] text-zinc-600 transition group-hover:text-zinc-500">
        клик — скрыть
      </div>
    </button>
  );
}

export default function App() {
  return (
    <VaultProvider>
      <Workspace />
    </VaultProvider>
  );
}
