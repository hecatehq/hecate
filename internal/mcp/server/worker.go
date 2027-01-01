package server

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"

	"github.com/hecatehq/hecate/internal/localruntime"
)

// ProjectWorker only forwards MCP messages to one local project route.
// The gateway owns the scoped catalog, authorization and claim transactions.
type ProjectWorker struct {
	client *GatewayClient
	path   string
}

func NewProjectWorker(baseURL, token, projectID, workerID string) (*ProjectWorker, error) {
	if !projectBotID.MatchString(projectID) || !projectBotID.MatchString(workerID) {
		return nil, errors.New("worker requires valid --project and --worker IDs")
	}
	origin, err := localruntime.Origin(baseURL)
	if err != nil {
		return nil, err
	}
	client := NewGatewayClient(origin)
	client.HTTPClient = localruntime.NewHTTPClient()
	client.SetRuntimeToken(token)
	return &ProjectWorker{client, "/hecate/v1/projects/" + projectID + "/workers/" + workerID + "/mcp"}, nil
}

func (p *ProjectWorker) Serve(ctx context.Context, in io.Reader, out io.Writer) error {
	// A stdio client may stay idle indefinitely. Interrupt a blocked read
	// when the host cancels the worker, even if the client keeps stdin open.
	if closer, ok := in.(io.Closer); ok {
		stop := context.AfterFunc(ctx, func() { _ = closer.Close() })
		defer stop()
	}
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 4096), 1<<20)
	enc := json.NewEncoder(out)
	for scanner.Scan() {
		if err := ctx.Err(); err != nil {
			return err
		}
		raw := json.RawMessage(scanner.Bytes())
		var req struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		var reply struct {
			Data json.RawMessage `json:"data"`
		}
		var response any
		switch {
		case !json.Valid(raw):
			response = workerError(nil, -32700, "Parse error")
		case json.Unmarshal(raw, &req) != nil || req.Method == "":
			response = workerError(nil, -32600, "Invalid request")
		case len(req.ID) == 0:
			// Stateless gateway. Notifications have no reply and cannot perform writes.
			continue
		case p.client.Post(ctx, p.path, raw, &reply) != nil || len(reply.Data) == 0:
			response = workerError(req.ID, -32603, "Project worker gateway unavailable or access denied")
		default:
			response = reply.Data
		}
		if err := enc.Encode(response); err != nil {
			return err
		}
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return scanner.Err()
}

func workerError(id json.RawMessage, code int, message string) any {
	return map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": code, "message": message}}
}
