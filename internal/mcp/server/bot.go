package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"

	"github.com/hecatehq/hecate/internal/localruntime"
	"github.com/hecatehq/hecate/internal/mcp"
)

// ProjectBot owns a separate, fixed registry. Operator tools, prompts and
// resources must never be attached to this connection.
type ProjectBot struct {
	server    *Server
	client    *GatewayClient
	projectID string
}

type projectBotStatus struct {
	ProjectID           string `json:"project_id"`
	ReviewFollowUpCount int    `json:"review_follow_up_count"`
	PendingHandoffCount int    `json:"pending_handoff_count"`
}

var projectBotID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$`)

func NewProjectBot(version, baseURL, token, projectID string) (*ProjectBot, error) {
	if !projectBotID.MatchString(projectID) {
		return nil, errors.New("pass --project with the project ID from the Hecate project URL")
	}
	origin, err := localruntime.Origin(baseURL)
	if err != nil {
		return nil, err
	}
	client := NewGatewayClient(origin)
	client.HTTPClient = localruntime.NewHTTPClient()
	client.SetRuntimeToken(token)
	srv := NewServer("hecate-project", version)
	srv.SetDescription("Read-only Hecate project counts. Call get_started for the guide.")
	bot := &ProjectBot{server: srv, client: client, projectID: projectID}
	bot.register("get_started", "Show the project guide, current counts and a suggested next step.", bot.guide)
	bot.register("get_project_status", "Refresh the counts of reviews needing follow-up and pending handoffs.", projectBotStatus.text)

	// The handshake contains only trusted, static capability descriptions.
	// Never cache project data or an authorization decision in instructions.
	var guide strings.Builder
	guide.WriteString("This read-only connection covers one Hecate project. It cannot read files or messages, change work, or approve actions.\n\n")
	guide.WriteString("Start with `get_started`. Call tools with an empty object `{}`.\n")
	for _, tool := range srv.tools.list() {
		fmt.Fprintf(&guide, "\n- `%s` — %s", tool.Name, tool.Description)
	}
	srv.instructions = guide.String()
	return bot, nil
}

func (b *ProjectBot) register(name, description string, render func(projectBotStatus) string) {
	b.server.RegisterTool(mcp.Tool{
		Name:        name,
		Description: description,
		InputSchema: json.RawMessage(`{"type":"object","properties":{},"additionalProperties":false}`),
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: mcp.BoolPtr(true), OpenWorldHint: mcp.BoolPtr(false)},
	}, func(ctx context.Context, args json.RawMessage) (mcp.CallToolResult, error) {
		var fields map[string]json.RawMessage
		if len(args) != 0 && (json.Unmarshal(args, &fields) != nil || fields == nil || len(fields) != 0) {
			return mcp.CallToolResult{}, errors.New("this tool takes no arguments. Call it with {}")
		}
		status, err := b.status(ctx)
		if err != nil {
			return mcp.CallToolResult{}, err
		}
		data, err := json.Marshal(status)
		if err != nil {
			return mcp.CallToolResult{}, err
		}
		return mcp.CallToolResult{Content: mcp.TextContent(render(status)), StructuredContent: data}, nil
	})
}

func (b *ProjectBot) Serve(ctx context.Context, in io.Reader, out io.Writer) error {
	return b.server.Serve(ctx, in, out)
}

// Preview uses the same authorized read and renderer as get_started.
func (b *ProjectBot) Preview(ctx context.Context) (string, error) {
	status, err := b.status(ctx)
	if err != nil {
		return "", err
	}
	return b.guide(status), nil
}

func (s projectBotStatus) text() string {
	return fmt.Sprintf("Project `%s`\n\n- Reviews needing follow-up — %d\n- Pending handoffs — %d", s.ProjectID, s.ReviewFollowUpCount, s.PendingHandoffCount)
}

func (b *ProjectBot) guide(s projectBotStatus) string {
	next := "Use `get_project_status` to check for new reviews or handoffs later."
	switch {
	case s.ReviewFollowUpCount > 0:
		next = "Open **Needs Attention** in Hecate to see which reviews need follow-up."
	case s.PendingHandoffCount > 0:
		next = "Open **Needs Attention** in Hecate to inspect the pending handoffs."
	}
	return "# Hecate project guide\n\n" + s.text() + "\n\n" + next + "\n\n" + b.server.instructions + "\n\nTry asking “Do any reviews or handoffs need my attention?”"
}

// Decode only the counters. Project names, attention rows and upstream error
// bodies can contain private text or instructions from another author.
func (b *ProjectBot) status(ctx context.Context) (projectBotStatus, error) {
	var empty projectBotStatus
	url := b.client.BaseURL + "/hecate/v1/projects/" + b.projectID + "/health"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return empty, errors.New("check the local Hecate runtime address")
	}
	resp, err := b.client.send(req)
	if err != nil {
		return empty, errors.New("cannot reach Hecate. Start the local runtime and check HECATE_BASE_URL")
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden:
		return empty, errors.New("project access denied. Ask the operator to check the local runtime credentials")
	case http.StatusNotFound:
		return empty, errors.New("project unavailable. Check the project ID and reconnect")
	default:
		return empty, errors.New("cannot read project status. Check the local Hecate runtime")
	}
	var health struct {
		Object string `json:"object"`
		Data   struct {
			ProjectID string `json:"project_id"`
			Summary   struct {
				Reviews  *int `json:"review_follow_up_count"`
				Handoffs *int `json:"pending_handoff_count"`
			} `json:"summary"`
		} `json:"data"`
	}
	const limit = 1 << 20
	raw, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil || len(raw) > limit || json.Unmarshal(raw, &health) != nil ||
		health.Object != "project_health" || health.Data.ProjectID != b.projectID {
		return empty, errors.New("could not verify the selected Hecate project")
	}
	counts := health.Data.Summary
	if counts.Reviews == nil || *counts.Reviews < 0 || counts.Handoffs == nil || *counts.Handoffs < 0 {
		return empty, errors.New("Hecate returned incomplete project counts")
	}
	return projectBotStatus{ProjectID: b.projectID, ReviewFollowUpCount: *counts.Reviews, PendingHandoffCount: *counts.Handoffs}, nil
}
