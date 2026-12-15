/** Questions the org chart page asks of its tree. The rules themselves are in `~/value/chart`. */
import type { ChartNode, TreeNode } from "~/value/chart";

/** Everyone and everything below a node, at any depth. */
export function branchSize(node: TreeNode<ChartNode>): number {
  return node.children.reduce((total, child) => total + 1 + branchSize(child), 0);
}

/** People a node could report to instead: not itself, its own branch, or its manager today. */
export function managerChoices<T extends ChartNode>(
  root: TreeNode<T> | null,
  nodeId: string,
): TreeNode<T>[] {
  const choices: TreeNode<T>[] = [];
  const visit = (node: TreeNode<T>) => {
    if (node.id === nodeId) return;
    if (node.kind === "person" && !node.children.some((c) => c.id === nodeId)) {
      choices.push(node);
    }
    node.children.forEach(visit);
  };
  if (root) visit(root);
  return choices;
}
