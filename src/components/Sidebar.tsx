import { useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Plus,
  X,
  Pin,
  Trash2,
  Upload,
  Download,
  RotateCcw,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FileText,
  Command,
  AlertTriangle,
} from "lucide-react";
import { useVault } from "../vault";
import type { Note } from "../types";
import { timeAgo } from "../lib/time";
import { extractTags } from "../lib/markdown";

function LogoMark() {
  return (
    <svg width="34" height="34" viewBox="0 0 64 64" aria-hidden="true">
      <rect width="64" height="64" rx="15" fill="#15151d" />
      <path d="M32 10 50 27 32 54 14 27Z" fill="none" stroke="#8b7cf6" strokeWidth="3" strokeLinejoin="round" />
      <circle cx="32" cy="22" r="3.4" fill="#a99cff" />
      <circle cx="21" cy="35" r="2.6" fill="#3ad6bd" />
      <circle cx="43" cy="35" r="2.6" fill="#f2b04e" />
      <path d="M32 22 21 35 M32 22 43 35 M21 35h22" stroke="#8b7cf6" strokeWidth="2" opacity="0.65" />
    </svg>
  );
}

function NoteItem({ note, active }: { note: Note; active: boolean }) {
  const { selectNote, togglePin, deleteNote } = useVault();
  const tags = useMemo(() => extractTags(note.content).slice(0, 3), [note.content]);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => selectNote(note.id)}
      onKeyDown={(e) => e.key === "Enter" && selectNote(note.id)}
      className={`group relative cursor-pointer rounded-xl border px-3 py-2 transition-all duration-150 focus-ring ${
        active
          ? "border-violet-400/30 bg-[#1b1a28] shadow-[0_0_0_1px_rgba(139,124,246,0.25),0_10px_28px_rgba(0,0,0,0.35)]"
          : "border-transparent hover:border-white/5 hover:bg-white/[0.035]"
      }`}
    >
      {active && (
        <div className="absolute left-0 top-1/2 h-8 w-[3px] -translate-y-1/2 rounded-r-full bg-gradient-to-b from-violet-400 to-fuchsia-500" />
      )}
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            {note.pinned && <Pin size={11} className="shrink-0 rotate-45 text-amber-300/90" strokeWidth={2.5} />}
            <span
              className={`truncate text-[13px] font-medium leading-5 ${
                active ? "text-violet-100" : "text-zinc-300 group-hover:text-zinc-100"
              }`}
            >
              {note.title || "Без названия"}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-2 text-[10.5px] text-zinc-500">
            <span>{timeAgo(note.updatedAt)}</span>
            {tags.length > 0 && (
              <span className="truncate text-teal-300/55">{tags.map((t) => `#${t}`).join(" ")}</span>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-col gap-1 opacity-0 transition-opacity group-hover:opacity-100">
          <button
            className="rounded-md p-1 text-zinc-500 transition hover:bg-white/5 hover:text-amber-300"
            title={note.pinned ? "Открепить" : "Закрепить"}
            onClick={(e) => {
              e.stopPropagation();
              togglePin(note.id);
            }}
          >
            <Pin size={13} strokeWidth={2} className={note.pinned ? "rotate-45" : ""} />
          </button>
          <button
            className="rounded-md p-1 text-zinc-500 transition hover:bg-white/5 hover:text-red-300"
            title="Удалить (с отменой)"
            onClick={(e) => {
              e.stopPropagation();
              deleteNote(note.id);
            }}
          >
            <Trash2 size={13} strokeWidth={2} />
          </button>
        </div>
      </div>
    </div>
  );
}

