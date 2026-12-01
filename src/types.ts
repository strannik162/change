export interface Note {
  id: string;
  title: string;
  content: string;
  /** Папка-ваулт. Пустая строка — корень. */
  folder: string;
  createdAt: number;
  updatedAt: number;
  pinned: boolean;
  /** Цвет узла на графе; null — цвет папки по умолчанию. */
  color: string | null;
}

export type ViewMode = "edit" | "split" | "preview" | "graph";

export interface GraphEdge {
  source: string;
  target: string;
}

export interface GraphNodeInfo {
  id: string;
  title: string;
  folder: string;
  color: string;
  degree: number;
}

export interface GraphData {
  nodes: GraphNodeInfo[];
  edges: GraphEdge[];
}
