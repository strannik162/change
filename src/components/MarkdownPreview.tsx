import { memo, useMemo, useCallback } from "react";
import { useVault } from "../vault";
import { normalizeTitle, renderNoteHtml } from "../lib/markdown";

export const MarkdownPreview = memo(function MarkdownPreview() {
  const { activeNote, notes, openOrCreateByTitle } = useVault();

  const titleSet = useMemo(
    () => new Set(notes.map((n) => normalizeTitle(n.title))),
    [notes],
  );

  const html = useMemo(
    () => (activeNote ? renderNoteHtml(activeNote.content, titleSet) : ""),
    [activeNote, titleSet],
  );

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      const anchor = (e.target as HTMLElement).closest("a[data-target]") as HTMLAnchorElement | null;
      if (!anchor) return;
      e.preventDefault();
      const target = anchor.dataset.target;
      if (target) openOrCreateByTitle(target);
    },
    [openOrCreateByTitle],
  );

  if (!activeNote) return null;

  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div
        className="markdown-body mx-auto w-full max-w-[46rem] px-10 pb-28 pt-8"
        onClick={handleClick}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
});
