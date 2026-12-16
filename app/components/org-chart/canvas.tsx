/**
 * The org chart on a wide screen: cards at the positions `layoutChart` worked out, on a surface
 * that pans and zooms. The view opens fitted and stays fitted until someone moves it; after that,
 * edits and collapsing leave what they are looking at where it is.
 */
import { Minus, Plus } from "lucide-react";
import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type { TreeNode } from "~/value/chart";
import type { ChartCard } from "~/value/org-chart-page.server";

import { CanvasCard, type ChartActions } from "./card";
import { CARD_HEIGHT, CARD_WIDTH, layoutChart, type ChartLayout } from "./layout";
import { fitView, holdStill, panBy, reveal, zoomAt, type Point, type Size, type View } from "./viewport";

/** Pointer travel, in pixels, that turns a press into a drag. */
const DRAG_THRESHOLD = 4;
const ARROW_PAN = 80;
const ZOOM_STEP = 1.25;

const ARROWS: Record<string, [number, number]> = {
  ArrowLeft: [ARROW_PAN, 0],
  ArrowRight: [-ARROW_PAN, 0],
  ArrowUp: [0, ARROW_PAN],
  ArrowDown: [0, -ARROW_PAN],
};

const positions = (layout: ChartLayout<ChartCard>) =>
  new Map<string, Point>(layout.cards.map((c) => [c.node.id, c]));

/** The middle of the fingers (or the mouse), and how far apart two of them are. */
function grip(pointers: ReadonlyMap<number, Point>): Point & { spread: number } {
  const [a, b] = [...pointers.values()];
  return b
    ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.hypot(a.x - b.x, a.y - b.y) || 1 }
    : { x: a.x, y: a.y, spread: 1 };
}

