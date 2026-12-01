import { useMemo, useState } from "react";
import {
  Link2,
  ArrowUpRight,
  ArrowDownLeft,
  ListTree,
  Hash,
  Ghost,
  ChevronRight,
} from "lucide-react";
import { useVault } from "../vault";
import { extractOutline, extractWikiLinks, normalizeTitle } from "../lib/markdown";
import { fullDateTime } from "../lib/time";

type Tab = "links" | "outline" | "tags";

export function RightPanel() {
  const {
    activeNote,
    backlinks,
    outlinks,
    notes,
    selectNote,
    allTags,
    activeTags,
    setSidebarQuery,
    openOrCreateByTitle,
    view,
    setView,
  } = useVault();
  const [tab, setTab] = useState<Tab>("links");

  const ghostLinks = useMemo(() => {
    if (!activeNote) return [];
    const byTitle = new Set(notes.map((n) => normalizeTitle(n.title)));
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of extractWikiLinks(activeNote.content)) {
      const norm = normalizeTitle(raw);
      if (!byTitle.has(norm) && !seen.has(norm)) {
        seen.add(norm);
        out.push(raw);
      }
    }
    return out;
  }, [activeNote, notes]);

  const outline = useMemo(
    () => (activeNote ? extractOutline(activeNote.content) : []),
    [activeNote],
  );

  const jumpToHeading = (slug: string) => {
    if (view === "edit" || view === "graph") setView("preview");
    window.setTimeout(() => {
      document.getElementById(`h-${slug}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 140);
  };

  if (!activeNote) return null;

  const tabs: { id: Tab; label: string; icon: typeof Link2 }[] = [
    { id: "links", label: "Связи", icon: Link2 },
    { id: "outline", label: "Оглавление", icon: ListTree },
    { id: "tags", label: "Теги", icon: Hash },
  ];

  return (
    <aside className="flex h-full w-[272px] shrink-0 flex-col border-l border-white/[0.06] bg-[#101016]">
      {/* вкладки */}
      <div className="flex shrink-0 items-center gap-1 border-b border-white/[0.06] p-2">
        {tabs.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg text-[10.5px] font-semibold transition ${
              tab === id
                ? "bg-violet-500/15 text-violet-200"
                : "text-zinc-500 hover:bg-white/[0.04] hover:text-zinc-300"
            }`}
          >
            <Icon size={12} />
            {label}
          </button>
        ))}
      </div>

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-3">
        {/* ============ СВЯЗИ ============ */}
        {tab === "links" && (
          <div className="space-y-5">
            {/* исходящие */}
            <section>
              <div className="flex items-center gap-1.5 px-1 text-[9.5px] font-bold uppercase tracking-[0.18em] text-zinc-500">
                <ArrowUpRight size={11} className="text-violet-300/80" />
                Ведёт отсюда
                <span className="ml-auto rounded bg-white/[0.05] px-1.5 py-0.5 text-[9px] text-zinc-500">
                  {outlinks.length + ghostLinks.length}
                </span>
              </div>
              <div className="mt-1.5 space-y-1">
                {outlinks.map((n) => (
                  <button
                    key={n.id}
                    onClick={() => selectNote(n.id)}
                    className="group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-violet-500/10"
                  >
                    <ChevronRight size={11} className="shrink-0 text-zinc-600 transition group-hover:text-violet-300" />
                    <span className="truncate text-[12px] text-zinc-300 transition group-hover:text-violet-100">
                      {n.title}
                    </span>
                  </button>
                ))}
                {ghostLinks.map((title) => (
                  <button
                    key={title}
                    onClick={() => openOrCreateByTitle(title)}
                    className="group flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-red-400/5"
                    title="Заметки ещё нет — клик создаст её"
                  >
                    <Ghost size={11} className="shrink-0 text-red-300/60" />
                    <span className="truncate text-[12px] text-red-200/60 transition group-hover:text-red-200">
                      {title}
                    </span>
                  </button>
                ))}
                {outlinks.length === 0 && ghostLinks.length === 0 && (
                  <p className="px-2 py-2 text-[11px] leading-5 text-zinc-600">
                    Заметка никуда не ссылается. Напишите [[Имя заметки]] в тексте.
                  </p>
                )}
              </div>
            </section>

            {/* входящие (бэклинки) */}
            <section>
              <div className="flex items-center gap-1.5 px-1 text-[9.5px] font-bold uppercase tracking-[0.18em] text-zinc-500">
                <ArrowDownLeft size={11} className="text-teal-300/80" />
                Ссылаются сюда
                <span className="ml-auto rounded bg-white/[0.05] px-1.5 py-0.5 text-[9px] text-zinc-500">
                  {backlinks.length}
                </span>
              </div>
              <div className="mt-1.5 space-y-1.5">
                {backlinks.map(({ note, snippet }) => (
                  <button
                    key={note.id}
                    onClick={() => selectNote(note.id)}
                    className="block w-full rounded-xl border border-white/[0.05] bg-white/[0.025] p-2.5 text-left transition hover:border-violet-400/25 hover:bg-violet-500/[0.07]"
                  >
                    <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-teal-100/90">
                      <ChevronRight size={11} className="shrink-0 text-teal-400/60" />
                      <span className="truncate">{note.title}</span>
                    </div>
                    {snippet && (
                      <p className="mt-1.5 line-clamp-2 pl-4 text-[10px] italic leading-4 text-zinc-500">
                        «{snippet}»
                      </p>
                    )}
                  </button>
                ))}
                {backlinks.length === 0 && (
                  <p className="px-2 py-2 text-[11px] leading-5 text-zinc-600">
                    Пока никто не ссылается сюда. Бэклинки появятся автоматически, когда другие
                    заметки упомянут эту через [[…]].
                  </p>
                )}
              </div>
            </section>
          </div>
        )}

        {/* ============ ОГЛАВЛЕНИЕ ============ */}
        {tab === "outline" && (
          <div>
            {outline.length === 0 ? (
              <p className="px-2 py-6 text-center text-[11px] leading-5 text-zinc-600">
                В заметке нет заголовков.<br />Добавьте <span className="text-zinc-400"># Заголовок</span> —
                и он появится здесь.
              </p>
            ) : (
              outline.map((item, i) => (
                <button
                  key={`${item.slug}-${i}`}
                  onClick={() => jumpToHeading(item.slug)}
                  className="block w-full truncate rounded-md px-2 py-[5px] text-left text-[11.5px] leading-5 text-zinc-400 transition hover:bg-white/[0.04] hover:text-zinc-100"
                  style={{ paddingLeft: `${8 + (item.depth - 1) * 14}px` }}
                  title={item.text}
                >
                  {item.text}
                </button>
              ))
            )}
          </div>
        )}

        {/* ============ ТЕГИ ============ */}
        {tab === "tags" && (
          <div>
            {activeTags.length > 0 && (
              <>
                <div className="px-1 text-[9.5px] font-bold uppercase tracking-[0.18em] text-zinc-500">
                  В этой заметке
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {activeTags.map((tag) => (
                    <span
                      key={tag}
                      className="rounded-full border border-teal-400/30 bg-teal-400/10 px-2.5 py-1 text-[10.5px] font-semibold text-teal-300"
                    >
                      #{tag}
                    </span>
                  ))}
                </div>
                <div className="my-4 h-px bg-white/[0.06]" />
              </>
            )}
            <div className="px-1 text-[9.5px] font-bold uppercase tracking-[0.18em] text-zinc-500">
              Все теги ваулта
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {allTags.map(({ tag, count }) => (
                <button
                  key={tag}
                  onClick={() => setSidebarQuery(`#${tag}`)}
                  className="group flex items-center gap-1.5 rounded-full border border-white/[0.08] bg-white/[0.03] py-1 pl-2.5 pr-2 text-[10.5px] font-medium text-zinc-400 transition hover:border-teal-400/40 hover:text-teal-300"
                  title="Показать заметки с этим тегом"
                >
                  #{tag}
                  <span className="rounded-full bg-white/[0.05] px-1.5 text-[9px] text-zinc-500 transition group-hover:bg-teal-400/15 group-hover:text-teal-300">
                    {count}
                  </span>
                </button>
              ))}
              {allTags.length === 0 && (
                <p className="px-1 py-2 text-[11px] text-zinc-600">Тегов пока нет.</p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* мета внизу панели */}
      <div className="shrink-0 border-t border-white/[0.06] px-4 py-2.5 text-[9.5px] leading-4 text-zinc-600">
        <div>Создана: {fullDateTime(activeNote.createdAt)}</div>
        <div>Изменена: {fullDateTime(activeNote.updatedAt)}</div>
      </div>
    </aside>
  );
}