export function Sidebar({ onOpenPalette }: { onOpenPalette: () => void }) {
  const {
    notes,
    activeId,
    sidebarQuery,
    setSidebarQuery,
    createNote,
    exportVaultJson,
    importVaultJson,
    resetDemoVault,
    lastSavedAt,
    setView,
    view,
  } = useVault();

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [confirmReset, setConfirmReset] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const query = sidebarQuery.trim().toLowerCase();

  const filtered = useMemo(() => {
    if (!query) return notes;
    return notes.filter(
      (n) => n.title.toLowerCase().includes(query) || n.content.toLowerCase().includes(query),
    );
  }, [notes, query]);

  const pinned = filtered.filter((n) => n.pinned);
  const folders = useMemo(() => {
    const map = new Map<string, Note[]>();
    for (const n of filtered) {
      if (n.pinned && !query) continue;
      const key = n.folder || "";
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(n);
    }
    const order = ["", "Проекты", "Идеи", "Ресурсы"];
    return [...map.entries()].sort((a, b) => {
      const ia = order.indexOf(a[0]);
      const ib = order.indexOf(b[0]);
      if (ia === -1 && ib === -1) return a[0].localeCompare(b[0], "ru");
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });
  }, [filtered, query]);

  const totalWords = useMemo(
    () => notes.reduce((acc, n) => acc + (n.content.trim() ? n.content.trim().split(/\s+/).length : 0), 0),
    [notes],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        const target = e.target as HTMLElement;
        if (target.tagName === "TEXTAREA" || target.tagName === "INPUT") return;
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const folderLabel = (folder: string) => (folder === "" ? "Заметки" : folder);

  return (
    <aside className="flex h-full w-[288px] shrink-0 flex-col border-r border-white/[0.06] bg-[#101016]">
      {/* шапка */}
      <div className="flex items-center gap-2.5 border-b border-white/[0.06] px-4 pb-3.5 pt-4">
        <LogoMark />
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-bold leading-5 tracking-[0.18em] text-zinc-100">ONYX</div>
          <div className="text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-500">
            личный ваулт
          </div>
        </div>
        <button
          onClick={onOpenPalette}
          className="rounded-lg border border-white/[0.06] bg-white/[0.03] p-2 text-zinc-400 transition hover:border-violet-400/30 hover:text-violet-300"
          title="Командная палитра (Ctrl+K)"
        >
          <Command size={15} />
        </button>
        <button
          onClick={() => createNote()}
          className="rounded-lg bg-gradient-to-br from-violet-500 to-fuchsia-600 p-2 text-white shadow-[0_6px_18px_rgba(139,124,246,0.4)] transition hover:from-violet-400 hover:to-fuchsia-500"
          title="Новая заметка (Ctrl+N)"
        >
          <Plus size={16} strokeWidth={2.5} />
        </button>
      </div>

      {/* поиск */}
      <div className="px-3 pt-3">
        <div className="group flex items-center gap-2 rounded-xl border border-white/[0.06] bg-white/[0.03] px-3 transition focus-within:border-violet-400/40 focus-within:bg-violet-400/[0.06]">
          <Search size={14} className="shrink-0 text-zinc-500 transition group-focus-within:text-violet-300" />
          <input
            ref={searchRef}
            value={sidebarQuery}
            onChange={(e) => setSidebarQuery(e.target.value)}
            placeholder="Поиск по ваулту…  (Ctrl+F)"
            className="h-9 w-full bg-transparent text-[12.5px] text-zinc-200 outline-none placeholder:text-zinc-600"
          />
          {sidebarQuery && (
            <button onClick={() => setSidebarQuery("")} className="text-zinc-500 hover:text-zinc-200">
              <X size={14} />
            </button>
          )}
        </div>
        <div className="flex items-center justify-between px-1.5 pb-1 pt-2 text-[9.5px] font-semibold uppercase tracking-[0.16em] text-zinc-600">
          <span>
            {notes.length} заметок · {totalWords.toLocaleString("ru-RU")} слов
          </span>
          <button
            onClick={() => setView(view === "graph" ? "edit" : "graph")}
            className="text-violet-300/80 transition hover:text-violet-200"
            title="Переключить граф (Ctrl+G)"
          >
            граф связей →
          </button>
        </div>
      </div>

      {/* список */}
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 pb-2">
        {/* закреплённые */}
        {pinned.length > 0 && (
          <div className="mt-1">
            <div className="px-1.5 pb-1.5 pt-2 text-[9.5px] font-bold uppercase tracking-[0.18em] text-amber-200/60">
              Закреплённые
            </div>
            <div className="space-y-1">
              {pinned.map((n) => (
                <NoteItem key={n.id} note={n} active={n.id === activeId} />
              ))}
            </div>
          </div>
        )}

        {/* папки */}
        {folders.map(([folder, folderNotes]) => {
          const isCollapsed = collapsed[folder];
          const Icon = isCollapsed ? Folder : FolderOpen;
          return (
            <div key={folder || "__root"} className="mt-2">
              <div className="group/folder flex items-center gap-1.5 px-1.5 pb-1.5 pt-1.5">
                <button
                  className="flex flex-1 items-center gap-1.5 text-left"
                  onClick={() => setCollapsed((c) => ({ ...c, [folder]: !c[folder] }))}
                >
                  <Icon size={12} className="text-zinc-500" />
                  <span className="text-[9.5px] font-bold uppercase tracking-[0.18em] text-zinc-500">
                    {folderLabel(folder)}
                  </span>
                  <span className="rounded-md bg-white/[0.04] px-1.5 py-0.5 text-[9px] font-semibold text-zinc-500">
                    {folderNotes.length}
                  </span>
                  {isCollapsed ? (
                    <ChevronRight size={12} className="text-zinc-600" />
                  ) : (
                    <ChevronDown size={12} className="text-zinc-600" />
                  )}
                </button>
                <button
                  className="rounded-md p-1 text-zinc-600 opacity-0 transition hover:bg-white/5 hover:text-violet-300 group-hover/folder:opacity-100"
                  title={folder ? `Новая заметка в «${folder}»` : "Новая заметка в корне"}
                  onClick={() => createNote({ folder })}
                >
                  <Plus size={13} strokeWidth={2.5} />
                </button>
              </div>
              {!isCollapsed && (
                <div className="space-y-1">
                  {folderNotes.map((n) => (
                    <NoteItem key={n.id} note={n} active={n.id === activeId} />
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {filtered.length === 0 && (
          <div className="mt-10 flex flex-col items-center gap-3 px-6 text-center">
            <FileText size={26} className="text-zinc-700" />
            <p className="text-[12px] leading-5 text-zinc-500">
              По запросу «{sidebarQuery}» ничего не найдено.
            </p>
            <button
              onClick={() => createNote({ title: sidebarQuery.trim() || undefined })}
              className="rounded-lg border border-violet-400/30 bg-violet-400/10 px-3 py-1.5 text-[11px] font-semibold text-violet-300 transition hover:bg-violet-400/20"
            >
              Создать «{sidebarQuery.trim() || "Без названия"}»
            </button>
          </div>
        )}
      </div>

      {/* футер */}
      <div className="border-t border-white/[0.06] px-4 py-3">
        <div className="flex items-center gap-2 text-[10.5px] text-zinc-500">
          <span className="pulse-dot inline-block h-1.5 w-1.5 rounded-full bg-green-400" />
          <span className="truncate">
            Сохранено локально
            {lastSavedAt
              ? ` · ${new Date(lastSavedAt).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`
              : ""}
          </span>
          <div className="ml-auto flex items-center gap-1">
            <button
              className="rounded-md p-1.5 text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200"
              title="Импорт ваулта (JSON)"
              onClick={() => fileRef.current?.click()}
            >
              <Upload size={14} />
            </button>
            <button
              className="rounded-md p-1.5 text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200"
              title="Экспорт ваулта (JSON)"
              onClick={exportVaultJson}
            >
              <Download size={14} />
            </button>
            <button
              className="rounded-md p-1.5 text-zinc-500 transition hover:bg-white/5 hover:text-zinc-200"
              title="Восстановить демо-ваулт"
              onClick={() => setConfirmReset(true)}
            >
              <RotateCcw size={14} />
            </button>
          </div>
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
          }}
        />
      </div>

      {/* модалка подтверждения сброса */}
      {confirmReset && (
        <div
          className="anim-fade-in fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm"
          onClick={() => setConfirmReset(false)}
        >
          <div
            className="anim-fade-up w-[380px] rounded-2xl border border-white/10 bg-[#17171f] p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3">
              <div className="rounded-xl bg-amber-400/10 p-2 text-amber-300">
                <AlertTriangle size={20} />
              </div>
              <h3 className="text-[14px] font-semibold text-zinc-100">Восстановить демо-ваулт?</h3>
            </div>
            <p className="mt-3 text-[12px] leading-5 text-zinc-400">
              Все текущие заметки будут заменены четырнадцатью демо-заметками Onyx. Это действие
              нельзя отменить — экспортируйте ваулт, если он вам нужен.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setConfirmReset(false)}
                className="rounded-lg border border-white/10 px-3 py-2 text-[12px] font-medium text-zinc-300 transition hover:bg-white/5"
              >
                Отмена
              </button>
              <button
                onClick={() => {
                  resetDemoVault();
                  setConfirmReset(false);
                }}
                className="rounded-lg bg-amber-500/90 px-3 py-2 text-[12px] font-semibold text-black transition hover:bg-amber-400"
              >
                Восстановить
              </button>
            </div>
          </div>
        </div>
      )}
    </aside>
  );
}
