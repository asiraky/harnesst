/** The org chart's rules (issue #435 §4), pure and client-safe. */
import type { OrgNodeKind } from "./types";

export interface ChartNode {
  id: string;
  parentId: string | null;
  kind: OrgNodeKind;
  sortOrder: number;
}

export type TreeNode<T extends ChartNode> = T & { children: TreeNode<T>[] };

/** A chart edit the rules forbid. The message is shown to the user as is. */
export class ChartRuleError extends Error {}

/** People before agents, then in the order they were added. */
const bySiblingOrder = (a: ChartNode, b: ChartNode) =>
  (a.kind === "agent" ? 1 : 0) - (b.kind === "agent" ? 1 : 0) || a.sortOrder - b.sortOrder;

export function buildTree<T extends ChartNode>(nodes: readonly T[]): TreeNode<T> | null {
  const children = new Map<string | null, T[]>();
  for (const node of nodes) {
    const siblings = children.get(node.parentId);
    if (siblings) siblings.push(node);
    else children.set(node.parentId, [node]);
  }
  const grow = (node: T): TreeNode<T> => ({
    ...node,
    children: (children.get(node.id) ?? []).sort(bySiblingOrder).map(grow),
  });
  const root = children.get(null)?.[0];
  return root ? grow(root) : null;
}

/** A node's manager and every manager above, nearest first. */
export function reportingLine(nodes: ReadonlyMap<string, ChartNode>, id: string): string[] {
  const line: string[] = [];
  let parent = nodes.get(id)?.parentId ?? null;
  while (parent && !line.includes(parent)) {
    line.push(parent);
    parent = nodes.get(parent)?.parentId ?? null;
  }
  return line;
}

function person(nodes: ReadonlyMap<string, ChartNode>, id: string): ChartNode {
  const node = nodes.get(id);
  if (!node) throw new ChartRuleError("That person is no longer on the chart.");
  if (node.kind !== "person") {
    throw new ChartRuleError("Agents can't have reports. Pick a person.");
  }
  return node;
}

/** Throws unless something can be added under `parentId` (null = as the root). */
export function assertCanAdd(
  nodes: ReadonlyMap<string, ChartNode>,
  parentId: string | null,
  kind: OrgNodeKind,
): void {
  if (parentId !== null) {
    person(nodes, parentId);
    return;
  }
  if (kind === "agent") throw new ChartRuleError("An agent has to report to a person.");
  if (nodes.size > 0) throw new ChartRuleError("The chart already has someone at the top.");
}

export function assertCanMove(
  nodes: ReadonlyMap<string, ChartNode>,
  id: string,
  parentId: string,
): void {
  const node = nodes.get(id);
  if (!node) throw new ChartRuleError("That is no longer on the chart.");
  person(nodes, parentId);
  if (node.parentId === null) {
    throw new ChartRuleError("The person at the top of the chart has no manager to change.");
  }
  if (parentId === id || reportingLine(nodes, parentId).includes(id)) {
    throw new ChartRuleError("Someone can't report to a person in their own branch.");
  }
}

/** Who a removed node's reports go to. Throws when removing it would leave two people at the top. */
export function planRemoval(
  nodes: ReadonlyMap<string, ChartNode>,
  id: string,
): { reports: string[]; newParentId: string | null } {
  const node = nodes.get(id);
  if (!node) throw new ChartRuleError("That is no longer on the chart.");
  const reports = [...nodes.values()].filter((n) => n.parentId === id);
  if (node.parentId === null && reports.length > 0) {
    if (reports.length > 1 || reports[0].kind !== "person") {
      throw new ChartRuleError(
        "The chart needs one person at the top. Move their reports until one person is left under them, then remove them.",
      );
    }
  }
  return { reports: reports.map((r) => r.id), newParentId: node.parentId };
}

/** The longest name, title, role or software a card takes, and the longest initials. */
export const MAX_DETAIL = 120;
export const MAX_INITIALS = 4;

/** "Priya Nair" → "PN". */
export function initialsFor(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return letters.map((w) => [...w][0] ?? "").join("").toUpperCase();
}
