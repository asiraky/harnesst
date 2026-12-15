/**
 * Where every card on the org chart goes. Cards are a fixed size, so this is arithmetic and never
 * has to measure the page: one row per level, each parent centred over its children, and
 * neighbouring branches as close as their widest shared row allows.
 */
import type { ChartNode, TreeNode } from "~/value/chart";

import { branchSize } from "./tree";

export const CARD_WIDTH = 248;
export const CARD_HEIGHT = 128;
export const SIBLING_GAP = 24;
export const COUSIN_GAP = 40;
export const ROW_GAP = 64;

export interface PlacedCard<T extends ChartNode> {
  node: TreeNode<T>;
  /** Top left corner. */
  x: number;
  y: number;
  /** How many cards a collapsed branch is hiding; 0 when it is open. */
  hidden: number;
}

export interface ChartLayout<T extends ChartNode> {
  width: number;
  height: number;
  /** Depth first, which is also the reading and tab order. */
  cards: PlacedCard<T>[];
  /** One SVG path for all the lines, so joins never paint twice. */
  connectors: string;
}

interface Branch<T extends ChartNode> {
  node: TreeNode<T>;
  /** This card's centre, measured from its parent's. */
  offset: number;
  children: Branch<T>[];
  /** The branch's outer edges on each row from its own down, measured from its own centre. */
  left: number[];
  right: number[];
}

function measure<T extends ChartNode>(
  node: TreeNode<T>,
  collapsed: ReadonlySet<string>,
): Branch<T> {
  const children = collapsed.has(node.id)
    ? []
    : node.children.map((child) => measure(child, collapsed));
  const left: number[] = [];
  const right: number[] = [];
  for (const child of children) {
    child.left.forEach((edge, row) => {
      if (row >= right.length) return;
      const gap = row === 0 ? SIBLING_GAP : COUSIN_GAP;
      child.offset = Math.max(child.offset, right[row] + gap - edge);
    });
    child.left.forEach((edge, row) => {
      left[row] ??= child.offset + edge;
      right[row] = child.offset + child.right[row];
    });
  }
  const centre = children.length
    ? (children[0].offset + children[children.length - 1].offset) / 2
    : 0;
  for (const child of children) child.offset -= centre;
  return {
    node,
    offset: 0,
    children,
    left: [-CARD_WIDTH / 2, ...left.map((edge) => edge - centre)],
    right: [CARD_WIDTH / 2, ...right.map((edge) => edge - centre)],
  };
}

export function layoutChart<T extends ChartNode>(
  root: TreeNode<T>,
  collapsed: ReadonlySet<string>,
): ChartLayout<T> {
  const tree = measure(root, collapsed);
  const leftEdge = Math.min(...tree.left);
  const cards: PlacedCard<T>[] = [];
  const lines: string[] = [];

  const place = (branch: Branch<T>, centre: number, y: number) => {
    const hidden = collapsed.has(branch.node.id) ? branchSize(branch.node) : 0;
    cards.push({ node: branch.node, x: centre - CARD_WIDTH / 2, y, hidden });
    if (branch.children.length === 0) return;

    const bottom = y + CARD_HEIGHT;
    const elbow = bottom + ROW_GAP / 2;
    const nextRow = bottom + ROW_GAP;
    const centres = branch.children.map((child) => centre + child.offset);
    lines.push(`M${centre} ${bottom}V${elbow}`);
    if (centres.length > 1) lines.push(`M${centres[0]} ${elbow}H${centres[centres.length - 1]}`);
    for (const x of centres) lines.push(`M${x} ${elbow}V${nextRow}`);
    branch.children.forEach((child, i) => place(child, centres[i], nextRow));
  };
  place(tree, -leftEdge, 0);

  return {
    width: Math.max(...tree.right) - leftEdge,
    height: tree.left.length * (CARD_HEIGHT + ROW_GAP) - ROW_GAP,
    cards,
    connectors: lines.join(""),
  };
}
