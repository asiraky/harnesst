/** The request an agent sends, ready to copy. */
import { Check, Copy } from "lucide-react";

import { useCopy } from "~/components/chat/clipboard";
import { Button } from "~/components/ui/button";
import { KEY_PLACEHOLDER, curlRequest, helperCall } from "~/value/request";
import type { SendRequest } from "~/value/settings-page.server";
import type { AgentSource } from "~/value/types";

function Snippet({ label, code }: { label: string; code: string }) {
  const { copy, copied } = useCopy();
  return (
    <div className="overflow-hidden rounded-lg border bg-muted/40">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-1">
        <span className="text-xs text-muted-foreground">{label}</span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="max-sm:min-h-11"
          onClick={() => copy(code)}
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre tabIndex={0} aria-label={label} className="overflow-x-auto p-3 text-xs leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function SendRequestExample({
  source,
  eventName,
  request,
  apiKey,
}: {
  source: AgentSource;
  eventName: string | null;
  request: SendRequest;
  /** Only straight after a key is issued, which is the one time anybody has it. */
  apiKey?: string;
}) {
  const example = { eventName, date: request.date };
  return (
    <div className="space-y-3 text-sm">
      {source === "harnesst" ? (
        <>
          <p className="text-muted-foreground">
            Call this from the agent&apos;s code when it finishes a piece of work. harnesst writes{" "}
            <code className="font-mono text-xs">harnesst/events.ts</code> into the repository and
            gives the agent its key on the next deploy.
          </p>
          <Snippet label="TypeScript" code={helperCall(example, request.importFrom)} />
          <p className="text-muted-foreground">
            The import path is for a file directly in the agent&apos;s folder. One folder down, such
            as in <code className="font-mono text-xs">schedules/</code>, use{" "}
            <code className="break-all font-mono text-xs">{request.importFromSubfolder}</code>.
          </p>
        </>
      ) : (
        <>
          <p className="text-muted-foreground">
            Send this from the other software each time the agent finishes a piece of work.
            {!apiKey && (
              <>
                {" "}
                Replace <code className="font-mono text-xs">{KEY_PLACEHOLDER}</code> with the
                agent&apos;s key.
              </>
            )}
          </p>
          <Snippet label="HTTP request" code={curlRequest(example, { ...request, apiKey })} />
        </>
      )}
      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
        <li>
          <code className="font-mono text-xs">key</code> names the piece of work. A repeat is
          ignored, so a retry can&apos;t count twice.
        </li>
        <li>
          <code className="font-mono text-xs">status</code> is succeeded or failed. A failed event
          earns no value, but its token cost counts.
        </li>
        <li>
          <code className="font-mono text-xs">revenue</code> and{" "}
          <code className="font-mono text-xs">tokenCost</code> are optional and in AUD. Revenue you
          send replaces revenue per unit for that event.
        </li>
      </ul>
    </div>
  );
}
