import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { navigate } from '../lib/router';
import type { Display, Etymology, Lexeme } from '../types';

// Word boxes and flow bands share this exact fill with no stroke, so a box
// reads as a continuation of its flows rather than a distinct shape on top
// of them — matching the original app's fluvial view, which used one
// semi-transparent "normal" fill for both, stroke: none.
//
// Each ancestor's outgoing flows (one per character range per descendant)
// are combined into a SINGLE <path> with fill-rule: nonzero, exactly like
// the original's buildPath — that's what makes overlapping flows from the
// same word render as one flat region instead of stacking. Separate
// ancestors stay separate <path> elements, so where two different words'
// flows actually cross, the semi-transparent fill legitimately doubles up
// and reads darker — additive between words, flat within one word.
const FLOW_FILL = 'rgba(47, 95, 168, 0.22)';

function fitToContent(nodeList: GraphNode[]): { tx: number; ty: number; scale: number } {
  if (!nodeList.length) return { tx: 0, ty: 0, scale: 1 };
  const pad = 40;
  const minX = Math.min(...nodeList.map((n) => n.x - n.width / 2)) - pad;
  const maxX = Math.max(...nodeList.map((n) => n.x + n.width / 2)) + pad;
  const minY = Math.min(...nodeList.map((n) => n.y - n.height / 2)) - pad;
  const maxY = Math.max(...nodeList.map((n) => n.y + n.height / 2)) + pad;
  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);
  const scale = Math.min(VIEW_W / contentW, VIEW_H / contentH, 2);
  return {
    scale,
    tx: (VIEW_W - contentW * scale) / 2 - minX * scale,
    ty: (VIEW_H - contentH * scale) / 2 - minY * scale,
  };
}

interface RawNode {
  id: string;
  form: string;
  languageId: string;
  native: boolean;
}
interface RawEdge {
  descendantId: string;
  ancestorId: string;
  ranges: { start: number; end: number }[] | null;
}
interface GraphNode {
  id: string;
  form: string;
  languageId: string;
  native: boolean;
  width: number;
  height: number;
  x: number; // center
  y: number; // center
}

const NODE_HEIGHT = 32;
const NODE_PAD_X = 10;
const NODE_GAP = 28;
const ROW_HEIGHT = 110;
const TOP_PAD = 30;
const VIEW_W = 800;
const VIEW_H = 460;

// Every node's y must land on this same grid (base + a whole multiple of
// ROW_HEIGHT) — depth 0 sits at BASE_Y by construction (see defaultY below),
// so snapping anything, saved or dragged, against BASE_Y keeps every node's
// row aligned to the same set of levels instead of each node snapping
// relative to wherever it happened to start.
const BASE_Y = TOP_PAD + NODE_HEIGHT / 2;
function snapToGrid(y: number) {
  return BASE_Y + Math.round((y - BASE_Y) / ROW_HEIGHT) * ROW_HEIGHT;
}

