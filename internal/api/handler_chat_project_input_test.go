package api

import (
	"strings"
	"testing"

	"github.com/hecatehq/hecate/internal/modelcaps"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestChatProjectTeammate_RichHandoffUsesFrozenPromptOnlyOnOpeningTurn(t *testing.T) {
	t.Setenv("TMPDIR", t.TempDir())
	provider := imageTurnTestProvider(modelcaps.ImageInputSupported)
	caps := provider.capabilities.ModelCapabilities["llama-vision"]
	caps.ToolCalling = modelcaps.ToolCallingParallel
	provider.capabilities.ModelCapabilities["llama-vision"] = caps
	h := imageTurnTestHandler(provider)
	c := newAPITestClient(t, NewServer(imageTurnTestLogger(), h))
	projectID := createProjectForWorkTest(t, c.handler).Data.ID
	project := "/hecate/v1/projects/" + projectID
	athena := addAssignmentTeammate(t, c, project, "architect", "Athena")
	hermes := addAssignmentTeammate(t, c, project, "", "Hermes")
	session := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath, projectJourneyJSON(t, map[string]string{
		"project_id": projectID, "provider": "ollama", "model": "llama-vision",
		"teammate_id": athena.TeammateID, "expected_membership_revision": athena.MembershipRevision,
	})).Data
	upload := func(name string, data []byte) string {
		t.Helper()
		return imageTurnTestUpload(t, c.handler, session.ID, name, data).Data.ID
	}
	send := func(member TaskTeammateResponse, content string, ids ...string) (ChatSessionItem, types.Message) {
		t.Helper()
		sent := mustRequestJSON[ChatSessionResponse](c, "POST", teammateChatsPath+"/"+session.ID+"/messages", projectJourneyJSON(t, map[string]any{
			"content": content, "attachment_ids": ids,
			"teammate_id": member.TeammateID, "expected_membership_revision": member.MembershipRevision,
		})).Data
		if sent.Status != "completed" || len(sent.Messages) < 2 || sent.Messages[len(sent.Messages)-2].Content != content {
			t.Fatalf("rich turn failed or rewrote transcript text: %+v", sent.Messages)
		}
		messages := provider.LastRequest().Messages
		input := messages[len(messages)-1]
		if content == "" {
			if input.Role != "user" || input.Content != "" || len(input.ContentBlocks) != 1 {
				t.Fatalf("attachment-only continuation gained synthetic prompt text: %+v", input)
			}
		} else if input.Role != "user" || len(input.ContentBlocks) != 2 || input.ContentBlocks[0].Text != input.Content {
			t.Fatalf("expected one user text block and one current attachment: %+v", input)
		}
		return sent, input
	}

	const first = "Remember the lantern folds flat"
	const second = "Check the folded dimensions"
	const third = "Compare this drawing"
	const followup = "Inspect the revised dimensions"
	png := imageTurnTestPNG(t)
	send(athena, first, upload("original.png", png))
	textID := upload("measurements.txt", []byte("private measurement data"))
	_, text := send(hermes, second, textID)
	if !strings.Contains(text.Content, first) || !strings.HasSuffix(text.Content, second) ||
		!strings.Contains(text.ContentBlocks[1].Text, textID) || strings.Contains(projectJourneyJSON(t, text), "private measurement data") {
		t.Fatalf("text handoff lost history or disclosed file contents: %+v", text)
	}
	imageTurnAssertNoImageBody(t, []byte(projectJourneyJSON(t, provider.LastRequest().Messages)), png)

	handoff, image := send(athena, third, upload("updated.png", png))
	task, found, err := h.taskStore.GetTask(t.Context(), handoff.TaskID)
	if err != nil || !found {
		t.Fatalf("get handoff task: found=%v err=%v", found, err)
	}
	if image.Content != task.Prompt || !strings.Contains(image.Content, second) || !strings.HasSuffix(image.Content, third) ||
		image.ContentBlocks[1].Image == nil || strings.Contains(projectJourneyJSON(t, image), textID) {
		t.Fatalf("image handoff did not use frozen history and current image: %+v", image)
	}
	continued, latest := send(athena, followup, upload("revised.txt", []byte("revised")))
	if continued.TaskID != task.ID || latest.Content != followup {
		t.Fatalf("continuation reused the opening prompt: %q", latest.Content)
	}
	imageOnly, drawing := send(athena, "", upload("final.png", png))
	if imageOnly.TaskID != task.ID || imageOnly.LatestRunID == continued.LatestRunID || drawing.ContentBlocks[0].Image == nil {
		t.Fatal("image-only input did not continue the current task with the uploaded image")
	}
	finalID := upload("final.txt", []byte("private final dimensions"))
	textOnly, dimensions := send(athena, "", finalID)
	if textOnly.TaskID != task.ID || textOnly.LatestRunID == imageOnly.LatestRunID ||
		!strings.Contains(dimensions.ContentBlocks[0].Text, finalID) || strings.Contains(dimensions.ContentBlocks[0].Text, "private final dimensions") {
		t.Fatal("file-only input did not continue the current task with a scoped file reference")
	}

	// A later continuation must not change the prompt for a same-input retry.
	run, found, err := h.taskStore.GetRun(t.Context(), task.ID, handoff.LatestRunID)
	if err != nil || !found {
		t.Fatalf("get handoff run: found=%v err=%v", found, err)
	}
	retry, err := h.resolveHecateAgentInput(t.Context(), task, run)
	if err != nil {
		t.Fatal(err)
	}
	retry.Release()
	if retry.Message.Content != task.Prompt {
		t.Fatal("retry lost the original handoff prompt")
	}
	task.Teammate.MembershipRevision = "different"
	if unexpected, err := h.resolveHecateAgentInput(t.Context(), task, run); err == nil {
		unexpected.Release()
		t.Fatal("hydrated rich input for a different membership")
	}
}
