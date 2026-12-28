//go:build e2e

package e2e

import (
	"context"
	"encoding/json"
	"net/http"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/mcp"
	"github.com/hecatehq/hecate/internal/mcp/client"
)

func TestMCPBot_ProjectGuideE2E(t *testing.T) {
	baseURL := gatewayServer(t, "HECATE_BACKEND=sqlite")
	projects := baseURL + "/hecate/v1/projects"
	const privateName = "private-project-marker"
	id := postJSONDecodeStatus[e2eProjectResponse](t, projects, `{"name":"`+privateName+`"}`, http.StatusCreated).Data.ID
	if id == "" {
		t.Fatal("created project has no ID")
	}

	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	bot := func(args ...string) *exec.Cmd {
		cmd := exec.CommandContext(ctx, hecateBinary(t), append([]string{"mcp", "bot", "--project", id}, args...)...)
		cmd.Env = []string{"HECATE_BASE_URL=" + baseURL}
		return cmd
	}
	out, err := bot("--preview").Output()
	if err != nil {
		t.Fatalf("preview: %v", err)
	}
	preview := strings.TrimSpace(string(out))
	if !strings.Contains(preview, id) || strings.Contains(preview, privateName) {
		t.Fatal("preview omitted the selected project ID or included private project text")
	}

	transport, err := client.NewStdioTransport(bot())
	if err != nil {
		t.Fatal(err)
	}
	c := client.New(transport, mcp.ClientInfo{Name: "guide-test", Version: "1"})
	defer c.Close()
	init, err := c.Initialize(ctx)
	if err != nil {
		t.Fatal(err)
	}
	tools, err := c.ListTools(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if len(tools) != 2 || tools[0].Name != "get_project_status" || tools[1].Name != "get_started" {
		t.Fatalf("unexpected tools: %v", tools)
	}
	for _, tool := range tools {
		if !strings.Contains(init.Instructions, tool.Name) || !strings.Contains(init.Instructions, tool.Description) {
			t.Fatalf("initialize instructions do not document %s", tool.Name)
		}
	}
	if !strings.Contains(preview, init.Instructions) || strings.Contains(init.Instructions, id) {
		t.Fatal("instructions must match the preview without live data")
	}
	guide, err := c.CallTool(ctx, "get_started", json.RawMessage(`{}`))
	if err != nil || guide.IsError || len(guide.Content) != 1 || strings.TrimSpace(guide.Content[0].Text) != preview {
		t.Fatalf("get_started did not match the operator preview: %v", err)
	}

	// Keep the same stdio connection. A deleted project must invalidate both reads.
	req, err := http.NewRequestWithContext(ctx, http.MethodDelete, projects+"/"+id, nil)
	if err != nil {
		t.Fatal(err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("delete project: HTTP %d", resp.StatusCode)
	}
	for _, tool := range tools {
		result, err := c.CallTool(ctx, tool.Name, json.RawMessage(`{}`))
		if err != nil || !result.IsError {
			t.Fatalf("%s after project deletion: want tool error, got %+v, %v", tool.Name, result, err)
		}
	}
}