// The language-wide aggregate etymology display, rendered the way the
// original app's "fluvial" view did it: words are text-fit boxes laid out
// by generation (root ancestors at top), connected by flowing bands whose
// width at the descendant end matches exactly the character range
// (grapheme_ranges) attributed to that ancestor — not plain lines between
// circles. Node positions persist in `display.config.positions`; a node
// without a saved position (a freshly added lexeme) gets the layout
// algorithm's computed slot, while every already-positioned node keeps
// its saved spot exactly, so edits never reshuffle the whole graph.
export default function LanguageEtymologyDisplay({
  display,
  languageId,
  canEdit,
}: {
  display: Display;
  languageId: string;
  canEdit: boolean;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const measureRef = useRef<SVGTextElement>(null);
  const [rawNodes, setRawNodes] = useState<RawNode[] | null>(null);
  const [edges, setEdges] = useState<RawEdge[]>([]);
  const [nodes, setNodes] = useState<GraphNode[]>([]);
  const [charOffsetsById, setCharOffsetsById] = useState<Record<string, number[]>>({});
  const [loaded, setLoaded] = useState(false);

  const [tx, setTx] = useState(0);
  const [ty, setTy] = useState(0);
  const [scale, setScale] = useState(1);
  const panRef = useRef<{ startX: number; startY: number; startTx: number; startTy: number } | null>(null);
  const dragRef = useRef<{
    id: string;
    offsetX: number;
    offsetY: number;
    snapshot: Map<string, { x: number; y: number }>;
    moved: boolean;
  } | null>(null);

  // Deduped ancestor/descendant adjacency, derived from the etymology
  // edges — a (ancestor, descendant) pair can appear more than once (one
  // row per grapheme range), so this collapses that to one edge per pair
  // for the level-cascade logic below.
  const relations = useMemo(() => {
    const parentsOf = new Map<string, string[]>();
    const childrenOf = new Map<string, string[]>();
    const seen = new Set<string>();
    edges.forEach((e) => {
      const key = `${e.descendantId}>${e.ancestorId}`;
      if (seen.has(key)) return;
      seen.add(key);
      const p = parentsOf.get(e.descendantId) || [];
      p.push(e.ancestorId);
      parentsOf.set(e.descendantId, p);
      const c = childrenOf.get(e.ancestorId) || [];
      c.push(e.descendantId);
      childrenOf.set(e.ancestorId, c);
    });
    return { parentsOf, childrenOf };
  }, [edges]);

  useEffect(() => {
    let active = true;
    (async () => {
      const { data: nativeLexemes } = await supabase.from('lexemes').select('*').eq('language_id', languageId);
      const nativeIds = (nativeLexemes || []).map((w: Lexeme) => w.id);

      const { data: etys } = nativeIds.length
        ? await supabase.from('etymologies').select('*').in('descendant_lexeme_id', nativeIds)
        : { data: [] as Etymology[] };

      const ancestorIds = [...new Set((etys || []).map((e) => e.ancestor_lexeme_id))].filter((id) => !nativeIds.includes(id));
      const { data: ancestorLexemes } = ancestorIds.length
        ? await supabase.from('lexemes').select('*').in('id', ancestorIds)
        : { data: [] as Lexeme[] };

      if (!active) return;

      const nativeIdSet = new Set(nativeIds);
      const allLexemes = [...(nativeLexemes || []), ...(ancestorLexemes || [])];
      setRawNodes(allLexemes.map((w) => ({ id: w.id, form: w.form, languageId: w.language_id, native: nativeIdSet.has(w.id) })));
      setEdges((etys || []).map((e) => ({ descendantId: e.descendant_lexeme_id, ancestorId: e.ancestor_lexeme_id, ranges: e.grapheme_ranges })));
    })();
    return () => {
      active = false;
    };
  }, [languageId, display.id]);

  // Layout: runs once raw data is in and the hidden measurer is mounted.
  useEffect(() => {
    if (!rawNodes || !measureRef.current) return;
    const measureEl = measureRef.current;

    function charOffsets(word: string): number[] {
      const offsets = [0];
      let cum = 0;
      for (const ch of word) {
        measureEl.textContent = ch;
        cum += measureEl.getBBox().width || 6;
        offsets.push(cum);
      }
      return offsets;
    }

    const offsetsById: Record<string, number[]> = {};
    const widthById: Record<string, number> = {};
    rawNodes.forEach((n) => {
      const offsets = n.form.length ? charOffsets(n.form) : [0, 10];
      offsetsById[n.id] = offsets;
      widthById[n.id] = offsets[offsets.length - 1] + NODE_PAD_X * 2;
    });

    const parentsOf = new Map<string, string[]>();
    edges.forEach((e) => {
      const list = parentsOf.get(e.descendantId) || [];
      list.push(e.ancestorId);
      parentsOf.set(e.descendantId, list);
    });

    const depthById = new Map<string, number>();
    function depthOf(id: string, seen: Set<string>): number {
      if (depthById.has(id)) return depthById.get(id)!;
      if (seen.has(id)) return 0; // cycle guard — shouldn't happen, DB checks for cycles
      seen.add(id);
      const parents = parentsOf.get(id) || [];
      const d = parents.length ? Math.max(...parents.map((p) => depthOf(p, seen))) + 1 : 0;
      depthById.set(id, d);
      return d;
    }
    rawNodes.forEach((n) => depthOf(n.id, new Set()));

    const rows = new Map<number, string[]>();
    rawNodes.forEach((n) => {
      const d = depthById.get(n.id)!;
      const list = rows.get(d) || [];
      list.push(n.id);
      rows.set(d, list);
    });
    const maxDepth = Math.max(0, ...rows.keys());
    const formById = Object.fromEntries(rawNodes.map((n) => [n.id, n.form]));
    const xById = new Map<string, number>();

    for (let d = 0; d <= maxDepth; d++) {
      const ids = rows.get(d) || [];
      if (d === 0) {
        ids.sort((a, b) => formById[a].localeCompare(formById[b]));
      } else {
        ids.sort((a, b) => {
          const avgX = (id: string) => {
            const parents = parentsOf.get(id) || [];
            if (!parents.length) return 0;
            return parents.reduce((s, p) => s + (xById.get(p) || 0), 0) / parents.length;
          };
          return avgX(a) - avgX(b);
        });
      }
      let cursor = 0;
      ids.forEach((id) => {
        const w = widthById[id];
        xById.set(id, cursor + w / 2);
        cursor += w + NODE_GAP;
      });
    }

    const savedPositions = (display.config.positions as Record<string, { x: number; y: number }>) || {};
    const built: GraphNode[] = rawNodes.map((n) => {
      const saved = savedPositions[n.id];
      const defaultX = xById.get(n.id)!;
      const defaultY = BASE_Y + depthById.get(n.id)! * ROW_HEIGHT;
      return {
        id: n.id,
        form: n.form,
        languageId: n.languageId,
        native: n.native,
        width: widthById[n.id],
        height: NODE_HEIGHT,
        x: saved ? saved.x : defaultX,
        // Re-snap a saved y to the shared grid — older saved positions were
        // snapped relative to each node's own drag-start position rather
        // than to a common base, so they can otherwise sit at a level no
        // other node shares.
        y: saved ? snapToGrid(saved.y) : defaultY,
      };
    });

    setCharOffsetsById(offsetsById);
    setNodes(built);
    setLoaded(true);
    const fit = fitToContent(built);
    setTx(fit.tx);
    setTy(fit.ty);
    setScale(fit.scale);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rawNodes, edges, display.id]);

  async function persistPositions(next: GraphNode[]) {
    const positions: Record<string, { x: number; y: number }> = {};
    next.forEach((n) => {
      positions[n.id] = { x: n.x, y: n.y };
    });
    await supabase.from('displays').update({ config: { ...display.config, positions } }).eq('id', display.id);
  }

  function toWorld(clientX: number, clientY: number) {
    const rect = svgRef.current!.getBoundingClientRect();
    return { x: (clientX - rect.left - tx) / scale, y: (clientY - rect.top - ty) / scale };
  }

  function onNodeDown(e: React.MouseEvent, n: GraphNode) {
    e.stopPropagation();
    if (!canEdit) {
      navigate(`/lexemes/${n.id}`);
      return;
    }
    const w = toWorld(e.clientX, e.clientY);
    const snapshot = new Map(nodes.filter((x) => x.id !== n.id).map((x) => [x.id, { x: x.x, y: x.y }]));
    dragRef.current = { id: n.id, offsetX: w.x - n.x, offsetY: w.y - n.y, snapshot, moved: false };
  }

  function onBackgroundDown(e: React.MouseEvent) {
    panRef.current = { startX: e.clientX, startY: e.clientY, startTx: tx, startTy: ty };
  }

  // Mirrors the original's drag preview: X follows the cursor freely, Y
  // snaps to the nearest full row on the shared grid (not relative to where
  // the node started — that would let each node drift to its own offset
  // instead of a level every node shares). Every frame resets every OTHER
  // node to its drag-start position before re-applying cascades for the
  // node's CURRENT y — so cascades never accumulate across frames, and
  // moving back undoes them cleanly.
  function onSvgMouseMove(e: React.MouseEvent<SVGSVGElement>) {
    if (dragRef.current) {
      const d = dragRef.current;
      d.moved = true;
      const w = toWorld(e.clientX, e.clientY);
      const newX = w.x - d.offsetX;
      const unsnappedY = w.y - d.offsetY;
      const newY = snapToGrid(unsnappedY);

      const working = new Map(d.snapshot);
      working.set(d.id, { x: newX, y: newY });
      cascadeFrom(d.id, newY, working);

      setNodes((prev) => prev.map((n) => (working.has(n.id) ? { ...n, x: working.get(n.id)!.x, y: working.get(n.id)!.y } : n)));
    } else if (panRef.current) {
      const { startX, startY, startTx, startTy } = panRef.current;
      setTx(startTx + (e.clientX - startX));
      setTy(startTy + (e.clientY - startY));
    }
  }

  function onSvgMouseUp() {
    if (dragRef.current) {
      const { id, moved } = dragRef.current;
      dragRef.current = null;
      if (moved) {
        setNodes((current) => {
          const working = new Map(current.map((n) => [n.id, { x: n.x, y: n.y }]));
          cascadeFrom(id, working.get(id)!.y, working);
          resolveXCollisions(working, current);
          const finalized = current.map((n) => ({ ...n, x: working.get(n.id)!.x, y: working.get(n.id)!.y }));
          persistPositions(finalized);
          return finalized;
        });
      } else {
        navigate(`/lexemes/${id}`);
      }
    }
    panRef.current = null;
  }

  // Pushes descendants down (and/or ancestors up, independently) through
  // `working` until the constraint "ancestor above descendant" holds again
  // for everything reachable from `id` — exactly the original's
  // previewDown/previewUp during drag and cascadeDown/cascadeUp on drop,
  // unified since both do the same thing to the same kind of position map.
  function cascadeFrom(id: string, y: number, working: Map<string, { x: number; y: number }>) {
    const { parentsOf, childrenOf } = relations;
    const total = working.size;

    const childYs = (childrenOf.get(id) || []).map((c) => working.get(c)?.y).filter((v): v is number => v !== undefined);
    const parentYs = (parentsOf.get(id) || []).map((p) => working.get(p)?.y).filter((v): v is number => v !== undefined);
    const highestChildY = childYs.length ? Math.min(...childYs) : Infinity;
    const lowestParentY = parentYs.length ? Math.max(...parentYs) : -Infinity;

    if (y >= highestChildY) {
      const visits = new Map<string, number>();
      const pushDown = (nodeId: string) => {
        const myY = working.get(nodeId)?.y;
        if (myY === undefined) return;
        (childrenOf.get(nodeId) || []).forEach((cid) => {
          if (!working.has(cid)) return;
          visits.set(cid, (visits.get(cid) || 0) + 1);
          if (visits.get(cid)! > total) return;
          const c = working.get(cid)!;
          if (c.y <= myY) working.set(cid, { x: c.x, y: myY + ROW_HEIGHT });
          pushDown(cid);
        });
      };
      pushDown(id);
    }
    if (y <= lowestParentY) {
      const visits = new Map<string, number>();
      const pushUp = (nodeId: string) => {
        const myY = working.get(nodeId)?.y;
        if (myY === undefined) return;
        (parentsOf.get(nodeId) || []).forEach((pid) => {
          if (!working.has(pid)) return;
          visits.set(pid, (visits.get(pid) || 0) + 1);
          if (visits.get(pid)! > total) return;
          const p = working.get(pid)!;
          if (p.y >= myY) working.set(pid, { x: p.x, y: myY - ROW_HEIGHT });
          pushUp(pid);
        });
      };
      pushUp(id);
    }
  }

  // Groups nodes sharing a row, finds contiguous overlapping runs, and
  // spreads each run out symmetrically around its own span — same sweep
  // the original used, so dropping a node into a crowded row makes room
  // instead of leaving it stacked on its new neighbors.
  function resolveXCollisions(working: Map<string, { x: number; y: number }>, nodeList: GraphNode[]) {
    const PAD = NODE_GAP / 2;
    const widthById = new Map(nodeList.map((n) => [n.id, n.width]));
    const left = (id: string) => working.get(id)!.x - widthById.get(id)! / 2 - PAD;
    const right = (id: string) => working.get(id)!.x + widthById.get(id)! / 2 + PAD;
    const span = (id: string) => right(id) - left(id);

    const byRow = new Map<number, string[]>();
    nodeList.forEach((n) => {
      const row = Math.round(working.get(n.id)!.y);
      const list = byRow.get(row) || [];
      list.push(n.id);
      byRow.set(row, list);
    });

    byRow.forEach((rowIds) => {
      if (rowIds.length < 2) return;
      for (let pass = 0; pass < 20; pass++) {
        rowIds.sort((a, b) => working.get(a)!.x - working.get(b)!.x);
        const groups: string[][] = [];
        let group = [rowIds[0]];
        let groupRight = right(rowIds[0]);
        for (let i = 1; i < rowIds.length; i++) {
          const id = rowIds[i];
          if (left(id) < groupRight) {
            group.push(id);
            groupRight = Math.max(groupRight, right(id));
          } else {
            if (group.length > 1) groups.push([...group]);
            group = [id];
            groupRight = right(id);
          }
        }
        if (group.length > 1) groups.push(group);
        if (!groups.length) break;

        groups.forEach((grp) => {
          const totalNeeded = grp.reduce((s, id) => s + span(id), 0);
          const spanLeft = Math.min(...grp.map(left));
          const spanRight = Math.max(...grp.map(right));
          const overflow = Math.max(0, totalNeeded - (spanRight - spanLeft));
          let cursor = spanLeft - overflow / 2;
          grp.forEach((id) => {
            const newX = cursor + PAD + widthById.get(id)! / 2;
            working.set(id, { x: newX, y: working.get(id)!.y });
            cursor += span(id);
          });
        });
      }
    });
  }

  function onWheel(e: React.WheelEvent<SVGSVGElement>) {
    e.preventDefault();
    const rect = svgRef.current!.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
    const next = Math.min(6, Math.max(0.2, scale * factor));
    setTx(mx - (mx - tx) * (next / scale));
    setTy(my - (my - ty) * (next / scale));
    setScale(next);
  }

  function recenter() {
    const fit = fitToContent(nodes);
    setTx(fit.tx);
    setTy(fit.ty);
    setScale(fit.scale);
  }

  // One combined path per ancestor (fill-rule: nonzero merges every leg
  // into a single flat region), not one path per edge/range — see the
  // comment on FLOW_FILL above for why that distinction matters.
  const bands = useMemo(() => {
    const byId = Object.fromEntries(nodes.map((n) => [n.id, n]));

    interface Leg {
      ancestorId: string;
      descId: string;
      ax0: number;
      ax1: number;
      ay: number;
      dy: number;
      midY: number;
      tx0: number;
      tx1: number;
    }
    const legs: Leg[] = [];

    edges.forEach((e) => {
      const anc = byId[e.ancestorId];
      const desc = byId[e.descendantId];
      if (!anc || !desc) return;
      const ranges = e.ranges && e.ranges.length ? e.ranges : [{ start: 0, end: desc.form.length }];
      const offsets = charOffsetsById[desc.id];
      const ax0 = anc.x - anc.width / 2;
      const ax1 = anc.x + anc.width / 2;
      const ay = anc.y + anc.height / 2;
      const dy = desc.y - desc.height / 2;
      const midY = (ay + dy) / 2;
      const descLeft = desc.x - desc.width / 2 + NODE_PAD_X;
      ranges.forEach((r) => {
        const tx0 = offsets ? descLeft + offsets[Math.max(0, Math.min(r.start, offsets.length - 1))] : desc.x - desc.width / 2;
        const tx1 = offsets ? descLeft + offsets[Math.max(0, Math.min(r.end, offsets.length - 1))] : desc.x + desc.width / 2;
        legs.push({ ancestorId: e.ancestorId, descId: e.descendantId, ax0, ax1, ay, dy, midY, tx0, tx1 });
      });
    });

    // Snap the leftmost incoming flow's left edge, and the rightmost's
    // right edge, to the descendant box's actual edges — so a word's
    // incoming flows collectively span its full width even when the
    // underlying grapheme ranges don't literally start/end at 0/length.
    const legsByDesc = new Map<string, Leg[]>();
    legs.forEach((leg) => {
      const list = legsByDesc.get(leg.descId) || [];
      list.push(leg);
      legsByDesc.set(leg.descId, list);
    });
    legsByDesc.forEach((descLegs, descId) => {
      const desc = byId[descId];
      if (!desc) return;
      const leftEdge = desc.x - desc.width / 2;
      const rightEdge = desc.x + desc.width / 2;
      let leftmost = descLegs[0];
      let rightmost = descLegs[0];
      descLegs.forEach((leg) => {
        if (leg.tx0 < leftmost.tx0) leftmost = leg;
        if (leg.tx1 > rightmost.tx1) rightmost = leg;
      });
      leftmost.tx0 = leftEdge;
      rightmost.tx1 = rightEdge;
    });

    const legsByAncestor = new Map<string, string[]>();
    legs.forEach((leg) => {
      const d = `M${leg.ax0},${leg.ay} C${leg.ax0},${leg.midY} ${leg.tx0},${leg.midY} ${leg.tx0},${leg.dy} L${leg.tx1},${leg.dy} C${leg.tx1},${leg.midY} ${leg.ax1},${leg.midY} ${leg.ax1},${leg.ay} Z`;
      const list = legsByAncestor.get(leg.ancestorId) || [];
      list.push(d);
      legsByAncestor.set(leg.ancestorId, list);
    });
    return [...legsByAncestor.entries()].map(([ancestorId, ds]) => ({ key: ancestorId, d: ds.join(' ') }));
  }, [nodes, edges, charOffsetsById]);

  return (
    <div>
      <button className="btn secondary" style={{ marginBottom: '0.5rem' }} onClick={recenter}>
        Re-center
      </button>
      <svg
        ref={svgRef}
        width={VIEW_W}
        height={VIEW_H}
        className="etymology-graph-svg"
        onMouseDown={onBackgroundDown}
        onMouseMove={onSvgMouseMove}
        onMouseUp={onSvgMouseUp}
        onMouseLeave={() => {
          dragRef.current = null;
          panRef.current = null;
        }}
        onWheel={onWheel}
      >
        <text ref={measureRef} fontSize={13} fontFamily="Cormorant Garamond, serif" style={{ opacity: 0 }} />
        {!loaded && (
          <text x={20} y={30} fontSize={12} fontFamily="DM Mono, monospace" fill="var(--ink-light)">
            Loading…
          </text>
        )}
        {rawNodes && !rawNodes.length && (
          <text x={20} y={30} fontSize={12} fontFamily="DM Mono, monospace" fill="var(--ink-light)">
            No lexemes yet — add some to this language to see its etymology.
          </text>
        )}
        <g transform={`translate(${tx},${ty}) scale(${scale})`}>
          {bands.map((b) => (
            <path key={b.key} d={b.d} fill={FLOW_FILL} fillRule="nonzero" stroke="none" />
          ))}
          {nodes.map((n) => (
            <g
              key={n.id}
              transform={`translate(${n.x - n.width / 2},${n.y - n.height / 2})`}
              onMouseDown={(e) => onNodeDown(e, n)}
              style={{ cursor: canEdit ? 'grab' : 'pointer' }}
            >
              <rect width={n.width} height={n.height} fill={FLOW_FILL} stroke="none" />
              <text x={n.width / 2} y={n.height / 2 + 5} textAnchor="middle" fontSize={13} fontFamily="Cormorant Garamond, serif" fill="var(--ink)">
                {n.form}
              </text>
            </g>
          ))}
        </g>
      </svg>
    </div>
  );
}
