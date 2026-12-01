import type { GraphData, GraphEdge, Note } from "../types";
import { extractWikiLinks, normalizeTitle } from "./markdown";

export const FOLDER_COLORS: Record<string, string> = {
  "": "#8b7cf6", // корень — фиолет
  Проекты: "#f2b04e", // янтарь
  Идеи: "#3ad6bd", // бирюза
  Ресурсы: "#6ea8fe", // синий
};

export function folderColor(folder: string): string {
  return FOLDER_COLORS[folder] ?? FOLDER_COLORS[""];
}

export function nodeColor(note: Note): string {
  return note.color ?? folderColor(note.folder);
}

/**
 * Граф ваулта: узлы — заметки, направленные рёбра — вики-ссылки [[...]].
 * Ссылки на несуществующие заметки игнорируются (как «нет связи»).
 */
export function buildGraph(notes: Note[]): GraphData {
  const byTitle = new Map<string, string>();
  for (const n of notes) byTitle.set(normalizeTitle(n.title), n.id);

  const degree = new Map<string, number>();
  const seen = new Set<string>();
  const edges: GraphEdge[] = [];

  for (const note of notes) {
    for (const rawTitle of extractWikiLinks(note.content)) {
      const targetId = byTitle.get(normalizeTitle(rawTitle));
      if (!targetId || targetId === note.id) continue;
      const key = `${note.id}→${targetId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ source: note.id, target: targetId });
      degree.set(note.id, (degree.get(note.id) ?? 0) + 1);
      degree.set(targetId, (degree.get(targetId) ?? 0) + 1);
    }
  }

  const nodes = notes.map((n) => ({
    id: n.id,
    title: n.title,
    folder: n.folder,
    color: nodeColor(n),
    degree: degree.get(n.id) ?? 0,
  }));

  return { nodes, edges };
}
