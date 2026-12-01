import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { GraphData, Note, ViewMode } from "./types";
import { seedNotes } from "./seed";
import { buildGraph, nodeColor } from "./lib/graph";
import {
  countWords,
  extractMention,
  extractTags,
  extractWikiLinks,
  normalizeTitle,
} from "./lib/markdown";

const NOTES_KEY = "onyx.notes.v1";
const ACTIVE_KEY = "onyx.active.v1";
const LABELS_KEY = "onyx.labels.v1";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface Toast {
  id: number;
  text: string;
  action?: ToastAction;
}

export interface BacklinkEntry {
  note: Note;
  snippet: string | null;
}

interface VaultContextValue {
  notes: Note[];
  activeNote: Note | null;
  activeId: string | null;
  view: ViewMode;
  setView: (v: ViewMode) => void;
  sidebarQuery: string;
  setSidebarQuery: (s: string) => void;
  graphQuery: string;
  setGraphQuery: (s: string) => void;
  localGraph: boolean;
  setLocalGraph: (b: boolean) => void;
  showLabels: boolean;
  setShowLabels: (b: boolean) => void;
  rightPanelOpen: boolean;
  setRightPanelOpen: (b: boolean) => void;
  selectNote: (id: string) => void;
  createNote: (opts?: { title?: string; folder?: string; content?: string }) => string;
  updateNote: (id: string, patch: Partial<Pick<Note, "content" | "folder" | "pinned" | "color">>) => void;
  renameNote: (id: string, title: string) => void;
  deleteNote: (id: string) => void;
  togglePin: (id: string) => void;
  openOrCreateByTitle: (title: string) => void;
  resetDemoVault: () => void;
  importVaultJson: (json: string) => boolean;
  exportVaultJson: () => void;
  downloadMarkdown: (note: Note) => void;
  graph: GraphData;
  backlinks: BacklinkEntry[];
  outlinks: Note[];
  allTags: { tag: string; count: number }[];
  activeTags: string[];
  stats: { words: number; chars: number; minutes: number } | null;
  lastSavedAt: number | null;
  toast: (text: string, action?: ToastAction) => void;
  dismissToast: (id: number) => void;
  toasts: Toast[];
}

const VaultContext = createContext<VaultContextValue | null>(null);

function loadInitialNotes(): Note[] {
  try {
    const raw = localStorage.getItem(NOTES_KEY);
    if (!raw) return seedNotes();
    const parsed = JSON.parse(raw) as Note[];
    if (!Array.isArray(parsed) || parsed.length === 0) return seedNotes();
    return parsed.map((n) => ({
      ...n,
      pinned: Boolean(n.pinned),
      color: typeof n.color === "string" ? n.color : null,
      folder: typeof n.folder === "string" ? n.folder : "",
    }));
  } catch {
    return seedNotes();
  }
}

let toastSeq = 1;

