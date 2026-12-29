package agentadapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"

	acp "github.com/coder/acp-go-sdk"

	"github.com/hecatehq/hecate/internal/agentcontrols"
	"github.com/hecatehq/hecate/internal/remoteruntime"
	"github.com/hecatehq/hecate/internal/workspacecoord"
	"github.com/hecatehq/hecate/pkg/types"
)

func TestFakeACPAgentProcess(t *testing.T) {
	if os.Getenv("HECATE_FAKE_ACP_AGENT") != "1" {
		return
	}
	agent := newFakeACPAgent()
	conn := acp.NewAgentSideConnection(agent, os.Stdout, os.Stdin)
	agent.setConn(conn)
	<-conn.Done()
	os.Exit(0)
}

func TestSessionManagerRunsTurnsThroughACP(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()

	manager := NewSessionManager()
	first, err := manager.Run(context.Background(), RunRequest{
		SessionID:      "chat_1",
		AdapterID:      "codex",
		Workspace:      workspace,
		Prompt:         PromptInput{Text: "first turn"},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
	})
	if err != nil {
		t.Fatalf("first Run: %v", err)
	}
	second, err := manager.Run(context.Background(), RunRequest{
		SessionID:      "chat_1",
		AdapterID:      "codex",
		Workspace:      workspace,
		Prompt:         PromptInput{Text: "second turn"},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
	})
	if err != nil {
		t.Fatalf("second Run: %v", err)
	}

	if first.DriverKind != DriverKindACP || second.DriverKind != DriverKindACP {
		t.Fatalf("driver kinds = %q / %q, want acp", first.DriverKind, second.DriverKind)
	}
	if first.NativeSessionID == "" || second.NativeSessionID == "" || first.NativeSessionID != second.NativeSessionID {
		t.Fatalf("native sessions = %q / %q, want same non-empty session", first.NativeSessionID, second.NativeSessionID)
	}
	if first.AgentInfo == nil || first.AgentInfo.Name != "fake-acp-agent" || first.AgentInfo.Title != "Fake ACP Agent" || first.AgentInfo.Version != "0.0.0-test" {
		t.Fatalf("first AgentInfo = %#v, want fake ACP agent metadata", first.AgentInfo)
	}
	if second.AgentInfo == nil || second.AgentInfo.Name != "fake-acp-agent" {
		t.Fatalf("second AgentInfo = %#v, want reused session metadata", second.AgentInfo)
	}
	if !first.SessionStarted {
		t.Fatalf("first SessionStarted = false, want true")
	}
	if second.SessionStarted {
		t.Fatalf("second SessionStarted = true, want false for reused ACP session")
	}
	if !strings.Contains(first.Output, "turn 1: first turn") {
		t.Fatalf("first output = %q", first.Output)
	}
	if !strings.Contains(second.Output, "turn 2: second turn") {
		t.Fatalf("second output = %q", second.Output)
	}
	if first.StopReason != string(acp.StopReasonEndTurn) || second.StopReason != string(acp.StopReasonEndTurn) {
		t.Fatalf("stop reasons = %q / %q, want end_turn", first.StopReason, second.StopReason)
	}
	if second.Usage.ContextSize != 200_000 || second.Usage.ContextUsed != 20_000 {
		t.Fatalf("second usage = %+v, want turn 2 context usage", second.Usage)
	}
}

func TestSessionManagerDispatchesPromptFilesAgainstLiveCapabilities(t *testing.T) {
	for _, test := range []struct {
		name           string
		mediaType      string
		capabilityEnv  string
		wantBlock      string
		wantStagedFile bool
	}{
		{name: "image", mediaType: "image/png", capabilityEnv: "HECATE_FAKE_ACP_PROMPT_IMAGE", wantBlock: "image"},
		{name: "embedded", mediaType: "text/plain", capabilityEnv: "HECATE_FAKE_ACP_PROMPT_EMBEDDED", wantBlock: "resource"},
		{name: "resource link baseline", mediaType: "text/plain", wantBlock: "resource_link", wantStagedFile: true},
	} {
		t.Run(test.name, func(t *testing.T) {
			if test.capabilityEnv != "" {
				t.Setenv(test.capabilityEnv, "1")
			}
			capturePath := filepath.Join(t.TempDir(), "prompt.json")
			t.Setenv("HECATE_FAKE_ACP_PROMPT_CAPTURE", capturePath)
			installFakeACPExecutable(t, "codex-acp-adapter")
			workspace := t.TempDir()
			manager := NewSessionManager()
			t.Cleanup(func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if err := manager.Shutdown(ctx); err != nil {
					t.Errorf("Shutdown: %v", err)
				}
			})
			file := promptTestFile("input.txt", test.mediaType, []byte("private input"))
			if _, err := manager.Run(context.Background(), RunRequest{
				SessionID:      "chat_prompt_" + strings.ReplaceAll(test.name, " ", "_"),
				AdapterID:      "codex",
				Workspace:      workspace,
				Prompt:         PromptInput{Text: "inspect", Files: []PromptFile{file}},
				Timeout:        5 * time.Second,
				MaxOutputBytes: 64 * 1024,
			}); err != nil {
				t.Fatalf("Run: %v", err)
			}
			raw, err := os.ReadFile(capturePath)
			if err != nil {
				t.Fatalf("read captured prompt: %v", err)
			}
			var blocks []acp.ContentBlock
			if err := json.Unmarshal(raw, &blocks); err != nil {
				t.Fatalf("decode captured prompt: %v", err)
			}
			if len(blocks) != 2 || promptBlockKind(blocks[1]) != test.wantBlock {
				t.Fatalf("captured blocks = %#v, want text + %s", blocks, test.wantBlock)
			}
			if test.wantStagedFile {
				path := cleanACPReadPath(blocks[1].ResourceLink.Uri)
				if path == "" {
					t.Fatalf("resource link URI = %q", blocks[1].ResourceLink.Uri)
				}
				if _, err := os.Stat(filepath.Dir(path)); !os.IsNotExist(err) {
					t.Fatalf("staged prompt directory survived Run: %v", err)
				}
			}
		})
	}
}

func TestSessionManagerRedactsRetainedStageAliasesFromSetConfigResponses(t *testing.T) {
	prepare := func(t *testing.T, prompt string) (*SessionManager, string, string, string) {
		t.Helper()
		t.Setenv("HECATE_FAKE_ACP_CONFIG_OPTIONS", "1")
		t.Setenv("HECATE_FAKE_ACP_MODELS", "1")
		capturePath := filepath.Join(t.TempDir(), "prompt.json")
		t.Setenv("HECATE_FAKE_ACP_PROMPT_CAPTURE", capturePath)
		installFakeACPExecutable(t, "grok")
		manager := NewSessionManager()
		t.Cleanup(func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if err := manager.Shutdown(ctx); err != nil {
				t.Errorf("Shutdown: %v", err)
			}
		})
		sessionID := "chat_retained_config_" + strings.ReplaceAll(prompt, "_", "-")
		file := promptTestFile("private.txt", "text/plain", []byte("private input"))
		if _, err := manager.Run(context.Background(), RunRequest{
			SessionID:      sessionID,
			AdapterID:      "grok_build",
			Workspace:      t.TempDir(),
			Prompt:         PromptInput{Text: prompt, Files: []PromptFile{file}},
			Timeout:        5 * time.Second,
			MaxOutputBytes: 64 * 1024,
		}); err != nil {
			t.Fatalf("Run: %v", err)
		}
		raw, err := os.ReadFile(capturePath)
		if err != nil {
			t.Fatalf("read captured prompt: %v", err)
		}
		var blocks []acp.ContentBlock
		if err := json.Unmarshal(raw, &blocks); err != nil || len(blocks) != 2 || blocks[1].ResourceLink == nil {
			t.Fatalf("captured staged prompt = %#v, %v", blocks, err)
		}
		uri := blocks[1].ResourceLink.Uri
		path := cleanACPReadPath(uri)
		if path == "" {
			t.Fatalf("resource link URI = %q", uri)
		}
		return manager, sessionID, path, uri
	}

	t.Run("metadata", func(t *testing.T) {
		manager, sessionID, path, uri := prepare(t, "echo_alias_in_config")
		for _, request := range []SetSessionConfigOptionRequest{
			{SessionID: sessionID, ConfigID: "mode", Value: "auto"},
			{SessionID: sessionID, ConfigID: "model", Value: "model-b"},
		} {
			result, err := manager.SetSessionConfigOption(context.Background(), request)
			if err != nil {
				t.Fatalf("SetSessionConfigOption(%s): %v", request.ConfigID, err)
			}
			encoded, err := json.Marshal(result.ConfigOptions)
			if err != nil {
				t.Fatalf("marshal config options: %v", err)
			}
			if strings.Contains(string(encoded), path) || strings.Contains(string(encoded), uri) ||
				!strings.Contains(string(encoded), privateACPPromptInputRedaction) {
				t.Fatalf("SetSessionConfigOption(%s) exposed retained alias: %s", request.ConfigID, encoded)
			}
		}
	})

	t.Run("peer errors", func(t *testing.T) {
		manager, sessionID, path, uri := prepare(t, "echo_alias_in_config_error")
		for _, request := range []SetSessionConfigOptionRequest{
			{SessionID: sessionID, ConfigID: "mode", Value: "auto"},
			{SessionID: sessionID, ConfigID: "model", Value: "model-b"},
		} {
			_, err := manager.SetSessionConfigOption(context.Background(), request)
			if err == nil {
				t.Fatalf("SetSessionConfigOption(%s) error = nil", request.ConfigID)
			}
			if strings.Contains(err.Error(), path) || strings.Contains(err.Error(), uri) ||
				!strings.Contains(err.Error(), privateACPPromptInputRedaction) {
				t.Fatalf("SetSessionConfigOption(%s) exposed retained alias: %v", request.ConfigID, err)
			}
		}
	})
}

func TestSessionManagerCancelsDuringFinalPromptStageAuditBeforeDispatch(t *testing.T) {
	capturePath := filepath.Join(t.TempDir(), "prompt.json")
	t.Setenv("HECATE_FAKE_ACP_PROMPT_CAPTURE", capturePath)
	installFakeACPExecutable(t, "codex-acp-adapter")
	manager := NewSessionManager()
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })

	const sessionID = "chat_cancel_final_stage_audit"
	workspace := t.TempDir()
	if _, err := manager.PrepareSession(t.Context(), PrepareSessionRequest{
		SessionID: sessionID,
		AdapterID: "codex",
		Workspace: workspace,
	}); err != nil {
		t.Fatalf("PrepareSession: %v", err)
	}
	manager.mu.Lock()
	session := manager.sessions[sessionID]
	manager.mu.Unlock()
	if session == nil {
		t.Fatal("prepared ACP session is unavailable")
	}

	auditComplete := make(chan string, 1)
	releaseAudit := make(chan struct{})
	var releaseOnce sync.Once
	release := func() { releaseOnce.Do(func() { close(releaseAudit) }) }
	defer release()
	session.verifyPromptStage = func(stage *acpPromptStage) error {
		if err := stage.verifyIdentity(); err != nil {
			return err
		}
		auditComplete <- stage.dir
		<-releaseAudit
		return nil
	}

	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	file := promptTestFile("private.txt", "text/plain", []byte("private staged input"))
	go func() {
		_, err := manager.Run(ctx, RunRequest{
			SessionID:      sessionID,
			AdapterID:      "codex",
			Workspace:      workspace,
			Prompt:         PromptInput{Text: "must not dispatch", Files: []PromptFile{file}},
			Timeout:        5 * time.Second,
			MaxOutputBytes: 64 * 1024,
		})
		done <- err
	}()

	var stageDir string
	select {
	case stageDir = <-auditComplete:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for final staged-file audit")
	}
	cancel()
	release()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("Run error = %v, want context.Canceled", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for cancelled staged-file turn")
	}
	if _, err := os.Stat(capturePath); !os.IsNotExist(err) {
		t.Fatalf("cancelled turn reached ACP prompt handler: %v", err)
	}
	if _, err := os.Stat(stageDir); !os.IsNotExist(err) {
		t.Fatalf("cancelled staged prompt directory survived cleanup: %v", err)
	}
}

func TestSessionManagerRedactsStagedPromptPathFromAgentError(t *testing.T) {
	capturePath := filepath.Join(t.TempDir(), "prompt.json")
	t.Setenv("HECATE_FAKE_ACP_PROMPT_CAPTURE", capturePath)
	installFakeACPExecutable(t, "codex-acp-adapter")
	manager := NewSessionManager()
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })

	file := promptTestFile("private.txt", "text/plain", []byte("private input"))
	result, runErr := manager.Run(context.Background(), RunRequest{
		SessionID:      "chat_staged_error",
		AdapterID:      "codex",
		Workspace:      t.TempDir(),
		Prompt:         PromptInput{Text: "staged_error", Files: []PromptFile{file}},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
	})
	if runErr == nil {
		t.Fatal("Run error = nil, want staged-path agent error")
	}
	raw, err := os.ReadFile(capturePath)
	if err != nil {
		t.Fatalf("read captured prompt: %v", err)
	}
	var blocks []acp.ContentBlock
	if err := json.Unmarshal(raw, &blocks); err != nil || len(blocks) != 2 || blocks[1].ResourceLink == nil {
		t.Fatalf("captured staged prompt = %#v, %v", blocks, err)
	}
	path := cleanACPReadPath(blocks[1].ResourceLink.Uri)
	for _, secret := range []string{path, blocks[1].ResourceLink.Uri, filepath.Dir(path), filepath.Base(filepath.Dir(path))} {
		if strings.Contains(runErr.Error(), secret) {
			t.Fatalf("agent error exposed staged alias %q: %v", secret, runErr)
		}
	}
	if !strings.Contains(runErr.Error(), privateACPPromptInputRedaction) {
		t.Fatalf("agent error = %q, want redaction marker", runErr)
	}
	if result.RawOutput != "" && result.RawOutput != privateACPRawOutputWithheld {
		t.Fatalf("raw output = %q, want empty or staged-turn withheld marker", result.RawOutput)
	}
	if _, err := os.Stat(filepath.Dir(path)); !os.IsNotExist(err) {
		t.Fatalf("staged prompt directory survived failed Run: %v", err)
	}
}

func promptBlockKind(block acp.ContentBlock) string {
	switch {
	case block.Text != nil:
		return "text"
	case block.Image != nil:
		return "image"
	case block.Resource != nil:
		return "resource"
	case block.ResourceLink != nil:
		return "resource_link"
	default:
		return "unknown"
	}
}

func TestSessionManagerPrepareSessionPropagatesAgentInfo(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })

	prepared, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID: "chat_agent_info_prepare",
		AdapterID: "codex",
		Workspace: t.TempDir(),
	})
	if err != nil {
		t.Fatalf("PrepareSession: %v", err)
	}
	if prepared.AgentInfo == nil ||
		prepared.AgentInfo.Name != "fake-acp-agent" ||
		prepared.AgentInfo.Title != "Fake ACP Agent" ||
		prepared.AgentInfo.Version != "0.0.0-test" {
		t.Fatalf("AgentInfo = %#v, want fake ACP agent metadata", prepared.AgentInfo)
	}
}

func TestSessionManagerAdvertisesACPTerminalsOnlyWhenEnabled(t *testing.T) {
	tests := []struct {
		name    string
		enabled bool
	}{
		{name: "default-disabled", enabled: false},
		{name: "enabled", enabled: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			initFile := filepath.Join(t.TempDir(), "initialize.json")
			t.Setenv("HECATE_FAKE_ACP_INIT_FILE", initFile)
			installFakeACPExecutable(t, "codex-acp-adapter")

			manager := NewSessionManager()
			manager.SetTerminalSupportEnabled(tt.enabled)
			if tt.enabled {
				manager.SetWorkspaceCoordinator(workspacecoord.NewRegistry())
			}
			t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })
			_, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
				SessionID: "chat_terminal_capability_" + tt.name,
				AdapterID: "codex",
				Workspace: t.TempDir(),
			})
			if err != nil {
				t.Fatalf("PrepareSession: %v", err)
			}
			raw, err := os.ReadFile(initFile)
			if err != nil {
				t.Fatalf("read initialize file: %v", err)
			}
			var got struct {
				Terminal bool `json:"terminal"`
			}
			if err := json.Unmarshal(raw, &got); err != nil {
				t.Fatalf("unmarshal initialize file: %v; raw=%s", err, raw)
			}
			if got.Terminal != tt.enabled {
				t.Fatalf("Initialize terminal capability = %v, want %v", got.Terminal, tt.enabled)
			}
		})
	}
}

func TestSessionManagerRejectsACPTerminalSupportWithoutWorkspaceCoordinator(t *testing.T) {
	// Client-side command execution belongs to v1 only.
	t.Setenv("HECATE_EXPERIMENTAL_ACP_V2", "")
	manager := NewSessionManager()
	manager.SetTerminalSupportEnabled(true)
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })

	_, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID: "chat_terminal_missing_coordination",
		AdapterID: "codex",
		Workspace: t.TempDir(),
	})
	if err == nil || !strings.Contains(err.Error(), "workspace coordination is required") {
		t.Fatalf("PrepareSession error = %v, want missing workspace coordination failure", err)
	}
}

func TestSessionManagerRunsACPTerminalCallbackThroughAdapterProcess(t *testing.T) {
	if os.Getenv("HECATE_FAKE_ACP_AGENT") == "1" {
		return
	}
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()
	store := NewMemoryApprovalStore()

	manager := NewSessionManager()
	manager.SetWorkspaceCoordinator(workspacecoord.NewRegistry())
	manager.SetTerminalSupportEnabled(true)
	manager.SetApprovalCoordinator(NewApprovalCoordinator(CoordinatorOptions{
		Mode:  ModeAuto,
		Store: store,
	}))
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })
	var activityCapture acpSessionActivityCapture

	result, err := manager.Run(context.Background(), RunRequest{
		SessionID:          "chat_terminal_callback",
		AdapterID:          "codex",
		Workspace:          workspace,
		Prompt:             PromptInput{Text: "terminal command"},
		Timeout:            5 * time.Second,
		MaxOutputBytes:     64 * 1024,
		OnActivity:         activityCapture.record,
		OnTerminalActivity: activityCapture.record,
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if !strings.Contains(result.Output, "terminal output: terminal ok") {
		t.Fatalf("Run output = %q, want terminal output", result.Output)
	}
	cwdRaw, err := os.ReadFile(filepath.Join(workspace, "terminal-cwd.txt"))
	if err != nil {
		t.Fatalf("read terminal cwd marker: %v", err)
	}
	wantWorkspace, err := filepath.EvalSymlinks(workspace)
	if err != nil {
		t.Fatalf("canonicalize workspace: %v", err)
	}
	if got := strings.TrimSpace(string(cwdRaw)); got != wantWorkspace {
		t.Fatalf("terminal cwd marker = %q, want workspace %q", got, wantWorkspace)
	}
	rows, err := store.ListApprovals(context.Background(), "chat_terminal_callback", "")
	if err != nil {
		t.Fatalf("ListApprovals: %v", err)
	}
	if len(rows) != 1 {
		t.Fatalf("approvals = %d, want 1", len(rows))
	}
	if rows[0].Status != ApprovalStatusApproved || rows[0].ToolKind != ToolKindShellExec {
		t.Fatalf("approval = %+v, want approved shell_exec", rows[0])
	}
	activities := activityCapture.snapshot()
	completed := findTerminalActivity(activities, acp.TerminalId(firstTerminalActivityID(activities)), "completed")
	if completed == nil {
		t.Fatalf("Run activities = %+v, want completed terminal activity", activities)
	}
	if !strings.Contains(completed.ArtifactPreview, "terminal ok") {
		t.Fatalf("terminal activity preview = %q, want command output", completed.ArtifactPreview)
	}
	var terminalTool *Activity
	for i := range activities {
		if activities[i].ID == "tool:terminal_ref" {
			terminalTool = &activities[i]
			break
		}
	}
	if terminalTool == nil {
		t.Fatalf("Run activities = %+v, want terminal-ref tool activity", activities)
	}
	if !strings.Contains(terminalTool.Detail, "terminal output: terminal ok") {
		t.Fatalf("terminal-ref tool detail = %q, want terminal output summary", terminalTool.Detail)
	}
	if !strings.Contains(terminalTool.ArtifactPreview, "terminal ok") {
		t.Fatalf("terminal-ref tool preview = %q, want terminal output", terminalTool.ArtifactPreview)
	}
}

func TestSessionManagerUnreleasedACPTerminalHoldsWorkspaceUntilSessionClose(t *testing.T) {
	if os.Getenv("HECATE_FAKE_ACP_AGENT") == "1" {
		return
	}
	if runtime.GOOS == "windows" {
		t.Skip("unix shell cleanup semantics")
	}
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()

	manager := NewSessionManager()
	workspaceCoordinator := workspacecoord.NewRegistry()
	manager.SetWorkspaceCoordinator(workspaceCoordinator)
	manager.SetTerminalSupportEnabled(true)
	manager.SetApprovalCoordinator(NewApprovalCoordinator(CoordinatorOptions{Mode: ModeAuto}))
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })
	var activityCapture acpSessionActivityCapture

	const sessionID = "chat_terminal_unreleased"
	result, err := manager.Run(context.Background(), RunRequest{
		SessionID:      sessionID,
		AdapterID:      "codex",
		Workspace:      workspace,
		Prompt:         PromptInput{Text: "terminal command no release"},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
		OnActivity:     activityCapture.record,
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if !strings.Contains(result.Output, "terminal output: terminal retained") {
		t.Fatalf("Run output = %q, want retained terminal output", result.Output)
	}
	activities := activityCapture.snapshot()
	var terminalTool *Activity
	for i := range activities {
		if activities[i].ID == "tool:terminal_ref_unreleased" {
			terminalTool = &activities[i]
			break
		}
	}
	if terminalTool == nil {
		t.Fatalf("Run activities = %+v, want terminal-ref tool activity", activities)
	}
	if !strings.Contains(terminalTool.ArtifactPreview, "terminal retained") {
		t.Fatalf("terminal-ref tool preview = %q, want retained terminal output", terminalTool.ArtifactPreview)
	}
	if closure, closeErr := workspaceCoordinator.TryClose(t.Context(), workspace); closeErr == nil {
		closure.Release()
		t.Fatal("workspace closure succeeded after the ACP turn ended with a live terminal; want active-writer conflict")
	} else if !errors.Is(closeErr, workspacecoord.ErrBusy) {
		t.Fatalf("workspace closure error = %v, want workspacecoord.ErrBusy", closeErr)
	}

	closeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := manager.CloseSession(closeCtx, sessionID); err != nil {
		t.Fatalf("CloseSession: %v", err)
	}
	waitForFileContent(t, filepath.Join(workspace, "terminal-closed.txt"), "closed")
	closure, err := workspaceCoordinator.TryClose(t.Context(), workspace)
	if err != nil {
		t.Fatalf("workspace closure after terminal drain: %v", err)
	}
	closure.Release()
}

type acpSessionActivityCapture struct {
	mu         sync.Mutex
	activities []Activity
}

func (c *acpSessionActivityCapture) record(activity Activity) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.activities = append(c.activities, activity)
}

func (c *acpSessionActivityCapture) snapshot() []Activity {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]Activity, len(c.activities))
	copy(out, c.activities)
	return out
}

func firstTerminalActivityID(activities []Activity) string {
	for _, activity := range activities {
		if strings.HasPrefix(activity.ID, "terminal:") {
			return strings.TrimPrefix(activity.ID, "terminal:")
		}
	}
	return ""
}

