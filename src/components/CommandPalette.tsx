import { useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  FilePlus2,
  Network,
  PenLine,
  Columns2,
  Eye,
  Download,
  FileDown,
  Upload,
  RotateCcw,
  PanelRight,
  FileText,
  CornerDownLeft,
  type LucideIcon,
} from "lucide-react";
import { useVault } from "../vault";

interface Item {
  id: string;
  label: string;
  hint?: string;
  icon: LucideIcon;
  section: "Заметки" | "Действия";
  run: () => void;
  matchKey: string;
}

/** Подпоследовательное нечёткое совпадение. Возвращает индексы совпавших символов. */
function fuzzyMatch(query: string, target: string): { indices: number[]; score: number } | null {
  const q = query.toLowerCase();
  const t = target.toLowerCase();
  if (!q) return { indices: [], score: 0 };
  const indices: number[] = [];
  let i = 0;
  for (let j = 0; j < t.length && i < q.length; j++) {
    if (t[j] === q[i]) {
      indices.push(j);
      i++;
    }
  }
  if (i < q.length) return null;
  const span = indices[indices.length - 1] - indices[0] + 1;
  const score = 100 - span * 2 - indices[0] * 0.5;
  return { indices, score };
}

function Highlighted({ text, indices }: { text: string; indices: number[] }) {
  if (indices.length === 0) return <>{text}</>;
  const set = new Set(indices);
  return (
    <>
      {text.split("").map((ch, i) =>
        set.has(i) ? (
          <span key={i} className="font-bold text-violet-300">
            {ch}
          </span>
        ) : (
          <span key={i}>{ch}</span>
        ),
      )}
    </>
  );
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const {
    notes,
    selectNote,
    createNote,
    setView,
    view,
    exportVaultJson,
    downloadMarkdown,
    importVaultJson,
    resetDemoVault,
    activeNote,
    rightPanelOpen,
    setRightPanelOpen,
    setSidebarQuery,
  } = useVault();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setIndex(0);
    }
  }, [open]);

  const q = query.trim();

  const items = useMemo<Item[]>(() => {
    const commands: Item[] = [
      {
        id: "cmd-new",
        label: "Создать новую заметку",
        hint: "Ctrl+N",
        icon: FilePlus2,
        section: "Действия",
        matchKey: "создать новая заметка new note create",
        run: () => {
          const title = q && !q.startsWith(">") ? q : undefined;
          createNote({ title });
        },
      },
      {
        id: "cmd-graph",
        label: "Открыть граф связей",
        hint: "Ctrl+G",
        icon: Network,
        section: "Действия",
        matchKey: "граф связей graph",
        run: () => setView("graph"),
      },
      {
        id: "cmd-edit",
        label: "Режим: редактор",
        icon: PenLine,
        section: "Действия",
        matchKey: "режим редактор edit код",
        run: () => setView("edit"),
      },
      {
        id: "cmd-split",
        label: "Режим: редактор и просмотр",
        icon: Columns2,
        section: "Действия",
        matchKey: "режим разделить split две панели",
        run: () => setView("split"),
      },
      {
        id: "cmd-preview",
        label: "Режим: просмотр",
        hint: "Ctrl+E",
        icon: Eye,
        section: "Действия",
        matchKey: "режим просмотр preview читать",
        run: () => setView("preview"),
      },
      {
        id: "cmd-export-vault",
        label: "Экспортировать ваулт (JSON)",
        icon: Download,
        section: "Действия",
        matchKey: "экспорт ваулта export json бэкап",
        run: exportVaultJson,
      },
      {
        id: "cmd-export-md",
        label: "Скачать текущую заметку (.md)",
        icon: FileDown,
        section: "Действия",
        matchKey: "скачать заметку markdown экспорт md",
        run: () => activeNote && downloadMarkdown(activeNote),
      },
      {
        id: "cmd-import",
        label: "Импортировать ваулт (JSON)…",
        icon: Upload,
        section: "Действия",
        matchKey: "импорт ваулта import json загрузить",
        run: () => fileRef.current?.click(),
      },
      {
        id: "cmd-reset",
        label: "Восстановить демо-ваулт",
        icon: RotateCcw,
        section: "Действия",
        matchKey: "восстановить демо reset сброс",
        run: resetDemoVault,
      },
      {
        id: "cmd-panel",
        label: rightPanelOpen ? "Скрыть панель связей" : "Показать панель связей",
        icon: PanelRight,
        section: "Действия",
        matchKey: "панель связей оглавление tags panel toggle",
        run: () => setRightPanelOpen(!rightPanelOpen),
      },
    ];

    const noteItems: Item[] = notes.map((n) => ({
      id: `note-${n.id}`,
      label: n.title || "Без названия",
      hint: n.folder || "Корень",
      icon: FileText,
      section: "Заметки" as const,
      matchKey: n.title,
      run: () => {
        selectNote(n.id);
        setView(view === "graph" ? "split" : view);
        setSidebarQuery("");
      },
    }));

    const all = [...noteItems, ...commands];
    if (!q) return all.filter((item) => item.section === "Заметки").slice(0, 6)
      .concat(commands.slice(0, 4));

    const scored = all
      .map((item) => ({ item, match: fuzzyMatch(q, item.matchKey) ?? fuzzyMatch(q, item.label) }))
      .filter((x) => x.match !== null) as { item: Item; match: { indices: number[]; score: number } }[];

    return scored
      .sort((a, b) => b.match.score - a.match.score)
      .slice(0, 9)
      .map((x) => x.item);
  }, [q, notes, activeNote, rightPanelOpen, view, createNote, setView, exportVaultJson, downloadMarkdown, resetDemoVault, selectNote, setSidebarQuery, setRightPanelOpen]);

  // индексы подсветки для каждой видимой заметки
  const highlightMap = useMemo(() => {
    const map = new Map<string, number[]>();
    if (!q) return map;
    for (const item of items) {
      if (item.section !== "Заметки") continue;
      const match = fuzzyMatch(q, item.label);
      if (match) map.set(item.id, match.indices);
    }
    return map;
  }, [items, q]);

  useEffect(() => {
    setIndex(0);
  }, [q]);

  useEffect(() => {
    const el = listRef.current?.querySelector(`[data-index="${index}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [index]);

  if (!open) return null;

  const runItem = (item: Item | undefined) => {
    if (!item) return;
    item.run();
    onClose();
  };

  let lastSection: string | null = null;

  return (
    <div className="anim-fade-in fixed inset-0 z-40 flex justify-center bg-black/55 backdrop-blur-[3px]" onClick={onClose}>
      <div
        className="anim-fade-up mt-[14vh] h-fit w-[min(600px,92vw)] overflow-hidden rounded-2xl border border-violet-400/20 bg-[#15151e]/95 shadow-[0_40px_120px_rgba(0,0,0,0.6),0_0_0_1px_rgba(139,124,246,0.15),0_0_90px_rgba(139,124,246,0.12)] backdrop-blur-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* строка ввода */}
        <div className="flex items-center gap-3 border-b border-white/[0.06] px-4">
          <Search size={17} className="shrink-0 text-violet-300" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIndex((i) => Math.min(i + 1, items.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIndex((i) => Math.max(i - 1, 0));
              } else if (e.key === "Enter") {
                e.preventDefault();
                runItem(items[index]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="Поиск заметок и команд…"
            className="h-14 w-full bg-transparent text-[15px] text-zinc-100 outline-none placeholder:text-zinc-600"
          />
          <kbd className="shrink-0 rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-1 text-[9px] font-semibold text-zinc-500">
            ESC
          </kbd>
        </div>

        {/* список */}
        <div ref={listRef} className="scroll-thin max-h-[380px] overflow-y-auto p-2">
          {items.length === 0 && (
            <div className="px-4 py-8 text-center">
              <p className="text-[13px] text-zinc-500">Ничего не найдено по «{q}»</p>
              <button
                onClick={() => {
                  createNote({ title: q });
                  onClose();
                }}
                className="mt-3 rounded-lg border border-violet-400/30 bg-violet-400/10 px-3 py-1.5 text-[11.5px] font-medium text-violet-300 transition hover:bg-violet-400/20"
              >
                Создать «{q}»
              </button>
            </div>
          )}
          {items.map((item, i) => {
            const sectionHeader = item.section !== lastSection ? item.section : null;
            lastSection = item.section;
            const active = i === index;
            const Icon = item.icon;
            const indices = highlightMap.get(item.id);
            return (
              <div key={item.id}>
                {sectionHeader && (
                  <div className="px-3 pb-1 pt-2 text-[9px] font-bold uppercase tracking-[0.2em] text-zinc-600">
                    {sectionHeader}
                  </div>
                )}
                <button
                  data-index={i}
                  onMouseMove={() => setIndex(i)}
                  onClick={() => runItem(item)}
                  className={`flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors ${
                    active ? "bg-violet-500/20" : ""
                  }`}
                >
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition ${
                      active
                        ? "border-violet-400/40 bg-violet-500/25 text-violet-200"
                        : "border-white/[0.06] bg-white/[0.03] text-zinc-500"
                    }`}
                  >
                    <Icon size={15} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className={`truncate text-[13px] ${active ? "text-zinc-50" : "text-zinc-300"}`}>
                      {indices ? <Highlighted text={item.label} indices={indices} /> : item.label}
                    </div>
                  </div>
                  {item.hint && (
                    <kbd className="shrink-0 rounded-md border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[9px] font-semibold text-zinc-500">
                      {item.hint}
                    </kbd>
                  )}
                  {active && <CornerDownLeft size={13} className="shrink-0 text-violet-300" />}
                </button>
              </div>
            );
          })}
        </div>

        {/* футтер */}
        <div className="flex items-center gap-4 border-t border-white/[0.06] px-4 py-2 text-[9.5px] text-zinc-600">
          <span><kbd className="text-zinc-400">↑↓</kbd> навигация</span>
          <span><kbd className="text-zinc-400">↵</kbd> выполнить</span>
          <span><kbd className="text-zinc-400">esc</kbd> закрыть</span>
          <span className="ml-auto font-semibold uppercase tracking-[0.2em] text-violet-300/50">Onyx</span>
        </div>

        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (file) importVaultJson(await file.text());
            e.target.value = "";
            onClose();
          }}
        />
      </div>
    </div>
  );
}