export function VaultProvider({ children }: { children: ReactNode }) {
  const [notes, setNotes] = useState<Note[]>(loadInitialNotes);
  const [activeId, setActiveId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(ACTIVE_KEY);
    } catch {
      return null;
    }
  });
  const [view, setView] = useState<ViewMode>("edit");
  const [sidebarQuery, setSidebarQuery] = useState("");
  const [graphQuery, setGraphQuery] = useState("");
  const [localGraph, setLocalGraph] = useState(false);
  const [showLabels, setShowLabels] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LABELS_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const [rightPanelOpen, setRightPanelOpen] = useState(true);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null);
  const deletedRef = useRef<{ note: Note; index: number } | null>(null);

  // Первое открытие: активируем «Приветствие» или первую заметку
  useEffect(() => {
    setActiveId((cur) => {
      if (cur && notes.some((n) => n.id === cur)) return cur;
      const welcome = notes.find((n) => n.id === "seed-welcome");
      return (welcome ?? notes[0])?.id ?? null;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Персистентность
  useEffect(() => {
    try {
      localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
      setLastSavedAt(Date.now());
    } catch {
      // хранилище переполнено — молча игнорируем
    }
  }, [notes]);

  useEffect(() => {
    try {
      if (activeId) localStorage.setItem(ACTIVE_KEY, activeId);
    } catch {
      /* noop */
    }
  }, [activeId]);

  useEffect(() => {
    try {
      localStorage.setItem(LABELS_KEY, showLabels ? "1" : "0");
    } catch {
      /* noop */
    }
  }, [showLabels]);

  const dismissToast = useCallback((id: number) => {
    setToasts((ts) => ts.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback((text: string, action?: ToastAction) => {
    const id = toastSeq++;
    setToasts((ts) => [...ts.slice(-2), { id, text, action }]);
    window.setTimeout(() => dismissToast(id), 5200);
  }, [dismissToast]);

  const activeNote = useMemo(
    () => notes.find((n) => n.id === activeId) ?? null,
    [notes, activeId],
  );

  const selectNote = useCallback((id: string) => {
    setActiveId(id);
    setView((v) => (v === "graph" ? "edit" : v));
  }, []);

  const createNote = useCallback<VaultContextValue["createNote"]>((opts) => {
    const id = crypto.randomUUID();
    const now = Date.now();
    const note: Note = {
      id,
      title: opts?.title ?? "Без названия",
      content: opts?.content ?? "",
      folder: opts?.folder ?? "",
      createdAt: now,
      updatedAt: now,
      pinned: false,
      color: null,
    };
    setNotes((prev) => [note, ...prev]);
    setActiveId(id);
    setView("edit");
    return id;
  }, []);

  const updateNote = useCallback<VaultContextValue["updateNote"]>((id, patch) => {
    setNotes((prev) =>
      prev.map((n) => (n.id === id ? { ...n, ...patch, updatedAt: Date.now() } : n)),
    );
  }, []);

  const renameNote = useCallback((id: string, rawTitle: string) => {
    const title = rawTitle.trim() || "Без названия";
    setNotes((prev) => {
      const old = prev.find((n) => n.id === id);
      if (!old || old.title === title) {
        return old && old.title !== title
          ? prev.map((n) => (n.id === id ? { ...n, title } : n))
          : prev;
      }
      const oldNorm = normalizeTitle(old.title);
      const rewritten = prev.map((n) => {
        if (n.id === id) return { ...n, title, updatedAt: Date.now() };
        // Переписываем [[Старое название]] и [[Старое название|алиас]] во всём ваулте
        const re = new RegExp(
          `\\[\\[${old.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\|[^\\[\\]\\n]*)?\\]\\]`,
          "gi",
        );
        if (!re.test(n.content)) return n;
        return {
          ...n,
          content: n.content.replace(re, (_m, alias: string | undefined) => `[[${title}${alias ?? ""}]]`),
        };
      });
      void oldNorm;
      return rewritten;
    });
  }, []);

  const deleteNote = useCallback((id: string) => {
    const index = notes.findIndex((n) => n.id === id);
    if (index === -1) return;
    const deleted = notes[index];
    deletedRef.current = { note: deleted, index };
    const next = notes.filter((n) => n.id !== id);
    setNotes(next);
    setActiveId((cur) => {
      if (cur !== id) return cur;
      const fallback = next[Math.min(index, next.length - 1)];
      return fallback?.id ?? null;
    });
    toast(`Заметка «${deleted.title}» удалена`, {
      label: "Отменить",
      onClick: () => {
        const snapshot = deletedRef.current;
        if (!snapshot) return;
        setNotes((prev) => {
          const next = [...prev];
          next.splice(Math.min(snapshot.index, next.length), 0, snapshot.note);
          return next;
        });
        setActiveId(snapshot.note.id);
      },
    });
  }, [notes, toast]);

  const togglePin = useCallback((id: string) => {
    setNotes((prev) => prev.map((n) => (n.id === id ? { ...n, pinned: !n.pinned } : n)));
  }, []);

  const openOrCreateByTitle = useCallback((title: string) => {
    const norm = normalizeTitle(title);
    const existing = notes.find((n) => normalizeTitle(n.title) === norm);
    if (existing) {
      setActiveId(existing.id);
      setView("edit");
      return;
    }
    const now = Date.now();
    const note: Note = {
      id: crypto.randomUUID(),
      title: title.trim(),
      content: "",
      folder: "",
      createdAt: now,
      updatedAt: now,
      pinned: false,
      color: null,
    };
    setNotes((prev) => [note, ...prev]);
    setActiveId(note.id);
    setView("edit");
    toast(`Создана заметка «${title.trim()}»`);
  }, [notes, toast]);

  const resetDemoVault = useCallback(() => {
    setNotes(seedNotes());
    setActiveId("seed-welcome");
    setView("preview");
    toast("Демо-ваулт восстановлен");
  }, [toast]);

  const exportVaultJson = useCallback(() => {
    const payload = { app: "onyx-vault", version: 1, exportedAt: Date.now(), notes };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "onyx-vault-export.json";
    a.click();
    URL.revokeObjectURL(url);
    toast("Ваулт экспортирован в JSON");
  }, [notes, toast]);

  const importVaultJson = useCallback((json: string) => {
    try {
      const parsed = JSON.parse(json);
      const list: Note[] = Array.isArray(parsed) ? parsed : parsed?.notes;
      if (!Array.isArray(list) || list.some((n) => typeof n?.title !== "string")) {
        toast("Не похоже на экспорт Onyx");
        return false;
      }
      const cleaned: Note[] = list.map((n) => ({
        id: typeof n.id === "string" ? n.id : crypto.randomUUID(),
        title: String(n.title ?? "Без названия"),
        content: String(n.content ?? ""),
        folder: typeof n.folder === "string" ? n.folder : "",
        createdAt: Number(n.createdAt) || Date.now(),
        updatedAt: Number(n.updatedAt) || Date.now(),
        pinned: Boolean(n.pinned),
        color: typeof n.color === "string" ? n.color : null,
      }));
      setNotes(cleaned);
      setActiveId(cleaned[0]?.id ?? null);
      toast(`Импортировано заметок: ${cleaned.length}`);
      return true;
    } catch {
      toast("Не удалось прочитать файл");
      return false;
    }
  }, [toast]);

  const downloadMarkdown = useCallback((note: Note) => {
    const blob = new Blob([`# ${note.title}\n\n${note.content}`], {
      type: "text/markdown;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${note.title.replace(/[\\/:*?"<>|]/g, "-")}.md`;
    a.click();
    URL.revokeObjectURL(url);
    toast("Заметка сохранена как .md");
  }, [toast]);

  const graph = useMemo(() => buildGraph(notes), [notes]);

  const byTitle = useMemo(() => {
    const map = new Map<string, Note>();
    for (const n of notes) map.set(normalizeTitle(n.title), n);
    return map;
  }, [notes]);

  const backlinks = useMemo<BacklinkEntry[]>(() => {
    if (!activeNote) return [];
    const out: BacklinkEntry[] = [];
    for (const n of notes) {
      if (n.id === activeNote.id) continue;
      const refs = extractWikiLinks(n.content).map(normalizeTitle);
      if (refs.includes(normalizeTitle(activeNote.title))) {
        out.push({ note: n, snippet: extractMention(n.content, activeNote.title) });
      }
    }
    return out;
  }, [notes, activeNote]);

  const outlinks = useMemo<Note[]>(() => {
    if (!activeNote) return [];
    const out: Note[] = [];
    const seen = new Set<string>();
    for (const raw of extractWikiLinks(activeNote.content)) {
      const target = byTitle.get(normalizeTitle(raw));
      if (target && target.id !== activeNote.id && !seen.has(target.id)) {
        seen.add(target.id);
        out.push(target);
      }
    }
    return out;
  }, [activeNote, byTitle]);

  const allTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of notes) for (const t of extractTags(n.content)) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count);
  }, [notes]);

  const activeTags = useMemo(
    () => (activeNote ? extractTags(activeNote.content) : []),
    [activeNote],
  );

  const stats = useMemo(() => {
    if (!activeNote) return null;
    const words = countWords(activeNote.content);
    const chars = activeNote.content.length;
    const minutes = Math.max(1, Math.round(words / 180));
    return { words, chars, minutes };
  }, [activeNote]);

  const value: VaultContextValue = {
    notes,
    activeNote,
    activeId,
    view,
    setView,
    sidebarQuery,
    setSidebarQuery,
    graphQuery,
    setGraphQuery,
    localGraph,
    setLocalGraph,
    showLabels,
    setShowLabels,
    rightPanelOpen,
    setRightPanelOpen,
    selectNote,
    createNote,
    updateNote,
    renameNote,
    deleteNote,
    togglePin,
    openOrCreateByTitle,
    resetDemoVault,
    importVaultJson,
    exportVaultJson,
    downloadMarkdown,
    graph,
    backlinks,
    outlinks,
    allTags,
    activeTags,
    stats,
    lastSavedAt,
    toast,
    dismissToast,
    toasts,
  };

  return <VaultContext.Provider value={value}>{children}</VaultContext.Provider>;
}

export function useVault(): VaultContextValue {
  const ctx = useContext(VaultContext);
  if (!ctx) throw new Error("useVault must be used inside <VaultProvider>");
  return ctx;
}

export { nodeColor };