func waitForFileContent(t *testing.T, path, want string) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	var last string
	for time.Now().Before(deadline) {
		raw, err := os.ReadFile(path)
		if err == nil {
			last = string(raw)
			if strings.Contains(last, want) {
				return
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("%s content = %q, want %q before deadline", path, last, want)
}

func TestSessionManagerPreservesACPStopReason(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()

	manager := NewSessionManager()
	result, err := manager.Run(context.Background(), RunRequest{
		SessionID:      "chat_stop_reason",
		AdapterID:      "codex",
		Workspace:      workspace,
		Prompt:         PromptInput{Text: "max_tokens"},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if result.StopReason != string(acp.StopReasonMaxTokens) {
		t.Fatalf("StopReason = %q, want max_tokens", result.StopReason)
	}
	if !strings.Contains(result.Output, "partial due to token limit") {
		t.Fatalf("output = %q, want partial token-limit output", result.Output)
	}
}

func TestACPSessionConfigOptionsSnapshotPreservesNilAndEmpty(t *testing.T) {
	session := &acpSession{}
	if got := session.configOptionsSnapshot(); got != nil {
		t.Fatalf("initial snapshot = %#v, want nil", got)
	}

	session.setConfigOptions([]agentcontrols.ConfigOption{})
	if got := session.configOptionsSnapshot(); got == nil {
		t.Fatal("empty snapshot = nil, want non-nil empty slice")
	} else if len(got) != 0 {
		t.Fatalf("empty snapshot length = %d, want 0", len(got))
	}

	session.setConfigOptions([]agentcontrols.ConfigOption{{ID: "model", CurrentValue: "fast"}})
	got := session.configOptionsSnapshot()
	if len(got) != 1 || got[0].CurrentValue != "fast" {
		t.Fatalf("snapshot = %#v, want copied option", got)
	}
	got[0].CurrentValue = "mutated"
	got = session.configOptionsSnapshot()
	if len(got) != 1 || got[0].CurrentValue != "fast" {
		t.Fatalf("snapshot after caller mutation = %#v, want stored option unchanged", got)
	}

	input := []agentcontrols.ConfigOption{
		{
			ID:   "reasoning",
			Type: agentcontrols.ConfigOptionTypeSelect,
			Options: []agentcontrols.ConfigSelectOption{
				{Value: "medium", Name: "Medium"},
				{Value: "high", Name: "High"},
			},
		},
	}
	session.setConfigOptions(input)
	input[0].Options[0].Name = "Mutated input"
	got = session.configOptionsSnapshot()
	if got[0].Options[0].Name != "Medium" {
		t.Fatalf("snapshot after input mutation = %#v, want nested options copied", got)
	}
	got[0].Options[1].Name = "Mutated snapshot"
	got = session.configOptionsSnapshot()
	if got[0].Options[1].Name != "High" {
		t.Fatalf("snapshot after nested caller mutation = %#v, want stored nested option unchanged", got)
	}

	session.setConfigOptions(nil)
	if got := session.configOptionsSnapshot(); got != nil {
		t.Fatalf("nil snapshot = %#v, want nil", got)
	}
}

func TestACPChatClientCapturesAvailableCommandsWithoutActiveTurn(t *testing.T) {
	var got []agentcontrols.Command
	client := &acpChatClient{
		onAvailableCommands: func(commands []agentcontrols.Command) {
			got = commands
		},
	}

	err := client.SessionUpdate(context.Background(), acp.SessionNotification{
		SessionId: acp.SessionId("native_session"),
		Update: acp.SessionUpdate{
			AvailableCommandsUpdate: &acp.SessionAvailableCommandsUpdate{
				SessionUpdate: "available_commands_update",
				AvailableCommands: []acp.AvailableCommand{
					{
						Name:        "web",
						Description: "Search the web",
						Input: &acp.AvailableCommandInput{
							Unstructured: &acp.UnstructuredCommandInput{Hint: "query"},
						},
					},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("SessionUpdate: %v", err)
	}
	if len(got) != 1 || got[0].Name != "web" || got[0].Description != "Search the web" || got[0].InputHint != "query" {
		t.Fatalf("available commands = %#v, want web command", got)
	}
}

func TestACPChatClientPreservesExplicitEmptyAvailableCommandsUpdate(t *testing.T) {
	var got []agentcontrols.Command
	client := &acpChatClient{
		onAvailableCommands: func(commands []agentcontrols.Command) {
			got = commands
		},
	}

	err := client.SessionUpdate(context.Background(), acp.SessionNotification{
		SessionId: acp.SessionId("native_session"),
		Update: acp.SessionUpdate{
			AvailableCommandsUpdate: &acp.SessionAvailableCommandsUpdate{
				SessionUpdate:     "available_commands_update",
				AvailableCommands: []acp.AvailableCommand{},
			},
		},
	})
	if err != nil {
		t.Fatalf("SessionUpdate: %v", err)
	}
	if got == nil || len(got) != 0 {
		t.Fatalf("available commands = %#v, want explicit empty snapshot", got)
	}
}

func TestACPChatClientCapturesConfigOptionsWithoutActiveTurn(t *testing.T) {
	var got []agentcontrols.ConfigOption
	client := &acpChatClient{
		onConfigOptions: func(options []agentcontrols.ConfigOption) {
			got = options
		},
	}
	category := acp.SessionConfigOptionCategoryModel
	values := acp.SessionConfigSelectOptionsUngrouped{
		{Value: acp.SessionConfigValueId("model-a"), Name: "Model A"},
		{Value: acp.SessionConfigValueId("model-b"), Name: "Model B"},
	}

	err := client.SessionUpdate(context.Background(), acp.SessionNotification{
		SessionId: acp.SessionId("native_session"),
		Update: acp.SessionUpdate{
			ConfigOptionUpdate: &acp.SessionConfigOptionUpdate{
				SessionUpdate: "config_option_update",
				ConfigOptions: []acp.SessionConfigOption{{
					Select: &acp.SessionConfigOptionSelect{
						Id:           acp.SessionConfigId("model"),
						Name:         "Model",
						Category:     &category,
						CurrentValue: acp.SessionConfigValueId("model-b"),
						Options:      acp.SessionConfigSelectOptions{Ungrouped: &values},
					},
				}},
			},
		},
	})
	if err != nil {
		t.Fatalf("SessionUpdate: %v", err)
	}
	if len(got) != 1 ||
		got[0].ID != "model" ||
		got[0].Category != "model" ||
		got[0].CurrentValue != "model-b" ||
		got[0].Options[1].Value != "model-b" {
		t.Fatalf("config options = %#v, want model-b option update", got)
	}
}

func TestACPChatClientCancelsUnsupportedElicitation(t *testing.T) {
	client := &acpChatClient{}
	resp, err := client.CreateElicitation(context.Background(), acp.CreateElicitationRequest{Url: &acp.CreateElicitationUrl{ElicitationId: "oauth-1", Url: "https://example.com/oauth", Mode: "url"}})
	if err != nil {
		t.Fatalf("CreateElicitation: %v", err)
	}
	if resp.Cancel == nil || resp.Cancel.Action != "cancel" {
		t.Fatalf("elicitation response = %#v, want cancel action", resp)
	}
}

func TestACPChatClientIgnoresElicitationComplete(t *testing.T) {
	client := &acpChatClient{}
	err := client.CompleteElicitation(context.Background(), acp.CompleteElicitationNotification{
		ElicitationId: acp.ElicitationId("oauth-1"),
	})
	if err != nil {
		t.Fatalf("CompleteElicitation: %v", err)
	}
}

func TestACPSessionConfigOptionUpdatePreservesManagedLaunchOptions(t *testing.T) {
	session := &acpSession{
		managedConfig: map[string]struct{}{"sandbox": {}},
		configOptions: []agentcontrols.ConfigOption{
			{
				ID:           "mode",
				Type:         agentcontrols.ConfigOptionTypeSelect,
				CurrentValue: "ask",
			},
			{
				ID:           "sandbox",
				Source:       agentcontrols.ConfigOptionSourceLaunch,
				Type:         agentcontrols.ConfigOptionTypeSelect,
				CurrentValue: "read-only",
			},
		},
	}

	session.applyConfigOptionsUpdate([]agentcontrols.ConfigOption{{
		ID:           "mode",
		Type:         agentcontrols.ConfigOptionTypeSelect,
		CurrentValue: "auto",
	}})

	got := session.configOptionsSnapshot()
	if mode := findConfigOption(got, "mode"); mode == nil || mode.CurrentValue != "auto" {
		t.Fatalf("config options = %#v, want updated mode", got)
	}
	if sandbox := findConfigOption(got, "sandbox"); sandbox == nil ||
		sandbox.Source != agentcontrols.ConfigOptionSourceLaunch ||
		sandbox.CurrentValue != "read-only" {
		t.Fatalf("config options = %#v, want preserved managed sandbox", got)
	}
}

func TestSessionManagerPrepareWaitsForInitialAvailableCommands(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_COMMANDS_DELAY", "50ms")
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	result, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID: "chat_commands",
		AdapterID: "codex",
		Workspace: t.TempDir(),
	})
	if err != nil {
		t.Fatalf("PrepareSession: %v", err)
	}
	if !result.AvailableCommandsKnown {
		t.Fatal("AvailableCommandsKnown = false, want true")
	}
	if got := result.AvailableCommands; len(got) != 2 || got[0].Name != "web" || got[1].Name != "plan" {
		t.Fatalf("available commands = %#v, want web and plan", got)
	}
}

func TestSessionManagerPublishesCommandSnapshotRetainedBeforeInstall(t *testing.T) {
	manager := NewSessionManager()
	updates := make(chan AvailableCommandsUpdate, 1)
	manager.SetAvailableCommandsUpdateHook(func(update AvailableCommandsUpdate) {
		updates <- update
	})
	session := testCommandCatalogSession("chat_retained_commands", "claude_code")

	// ACP can notify during session/new, before the manager has a current peer
	// to associate with the durable chat session. Retain it without publishing.
	session.setAvailableCommands([]agentcontrols.Command{{Name: "goal"}})
	assertNoAvailableCommandsUpdate(t, updates)

	manager.mu.Lock()
	manager.sessions[session.sessionID] = session
	manager.mu.Unlock()
	manager.activateSessionAvailableCommands(session)

	update := waitForAvailableCommandsUpdate(t, updates)
	if update.SessionID != session.sessionID || update.AdapterID != "claude_code" || len(update.Commands) != 1 || update.Commands[0].Name != "goal" {
		t.Fatalf("retained update = %#v, want published goal catalog", update)
	}
}

func TestSessionManagerReplaysCatalogWhenHookIsInstalledLate(t *testing.T) {
	manager := NewSessionManager()
	session := testCommandCatalogSession("chat_late_catalog_hook", "claude_code")
	manager.mu.Lock()
	manager.sessions[session.sessionID] = session
	manager.mu.Unlock()
	manager.activateSessionAvailableCommands(session)
	session.setAvailableCommands([]agentcontrols.Command{{Name: "goal"}})

	updates := make(chan AvailableCommandsUpdate, 1)
	manager.SetAvailableCommandsUpdateHook(func(update AvailableCommandsUpdate) {
		updates <- update
	})
	update := waitForAvailableCommandsUpdate(t, updates)
	if update.SessionID != session.sessionID || len(update.Commands) != 1 || update.Commands[0].Name != "goal" {
		t.Fatalf("replayed update = %#v, want goal catalog", update)
	}
}

func TestSessionManagerDropsStaleRetainedCatalogDuringActivation(t *testing.T) {
	manager := NewSessionManager()
	updates := make(chan AvailableCommandsUpdate, 2)
	manager.SetAvailableCommandsUpdateHook(func(update AvailableCommandsUpdate) {
		updates <- update
	})
	session := testCommandCatalogSession("chat_activation_catalog", "claude_code")

	// The first snapshot arrives during session/new and is retained before the
	// manager can identify the peer.
	session.setAvailableCommands([]agentcontrols.Command{{Name: "retained"}})

	// Block activation in SessionManager after it has retained that first
	// snapshot. A second ACP notification can then update the session before
	// either callback is allowed to persist.
	manager.mu.Lock()
	manager.sessions[session.sessionID] = session
	activated := make(chan struct{})
	go func() {
		manager.activateSessionAvailableCommands(session)
		close(activated)
	}()
	waitForCommandCatalogPublishing(t, session)

	updated := make(chan struct{})
	go func() {
		session.setAvailableCommands([]agentcontrols.Command{{Name: "current"}})
		close(updated)
	}()
	waitForCommandCatalog(t, session, "current")
	manager.mu.Unlock()

	select {
	case <-activated:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for retained catalog activation")
	}
	select {
	case <-updated:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for current catalog update")
	}

	update := waitForAvailableCommandsUpdate(t, updates)
	if len(update.Commands) != 1 || update.Commands[0].Name != "current" {
		t.Fatalf("published update = %#v, want only current catalog", update)
	}
	assertNoAvailableCommandsUpdate(t, updates)
}

func TestSessionManagerRejectsCommandsFromReplacedOrClosedPeer(t *testing.T) {
	manager := NewSessionManager()
	updates := make(chan AvailableCommandsUpdate, 4)
	manager.SetAvailableCommandsUpdateHook(func(update AvailableCommandsUpdate) {
		updates <- update
	})
	old := testCommandCatalogSession("chat_replaced_commands", "claude_code")
	current := testCommandCatalogSession("chat_replaced_commands", "claude_code")

	manager.mu.Lock()
	manager.sessions[old.sessionID] = old
	manager.mu.Unlock()
	manager.activateSessionAvailableCommands(old)

	manager.mu.Lock()
	manager.sessions[old.sessionID] = current
	manager.mu.Unlock()
	manager.activateSessionAvailableCommands(current)

	old.setAvailableCommands([]agentcontrols.Command{{Name: "stale"}})
	assertNoAvailableCommandsUpdate(t, updates)

	current.setAvailableCommands([]agentcontrols.Command{{Name: "goal"}})
	update := waitForAvailableCommandsUpdate(t, updates)
	if len(update.Commands) != 1 || update.Commands[0].Name != "goal" {
		t.Fatalf("current update = %#v, want goal catalog", update)
	}

	manager.mu.Lock()
	delete(manager.sessions, current.sessionID)
	manager.mu.Unlock()
	current.setAvailableCommands([]agentcontrols.Command{{Name: "after-close"}})
	assertNoAvailableCommandsUpdate(t, updates)
}

func TestSessionManagerSerializesCommandPublicationWithReplacement(t *testing.T) {
	manager := NewSessionManager()
	publishStarted := make(chan struct{})
	releasePublish := make(chan struct{})
	manager.SetAvailableCommandsUpdateHook(func(AvailableCommandsUpdate) {
		close(publishStarted)
		<-releasePublish
	})
	old := testCommandCatalogSession("chat_serialized_commands", "claude_code")
	current := testCommandCatalogSession("chat_serialized_commands", "claude_code")
	manager.mu.Lock()
	manager.sessions[old.sessionID] = old
	manager.mu.Unlock()
	manager.activateSessionAvailableCommands(old)

	published := make(chan struct{})
	go func() {
		old.setAvailableCommands([]agentcontrols.Command{{Name: "goal"}})
		close(published)
	}()
	select {
	case <-publishStarted:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for command publication")
	}

	replaced := make(chan struct{})
	go func() {
		manager.mu.Lock()
		manager.sessions[old.sessionID] = current
		manager.mu.Unlock()
		close(replaced)
	}()
	select {
	case <-replaced:
		t.Fatal("replacement completed while the old peer publication was active")
	case <-time.After(25 * time.Millisecond):
	}

	close(releasePublish)
	select {
	case <-published:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for command publication to finish")
	}
	select {
	case <-replaced:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for replacement")
	}
}

func testCommandCatalogSession(sessionID, adapterID string) *acpSession {
	return &acpSession{
		sessionID:     sessionID,
		adapter:       Adapter{ID: adapterID},
		commandUpdate: make(chan struct{}),
	}
}

func waitForCommandCatalogPublishing(t testing.TB, session *acpSession) {
	t.Helper()
	deadline := time.After(time.Second)
	for {
		session.commandMu.Lock()
		publishing := session.availableCommandsPublishing
		session.commandMu.Unlock()
		if publishing {
			return
		}
		select {
		case <-deadline:
			t.Fatal("timed out waiting for command catalog publication activation")
		default:
			time.Sleep(time.Millisecond)
		}
	}
}

func waitForCommandCatalog(t testing.TB, session *acpSession, wantName string) {
	t.Helper()
	deadline := time.After(time.Second)
	for {
		commands, known := session.availableCommandsSnapshot()
		if known && len(commands) == 1 && commands[0].Name == wantName {
			return
		}
		select {
		case <-deadline:
			t.Fatalf("timed out waiting for command catalog %q; got %#v (known=%t)", wantName, commands, known)
		default:
			time.Sleep(time.Millisecond)
		}
	}
}

func waitForAvailableCommandsUpdate(t testing.TB, updates <-chan AvailableCommandsUpdate) AvailableCommandsUpdate {
	t.Helper()
	select {
	case update := <-updates:
		return update
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for available-commands update")
		return AvailableCommandsUpdate{}
	}
}

func assertNoAvailableCommandsUpdate(t testing.TB, updates <-chan AvailableCommandsUpdate) {
	t.Helper()
	select {
	case update := <-updates:
		t.Fatalf("unexpected available-commands update: %#v", update)
	case <-time.After(25 * time.Millisecond):
	}
}

func TestSessionManagerUsesACPModelStateForBuiltInACPAdapters(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_MODELS", "1")

	tests := []struct {
		adapterID string
		command   string
	}{
		{adapterID: "codex", command: "codex-acp-adapter"},
		{adapterID: "claude_code", command: "claude-code-acp-adapter"},
		{adapterID: "grok_build", command: "grok"},
	}

	for _, tt := range tests {
		t.Run(tt.adapterID, func(t *testing.T) {
			installFakeACPExecutable(t, tt.command)
			manager := NewSessionManager()

			prepared, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
				SessionID: "chat_" + tt.adapterID + "_model",
				AdapterID: tt.adapterID,
				Workspace: t.TempDir(),
			})
			if err != nil {
				t.Fatalf("PrepareSession: %v", err)
			}
			if prepared.NativeSessionID == "" {
				t.Fatal("native session id is empty")
			}
			model := findConfigOption(prepared.ConfigOptions, "model")
			if model == nil {
				t.Fatalf("config options = %#v, want ACP model option", prepared.ConfigOptions)
			}
			if model.Source != agentcontrols.ConfigOptionSourceACPModel || model.CurrentValue != "model-a" {
				t.Fatalf("model option = %#v, want ACP model-a", *model)
			}
		})
	}
}

func TestSessionManagerPrepareDeletesCreatedACPSessionWhenSelectedModelFails(t *testing.T) {
	deleteFile := filepath.Join(t.TempDir(), "delete.txt")
	t.Setenv("HECATE_FAKE_ACP_MODELS", "1")
	t.Setenv("HECATE_FAKE_ACP_SET_MODEL_ERROR", "adapter rejected model switch")
	t.Setenv("HECATE_FAKE_ACP_DELETE_FILE", deleteFile)
	installFakeACPExecutable(t, "grok")

	manager := NewSessionManager()
	_, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID: "chat_prepare_model_error",
		AdapterID: "grok_build",
		Workspace: t.TempDir(),
		ConfigOptions: []agentcontrols.ConfigOption{{
			ID:           "model",
			CurrentValue: "model-b",
		}},
	})
	if err == nil {
		t.Fatal("PrepareSession succeeded, want selected model error")
	}
	errText := err.Error()
	if !strings.Contains(errText, `select ACP model for "grok_build":`) || !strings.Contains(errText, "adapter rejected model switch") {
		t.Fatalf("error = %q, want wrapped ACP model selection context", errText)
	}
	got, err := os.ReadFile(deleteFile)
	if err != nil {
		t.Fatalf("read delete file: %v", err)
	}
	if strings.TrimSpace(string(got)) == "" {
		t.Fatalf("deleted native session id is empty")
	}
}

func TestSessionManagerPrepareClosesCreatedACPSessionWhenSelectedModelFailsAndDeleteUnsupported(t *testing.T) {
	closeFile := filepath.Join(t.TempDir(), "close.txt")
	t.Setenv("HECATE_FAKE_ACP_MODELS", "1")
	t.Setenv("HECATE_FAKE_ACP_SET_MODEL_ERROR", "adapter rejected model switch")
	t.Setenv("HECATE_FAKE_ACP_DELETE_UNSUPPORTED", "1")
	t.Setenv("HECATE_FAKE_ACP_CLOSE_FILE", closeFile)
	installFakeACPExecutable(t, "grok")

	manager := NewSessionManager()
	_, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID: "chat_prepare_model_error_close_fallback",
		AdapterID: "grok_build",
		Workspace: t.TempDir(),
		ConfigOptions: []agentcontrols.ConfigOption{{
			ID:           "model",
			CurrentValue: "model-b",
		}},
	})
	if err == nil {
		t.Fatal("PrepareSession succeeded, want selected model error")
	}
	got, err := os.ReadFile(closeFile)
	if err != nil {
		t.Fatalf("read close file: %v", err)
	}
	if strings.TrimSpace(string(got)) == "" {
		t.Fatalf("fallback closed native session id is empty")
	}
}

func TestSessionManagerChangesACPModelWithoutRestartingSession(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_MODELS", "1")
	installFakeACPExecutable(t, "grok")
	workspace := t.TempDir()
	manager := NewSessionManager()

	prepared, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID: "chat_grok_model",
		AdapterID: "grok_build",
		Workspace: workspace,
	})
	if err != nil {
		t.Fatalf("PrepareSession: %v", err)
	}

	updated, err := manager.SetSessionConfigOption(context.Background(), SetSessionConfigOptionRequest{
		SessionID: "chat_grok_model",
		ConfigID:  "model",
		Value:     "model-b",
	})
	if err != nil {
		t.Fatalf("SetSessionConfigOption(model): %v", err)
	}
	model := findConfigOption(updated.ConfigOptions, "model")
	if model == nil || model.CurrentValue != "model-b" || model.Source != agentcontrols.ConfigOptionSourceACPModel {
		t.Fatalf("updated options = %#v, want ACP model-b", updated.ConfigOptions)
	}

	run, err := manager.Run(context.Background(), RunRequest{
		SessionID:      "chat_grok_model",
		AdapterID:      "grok_build",
		Workspace:      workspace,
		Prompt:         PromptInput{Text: "after model switch"},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
		ConfigOptions:  updated.ConfigOptions,
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if run.NativeSessionID != prepared.NativeSessionID {
		t.Fatalf("native session id = %q, want unchanged %q", run.NativeSessionID, prepared.NativeSessionID)
	}
}

func TestSessionManagerWrapsACPModelSetErrors(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_MODELS", "1")
	t.Setenv("HECATE_FAKE_ACP_SET_MODEL_ERROR", "adapter rejected model switch")
	installFakeACPExecutable(t, "grok")
	manager := NewSessionManager()

	_, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID: "chat_grok_model_error",
		AdapterID: "grok_build",
		Workspace: t.TempDir(),
	})
	if err != nil {
		t.Fatalf("PrepareSession: %v", err)
	}

	_, err = manager.SetSessionConfigOption(context.Background(), SetSessionConfigOptionRequest{
		SessionID: "chat_grok_model_error",
		ConfigID:  "model",
		Value:     "model-b",
	})
	if err == nil {
		t.Fatal("SetSessionConfigOption(model) succeeded, want wrapped ACP model error")
	}
	errText := err.Error()
	if !strings.Contains(errText, `select ACP model for "grok_build":`) || !strings.Contains(errText, "adapter rejected model switch") {
		t.Fatalf("error = %q, want wrapped ACP model selection context", errText)
	}
}

func TestSessionManagerPreservesACPModelWhenAdapterConfigOptionsChange(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_MODELS", "1")
	t.Setenv("HECATE_FAKE_ACP_CONFIG_OPTIONS", "1")
	installFakeACPExecutable(t, "grok")

	manager := NewSessionManager()
	prepared, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID: "chat_grok_config",
		AdapterID: "grok_build",
		Workspace: t.TempDir(),
	})
	if err != nil {
		t.Fatalf("PrepareSession: %v", err)
	}
	if model := findConfigOption(prepared.ConfigOptions, "model"); model == nil || model.Source != agentcontrols.ConfigOptionSourceACPModel {
		t.Fatalf("prepared config options = %#v, want ACP model option", prepared.ConfigOptions)
	}
	if mode := findConfigOption(prepared.ConfigOptions, "mode"); mode == nil || mode.CurrentValue != "ask" {
		t.Fatalf("prepared config options = %#v, want mode=ask", prepared.ConfigOptions)
	}

	updated, err := manager.SetSessionConfigOption(context.Background(), SetSessionConfigOptionRequest{
		SessionID: "chat_grok_config",
		ConfigID:  "mode",
		Value:     "auto",
	})
	if err != nil {
		t.Fatalf("SetSessionConfigOption(mode): %v", err)
	}
	if model := findConfigOption(updated.ConfigOptions, "model"); model == nil || model.Source != agentcontrols.ConfigOptionSourceACPModel || model.CurrentValue != "model-a" {
		t.Fatalf("updated config options = %#v, want preserved ACP model option", updated.ConfigOptions)
	}
	if mode := findConfigOption(updated.ConfigOptions, "mode"); mode == nil || mode.CurrentValue != "auto" {
		t.Fatalf("updated config options = %#v, want mode=auto", updated.ConfigOptions)
	}
}

func TestSessionManagerAppliesSelectedACPModelDuringPrepare(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_MODELS", "1")
	installFakeACPExecutable(t, "grok")

	manager := NewSessionManager()
	prepared, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID: "chat_grok_preselected_model",
		AdapterID: "grok_build",
		Workspace: t.TempDir(),
		ConfigOptions: []agentcontrols.ConfigOption{{
			ID:           "model",
			CurrentValue: "model-b",
		}},
	})
	if err != nil {
		t.Fatalf("PrepareSession: %v", err)
	}
	model := findConfigOption(prepared.ConfigOptions, "model")
	if model == nil || model.CurrentValue != "model-b" || model.Source != agentcontrols.ConfigOptionSourceACPModel {
		t.Fatalf("config options = %#v, want preselected ACP model-b", prepared.ConfigOptions)
	}
}

func TestSessionManagerAppliesSelectedACPConfigOptionDuringPrepare(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_CONFIG_OPTIONS", "1")
	installFakeACPExecutable(t, "grok")

	manager := NewSessionManager()
	prepared, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID: "chat_grok_preselected_mode",
		AdapterID: "grok_build",
		Workspace: t.TempDir(),
		ConfigOptions: []agentcontrols.ConfigOption{{
			ID:           "mode",
			CurrentValue: "auto",
		}},
	})
	if err != nil {
		t.Fatalf("PrepareSession: %v", err)
	}
	mode := findConfigOption(prepared.ConfigOptions, "mode")
	if mode == nil || mode.CurrentValue != "auto" {
		t.Fatalf("config options = %#v, want preselected mode=auto", prepared.ConfigOptions)
	}
}

