import { marked } from "marked";
import DOMPurify from "dompurify";

const WIKILINK_RE = /\[\[([^\[\]|\n]{1,120})(?:\|([^\[\]\n]{1,120}))?\]\]/g;
const TAG_RE = /(^|\s)#([\p{L}\p{N}_][\p{L}\p{N}_/-]{1,40})/gu;
const CODE_RE = /(```[\s\S]*?```|`[^`\n]*`)/g;

export function normalizeTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Убирает кодовые фрагменты, чтобы не ловить ссылки внутри них. */
function stripCode(content: string): string {
  return content.replace(CODE_RE, (m) => " ".repeat(m.length));
}

/** Названия вики-ссылок из текста заметки (без дублей, в порядке появления). */
export function extractWikiLinks(content: string): string[] {
  const clean = stripCode(content);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of clean.matchAll(WIKILINK_RE)) {
    const title = match[1].trim();
    const key = normalizeTitle(title);
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(title);
    }
  }
  return out;
}

/** Теги вида #tag из текста заметки. */
export function extractTags(content: string): string[] {
  const clean = stripCode(content);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of clean.matchAll(TAG_RE)) {
    const tag = match[2].toLowerCase();
    if (!seen.has(tag)) {
      seen.add(tag);
      out.push(tag);
    }
  }
  return out;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Фрагмент вокруг первого [[Title]] / [[Title|alias]] для панели «Упоминания». */
export function extractMention(content: string, title: string): string | null {
  const re = new RegExp(
    `\\[\\[${escapeRegExp(title)}(\\|[^\\]\\n]*)?\\]\\]`,
    "i",
  );
  const m = re.exec(content);
  if (!m) return null;
  const start = Math.max(0, m.index - 90);
  const end = Math.min(content.length, m.index + m[0].length + 110);
  let snippet = content.slice(start, end).replace(/\s+/g, " ").trim();
  if (start > 0) snippet = "…" + snippet;
  if (end < content.length) snippet = snippet + "…";
  // подсвечиваем саму ссылку текстом без скобок
  return snippet.replace(/\[\[|\]\]/g, "");
}

/** Текст с вики-ссылками и тегами → безопасный HTML с классами для клика. */
export function renderNoteHtml(
  content: string,
  noteTitles: Set<string>,
): string {
  // 1. Разбиваем на сегменты «код / текст»
  const segments = content.split(CODE_RE);
  const linked = segments
    .map((seg, i) => {
      const isCode = i % 2 === 1;
      if (isCode) return seg;
      let out = seg;
      out = out.replace(WIKILINK_RE, (_m, targetRaw: string, aliasRaw?: string) => {
        const target = targetRaw.trim();
        const alias = (aliasRaw ?? target).trim();
        const exists = noteTitles.has(normalizeTitle(target));
        return `<a href="#" class="wiki-link${exists ? "" : " wiki-link--missing"}" data-target="${escapeHtml(target)}">${escapeHtml(alias)}</a>`;
      });
      out = out.replace(
        TAG_RE,
        (_m, lead: string, tag: string) => `${lead}<span class="tag-pill">#${escapeHtml(tag)}</span>`,
      );
      return out;
    })
    .join("");

  // 2. Markdown → HTML
  let html = marked.parse(linked, {
    gfm: true,
    breaks: true,
    async: false,
  }) as string;

  // 3. Заголовкам — якоря для оглавления
  html = html.replace(/<h([1-4])>([\s\S]*?)<\/h\1>/g, (_m, depth: string, inner: string) => {
    const text = inner.replace(/<[^>]+>/g, "").trim();
    return `<h${depth} id="h-${headingSlug(text)}">${inner}</h${depth}>`;
  });

  // 4. Санитизация
  return DOMPurify.sanitize(html, {
    ADD_ATTR: ["data-target", "id", "class"],
  });
}

export function headingSlug(text: string): string {
  return (
    text
      .toLowerCase()
      .trim()
      .replace(/[^\p{L}\p{N}\s-]/gu, "")
      .replace(/\s+/g, "-")
      .replace(/-+/g, "-") || "section"
  );
}

export interface OutlineItem {
  depth: number;
  text: string;
  slug: string;
}

/** Оглавление по заголовкам markdown (без учёта кода). */
export function extractOutline(content: string): OutlineItem[] {
  const clean = stripCode(content);
  const out: OutlineItem[] = [];
  for (const line of clean.split("\n")) {
    const m = /^(#{1,4})\s+(.+?)\s*#*\s*$/.exec(line);
    if (m) {
      const text = m[2].replace(/\*\*|__|`/g, "").replace(/\[\[([^\]|]*)\|?[^\]]*\]\]/g, "$1").trim();
      out.push({ depth: m[1].length, text, slug: headingSlug(text) });
    }
  }
  return out;
}

/** Грубое число слов (без markdown-разметки) для счётчика. */
export function countWords(content: string): number {
  const clean = stripCode(content)
    .replace(WIKILINK_RE, (_m, t: string, a?: string) => a ?? t)
    .replace(/[#>*_`|\-[\]()!]/g, " ");
  const words = clean.trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return words.length;
}
