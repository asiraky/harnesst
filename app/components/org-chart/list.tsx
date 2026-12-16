/** The org chart on a phone: the same tree as an indented list. */
import { cn } from "~/lib/utils";
import type { TreeNode } from "~/value/chart";
import type { ChartCard } from "~/value/org-chart-page.server";

import { ListCard, type ChartActions } from "./card";
import { branchSize } from "./tree";

/** Deeper rows stop indenting, so a card never gets too narrow to read. */
const MAX_INDENT = 5;

export function ChartList({
  root,
  collapsed,
  ...actions
}: ChartActions & { root: TreeNode<ChartCard>; collapsed: ReadonlySet<string> }) {
  const row = (node: TreeNode<ChartCard>, depth: number) => {
    const closed = collapsed.has(node.id);
    const reports = node.children.length > 0;
    return (
      <li key={node.id}>
        <ListCard
          card={node}
          hidden={reports ? (closed ? branchSize(node) : 0) : null}
          {...actions}
        />
        {reports && !closed && (
          <ul
            className={cn("mt-2 space-y-2", depth < MAX_INDENT && "ml-2 border-l pl-2")}
          >
            {node.children.map((child) => row(child, depth + 1))}
          </ul>
        )}
      </li>
    );
  };
  return <ul className="space-y-2">{row(root, 0)}</ul>;
}