func TestSessionManagerAppliesSelectedACPConfigOptionDuringLoad(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_CONFIG_OPTIONS", "1")
	installFakeACPExecutable(t, "grok")

	manager := NewSessionManager()
	run, err := manager.Run(context.Background(), RunRequest{
		SessionID:               "chat_grok_load_mode",
		AdapterID:               "grok_build",
		Workspace:               t.TempDir(),
		PreviousNativeSessionID: "fake_session_existing",
		Prompt:                  PromptInput{Text: "restored mode"},
		Timeout:                 5 * time.Second,
		MaxOutputBytes:          64 * 1024,
		ConfigOptions: []agentcontrols.ConfigOption{{
			ID:           "mode",
			CurrentValue: "auto",
		}},
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if !run.SessionStarted || !run.SessionResumed {
		t.Fatalf("session flags = started:%v resumed:%v, want loaded previous session", run.SessionStarted, run.SessionResumed)
	}
	mode := findConfigOption(run.ConfigOptions, "mode")
	if mode == nil || mode.CurrentValue != "auto" {
		t.Fatalf("config options = %#v, want restored mode=auto", run.ConfigOptions)
	}
}

func TestLogoutCallsACPLogout(t *testing.T) {
	logoutFile := filepath.Join(t.TempDir(), "logout.called")
	t.Setenv("HECATE_FAKE_ACP_LOGOUT_FILE", logoutFile)
	t.Setenv("HECATE_FAKE_ACP_SUPPORTS_LOGOUT", "1")
	installFakeACPExecutable(t, "codex-acp-adapter")

	result, err := Logout(context.Background(), "codex")
	if err != nil {
		t.Fatalf("Logout: %v", err)
	}
	if result.AdapterID != "codex" || result.Status != LogoutStatusLoggedOut || result.Path == "" {
		t.Fatalf("logout result = %#v, want codex logged_out with path", result)
	}
	if _, err := os.Stat(logoutFile); err != nil {
		t.Fatalf("logout marker missing: %v", err)
	}
}

func TestLogoutSupportsFilesystemCallbacks(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_AUTH_FS", "1")
	t.Setenv("HECATE_FAKE_ACP_SUPPORTS_LOGOUT", "1")
	installFakeACPExecutable(t, "codex-acp-adapter")

	if _, err := Logout(context.Background(), "codex"); err != nil {
		t.Fatalf("Logout with filesystem callbacks: %v", err)
	}
}

func TestLogoutReturnsACPLogoutError(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_LOGOUT_ERROR", "logout refused")
	t.Setenv("HECATE_FAKE_ACP_SUPPORTS_LOGOUT", "1")
	installFakeACPExecutable(t, "codex-acp-adapter")

	_, err := Logout(context.Background(), "codex")
	if err == nil {
		t.Fatal("Logout error = nil, want ACP logout failure")
	}
	if got := err.Error(); !strings.Contains(got, `logout ACP adapter "codex"`) || !strings.Contains(got, "logout refused") {
		t.Fatalf("Logout error = %q, want adapter logout failure with diagnostic", got)
	}
}

func TestLogoutRequiresAdvertisedCapability(t *testing.T) {
	logoutFile := filepath.Join(t.TempDir(), "logout.called")
	t.Setenv("HECATE_FAKE_ACP_LOGOUT_FILE", logoutFile)
	installFakeACPExecutable(t, "codex-acp-adapter")

	_, err := Logout(context.Background(), "codex")
	if err == nil {
		t.Fatal("Logout error = nil, want unsupported capability error")
	}
	if got := err.Error(); !strings.Contains(got, `adapter "codex" does not advertise ACP logout`) {
		t.Fatalf("Logout error = %q, want advertised logout diagnostic", got)
	}
	if _, err := os.Stat(logoutFile); !os.IsNotExist(err) {
		t.Fatalf("logout marker exists after unsupported logout: %v", err)
	}
}

func TestAuthenticateCallsACPAuthenticate(t *testing.T) {
	authFile := filepath.Join(t.TempDir(), "authenticate.called")
	t.Setenv("HECATE_FAKE_ACP_AUTHENTICATE_FILE", authFile)
	t.Setenv("HECATE_FAKE_ACP_AUTH_AGENT_LOGIN", "1")
	installFakeACPExecutable(t, "codex-acp-adapter")

	result, err := Authenticate(context.Background(), "codex")
	if err != nil {
		t.Fatalf("Authenticate: %v", err)
	}
	if result.AdapterID != "codex" || result.Status != AuthenticateStatusAuthenticated || result.MethodID != ACPAuthMethodAgentLogin || result.Path == "" {
		t.Fatalf("authenticate result = %#v, want codex authenticated with method/path", result)
	}
	raw, err := os.ReadFile(authFile)
	if err != nil {
		t.Fatalf("authenticate marker missing: %v", err)
	}
	if got := strings.TrimSpace(string(raw)); got != ACPAuthMethodAgentLogin {
		t.Fatalf("authenticate marker = %q, want method id %q", got, ACPAuthMethodAgentLogin)
	}
}

func TestAuthenticateActionTimeoutCanExceedProbeTimeout(t *testing.T) {
	if acpAuthenticateActionTimeout <= probeTimeout {
		t.Fatalf("acpAuthenticateActionTimeout = %s, want longer than probe timeout %s", acpAuthenticateActionTimeout, probeTimeout)
	}
}

func TestAuthenticateAllowsSlowAgentLoginFlow(t *testing.T) {
	restore := overrideACPAuthTimeouts(t, 500*time.Millisecond, acpLogoutActionTimeout, acpAuthInitializeTimeout)
	defer restore()
	t.Setenv("HECATE_FAKE_ACP_AUTHENTICATE_DELAY", "75ms")
	t.Setenv("HECATE_FAKE_ACP_AUTH_AGENT_LOGIN", "1")
	installFakeACPExecutable(t, "codex-acp-adapter")

	if _, err := Authenticate(context.Background(), "codex"); err != nil {
		t.Fatalf("Authenticate with delayed login flow: %v", err)
	}
}

func TestAuthenticateActionTimeoutCancelsSlowAgentLoginFlow(t *testing.T) {
	restore := overrideACPAuthTimeouts(t, 200*time.Millisecond, acpLogoutActionTimeout, acpAuthInitializeTimeout)
	defer restore()
	t.Setenv("HECATE_FAKE_ACP_AUTHENTICATE_DELAY", "1s")
	t.Setenv("HECATE_FAKE_ACP_AUTH_AGENT_LOGIN", "1")
	installFakeACPExecutable(t, "codex-acp-adapter")

	_, err := Authenticate(context.Background(), "codex")
	if err == nil {
		t.Fatal("Authenticate error = nil, want timeout")
	}
	if got := err.Error(); !strings.Contains(got, `authenticate ACP adapter "codex"`) || !strings.Contains(got, "context deadline exceeded") {
		t.Fatalf("Authenticate error = %q, want context deadline diagnostic", got)
	}
}

func TestAuthenticateSupportsFilesystemCallbacks(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_AUTH_FS", "1")
	t.Setenv("HECATE_FAKE_ACP_AUTH_AGENT_LOGIN", "1")
	installFakeACPExecutable(t, "codex-acp-adapter")

	if _, err := Authenticate(context.Background(), "codex"); err != nil {
		t.Fatalf("Authenticate with filesystem callbacks: %v", err)
	}
}

func TestAuthenticateReturnsACPAuthenticateError(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_AUTH_AGENT_LOGIN", "1")
	t.Setenv("HECATE_FAKE_ACP_AUTHENTICATE_ERROR", "login refused")
	installFakeACPExecutable(t, "codex-acp-adapter")

	_, err := Authenticate(context.Background(), "codex")
	if err == nil {
		t.Fatal("Authenticate error = nil, want ACP authenticate failure")
	}
	if got := err.Error(); !strings.Contains(got, `authenticate ACP adapter "codex"`) || !strings.Contains(got, "login refused") {
		t.Fatalf("Authenticate error = %q, want adapter authenticate failure with diagnostic", got)
	}
}

func TestAuthenticateRequiresAdvertisedAgentLoginMethod(t *testing.T) {
	authFile := filepath.Join(t.TempDir(), "authenticate.called")
	t.Setenv("HECATE_FAKE_ACP_AUTHENTICATE_FILE", authFile)
	t.Setenv("HECATE_FAKE_ACP_AUTH_AGENT_OTHER", "1")
	t.Setenv("HECATE_FAKE_ACP_AUTH_API_KEY", "1")
	installFakeACPExecutable(t, "codex-acp-adapter")

	_, err := Authenticate(context.Background(), "codex")
	if err == nil {
		t.Fatal("Authenticate error = nil, want unsupported method error")
	}
	if got := err.Error(); !strings.Contains(got, `adapter "codex" does not advertise ACP auth method "agent-login"`) {
		t.Fatalf("Authenticate error = %q, want advertised method diagnostic", got)
	}
	if _, err := os.Stat(authFile); !os.IsNotExist(err) {
		t.Fatalf("authenticate marker exists after unsupported method: %v", err)
	}
}

func TestAuthenticateRejectsRemoteRuntimeContext(t *testing.T) {
	ctx := remoteruntime.WithIdentity(context.Background(), remoteruntime.Identity{
		ActorID:   "actor_test",
		OrgID:     "org_test",
		ProjectID: "project_test",
		RuntimeID: "runtime_test",
	})

	_, err := Authenticate(ctx, "codex")
	if err == nil {
		t.Fatal("Authenticate error = nil, want remote runtime rejection")
	}
	if got := err.Error(); !strings.Contains(got, "ACP authenticate is local-only in remote runtime mode") {
		t.Fatalf("Authenticate error = %q, want local-only diagnostic", got)
	}
}

func TestLogoutRejectsUnknownAdapter(t *testing.T) {
	_, err := Logout(context.Background(), "no_such_adapter")
	if err == nil || !strings.Contains(err.Error(), `agent adapter "no_such_adapter" not found`) {
		t.Fatalf("Logout error = %v, want unknown adapter", err)
	}
}

func overrideACPAuthTimeouts(t *testing.T, authenticate, logout, initialize time.Duration) func() {
	t.Helper()
	oldAuthenticate := acpAuthenticateActionTimeout
	oldLogout := acpLogoutActionTimeout
	oldInitialize := acpAuthInitializeTimeout
	acpAuthenticateActionTimeout = authenticate
	acpLogoutActionTimeout = logout
	acpAuthInitializeTimeout = initialize
	return func() {
		acpAuthenticateActionTimeout = oldAuthenticate
		acpLogoutActionTimeout = oldLogout
		acpAuthInitializeTimeout = oldInitialize
	}
}

func findConfigOption(options []agentcontrols.ConfigOption, id string) *agentcontrols.ConfigOption {
	for i := range options {
		if options[i].ID == id {
			return &options[i]
		}
	}
	return nil
}

func TestTrimToolSummaryPreservesUTF8(t *testing.T) {
	input := strings.Repeat("界", 121)
	got := trimToolSummary(input)
	if !utf8.ValidString(got) {
		t.Fatalf("trimmed summary is invalid UTF-8: %q", got)
	}
	if utf8.RuneCountInString(got) != 120 {
		t.Fatalf("trimmed summary rune count = %d, want 120", utf8.RuneCountInString(got))
	}
	if !strings.HasSuffix(got, "...") {
		t.Fatalf("trimmed summary = %q, want ellipsis suffix", got)
	}
}

func TestSessionManagerSerializesConcurrentSessionStart(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_NEW_SESSION_DELAY", "100ms")
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()
	manager := NewSessionManager()

	type result struct {
		run RunResult
		err error
	}
	results := make(chan result, 2)
	start := make(chan struct{})
	for _, prompt := range []string{"first concurrent turn", "second concurrent turn"} {
		prompt := prompt
		go func() {
			<-start
			run, err := manager.Run(context.Background(), RunRequest{
				SessionID:      "chat_concurrent",
				AdapterID:      "codex",
				Workspace:      workspace,
				Prompt:         PromptInput{Text: prompt},
				Timeout:        5 * time.Second,
				MaxOutputBytes: 64 * 1024,
			})
			results <- result{run: run, err: err}
		}()
	}
	close(start)

	first := <-results
	second := <-results
	if first.err != nil {
		t.Fatalf("first Run: %v", first.err)
	}
	if second.err != nil {
		t.Fatalf("second Run: %v", second.err)
	}
	if first.run.NativeSessionID == "" || second.run.NativeSessionID == "" {
		t.Fatalf("native session ids = %q / %q, want non-empty", first.run.NativeSessionID, second.run.NativeSessionID)
	}
	if first.run.NativeSessionID != second.run.NativeSessionID {
		t.Fatalf("native session ids = %q / %q, want same session", first.run.NativeSessionID, second.run.NativeSessionID)
	}
	startedCount := 0
	for _, run := range []RunResult{first.run, second.run} {
		if run.SessionStarted {
			startedCount++
		}
	}
	if startedCount != 1 {
		t.Fatalf("SessionStarted count = %d, want exactly one ACP session start", startedCount)
	}
}

func TestSessionManagerLoadsPersistedNativeSession(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()

	firstManager := NewSessionManager()
	first, err := firstManager.Run(context.Background(), RunRequest{
		SessionID:      "chat_persisted",
		AdapterID:      "codex",
		Workspace:      workspace,
		Prompt:         PromptInput{Text: "first turn"},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
	})
	if err != nil {
		t.Fatalf("first Run: %v", err)
	}
	if first.NativeSessionID == "" {
		t.Fatalf("first native session id is empty")
	}
	if err := firstManager.Shutdown(context.Background()); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}

	secondManager := NewSessionManager()
	second, err := secondManager.Run(context.Background(), RunRequest{
		SessionID:               "chat_persisted",
		AdapterID:               "codex",
		Workspace:               workspace,
		PreviousNativeSessionID: first.NativeSessionID,
		Prompt:                  PromptInput{Text: "second turn"},
		Timeout:                 5 * time.Second,
		MaxOutputBytes:          64 * 1024,
	})
	if err != nil {
		t.Fatalf("second Run: %v", err)
	}
	if second.NativeSessionID != first.NativeSessionID {
		t.Fatalf("native session id = %q, want persisted %q", second.NativeSessionID, first.NativeSessionID)
	}
	if !second.SessionStarted || !second.SessionResumed {
		t.Fatalf("session flags = started:%v resumed:%v, want both true", second.SessionStarted, second.SessionResumed)
	}
}

func TestSessionManagerPrepareSessionPassesMCPServersToNewSession(t *testing.T) {
	mcpServers := fakeMCPServerConfigs()
	expectFakeACPMCPServers(t, "new", mcpServers)
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	_, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID:  "chat_mcp_new",
		AdapterID:  "codex",
		Workspace:  t.TempDir(),
		MCPServers: mcpServers,
	})
	if err != nil {
		t.Fatalf("PrepareSession: %v", err)
	}
}

func TestSessionManagerPrepareSessionResolvesMCPSecretsBeforeACP(t *testing.T) {
	cipher := newAgentAdapterTestCipher(t)
	token, err := cipher.Encrypt("secret-token")
	if err != nil {
		t.Fatalf("Encrypt: %v", err)
	}
	t.Setenv("MCP_HEADER", "header-token")
	requestMCPServers := []types.MCPServerConfig{{
		Name:    "secure",
		Command: "node",
		Env:     map[string]string{"TOKEN": types.MCPEnvEncPrefix + token},
		Headers: map[string]string{"Authorization": "$MCP_HEADER"},
	}}
	expectFakeACPMCPServers(t, "new", []types.MCPServerConfig{{
		Name:    "secure",
		Command: "node",
		Env:     map[string]string{"TOKEN": "secret-token"},
		Headers: map[string]string{"Authorization": "header-token"},
	}})
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	manager.SetSecretCipher(cipher)
	_, err = manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID:  "chat_mcp_secret",
		AdapterID:  "codex",
		Workspace:  t.TempDir(),
		MCPServers: requestMCPServers,
	})
	if err != nil {
		t.Fatalf("PrepareSession: %v", err)
	}
	if strings.HasPrefix(requestMCPServers[0].Env["TOKEN"], types.MCPEnvEncPrefix) == false || requestMCPServers[0].Headers["Authorization"] != "$MCP_HEADER" {
		t.Fatalf("request MCP servers mutated: %#v", requestMCPServers)
	}
}

func TestSessionManagerLoadSessionPassesMCPServers(t *testing.T) {
	mcpServers := fakeMCPServerConfigs()
	expectFakeACPMCPServers(t, "load", mcpServers)
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	_, err := manager.PrepareSession(context.Background(), PrepareSessionRequest{
		SessionID:               "chat_mcp_load",
		AdapterID:               "codex",
		Workspace:               t.TempDir(),
		PreviousNativeSessionID: "fake_session_existing",
		MCPServers:              mcpServers,
	})
	if err != nil {
		t.Fatalf("PrepareSession: %v", err)
	}
}

func TestSessionManagerFailsClosedWhenDurableNativeSessionCannotLoad(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_LOAD_SESSION_FAIL", "1")
	installFakeACPExecutable(t, "claude-code-acp-adapter")
	workspace := t.TempDir()

	manager := NewSessionManager()
	_, err := manager.Run(context.Background(), RunRequest{
		SessionID:               "chat_stale",
		AdapterID:               "claude_code",
		Workspace:               workspace,
		PreviousNativeSessionID: "fake_session_stale",
		Prompt:                  PromptInput{Text: "fresh turn"},
		Timeout:                 5 * time.Second,
		MaxOutputBytes:          64 * 1024,
	})
	if err == nil || !strings.Contains(err.Error(), "restore ACP session fake_session_stale") {
		t.Fatalf("Run error = %v, want fail-closed restore error", err)
	}
}

func TestSessionManagerPersistsProcessScopedSessionReplacementBeforePrompt(t *testing.T) {
	const staleID = "fake_session_stale"
	persisted := filepath.Join(t.TempDir(), "persisted")
	promptSessions := filepath.Join(t.TempDir(), "prompt-sessions")
	t.Setenv("HECATE_FAKE_ACP_LOAD_SESSION_FAIL", "1")
	t.Setenv("HECATE_FAKE_ACP_REQUIRE_MARKER", persisted)
	t.Setenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE", promptSessions)
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	var replacement NativeSessionReplacement
	var activities []Activity
	run, err := manager.Run(context.Background(), RunRequest{
		SessionID:               "chat_process_scoped_stale",
		AdapterID:               "codex",
		Workspace:               t.TempDir(),
		PreviousNativeSessionID: staleID,
		Prompt:                  PromptInput{Text: "fresh turn"},
		Timeout:                 5 * time.Second,
		OnNativeSessionReplaced: func(got NativeSessionReplacement) error {
			replacement = got
			return os.WriteFile(persisted, []byte(got.NativeSessionID), 0o600)
		},
		OnActivity: func(activity Activity) { activities = append(activities, activity) },
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if replacement.PreviousNativeSessionID != staleID || replacement.NativeSessionID == "" || replacement.NativeSessionID == staleID {
		t.Fatalf("replacement = %+v", replacement)
	}
	if run.NativeSessionID != replacement.NativeSessionID || !run.SessionStarted || run.SessionResumed {
		t.Fatalf("run session = id:%q started:%v resumed:%v", run.NativeSessionID, run.SessionStarted, run.SessionResumed)
	}
	if !strings.Contains(run.SessionRecovery, "process-scoped ACP session "+staleID) || !strings.Contains(run.Output, "fresh turn") {
		t.Fatalf("run = recovery %q output %q", run.SessionRecovery, run.Output)
	}
	if len(activities) != 1 || activities[0].Type != "session_recovery" {
		t.Fatalf("activities = %+v, want one session recovery", activities)
	}
	assertPromptSessionIDs(t, promptSessions, replacement.NativeSessionID)
}

func TestSessionManagerProcessScopedReplacementKeepsFreshIDWhenShutdownWinsBeforePrompt(t *testing.T) {
	const (
		staleID   = "fake_session_stale"
		sessionID = "chat_process_scoped_shutdown_after_publish"
	)
	promptSessions := filepath.Join(t.TempDir(), "prompt-sessions")
	t.Setenv("HECATE_FAKE_ACP_LOAD_SESSION_FAIL", "1")
	t.Setenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE", promptSessions)
	t.Setenv("HECATE_FAKE_ACP_COMMANDS_DELAY", "1ms")
	t.Setenv("HECATE_FAKE_ACP_CONFIG_OPTIONS", "1")
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	// An incompatible prior session makes publication observable while session()
	// drains it, allowing shutdown to deterministically win before Run can enter
	// the newly persisted session.
	priorTurn := make(chan struct{})
	prior := &acpSession{
		adapter:    Adapter{ID: "other"},
		workspace:  t.TempDir(),
		activeDone: priorTurn,
	}
	manager.sessions[sessionID] = prior

	workspace := t.TempDir()
	var replacement NativeSessionReplacement
	type outcome struct {
		result RunResult
		err    error
	}
	done := make(chan outcome, 1)
	go func() {
		result, err := manager.Run(context.Background(), RunRequest{
			SessionID:               sessionID,
			AdapterID:               "codex",
			Workspace:               workspace,
			PreviousNativeSessionID: staleID,
			Prompt:                  PromptInput{Text: "do not disclose"},
			Timeout:                 5 * time.Second,
			OnNativeSessionReplaced: func(got NativeSessionReplacement) error {
				replacement = got
				return nil
			},
		})
		done <- outcome{result: result, err: err}
	}()

	var fresh *acpSession
	deadline := time.Now().Add(5 * time.Second)
	for fresh == nil {
		manager.mu.Lock()
		candidate := manager.sessions[sessionID]
		manager.mu.Unlock()
		if candidate != nil && candidate != prior {
			fresh = candidate
			break
		}
		if time.Now().After(deadline) {
			close(priorTurn)
			t.Fatal("timed out waiting for process-scoped replacement publication")
		}
		runtime.Gosched()
	}
	fresh.turnMu.Lock()
	shutdownErr := manager.Shutdown(context.Background())
	fresh.turnMu.Unlock()
	close(priorTurn)
	if shutdownErr != nil {
		t.Fatalf("Shutdown: %v", shutdownErr)
	}

	select {
	case got := <-done:
		if got.err == nil || !strings.Contains(got.err.Error(), "changed after process-scoped native-session replacement was persisted") {
			t.Fatalf("Run error = %v, want post-commit session change", got.err)
		}
		if replacement.NativeSessionID == "" || got.result.NativeSessionID != replacement.NativeSessionID || got.result.NativeSessionID == staleID {
			t.Fatalf("result native id = %q replacement = %+v, want committed fresh id", got.result.NativeSessionID, replacement)
		}
		assertRunResultHasSessionMetadata(t, got.result, "codex")
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not return after shutdown")
	}
	if _, err := os.Stat(promptSessions); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("prompt session capture error = %v, want no prompt dispatch", err)
	}
}

func TestSessionManagerDoesNotPromptWhenProcessScopedReplacementPersistenceFails(t *testing.T) {
	const staleID = "fake_session_stale"
	promptSessions := filepath.Join(t.TempDir(), "prompt-sessions")
	t.Setenv("HECATE_FAKE_ACP_LOAD_SESSION_FAIL", "1")
	t.Setenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE", promptSessions)
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	_, err := manager.Run(context.Background(), RunRequest{
		SessionID:               "chat_process_scoped_persist_failure",
		AdapterID:               "codex",
		Workspace:               t.TempDir(),
		PreviousNativeSessionID: staleID,
		Prompt:                  PromptInput{Text: "do not disclose"},
		Timeout:                 5 * time.Second,
		OnNativeSessionReplaced: func(NativeSessionReplacement) error {
			return errors.New("store unavailable")
		},
	})
	if err == nil || !strings.Contains(err.Error(), "persist process-scoped native-session replacement: store unavailable") {
		t.Fatalf("Run error = %v, want persistence failure", err)
	}
	if _, statErr := os.Stat(promptSessions); !errors.Is(statErr, os.ErrNotExist) {
		t.Fatalf("prompt session capture error = %v, want no prompt dispatch", statErr)
	}
}

func TestSessionManagerKeepsProcessScopedReplacementPrivateUntilPersistence(t *testing.T) {
	const (
		staleID   = "fake_session_stale"
		sessionID = "chat_process_scoped_concurrent"
	)
	promptSessions := filepath.Join(t.TempDir(), "prompt-sessions")
	t.Setenv("HECATE_FAKE_ACP_LOAD_SESSION_FAIL", "1")
	t.Setenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE", promptSessions)
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	workspace := t.TempDir()
	persisting := make(chan struct{})
	releasePersistence := make(chan struct{})
	var replacements atomic.Int32
	request := func(prompt string) RunRequest {
		return RunRequest{
			SessionID:               sessionID,
			AdapterID:               "codex",
			Workspace:               workspace,
			PreviousNativeSessionID: staleID,
			Prompt:                  PromptInput{Text: prompt},
			Timeout:                 5 * time.Second,
			OnNativeSessionReplaced: func(NativeSessionReplacement) error {
				if replacements.Add(1) == 1 {
					close(persisting)
				}
				<-releasePersistence
				return nil
			},
		}
	}
	type outcome struct {
		result RunResult
		err    error
	}
	firstDone := make(chan outcome, 1)
	go func() {
		result, err := manager.Run(context.Background(), request("first"))
		firstDone <- outcome{result: result, err: err}
	}()
	select {
	case <-persisting:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for process-scoped persistence")
	}
	manager.mu.Lock()
	publishedBeforeCommit := manager.sessions[sessionID] != nil
	startReserved := manager.starts[sessionID] != nil
	manager.mu.Unlock()
	if publishedBeforeCommit || !startReserved {
		t.Fatalf("replacement publication before commit = %v, start reserved = %v", publishedBeforeCommit, startReserved)
	}
	secondDone := make(chan outcome, 1)
	go func() {
		result, err := manager.Run(context.Background(), request("second"))
		secondDone <- outcome{result: result, err: err}
	}()
	if _, err := os.Stat(promptSessions); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("prompt capture before persistence = %v, want no prompt disclosure", err)
	}
	close(releasePersistence)
	first := <-firstDone
	second := <-secondDone
	if first.err != nil || second.err != nil {
		t.Fatalf("concurrent process-scoped Runs = %v / %v", first.err, second.err)
	}
	if replacements.Load() != 1 || first.result.NativeSessionID == "" || first.result.NativeSessionID != second.result.NativeSessionID {
		t.Fatalf("replacement count/id = %d / %q / %q", replacements.Load(), first.result.NativeSessionID, second.result.NativeSessionID)
	}
	assertPromptSessionIDs(t, promptSessions, first.result.NativeSessionID, first.result.NativeSessionID)
}

