import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { PHOTO_COLORS, PHOTO_FEATURES, FACILITY_IDS, FACILITY_COLOR, FILTER_TINTS, STATUS_COLORS } from './photoLayout';
import type { PhotoView, PhotoPosition, StatusFilter } from './photoLayout';
import type { OverviewPlan } from './overviewLayout';
import { mapName, ownerLabel } from './stallOwner';

/* The market floor plan, drawn flat from above: every stall the records hold,
   with its ID and tenant, on the floor and section chosen. Both floors lie
   across the page: the ground floor's entrance and the 2nd floor's stairs on
   the left, the hallway running to the right. Drag to move round it; the
   buttons, Ctrl + scroll or a pinch zoom in and out. */

export type SceneStall = PhotoPosition & { id: string; tenant: string; section: string; status: string; note: string; held?: boolean };
export type ColorBy = 'section' | 'status';
type Props = {
  /** `building`: the whole floor's walls, hallway and blocks, when a whole floor is on show. */
  area: PhotoView; areaName?: string; building?: OverviewPlan; stalls: SceneStall[]; selected: string; matches: Set<string>;
  statusFilter: StatusFilter; colorBy: ColorBy; focusRequest?: { id: string; n: number };
  onSelect: (id: string) => void;
};
type Box = { x: number; y: number; w: number; h: number };
/** The middle of the view and how far in it is, 1 being the whole plan. */
type Camera = { cx: number; cy: number; zoom: number };

const WALKWAY = 2.6;      // the covered walkway round a whole floor
const MAX_ZOOM = 8;
const FOCUS_WIDTH = 14;   // plan units across the view when a stall is brought into view
const FOCUS_HEIGHT = 9;   // and at least this many down, so the row facing it shows too
const DRAG_START = 4;     // pixels a press must travel before it pans rather than clicks

/* A whole floor has no rooms or stairs of its own drawn in; the layout sheets do. */
const featuresFor = (area: PhotoView) => PHOTO_FEATURES.filter((f) => f.area === area);
/* A stall's colour when no highlight is on: its section's, or its status's. */
const baseColor = (s: { id: string; status: string }, colorBy: ColorBy) => colorBy === 'status'
  ? (FACILITY_IDS.has(s.id) ? FACILITY_COLOR : STATUS_COLORS[s.status] ?? FACILITY_COLOR)
  : PHOTO_COLORS[s.id.split('-')[0]] ?? FACILITY_COLOR;
/* A colour lightened toward white, so the dark lettering on a stall reads clearly. */
function lighten(hex: string, amount: number) {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c: number) => Math.round(c + (255 - c) * amount);
  return `rgb(${mix(n >> 16)}, ${mix((n >> 8) & 255)}, ${mix(n & 255)})`;
}
/* About how wide a line of capitals is, and lettering squeezed to fit only when it would overrun. */
const textWidth = (text: string, size: number) => text.length * size * 0.6;
const fit = (text: string, size: number, room: number) => textWidth(text, size) > room ? { textLength: room, lengthAdjust: 'spacingAndGlyphs' as const } : {};

type Rect = { x: number; z: number; w: number; d: number };
/* The building's outline round a floor: the ground floor's walkway included; upstairs has none. */
const outline = (building: OverviewPlan): Rect => {
  const f = building.floor, m = building.kind === 'hall' ? WALKWAY : 0.4;
  return { x: f.minX - m, z: f.minZ - m, w: f.maxX - f.minX + 2 * m, d: f.maxZ - f.minZ + 2 * m };
};

/* The whole of what is on show: the building for a whole floor, otherwise the stalls and rooms of the section. */
function homeBox(area: PhotoView, stalls: SceneStall[], building?: OverviewPlan): Box {
  if (building) {
    const o = outline(building);
    return { x: o.x - 0.3, y: o.z - 0.3, w: o.w + 0.6, h: o.d + 0.6 };
  }
  const items: Rect[] = [...stalls, ...featuresFor(area)];
  if (!items.length) return { x: 0, y: 0, w: 20, h: 10 };
  const minX = Math.min(...items.map((s) => s.x)), maxX = Math.max(...items.map((s) => s.x + s.w));
  const minZ = Math.min(...items.map((s) => s.z)), maxZ = Math.max(...items.map((s) => s.z + s.d));
  return { x: minX - 1.5, y: minZ - 1.5, w: maxX - minX + 3, h: maxZ - minZ + 3 };
}

