import { useState } from "react";

import { openDesktopExternalURL, safeExternalURL } from "../../lib/external-url";
import { isTauriRuntime } from "../../lib/tauri";
import type { AgentAdapterRecord } from "../../types/agent-adapter";

export function AgentSetupDocsLink({ adapter }: { adapter: AgentAdapterRecord }) {
  const [failed, setFailed] = useState(false);
  const href = safeExternalURL(adapter.docs_url ?? "");
  if (!href?.startsWith("https://")) return null;
  return (
    <>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`${adapter.name} setup docs`}
        style={{ display: "inline-flex", marginTop: 5, color: "var(--teal)", fontSize: 11 }}
        onClick={(event) => {
          if (!isTauriRuntime()) return;
          event.preventDefault();
          setFailed(false);
          void openDesktopExternalURL(href).catch(() => setFailed(true));
        }}
      >
        setup docs
      </a>
      {failed && <div role="status">Could not open setup docs. Copy the link into a browser.</div>}
    </>
  );
}