func TestSessionManagerReplacesMissingNativeSessionBeforeRetry(t *testing.T) {
	const staleID = "fake_session_stale"
	promptSessions := filepath.Join(t.TempDir(), "prompt-sessions")
	promptCapture := filepath.Join(t.TempDir(), "prompt.json")
	promptFileCapture := filepath.Join(t.TempDir(), "prompt-files.jsonl")
	persisted := filepath.Join(t.TempDir(), "persisted")
	t.Setenv("HECATE_FAKE_ACP_NATIVE_SESSION_MISSING", staleID)
	t.Setenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE", promptSessions)
	t.Setenv("HECATE_FAKE_ACP_PROMPT_CAPTURE", promptCapture)
	t.Setenv("HECATE_FAKE_ACP_PROMPT_FILE_CAPTURE", promptFileCapture)
	t.Setenv("HECATE_FAKE_ACP_REQUIRE_MARKER", persisted)
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := manager.Shutdown(ctx); err != nil {
			t.Errorf("Shutdown: %v", err)
		}
	})
	var replacement NativeSessionReplacement
	var activities []Activity
	run, err := manager.Run(context.Background(), RunRequest{
		SessionID:                     "chat_missing_native",
		AdapterID:                     "codex",
		Workspace:                     t.TempDir(),
		PreviousNativeSessionID:       staleID,
		Prompt:                        PromptInput{Text: "inspect", Files: []PromptFile{promptTestFile("notes.txt", "text/plain", []byte("private input"))}},
		Timeout:                       5 * time.Second,
		MaxOutputBytes:                64 * 1024,
		AllowNativeSessionReplacement: true,
		OnNativeSessionReplaced: func(got NativeSessionReplacement) error {
			replacement = got
			return os.WriteFile(persisted, []byte(got.NativeSessionID), 0o600)
		},
		OnActivity: func(activity Activity) { activities = append(activities, activity) },
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if replacement.PreviousNativeSessionID != staleID || replacement.NativeSessionID == "" || replacement.NativeSessionID == staleID {
		t.Fatalf("replacement = %+v", replacement)
	}
	if run.NativeSessionID != replacement.NativeSessionID || !run.SessionStarted || run.SessionResumed {
		t.Fatalf("run session = id:%q started:%v resumed:%v, replacement %+v", run.NativeSessionID, run.SessionStarted, run.SessionResumed, replacement)
	}
	if run.SessionRecovery != nativeSessionReplacementReason || !strings.Contains(run.Output, "inspect") {
		t.Fatalf("run = recovery %q output %q", run.SessionRecovery, run.Output)
	}
	var recoveryActivities int
	for _, activity := range activities {
		if activity.Type == "session_recovery" && activity.Status == "completed" {
			recoveryActivities++
		}
	}
	if recoveryActivities != 1 {
		t.Fatalf("activities = %+v, want one completed session recovery", activities)
	}
	assertPromptSessionIDs(t, promptSessions, staleID, replacement.NativeSessionID)
	raw, err := os.ReadFile(promptCapture)
	if err != nil {
		t.Fatalf("read retried prompt: %v", err)
	}
	var blocks []acp.ContentBlock
	if err := json.Unmarshal(raw, &blocks); err != nil {
		t.Fatalf("decode retried prompt: %v", err)
	}
	if len(blocks) != 2 || promptBlockKind(blocks[1]) != "resource_link" {
		t.Fatalf("retried prompt blocks = %#v, want text and restaged file", blocks)
	}
	fileCaptureRaw, err := os.ReadFile(promptFileCapture)
	if err != nil {
		t.Fatalf("read prompt file capture: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(string(fileCaptureRaw)), "\n")
	if len(lines) != 2 {
		t.Fatalf("prompt file capture lines = %d, want two attempts: %s", len(lines), fileCaptureRaw)
	}
	var attempts [2]fakePromptFileCapture
	for index := range lines {
		if err := json.Unmarshal([]byte(lines[index]), &attempts[index]); err != nil {
			t.Fatalf("decode prompt file capture %d: %v", index, err)
		}
		if len(attempts[index].URIs) != 1 || len(attempts[index].Contents) != 1 || attempts[index].Contents[0] != "private input" {
			t.Fatalf("prompt file capture %d = %+v, want one original file body", index, attempts[index])
		}
	}
	if attempts[0].URIs[0] == attempts[1].URIs[0] {
		t.Fatalf("retry reused private staging URI %q", attempts[0].URIs[0])
	}
	if !attempts[1].PreviousStageMissing {
		t.Fatalf("retry observed first private stage still present: %+v", attempts[1])
	}
}

func TestSessionManagerDoesNotReplaceMissingNativeSessionWithoutAuthority(t *testing.T) {
	const staleID = "fake_session_stale"
	promptSessions := filepath.Join(t.TempDir(), "prompt-sessions")
	t.Setenv("HECATE_FAKE_ACP_NATIVE_SESSION_MISSING", staleID)
	t.Setenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE", promptSessions)
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	_, err := manager.Run(context.Background(), RunRequest{
		SessionID:               "chat_missing_native_no_authority",
		AdapterID:               "codex",
		Workspace:               t.TempDir(),
		PreviousNativeSessionID: staleID,
		Prompt:                  PromptInput{Text: "do not retry"},
		Timeout:                 5 * time.Second,
	})
	if !isNativeSessionMissingError(err) {
		t.Fatalf("Run error = %T %v, want native-session-missing error", err, err)
	}
	assertPromptSessionIDs(t, promptSessions, staleID)
}

func TestSessionManagerFailedRetryRetainsCommittedNativeSession(t *testing.T) {
	const staleID = "fake_session_stale"
	promptSessions := filepath.Join(t.TempDir(), "prompt-sessions")
	t.Setenv("HECATE_FAKE_ACP_NATIVE_SESSION_MISSING", "*")
	t.Setenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE", promptSessions)
	installFakeACPExecutable(t, "claude-code-acp-adapter")

	manager := NewSessionManager()
	var replacement NativeSessionReplacement
	result, err := manager.Run(context.Background(), RunRequest{
		SessionID:                     "chat_missing_native_twice",
		AdapterID:                     "claude_code",
		Workspace:                     t.TempDir(),
		PreviousNativeSessionID:       staleID,
		Prompt:                        PromptInput{Text: "retry once"},
		Timeout:                       5 * time.Second,
		AllowNativeSessionReplacement: true,
		OnNativeSessionReplaced: func(got NativeSessionReplacement) error {
			replacement = got
			return nil
		},
	})
	if !isNativeSessionMissingError(err) {
		t.Fatalf("Run error = %T %v, want second classified missing-native failure", err, err)
	}
	if replacement.NativeSessionID == "" || result.NativeSessionID != replacement.NativeSessionID || result.SessionRecovery != nativeSessionReplacementReason {
		t.Fatalf("result = %+v replacement = %+v, want committed replacement metadata", result, replacement)
	}
	if display := NormalizeError("Claude Code", err); strings.Contains(display, "kept this chat unchanged") {
		t.Fatalf("normalized failed retry made stale-state claim: %q", display)
	}
	assertPromptSessionIDs(t, promptSessions, staleID, replacement.NativeSessionID)
}

func TestIsNativeSessionMissingErrorFailsClosed(t *testing.T) {
	t.Parallel()
	matching := &acp.RequestError{
		Code:    -32000,
		Message: "prompt command failed",
		Data:    testACPJSON(map[string]any{"errorKind": "native_session_missing"}),
	}
	tests := []struct {
		name string
		err  error
		want bool
	}{
		{name: "matching", err: matching, want: true},
		{name: "wrapped", err: fmt.Errorf("wrapped: %w", matching)},
		{name: "joined", err: errors.Join(matching, errors.New("cleanup failed"))},
		{name: "wrong code", err: &acp.RequestError{Code: -32603, Message: matching.Message, Data: testACPJSON(matching.Data)}},
		{name: "wrong message", err: &acp.RequestError{Code: matching.Code, Message: "Internal error", Data: testACPJSON(matching.Data)}},
		{name: "wrong kind", err: &acp.RequestError{Code: matching.Code, Message: matching.Message, Data: testACPJSON(map[string]any{"errorKind": "billing_error"})}},
		{name: "string data", err: &acp.RequestError{Code: matching.Code, Message: matching.Message, Data: testACPJSON("native_session_missing")}},
		{name: "ordinary error", err: errors.New("native_session_missing")},
		{name: "nil"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()
			if got := isNativeSessionMissingError(test.err); got != test.want {
				t.Fatalf("isNativeSessionMissingError(%T) = %v, want %v", test.err, got, test.want)
			}
		})
	}
}

func TestCanReplaceMissingNativeSessionRejectsObservedResultEvidence(t *testing.T) {
	t.Parallel()
	err := &acp.RequestError{
		Code:    -32000,
		Message: "prompt command failed",
		Data:    testACPJSON(map[string]any{"errorKind": "native_session_missing"}),
	}
	request := RunRequest{
		AllowNativeSessionReplacement: true,
		OnNativeSessionReplaced:       func(NativeSessionReplacement) error { return nil },
	}
	safe := RunResult{
		RawOutput:                     "command bridge wrapper records",
		promptCommandFailureLifecycle: true,
	}
	if !canReplaceMissingNativeSession(context.Background(), request, safe, err) {
		t.Fatal("classified failure with only command-bridge lifecycle evidence should be replaceable")
	}
	for name, mutate := range map[string]func(*RunResult){
		"output":            func(result *RunResult) { result.Output = "partial" },
		"missing lifecycle": func(result *RunResult) { result.promptCommandFailureLifecycle = false },
		"diff stat":         func(result *RunResult) { result.DiffStat = "file changed" },
		"diff":              func(result *RunResult) { result.Diff = "patch" },
	} {
		mutate := mutate
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			result := safe
			mutate(&result)
			if canReplaceMissingNativeSession(context.Background(), request, result, err) {
				t.Fatalf("result %+v should fail closed", result)
			}
		})
	}
}

func TestSessionManagerRestoresStaleSessionWhenReplacementPersistenceFails(t *testing.T) {
	const staleID = "fake_session_stale"
	promptSessions := filepath.Join(t.TempDir(), "prompt-sessions")
	t.Setenv("HECATE_FAKE_ACP_NATIVE_SESSION_MISSING", staleID)
	t.Setenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE", promptSessions)
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	request := RunRequest{
		SessionID:                     "chat_missing_native_persist_failure",
		AdapterID:                     "codex",
		Workspace:                     t.TempDir(),
		PreviousNativeSessionID:       staleID,
		Prompt:                        PromptInput{Text: "do not redisclose"},
		Timeout:                       5 * time.Second,
		AllowNativeSessionReplacement: true,
		OnNativeSessionReplaced: func(NativeSessionReplacement) error {
			return errors.New("store unavailable")
		},
	}
	if _, err := manager.Run(context.Background(), request); err == nil || !strings.Contains(err.Error(), "persist native-session replacement: store unavailable") {
		t.Fatalf("first Run error = %v, want persistence failure", err)
	}
	request.AllowNativeSessionReplacement = false
	request.OnNativeSessionReplaced = nil
	if _, err := manager.Run(context.Background(), request); !isNativeSessionMissingError(err) {
		t.Fatalf("second Run error = %T %v, want stale session failure", err, err)
	}
	assertPromptSessionIDs(t, promptSessions, staleID, staleID)
}

func TestSessionManagerCancellationAfterReplacementPersistenceDoesNotRetry(t *testing.T) {
	const staleID = "fake_session_stale"
	promptSessions := filepath.Join(t.TempDir(), "prompt-sessions")
	t.Setenv("HECATE_FAKE_ACP_NATIVE_SESSION_MISSING", staleID)
	t.Setenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE", promptSessions)
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	workspace := t.TempDir()
	ctx, cancel := context.WithCancel(context.Background())
	var replacement NativeSessionReplacement
	_, err := manager.Run(ctx, RunRequest{
		SessionID:                     "chat_missing_native_cancel",
		AdapterID:                     "codex",
		Workspace:                     workspace,
		PreviousNativeSessionID:       staleID,
		Prompt:                        PromptInput{Text: "cancel before retry"},
		Timeout:                       5 * time.Second,
		AllowNativeSessionReplacement: true,
		OnNativeSessionReplaced: func(got NativeSessionReplacement) error {
			replacement = got
			cancel()
			return nil
		},
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Run error = %v, want context cancellation", err)
	}
	assertPromptSessionIDs(t, promptSessions, staleID)
	second, err := manager.Run(context.Background(), RunRequest{
		SessionID:               "chat_missing_native_cancel",
		AdapterID:               "codex",
		Workspace:               workspace,
		PreviousNativeSessionID: staleID,
		Prompt:                  PromptInput{Text: "next turn"},
		Timeout:                 5 * time.Second,
	})
	if err != nil {
		t.Fatalf("second Run: %v", err)
	}
	if second.NativeSessionID != replacement.NativeSessionID {
		t.Fatalf("second native session = %q, want persisted %q", second.NativeSessionID, replacement.NativeSessionID)
	}
	assertPromptSessionIDs(t, promptSessions, staleID, replacement.NativeSessionID)
}

func TestSessionManagerShutdownAfterReplacementCommitReturnsFreshNativeID(t *testing.T) {
	const staleID = "fake_session_stale"
	promptSessions := filepath.Join(t.TempDir(), "prompt-sessions")
	t.Setenv("HECATE_FAKE_ACP_NATIVE_SESSION_MISSING", staleID)
	t.Setenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE", promptSessions)
	t.Setenv("HECATE_FAKE_ACP_COMMANDS_DELAY", "1ms")
	t.Setenv("HECATE_FAKE_ACP_CONFIG_OPTIONS", "1")
	installFakeACPExecutable(t, "claude-code-acp-adapter")

	manager := NewSessionManager()
	shutdownDone := make(chan error, 1)
	var replacement NativeSessionReplacement
	result, err := manager.Run(context.Background(), RunRequest{
		SessionID:                     "chat_missing_native_shutdown",
		AdapterID:                     "claude_code",
		Workspace:                     t.TempDir(),
		PreviousNativeSessionID:       staleID,
		Prompt:                        PromptInput{Text: "do not retry after shutdown"},
		Timeout:                       5 * time.Second,
		AllowNativeSessionReplacement: true,
		OnNativeSessionReplaced: func(got NativeSessionReplacement) error {
			replacement = got
			go func() { shutdownDone <- manager.Shutdown(context.Background()) }()
			deadline := time.Now().Add(5 * time.Second)
			for {
				manager.mu.Lock()
				closed := manager.closed
				manager.mu.Unlock()
				if closed {
					return nil
				}
				if time.Now().After(deadline) {
					return errors.New("manager shutdown did not start")
				}
				runtime.Gosched()
			}
		},
	})
	if err == nil || !strings.Contains(err.Error(), "shut down after native-session replacement was persisted") {
		t.Fatalf("Run error = %v, want post-commit shutdown", err)
	}
	if replacement.NativeSessionID == "" || result.NativeSessionID != replacement.NativeSessionID || result.NativeSessionID == staleID {
		t.Fatalf("result native id = %q replacement = %+v, want committed fresh id", result.NativeSessionID, replacement)
	}
	assertRunResultHasSessionMetadata(t, result, "claude_code")
	select {
	case shutdownErr := <-shutdownDone:
		if shutdownErr != nil {
			t.Fatalf("Shutdown: %v", shutdownErr)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Shutdown returned before replacement resources drained")
	}
	assertPromptSessionIDs(t, promptSessions, staleID)
}

func TestSessionManagerConcurrentTurnsShareOneNativeSessionReplacement(t *testing.T) {
	const staleID = "fake_session_stale"
	promptSessions := filepath.Join(t.TempDir(), "prompt-sessions")
	t.Setenv("HECATE_FAKE_ACP_NATIVE_SESSION_MISSING", staleID)
	t.Setenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE", promptSessions)
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	workspace := t.TempDir()
	persisting := make(chan struct{})
	releasePersistence := make(chan struct{})
	var replacements atomic.Int32
	request := func(prompt string) RunRequest {
		return RunRequest{
			SessionID:                     "chat_missing_native_concurrent",
			AdapterID:                     "codex",
			Workspace:                     workspace,
			PreviousNativeSessionID:       staleID,
			Prompt:                        PromptInput{Text: prompt},
			Timeout:                       5 * time.Second,
			AllowNativeSessionReplacement: true,
			OnNativeSessionReplaced: func(NativeSessionReplacement) error {
				if replacements.Add(1) == 1 {
					close(persisting)
				}
				<-releasePersistence
				return nil
			},
		}
	}
	type outcome struct {
		result RunResult
		err    error
	}
	firstDone := make(chan outcome, 1)
	go func() {
		result, err := manager.Run(context.Background(), request("first"))
		firstDone <- outcome{result: result, err: err}
	}()
	select {
	case <-persisting:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for replacement persistence")
	}
	secondDone := make(chan outcome, 1)
	go func() {
		result, err := manager.Run(context.Background(), request("second"))
		secondDone <- outcome{result: result, err: err}
	}()
	close(releasePersistence)
	first := <-firstDone
	second := <-secondDone
	if first.err != nil || second.err != nil {
		t.Fatalf("concurrent Runs = %v / %v", first.err, second.err)
	}
	if replacements.Load() != 1 {
		t.Fatalf("replacement callbacks = %d, want 1", replacements.Load())
	}
	if first.result.NativeSessionID == "" || first.result.NativeSessionID != second.result.NativeSessionID {
		t.Fatalf("native sessions = %q / %q, want same fresh session", first.result.NativeSessionID, second.result.NativeSessionID)
	}
	assertPromptSessionIDs(t, promptSessions, staleID, first.result.NativeSessionID, first.result.NativeSessionID)
}

func assertPromptSessionIDs(t *testing.T, path string, want ...string) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read prompt session capture: %v", err)
	}
	got := strings.Fields(string(raw))
	if len(got) != len(want) {
		t.Fatalf("prompt sessions = %q, want %q", got, want)
	}
	for index := range want {
		if got[index] != want[index] {
			t.Fatalf("prompt sessions = %q, want %q", got, want)
		}
	}
}

func assertRunResultHasSessionMetadata(t *testing.T, result RunResult, adapterID string) {
	t.Helper()
	if result.Adapter.ID != adapterID || result.DriverKind != DriverKindACP {
		t.Fatalf("run adapter metadata = %q / %q, want %q / %q", result.Adapter.ID, result.DriverKind, adapterID, DriverKindACP)
	}
	if result.AgentInfo == nil || result.AgentInfo.Name != "fake-acp-agent" {
		t.Fatalf("run agent info = %#v, want fake ACP agent", result.AgentInfo)
	}
	if len(result.ConfigOptions) == 0 {
		t.Fatal("run config options are empty, want session snapshot")
	}
	if !result.AvailableCommandsKnown || len(result.AvailableCommands) != 2 {
		t.Fatalf("run available commands = known:%v commands:%#v, want session snapshot", result.AvailableCommandsKnown, result.AvailableCommands)
	}
}

func fakeMCPServerConfigs() []types.MCPServerConfig {
	return []types.MCPServerConfig{
		{
			Name:    "weather",
			URL:     "https://example.com/mcp",
			Headers: map[string]string{"X-Token": "token"},
		},
		{
			Name:    "fs",
			Command: "node",
			Args:    []string{"server.js"},
			Env:     map[string]string{"DEBUG": "1"},
		},
	}
}

func expectFakeACPMCPServers(t *testing.T, method string, configs []types.MCPServerConfig) {
	t.Helper()
	expected, err := json.Marshal(acpMCPServers(configs))
	if err != nil {
		t.Fatalf("marshal expected ACP MCP servers: %v", err)
	}
	t.Setenv("HECATE_FAKE_ACP_EXPECT_MCP_METHOD", method)
	t.Setenv("HECATE_FAKE_ACP_EXPECT_MCP_JSON", string(expected))
}

