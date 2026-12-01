import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Search,
  Type,
  Maximize2,
  ImageDown,
  Focus,
  X,
} from "lucide-react";
import { useVault } from "../vault";
import { FOLDER_COLORS } from "../lib/graph";

interface SimNode {
  id: string;
  title: string;
  folder: string;
  color: string;
  degree: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
}

interface SimEdge {
  source: SimNode;
  target: SimNode;
}

const REST_LENGTH = 128;
const REPULSION = 3200;
const SPRING = 0.032;
const GRAVITY = 0.0055;
const DAMPING = 0.82;

export function GraphView() {
  const {
    graph,
    activeId,
    selectNote,
    setView,
    localGraph,
    setLocalGraph,
    graphQuery,
    setGraphQuery,
    showLabels,
    setShowLabels,
    activeNote,
    toast,
  } = useVault();

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const nodesRef = useRef<Map<string, SimNode>>(new Map());
  const edgesRef = useRef<SimEdge[]>([]);
  const transformRef = useRef({ x: 0, y: 0, k: 1 });
  const sizeRef = useRef({ w: 800, h: 600 });
  const hoverRef = useRef<string | null>(null);
  const dragRef = useRef<{
    mode: "node" | "pan";
    node?: SimNode;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    offsetX: number;
    offsetY: number;
    moved: boolean;
  } | null>(null);
  const fittedOnceRef = useRef(false);
  const [, forceTick] = useState(0);

  /** Видимые узлы в режиме локального графа (эго + соседи). */
  const visibleIds = useMemo(() => {
    if (!localGraph || !activeId) return null;
    const set = new Set<string>([activeId]);
    for (const e of graph.edges) {
      if (e.source === activeId) set.add(e.target);
      if (e.target === activeId) set.add(e.source);
    }
    return set;
  }, [localGraph, activeId, graph]);

  /** Узлы, подходящие под строку фильтра. */
  const matchSet = useMemo(() => {
    const q = graphQuery.trim().toLowerCase();
    if (!q) return null;
    return new Set(
      graph.nodes.filter((n) => n.title.toLowerCase().includes(q)).map((n) => n.id),
    );
  }, [graphQuery, graph.nodes]);

  const matchSetRef = useRef(matchSet);
  matchSetRef.current = matchSet;
  const showLabelsRef = useRef(showLabels);
  showLabelsRef.current = showLabels;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  const visibleEdges = useMemo(
    () =>
      graph.edges.filter(
        (e) => !visibleIds || (visibleIds.has(e.source) && visibleIds.has(e.target)),
      ),
    [graph.edges, visibleIds],
  );

  const stats = useMemo(() => {
    const nodeCount = visibleIds ? visibleIds.size : graph.nodes.length;
    return { nodes: nodeCount, edges: visibleEdges.length };
  }, [visibleIds, graph.nodes.length, visibleEdges.length]);

  /** Пересборка сцены при изменении графа, сохраняя существующие позиции. */
  const fitView = useCallback(() => {
    const nodes = [...nodesRef.current.values()];
    const { w, h } = sizeRef.current;
    if (nodes.length === 0) {
      transformRef.current = { x: w / 2, y: h / 2, k: 1 };
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      minX = Math.min(minX, n.x - n.r);
      maxX = Math.max(maxX, n.x + n.r);
      minY = Math.min(minY, n.y - n.r);
      maxY = Math.max(maxY, n.y + n.r);
    }
    const pad = 90;
    const bw = Math.max(maxX - minX + pad * 2, 200);
    const bh = Math.max(maxY - minY + pad * 2, 200);
    const k = Math.min(w / bw, h / bh, 1.25);
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    transformRef.current = { x: w / 2 - cx * k, y: h / 2 - cy * k, k };
  }, []);

  useEffect(() => {
    const prev = nodesRef.current;
    const next = new Map<string, SimNode>();
    const list = graph.nodes.filter((n) => !visibleIds || visibleIds.has(n.id));
    const R = Math.max(150, list.length * 22);

    list.forEach((info, i) => {
      const existing = prev.get(info.id);
      if (existing) {
        existing.title = info.title;
        existing.folder = info.folder;
        existing.color = info.color;
        existing.degree = info.degree;
        existing.r = 6 + Math.min(info.degree, 8) * 2.1;
        next.set(info.id, existing);
      } else {
        const angle = (i / Math.max(list.length, 1)) * Math.PI * 2 + Math.random() * 0.5;
        next.set(info.id, {
          ...info,
          x: Math.cos(angle) * R + (Math.random() - 0.5) * 40,
          y: Math.sin(angle) * R + (Math.random() - 0.5) * 40,
          vx: 0,
          vy: 0,
          r: 6 + Math.min(info.degree, 8) * 2.1,
        });
      }
    });

    // подсказка: «орбита» новых узлов вокруг существующего центра
    nodesRef.current = next;
    edgesRef.current = visibleEdges
      .map((e) => {
        const s = next.get(e.source);
        const t = next.get(e.target);
        return s && t ? { source: s, target: t } : null;
      })
      .filter((e): e is SimEdge => e !== null);

  }, [graph, visibleIds, visibleEdges]);

  /** Размеры холста с учётом DPR. */
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;
    const apply = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      sizeRef.current = { w: rect.width, h: rect.height };
      canvas.width = Math.max(1, Math.round(rect.width * dpr));
      canvas.height = Math.max(1, Math.round(rect.height * dpr));
      canvas.style.width = `${rect.width}px`;
      canvas.style.height = `${rect.height}px`;
      if (!fittedOnceRef.current) {
        fittedOnceRef.current = true;
        fitView();
      }
      forceTick((t) => t + 1);
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(container);
    return () => ro.disconnect();
  }, []);

  /** Колесо мыши — масштаб (непассивный слушатель, чтобы глушить скролл страницы). */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const t = transformRef.current;
      const nextK = Math.min(2.6, Math.max(0.32, t.k * Math.exp(-e.deltaY * 0.00125)));
      const scale = nextK / t.k;
      transformRef.current = {
        k: nextK,
        x: mx - (mx - t.x) * scale,
        y: my - (my - t.y) * scale,
      };
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, []);

  /** Тёплый запуск при монтировании: узлы «разлетаются» из центра. */
  useEffect(() => {
    for (const n of nodesRef.current.values()) {
      n.vx += (Math.random() - 0.5) * 3;
      n.vy += (Math.random() - 0.5) * 3;
    }
  }, []);

  /** Физика + рендер. */
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let raf = 0;
    const start = performance.now();

    const step = () => {
      const nodes = [...nodesRef.current.values()];
      const edges = edgesRef.current;

      // отталкивание (все пары, граф маленький)
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i];
          const b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const distSq = dx * dx + dy * dy + 0.01;
          if (distSq > 480 * 480) continue;
          const dist = Math.sqrt(distSq);
          const f = Math.min(REPULSION / distSq, 3.2);
          const fx = (dx / dist) * f;
          const fy = (dy / dist) * f;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }

      // пружины вдоль рёбер
      for (const e of edges) {
        const dx = e.target.x - e.source.x;
        const dy = e.target.y - e.source.y;
        const dist = Math.hypot(dx, dy) || 1;
        const f = (dist - REST_LENGTH) * SPRING;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        e.source.vx += fx;
        e.source.vy += fy;
        e.target.vx -= fx;
        e.target.vy -= fy;
      }

      // гравитация к центру + затухание
      const dragNode = dragRef.current?.mode === "node" ? dragRef.current.node : null;
      for (const n of nodes) {
        if (dragNode === n) continue;
        n.vx += -n.x * GRAVITY;
        n.vy += -n.y * GRAVITY;
        n.vx *= DAMPING;
        n.vy *= DAMPING;
        if (Math.abs(n.vx) < 0.02) n.vx = 0;
        if (Math.abs(n.vy) < 0.02) n.vy = 0;
        n.x += n.vx;
        n.y += n.vy;
      }

      draw(ctx, performance.now() - start);
      raf = requestAnimationFrame(step);
    };

    const draw = (context: CanvasRenderingContext2D, elapsed: number) => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const { w, h } = sizeRef.current;
      const t = transformRef.current;
      const nodes = [...nodesRef.current.values()];
      const edges = edgesRef.current;
      const hover = hoverRef.current;
      const active = activeIdRef.current;
      const match = matchSetRef.current;

      const isDim = (id: string) => match !== null && !match.has(id);

      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, w, h);
      context.translate(t.x, t.y);
      context.scale(t.k, t.k);
      context.lineCap = "round";

      const edgeSet = new Set(edges.map((e) => `${e.source.id}→${e.target.id}`));
      const reciprocal = (e: SimEdge) => edgeSet.has(`${e.target.id}→${e.source.id}`);

      // ---------- рёбра ----------
      for (const e of edges) {
        const a = e.source;
        const b = e.target;
        const dim = isDim(a.id) || isDim(b.id);
        const touchesHover = hover !== null && (a.id === hover || b.id === hover);
        const touchesActive = active !== null && (a.id === active || b.id === active);

        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const nx = -(b.y - a.y);
        const ny = b.x - a.x;
        const nlen = Math.hypot(nx, ny) || 1;
        const bend = reciprocal(e) ? (a.id < b.id ? 1 : -1) * 26 : 0;
        const cx = mx + (nx / nlen) * bend;
        const cy = my + (ny / nlen) * bend;

        const angIn = Math.atan2(cy - a.y, cx - a.x);
        const angOut = Math.atan2(b.y - cy, b.x - cx);

        const sx = a.x + Math.cos(angIn) * (a.r + 2);
        const sy = a.y + Math.sin(angIn) * (a.r + 2);
        const ex = b.x - Math.cos(angOut) * (b.r + 7);
        const ey = b.y - Math.sin(angOut) * (b.r + 7);

        let stroke: string;
        let width: number;
        if (dim) {
          stroke = "rgba(140,140,160,0.06)";
          width = 1;
        } else if (touchesHover) {
          stroke = "rgba(169,156,255,0.9)";
          width = 2;
        } else if (touchesActive) {
          stroke = "rgba(139,124,246,0.55)";
          width = 1.6;
        } else {
          stroke = "rgba(148,150,175,0.34)";
          width = 1.25;
        }

        context.strokeStyle = stroke;
        context.lineWidth = width;
        context.beginPath();
        context.moveTo(sx, sy);
        context.quadraticCurveTo(cx, cy, ex, ey);
        context.stroke();

        // стрелка (треугольник на конце)
        const head = dim ? 6.5 : 8.5;
        context.save();
        context.translate(ex, ey);
        context.rotate(angOut);
        context.beginPath();
        context.moveTo(head, 0);
        context.lineTo(-head * 0.72, -head * 0.58);
        context.lineTo(-head * 0.72, head * 0.58);
        context.closePath();
        context.fillStyle = stroke;
        context.fill();
        context.restore();
      }

      // ---------- узлы ----------
      for (const n of nodes) {
        const dim = isDim(n.id);
        const isHover = hover === n.id;
        const isActive = active === n.id;
        const pulse = isActive ? 0.5 + 0.5 * Math.sin(elapsed / 480) : 0;

        context.save();
        context.globalAlpha = dim ? 0.14 : 1;

        if (isActive || isHover) {
          context.shadowColor = n.color;
          context.shadowBlur = isActive ? 26 + pulse * 14 : 20;
        }

        const grad = context.createRadialGradient(
          n.x - n.r * 0.35,
          n.y - n.r * 0.4,
          n.r * 0.15,
          n.x,
          n.y,
          n.r,
        );
        grad.addColorStop(0, lighten(n.color, 0.42));
        grad.addColorStop(0.62, n.color);
        grad.addColorStop(1, darken(n.color, 0.42));
        context.fillStyle = grad;
        context.beginPath();
        context.arc(n.x, n.y, n.r, 0, Math.PI * 2);
        context.fill();
        context.shadowBlur = 0;

        // ободок
        context.lineWidth = isActive ? 2.6 : 1.4;
        context.strokeStyle = isActive
          ? `rgba(255,255,255,${0.75 + pulse * 0.25})`
          : "rgba(12,12,18,0.85)";
        context.stroke();

        // активный узел — кольцо-орбита
        if (isActive) {
          context.globalAlpha = dim ? 0.14 : 0.35 + pulse * 0.3;
          context.setLineDash([5, 7]);
          context.lineWidth = 1.4;
          context.strokeStyle = n.color;
          context.beginPath();
          context.arc(n.x, n.y, n.r + 6 + pulse * 2.5, 0, Math.PI * 2);
          context.stroke();
          context.setLineDash([]);
        }

        context.restore();
      }

      // ---------- подписи ----------
      const labelAll = showLabelsRef.current && t.k > 0.52;
      for (const n of nodes) {
        const dim = isDim(n.id);
        const important = n.degree >= 4;
        const show =
          !dim && (labelAll || hover === n.id || active === n.id || (important && t.k > 0.75));
        if (!show) continue;
        const emphasize = hover === n.id || active === n.id;
        context.save();
        context.font = `${emphasize ? "600 " : "500 "}11.5px Inter, system-ui, sans-serif`;
        context.textAlign = "center";
        context.textBaseline = "top";
        context.lineWidth = 3.4;
        context.strokeStyle = "rgba(12,12,16,0.92)";
        const label = n.title.length > 42 ? n.title.slice(0, 41) + "…" : n.title;
        const ty = n.y + n.r + 6;
        context.strokeText(label, n.x, ty);
        context.fillStyle = emphasize ? "#f0edff" : "#b9b9c6";
        context.fillText(label, n.x, ty);
        context.restore();
      }
    };

    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Выбор узла под курсором. */
  const hitTest = useCallback((sx: number, sy: number): SimNode | null => {
    const t = transformRef.current;
    const wx = (sx - t.x) / t.k;
    const wy = (sy - t.y) / t.k;
    let best: SimNode | null = null;
    let bestDist = Infinity;
    for (const n of nodesRef.current.values()) {
      const d = Math.hypot(n.x - wx, n.y - wy);
      if (d < n.r + 4 && d < bestDist) {
        best = n;
        bestDist = d;
      }
    }
    return best;
  }, []);

  const localPos = useCallback((e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }, []);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const pos = localPos(e);
      e.currentTarget.setPointerCapture(e.pointerId);
      const hit = hitTest(pos.x, pos.y);
      const t = transformRef.current;
      if (hit) {
        dragRef.current = {
          mode: "node",
          node: hit,
          startX: pos.x,
          startY: pos.y,
          lastX: pos.x,
          lastY: pos.y,
          offsetX: hit.x - (pos.x - t.x) / t.k,
          offsetY: hit.y - (pos.y - t.y) / t.k,
          moved: false,
        };
      } else {
        dragRef.current = {
          mode: "pan",
          startX: pos.x,
          startY: pos.y,
          lastX: pos.x,
          lastY: pos.y,
          offsetX: 0,
          offsetY: 0,
          moved: false,
        };
      }
    },
    [hitTest, localPos],
  );

  const onPointerMove = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const pos = localPos(e);
      const drag = dragRef.current;
      const canvas = canvasRef.current!;
      if (drag) {
        const dx = pos.x - drag.lastX;
        const dy = pos.y - drag.lastY;
        if (Math.abs(pos.x - drag.startX) + Math.abs(pos.y - drag.startY) > 4) drag.moved = true;
        if (drag.mode === "node" && drag.node) {
          const t = transformRef.current;
          drag.node.x = (pos.x - t.x) / t.k + drag.offsetX;
          drag.node.y = (pos.y - t.y) / t.k + drag.offsetY;
          drag.node.vx = 0;
          drag.node.vy = 0;
          canvas.style.cursor = "grabbing";
        } else {
          transformRef.current.x += dx;
          transformRef.current.y += dy;
          canvas.style.cursor = "grabbing";
        }
        drag.lastX = pos.x;
        drag.lastY = pos.y;
      } else {
        const hit = hitTest(pos.x, pos.y);
        hoverRef.current = hit?.id ?? null;
        canvas.style.cursor = hit ? "pointer" : "grab";
      }
    },
    [hitTest, localPos],
  );

  const onPointerUp = useCallback(
    (e: React.PointerEvent<HTMLCanvasElement>) => {
      const drag = dragRef.current;
      dragRef.current = null;
      const canvas = canvasRef.current!;
      canvas.style.cursor = "grab";
      if (drag && !drag.moved && drag.mode === "node" && drag.node) {
        selectNote(drag.node.id);
        setView("split");
      }
      void e;
    },
    [selectNote, setView],
  );

  const onPointerLeave = useCallback(() => {
    hoverRef.current = null;
  }, []);

  const exportPng = useCallback(() => {
    const source = canvasRef.current;
    if (!source) return;
    const off = document.createElement("canvas");
    off.width = source.width;
    off.height = source.height;
    const ctx = off.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#0d0d12";
    ctx.fillRect(0, 0, off.width, off.height);
    const glow = ctx.createRadialGradient(
      off.width * 0.66, off.height * 0.32, 0,
      off.width * 0.66, off.height * 0.32, off.width * 0.7,
    );
    glow.addColorStop(0, "rgba(139,124,246,0.14)");
    glow.addColorStop(1, "rgba(139,124,246,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, off.width, off.height);
    ctx.drawImage(source, 0, 0);
    off.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "onyx-graph.png";
      a.click();
      URL.revokeObjectURL(url);
      toast("Граф сохранён как PNG");
    }, "image/png");
  }, [toast]);

  const presentFolders = useMemo(() => {
    const set = new Set<string>();
    for (const n of graph.nodes) set.add(n.folder);
    return [...set].sort((a, b) => a.localeCompare(b, "ru"));
  }, [graph.nodes]);

  return (
    <div className="graph-bg relative flex h-full min-w-0 flex-1 flex-col overflow-hidden">
      <div ref={containerRef} className="graph-dots relative min-h-0 flex-1">
        <canvas
          ref={canvasRef}
          className="absolute inset-0 touch-none"
          style={{ cursor: "grab" }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerLeave}
          onDoubleClick={fitView}
        />

        {/* сверху слева: заголовок и статистика */}
        <div className="pointer-events-none absolute left-5 top-5 select-none">
          <div className="text-[10px] font-bold uppercase tracking-[0.22em] text-violet-300/70">
            Onyx Graph
          </div>
          <h2 className="mt-1 font-serif text-[26px] font-semibold leading-8 text-zinc-100">
            Граф связей
          </h2>
          <div className="mt-2 flex items-center gap-2 text-[10.5px] font-medium text-zinc-500">
            <span className="rounded-md border border-white/[0.07] bg-black/40 px-2 py-1 backdrop-blur-sm">
              {stats.nodes} узлов
            </span>
            <span className="rounded-md border border-white/[0.07] bg-black/40 px-2 py-1 backdrop-blur-sm">
              {stats.edges} стрелок
            </span>
            {matchSet && (
              <span className="rounded-md border border-violet-400/30 bg-violet-400/10 px-2 py-1 text-violet-300 backdrop-blur-sm">
                найдено: {matchSet.size}
              </span>
            )}
          </div>
        </div>

        {/* сверху справа: инструменты */}
        <div className="absolute right-5 top-5 flex items-center gap-1.5">
          <div className="flex h-9 items-center gap-2 rounded-xl border border-white/[0.08] bg-black/55 px-3 backdrop-blur-md transition focus-within:border-violet-400/40">
            <Search size={13} className="shrink-0 text-zinc-500" />
            <input
              value={graphQuery}
              onChange={(e) => setGraphQuery(e.target.value)}
              placeholder="Подсветить заметку…"
              className="w-36 bg-transparent text-[12px] text-zinc-200 outline-none placeholder:text-zinc-600"
            />
            {graphQuery && (
              <button onClick={() => setGraphQuery("")} className="text-zinc-500 hover:text-zinc-200">
                <X size={13} />
              </button>
            )}
          </div>

          <button
            onClick={() => setLocalGraph(!localGraph)}
            disabled={!activeNote}
            className={`flex h-9 w-9 items-center justify-center rounded-xl border backdrop-blur-md transition disabled:opacity-30 ${
              localGraph
                ? "border-violet-400/50 bg-violet-500/25 text-violet-200"
                : "border-white/[0.08] bg-black/55 text-zinc-400 hover:text-zinc-100"
            }`}
            title={activeNote ? `Локальный граф вокруг «${activeNote.title}»` : "Откройте заметку"}
          >
            <Focus size={16} />
          </button>
          <button
            onClick={() => setShowLabels(!showLabels)}
            className={`flex h-9 w-9 items-center justify-center rounded-xl border backdrop-blur-md transition ${
              showLabels
                ? "border-violet-400/50 bg-violet-500/25 text-violet-200"
                : "border-white/[0.08] bg-black/55 text-zinc-400 hover:text-zinc-100"
            }`}
            title="Подписи узлов"
          >
            <Type size={16} />
          </button>
          <button
            onClick={fitView}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-black/55 text-zinc-400 backdrop-blur-md transition hover:text-zinc-100"
            title="Вписать в экран"
          >
            <Maximize2 size={16} />
          </button>
          <button
            onClick={exportPng}
            className="flex h-9 w-9 items-center justify-center rounded-xl border border-white/[0.08] bg-black/55 text-zinc-400 backdrop-blur-md transition hover:text-zinc-100"
            title="Сохранить граф как PNG"
          >
            <ImageDown size={16} />
          </button>
        </div>

        {/* снизу слева: легенда папок */}
        <div className="pointer-events-none absolute bottom-14 left-5 select-none">
          <div className="rounded-xl border border-white/[0.06] bg-black/45 px-3 py-2 backdrop-blur-md">
            <div className="text-[9px] font-bold uppercase tracking-[0.18em] text-zinc-500">
              Цвета по папкам
            </div>
            <div className="mt-1.5 space-y-1">
              {presentFolders.map((folder) => (
                <div key={folder || "root"} className="flex items-center gap-2">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ background: FOLDER_COLORS[folder] ?? "#8b7cf6" }}
                  />
                  <span className="text-[10.5px] text-zinc-400">{folder || "Корень"}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* снизу по центру: подсказка */}
        <div className="pointer-events-none absolute bottom-3.5 left-1/2 -translate-x-1/2 select-none whitespace-nowrap text-[10.5px] font-medium text-zinc-600">
          Колесо — масштаб · Тянуть фон — панорама · Клик по узлу — открыть · Тянуть узел — переместить · Двойной клик — вписать
        </div>
      </div>
    </div>
  );
}

/* ---------- цветовые утилиты ---------- */
function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const v = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}
function rgbToHex([r, g, b]: [number, number, number]): string {
  const c = (x: number) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0");
  return `#${c(r)}${c(g)}${c(b)}`;
}
function lighten(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex([r + (255 - r) * amount, g + (255 - g) * amount, b + (255 - b) * amount]);
}
function darken(hex: string, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex([r * (1 - amount), g * (1 - amount), b * (1 - amount)]);
}
