import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PenLine,
  Eye,
  Columns2,
  Network,
  Pin,
  Download,
  Trash2,
  PanelRight,
  Bold,
  Italic,
  Link2,
  Code,
  ChevronRight,
  Folder as FolderIcon,
} from "lucide-react";
import { useVault } from "../vault";
import { MarkdownPreview } from "./MarkdownPreview";
import { timeAgo } from "../lib/time";
import type { ViewMode } from "../types";

const FOLDERS = ["", "Проекты", "Идеи", "Ресурсы"];

export function ViewSwitcher({ compact = false }: { compact?: boolean }) {
  const { view, setView } = useVault();
  const items: { id: ViewMode; icon: typeof PenLine; label: string; keyHint: string }[] = [
    { id: "edit", icon: PenLine, label: "Редактор", keyHint: "" },
    { id: "split", icon: Columns2, label: "Разделить", keyHint: "" },
    { id: "preview", icon: Eye, label: "Просмотр", keyHint: "" },
    { id: "graph", icon: Network, label: "Граф связей", keyHint: "Ctrl+G" },
  ];
  return (
    <div
      className={`flex items-center gap-0.5 rounded-xl border border-white/[0.07] bg-white/[0.03] p-1 ${
        compact ? "shadow-lg backdrop-blur-md" : ""
      }`}
    >
      {items.map(({ id, icon: Icon, label, keyHint }) => {
        const active = view === id;
        return (
          <button
            key={id}
            onClick={() => setView(id)}
            className={`flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-medium transition-all duration-150 ${
              active
                ? "bg-gradient-to-br from-violet-500/90 to-fuchsia-600/90 text-white shadow-[0_4px_14px_rgba(139,124,246,0.35)]"
                : "text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-200"
            }`}
            title={keyHint ? `${label} (${keyHint})` : label}
          >
            <Icon size={13} strokeWidth={2.2} />
            <span className="hidden xl:inline">{label}</span>
          </button>
        );
      })}
    </div>
  );
}

interface AcState {
  query: string;
  /** индекс в тексте, сразу после «[[» */
  markerStart: number;
  x: number;
  y: number;
}