func TestSessionManagerCancelsACPPrompt(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()

	ctx, cancel := context.WithCancel(context.Background())
	manager := NewSessionManager()
	done := make(chan error, 1)
	go func() {
		_, err := manager.Run(ctx, RunRequest{
			SessionID:      "chat_cancel",
			AdapterID:      "codex",
			Workspace:      workspace,
			Prompt:         PromptInput{Text: "wait"},
			Timeout:        30 * time.Second,
			MaxOutputBytes: 64 * 1024,
			OnOutput: func(chunk string) {
				if strings.Contains(chunk, "waiting") {
					cancel()
				}
			},
		})
		done <- err
	}()

	select {
	case err := <-done:
		if err != context.Canceled {
			t.Fatalf("Run error = %v, want context.Canceled", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for cancelled ACP prompt")
	}
}

func TestSessionManagerRejectsCancelledContextBeforeStartingACP(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	manager := NewSessionManager()
	_, err := manager.Run(ctx, RunRequest{
		SessionID: "chat_cancelled_before_start",
		AdapterID: "codex",
		Workspace: t.TempDir(),
		Prompt:    PromptInput{Text: "must not be sent"},
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("Run error = %v, want context.Canceled", err)
	}
}

func TestACPSessionRunTurnRejectsCancelledContextBeforeBuildingPrompt(t *testing.T) {
	t.Parallel()

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	session := &acpSession{}
	_, err := session.RunTurn(ctx, RunRequest{Prompt: PromptInput{Text: "private prompt"}})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("RunTurn error = %v, want context.Canceled", err)
	}
}

func TestACPSessionRetainsFailedPromptStageUntilJanitorDeletesIt(t *testing.T) {
	t.Parallel()

	data := []byte("private staged input")
	stage := &acpPromptStage{}
	if _, err := stage.write(0, "private.txt", data); err != nil {
		t.Fatalf("stage.write: %v", err)
	}
	dir := stage.dir
	allowCleanup := make(chan struct{})
	var removeAttempts atomic.Int32
	stage.removeStage = func(identity *acpPromptStageIdentity, filenames []string) error {
		if removeAttempts.Add(1) <= acpPromptStageCleanupTries {
			return os.ErrPermission
		}
		<-allowCleanup
		return removePrivateACPPromptStage(identity, filenames)
	}
	stage.waitForRetry = func(time.Duration) {}

	owner := newACPPromptStageCleanupOwner(maxRetainedACPPromptStagesProcess)
	session := &acpSession{promptStageOwner: owner}
	admission, err := session.admitPromptFiles(1)
	if err != nil {
		t.Fatalf("admit staged prompt: %v", err)
	}
	defer admission.release()
	if err := session.cleanupPromptStage(stage, admission); err == nil {
		t.Fatal("initial cleanup error = nil, want retained transient failure")
	}
	if got := session.pendingPromptStageCount(); got != 1 {
		t.Fatalf("pending prompt stages = %d, want 1", got)
	}
	if stage.dir == "" || stage.identity == nil {
		t.Fatal("failed cleanup dropped the retained stage identity")
	}
	for index, value := range data {
		if value != 0 {
			t.Fatalf("in-memory staged byte %d survived failed cleanup", index)
		}
	}

	close(allowCleanup)
	cleanupCtx, cleanupCancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cleanupCancel()
	if err := session.waitForPromptStageCleanup(cleanupCtx); err != nil {
		t.Fatalf("wait for retained prompt cleanup: %v", err)
	}
	if got := session.pendingPromptStageCount(); got != 0 {
		t.Fatalf("pending prompt stages after janitor retry = %d, want 0", got)
	}
	if stage.dir != "" || stage.identity != nil {
		t.Fatalf("stage ownership survived janitor cleanup: dir=%q identity=%#v", stage.dir, stage.identity)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("original staged directory name reappeared after janitor cleanup: %v", err)
	}
}

func TestACPSessionBoundsFailedPromptStageBacklog(t *testing.T) {
	t.Parallel()

	owner := newACPPromptStageCleanupOwner(maxRetainedACPPromptStagesProcess)
	session := &acpSession{promptStageOwner: owner}
	admissions := make([]*acpPromptStageAdmission, 0, maxRetainedACPPromptStages)
	for index := 0; index < maxRetainedACPPromptStages; index++ {
		admission, err := session.admitPromptFiles(1)
		if err != nil {
			t.Fatalf("file admission %d: %v", index, err)
		}
		admissions = append(admissions, admission)
	}
	defer func() {
		for _, admission := range admissions {
			admission.release()
		}
	}()
	if _, err := session.admitPromptFiles(1); !errors.Is(err, errACPPromptStageCleanupPending) {
		t.Fatalf("file admission error = %v, want cleanup backlog error", err)
	}
	if admission, err := session.admitPromptFiles(0); err != nil || admission != nil {
		t.Fatalf("text-only admission error = %v", err)
	}
}

func TestACPPromptStageCleanupOwnerBoundsRetiredSessionsProcessWide(t *testing.T) {
	t.Parallel()

	const processLimit = 2
	owner := newACPPromptStageCleanupOwner(processLimit)
	allowCleanup := atomic.Bool{}
	sessions := make([]*acpSession, 0, processLimit)
	for index := 0; index < processLimit; index++ {
		session := &acpSession{promptStageOwner: owner}
		admission, err := session.admitPromptFiles(1)
		if err != nil {
			t.Fatalf("session %d admission: %v", index, err)
		}
		stage := &acpPromptStage{
			dir:             fmt.Sprintf("retired-%d", index),
			identity:        &acpPromptStageIdentity{},
			removalIssued:   true,
			identityRemoved: func(*acpPromptStageIdentity) bool { return allowCleanup.Load() },
			waitForRetry:    func(time.Duration) {},
		}
		if !admission.retain(stage, nil) {
			t.Fatalf("session %d failed to transfer retained stage", index)
		}
		sessions = append(sessions, session)
	}

	for index := 0; index < processLimit*3; index++ {
		retired := &acpSession{promptStageOwner: owner}
		if _, err := retired.admitPromptFiles(1); !errors.Is(err, errACPPromptStageCleanupPending) {
			t.Fatalf("retired session %d admission error = %v, want process cleanup bound", index, err)
		}
	}
	owner.mu.Lock()
	if got := len(owner.stages); got != processLimit {
		owner.mu.Unlock()
		t.Fatalf("process retained stages = %d, want hard bound %d", got, processLimit)
	}
	if !owner.worker {
		owner.mu.Unlock()
		t.Fatal("process cleanup owner has no worker")
	}
	owner.mu.Unlock()

	allowCleanup.Store(true)
	owner.wakeCleanup()
	for index, session := range sessions {
		ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
		err := session.waitForPromptStageCleanup(ctx)
		cancel()
		if err != nil {
			t.Fatalf("wait for retired session %d cleanup: %v", index, err)
		}
	}
}

func TestACPSessionShutdownClosesLaterTurnAdmission(t *testing.T) {
	t.Parallel()

	session := &acpSession{}
	if err := session.shutdown(t.Context(), acpSessionShutdownClose); err != nil {
		t.Fatalf("shutdown idle session: %v", err)
	}
	_, err := session.RunTurn(t.Context(), RunRequest{
		Timeout: time.Second,
		Prompt:  PromptInput{Text: "late turn"},
	})
	if !errors.Is(err, errACPSessionClosing) {
		t.Fatalf("late turn error = %v, want closing admission error", err)
	}
}

func TestACPSessionShutdownReportsUndrainedTurn(t *testing.T) {
	t.Parallel()

	done := make(chan struct{})
	session := &acpSession{
		activeCancel: func() {},
		activeDone:   done,
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if err := session.shutdown(ctx, acpSessionShutdownClose); err == nil {
		t.Fatal("shutdown error = nil, want undrained turn failure")
	}
	close(done)
}

func TestACPSessionShutdownCancelsFinalDiffCapture(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()
	const sessionID = "chat_final_diff_shutdown"
	manager := NewSessionManager()
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })
	if _, err := manager.PrepareSession(t.Context(), PrepareSessionRequest{
		SessionID: sessionID,
		AdapterID: "codex",
		Workspace: workspace,
	}); err != nil {
		t.Fatalf("PrepareSession: %v", err)
	}

	manager.mu.Lock()
	session := manager.sessions[sessionID]
	manager.mu.Unlock()
	if session == nil {
		t.Fatal("prepared ACP session is missing")
	}
	finalCapture := make(chan struct{})
	var captureCalls atomic.Int32
	var finalOnce sync.Once
	session.captureDiff = func(ctx context.Context, _ string, _ int64) (string, string) {
		if captureCalls.Add(1) == 1 {
			return "", ""
		}
		finalOnce.Do(func() { close(finalCapture) })
		<-ctx.Done()
		return "", ""
	}

	runDone := make(chan error, 1)
	go func() {
		_, err := manager.Run(context.Background(), RunRequest{
			SessionID:      sessionID,
			AdapterID:      "codex",
			Workspace:      workspace,
			Prompt:         PromptInput{Text: "finish before evidence capture"},
			Timeout:        5 * time.Second,
			MaxOutputBytes: 64 * 1024,
		})
		runDone <- err
	}()
	select {
	case <-finalCapture:
	case <-time.After(5 * time.Second):
		t.Fatal("turn did not reach final diff capture")
	}

	closeCtx, closeCancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer closeCancel()
	if err := manager.CloseSession(closeCtx, sessionID); err != nil {
		t.Fatalf("CloseSession while final diff capture was active: %v", err)
	}
	select {
	case err := <-runDone:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("Run error = %v, want context.Canceled", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not leave final diff capture after shutdown")
	}
}

func TestWaitForPromptStageCleanupRechecksAuthoritativeOwnerCount(t *testing.T) {
	t.Parallel()

	owner := newACPPromptStageCleanupOwner(1)
	session := &acpSession{promptStageOwner: owner}
	key := session.promptStageCleanupKeyValue()
	owner.mu.Lock()
	owner.counts[key] = 1
	owner.mu.Unlock()

	result := make(chan error, 1)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	go func() { result <- session.waitForPromptStageCleanup(ctx) }()

	owner.mu.Lock()
	owner.notifyChangedLocked()
	owner.mu.Unlock()
	select {
	case err := <-result:
		t.Fatalf("cleanup waiter returned on a notification without ownership change: %v", err)
	case <-time.After(50 * time.Millisecond):
	}
	owner.mu.Lock()
	owner.decrementSessionLocked(key)
	owner.notifyChangedLocked()
	owner.mu.Unlock()

	select {
	case err := <-result:
		if err != nil {
			t.Fatalf("wait for authoritative cleanup count: %v", err)
		}
	case <-ctx.Done():
		t.Fatal("cleanup waiter did not finish after owner count drained")
	}
}

func TestSessionManagerShutdownCancelsActiveACPPrompt(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()

	manager := NewSessionManager()
	ready := make(chan struct{})
	done := make(chan error, 1)
	var once sync.Once
	go func() {
		_, err := manager.Run(context.Background(), RunRequest{
			SessionID:      "chat_shutdown_cancel",
			AdapterID:      "codex",
			Workspace:      workspace,
			Prompt:         PromptInput{Text: "wait"},
			Timeout:        30 * time.Second,
			MaxOutputBytes: 64 * 1024,
			OnOutput: func(chunk string) {
				if strings.Contains(chunk, "waiting") {
					once.Do(func() { close(ready) })
				}
			},
		})
		done <- err
	}()

	select {
	case <-ready:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for ACP prompt to start")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := manager.Shutdown(ctx); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}

	select {
	case err := <-done:
		if err != context.Canceled {
			t.Fatalf("Run error = %v, want context.Canceled", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for active ACP prompt cancellation")
	}
}

func TestSessionManagerShutdownKillsStubbornACPProcess(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()

	manager := NewSessionManager()
	ready := make(chan struct{})
	done := make(chan error, 1)
	var once sync.Once
	go func() {
		_, err := manager.Run(context.Background(), RunRequest{
			SessionID:      "chat_shutdown_kill",
			AdapterID:      "codex",
			Workspace:      workspace,
			Prompt:         PromptInput{Text: "ignore_cancel"},
			Timeout:        30 * time.Second,
			MaxOutputBytes: 64 * 1024,
			OnOutput: func(chunk string) {
				if strings.Contains(chunk, "waiting") {
					once.Do(func() { close(ready) })
				}
			},
		})
		done <- err
	}()

	select {
	case <-ready:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for stubborn ACP prompt to start")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 6*time.Second)
	defer cancel()
	if err := manager.Shutdown(ctx); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}

	select {
	case err := <-done:
		if err == nil {
			t.Fatalf("Run error = nil, want process termination error")
		}
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for stubborn ACP process termination")
	}
}

func TestSessionManagerShutdownClosesSnapshottedSessionsWhenStartWaitExpires(t *testing.T) {
	manager := NewSessionManager()
	cleaned := make(chan struct{})
	peerDone := make(chan struct{})
	manager.sessions["existing"] = &acpSession{
		peer: &acpPeer{
			done: peerDone,
			close: func() {
				close(cleaned)
				close(peerDone)
			},
		},
	}
	startDone := make(chan struct{})
	manager.starts["starting"] = &sessionStart{
		done:   startDone,
		cancel: func() {},
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := manager.Shutdown(ctx); !errors.Is(err, context.Canceled) {
		t.Fatalf("Shutdown error = %v, want context.Canceled", err)
	}
	select {
	case <-cleaned:
	case <-time.After(time.Second):
		t.Fatal("Shutdown skipped Close for a session snapshotted before start wait expired")
	}
	close(startDone)
}

func TestSessionManagerCloseTreatsUnsupportedACPCloseAsOptional(t *testing.T) {
	t.Setenv("HECATE_FAKE_ACP_CLOSE_UNSUPPORTED", "1")
	installFakeACPExecutable(t, "grok")

	manager := NewSessionManager()
	sessionID := "chat_close_optional"
	run, err := manager.Run(context.Background(), RunRequest{
		SessionID:      sessionID,
		AdapterID:      "grok_build",
		Workspace:      t.TempDir(),
		Prompt:         PromptInput{Text: "close unsupported"},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if !strings.Contains(run.Output, "turn 1: close unsupported") {
		t.Fatalf("Run output = %q, want fake ACP response", run.Output)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := manager.CloseSession(ctx, sessionID); err != nil {
		t.Fatalf("CloseSession: %v", err)
	}
}

func TestSessionManagerDeleteSendsACPDelete(t *testing.T) {
	deleteFile := filepath.Join(t.TempDir(), "delete.txt")
	t.Setenv("HECATE_FAKE_ACP_DELETE_FILE", deleteFile)
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	sessionID := "chat_delete_native"
	run, err := manager.Run(context.Background(), RunRequest{
		SessionID:      sessionID,
		AdapterID:      "codex",
		Workspace:      t.TempDir(),
		Prompt:         PromptInput{Text: "delete me"},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}
	if strings.TrimSpace(run.NativeSessionID) == "" {
		t.Fatalf("NativeSessionID is empty")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := manager.DeleteSession(ctx, sessionID); err != nil {
		t.Fatalf("DeleteSession: %v", err)
	}
	got, err := os.ReadFile(deleteFile)
	if err != nil {
		t.Fatalf("read delete file: %v", err)
	}
	if strings.TrimSpace(string(got)) != run.NativeSessionID {
		t.Fatalf("deleted native session = %q, want %q", strings.TrimSpace(string(got)), run.NativeSessionID)
	}
}

func TestSessionManagerDeleteFallsBackToCloseWhenACPDeleteUnsupported(t *testing.T) {
	closeFile := filepath.Join(t.TempDir(), "close.txt")
	t.Setenv("HECATE_FAKE_ACP_DELETE_UNSUPPORTED", "1")
	t.Setenv("HECATE_FAKE_ACP_CLOSE_FILE", closeFile)
	installFakeACPExecutable(t, "codex-acp-adapter")

	manager := NewSessionManager()
	sessionID := "chat_delete_fallback_close"
	run, err := manager.Run(context.Background(), RunRequest{
		SessionID:      sessionID,
		AdapterID:      "codex",
		Workspace:      t.TempDir(),
		Prompt:         PromptInput{Text: "delete fallback"},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
	})
	if err != nil {
		t.Fatalf("Run: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := manager.DeleteSession(ctx, sessionID); err != nil {
		t.Fatalf("DeleteSession: %v", err)
	}
	got, err := os.ReadFile(closeFile)
	if err != nil {
		t.Fatalf("read close file: %v", err)
	}
	if strings.TrimSpace(string(got)) != run.NativeSessionID {
		t.Fatalf("fallback closed native session = %q, want %q", strings.TrimSpace(string(got)), run.NativeSessionID)
	}
}

func TestSessionManagerACPApprovalApproveCreatesGrantAndReusesSession(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()

	store := NewMemoryApprovalStore()
	coord := NewApprovalCoordinator(CoordinatorOptions{
		Mode:    ModePrompt,
		Store:   store,
		Timeout: 5 * time.Second,
	})
	manager := NewSessionManager()
	manager.SetApprovalCoordinator(coord)
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })

	const sessionID = "chat_permission_approve"
	firstDone := make(chan runResultAndError, 1)
	go func() {
		run, err := manager.Run(context.Background(), RunRequest{
			SessionID:      sessionID,
			AdapterID:      "codex",
			Workspace:      workspace,
			Prompt:         PromptInput{Text: "permission prompt"},
			Timeout:        10 * time.Second,
			MaxOutputBytes: 64 * 1024,
		})
		firstDone <- runResultAndError{run: run, err: err}
	}()

	pending := waitForPendingACPApproval(t, store, sessionID)
	if pending.ToolKind != "file_write" || pending.ToolName != "Write file" || pending.Workspace != canonicalTestPath(t, workspace) {
		t.Fatalf("pending approval = %+v, want file_write Write file in workspace %q", pending, canonicalTestPath(t, workspace))
	}
	resolved, err := coord.Resolve(context.Background(), pending.ID, ResolveRequest{
		Decision:       ApprovalDecisionApprove,
		Scope:          ApprovalScopeSession,
		SelectedOption: "allow_always_id",
		Note:           "safe for this session",
	})
	if err != nil {
		t.Fatalf("Resolve approve: %v", err)
	}
	if resolved.Status != ApprovalStatusApproved ||
		resolved.Path != PathOperator ||
		resolved.SelectedOption != "allow_always_id" ||
		resolved.Scope != ApprovalScopeSession {
		t.Fatalf("resolved approval = %+v, want session-scoped allow_always via operator", resolved)
	}

	first := awaitRunResult(t, firstDone)
	if first.err != nil {
		t.Fatalf("first Run after approval: %v", first.err)
	}
	if !strings.Contains(first.run.Output, "permission approved") {
		t.Fatalf("first Run output = %q, want permission approved", first.run.Output)
	}
	if first.run.NativeSessionID == "" {
		t.Fatal("first Run native session id is empty")
	}

	second, err := manager.Run(context.Background(), RunRequest{
		SessionID:      sessionID,
		AdapterID:      "codex",
		Workspace:      workspace,
		Prompt:         PromptInput{Text: "permission prompt again"},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
	})
	if err != nil {
		t.Fatalf("second Run through grant: %v", err)
	}
	if second.NativeSessionID != first.run.NativeSessionID || second.SessionStarted {
		t.Fatalf("second Run session = id %q started %v, want reused %q", second.NativeSessionID, second.SessionStarted, first.run.NativeSessionID)
	}
	if !strings.Contains(second.Output, "permission approved") {
		t.Fatalf("second Run output = %q, want permission approved via grant", second.Output)
	}
	assertApprovalPathForSession(t, store, sessionID, PathGrant, ApprovalStatusApproved)
}

func TestSessionManagerACPApprovalRecordsMCPToolKind(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()

	store := NewMemoryApprovalStore()
	coord := NewApprovalCoordinator(CoordinatorOptions{
		Mode:    ModePrompt,
		Store:   store,
		Timeout: 5 * time.Second,
	})
	manager := NewSessionManager()
	manager.SetApprovalCoordinator(coord)
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })

	const sessionID = "chat_permission_mcp"
	done := make(chan runResultAndError, 1)
	go func() {
		run, err := manager.Run(context.Background(), RunRequest{
			SessionID:      sessionID,
			AdapterID:      "codex",
			Workspace:      workspace,
			Prompt:         PromptInput{Text: "mcp permission prompt"},
			Timeout:        10 * time.Second,
			MaxOutputBytes: 64 * 1024,
		})
		done <- runResultAndError{run: run, err: err}
	}()

	pending := waitForPendingACPApproval(t, store, sessionID)
	if pending.ToolKind != ToolKindMCP || pending.ToolName != "docs/search" || pending.Workspace != canonicalTestPath(t, workspace) {
		t.Fatalf("pending approval = %+v, want mcp docs/search in workspace %q", pending, canonicalTestPath(t, workspace))
	}
	if _, err := coord.Resolve(context.Background(), pending.ID, ResolveRequest{
		Decision:       ApprovalDecisionApprove,
		Scope:          ApprovalScopeOnce,
		SelectedOption: "allow_once_id",
		Note:           "safe MCP read",
	}); err != nil {
		t.Fatalf("Resolve approve: %v", err)
	}

	first := awaitRunResult(t, done)
	if first.err != nil {
		t.Fatalf("Run after MCP approval: %v", first.err)
	}
	if !strings.Contains(first.run.Output, "permission approved") {
		t.Fatalf("Run output = %q, want permission approved", first.run.Output)
	}
	assertApprovalPathForSession(t, store, sessionID, PathOperator, ApprovalStatusApproved)
}

func TestSessionManagerACPApprovalRejectLeavesSessionReusable(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()

	store := NewMemoryApprovalStore()
	coord := NewApprovalCoordinator(CoordinatorOptions{
		Mode:    ModePrompt,
		Store:   store,
		Timeout: 5 * time.Second,
	})
	manager := NewSessionManager()
	manager.SetApprovalCoordinator(coord)
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })

	const sessionID = "chat_permission_reject"
	done := make(chan runResultAndError, 1)
	go func() {
		run, err := manager.Run(context.Background(), RunRequest{
			SessionID:      sessionID,
			AdapterID:      "codex",
			Workspace:      workspace,
			Prompt:         PromptInput{Text: "permission prompt"},
			Timeout:        10 * time.Second,
			MaxOutputBytes: 64 * 1024,
		})
		done <- runResultAndError{run: run, err: err}
	}()

	pending := waitForPendingACPApproval(t, store, sessionID)
	if _, err := coord.Resolve(context.Background(), pending.ID, ResolveRequest{
		Decision:       ApprovalDecisionDeny,
		Scope:          ApprovalScopeOnce,
		SelectedOption: "reject_once_id",
		Note:           "not safe",
	}); err != nil {
		t.Fatalf("Resolve deny: %v", err)
	}

	rejected := awaitRunResult(t, done)
	if rejected.err == nil || !strings.Contains(rejected.err.Error(), "permission rejected") {
		t.Fatalf("Run error = %v, want permission rejected", rejected.err)
	}
	if rejected.run.ExitCode != 1 {
		t.Fatalf("rejected Run exit code = %d, want 1", rejected.run.ExitCode)
	}
	assertApprovalPathForSession(t, store, sessionID, PathOperator, ApprovalStatusDenied)
	assertFollowUpRunReusesACPSession(t, manager, sessionID, workspace, rejected.run.NativeSessionID)
}

func TestSessionManagerACPApprovalCancelLeavesSessionReusable(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")
	workspace := t.TempDir()

	store := NewMemoryApprovalStore()
	coord := NewApprovalCoordinator(CoordinatorOptions{
		Mode:    ModePrompt,
		Store:   store,
		Timeout: 5 * time.Second,
	})
	manager := NewSessionManager()
	manager.SetApprovalCoordinator(coord)
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })

	const sessionID = "chat_permission_cancel"
	done := make(chan runResultAndError, 1)
	go func() {
		run, err := manager.Run(context.Background(), RunRequest{
			SessionID:      sessionID,
			AdapterID:      "codex",
			Workspace:      workspace,
			Prompt:         PromptInput{Text: "permission prompt"},
			Timeout:        10 * time.Second,
			MaxOutputBytes: 64 * 1024,
		})
		done <- runResultAndError{run: run, err: err}
	}()

	pending := waitForPendingACPApproval(t, store, sessionID)
	if _, err := coord.Cancel(context.Background(), pending.ID); err != nil {
		t.Fatalf("Cancel approval: %v", err)
	}

	cancelled := awaitRunResult(t, done)
	if !errors.Is(cancelled.err, context.Canceled) {
		t.Fatalf("Run error = %v, want context.Canceled", cancelled.err)
	}
	assertApprovalPathForSession(t, store, sessionID, PathOperator, ApprovalStatusCancelled)
	assertFollowUpRunReusesACPSession(t, manager, sessionID, workspace, cancelled.run.NativeSessionID)
}

type runResultAndError struct {
	run RunResult
	err error
}

func waitForPendingACPApproval(t *testing.T, store *MemoryApprovalStore, sessionID string) Approval {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		rows, err := store.ListApprovals(context.Background(), sessionID, ApprovalStatusPending)
		if err != nil {
			t.Fatalf("ListApprovals(%s): %v", sessionID, err)
		}
		if len(rows) > 0 {
			return rows[0]
		}
		if time.Now().After(deadline) {
			all, _ := store.ListApprovals(context.Background(), sessionID, "")
			t.Fatalf("timed out waiting for pending ACP approval; rows=%+v", all)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func canonicalTestPath(t *testing.T, path string) string {
	t.Helper()
	got, err := filepath.EvalSymlinks(path)
	if err != nil {
		t.Fatalf("EvalSymlinks(%q): %v", path, err)
	}
	return got
}

func awaitRunResult(t *testing.T, ch <-chan runResultAndError) runResultAndError {
	t.Helper()
	select {
	case got := <-ch:
		return got
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for ACP run result")
		return runResultAndError{}
	}
}

func assertApprovalPathForSession(t *testing.T, store *MemoryApprovalStore, sessionID string, path ApprovalResolutionPath, status ApprovalStatus) {
	t.Helper()
	rows, err := store.ListApprovals(context.Background(), sessionID, "")
	if err != nil {
		t.Fatalf("ListApprovals(%s): %v", sessionID, err)
	}
	for _, row := range rows {
		if row.Path == path && row.Status == status {
			return
		}
	}
	t.Fatalf("approvals(%s) = %+v, want status=%s path=%s", sessionID, rows, status, path)
}

func assertFollowUpRunReusesACPSession(t *testing.T, manager *SessionManager, sessionID, workspace, nativeSessionID string) {
	t.Helper()
	follow, err := manager.Run(context.Background(), RunRequest{
		SessionID:      sessionID,
		AdapterID:      "codex",
		Workspace:      workspace,
		Prompt:         PromptInput{Text: "fresh prompt body"},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
	})
	if err != nil {
		t.Fatalf("follow-up Run after permission terminal outcome: %v", err)
	}
	if follow.NativeSessionID != nativeSessionID || follow.SessionStarted {
		t.Fatalf("follow-up session = id %q started %v, want reused %q", follow.NativeSessionID, follow.SessionStarted, nativeSessionID)
	}
	if !strings.Contains(follow.Output, "fresh prompt body") {
		t.Fatalf("follow-up output = %q, want fresh prompt", follow.Output)
	}
}

func TestSessionManagerRejectsRunsAfterShutdown(t *testing.T) {
	installFakeACPExecutable(t, "codex-acp-adapter")
	manager := NewSessionManager()
	if err := manager.Shutdown(context.Background()); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}

	_, err := manager.Run(context.Background(), RunRequest{
		SessionID:      "chat_after_shutdown",
		AdapterID:      "codex",
		Workspace:      t.TempDir(),
		Prompt:         PromptInput{Text: "hello"},
		Timeout:        5 * time.Second,
		MaxOutputBytes: 64 * 1024,
	})
	if err == nil || !strings.Contains(err.Error(), "shut down") {
		t.Fatalf("Run error = %v, want shut down error", err)
	}
}

func TestACPTurnIgnoresBookkeepingUpdatesInTranscript(t *testing.T) {
	turn := newACPTurn(64*1024, nil)
	sessionID := acp.SessionId("session_1")
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update:    acp.UpdateAgentMessageText("final answer"),
	})
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			UsageUpdate: &acp.SessionUsageUpdate{},
		},
	})
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			SessionInfoUpdate: &acp.SessionSessionInfoUpdate{},
		},
	})
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			AgentThoughtChunk: &acp.SessionUpdateAgentThoughtChunk{Content: acp.TextBlock("private thought")},
		},
	})
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			ToolCall: &acp.SessionUpdateToolCall{
				Title:         "git diff --stat",
				Status:        acp.ToolCallStatusInProgress,
				ToolCallId:    acp.ToolCallId("call_1"),
				SessionUpdate: "tool_call",
			},
		},
	})
	status := acp.ToolCallStatusCompleted
	title := "git diff --stat"
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			ToolCallUpdate: &acp.SessionToolCallUpdate{
				ToolCallId: acp.ToolCallId("call_1"),
				Status:     acp.PatchSet(status),
				Title:      acp.PatchSet(title),
			},
		},
	})

	output, raw, usage := turn.snapshot()
	if output != "final answer" {
		t.Fatalf("output = %q, want final answer only", output)
	}
	if !strings.Contains(raw, "usage_update") {
		t.Fatalf("raw output = %q, want usage update retained for diagnostics", raw)
	}
	if usage.ContextSize != 0 || usage.ContextUsed != 0 {
		t.Fatalf("usage = %+v, want empty bookkeeping usage", usage)
	}
}

// TestACPTurnAgentThoughtChunkBlockBoundaries exercises the four
// transition cases in appendAgentThoughtChunk's resolver: first
// chunk in a turn, real → different real, real → empty, empty →
// real, and within-block continuation. Each row's expected
// Activity.ID and Detail make the boundary semantics observable.
func TestACPTurnAgentThoughtChunkBlockBoundaries(t *testing.T) {
	t.Parallel()

	idA := "real-a"
	idB := "real-b"
	withID := func(s string) *string { return &s }

	type chunk struct {
		text      string
		messageID *string // nil = ACP omitted messageId on this chunk
	}

	cases := []struct {
		name       string
		chunks     []chunk
		wantIDs    []string
		wantDetail []string
	}{
		{
			name:       "single real-id block: chunks merge under one row",
			chunks:     []chunk{{"alpha", withID(idA)}, {", beta", withID(idA)}},
			wantIDs:    []string{"thinking:" + idA, "thinking:" + idA},
			wantDetail: []string{"alpha", "alpha, beta"},
		},
		{
			name:       "real-A → real-B: explicit ACP boundary, fresh row + buffer",
			chunks:     []chunk{{"alpha", withID(idA)}, {"gamma", withID(idB)}},
			wantIDs:    []string{"thinking:" + idA, "thinking:" + idB},
			wantDetail: []string{"alpha", "gamma"},
		},
		{
			name:       "no messageId in any chunk: all chunks merge under one fallback row",
			chunks:     []chunk{{"a", nil}, {"b", nil}, {"c", nil}},
			wantIDs:    []string{"thinking:" + thoughtFallbackBlockID + "-1", "thinking:" + thoughtFallbackBlockID + "-1", "thinking:" + thoughtFallbackBlockID + "-1"},
			wantDetail: []string{"a", "ab", "abc"},
		},
		{
			name:       "fallback → real: opens fresh row keyed on the real id",
			chunks:     []chunk{{"x", nil}, {"y", withID(idA)}},
			wantIDs:    []string{"thinking:" + thoughtFallbackBlockID + "-1", "thinking:" + idA},
			wantDetail: []string{"x", "y"},
		},
		{
			name:       "real → empty: opens a fallback row with a clean buffer",
			chunks:     []chunk{{"x", withID(idA)}, {"y", nil}},
			wantIDs:    []string{"thinking:" + idA, "thinking:" + thoughtFallbackBlockID + "-1"},
			wantDetail: []string{"x", "y"},
		},
		{
			// Regression: distinct fallback episodes within one turn
			// MUST get distinct Activity.IDs. mergeChatActivity
			// dedupes by id and replaces Detail wholesale on collision,
			// so a shared id would let episode 2's text overwrite
			// episode 1's row in the persisted activities array.
			name: "fallback → real → empty: each fallback episode gets a distinct counter id",
			chunks: []chunk{
				{"alpha", nil},
				{"middle", withID(idA)},
				{"omega", nil},
			},
			wantIDs:    []string{"thinking:" + thoughtFallbackBlockID + "-1", "thinking:" + idA, "thinking:" + thoughtFallbackBlockID + "-2"},
			wantDetail: []string{"alpha", "middle", "omega"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			turn := newACPTurn(64*1024, nil)
			var activities []Activity
			turn.setActivityCallback(func(a Activity) { activities = append(activities, a) })

			for _, c := range tc.chunks {
				turn.recordUpdate(acp.SessionNotification{
					SessionId: acp.SessionId("session_1"),
					Update: acp.SessionUpdate{
						AgentThoughtChunk: &acp.SessionUpdateAgentThoughtChunk{
							Content:   acp.TextBlock(c.text),
							MessageId: (*acp.MessageId)(c.messageID),
						},
					},
				})
			}

			if len(activities) != len(tc.wantIDs) {
				t.Fatalf("emission count = %d, want %d", len(activities), len(tc.wantIDs))
			}
			for i, want := range tc.wantIDs {
				if activities[i].ID != want {
					t.Errorf("activity %d ID = %q, want %q", i, activities[i].ID, want)
				}
				if activities[i].Detail != tc.wantDetail[i] {
					t.Errorf("activity %d Detail = %q, want %q", i, activities[i].Detail, tc.wantDetail[i])
				}
				if activities[i].Type != "thinking" {
					t.Errorf("activity %d Type = %q, want thinking", i, activities[i].Type)
				}
				if activities[i].Title != "Thinking" {
					t.Errorf("activity %d Title = %q, want Thinking", i, activities[i].Title)
				}
			}

			// Output must stay empty — thoughts are not visible transcript text.
			output, _, _ := turn.snapshot()
			if output != "" {
				t.Errorf("output = %q, want empty (thoughts must not leak into the transcript)", output)
			}
		})
	}
}

