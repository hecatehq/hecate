import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  createRuntimeConsoleActions,
  createRuntimeConsoleFixture,
} from "../../test/runtime-console-fixture";
import { withRuntimeConsole } from "../../test/runtime-console-render";
import type { ChatTeammateRecord } from "../../types/chat";
import { ChatTranscript } from "./ChatTranscript";

function renderConversation(teammate: ChatTeammateRecord) {
  const state = createRuntimeConsoleFixture({
    activeChatSessionID: "thread",
    activeChatSession: {
      id: "thread",
      agent_id: "hecate",
      project_id: teammate.project_id,
      teammate,
      title: "Work",
      status: "completed",
      workspace: "",
    },
  });
  render(
    withRuntimeConsole(
      <ChatTranscript
        activeSessionID="thread"
        isHecateAgentChat
        canOpenProject={() => true}
        onOpenProject={() => true}
        openExternalAgentSetup={() => undefined}
        emptyState={null}
        streaming={false}
        visibleMessageCount={2}
        transcriptItems={[
          { type: "message", key: "ask", message: { id: "ask", role: "user", content: "Hi" } },
          {
            type: "message",
            key: "reply",
            message: { id: "reply", role: "assistant", content: "Hello" },
          },
        ]}
      />,
      { state, actions: createRuntimeConsoleActions() },
    ),
  );
}

describe("ChatTranscript identity", () => {
  it.each([
    { id: "personal", name: "Hecate", label: "Hecate" },
    { id: "tm_12345678", name: "Hecate", label: "Hecate · 12345678" },
  ])("labels personal replies from the frozen owner $id", ({ id, name, label }) => {
    renderConversation({ id, name });
    expect(screen.getByText(label)).toHaveAttribute("title", id);
    expect(screen.queryByText(/@Hecate/)).toBeNull();
  });

  it("does not attribute an unclaimed project reply to the conversation starter", () => {
    renderConversation({ id: "tm_12345678", name: "Sam", project_id: "project" });
    expect(screen.queryByText("Sam")).toBeNull();
    expect(screen.getByText("Hello")).toBeVisible();
  });
});
