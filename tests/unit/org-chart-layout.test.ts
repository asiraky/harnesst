/** Where the org chart puts its cards, and how the canvas frames them (issue #435 §4). */
import { describe, expect, it } from "vitest";

import {
  CARD_HEIGHT,
  CARD_WIDTH,
  layoutChart,
  ROW_GAP,
  SIBLING_GAP,
  type ChartLayout,
} from "~/components/org-chart/layout";
import { branchSize, managerChoices } from "~/components/org-chart/tree";
import { fitView, holdStill, reveal, zoomAt } from "~/components/org-chart/viewport";
import type { ChartNode, TreeNode } from "~/value/chart";

type Node = TreeNode<ChartNode>;

const node = (id: string, children: Node[] = [], kind: "person" | "agent" = "person"): Node => ({
  id,
  parentId: null,
  kind,
  sortOrder: 0,
  children,
});
const row = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => node(`${prefix}${i}`, [], "agent"));

const layout = (root: Node, ...collapsed: string[]) => layoutChart(root, new Set(collapsed));
const centre = (chart: ChartLayout<ChartNode>, id: string) => {
  const card = chart.cards.find((c) => c.node.id === id);
  if (!card) throw new Error(`${id} is not on the chart`);
  return card.x + CARD_WIDTH / 2;
};

const uneven = node("ceo", [
  node("sales", [node("east", row("e", 5)), node("west")]),
  node("finance"),
  node("ops", [node("field", [node("crew", row("c", 3))])]),
  ...row("a", 2),
]);

describe("layoutChart", () => {
  it("puts an only child straight under its parent, joined by one vertical line", () => {
    const chart = layout(node("a", [node("b")]));
    expect(centre(chart, "a")).toBe(centre(chart, "b"));
    expect(chart.width).toBe(CARD_WIDTH);
    expect(chart.connectors).not.toContain("H");
  });

  it("centres every parent over its first and last child", () => {
    const chart = layout(uneven);
    for (const { node: parent } of chart.cards) {
      const { children } = parent;
      if (children.length === 0) continue;
      const middle =
        (centre(chart, children[0].id) + centre(chart, children[children.length - 1].id)) / 2;
      expect(centre(chart, parent.id)).toBeCloseTo(middle);
    }
  });

  it("never overlaps cards, keeps siblings in order, and stays inside its own box", () => {
    const chart = layout(uneven);
    expect(chart.cards).toHaveLength(branchSize(uneven) + 1);
    for (const y of new Set(chart.cards.map((c) => c.y))) {
      const xs = chart.cards.filter((c) => c.y === y).map((c) => c.x);
      for (let i = 1; i < xs.length; i++) {
        expect(xs[i] - xs[i - 1]).toBeGreaterThanOrEqual(CARD_WIDTH + SIBLING_GAP);
      }
    }
    expect(Math.min(...chart.cards.map((c) => c.x))).toBeCloseTo(0);
    expect(Math.max(...chart.cards.map((c) => c.x + CARD_WIDTH))).toBeCloseTo(chart.width);
    expect(Math.max(...chart.cards.map((c) => c.y + CARD_HEIGHT))).toBe(chart.height);
  });

  it("gives a collapsed branch no room and counts what it hides", () => {
    const open = layout(uneven);
    const closed = layout(uneven, "sales", "ops");
    expect(closed.cards.map((c) => c.node.id)).toEqual(["ceo", "sales", "finance", "ops", "a0", "a1"]);
    expect(closed.cards.map((c) => c.hidden)).toEqual([0, 7, 0, 5, 0, 0]);
    expect(closed.width).toBe(5 * CARD_WIDTH + 4 * SIBLING_GAP);
    expect(closed.width).toBeLessThan(open.width);
    expect(closed.height).toBe(2 * CARD_HEIGHT + ROW_GAP);
  });
});

describe("managerChoices", () => {
  it("leaves out the node, its branch, its manager now, and agents", () => {
    const choices = managerChoices(uneven, "field").map((n) => n.id);
    expect(choices).toEqual(["ceo", "sales", "east", "west", "finance"]);
    expect(managerChoices(uneven, "e1").map((n) => n.id)).not.toContain("east");
  });

  it("is empty when there is nobody else", () => {
    expect(managerChoices(node("a", [node("b")]), "b")).toEqual([]);
    expect(managerChoices(null, "b")).toEqual([]);
  });
});

describe("viewport", () => {
  const frame = { width: 1000, height: 600 };

  it("fits a large chart inside the frame and never enlarges a small one", () => {
    const big = { width: 4000, height: 900 };
    const view = fitView(big, frame);
    expect(view.x).toBeGreaterThan(0);
    expect(view.x + big.width * view.scale).toBeLessThan(frame.width);
    expect(view.y + big.height * view.scale).toBeLessThan(frame.height);
    expect(fitView({ width: 248, height: 128 }, frame).scale).toBe(1);
  });

  it("fits a chart too wide for the zoom limit, and zooming out from there doesn't enlarge it", () => {
    const huge = { width: 200 * frame.width, height: 600 };
    const view = fitView(huge, frame);
    expect(view.x).toBeGreaterThanOrEqual(0);
    expect(view.x + huge.width * view.scale).toBeLessThanOrEqual(frame.width);
    expect(zoomAt(view, { x: 0, y: 0 }, 0.5).scale).toBe(view.scale);
    expect(zoomAt(view, { x: 0, y: 0 }, 2).scale).toBeCloseTo(view.scale * 2);
  });

  it("zooms around the pointer, including at the zoom limits", () => {
    const at = { x: 700, y: 100 };
    const view = { x: 40, y: -30, scale: 0.8 };
    for (const factor of [1.3, 0.5, 1000, 0.0001]) {
      const next = zoomAt(view, at, factor);
      expect((at.x - next.x) / next.scale).toBeCloseTo((at.x - view.x) / view.scale);
      expect((at.y - next.y) / next.scale).toBeCloseTo((at.y - view.y) / view.scale);
    }
  });

  it("moves only as far as needed to reveal a card", () => {
    const view = { x: 0, y: 0, scale: 1 };
    const size = { width: 248, height: 128 };
    expect(reveal(view, { x: 100, y: 100, ...size }, frame)).toBe(view);
    const next = reveal(view, { x: 2000, y: 100, ...size }, frame);
    expect(next.x + 2000 + size.width).toBeLessThanOrEqual(frame.width);
    expect(next.y).toBe(0);
  });

  it("holds the card being worked on still when the chart changes shape", () => {
    const view = { x: 10, y: 20, scale: 0.5 };
    const before = new Map([["a", { x: 400, y: 0 }], ["gone", { x: 0, y: 100 }]]);
    const after = new Map([["a", { x: 100, y: 0 }]]);
    for (const anchor of ["a", "gone", null]) {
      const next = holdStill(view, before, after, anchor, frame);
      expect(next.x + 100 * next.scale).toBe(view.x + 400 * view.scale);
      expect(next.y).toBe(view.y);
    }
    expect(holdStill(view, before, new Map(), "a", frame)).toEqual(view);
  });
});
