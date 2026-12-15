/** Pan and zoom arithmetic for the org chart canvas: chart point × scale + (x, y) = screen point. */
export interface View {
  x: number;
  y: number;
  scale: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

const MIN_SCALE = 0.05;
const MAX_SCALE = 2;
const PADDING = 32;

/** The whole chart in the frame, never enlarged past full size. */
export function fitView(chart: Size, frame: Size): View {
  const scale = Math.min(
    1,
    Math.max(1, frame.width - 2 * PADDING) / chart.width,
    Math.max(1, frame.height - 2 * PADDING) / chart.height,
  );
  // Spare height goes mostly underneath: the chart reads from the top.
  const spare = frame.height - 2 * PADDING - chart.height * scale;
  return {
    x: (frame.width - chart.width * scale) / 2,
    y: PADDING + Math.max(0, spare) / 3,
    scale,
  };
}

export function panBy(view: View, dx: number, dy: number): View {
  return { ...view, x: view.x + dx, y: view.y + dy };
}

/** Zoom while the chart under `at` (a screen point) stays put. */
export function zoomAt(view: View, at: Point, factor: number): View {
  // A very wide chart can be fitted below the minimum; zooming out from there stays put.
  const min = Math.min(MIN_SCALE, view.scale);
  const scale = Math.min(MAX_SCALE, Math.max(min, view.scale * factor));
  const ratio = scale / view.scale;
  return {
    x: at.x - (at.x - view.x) * ratio,
    y: at.y - (at.y - view.y) * ratio,
    scale,
  };
}

/** The smallest pan that brings a card into the frame; the same view when it is already there. */
export function reveal(view: View, card: Point & Size, frame: Size): View {
  const shift = (start: number, length: number, room: number) => {
    const end = start + length;
    if (start < PADDING) return PADDING - start;
    if (end > room - PADDING) return Math.max(room - PADDING - end, PADDING - start);
    return 0;
  };
  const dx = shift(view.x + card.x * view.scale, card.width * view.scale, frame.width);
  const dy = shift(view.y + card.y * view.scale, card.height * view.scale, frame.height);
  return dx === 0 && dy === 0 ? view : panBy(view, dx, dy);
}

/**
 * After the chart changes shape, keep one card where it was on screen: `anchorId` if it is in both
 * shapes, otherwise the card nearest the middle of the frame that is.
 */
export function holdStill(
  view: View,
  before: ReadonlyMap<string, Point>,
  after: ReadonlyMap<string, Point>,
  anchorId: string | null,
  frame: Size,
): View {
  let anchor = anchorId && before.has(anchorId) && after.has(anchorId) ? anchorId : null;
  if (!anchor) {
    let nearest = Infinity;
    for (const [id, at] of before) {
      if (!after.has(id)) continue;
      const distance = Math.hypot(
        view.x + at.x * view.scale - frame.width / 2,
        view.y + at.y * view.scale - frame.height / 2,
      );
      if (distance < nearest) [nearest, anchor] = [distance, id];
    }
  }
  const from = anchor ? before.get(anchor) : undefined;
  const to = anchor ? after.get(anchor) : undefined;
  if (!from || !to) return view;
  return panBy(view, (from.x - to.x) * view.scale, (from.y - to.y) * view.scale);
}