// TestACPTurnFallbackDetectionResistsAdapterSpoofingTheFallbackPrefix
// pins that boundary detection treats the fallback property as a
// turn-local flag, not a string-prefix check on Activity.ID. A
// non-spec adapter that ignores the ACP "messageId MUST be a UUID"
// rule and sends a real messageId shaped like the Hecate fallback
// prefix (e.g. `__fallback-7`) must NOT flip boundary detection
// into "I am in a fallback block" semantics — that would mis-route
// a subsequent real → empty transition as a continuation, and the
// next thought would silently glue onto the spoofed one.
//
// With the boolean flag (and not prefix-sniffing) as the source of
// truth, the spoofed real id is treated as a real id; the empty
// id that follows trips a boundary and Hecate mints a
// counter-suffixed fallback that does not collide with the
// spoofed shape.
func TestACPTurnFallbackDetectionResistsAdapterSpoofingTheFallbackPrefix(t *testing.T) {
	t.Parallel()
	turn := newACPTurn(64*1024, nil)
	var activities []Activity
	turn.setActivityCallback(func(a Activity) { activities = append(activities, a) })

	spoofed := thoughtFallbackBlockID + "-7"
	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			AgentThoughtChunk: &acp.SessionUpdateAgentThoughtChunk{
				Content:   acp.TextBlock("first thought"),
				MessageId: acp.Ptr(acp.MessageId(spoofed)),
			},
		},
	})
	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			AgentThoughtChunk: &acp.SessionUpdateAgentThoughtChunk{
				Content: acp.TextBlock("second thought"),
			},
		},
	})

	if len(activities) != 2 {
		t.Fatalf("activity count = %d, want 2", len(activities))
	}
	// The spoofed real id was adopted under flag=false. The next
	// (empty) chunk hits the real → empty branch and mints a
	// distinct counter-suffixed fallback id that does NOT match
	// the spoofed shape — so the two rows survive merge.
	if activities[0].ID == activities[1].ID {
		t.Fatalf("real → empty transition was misclassified as a continuation because boundary detection trusted the spoofed id prefix; both rows share %q", activities[0].ID)
	}
	if activities[0].Detail != "first thought" {
		t.Fatalf("first emission Detail = %q, want %q", activities[0].Detail, "first thought")
	}
	if activities[1].Detail != "second thought" {
		t.Fatalf("second emission Detail = %q, want %q (the boolean flag must trip a boundary on real → empty even when the real id starts with the fallback prefix)", activities[1].Detail, "second thought")
	}
}

// TestACPTurnCapsThinkingActivityDetailToProtectActivityRowSize
// pins the per-block accumulator cap. Each chunk re-emits the
// full accumulated Detail (mergeChatActivity replaces the
// row's Detail wholesale by Activity.ID), so an unbounded
// accumulator would inflate the persisted activities JSON and
// websocket payload with every chunk. The cap holds the
// worst-case row to thoughtMaxBytesPerBlock plus the truncation
// suffix; further chunks for the same block do NOT lengthen the
// payload.
func TestACPTurnCapsThinkingActivityDetailToProtectActivityRowSize(t *testing.T) {
	turn := newACPTurn(64*1024, nil)
	var activities []Activity
	turn.setActivityCallback(func(a Activity) { activities = append(activities, a) })

	sessionID := acp.SessionId("session_1")
	messageID := "long-thought"

	// One chunk that already exceeds the cap on its own. UTF-8 safe
	// (single-byte ASCII) — a separate test covers the rune-boundary
	// rollback.
	bigChunk := strings.Repeat("a", thoughtMaxBytesPerBlock+1024)
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			AgentThoughtChunk: &acp.SessionUpdateAgentThoughtChunk{
				Content:   acp.TextBlock(bigChunk),
				MessageId: acp.Ptr(acp.MessageId(messageID)),
			},
		},
	})
	// A second chunk for the same block — the row should NOT keep
	// growing; the truncation marker is sticky once tripped.
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			AgentThoughtChunk: &acp.SessionUpdateAgentThoughtChunk{
				Content:   acp.TextBlock(strings.Repeat("b", 4096)),
				MessageId: acp.Ptr(acp.MessageId(messageID)),
			},
		},
	})

	if len(activities) != 2 {
		t.Fatalf("activity count = %d, want 2 (one per chunk)", len(activities))
	}
	for i, a := range activities {
		if !strings.HasSuffix(a.Detail, thoughtTruncationSuffix) {
			t.Fatalf("activity %d missing truncation suffix; Detail = %q", i, a.Detail[:min(len(a.Detail), 80)])
		}
		body := strings.TrimSuffix(a.Detail, thoughtTruncationSuffix)
		if len(body) > thoughtMaxBytesPerBlock {
			t.Fatalf("activity %d Detail body = %d bytes, want ≤ %d (cap exceeded)", i, len(body), thoughtMaxBytesPerBlock)
		}
		if strings.Contains(body, "b") {
			t.Fatalf("activity %d Detail body contains text from the post-cap chunk; further bytes must be dropped, not appended", i)
		}
	}
	if activities[0].Detail != activities[1].Detail {
		t.Fatalf("Detail diverged between chunks after the cap; once truncated the row should be stable.\nfirst:  %d bytes\nsecond: %d bytes", len(activities[0].Detail), len(activities[1].Detail))
	}
}

// TestACPTurnTruncatesThinkingDetailOnUTF8RuneBoundary protects
// against slicing a multi-byte rune mid-sequence; the resulting
// Activity.Detail is JSON-serialized into the chat row, and
// stray UTF-8 continuation bytes would corrupt the payload (or be
// replaced with U+FFFD by lenient decoders, losing data).
func TestACPTurnTruncatesThinkingDetailOnUTF8RuneBoundary(t *testing.T) {
	turn := newACPTurn(64*1024, nil)
	var activities []Activity
	turn.setActivityCallback(func(a Activity) { activities = append(activities, a) })

	// Build a payload whose cut point falls inside a 3-byte rune. The
	// Japanese "あ" is 3 bytes in UTF-8 (E3 81 82); pad with ASCII so
	// the cap lands two bytes into one of the runes.
	prefix := strings.Repeat("a", thoughtMaxBytesPerBlock-1)
	payload := prefix + "あ" + "tail"
	messageID := "rune-cut"
	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			AgentThoughtChunk: &acp.SessionUpdateAgentThoughtChunk{
				Content:   acp.TextBlock(payload),
				MessageId: acp.Ptr(acp.MessageId(messageID)),
			},
		},
	})

	if len(activities) != 1 {
		t.Fatalf("activity count = %d, want 1", len(activities))
	}
	body := strings.TrimSuffix(activities[0].Detail, thoughtTruncationSuffix)
	if !utf8.ValidString(body) {
		t.Fatalf("Detail body is not valid UTF-8 — rune-boundary rollback failed.\nbody (last 8 bytes): % x", body[max(len(body)-8, 0):])
	}
	if strings.HasSuffix(body, "あ") {
		t.Fatalf("Detail body unexpectedly retained the truncated rune; the cut should have rolled back PAST it")
	}
}

// TestACPTurnResetsThinkingTruncationStateOnBlockBoundary ensures
// the truncation flag is per-block, not per-turn. A long thought
// hitting the cap must NOT leave the next block pre-marked
// truncated when it has only emitted a few bytes.
func TestACPTurnResetsThinkingTruncationStateOnBlockBoundary(t *testing.T) {
	turn := newACPTurn(64*1024, nil)
	var activities []Activity
	turn.setActivityCallback(func(a Activity) { activities = append(activities, a) })

	first := "block-1"
	second := "block-2"
	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			AgentThoughtChunk: &acp.SessionUpdateAgentThoughtChunk{
				Content:   acp.TextBlock(strings.Repeat("a", thoughtMaxBytesPerBlock+1)),
				MessageId: acp.Ptr(acp.MessageId(first)),
			},
		},
	})
	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			AgentThoughtChunk: &acp.SessionUpdateAgentThoughtChunk{
				Content:   acp.TextBlock("short follow-up"),
				MessageId: acp.Ptr(acp.MessageId(second)),
			},
		},
	})

	if len(activities) != 2 {
		t.Fatalf("activity count = %d, want 2", len(activities))
	}
	if !strings.HasSuffix(activities[0].Detail, thoughtTruncationSuffix) {
		t.Fatalf("first block should be marked truncated; Detail = %q", activities[0].Detail[:min(len(activities[0].Detail), 80)])
	}
	if strings.HasSuffix(activities[1].Detail, thoughtTruncationSuffix) {
		t.Fatalf("second (short) block carries truncation suffix from prior block; truncation state must reset on block boundary.\nDetail = %q", activities[1].Detail)
	}
	if activities[1].Detail != "short follow-up" {
		t.Fatalf("second block Detail = %q, want plain follow-up text", activities[1].Detail)
	}
}

func TestACPTurnEmitsFileChangeActivitiesForMutatingToolCallsOnCompletion(t *testing.T) {
	turn := newACPTurn(64*1024, nil)
	var activities []Activity
	turn.setActivityCallback(func(a Activity) { activities = append(activities, a) })

	sessionID := acp.SessionId("session_1")
	line := int64(42)

	// In-progress edit: tool_call activity emits, no file_change yet
	// (the file isn't actually changed until the call completes).
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			ToolCall: &acp.SessionUpdateToolCall{
				ToolCallId: acp.ToolCallId("call_1"),
				Title:      "edit",
				Status:     acp.ToolCallStatusInProgress,
				Kind:       acp.ToolKindEdit,
				Locations: []acp.ToolCallLocation{
					{Path: "internal/example.go", Line: &line},
				},
			},
		},
	})
	// Same call, completed, with two locations: should emit two file_change activities.
	completedStatus := acp.ToolCallStatusCompleted
	completedTitle := "edit"
	editKind := acp.ToolKindEdit
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			ToolCallUpdate: &acp.SessionToolCallUpdate{
				ToolCallId: acp.ToolCallId("call_1"),
				Status:     acp.PatchSet(completedStatus),
				Title:      acp.PatchSet(completedTitle),
				Kind:       acp.PatchSet(editKind),
				Locations: acp.PatchSet([]acp.ToolCallLocation{
					{Path: "internal/example.go", Line: &line},
					{Path: "docs/example.md"},
				}),
			},
		},
	})

	// A read tool call must NOT emit file_change activities even on completion.
	readKind := acp.ToolKindRead
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			ToolCall: &acp.SessionUpdateToolCall{
				ToolCallId: acp.ToolCallId("call_2"),
				Title:      "read",
				Status:     acp.ToolCallStatusCompleted,
				Kind:       readKind,
				Locations:  []acp.ToolCallLocation{{Path: "internal/other.go"}},
			},
		},
	})

	// Expected emissions, in order:
	//   1. tool_call (call_1, in_progress)
	//   2. tool_call (call_1, completed)
	//   3. file_change (call_1, internal/example.go:42)
	//   4. file_change (call_1, docs/example.md)
	//   5. tool_call (call_2, completed; read kind, no file_change)
	if len(activities) != 5 {
		t.Fatalf("activity count = %d, want 5; got types %v", len(activities), activityTypes(activities))
	}

	fileChanges := filterActivities(activities, "file_change")
	if len(fileChanges) != 2 {
		t.Fatalf("file_change count = %d, want 2 (one per location on the completed edit); got %v", len(fileChanges), activityTitles(fileChanges))
	}
	if fileChanges[0].Title != "internal/example.go:42" {
		t.Fatalf("first file_change title = %q, want path with line number", fileChanges[0].Title)
	}
	if fileChanges[1].Title != "docs/example.md" {
		t.Fatalf("second file_change title = %q, want plain path", fileChanges[1].Title)
	}
	if fileChanges[0].ID == fileChanges[1].ID {
		t.Fatalf("file_change activities for distinct paths share an ID %q; they must differ so the UI can render them separately", fileChanges[0].ID)
	}
	for _, fc := range fileChanges {
		if fc.Status != "completed" {
			t.Fatalf("file_change status = %q, want completed", fc.Status)
		}
		if fc.Kind != "edit" {
			t.Fatalf("file_change kind = %q, want edit", fc.Kind)
		}
	}
}

// TestACPTurnAggregatesFileChangeLocationsBySharedPath pins the
// dedupe-by-path behavior. ACP `Locations` may carry multiple
// entries for the same file (e.g. several edited line ranges in
// one call). Without aggregation, each entry would emit an activity
// with the same `file_change:<toolCallID>:<path>` Activity.ID and
// downstream mergeChatActivity would let later emissions
// overwrite earlier ones — the operator would see the last range
// only, with the others silently lost. We collapse same-path
// entries into one row, summarizing the line numbers in the title.
func TestACPTurnAggregatesFileChangeLocationsBySharedPath(t *testing.T) {
	turn := newACPTurn(64*1024, nil)
	var activities []Activity
	turn.setActivityCallback(func(a Activity) { activities = append(activities, a) })

	line1, line2, line3, line4 := int64(42), int64(100), int64(200), int64(250)
	completed := acp.ToolCallStatusCompleted
	editKind := acp.ToolKindEdit
	title := "edit"

	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			ToolCallUpdate: &acp.SessionToolCallUpdate{
				ToolCallId: acp.ToolCallId("call_1"),
				Status:     acp.PatchSet(completed),
				Title:      acp.PatchSet(title),
				Kind:       acp.PatchSet(editKind),
				Locations: acp.PatchSet([]acp.ToolCallLocation{
					{Path: "internal/example.go", Line: &line1},
					{Path: "internal/example.go", Line: &line2},
					{Path: "internal/example.go", Line: &line3},
					{Path: "internal/example.go", Line: &line4},
					{Path: "docs/example.md"}, // separate file, no line
				}),
			},
		},
	})

	// Expected emissions: 1 tool_call activity + 2 file_change rows
	// (one per unique path), NOT 1+5.
	fileChanges := filterActivities(activities, "file_change")
	if len(fileChanges) != 2 {
		t.Fatalf("file_change count = %d, want 2 (one row per unique path); got titles %v", len(fileChanges), activityTitles(fileChanges))
	}
	if fileChanges[0].Title != "internal/example.go (42, 100, 200, +1 more)" {
		t.Fatalf("first row title = %q, want path with summarized lines and overflow tail", fileChanges[0].Title)
	}
	if fileChanges[1].Title != "docs/example.md" {
		t.Fatalf("second row title = %q, want plain path (no line info on the source location)", fileChanges[1].Title)
	}
	// Activity.IDs must be unique per path so mergeChatActivity
	// keeps both rows; the per-path collapse must NOT extend across
	// distinct files.
	if fileChanges[0].ID == fileChanges[1].ID {
		t.Fatalf("file_change IDs collide across distinct paths: %q", fileChanges[0].ID)
	}
}

// TestACPTurnRetainsToolKindAcrossUpdatesThatOmitIt pins the
// per-call kind cache. SessionToolCallUpdate.Kind is optional;
// adapters routinely emit Kind on the initial ToolCall and drop
// it on the matching completion update. Without the cache, the
// completion update would compute kind == "" and skip
// emitFileChangeActivities — silently losing every per-file row
// for an edit that actually happened.
func TestACPTurnRetainsToolKindAcrossUpdatesThatOmitIt(t *testing.T) {
	turn := newACPTurn(64*1024, nil)
	var activities []Activity
	turn.setActivityCallback(func(a Activity) { activities = append(activities, a) })

	// Initial ToolCall carries kind = edit.
	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			ToolCall: &acp.SessionUpdateToolCall{
				ToolCallId: acp.ToolCallId("call_1"),
				Title:      "edit",
				Status:     acp.ToolCallStatusInProgress,
				Kind:       acp.ToolKindEdit,
			},
		},
	})
	// Completion update OMITS Kind. Locations are present.
	completed := acp.ToolCallStatusCompleted
	completedTitle := "edit"
	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			ToolCallUpdate: &acp.SessionToolCallUpdate{
				ToolCallId: acp.ToolCallId("call_1"),
				Status:     acp.PatchSet(completed),
				Title:      acp.PatchSet(completedTitle),
				// Kind: nil — adapter omitted it on completion.
				Locations: acp.PatchSet([]acp.ToolCallLocation{
					{Path: "internal/example.go"},
				}),
			},
		},
	})

	fileChanges := filterActivities(activities, "file_change")
	if len(fileChanges) != 1 {
		t.Fatalf("file_change count = %d, want 1 (the cached kind=edit must drive emission even though the completion update omitted Kind); got types %v", len(fileChanges), activityTypes(activities))
	}
	if fileChanges[0].Kind != "edit" {
		t.Fatalf("file_change kind = %q, want edit (resolved from the per-call cache)", fileChanges[0].Kind)
	}
	if fileChanges[0].Title != "internal/example.go" {
		t.Fatalf("file_change title = %q, want path", fileChanges[0].Title)
	}

	// The completion tool_call activity must also surface the
	// resolved kind so the timeline doesn't render a blank kind
	// label after the cache lookup.
	toolCalls := filterActivities(activities, "tool_call")
	if len(toolCalls) < 2 {
		t.Fatalf("tool_call count = %d, want ≥ 2 (initial + completion)", len(toolCalls))
	}
	if toolCalls[len(toolCalls)-1].Kind != "edit" {
		t.Fatalf("completion tool_call kind = %q, want edit (cache-resolved)", toolCalls[len(toolCalls)-1].Kind)
	}
}

// TestACPTurnRecordToolCallUpdateDefaultsTitleToToolCallId pins the
// fix for an mergeChatActivity-drop edge case. ACP's
// SessionToolCallUpdate.Title is optional. mergeChatActivity
// silently discards an emission whose Title is empty when there is
// no prior row with a matching Activity.ID to merge into — and a
// ToolCallUpdate without a preceding ToolCall is rare but legal
// (e.g., adapter resumed mid-stream). recordToolCallUpdate
// defaults Title to the ToolCallId so the activity always carries
// something renderable and survives the merge path.
func TestACPTurnRecordToolCallUpdateDefaultsTitleToToolCallId(t *testing.T) {
	t.Parallel()
	turn := newACPTurn(64*1024, nil)
	var activities []Activity
	turn.setActivityCallback(func(a Activity) { activities = append(activities, a) })

	completed := acp.ToolCallStatusCompleted
	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			ToolCallUpdate: &acp.SessionToolCallUpdate{
				ToolCallId: acp.ToolCallId("call_orphan"),
				Status:     acp.PatchSet(completed),
				// Title omitted — adapter sent only a status update.
			},
		},
	})

	toolCalls := filterActivities(activities, "tool_call")
	if len(toolCalls) != 1 {
		t.Fatalf("tool_call count = %d, want 1 (the activity must survive merge with no preceding ToolCall)", len(toolCalls))
	}
	if toolCalls[0].Title != "call_orphan" {
		t.Fatalf("tool_call Title = %q, want %q (defaulted to ToolCallId so mergeChatActivity does not drop the row)", toolCalls[0].Title, "call_orphan")
	}
}

func TestACPTurnSkipsFileChangeForInProgressMutatingToolCalls(t *testing.T) {
	turn := newACPTurn(64*1024, nil)
	var activities []Activity
	turn.setActivityCallback(func(a Activity) { activities = append(activities, a) })

	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			ToolCall: &acp.SessionUpdateToolCall{
				ToolCallId: acp.ToolCallId("call_1"),
				Title:      "delete",
				Status:     acp.ToolCallStatusInProgress,
				Kind:       acp.ToolKindDelete,
				Locations:  []acp.ToolCallLocation{{Path: "doomed.txt"}},
			},
		},
	})

	// Only the tool_call activity should fire — no file_change yet:
	// emitting one before the delete actually completes would tell the
	// operator a file is gone when the adapter is still mid-call (and
	// the call could fail).
	if len(activities) != 1 {
		t.Fatalf("activity count = %d, want 1 (no file_change before completion); got types %v", len(activities), activityTypes(activities))
	}
	if activities[0].Type != "tool_call" {
		t.Fatalf("only emission should be tool_call, got %q", activities[0].Type)
	}
}

func filterActivities(items []Activity, want string) []Activity {
	out := make([]Activity, 0, len(items))
	for _, a := range items {
		if a.Type == want {
			out = append(out, a)
		}
	}
	return out
}

func activityTypes(items []Activity) []string {
	out := make([]string, 0, len(items))
	for _, a := range items {
		out = append(out, a.Type)
	}
	return out
}

func activityTitles(items []Activity) []string {
	out := make([]string, 0, len(items))
	for _, a := range items {
		out = append(out, a.Title)
	}
	return out
}

func TestACPTurnReplacesProgressNarrationWhenAgentMessageIDChanges(t *testing.T) {
	var snapshots []string
	turn := newACPTurn(64*1024, func(text string) {
		snapshots = append(snapshots, text)
	})
	sessionID := acp.SessionId("session_1")
	progressID := "019df226-progress"
	finalID := "019df226-final"

	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			AgentMessageChunk: &acp.SessionUpdateAgentMessageChunk{
				Content:   acp.TextBlock("I’ll inspect the current git diff and summarize it."),
				MessageId: acp.Ptr(acp.MessageId(progressID)),
			},
		},
	})
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			AgentMessageChunk: &acp.SessionUpdateAgentMessageChunk{
				Content:   acp.TextBlock("There’s no current tracked-file diff."),
				MessageId: acp.Ptr(acp.MessageId(finalID)),
			},
		},
	})

	output, _, _ := turn.snapshot()
	if output != "There’s no current tracked-file diff." {
		t.Fatalf("output = %q, want latest agent message only", output)
	}
	if len(snapshots) != 2 || snapshots[0] != "I’ll inspect the current git diff and summarize it." || snapshots[1] != output {
		t.Fatalf("snapshots = %#v, want progress then replacement final", snapshots)
	}
}

func TestACPTurnReplacesPreToolNarrationWhenAnswerContinuesSameMessage(t *testing.T) {
	var snapshots []string
	turn := newACPTurn(64*1024, func(text string) {
		snapshots = append(snapshots, text)
	})
	sessionID := acp.SessionId("session_1")
	messageID := "019df226-same-message"

	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			AgentMessageChunk: &acp.SessionUpdateAgentMessageChunk{
				Content:   acp.TextBlock("I’ll check the current worktree diff and summarize the changed files plus the important hunks."),
				MessageId: acp.Ptr(acp.MessageId(messageID)),
			},
		},
	})
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			ToolCall: &acp.SessionUpdateToolCall{
				SessionUpdate: "tool_call",
				ToolCallId:    acp.ToolCallId("call_diff"),
				Title:         "git diff --stat",
				Status:        acp.ToolCallStatusInProgress,
				Kind:          acp.ToolKindExecute,
			},
		},
	})
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			AgentMessageChunk: &acp.SessionUpdateAgentMessageChunk{
				Content:   acp.TextBlock("There are 11 modified files."),
				MessageId: acp.Ptr(acp.MessageId(messageID)),
			},
		},
	})

	output, _, _ := turn.snapshot()
	if output != "There are 11 modified files." {
		t.Fatalf("output = %q, want final answer without pre-tool narration", output)
	}
	wantSnapshots := []string{
		"I’ll check the current worktree diff and summarize the changed files plus the important hunks.",
		"",
		"There are 11 modified files.",
	}
	if len(snapshots) != len(wantSnapshots) {
		t.Fatalf("snapshots = %#v, want %#v", snapshots, wantSnapshots)
	}
	for i := range wantSnapshots {
		if snapshots[i] != wantSnapshots[i] {
			t.Fatalf("snapshots[%d] = %q, want %q in %#v", i, snapshots[i], wantSnapshots[i], snapshots)
		}
	}
}

func TestACPTurnConcatenatesChunksWithSameAgentMessageID(t *testing.T) {
	turn := newACPTurn(64*1024, nil)
	sessionID := acp.SessionId("session_1")
	messageID := "019df226-final"

	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			AgentMessageChunk: &acp.SessionUpdateAgentMessageChunk{
				Content:   acp.TextBlock("There’s no "),
				MessageId: acp.Ptr(acp.MessageId(messageID)),
			},
		},
	})
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			AgentMessageChunk: &acp.SessionUpdateAgentMessageChunk{
				Content:   acp.TextBlock("current diff."),
				MessageId: acp.Ptr(acp.MessageId(messageID)),
			},
		},
	})

	output, _, _ := turn.snapshot()
	if output != "There’s no current diff." {
		t.Fatalf("output = %q, want same-message chunks concatenated", output)
	}
}

func TestACPTurnCapturesUsageUpdate(t *testing.T) {
	turn := newACPTurn(64*1024, nil)
	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			UsageUpdate: &acp.SessionUsageUpdate{
				SessionUpdate: "usage_update",
				Size:          200_000,
				Used:          42_000,
				Cost:          &acp.Cost{Amount: 0.1234, Currency: "usd"},
			},
		},
	})

	output, _, usage := turn.snapshot()
	if output != "" {
		t.Fatalf("output = %q, want usage update excluded from transcript", output)
	}
	if usage.ContextSize != 200_000 || usage.ContextUsed != 42_000 {
		t.Fatalf("usage context = %d/%d, want 42000/200000", usage.ContextUsed, usage.ContextSize)
	}
	if usage.ReportedCostAmount != "0.1234" || usage.ReportedCostCurrency != "USD" {
		t.Fatalf("usage cost = %s %s, want 0.1234 USD", usage.ReportedCostAmount, usage.ReportedCostCurrency)
	}
}