export function EditorPane() {
  const {
    activeNote,
    notes,
    updateNote,
    renameNote,
    deleteNote,
    togglePin,
    downloadMarkdown,
    view,
    rightPanelOpen,
    setRightPanelOpen,
    toast,
  } = useVault();

  const taRef = useRef<HTMLTextAreaElement>(null);
  const mirrorRef = useRef<HTMLDivElement>(null);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const [splitPct, setSplitPct] = useState(52);
  const [ac, setAc] = useState<AcState | null>(null);
  const [acIndex, setAcIndex] = useState(0);
  const [titleDraft, setTitleDraft] = useState(activeNote?.title ?? "");
  const [folderOpen, setFolderOpen] = useState(false);

  // синхронизируем локальное состояние заголовка с активной заметкой
  useEffect(() => {
    setTitleDraft(activeNote?.title ?? "");
    setAc(null);
  }, [activeNote?.id]);

  const noteId = activeNote?.id;
  const content = activeNote?.content ?? "";

  const acItems = useMemo(() => {
    if (!ac) return [];
    const q = ac.query.trim().toLowerCase();
    return notes
      .filter((n) => !q || n.title.toLowerCase().includes(q))
      .slice(0, 6);
  }, [ac, notes]);

  const measureCaret = useCallback((value: string, caret: number) => {
    const mirror = mirrorRef.current;
    const ta = taRef.current;
    if (!mirror || !ta) return { x: 40, y: 80 };
    mirror.innerHTML = "";
    mirror.textContent = value.slice(0, caret);
    const marker = document.createElement("span");
    marker.textContent = "​";
    mirror.appendChild(marker);
    const scroll = ta.scrollTop;
    return { x: marker.offsetLeft, y: marker.offsetTop - scroll };
  }, []);

  /** Обновить состояние автодополнения по текущей каретке. */
  const refreshAutocomplete = useCallback(
    (value: string, caret: number) => {
      const before = value.slice(0, caret);
      const m = /\[\[([^\[\]\n]*)$/.exec(before);
      if (m) {
        const { x, y } = measureCaret(value, caret);
        setAc({ query: m[1], markerStart: caret - m[1].length, x, y });
        setAcIndex(0);
      } else {
        setAc(null);
      }
    },
    [measureCaret],
  );

  const insertAtCaret = useCallback(
    (before: string, after: string) => {
      const ta = taRef.current;
      if (!ta || !noteId) return;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const selected = content.slice(start, end);
      const next = content.slice(0, start) + before + selected + after + content.slice(end);
      updateNote(noteId, { content: next });
      requestAnimationFrame(() => {
        const ta2 = taRef.current;
        if (!ta2) return;
        const anchor = start + before.length;
        ta2.setSelectionRange(anchor, anchor + selected.length);
      });
    },
    [content, noteId, updateNote],
  );

  const wrapSelection = useCallback(
    (marker: string) => {
      const ta = taRef.current;
      if (!ta || !noteId) return;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const selected = content.slice(start, end) || "текст";
      const next = content.slice(0, start) + marker + selected + marker + content.slice(end);
      updateNote(noteId, { content: next });
      requestAnimationFrame(() => {
        const ta2 = taRef.current;
        if (!ta2) return;
        ta2.setSelectionRange(start + marker.length, start + marker.length + selected.length);
      });
    },
    [content, noteId, updateNote],
  );

  const acceptAutocomplete = useCallback(
    (title: string) => {
      const ta = taRef.current;
      if (!ta || !ac || !noteId) return;
      const caret = ta.selectionStart;
      const next = content.slice(0, ac.markerStart) + title + "]]" + content.slice(caret);
      updateNote(noteId, { content: next });
      setAc(null);
      requestAnimationFrame(() => {
        const ta2 = taRef.current;
        if (!ta2) return;
        const pos = ac.markerStart + title.length + 2;
        ta2.setSelectionRange(pos, pos);
      });
    },
    [ac, content, noteId, updateNote],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      const ta = taRef.current!;
      const mod = e.metaKey || e.ctrlKey;

      // автодополнение [[
      if (ac) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setAcIndex((i) => (i + 1) % Math.max(acItems.length, 1));
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setAcIndex((i) => (i - 1 + Math.max(acItems.length, 1)) % Math.max(acItems.length, 1));
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          if (acItems.length > 0) {
            e.preventDefault();
            acceptAutocomplete(acItems[acIndex]?.title ?? acItems[0].title);
            return;
          }
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setAc(null);
          return;
        }
      }

      if (mod && e.key.toLowerCase() === "b") {
        e.preventDefault();
        wrapSelection("**");
        return;
      }
      if (mod && e.key.toLowerCase() === "i") {
        e.preventDefault();
        wrapSelection("*");
        return;
      }
      if (mod && e.key.toLowerCase() === "k") {
        // оставляем Ctrl+K палитре
        return;
      }
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        toast("Все изменения сохранены локально");
        return;
      }

      if (e.key === "Tab") {
        e.preventDefault();
        const start = ta.selectionStart;
        const next = content.slice(0, start) + "  " + content.slice(ta.selectionEnd);
        if (noteId) updateNote(noteId, { content: next });
        requestAnimationFrame(() => {
          const ta2 = taRef.current;
          if (ta2) ta2.setSelectionRange(start + 2, start + 2);
        });
        return;
      }

      if (e.key === "Enter" && !mod) {
        // автопродолжение списков и задач
        const caret = ta.selectionStart;
        const lineStart = content.lastIndexOf("\n", caret - 1) + 1;
        const line = content.slice(lineStart, caret);
        const m = /^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/.exec(line);
        if (m) {
          e.preventDefault();
          const [, indent, bullet, checkbox, rest] = m;
          if (rest.trim() === "") {
            // пустой пункт — снять префикс списка
            const next = content.slice(0, lineStart) + content.slice(caret);
            if (noteId) updateNote(noteId, { content: next });
            requestAnimationFrame(() => {
              const ta2 = taRef.current;
              if (ta2) ta2.setSelectionRange(lineStart, lineStart);
            });
            return;
          }
          const nextBullet = /^\d/.test(bullet)
            ? `${parseInt(bullet, 10) + 1}.`
            : bullet;
          const prefix = `\n${indent}${nextBullet} ${checkbox ? "[ ] " : ""}`;
          const next = content.slice(0, caret) + prefix + content.slice(caret);
          if (noteId) updateNote(noteId, { content: next });
          requestAnimationFrame(() => {
            const ta2 = taRef.current;
            if (ta2) {
              const pos = caret + prefix.length;
              ta2.setSelectionRange(pos, pos);
            }
          });
          return;
        }
      }

      if (e.key === "Escape") setAc(null);
    },
    [ac, acItems, acIndex, acceptAutocomplete, content, noteId, updateNote, wrapSelection, toast],
  );

  const onChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      if (!noteId) return;
      const value = e.target.value;
      updateNote(noteId, { content: value });
      refreshAutocomplete(value, e.target.selectionStart);
    },
    [noteId, updateNote, refreshAutocomplete],
  );

  const onSelect = useCallback(() => {
    const ta = taRef.current;
    if (!ta) return;
    // если текст больше не матчит [[ — закрываем
    const before = ta.value.slice(0, ta.selectionStart);
    if (!/\[\[[^\[\]\n]*$/.test(before)) setAc(null);
  }, []);

  const commitTitle = useCallback(() => {
    if (noteId) renameNote(noteId, titleDraft);
  }, [noteId, renameNote, titleDraft]);

  // перетаскивание разделителя в split-режиме
  const onDividerPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const container = splitContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const target = e.currentTarget;
      target.setPointerCapture(e.pointerId);
      const onMove = (ev: PointerEvent) => {
        const pct = ((ev.clientX - rect.left) / rect.width) * 100;
        setSplitPct(Math.min(72, Math.max(30, pct)));
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [],
  );

  if (!activeNote) return null;

  const editorArea = (
    <div className="relative h-full min-w-0 flex-1">
      {/* зеркальный div для измерения каретки */}
      <div
        ref={mirrorRef}
        aria-hidden="true"
        className="editor-textarea pointer-events-none invisible absolute inset-0 overflow-hidden whitespace-pre-wrap break-words px-10 pb-24 pt-4"
      />
      <textarea
        ref={taRef}
        value={content}
        onChange={onChange}
        onKeyDown={onKeyDown}
        onSelect={onSelect}
        onScroll={() => setAc(null)}
        spellCheck={false}
        placeholder={"Пишите здесь…\n\n[[вики-ссылки]] связывают заметки в граф. #теги помогают искать."}
        className="editor-textarea scroll-thin absolute inset-0 h-full w-full resize-none overflow-y-auto bg-transparent px-10 pb-24 pt-4 text-zinc-200 outline-none"
      />
      {/* панель автодополнения вики-ссылок */}
      {ac && acItems.length > 0 && (
        <div
          className="anim-fade-up absolute z-30 w-72 overflow-hidden rounded-xl border border-violet-400/25 bg-[#1a1a24]/95 shadow-[0_18px_50px_rgba(0,0,0,0.55)] backdrop-blur-md"
          style={{
            left: Math.max(8, Math.min(ac.x, (mirrorRef.current?.clientWidth ?? 640) - 296)),
            top: Math.max(8, Math.min(ac.y + 26, (mirrorRef.current?.clientHeight ?? 600) - 235)),
          }}
        >
          <div className="flex items-center gap-1.5 border-b border-white/[0.06] px-3 py-1.5 text-[9px] font-bold uppercase tracking-[0.18em] text-violet-300/80">
            <Link2 size={10} /> Связать с заметкой
          </div>
          {acItems.map((n, i) => (
            <button
              key={n.id}
              onMouseDown={(e) => {
                e.preventDefault();
                acceptAutocomplete(n.title);
              }}
              onMouseEnter={() => setAcIndex(i)}
              className={`flex w-full items-center gap-2 px-3 py-2 text-left text-[12px] transition ${
                i === acIndex ? "bg-violet-500/20 text-violet-100" : "text-zinc-300"
              }`}
            >
              <span className="truncate">{n.title}</span>
              {n.folder && (
                <span className="ml-auto shrink-0 text-[9px] uppercase tracking-wider text-zinc-600">
                  {n.folder}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col bg-[#0c0c10]">
      {/* тулбар */}
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-white/[0.06] px-4">
        <div className="flex min-w-0 items-center gap-1 text-[11px] text-zinc-500">
          <FolderIcon size={12} className="shrink-0 text-zinc-600" />
          <span className="hidden truncate sm:inline">{activeNote.folder || "Ваулт"}</span>
          <ChevronRight size={12} className="hidden shrink-0 text-zinc-700 sm:inline" />
          <span className="max-w-56 truncate font-medium text-zinc-300">{activeNote.title || "Без названия"}</span>
        </div>

        <div className="ml-auto flex items-center gap-1.5">
          <ViewSwitcher />
          <div className="mx-1 hidden h-5 w-px bg-white/[0.07] xl:block" />
          <button
            onClick={() => togglePin(activeNote.id)}
            className={`rounded-lg p-2 transition ${
              activeNote.pinned ? "text-amber-300" : "text-zinc-500 hover:text-zinc-200"
            }`}
            title={activeNote.pinned ? "Открепить из сайдбара" : "Закрепить в сайдбаре"}
          >
            <Pin size={15} strokeWidth={2} className={activeNote.pinned ? "rotate-45" : ""} />
          </button>
          <button
            onClick={() => downloadMarkdown(activeNote)}
            className="rounded-lg p-2 text-zinc-500 transition hover:text-zinc-200"
            title="Скачать как Markdown"
          >
            <Download size={15} />
          </button>
          <button
            onClick={() => deleteNote(activeNote.id)}
            className="rounded-lg p-2 text-zinc-500 transition hover:text-red-300"
            title="Удалить заметку"
          >
            <Trash2 size={15} />
          </button>
          <button
            onClick={() => setRightPanelOpen(!rightPanelOpen)}
            className={`rounded-lg p-2 transition ${rightPanelOpen ? "text-violet-300" : "text-zinc-500 hover:text-zinc-200"}`}
            title="Панель связей и оглавления"
          >
            <PanelRight size={15} />
          </button>
        </div>
      </div>

      {/* заголовок заметки */}
      <div className="shrink-0 border-b border-white/[0.05] px-10 pb-3 pt-4">
        <input
          value={titleDraft}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commitTitle();
              taRef.current?.focus();
            }
          }}
          placeholder="Без названия"
          className="w-full bg-transparent font-serif text-[27px] font-semibold leading-9 tracking-[-0.01em] text-zinc-50 outline-none placeholder:text-zinc-700"
        />
        <div className="mt-1.5 flex items-center gap-3 text-[10.5px] text-zinc-500">
          {/* выбор папки */}
          <div className="relative">
            <button
              onClick={() => setFolderOpen((v) => !v)}
              className="flex items-center gap-1 rounded-md border border-white/[0.06] bg-white/[0.03] px-2 py-0.5 text-[10px] font-medium text-zinc-400 transition hover:text-zinc-100"
            >
              <FolderIcon size={10} />
              {activeNote.folder || "Корень"}
            </button>
            {folderOpen && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setFolderOpen(false)} />
                <div className="absolute left-0 top-6 z-20 w-36 overflow-hidden rounded-xl border border-white/10 bg-[#1a1a24] shadow-2xl">
                  {FOLDERS.map((f) => (
                    <button
                      key={f || "root"}
                      onClick={() => {
                        updateNote(activeNote.id, { folder: f });
                        setFolderOpen(false);
                      }}
                      className={`block w-full px-3 py-1.5 text-left text-[11px] transition hover:bg-violet-500/15 ${
                        f === activeNote.folder ? "text-violet-300" : "text-zinc-300"
                      }`}
                    >
                      {f || "Корень"}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
          <span>Изменено: {timeAgo(activeNote.updatedAt)}</span>
          <span className="hidden text-zinc-700 sm:inline">·</span>
          <span className="hidden sm:inline">
            Создано {new Date(activeNote.createdAt).toLocaleDateString("ru-RU", { day: "numeric", month: "long" })}
          </span>
          {activeNote.id.startsWith("seed-") && (
            <span className="hidden rounded-md bg-violet-400/10 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-violet-300/80 md:inline">
              демо
            </span>
          )}
        </div>
      </div>

      {/* мини-тулбар форматирования */}
      <div className="flex h-9 shrink-0 items-center gap-0.5 border-b border-white/[0.05] px-4">
        <ToolbarBtn title="Жирный (Ctrl+B)" onClick={() => wrapSelection("**")}>
          <Bold size={13} strokeWidth={2.5} />
        </ToolbarBtn>
        <ToolbarBtn title="Курсив (Ctrl+I)" onClick={() => wrapSelection("*")}>
          <Italic size={13} strokeWidth={2.5} />
        </ToolbarBtn>
        <ToolbarBtn title="Вставить вики-ссылку [[ ]]" onClick={() => insertAtCaret("[[", "]]")}>
          <Link2 size={13} strokeWidth={2.2} />
        </ToolbarBtn>
        <ToolbarBtn title="Код" onClick={() => wrapSelection("`")}>
          <Code size={13} strokeWidth={2.2} />
        </ToolbarBtn>
        <div className="mx-2 h-4 w-px bg-white/[0.07]" />
        <ToolbarBtn
          title="Задача-чеклист"
          onClick={() => insertAtCaret("- [ ] ", "")}
        >
          <span className="text-[12px] font-semibold leading-none text-zinc-400">☐</span>
        </ToolbarBtn>
        <div className="ml-auto hidden items-center gap-1.5 text-[9.5px] font-medium uppercase tracking-[0.16em] text-zinc-600 md:flex">
          <span className="rounded border border-white/[0.06] px-1 py-0.5">[[</span>
          связать заметки
        </div>
      </div>

      {/* рабочая область */}
      <div ref={splitContainerRef} className="flex min-h-0 flex-1">
        {view === "edit" && <div className="flex min-h-0 min-w-0 flex-1">{editorArea}</div>}
        {view === "preview" && <div className="min-h-0 min-w-0 flex-1"><MarkdownPreview /></div>}
        {view === "split" && (
          <>
            <div className="flex min-h-0 min-w-0" style={{ width: `${splitPct}%` }}>
              {editorArea}
            </div>
            <div
              role="separator"
              aria-orientation="vertical"
              onPointerDown={onDividerPointerDown}
              className="group relative w-[7px] shrink-0 cursor-col-resize border-l border-white/[0.06] transition-colors hover:bg-violet-500/10"
            >
              <div className="absolute left-1/2 top-1/2 h-10 w-[3px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/[0.12] transition group-hover:bg-violet-400/60" />
            </div>
            <div className="min-h-0 min-w-0 flex-1 border-l border-black/40 bg-[#0e0e13]">
              <MarkdownPreview />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function ToolbarBtn({
  children,
  onClick,
  title,
}: {
  children: React.ReactNode;
  onClick: () => void;
  title: string;
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      className="rounded-md p-1.5 text-zinc-500 transition hover:bg-white/[0.05] hover:text-zinc-100"
    >
      {children}
    </button>
  );
}

export function EmptyState() {
  const { createNote, resetDemoVault } = useVault();
  return (
    <div className="flex h-full flex-1 flex-col items-center justify-center gap-5 bg-[#0c0c10] px-6 text-center">
      <svg width="88" height="88" viewBox="0 0 64 64" aria-hidden="true" className="opacity-90">
        <path d="M32 6 54 27 32 58 10 27Z" fill="none" stroke="#3f3f52" strokeWidth="2.4" strokeLinejoin="round" />
        <path d="M32 16 46 28.5 32 50 18 28.5Z" fill="#17171f" stroke="#554c7a" strokeWidth="1.6" strokeLinejoin="round" />
        <circle cx="32" cy="28" r="3" fill="#8b7cf6" />
      </svg>
      <div>
        <h2 className="font-serif text-xl font-semibold text-zinc-200">В ваулте пусто</h2>
        <p className="mt-1 max-w-xs text-[12.5px] leading-6 text-zinc-500">
          Здесь будут жить ваши заметки и стрелки между ними. Начните с чистого листа или
          восстановите демо-ваулт.
        </p>
      </div>
      <div className="flex items-center gap-2">
        <button
          onClick={() => createNote()}
          className="rounded-xl bg-gradient-to-br from-violet-500 to-fuchsia-600 px-4 py-2.5 text-[13px] font-semibold text-white shadow-[0_10px_30px_rgba(139,124,246,0.4)] transition hover:from-violet-400 hover:to-fuchsia-500"
        >
          Создать первую заметку
        </button>
        <button
          onClick={resetDemoVault}
          className="rounded-xl border border-white/10 px-4 py-2.5 text-[13px] font-medium text-zinc-300 transition hover:bg-white/5"
        >
          Демо-ваулт
        </button>
      </div>
    </div>
  );
}
