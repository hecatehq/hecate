import { useLayoutEffect, useState } from "react";
import { useRuntime } from "../../app/state/runtime";
import type { ProjectChatRecipient } from "../../types/chat";
import {
  teammateMemoryRequest,
  type TeammateMemoryRequest,
} from "../../lib/teammate-memory-request";
import type { TeammateOutcomeTarget } from "../../types/teammate";

// Move a recognized request out of the ordinary draft immediately. Otherwise
// recovery of an earlier failed upload can append it to the original prompt,
// or a chat transition can park it as a message for a different destination.
export function useTeammateMemoryDraft(
  sessionID: string | undefined,
  target?: TeammateOutcomeTarget,
  address?: ProjectChatRecipient | null,
) {
  const {
    state: { message },
    actions: { setMessage },
  } = useRuntime();
  const [privateDraft, setPrivateDraft] = useState<{
    sessionID: string;
    targetKey?: string;
    value: string;
    request: TeammateMemoryRequest;
  }>();
  const [review, setReview] = useState<{ owner: string; request: TeammateMemoryRequest }>();
  // The address is known even before roster lookup verifies that it can
  // open the notebook. Restoring a different addressed draft must retire it.
  const targetKey = JSON.stringify(
    address
      ? [address.teammateID, address.expectedMembershipRevision, address.expectedExecutionRevision]
      : target,
  );
  const owner = JSON.stringify([sessionID, targetKey, target]);
  useLayoutEffect(() => {
    // Roster hydration can finish while the operator is typing. Bind to the
    // first verified target, but never move a note to a different notebook.
    setPrivateDraft((draft) => {
      if (!draft || draft.sessionID !== sessionID) return undefined;
      if (!targetKey) return draft;
      if (!draft.targetKey) return { ...draft, targetKey };
      return draft.targetKey === targetKey ? draft : undefined;
    });
  }, [sessionID, targetKey]);
  useLayoutEffect(() => setReview(undefined), [owner]);
  const local =
    privateDraft &&
    privateDraft.sessionID === sessionID &&
    (!privateDraft.targetKey || !targetKey || privateDraft.targetKey === targetKey)
      ? privateDraft
      : undefined;
  const text = local?.value ?? message;
  const request = local?.request ?? (sessionID ? teammateMemoryRequest(text) : undefined);

  function change(value: string) {
    const parsed = sessionID ? teammateMemoryRequest(value) : undefined;
    // Editing away the prefix of a private lesson must not silently turn it
    // into a sendable prompt. Clearing the draft returns to ordinary input.
    const next =
      parsed ??
      (local && value.trim() && (local.request.text || message)
        ? { action: local.request.action, text: value.trim() }
        : undefined);
    if (sessionID && next) {
      if (!local) setMessage("");
      setPrivateDraft({
        sessionID,
        targetKey: local?.targetKey ?? targetKey,
        value,
        request: next,
      });
    } else {
      setPrivateDraft(undefined);
      // A regular draft may have been restored behind a private request.
      if (!local || !message) setMessage(value);
    }
  }

  function open() {
    if (!request || !target || review) return;
    if (!local) setMessage("");
    setPrivateDraft(undefined);
    setReview({ owner, request });
  }

  return {
    text,
    change,
    request,
    restored: Boolean(local && message),
    open,
    reviewing: review?.owner === owner ? review.request : undefined,
    close: () => setReview(undefined),
  };
}
