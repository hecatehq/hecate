import type { CSSProperties } from "react";

import { CodeBlock } from "../shared/Atoms";
import { DiffViewer } from "../shared/DiffViewer";
import { MarkdownContent, type MarkdownHeadingStartLevel } from "../shared/MarkdownContent";

export function TranscriptMarkdown({
  content,
  headingStartLevel,
  style,
}: {
  content: string;
  headingStartLevel?: MarkdownHeadingStartLevel;
  style?: CSSProperties;
}) {
  return (
    <MarkdownContent
      content={content}
      style={style}
      headingStartLevel={headingStartLevel}
      renderCodeBlock={(code, language) =>
        isDiffFence(language) ? (
          <DiffViewer compact embedded diff={code} />
        ) : (
          <CodeBlock code={code} lang={language ?? ""} />
        )
      }
    />
  );
}

function isDiffFence(lang: string | undefined): boolean {
  const normalized = (lang ?? "").trim().toLowerCase();
  return normalized === "diff" || normalized === "patch";
}