export function ChartCanvas({
  root,
  collapsed,
  anchorId,
  timeZone,
  onAction,
  onToggle,
}: ChartActions & {
  root: TreeNode<ChartCard>;
  collapsed: ReadonlySet<string>;
  /** The card being worked on, which holds still if the chart changes shape around it. */
  anchorId: string | null;
}) {
  const layout = useMemo(() => layoutChart(root, collapsed), [root, collapsed]);

  const frame = useRef<HTMLDivElement>(null);
  const size = useRef<Size>({ width: 0, height: 0 });
  const shown = useRef(layout);
  const fitted = useRef(true);
  // Null until the frame has been measured, which the server can't do; the chart is hidden till then.
  const [view, setView] = useState<View | null>(null);
  const [glide, setGlide] = useState(false);

  const move = (next: (view: View) => View, { animate = false } = {}) => {
    fitted.current = false;
    setGlide(animate);
    setView((v) => v && next(v));
  };
  const fit = () => {
    fitted.current = true;
    setGlide(true);
    setView(fitView(layout, size.current));
  };
  const zoom = (factor: number) =>
    move(
      (v) => zoomAt(v, { x: size.current.width / 2, y: size.current.height / 2 }, factor),
      { animate: true },
    );

  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const measure = () => {
      size.current = { width: el.clientWidth, height: el.clientHeight };
      // Zero while a phone shows the list instead.
      if (size.current.width === 0) return;
      setGlide(false);
      setView((v) => (v && !fitted.current ? v : fitView(shown.current, size.current)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const before = shown.current;
    if (before === layout) return;
    shown.current = layout;
    setGlide(false);
    setView((v) => {
      if (!v) return v;
      return fitted.current
        ? fitView(layout, size.current)
        : holdStill(v, positions(before), positions(layout), anchorId, size.current);
    });
  }, [layout, anchorId]);

  // React attaches wheel listeners as passive, which can't stop the browser zooming the page.
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      fitted.current = false;
      setGlide(false);
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? size.current.height : 1;
      const dx = event.deltaX * unit;
      const dy = event.deltaY * unit;
      if (event.ctrlKey || event.metaKey) {
        const box = el.getBoundingClientRect();
        const at = { x: event.clientX - box.left, y: event.clientY - box.top };
        // A mouse notch is ~100 and a pinch step ~1-10: cap it so neither one leaps.
        const step = Math.max(-25, Math.min(25, dy));
        setView((v) => v && zoomAt(v, at, Math.exp(-step / 100)));
      } else {
        setView((v) => v && panBy(v, -dx, -dy));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const pointers = useRef(new Map<number, Point>());
  const pressedAt = useRef<Point>({ x: 0, y: 0 });
  const swallowClick = useRef(false);
  const [dragging, setDragging] = useState(false);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    // A card's open menu is rendered elsewhere in the page but its events still arrive here.
    if (event.button !== 0 || !event.currentTarget.contains(target)) return;
    if (target.closest("button")) return;
    const at = { x: event.clientX, y: event.clientY };
    swallowClick.current = false;
    if (pointers.current.size === 0) pressedAt.current = at;
    if (pointers.current.size < 2) pointers.current.set(event.pointerId, at);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const held = pointers.current;
    if (!held.has(event.pointerId)) return;
    if (event.buttons === 0) {
      // Released outside the frame before it became a drag.
      endPointer(event);
      return;
    }
    const at = { x: event.clientX, y: event.clientY };
    if (!dragging) {
      const travel = Math.hypot(at.x - pressedAt.current.x, at.y - pressedAt.current.y);
      if (held.size === 1 && travel < DRAG_THRESHOLD) return;
      setDragging(true);
      // Not on press: a captured press would deliver its click here instead of to the card's link.
      for (const id of held.keys()) event.currentTarget.setPointerCapture(id);
    }
    const before = grip(held);
    held.set(event.pointerId, at);
    const after = grip(held);
    const box = event.currentTarget.getBoundingClientRect();
    const centre = { x: after.x - box.left, y: after.y - box.top };
    move((v) =>
      zoomAt(panBy(v, after.x - before.x, after.y - before.y), centre, after.spread / before.spread),
    );
  };

  const endPointer = (event: PointerEvent<HTMLDivElement>) => {
    if (!pointers.current.delete(event.pointerId) || pointers.current.size > 0) return;
    if (!dragging) return;
    setDragging(false);
    // The click that ends a drag follows this event at once; nothing later should be swallowed.
    swallowClick.current = true;
    setTimeout(() => {
      swallowClick.current = false;
    }, 0);
  };

  const onClickCapture = (event: MouseEvent<HTMLDivElement>) => {
    if (!swallowClick.current) return;
    swallowClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!event.currentTarget.contains(event.target as Element)) return;
    const arrow = ARROWS[event.key];
    if (arrow) move((v) => panBy(v, ...arrow));
    else if (event.key === "+" || event.key === "=") zoom(ZOOM_STEP);
    else if (event.key === "-" || event.key === "_") zoom(1 / ZOOM_STEP);
    else if (event.key === "0") fit();
    else return;
    event.preventDefault();
  };

  /** Tabbing to a card that is out of sight brings it in. */
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    const target = event.target as Element;
    if (!event.currentTarget.contains(target) || !target.matches(":focus-visible")) return;
    const id = target.closest("[data-node-id]")?.getAttribute("data-node-id");
    const card = layout.cards.find((c) => c.node.id === id);
    if (!view || !card) return;
    const next = reveal(
      view,
      { x: card.x, y: card.y, width: CARD_WIDTH, height: CARD_HEIGHT },
      size.current,
    );
    if (next !== view) move(() => next);
  };

  return (
    <div className="relative h-full min-h-0">
      {/* overflow-clip, not hidden: a focused card must not make the browser scroll the frame. */}
      <div
        ref={frame}
        role="region"
        aria-label="Org chart. Arrow keys pan, plus and minus zoom, 0 fits it to the window."
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onClickCapture={onClickCapture}
        onDragStart={(event) => event.preventDefault()}
        onKeyDown={onKeyDown}
        onFocus={onFocus}
        className={cn(
          "absolute inset-0 touch-none overflow-clip outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
          dragging ? "cursor-grabbing" : "cursor-grab",
        )}
      >
        <div
          className={cn(
            "absolute top-0 left-0 origin-top-left",
            glide && "motion-safe:transition-transform motion-safe:duration-200",
            !view && "invisible",
          )}
          style={{
            width: layout.width,
            height: layout.height,
            transform: view
              ? `translate(${view.x}px, ${view.y}px) scale(${view.scale})`
              : undefined,
          }}
        >
          <Cards layout={layout} timeZone={timeZone} onAction={onAction} onToggle={onToggle} />
        </div>
      </div>
      <div className="absolute right-4 bottom-4 flex items-center gap-0.5 rounded-lg border bg-card p-0.5 shadow-sm">
        <Button variant="ghost" size="icon-sm" aria-label="Zoom out" onClick={() => zoom(1 / ZOOM_STEP)}>
          <Minus aria-hidden />
        </Button>
        <Button variant="ghost" size="sm" onClick={fit}>
          Fit
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Zoom in" onClick={() => zoom(ZOOM_STEP)}>
          <Plus aria-hidden />
        </Button>
      </div>
    </div>
  );
}

/** Apart from the canvas so that panning moves one element and re-renders none of these. */
const Cards = memo(function Cards({
  layout,
  timeZone,
  onAction,
  onToggle,
}: ChartActions & { layout: ChartLayout<ChartCard> }) {
  const managers = new Map(
    layout.cards.flatMap((c) => c.node.children.map((report) => [report.id, c.node.name])),
  );
  return (
    <>
      <svg
        aria-hidden
        width={layout.width}
        height={layout.height}
        className="pointer-events-none absolute inset-0 overflow-visible"
      >
        <path
          d={layout.connectors}
          fill="none"
          strokeWidth={1.5}
          strokeLinecap="square"
          className="stroke-muted-foreground/50"
        />
      </svg>
      <ul>
        {layout.cards.map(({ node, x, y, hidden }) => (
          <li
            key={node.id}
            data-node-id={node.id}
            className="absolute"
            style={{ left: x, top: y, width: CARD_WIDTH, height: CARD_HEIGHT }}
          >
            <CanvasCard
              card={node}
              hidden={node.children.length > 0 ? hidden : null}
              timeZone={timeZone}
              onAction={onAction}
              onToggle={onToggle}
            />
            {node.parentId && <span className="sr-only">Reports to {managers.get(node.id)}</span>}
          </li>
        ))}
      </ul>
    </>
  );
});