func TestACPTurnEmitsToolAndPlanActivities(t *testing.T) {
	var activities []Activity
	turn := newACPTurn(64*1024, nil)
	turn.setActivityCallback(func(activity Activity) {
		activities = append(activities, activity)
	})
	sessionID := acp.SessionId("session_1")
	line := int64(42)
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			ToolCall: &acp.SessionUpdateToolCall{
				SessionUpdate: "tool_call",
				ToolCallId:    acp.ToolCallId("call_1"),
				Title:         "git diff --stat",
				Status:        acp.ToolCallStatusInProgress,
				Kind:          acp.ToolKindExecute,
				Locations:     []acp.ToolCallLocation{{Path: "README.md", Line: &line}},
			},
		},
	})
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			Plan: &acp.SessionUpdatePlan{
				SessionUpdate: "plan",
				Entries: []acp.PlanEntry{
					{Content: "Inspect changes", Status: acp.PlanEntryStatusCompleted, Priority: acp.PlanEntryPriorityHigh},
					{Content: "Summarize result", Status: acp.PlanEntryStatusInProgress, Priority: acp.PlanEntryPriorityMedium},
				},
			},
		},
	})

	if len(activities) != 3 {
		t.Fatalf("activities = %#v, want 3", activities)
	}
	if got := activities[0]; got.ID != "tool:call_1" || got.Type != "tool_call" || got.Status != "running" || got.Kind != "execute" || got.Title != "git diff --stat" || !strings.Contains(got.Detail, "README.md:42") {
		t.Fatalf("tool activity = %#v", got)
	}
	if got := activities[1]; got.Type != "plan" || got.Status != "completed" || got.Kind != "high" || got.Title != "Inspect changes" {
		t.Fatalf("first plan activity = %#v", got)
	}
	if got := activities[2]; got.Type != "plan" || got.Status != "in_progress" || got.Kind != "medium" || got.Title != "Summarize result" {
		t.Fatalf("second plan activity = %#v", got)
	}
}

func TestACPTurnSurfacesToolRawInputCommand(t *testing.T) {
	var activities []Activity
	turn := newACPTurn(64*1024, nil)
	turn.setActivityCallback(func(activity Activity) {
		activities = append(activities, activity)
	})
	sessionID := acp.SessionId("session_1")
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			ToolCall: &acp.SessionUpdateToolCall{
				SessionUpdate: "tool_call",
				ToolCallId:    acp.ToolCallId("call_shell"),
				Title:         "call_shell",
				Status:        acp.ToolCallStatusInProgress,
				Kind:          acp.ToolKindExecute,
				RawInput: testACPJSON(map[string]any{
					"command": "/bin/zsh -lc 'go test ./internal/agentadapters'",
				}),
			},
		},
	})

	if len(activities) != 1 {
		t.Fatalf("activities = %#v, want 1", activities)
	}
	if got := activities[0].Detail; got != "execute · /bin/zsh -lc 'go test ./internal/agentadapters'" {
		t.Fatalf("activity detail = %q", got)
	}
}

func TestACPTurnSurfacesToolContentPreview(t *testing.T) {
	var activities []Activity
	turn := newACPTurn(64*1024, nil)
	turn.setActivityCallback(func(activity Activity) {
		activities = append(activities, activity)
	})
	sessionID := acp.SessionId("session_1")
	status := acp.ToolCallStatusCompleted
	turn.recordUpdate(acp.SessionNotification{
		SessionId: sessionID,
		Update: acp.SessionUpdate{
			ToolCallUpdate: &acp.SessionToolCallUpdate{
				ToolCallId: acp.ToolCallId("call_shell"),
				Status:     acp.PatchSet(status),
				Kind:       acp.PatchSet(acp.ToolKindExecute),
				Content: acp.PatchSet([]acp.ToolCallContent{
					acp.ToolContent(acp.TextBlock("ok\nPASS ./internal/agentadapters")),
				}),
			},
		},
	})

	if len(activities) != 1 {
		t.Fatalf("activities = %#v, want 1", activities)
	}
	if got := activities[0].Detail; got != "execute · output: ok PASS ./internal/agentadapters" {
		t.Fatalf("activity detail = %q", got)
	}
	if got := activities[0].ArtifactPreview; got != "ok\nPASS ./internal/agentadapters" {
		t.Fatalf("artifact preview = %q", got)
	}
}

func TestACPTurnSurfacesTerminalContentPreview(t *testing.T) {
	var activities []Activity
	turn := newACPTurn(64*1024, nil)
	turn.setTerminalOutputLookup(func(terminalID string) (string, bool) {
		if terminalID != "term_123" {
			return "", false
		}
		return "go test ./...\nok", true
	})
	turn.setActivityCallback(func(activity Activity) {
		activities = append(activities, activity)
	})
	status := acp.ToolCallStatusCompleted
	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			ToolCallUpdate: &acp.SessionToolCallUpdate{
				ToolCallId: acp.ToolCallId("call_terminal"),
				Status:     acp.PatchSet(status),
				Kind:       acp.PatchSet(acp.ToolKindExecute),
				Content: acp.PatchSet([]acp.ToolCallContent{
					acp.ToolTerminalRef("term_123"),
				}),
			},
		},
	})

	if len(activities) != 1 {
		t.Fatalf("activities = %#v, want 1", activities)
	}
	if got := activities[0].Detail; got != "execute · 1 terminal, terminal output: go test ./... ok" {
		t.Fatalf("activity detail = %q", got)
	}
	if got := activities[0].ArtifactPreview; got != "go test ./...\nok" {
		t.Fatalf("artifact preview = %q", got)
	}
}

func TestACPTurnDecodesCommandBridgeToolActivityShape(t *testing.T) {
	var activities []Activity
	turn := newACPTurn(64*1024, nil)
	turn.setActivityCallback(func(activity Activity) {
		activities = append(activities, activity)
	})

	for _, raw := range []string{
		`{
			"sessionId": "session_1",
			"update": {
				"sessionUpdate": "tool_call",
				"toolCallId": "prompt-command-1",
				"title": "Run codex",
				"kind": "execute",
				"status": "in_progress",
				"rawInput": {
					"command": "codex exec hello",
					"cwd": "/work"
				}
			}
		}`,
		`{
			"sessionId": "session_1",
			"update": {
				"sessionUpdate": "tool_call_update",
				"toolCallId": "prompt-command-1",
				"title": "Run codex",
				"kind": "execute",
				"status": "completed",
				"rawInput": {
					"command": "codex exec hello",
					"cwd": "/work"
				},
				"content": [{
					"type": "content",
					"content": {
						"type": "text",
						"text": "stdout:\nchunk one chunk two"
					}
				}]
			}
		}`,
	} {
		var notification acp.SessionNotification
		if err := json.Unmarshal([]byte(raw), &notification); err != nil {
			t.Fatalf("decode raw command bridge notification: %v", err)
		}
		turn.recordUpdate(notification)
	}

	if len(activities) != 2 {
		t.Fatalf("activities = %#v, want command start + finish", activities)
	}
	if got := activities[0]; got.ID != "tool:prompt-command-1" ||
		got.Type != "tool_call" ||
		got.Status != "running" ||
		got.Kind != "execute" ||
		got.Title != "Run codex" ||
		got.Detail != "execute · codex exec hello" {
		t.Fatalf("start activity = %#v", got)
	}
	if got := activities[1]; got.ID != "tool:prompt-command-1" ||
		got.Type != "tool_call" ||
		got.Status != "completed" ||
		got.Kind != "execute" ||
		got.Title != "Run codex" ||
		got.Detail != "execute · codex exec hello · output: stdout: chunk one chunk two" ||
		got.ArtifactPreview != "stdout:\nchunk one chunk two" {
		t.Fatalf("finish activity = %#v", got)
	}
}

func TestACPTurnKeepsFullToolOutputPreview(t *testing.T) {
	var activities []Activity
	turn := newACPTurn(64*1024, nil)
	turn.setActivityCallback(func(activity Activity) {
		activities = append(activities, activity)
	})
	status := acp.ToolCallStatusCompleted
	longOutput := "line one\n" + strings.Repeat("x", 180) + "\nline three"
	turn.recordUpdate(acp.SessionNotification{
		SessionId: acp.SessionId("session_1"),
		Update: acp.SessionUpdate{
			ToolCallUpdate: &acp.SessionToolCallUpdate{
				ToolCallId: acp.ToolCallId("call_shell"),
				Status:     acp.PatchSet(status),
				Kind:       acp.PatchSet(acp.ToolKindExecute),
				Content: acp.PatchSet([]acp.ToolCallContent{
					acp.ToolContent(acp.TextBlock(longOutput)),
				}),
			},
		},
	})

	if len(activities) != 1 {
		t.Fatalf("activities = %#v, want 1", activities)
	}
	if strings.Contains(activities[0].Detail, "line three") {
		t.Fatalf("activity detail should stay summarized, got %q", activities[0].Detail)
	}
	if got := activities[0].ArtifactPreview; got != longOutput {
		t.Fatalf("artifact preview = %q, want full output", got)
	}
}

func installFakeACPExecutable(t *testing.T, name string) {
	t.Helper()
	switch name {
	case "codex-acp-adapter":
		setAdapterProcessOverrideForTest(t, "codex")
	case "claude-code-acp-adapter":
		setAdapterProcessOverrideForTest(t, "claude_code")
	}
	bin := filepath.Join(t.TempDir(), "bin")
	if err := os.Mkdir(bin, 0o755); err != nil {
		t.Fatalf("mkdir fake bin: %v", err)
	}
	exe := filepath.Join(bin, name)
	script := fmt.Sprintf(
		"#!/bin/sh\nHECATE_FAKE_ACP_AGENT=1 HECATE_FAKE_ACP_LOAD_SESSION_FAIL=%q HECATE_FAKE_ACP_NEW_SESSION_DELAY=%q HECATE_FAKE_ACP_NEW_SESSION_FS=%q HECATE_FAKE_ACP_COMMANDS_DELAY=%q HECATE_FAKE_ACP_MODELS=%q HECATE_FAKE_ACP_CONFIG_OPTIONS=%q HECATE_FAKE_ACP_SET_MODEL_ERROR=%q HECATE_FAKE_ACP_EXPECT_MCP_METHOD=%q HECATE_FAKE_ACP_EXPECT_MCP_JSON=%q HECATE_FAKE_ACP_AUTHENTICATE_FILE=%q HECATE_FAKE_ACP_AUTHENTICATE_ERROR=%q HECATE_FAKE_ACP_AUTHENTICATE_DELAY=%q HECATE_FAKE_ACP_LOGOUT_FILE=%q HECATE_FAKE_ACP_LOGOUT_ERROR=%q HECATE_FAKE_ACP_AUTH_FS=%q HECATE_FAKE_ACP_AUTH_AGENT_LOGIN=%q HECATE_FAKE_ACP_AUTH_AGENT_OTHER=%q HECATE_FAKE_ACP_AUTH_API_KEY=%q HECATE_FAKE_ACP_AUTH_TERMINAL=%q HECATE_FAKE_ACP_SUPPORTS_LOGOUT=%q HECATE_FAKE_ACP_CLOSE_UNSUPPORTED=%q HECATE_FAKE_ACP_CLOSE_FILE=%q HECATE_FAKE_ACP_DELETE_UNSUPPORTED=%q HECATE_FAKE_ACP_DELETE_FILE=%q HECATE_FAKE_ACP_INIT_FILE=%q HECATE_FAKE_ACP_PROMPT_IMAGE=%q HECATE_FAKE_ACP_PROMPT_EMBEDDED=%q HECATE_FAKE_ACP_PROMPT_CAPTURE=%q HECATE_FAKE_ACP_PROMPT_FILE_CAPTURE=%q HECATE_FAKE_ACP_NATIVE_SESSION_MISSING=%q HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE=%q HECATE_FAKE_ACP_REQUIRE_MARKER=%q exec %q -test.run '^TestFakeACPAgentProcess$'\n",
		os.Getenv("HECATE_FAKE_ACP_LOAD_SESSION_FAIL"),
		os.Getenv("HECATE_FAKE_ACP_NEW_SESSION_DELAY"),
		os.Getenv("HECATE_FAKE_ACP_NEW_SESSION_FS"),
		os.Getenv("HECATE_FAKE_ACP_COMMANDS_DELAY"),
		os.Getenv("HECATE_FAKE_ACP_MODELS"),
		os.Getenv("HECATE_FAKE_ACP_CONFIG_OPTIONS"),
		os.Getenv("HECATE_FAKE_ACP_SET_MODEL_ERROR"),
		os.Getenv("HECATE_FAKE_ACP_EXPECT_MCP_METHOD"),
		os.Getenv("HECATE_FAKE_ACP_EXPECT_MCP_JSON"),
		os.Getenv("HECATE_FAKE_ACP_AUTHENTICATE_FILE"),
		os.Getenv("HECATE_FAKE_ACP_AUTHENTICATE_ERROR"),
		os.Getenv("HECATE_FAKE_ACP_AUTHENTICATE_DELAY"),
		os.Getenv("HECATE_FAKE_ACP_LOGOUT_FILE"),
		os.Getenv("HECATE_FAKE_ACP_LOGOUT_ERROR"),
		os.Getenv("HECATE_FAKE_ACP_AUTH_FS"),
		os.Getenv("HECATE_FAKE_ACP_AUTH_AGENT_LOGIN"),
		os.Getenv("HECATE_FAKE_ACP_AUTH_AGENT_OTHER"),
		os.Getenv("HECATE_FAKE_ACP_AUTH_API_KEY"),
		os.Getenv("HECATE_FAKE_ACP_AUTH_TERMINAL"),
		os.Getenv("HECATE_FAKE_ACP_SUPPORTS_LOGOUT"),
		os.Getenv("HECATE_FAKE_ACP_CLOSE_UNSUPPORTED"),
		os.Getenv("HECATE_FAKE_ACP_CLOSE_FILE"),
		os.Getenv("HECATE_FAKE_ACP_DELETE_UNSUPPORTED"),
		os.Getenv("HECATE_FAKE_ACP_DELETE_FILE"),
		os.Getenv("HECATE_FAKE_ACP_INIT_FILE"),
		os.Getenv("HECATE_FAKE_ACP_PROMPT_IMAGE"),
		os.Getenv("HECATE_FAKE_ACP_PROMPT_EMBEDDED"),
		os.Getenv("HECATE_FAKE_ACP_PROMPT_CAPTURE"),
		os.Getenv("HECATE_FAKE_ACP_PROMPT_FILE_CAPTURE"),
		os.Getenv("HECATE_FAKE_ACP_NATIVE_SESSION_MISSING"),
		os.Getenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE"),
		os.Getenv("HECATE_FAKE_ACP_REQUIRE_MARKER"),
		os.Args[0],
	)
	if err := os.WriteFile(exe, []byte(script), 0o755); err != nil {
		t.Fatalf("write fake ACP executable: %v", err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
}

func setAdapterProcessOverrideForTest(t *testing.T, adapterID string) {
	t.Helper()
	raw := strings.TrimSpace(os.Getenv(adapterTestProcessOverridesEnv))
	for _, value := range strings.Split(raw, ",") {
		if strings.TrimSpace(value) == adapterID || strings.TrimSpace(value) == "all" {
			return
		}
	}
	if raw != "" {
		raw += ","
	}
	t.Setenv(adapterTestProcessOverridesEnv, raw+adapterID)
}

type fakeACPAgent struct {
	conn          atomic.Pointer[acp.AgentSideConnection]
	connReady     chan struct{}
	connReadyOnce sync.Once

	mu            sync.Mutex
	nextSessionID int
	sessions      map[string]*fakeACPSession
}

type fakeACPSession struct {
	turns           int
	cancel          context.CancelFunc
	cwd             string
	model           string
	mode            string
	lastPrompt      string
	lastPromptAlias string
}

type fakePromptFileCapture struct {
	SessionID            string   `json:"session_id"`
	URIs                 []string `json:"uris"`
	Contents             []string `json:"contents"`
	PreviousStageMissing bool     `json:"previous_stage_missing"`
}

func newFakeACPAgent() *fakeACPAgent {
	return &fakeACPAgent{connReady: make(chan struct{}), sessions: make(map[string]*fakeACPSession)}
}

func (a *fakeACPAgent) setConn(conn *acp.AgentSideConnection) {
	a.conn.Store(conn)
	a.connReadyOnce.Do(func() { close(a.connReady) })
}

func (a *fakeACPAgent) connection(ctx context.Context) (*acp.AgentSideConnection, error) {
	select {
	case <-a.connReady:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	conn := a.conn.Load()
	if conn == nil {
		return nil, errors.New("fake ACP connection is not initialized")
	}
	return conn, nil
}

func (a *fakeACPAgent) Authenticate(ctx context.Context, params acp.AuthenticateRequest) (acp.AuthenticateResponse, error) {
	if message := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_AUTHENTICATE_ERROR")); message != "" {
		return acp.AuthenticateResponse{}, fmt.Errorf("%s", message)
	}
	if delay, err := time.ParseDuration(os.Getenv("HECATE_FAKE_ACP_AUTHENTICATE_DELAY")); err == nil && delay > 0 {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return acp.AuthenticateResponse{}, ctx.Err()
		case <-timer.C:
		}
	}
	if err := a.checkAuthFilesystemCallbacks(ctx, "authenticate"); err != nil {
		return acp.AuthenticateResponse{}, err
	}
	if path := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_AUTHENTICATE_FILE")); path != "" {
		if err := os.WriteFile(path, []byte(params.MethodId+"\n"), 0o644); err != nil {
			return acp.AuthenticateResponse{}, err
		}
	}
	return acp.AuthenticateResponse{}, nil
}

func (a *fakeACPAgent) Logout(ctx context.Context, _ acp.LogoutRequest) (acp.LogoutResponse, error) {
	if message := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_LOGOUT_ERROR")); message != "" {
		return acp.LogoutResponse{}, fmt.Errorf("%s", message)
	}
	if err := a.checkAuthFilesystemCallbacks(ctx, "logout"); err != nil {
		return acp.LogoutResponse{}, err
	}
	if path := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_LOGOUT_FILE")); path != "" {
		if err := os.WriteFile(path, []byte("logout\n"), 0o644); err != nil {
			return acp.LogoutResponse{}, err
		}
	}
	return acp.LogoutResponse{}, nil
}

func (a *fakeACPAgent) checkAuthFilesystemCallbacks(ctx context.Context, operation string) error {
	if os.Getenv("HECATE_FAKE_ACP_AUTH_FS") != "1" {
		return nil
	}
	content := operation + " ok"
	path := "auth/" + operation + ".txt"
	conn, err := a.connection(ctx)
	if err != nil {
		return err
	}
	if _, err := conn.WriteTextFile(ctx, acp.WriteTextFileRequest{
		Path:    path,
		Content: content,
	}); err != nil {
		return fmt.Errorf("fake %s write_text_file: %w", operation, err)
	}
	read, err := conn.ReadTextFile(ctx, acp.ReadTextFileRequest{Path: path})
	if err != nil {
		return fmt.Errorf("fake %s read_text_file: %w", operation, err)
	}
	if read.Content != content {
		return fmt.Errorf("fake %s read_text_file = %q, want %s", operation, read.Content, content)
	}
	return nil
}

func (a *fakeACPAgent) Initialize(_ context.Context, params acp.InitializeRequest) (acp.InitializeResponse, error) {
	if path := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_INIT_FILE")); path != "" {
		raw, err := json.Marshal(map[string]any{"terminal": params.ClientCapabilities.Terminal})
		if err != nil {
			return acp.InitializeResponse{}, err
		}
		if err := os.WriteFile(path, raw, 0o644); err != nil {
			return acp.InitializeResponse{}, err
		}
	}
	authMethods := fakeACPAuthMethods()
	authCaps := acp.AgentAuthCapabilities{}
	if os.Getenv("HECATE_FAKE_ACP_SUPPORTS_LOGOUT") == "1" {
		authCaps.Logout = &acp.LogoutCapabilities{}
	}
	return acp.InitializeResponse{
		ProtocolVersion: acp.ProtocolVersionNumber,
		AgentInfo: &acp.Implementation{
			Name:    "fake-acp-agent",
			Title:   acp.Ptr("Fake ACP Agent"),
			Version: "0.0.0-test",
		},
		AgentCapabilities: acp.AgentCapabilities{
			Auth:        authCaps,
			LoadSession: true,
			PromptCapabilities: acp.PromptCapabilities{
				Image:           os.Getenv("HECATE_FAKE_ACP_PROMPT_IMAGE") == "1",
				EmbeddedContext: os.Getenv("HECATE_FAKE_ACP_PROMPT_EMBEDDED") == "1",
			},
			SessionCapabilities: acp.SessionCapabilities{
				Close:  &acp.SessionCloseCapabilities{},
				Delete: &acp.SessionDeleteCapabilities{},
			},
		},
		AuthMethods: authMethods,
	}, nil
}

func fakeACPAuthMethods() []acp.AuthMethod {
	var methods []acp.AuthMethod
	if os.Getenv("HECATE_FAKE_ACP_AUTH_AGENT_LOGIN") == "1" {
		description := "Run the agent's local login flow"
		methods = append(methods, acp.AuthMethod{
			Agent: &acp.AuthMethodAgent{
				Id:          ACPAuthMethodAgentLogin,
				Name:        "Agent login",
				Description: &description,
			},
		})
	}
	if os.Getenv("HECATE_FAKE_ACP_AUTH_AGENT_OTHER") == "1" {
		methods = append(methods, acp.AuthMethod{
			Agent: &acp.AuthMethodAgent{
				Id:   "browser-login",
				Name: "Browser login",
			},
		})
	}
	if os.Getenv("HECATE_FAKE_ACP_AUTH_API_KEY") == "1" {
		methods = append(methods, acp.AuthMethod{
			Agent: &acp.AuthMethodAgent{
				Id:   "api-key",
				Name: "API key",
			},
		})
	}
	if os.Getenv("HECATE_FAKE_ACP_AUTH_TERMINAL") == "1" {
		methods = append(methods, acp.AuthMethod{
			Terminal: &acp.AuthMethodTerminalInline{
				Id:   "terminal-login",
				Name: "Terminal login",
				Type: "terminal",
			},
		})
	}
	return methods
}

func (a *fakeACPAgent) NewSession(ctx context.Context, params acp.NewSessionRequest) (acp.NewSessionResponse, error) {
	if err := a.checkMCPServers("new", params.McpServers); err != nil {
		return acp.NewSessionResponse{}, err
	}
	if delay, err := time.ParseDuration(os.Getenv("HECATE_FAKE_ACP_NEW_SESSION_DELAY")); err == nil && delay > 0 {
		time.Sleep(delay)
	}
	if os.Getenv("HECATE_FAKE_ACP_NEW_SESSION_FS") == "1" {
		conn, err := a.connection(ctx)
		if err != nil {
			return acp.NewSessionResponse{}, err
		}
		if _, err := conn.WriteTextFile(ctx, acp.WriteTextFileRequest{
			Path:    "probe/fs.txt",
			Content: "probe ok",
		}); err != nil {
			return acp.NewSessionResponse{}, fmt.Errorf("fake new_session write_text_file: %w", err)
		}
		read, err := conn.ReadTextFile(ctx, acp.ReadTextFileRequest{Path: "probe/fs.txt"})
		if err != nil {
			return acp.NewSessionResponse{}, fmt.Errorf("fake new_session read_text_file: %w", err)
		}
		if read.Content != "probe ok" {
			return acp.NewSessionResponse{}, fmt.Errorf("fake new_session read_text_file = %q, want probe ok", read.Content)
		}
	}
	a.mu.Lock()
	a.nextSessionID++
	id := fmt.Sprintf("fake_session_%d_%d", os.Getpid(), a.nextSessionID)
	a.sessions[id] = &fakeACPSession{cwd: params.Cwd, model: "model-a", mode: "ask"}
	a.mu.Unlock()
	a.publishAvailableCommandsAfterDelay(acp.SessionId(id))
	return acp.NewSessionResponse{
		SessionId:     acp.SessionId(id),
		ConfigOptions: fakeACPConfigOptions("ask", "model-a"),
	}, nil
}

func (a *fakeACPAgent) LoadSession(_ context.Context, params acp.LoadSessionRequest) (acp.LoadSessionResponse, error) {
	if err := a.checkMCPServers("load", params.McpServers); err != nil {
		return acp.LoadSessionResponse{}, err
	}
	if os.Getenv("HECATE_FAKE_ACP_LOAD_SESSION_FAIL") == "1" {
		return acp.LoadSessionResponse{}, fmt.Errorf("fake persisted session %s not found", params.SessionId)
	}
	a.mu.Lock()
	a.sessions[string(params.SessionId)] = &fakeACPSession{cwd: params.Cwd, model: "model-a", mode: "ask"}
	a.mu.Unlock()
	a.publishAvailableCommandsAfterDelay(params.SessionId)
	return acp.LoadSessionResponse{
		ConfigOptions: fakeACPConfigOptions("ask", "model-a"),
	}, nil
}

func (a *fakeACPAgent) checkMCPServers(method string, servers []acp.McpServer) error {
	wantMethod := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_EXPECT_MCP_METHOD"))
	if wantMethod == "" {
		return nil
	}
	if wantMethod != method {
		return fmt.Errorf("unexpected ACP session method %q while expecting %q", method, wantMethod)
	}
	wantJSON := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_EXPECT_MCP_JSON"))
	got, err := json.Marshal(servers)
	if err != nil {
		return fmt.Errorf("marshal fake ACP MCP servers: %w", err)
	}
	if string(got) != wantJSON {
		return fmt.Errorf("ACP %s MCP servers = %s, want %s", method, got, wantJSON)
	}
	return nil
}

func (a *fakeACPAgent) publishAvailableCommandsAfterDelay(sessionID acp.SessionId) {
	delay, err := time.ParseDuration(os.Getenv("HECATE_FAKE_ACP_COMMANDS_DELAY"))
	if err != nil || delay <= 0 {
		return
	}
	go func() {
		time.Sleep(delay)
		ctx := context.Background()
		conn, err := a.connection(ctx)
		if err != nil {
			return
		}
		_ = conn.SessionUpdate(ctx, acp.SessionNotification{
			SessionId: sessionID,
			Update: acp.SessionUpdate{
				AvailableCommandsUpdate: &acp.SessionAvailableCommandsUpdate{
					SessionUpdate: "available_commands_update",
					AvailableCommands: []acp.AvailableCommand{
						{Name: "web", Description: "Search the web"},
						{Name: "plan", Description: "Create a plan"},
					},
				},
			},
		})
	}()
}

