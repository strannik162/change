import { Gem, Braces, HardDrive, AlignLeft, Type, Timer, MousePointer2 } from "lucide-react";
import { useVault } from "../vault";
import { countWords } from "../lib/markdown";
import { useMemo } from "react";

export function StatusBar() {
  const { stats, lastSavedAt, notes, view, graph } = useVault();

  const totalWords = useMemo(
    () => notes.reduce((acc, n) => acc + countWords(n.content), 0),
    [notes],
  );

  return (
    <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-white/[0.06] bg-[#0f0f15] px-4 text-[10px] text-zinc-500">
      <span className="flex items-center gap-1.5 font-semibold text-violet-300/80">
        <Gem size={10} strokeWidth={2.5} />
        onyx
      </span>
      <Divider />
      {view === "graph" ? (
        <span className="flex items-center gap-1.5">
          <MousePointer2 size={10} />
          граф: {graph.nodes.length} узлов · {graph.edges.length} стрелок
        </span>
      ) : (
        stats && (
          <>
            <span className="flex items-center gap-1.5" title="Слов в заметке">
              <AlignLeft size={10} />
              {stats.words.toLocaleString("ru-RU")} слов
            </span>
            <span className="hidden items-center gap-1.5 sm:flex" title="Символов">
              <Type size={10} />
              {stats.chars.toLocaleString("ru-RU")}
            </span>
            <span className="hidden items-center gap-1.5 md:flex" title="Время чтения">
              <Timer size={10} />
              {stats.minutes} мин чтения
            </span>
          </>
        )
      )}
      <Divider />
      <span className="hidden lg:inline">всего в ваулте: {totalWords.toLocaleString("ru-RU")} слов</span>

      <div className="ml-auto flex items-center gap-3">
        <span className="hidden items-center gap-1.5 sm:flex" title="Формат заметок">
          <Braces size={10} />
          Markdown
        </span>
        <span className="hidden items-center gap-1.5 md:flex" title="Данные хранятся в браузере">
          <HardDrive size={10} />
          localStorage
        </span>
        <span className="flex items-center gap-1.5" title="Последнее сохранение">
          <span className="h-1.5 w-1.5 rounded-full bg-green-400/80" />
          {lastSavedAt
            ? new Date(lastSavedAt).toLocaleTimeString("ru-RU", {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
              })
            : "—"}
        </span>
      </div>
    </footer>
  );
}

function Divider() {
  return <span className="h-3 w-px bg-white/[0.07]" />;
}
