/** An events API key at the only moment it can be read: right after it was issued (issue #435 §7). */
import { Check, Copy } from "lucide-react";

import { useCopy } from "~/components/chat/clipboard";
import { Button } from "~/components/ui/button";

export function OneTimeKey({ apiKey }: { apiKey: string }) {
  const { copy, copied } = useCopy();
  // Over plain HTTP `useCopy` copies through a focused textarea. Inside a dialog the focus trap
  // takes that focus back and the copy comes out empty but reports success, so supply the text here.
  const copyKey = async () => {
    const supply = (event: ClipboardEvent) => {
      event.clipboardData?.setData("text/plain", apiKey);
      event.preventDefault();
    };
    document.addEventListener("copy", supply);
    try {
      await copy(apiKey);
    } finally {
      document.removeEventListener("copy", supply);
    }
  };
  return (
    <div className="grid gap-2">
      <div className="flex items-center gap-2 rounded-lg border bg-muted/40 p-2 pl-3">
        <code className="min-w-0 flex-1 font-mono text-xs break-all select-all">{apiKey}</code>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-md:min-h-11"
          aria-label={copied ? "API key copied" : "Copy API key"}
          onClick={() => void copyKey()}
        >
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        Copy this key now and store it somewhere safe. It can&rsquo;t be shown again.
      </p>
    </div>
  );
}