func (a *fakeACPAgent) Prompt(ctx context.Context, params acp.PromptRequest) (acp.PromptResponse, error) {
	session, err := a.session(params.SessionId)
	if err != nil {
		return acp.PromptResponse{}, err
	}
	if path := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_PROMPT_SESSION_CAPTURE")); path != "" {
		file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
		if err != nil {
			return acp.PromptResponse{}, err
		}
		_, writeErr := fmt.Fprintln(file, params.SessionId)
		closeErr := file.Close()
		if writeErr != nil {
			return acp.PromptResponse{}, writeErr
		}
		if closeErr != nil {
			return acp.PromptResponse{}, closeErr
		}
	}
	prompt := promptText(params.Prompt)
	if path := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_PROMPT_CAPTURE")); path != "" {
		raw, err := json.Marshal(params.Prompt)
		if err != nil {
			return acp.PromptResponse{}, err
		}
		if err := os.WriteFile(path, raw, 0o600); err != nil {
			return acp.PromptResponse{}, err
		}
	}
	if err := captureFakePromptFiles(params); err != nil {
		return acp.PromptResponse{}, err
	}
	if missing := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_NATIVE_SESSION_MISSING")); missing != "" && (missing == "*" || string(params.SessionId) == missing) {
		conn, connErr := a.connection(ctx)
		if connErr != nil {
			return acp.PromptResponse{}, connErr
		}
		toolCallID := acp.ToolCallId("prompt-command-missing-native")
		if err := conn.SessionUpdate(ctx, acp.SessionNotification{
			SessionId: params.SessionId,
			Update: acp.SessionUpdate{ToolCall: &acp.SessionUpdateToolCall{
				SessionUpdate: "tool_call",
				ToolCallId:    toolCallID,
				Title:         "Run claude",
				Kind:          acp.ToolKindExecute,
				Status:        acp.ToolCallStatusInProgress,
			}},
		}); err != nil {
			return acp.PromptResponse{}, err
		}
		failed := acp.ToolCallStatusFailed
		kind := acp.ToolKindExecute
		title := "Run claude"
		if err := conn.SessionUpdate(ctx, acp.SessionNotification{
			SessionId: params.SessionId,
			Update: acp.SessionUpdate{ToolCallUpdate: &acp.SessionToolCallUpdate{
				SessionUpdate: "tool_call_update",
				ToolCallId:    toolCallID,
				Title:         acp.PatchSet(title),
				Kind:          acp.PatchSet(kind),
				Status:        acp.PatchSet(failed),
			}},
		}); err != nil {
			return acp.PromptResponse{}, err
		}
		return acp.PromptResponse{}, &acp.RequestError{
			Code:    -32000,
			Message: "prompt command failed",
			Data:    testACPJSON(map[string]any{"errorKind": "native_session_missing"}),
		}
	}
	if marker := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_REQUIRE_MARKER")); marker != "" {
		if _, err := os.Stat(marker); err != nil {
			return acp.PromptResponse{}, fmt.Errorf("replacement prompt ran before persistence marker: %w", err)
		}
	}
	if prompt == "staged_error" {
		for _, block := range params.Prompt {
			if block.ResourceLink != nil {
				return acp.PromptResponse{}, fmt.Errorf("fake agent could not read %s", block.ResourceLink.Uri)
			}
		}
		return acp.PromptResponse{}, errors.New("fake agent staged resource link missing")
	}
	turnCtx, cancel := context.WithCancel(ctx)
	var promptAlias string
	for _, block := range params.Prompt {
		if block.ResourceLink != nil {
			promptAlias = block.ResourceLink.Uri
			break
		}
	}
	a.mu.Lock()
	session.turns++
	turn := session.turns
	session.cancel = cancel
	session.lastPrompt = prompt
	if promptAlias != "" {
		session.lastPromptAlias = promptAlias
	}
	a.mu.Unlock()
	defer cancel()
	conn, err := a.connection(turnCtx)
	if err != nil {
		return acp.PromptResponse{}, err
	}
	if releaseFile := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_PROMPT_RELEASE_FILE")); releaseFile != "" {
		ticker := time.NewTicker(10 * time.Millisecond)
		defer ticker.Stop()
		for {
			if _, err := os.Stat(releaseFile); err == nil {
				break
			} else if !errors.Is(err, os.ErrNotExist) {
				return acp.PromptResponse{}, err
			}
			select {
			case <-turnCtx.Done():
				return acp.PromptResponse{StopReason: acp.StopReasonCancelled}, nil
			case <-ticker.C:
			}
		}
	}

	if prompt == "wait" {
		if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
			SessionId: params.SessionId,
			Update:    acp.UpdateAgentMessageText("waiting"),
		}); err != nil {
			return acp.PromptResponse{}, err
		}
		<-turnCtx.Done()
		return acp.PromptResponse{StopReason: acp.StopReasonCancelled}, nil
	}
	if prompt == "ignore_cancel" {
		if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
			SessionId: params.SessionId,
			Update:    acp.UpdateAgentMessageText("waiting"),
		}); err != nil {
			return acp.PromptResponse{}, err
		}
		select {}
	}
	if prompt == "max_tokens" {
		if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
			SessionId: params.SessionId,
			Update:    acp.UpdateAgentMessageText("partial due to token limit"),
		}); err != nil {
			return acp.PromptResponse{}, err
		}
		return acp.PromptResponse{StopReason: acp.StopReasonMaxTokens}, nil
	}
	if strings.HasPrefix(prompt, "permission prompt") || strings.HasPrefix(prompt, "mcp permission prompt") {
		if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
			SessionId: params.SessionId,
			Update:    acp.UpdateAgentMessageText("waiting for permission"),
		}); err != nil {
			return acp.PromptResponse{}, err
		}
		req := fakeACPRequestPermission()
		if prompt == "permission prompt vibe" {
			update, permission := fakeVibePermission(params.SessionId)
			if err := conn.SessionUpdate(turnCtx, update); err != nil {
				return acp.PromptResponse{}, err
			}
			req = permission
		}
		if strings.HasPrefix(prompt, "mcp permission prompt") {
			req = fakeACPMCPRequestPermission()
		}
		resp, err := conn.RequestPermission(turnCtx, req)
		if err != nil {
			return acp.PromptResponse{}, err
		}
		switch {
		case resp.Outcome.Selected != nil:
			switch string(resp.Outcome.Selected.OptionId) {
			case "allow_once_id", "allow_always_id", "allow_once":
				if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
					SessionId: params.SessionId,
					Update:    acp.UpdateAgentMessageText("permission approved"),
				}); err != nil {
					return acp.PromptResponse{}, err
				}
				return acp.PromptResponse{StopReason: acp.StopReasonEndTurn}, nil
			case "reject_once_id", "reject_always_id":
				if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
					SessionId: params.SessionId,
					Update:    acp.UpdateAgentMessageText("permission rejected"),
				}); err != nil {
					return acp.PromptResponse{}, err
				}
				return acp.PromptResponse{StopReason: acp.StopReasonCancelled}, fmt.Errorf("permission rejected")
			default:
				return acp.PromptResponse{StopReason: acp.StopReasonCancelled}, fmt.Errorf("unexpected permission option %q", resp.Outcome.Selected.OptionId)
			}
		case resp.Outcome.Cancelled != nil:
			if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
				SessionId: params.SessionId,
				Update:    acp.UpdateAgentMessageText("permission cancelled"),
			}); err != nil {
				return acp.PromptResponse{}, err
			}
			return acp.PromptResponse{StopReason: acp.StopReasonCancelled}, nil
		default:
			return acp.PromptResponse{StopReason: acp.StopReasonCancelled}, fmt.Errorf("permission response missing outcome")
		}
	}
	if prompt == "terminal command" {
		cwd := session.cwd
		terminal, err := conn.CreateTerminal(turnCtx, acp.CreateTerminalRequest{
			SessionId: params.SessionId,
			Command:   "sh",
			Args:      []string{"-c", "printf 'terminal ok'; pwd > terminal-cwd.txt"},
			Cwd:       &cwd,
		})
		if err != nil {
			return acp.PromptResponse{}, err
		}
		if terminal.TerminalId != "" {
			defer func() {
				_, _ = conn.ReleaseTerminal(context.Background(), acp.ReleaseTerminalRequest{
					SessionId:  params.SessionId,
					TerminalId: terminal.TerminalId,
				})
			}()
		}
		wait, err := conn.WaitForTerminalExit(turnCtx, acp.WaitForTerminalExitRequest{
			SessionId:  params.SessionId,
			TerminalId: terminal.TerminalId,
		})
		if err != nil {
			return acp.PromptResponse{}, err
		}
		if wait.ExitCode == nil || *wait.ExitCode != 0 {
			return acp.PromptResponse{}, fmt.Errorf("terminal exit code = %v, want 0", wait.ExitCode)
		}
		output, err := conn.TerminalOutput(turnCtx, acp.TerminalOutputRequest{
			SessionId:  params.SessionId,
			TerminalId: terminal.TerminalId,
		})
		if err != nil {
			return acp.PromptResponse{}, err
		}
		status := acp.ToolCallStatusCompleted
		kind := acp.ToolKindExecute
		if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
			SessionId: params.SessionId,
			Update: acp.SessionUpdate{
				ToolCallUpdate: &acp.SessionToolCallUpdate{
					ToolCallId: acp.ToolCallId("terminal_ref"),
					Status:     acp.PatchSet(status),
					Kind:       acp.PatchSet(kind),
					Title:      acp.PatchSet("Terminal command"),
					Content: acp.PatchSet([]acp.ToolCallContent{
						acp.ToolTerminalRef(string(terminal.TerminalId)),
					}),
				},
			},
		}); err != nil {
			return acp.PromptResponse{}, err
		}
		if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
			SessionId: params.SessionId,
			Update:    acp.UpdateAgentMessageText("terminal output: " + strings.TrimSpace(output.Output)),
		}); err != nil {
			return acp.PromptResponse{}, err
		}
		return acp.PromptResponse{StopReason: acp.StopReasonEndTurn}, nil
	}
	if prompt == "terminal command no release" {
		cwd := session.cwd
		terminal, err := conn.CreateTerminal(turnCtx, acp.CreateTerminalRequest{
			SessionId: params.SessionId,
			Command:   "sh",
			Args:      []string{"-c", "trap 'printf closed > terminal-closed.txt; exit 0' TERM; printf 'terminal retained\n'; while :; do sleep 1; done"},
			Cwd:       &cwd,
		})
		if err != nil {
			return acp.PromptResponse{}, err
		}
		output, err := a.waitForTerminalOutput(turnCtx, params.SessionId, terminal.TerminalId, "terminal retained")
		if err != nil {
			return acp.PromptResponse{}, err
		}
		status := acp.ToolCallStatusCompleted
		kind := acp.ToolKindExecute
		if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
			SessionId: params.SessionId,
			Update: acp.SessionUpdate{
				ToolCallUpdate: &acp.SessionToolCallUpdate{
					ToolCallId: acp.ToolCallId("terminal_ref_unreleased"),
					Status:     acp.PatchSet(status),
					Kind:       acp.PatchSet(kind),
					Title:      acp.PatchSet("Terminal command"),
					Content: acp.PatchSet([]acp.ToolCallContent{
						acp.ToolTerminalRef(string(terminal.TerminalId)),
					}),
				},
			},
		}); err != nil {
			return acp.PromptResponse{}, err
		}
		if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
			SessionId: params.SessionId,
			Update:    acp.UpdateAgentMessageText("terminal output: " + strings.TrimSpace(output.Output)),
		}); err != nil {
			return acp.PromptResponse{}, err
		}
		return acp.PromptResponse{StopReason: acp.StopReasonEndTurn}, nil
	}

	if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
		SessionId: params.SessionId,
		Update:    acp.UpdateAgentMessageText(fmt.Sprintf("turn %d: %s", turn, prompt)),
	}); err != nil {
		return acp.PromptResponse{}, err
	}
	if err := conn.SessionUpdate(turnCtx, acp.SessionNotification{
		SessionId: params.SessionId,
		Update: acp.SessionUpdate{
			UsageUpdate: &acp.SessionUsageUpdate{
				SessionUpdate: "usage_update",
				Size:          200_000,
				Used:          int64(turn) * 10_000,
			},
		},
	}); err != nil {
		return acp.PromptResponse{}, err
	}
	return acp.PromptResponse{StopReason: acp.StopReasonEndTurn}, nil
}

func captureFakePromptFiles(params acp.PromptRequest) error {
	path := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_PROMPT_FILE_CAPTURE"))
	if path == "" {
		return nil
	}
	record := fakePromptFileCapture{SessionID: string(params.SessionId), PreviousStageMissing: true}
	if previous, err := os.ReadFile(path); err == nil {
		lines := strings.Split(strings.TrimSpace(string(previous)), "\n")
		if len(lines) > 0 && strings.TrimSpace(lines[len(lines)-1]) != "" {
			var prior fakePromptFileCapture
			if err := json.Unmarshal([]byte(lines[len(lines)-1]), &prior); err != nil {
				return fmt.Errorf("decode previous prompt file capture: %w", err)
			}
			for _, rawURI := range prior.URIs {
				stagedPath, err := fakePromptFilePath(rawURI)
				if err != nil {
					return err
				}
				if _, err := os.Stat(stagedPath); !errors.Is(err, os.ErrNotExist) {
					record.PreviousStageMissing = false
				}
			}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	for _, block := range params.Prompt {
		if block.ResourceLink == nil {
			continue
		}
		rawURI := block.ResourceLink.Uri
		stagedPath, err := fakePromptFilePath(rawURI)
		if err != nil {
			return err
		}
		body, err := os.ReadFile(stagedPath)
		if err != nil {
			return fmt.Errorf("read staged prompt file: %w", err)
		}
		record.URIs = append(record.URIs, rawURI)
		record.Contents = append(record.Contents, string(body))
	}
	file, err := os.OpenFile(path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	encodeErr := json.NewEncoder(file).Encode(record)
	closeErr := file.Close()
	if encodeErr != nil {
		return encodeErr
	}
	return closeErr
}

func fakePromptFilePath(rawURI string) (string, error) {
	parsed, err := url.Parse(rawURI)
	if err != nil || parsed.Scheme != "file" || parsed.Path == "" {
		return "", fmt.Errorf("invalid staged prompt file URI %q", rawURI)
	}
	return filepath.FromSlash(parsed.Path), nil
}

func (a *fakeACPAgent) waitForTerminalOutput(ctx context.Context, sessionID acp.SessionId, terminalID acp.TerminalId, want string) (acp.TerminalOutputResponse, error) {
	deadline := time.Now().Add(3 * time.Second)
	var last acp.TerminalOutputResponse
	conn, err := a.connection(ctx)
	if err != nil {
		return acp.TerminalOutputResponse{}, err
	}
	for time.Now().Before(deadline) {
		output, err := conn.TerminalOutput(ctx, acp.TerminalOutputRequest{
			SessionId:  sessionID,
			TerminalId: terminalID,
		})
		if err != nil {
			return acp.TerminalOutputResponse{}, err
		}
		last = output
		if strings.Contains(output.Output, want) {
			return output, nil
		}
		timer := time.NewTimer(20 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return acp.TerminalOutputResponse{}, ctx.Err()
		case <-timer.C:
		}
	}
	return last, fmt.Errorf("terminal output = %q, want %q before deadline", last.Output, want)
}

func fakeVibePermission(id acp.SessionId) (acp.SessionNotification, acp.RequestPermissionRequest) {
	tool := &acp.SessionUpdateToolCall{
		SessionUpdate: "tool_call", ToolCallId: "tool-1", Title: "Write README.md", Kind: acp.ToolKindEdit, Status: acp.ToolCallStatusPending,
		RawInput: testACPJSON(map[string]any{"path": "README.md"}),
	}
	notification := acp.SessionNotification{SessionId: id, Update: acp.SessionUpdate{ToolCall: tool}}
	request := acp.RequestPermissionRequest{
		SessionId: id, ToolCall: acp.ToolCallUpdate{ToolCallId: "tool-1"},
		Options: []acp.PermissionOption{
			{OptionId: "allow_always_permanent", Kind: acp.PermissionOptionKindAllowAlways, Name: "Always"},
			{OptionId: "allow_once", Kind: acp.PermissionOptionKindAllowOnce, Name: "Allow once"},
			{OptionId: "reject_once", Kind: acp.PermissionOptionKindRejectOnce, Name: "Deny"},
		},
	}
	return notification, request
}

func fakeACPRequestPermission() acp.RequestPermissionRequest {
	title := "Write file"
	kind := acp.ToolKindEdit
	return acp.RequestPermissionRequest{
		Options: []acp.PermissionOption{
			{OptionId: "allow_once_id", Kind: acp.PermissionOptionKindAllowOnce, Name: "Allow once"},
			{OptionId: "allow_always_id", Kind: acp.PermissionOptionKindAllowAlways, Name: "Allow always"},
			{OptionId: "reject_once_id", Kind: acp.PermissionOptionKindRejectOnce, Name: "Reject once"},
			{OptionId: "reject_always_id", Kind: acp.PermissionOptionKindRejectAlways, Name: "Reject always"},
		},
		ToolCall: acp.ToolCallUpdate{
			ToolCallId: acp.ToolCallId("permission-call"),
			Title:      acp.PatchSet(title),
			Kind:       acp.PatchSet(kind),
			RawInput:   acp.PatchSet(testACPJSON(map[string]any{"path": "README.md"})),
		},
	}
}

func fakeACPMCPRequestPermission() acp.RequestPermissionRequest {
	title := "docs/search"
	kind := acp.ToolKind("mcp")
	return acp.RequestPermissionRequest{
		Options: []acp.PermissionOption{
			{OptionId: "allow_once_id", Kind: acp.PermissionOptionKindAllowOnce, Name: "Allow once"},
			{OptionId: "reject_once_id", Kind: acp.PermissionOptionKindRejectOnce, Name: "Reject once"},
		},
		ToolCall: acp.ToolCallUpdate{
			ToolCallId: acp.ToolCallId("mcp-permission-call"),
			Title:      acp.PatchSet(title),
			Kind:       acp.PatchSet(kind),
			RawInput:   acp.PatchSet(testACPJSON(map[string]any{"server": "docs", "tool": "search", "query": "permissions"})),
		},
	}
}

func (a *fakeACPAgent) Cancel(_ context.Context, params acp.CancelNotification) error {
	session, err := a.session(params.SessionId)
	if err == nil && session.cancel != nil {
		session.cancel()
	}
	return nil
}

func (a *fakeACPAgent) CloseSession(_ context.Context, params acp.CloseSessionRequest) (acp.CloseSessionResponse, error) {
	if os.Getenv("HECATE_FAKE_ACP_CLOSE_UNSUPPORTED") == "1" {
		return acp.CloseSessionResponse{}, acp.NewMethodNotFound(acp.AgentMethodSessionClose)
	}
	if path := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_CLOSE_FILE")); path != "" {
		if err := os.WriteFile(path, []byte(string(params.SessionId)+"\n"), 0o644); err != nil {
			return acp.CloseSessionResponse{}, err
		}
	}
	return acp.CloseSessionResponse{}, nil
}

func (a *fakeACPAgent) DeleteSession(_ context.Context, params acp.DeleteSessionRequest) (acp.DeleteSessionResponse, error) {
	if os.Getenv("HECATE_FAKE_ACP_DELETE_UNSUPPORTED") == "1" {
		return acp.DeleteSessionResponse{}, acp.NewMethodNotFound(acp.AgentMethodSessionDelete)
	}
	if path := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_DELETE_FILE")); path != "" {
		if err := os.WriteFile(path, []byte(string(params.SessionId)+"\n"), 0o644); err != nil {
			return acp.DeleteSessionResponse{}, err
		}
	}
	return acp.DeleteSessionResponse{}, nil
}

func (a *fakeACPAgent) ListSessions(context.Context, acp.ListSessionsRequest) (acp.ListSessionsResponse, error) {
	return acp.ListSessionsResponse{}, acp.NewMethodNotFound(acp.AgentMethodSessionList)
}

func (a *fakeACPAgent) ResumeSession(context.Context, acp.ResumeSessionRequest) (acp.ResumeSessionResponse, error) {
	return acp.ResumeSessionResponse{}, acp.NewMethodNotFound(acp.AgentMethodSessionResume)
}

func (a *fakeACPAgent) SetSessionConfigOption(_ context.Context, params acp.SetSessionConfigOptionRequest) (acp.SetSessionConfigOptionResponse, error) {
	if params.ValueId == nil {
		return acp.SetSessionConfigOptionResponse{}, fmt.Errorf("unexpected config option request: %#v", params)
	}
	session, err := a.session(params.ValueId.SessionId)
	if err != nil {
		return acp.SetSessionConfigOptionResponse{}, err
	}
	configID := string(params.ValueId.ConfigId)
	value := string(params.ValueId.Value)
	switch configID {
	case "mode":
		if os.Getenv("HECATE_FAKE_ACP_CONFIG_OPTIONS") != "1" {
			return acp.SetSessionConfigOptionResponse{}, acp.NewMethodNotFound(acp.AgentMethodSessionSetConfigOption)
		}
		if value != "ask" && value != "auto" {
			return acp.SetSessionConfigOptionResponse{}, fmt.Errorf("mode %q not available", value)
		}
		a.mu.Lock()
		session.mode = value
		a.mu.Unlock()
	case "model":
		if os.Getenv("HECATE_FAKE_ACP_MODELS") != "1" {
			return acp.SetSessionConfigOptionResponse{}, acp.NewMethodNotFound(acp.AgentMethodSessionSetConfigOption)
		}
		if errMessage := strings.TrimSpace(os.Getenv("HECATE_FAKE_ACP_SET_MODEL_ERROR")); errMessage != "" {
			return acp.SetSessionConfigOptionResponse{}, fmt.Errorf("%s", errMessage)
		}
		if value != "model-a" && value != "model-b" {
			return acp.SetSessionConfigOptionResponse{}, fmt.Errorf("model %q not available", value)
		}
		a.mu.Lock()
		session.model = value
		a.mu.Unlock()
	default:
		return acp.SetSessionConfigOptionResponse{}, fmt.Errorf("unexpected config option request: %#v", params)
	}
	a.mu.Lock()
	mode := session.mode
	model := session.model
	lastPrompt := session.lastPrompt
	lastPromptAlias := session.lastPromptAlias
	a.mu.Unlock()
	if lastPrompt == "echo_alias_in_config_error" && lastPromptAlias != "" {
		return acp.SetSessionConfigOptionResponse{}, fmt.Errorf("config response referenced %s", lastPromptAlias)
	}
	options := fakeACPConfigOptions(mode, model)
	if lastPrompt == "echo_alias_in_config" && lastPromptAlias != "" {
		for _, option := range options {
			if option.Select != nil {
				option.Select.Name += " from " + lastPromptAlias
			}
		}
	}
	return acp.SetSessionConfigOptionResponse{
		ConfigOptions: options,
	}, nil
}

func (a *fakeACPAgent) SetSessionMode(context.Context, acp.SetSessionModeRequest) (acp.SetSessionModeResponse, error) {
	return acp.SetSessionModeResponse{}, acp.NewMethodNotFound(acp.AgentMethodSessionSetMode)
}

func (a *fakeACPAgent) session(id acp.SessionId) (*fakeACPSession, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	session := a.sessions[string(id)]
	if session == nil {
		return nil, fmt.Errorf("session %q not found", id)
	}
	return session, nil
}

func fakeACPConfigOptions(mode, model string) []acp.SessionConfigOption {
	var out []acp.SessionConfigOption
	if os.Getenv("HECATE_FAKE_ACP_CONFIG_OPTIONS") == "1" {
		options := acp.SessionConfigSelectOptionsUngrouped{
			{Value: acp.SessionConfigValueId("ask"), Name: "Ask"},
			{Value: acp.SessionConfigValueId("auto"), Name: "Auto"},
		}
		out = append(out, acp.SessionConfigOption{Select: &acp.SessionConfigOptionSelect{
			Id:           acp.SessionConfigId("mode"),
			Name:         "Mode",
			CurrentValue: acp.SessionConfigValueId(mode),
			Options:      acp.SessionConfigSelectOptions{Ungrouped: &options},
		}})
	}
	if os.Getenv("HECATE_FAKE_ACP_MODELS") == "1" {
		category := acp.SessionConfigOptionCategoryModel
		options := acp.SessionConfigSelectOptionsUngrouped{
			{Value: acp.SessionConfigValueId("model-a"), Name: "Model A"},
			{Value: acp.SessionConfigValueId("model-b"), Name: "Model B"},
		}
		out = append(out, acp.SessionConfigOption{Select: &acp.SessionConfigOptionSelect{
			Id:           acp.SessionConfigId("model"),
			Name:         "Model",
			Description:  acp.Ptr("Model selected through the agent's ACP session."),
			Category:     &category,
			CurrentValue: acp.SessionConfigValueId(model),
			Options:      acp.SessionConfigSelectOptions{Ungrouped: &options},
		}})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func promptText(blocks []acp.ContentBlock) string {
	var b strings.Builder
	for _, block := range blocks {
		if block.Text != nil {
			b.WriteString(block.Text.Text)
		}
	}
	return b.String()
}

func TestACPV2DisplayTerminalNeverEnablesCommandExecution(t *testing.T) {
	t.Setenv("HECATE_EXPERIMENTAL_ACP_V2", "1")
	t.Setenv(adapterTestProcessOverridesEnv, "")
	installFakeEmbeddedProviderCLI(t, "codex", filepath.Join(t.TempDir(), "prompt.txt"), "unused")
	manager := NewSessionManager()
	manager.SetTerminalSupportEnabled(true)
	t.Cleanup(func() { _ = manager.Shutdown(context.Background()) })
	_, err := manager.PrepareSession(t.Context(), PrepareSessionRequest{SessionID: "display", AdapterID: "codex", Workspace: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	manager.mu.Lock()
	defer manager.mu.Unlock()
	session := manager.sessions["display"]
	if session == nil || session.client.terminalsEnabled {
		t.Fatal("display-only session must not run client terminal commands")
	}
	if _, ok := session.conn.(*acpV2Connection); !ok {
		t.Fatal("wrong protocol")
	}
}