export default function PhotoScene({ area, areaName, building, stalls, selected, matches, statusFilter, colorBy, focusRequest, onSelect }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const home = homeBox(area, stalls, building);
  const homeKey = `${area}:${home.x}:${home.y}:${home.w}:${home.h}`;
  const [camera, setCamera] = useState<Camera>({ cx: home.x + home.w / 2, cy: home.y + home.h / 2, zoom: 1 });
  /* Current values for the listeners and effects that should not re-run on every change. */
  const live = useRef({ home, stalls, fullscreen }); live.current = { home, stalls, fullscreen };
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const press = useRef<{ x: number; y: number; moved: boolean; pinch?: { distance: number; zoom: number } } | null>(null);
  const swallowClick = useRef(false);
  /* A whole floor's box is as tall as the floor needs at its width, so it fills it
     with no space to spare: the plan's width and the padding round it. */
  const [box, setBox] = useState({ width: 0, padding: 0 });
  const measure = () => {
    const el = svg.current; if (!el) return;
    const css = getComputedStyle(el);
    const width = el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    const padding = parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
    setBox((b) => b.width === width && b.padding === padding ? b : { width, padding });
  };
  useEffect(() => {
    const el = root.current; if (!el) return;
    const watch = new ResizeObserver(measure); watch.observe(el);
    return () => watch.disconnect();
  }, []);
  useLayoutEffect(measure, [building?.kind]);
  const fitted = building && box.width > 0 && !fullscreen
    ? { height: Math.min(box.width * home.h / home.w, window.innerHeight * 0.85) + box.padding }
    : undefined;

  /* Keeps the middle of the view over the plan, however far in or out. */
  const clamp = (c: Camera): Camera => {
    const h = live.current.home, zoom = Math.min(MAX_ZOOM, Math.max(1, c.zoom));
    return { zoom, cx: Math.min(h.x + h.w, Math.max(h.x, c.cx)), cy: Math.min(h.y + h.h, Math.max(h.y, c.cy)) };
  };
  const reset = () => { const h = live.current.home; setCamera({ cx: h.x + h.w / 2, cy: h.y + h.h / 2, zoom: 1 }); };
  /* Plan units per screen pixel, and a screen point in plan units. */
  const unitsPerPixel = () => { const m = svg.current?.getScreenCTM(); return m ? 1 / m.a : 0; };
  const toPlan = (x: number, y: number) => { const m = svg.current?.getScreenCTM(); return m ? new DOMPoint(x, y).matrixTransform(m.inverse()) : null; };
  /* Zoom by `factor`, keeping the plan point under (x, y) — or the middle — where it is. */
  const zoomBy = (factor: number, x?: number, y?: number) => setCamera((c) => {
    const next = Math.min(MAX_ZOOM, Math.max(1, c.zoom * factor));
    const p = x === undefined || y === undefined ? null : toPlan(x, y);
    if (!p) return clamp({ ...c, zoom: next });
    const k = c.zoom / next;
    return clamp({ zoom: next, cx: p.x - (p.x - c.cx) * k, cy: p.y - (p.y - c.cy) * k });
  });
  const focus = (id: string) => {
    const s = live.current.stalls.find((x) => x.id === id); if (!s) return;
    const h = live.current.home;
    const zoom = Math.max(1.5, Math.min(h.w / FOCUS_WIDTH, h.h / FOCUS_HEIGHT));
    /* On a plan only a few rows deep, like the 2nd floor's hallway, keep its middle
       in view (and with it the facing row), moving up or down only as far as the
       stall needs; otherwise centre on the stall. */
    const viewDepth = h.h / zoom, shallow = viewDepth >= 0.6 * h.h;
    const cy = shallow ? Math.min(Math.max(h.y + h.h / 2, s.z + s.d + 0.5 - viewDepth / 2), s.z - 0.5 + viewDepth / 2) : s.z + s.d / 2;
    setCamera(clamp({ cx: s.x + s.w / 2, cy, zoom }));
  };

  /* A new floor or section starts on the whole of it. */
  useEffect(reset, [homeKey]);
  /* A stall picked from search: bring it into view once its floor and section are drawn. */
  useEffect(() => { if (focusRequest) focus(focusRequest.id); }, [focusRequest]);

  useEffect(() => {
    const change = () => setFullscreen(document.fullscreenElement === root.current);
    document.addEventListener('fullscreenchange', change);
    /* Ctrl + scroll zooms (plain scroll too in full screen); otherwise the page scrolls as usual. */
    const el = svg.current;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey && !live.current.fullscreen) return;
      e.preventDefault();
      zoomBy(Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY);
    };
    el?.addEventListener('wheel', wheel, { passive: false });
    return () => { document.removeEventListener('fullscreenchange', change); el?.removeEventListener('wheel', wheel); };
  }, []);

  const pointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    swallowClick.current = false;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      press.current = { x: e.clientX, y: e.clientY, moved: true, pinch: { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom: camera.zoom } };
    } else press.current = { x: e.clientX, y: e.clientY, moved: false };
  };
  const pointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    const before = pointers.current.get(e.pointerId), p = press.current;
    if (!before || !p) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (p.pinch && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const zoom = p.pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, p.pinch.distance);
      setCamera((c) => clamp({ ...c, zoom }));
      return;
    }
    if (!p.moved) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < DRAG_START) return;
      p.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const scale = unitsPerPixel();
    setCamera((c) => clamp({ ...c, cx: c.cx - (e.clientX - before.x) * scale, cy: c.cy - (e.clientY - before.y) * scale }));
  };
  const pointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    if (press.current?.moved) swallowClick.current = true;
    if (pointers.current.size === 0) press.current = null;
  };
  const keyDown = (e: ReactKeyboardEvent<SVGSVGElement>) => {
    if (e.target !== e.currentTarget) return;
    const step = live.current.home.w / camera.zoom / 8;
    const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (e.key === '+' || e.key === '=') zoomBy(1.3);
    else if (e.key === '-') zoomBy(1 / 1.3);
    else if (e.key === '0' || e.key === 'Home') reset();
    else if (moves[e.key]) setCamera((c) => clamp({ ...c, cx: c.cx + moves[e.key][0], cy: c.cy + moves[e.key][1] }));
    else return;
    e.preventDefault();
  };
  const toggleFull = async () => { try { if (fullscreen) await document.exitFullscreen(); else await root.current?.requestFullscreen(); } catch { /* Some embedded windows do not allow full screen. */ } };

  const w = home.w / camera.zoom, h = home.h / camera.zoom;
  const viewBox = `${camera.cx - w / 2} ${camera.cy - h / 2} ${w} ${h}`;
  const floorTitle = area === 'upper' ? '2nd Floor' : 'Ground Floor';

  return <div className={`photo-scene${building ? ` photo-overview photo-${building.kind}` : ''}`} ref={root}>
    <div className="photo-viewport">
      <svg ref={svg} className="photo-flat" viewBox={viewBox} role="group" tabIndex={0} style={fitted}
        aria-label={`${area === 'all' ? 'Plan of the ground floor as sketched by the market office' : area === 'upper' ? 'Plan of the 2nd floor' : `Plan of ${areaName ?? 'the section'}`}. Drag or use the arrow keys to move, plus and minus to zoom, 0 to see all of it.`}
        onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} onKeyDown={keyDown}
        onClickCapture={(e) => { if (swallowClick.current) { swallowClick.current = false; e.stopPropagation(); e.preventDefault(); } }}>
        {building?.kind === 'corridor' && (() => {
          const { entrance: e, hallway: hw, hallwayLabel: l } = building;
          const o = outline(building);
          /* The stairwell's steps, crossing it from wall to wall. */
          const steps = Array.from({ length: Math.floor(e.w / 0.6) - 1 }, (_, i) => `M${e.x + (i + 1) * 0.6} ${e.z + 0.3}V${e.z + e.d - 0.3}`).join('');
          return <g aria-hidden="true">
            <rect className="plan-floor" x={o.x} y={o.z} width={o.w} height={o.d} />
            {building.blocks.map((b) => <rect key={`${b.key}-${b.side}`} className="plan-block" x={b.x} y={b.z} width={b.w} height={b.d} rx=".3" fill={b.tone} />)}
            <rect className="plan-hallway" x={hw.x} y={hw.z} width={hw.w} height={hw.d} />
            <rect className="plan-entrance" x={e.x} y={e.z} width={e.w} height={e.d} />
            <path className="plan-stairs" d={steps} />
            <rect className="plan-wall" x={o.x} y={o.z} width={o.w} height={o.d} />
            <text className="plan-label plan-stairs-name" x={e.x + e.w / 2} y={e.z + e.d / 2} textAnchor="middle" dominantBaseline="middle" fontSize="1.3">STAIRS</text>
            <text className="plan-label plan-hallway-name" x={l.x + l.w / 2} y={l.z + l.d / 2} textAnchor="middle" dominantBaseline="middle" fontSize="1.2">HALLWAY</text>
          </g>;
        })()}
        {building?.kind === 'hall' && (() => {
          /* The hall lies across the page (turnOverview): the entrance in the left wall,
             the hallway running to the right with the section signs along it. */
          const { entrance: e, hallway: hw } = building;
          const o = outline(building), x1 = o.x + o.w, z1 = o.z + o.d, sign = 1.2;
          /* The hallway's name goes in the longest clear stretch between the signs' lettering. */
          const name = (() => {
            const spans = building.boards.map((b) => [b.x - textWidth(b.text, sign) / 2, b.x + textWidth(b.text, sign) / 2]).sort((a, b) => a[0] - b[0]);
            const edges = [[hw.x, hw.x], ...spans, [hw.x + hw.w, hw.x + hw.w]];
            let best = { from: 0, to: 0 };
            for (let i = 1; i < edges.length; i++) if (edges[i][0] - edges[i - 1][1] > best.to - best.from) best = { from: edges[i - 1][1], to: edges[i][0] };
            return best.to - best.from > textWidth('HALLWAY', 1) + 3 ? (best.from + best.to) / 2 : null;
          })();
          return <g aria-hidden="true">
            <rect className="plan-floor" x={o.x} y={o.z} width={o.w} height={o.d} />
            {building.blocks.map((b) => <rect key={`${b.key}-${b.side}`} className="plan-block" x={b.x} y={b.z} width={b.w} height={b.d} rx=".3" fill={b.tone} />)}
            <rect className="plan-hallway" x={hw.x} y={hw.z} width={hw.w} height={hw.d} />
            <rect className="plan-entrance" x={e.x - WALKWAY} y={e.z} width={e.w + WALKWAY} height={e.d} />
            {/* The walls, open at the entrance. */}
            <path className="plan-wall" d={`M${o.x} ${e.z}V${o.z}H${x1}V${z1}H${o.x}V${e.z + e.d}`} />
            <text className="plan-label" x={e.x + e.w / 2} y={e.z + e.d / 2} textAnchor="middle" dominantBaseline="middle" fontSize="1.5">ENTRANCE</text>
            {name !== null && <text className="plan-label plan-hallway-name" x={name} y={hw.z + hw.d / 2} textAnchor="middle" dominantBaseline="middle" fontSize="1">HALLWAY</text>}
            {building.boards.map((b) => <text key={b.text} className="plan-board" x={b.x} y={b.z} textAnchor="middle" dominantBaseline="middle" fontSize={sign} {...fit(b.text, sign, 10)}>{b.text}</text>)}
          </g>;
        })()}
        {featuresFor(area).map((f) => <g key={f.label} className="plan-feature" aria-hidden="true">
          <rect x={f.x} y={f.z} width={f.w} height={f.d} rx=".12" />
          <text x={f.x + f.w / 2} y={f.z + f.d / 2} textAnchor="middle" dominantBaseline="middle" fontSize=".34" {...fit(f.label, .34, f.w - .2)}>{f.label}</text>
        </g>)}
        {stalls.map((s) => {
          const match = matches.has(s.id), active = selected === s.id;
          const color = statusFilter ? (match ? FILTER_TINTS[statusFilter] : '#87939e') : baseColor(s, colorBy);
          const name = mapName(s), owner = ownerLabel(s);
          const idSize = s.w < 1.4 ? .36 : .5, nameSize = s.w < 1.4 ? .2 : .28;
          const dot = !FACILITY_IDS.has(s.id) && !statusFilter && colorBy === 'section' ? STATUS_COLORS[s.status] : undefined;
          return <g key={s.id} className={`plan-stall${active ? ' is-selected' : ''}`} role="button" tabIndex={0} aria-label={`${s.id}, ${owner}`} aria-pressed={active}
            onClick={() => onSelect(s.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(s.id); } }} opacity={match ? 1 : 0.3}>
            <title>{`${s.id} · ${owner} · ${s.status === 'Available' ? 'Vacant' : s.status}`}</title>
            <rect x={s.x} y={s.z} width={s.w} height={s.d} rx=".14" fill={lighten(color, .42)} stroke={active ? '#142d49' : color} strokeWidth={active ? .16 : .07} strokeDasharray={s.status === 'Available' && !s.held ? '.24 .14' : undefined} />
            {dot && <circle cx={s.x + s.w - .22} cy={s.z + .22} r=".11" fill={dot} />}
            <text x={s.x + s.w / 2} y={s.z + s.d * .46} textAnchor="middle" fontSize={idSize} fontWeight="700" fill="#142d49" {...fit(s.id, idSize, s.w - .2)}>{s.id}</text>
            <text x={s.x + s.w / 2} y={s.z + s.d * .8} textAnchor="middle" fontSize={nameSize} fontWeight="600" fill="#24384d" {...fit(name, nameSize, s.w - .16)}>{name}</text>
          </g>;
        })}
      </svg>

      {/* Which floor is on show, in the corner of the plan. */}
      <div className="photo-floor-badge" aria-hidden="true">
        <span className="material-symbols-outlined">{area === 'upper' ? 'layers' : 'storefront'}</span>
        <span><strong>{floorTitle}</strong><small>{area === 'all' || area === 'upper' ? 'Market stalls' : areaName}</small></span>
      </div>
      <p className="photo-hint" aria-hidden="true">Drag to move · Ctrl + scroll to zoom</p>

      <div className="photo-controls" role="toolbar" aria-label="Floor plan controls">
        <button type="button" aria-label="Zoom out" title="Zoom out (−)" disabled={camera.zoom <= 1} onClick={() => zoomBy(1 / 1.3)}><span className="material-symbols-outlined" aria-hidden="true">zoom_out</span></button>
        <output className="photo-zoom" aria-label="Zoom level" aria-live="polite">{Math.round(camera.zoom * 100)}%</output>
        <button type="button" aria-label="Zoom in" title="Zoom in (+)" disabled={camera.zoom >= MAX_ZOOM} onClick={() => zoomBy(1.3)}><span className="material-symbols-outlined" aria-hidden="true">zoom_in</span></button>
        <button type="button" title="See the whole plan (0)" onClick={reset}><span className="material-symbols-outlined" aria-hidden="true">fit_screen</span>Fit</button>
        {selected && stalls.some((s) => s.id === selected) && <button type="button" onClick={() => focus(selected)}><span className="material-symbols-outlined" aria-hidden="true">center_focus_strong</span>Go to {selected}</button>}
        <button type="button" onClick={toggleFull}><span className="material-symbols-outlined" aria-hidden="true">{fullscreen ? 'fullscreen_exit' : 'fullscreen'}</span>{fullscreen ? 'Exit full screen' : 'Full screen'}</button>
      </div>
    </div>
  </div>;
}
