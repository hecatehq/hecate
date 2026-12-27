package agentadapters

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"

	acp "github.com/coder/acp-go-sdk"
	v2 "github.com/hecatehq/acp-adapter-kit/acp/v2"
)

type v2AgentCapabilities struct {
	stdio, http, additionalDirectories, system, override bool
	title, delete, options, authStatus                   bool
	login                                                map[acp.AuthMethodId]bool
}

func v2Fields(raw json.RawMessage) map[string]json.RawMessage {
	var fields map[string]json.RawMessage
	_ = json.Unmarshal(raw, &fields)
	return fields
}
func v2String(raw json.RawMessage) string { var s string; _ = json.Unmarshal(raw, &s); return s }

func (c *acpV2Connection) Initialize(ctx context.Context, p acp.InitializeRequest) (acp.InitializeResponse, error) {
	info := p.ClientInfo
	if info == nil {
		info = &acp.Implementation{Name: "hecate", Version: "alpha"}
	}
	reply, err := acp.SendRequest[v2.InitializeResponse](c.conn, ctx, "initialize", map[string]any{"protocolVersion": 2, "info": info, "capabilities": map[string]any{}})
	if err != nil {
		return acp.InitializeResponse{}, err
	}
	if reply.ProtocolVersion != 2 || reply.Info.Name == "" || reply.Info.Version == "" {
		return acp.InitializeResponse{}, errors.New("invalid ACP v2 initialization")
	}
	session := v2Fields(reply.Capabilities["session"])
	if session == nil {
		return acp.InitializeResponse{}, errors.New("ACP v2 agent lacks session support")
	}
	mcp, prompt := v2Fields(session["mcp"]), v2Fields(session["prompt"])
	system := v2Fields(session["systemPrompt"])
	feature := v2AgentCapabilities{
		stdio: isV2SupportMarker(mcp["stdio"]), http: isV2SupportMarker(mcp["http"]),
		additionalDirectories: isV2SupportMarker(session["additionalDirectories"]),
		system:                system != nil, override: isV2SupportMarker(v2Fields(system["mode"])["override"]),
		title: isV2SupportMarker(session["title"]), delete: isV2SupportMarker(session["delete"]), options: isV2SupportMarker(session["options"]),
		authStatus: isV2SupportMarker(v2Fields(reply.Capabilities["auth"])["status"]), login: map[acp.AuthMethodId]bool{},
	}
	result := acp.InitializeResponse{ProtocolVersion: 2, AgentInfo: &acp.Implementation{Name: reply.Info.Name, Version: reply.Info.Version, Title: reply.Info.Title}}
	for _, raw := range reply.AuthMethods {
		var method struct {
			Type        string
			MethodID    acp.AuthMethodId
			Name        string
			Description *string
		}
		if json.Unmarshal(raw, &method) != nil || method.Type != "agent" || method.MethodID == "" || method.Name == "" || feature.login[method.MethodID] {
			continue
		}
		feature.login[method.MethodID] = true
		result.AuthMethods = append(result.AuthMethods, acp.AuthMethod{Agent: &acp.AuthMethodAgent{Id: method.MethodID, Name: method.Name, Description: method.Description}})
	}
	caps := &result.AgentCapabilities
	if len(feature.login) > 0 {
		caps.Auth.Logout = &acp.LogoutCapabilities{}
	}
	if feature.authStatus {
		caps.Auth.Status = &acp.AuthStatusCapabilities{}
	}
	caps.McpCapabilities.Http = feature.http
	caps.PromptCapabilities = acp.PromptCapabilities{Audio: isV2SupportMarker(prompt["audio"]), Image: isV2SupportMarker(prompt["image"]), EmbeddedContext: isV2SupportMarker(prompt["embeddedContext"])}
	// This projects the v2 baseline for existing Hecate controls. The peer
	// still owns session IDs only within the lifetime of its server process.
	caps.LoadSession = true
	s := &caps.SessionCapabilities
	s.List = &acp.SessionListCapabilities{}
	s.Resume = &acp.SessionResumeCapabilities{}
	s.Close = &acp.SessionCloseCapabilities{}
	if feature.additionalDirectories {
		s.AdditionalDirectories = &acp.SessionAdditionalDirectoriesCapabilities{}
	}
	if feature.delete {
		s.Delete = &acp.SessionDeleteCapabilities{}
	}
	if feature.title {
		s.Title = &acp.SessionTitleCapabilities{}
	}
	if feature.options {
		s.Options = &acp.SessionOptionsCapabilities{}
	}
	if feature.system {
		s.SystemPrompt = &acp.SessionSystemPromptCapabilities{Mode: &acp.SessionSystemPromptModeCapabilities{}}
		if feature.override {
			s.SystemPrompt.Mode.Override = &acp.SessionSystemPromptOverrideCapabilities{}
		}
	}
	c.mu.Lock()
	c.caps = feature
	c.mu.Unlock()
	return result, nil
}

func (c *acpV2Connection) recordAuth(raw json.RawMessage) string {
	state := v2String(v2Fields(raw)["state"])
	switch state {
	case "authenticated", "unauthenticated", "not_required":
	default:
		state = "unknown"
	}
	c.mu.Lock()
	if c.caps.authStatus {
		c.authState = state
	}
	c.mu.Unlock()
	return state
}

func (c *acpV2Connection) AuthStatus(ctx context.Context) (string, error) {
	if !c.caps.authStatus {
		return "", acp.NewMethodNotFound("auth/status")
	}
	raw, err := acp.SendRequest[json.RawMessage](c.conn, ctx, "auth/status", struct{}{})
	if err != nil {
		return "", err
	}
	return c.recordAuth(raw), nil
}

func (c *acpV2Connection) Authenticate(ctx context.Context, p acp.AuthenticateRequest) (acp.AuthenticateResponse, error) {
	if !c.caps.login[p.MethodId] {
		return acp.AuthenticateResponse{}, acp.NewMethodNotFound("auth/login")
	}
	return acp.SendRequest[acp.AuthenticateResponse](c.conn, ctx, "auth/login", map[string]any{"methodId": p.MethodId})
}
func (c *acpV2Connection) Logout(ctx context.Context, _ acp.LogoutRequest) (acp.LogoutResponse, error) {
	if len(c.caps.login) == 0 {
		return acp.LogoutResponse{}, acp.NewMethodNotFound("auth/logout")
	}
	return acp.SendRequest[acp.LogoutResponse](c.conn, ctx, "auth/logout", struct{}{})
}

func (c *acpV2Connection) setupParams(p any) (map[string]json.RawMessage, error) {
	raw, err := json.Marshal(p)
	if err != nil {
		return nil, err
	}
	f := v2Fields(raw)
	if len(f) == 0 {
		return nil, errors.New("invalid session setup")
	}
	if _, ok := f["additionalDirectories"]; ok && !c.caps.additionalDirectories {
		return nil, errors.New("ACP agent lacks additional directory support")
	}
	if system := v2Fields(f["systemPrompt"]); system != nil {
		mode := v2String(system["mode"])
		if !c.caps.system || (mode != "append" && !(mode == "override" && c.caps.override)) {
			return nil, errors.New("unsupported ACP system prompt mode")
		}
	}
	if raw, ok := f["configOptions"]; ok {
		if !c.caps.options {
			return nil, errors.New("ACP v2 agent lacks initial configuration support")
		}
		var opts []map[string]json.RawMessage
		if json.Unmarshal(raw, &opts) != nil {
			return nil, errors.New("invalid config options")
		}
		for _, opt := range opts {
			if opt == nil {
				return nil, errors.New("empty config option")
			}
			if _, ok := opt["type"]; !ok {
				opt["type"] = json.RawMessage(`"id"`)
			}
		}
		f["configOptions"], _ = json.Marshal(opts)
	}
	if raw, ok := f["mcpServers"]; ok {
		var servers []map[string]json.RawMessage
		if json.Unmarshal(raw, &servers) != nil {
			return nil, errors.New("invalid MCP setup")
		}
		for _, server := range servers {
			if server == nil {
				return nil, errors.New("empty MCP server")
			}
			switch v2String(server["type"]) {
			case "", "stdio":
				if !c.caps.stdio || !filepath.IsAbs(v2String(server["command"])) {
					return nil, errors.New("ACP v2 requires supported stdio MCP with an absolute executable")
				}
				server["type"] = json.RawMessage(`"stdio"`)
			case "http":
				if !c.caps.http {
					return nil, errors.New("ACP v2 agent lacks HTTP MCP support")
				}
			default:
				return nil, errors.New("unsupported ACP v2 MCP transport")
			}
		}
		f["mcpServers"], _ = json.Marshal(servers)
	}
	return f, nil
}

func (c *acpV2Connection) NewSession(ctx context.Context, p acp.NewSessionRequest) (r acp.NewSessionResponse, err error) {
	err = c.setup(ctx, "session/new", p, false, &r)
	return
}
func (c *acpV2Connection) LoadSession(ctx context.Context, p acp.LoadSessionRequest) (r acp.LoadSessionResponse, err error) {
	err = c.setup(ctx, "session/resume", p, true, &r)
	return
}
func (c *acpV2Connection) ResumeSession(ctx context.Context, p acp.ResumeSessionRequest) (r acp.ResumeSessionResponse, err error) {
	err = c.setup(ctx, "session/resume", p, false, &r)
	return
}

func (c *acpV2Connection) setup(ctx context.Context, method string, params any, replay bool, target any) error {
	c.setupMu.Lock()
	defer c.setupMu.Unlock()
	fields, err := c.setupParams(params)
	if err != nil {
		return err
	}
	id := v2String(fields["sessionId"])
	if method == "session/resume" && id == "" {
		return errors.New("missing ACP v2 session ID")
	}
	if replay {
		fields["replayFrom"] = json.RawMessage(`{"type":"start"}`)
	}
	if err = c.beginSetup(id, replay); err != nil {
		return err
	}
	c.catalogMu.Lock()
	revision := c.catalogRevision
	c.catalogMu.Unlock()
	raw, err := acp.SendRequest[json.RawMessage](c.conn, ctx, method, fields)
	reply := v2Fields(raw)
	if id == "" {
		id = v2String(reply["sessionId"])
	}
	syncErr := c.endSetup(ctx, id, err == nil)
	if err != nil {
		return err
	}
	if syncErr != nil {
		return syncErr
	}
	converted, err := projectV2ConfigReply(raw)
	if err != nil {
		return err
	}
	if err = json.Unmarshal(converted, target); err != nil {
		return err
	}
	// The SDK waits for all earlier notifications, but an asynchronous command
	// discovery update may already have followed the response as well. If the
	// catalog changed during setup, obtain the latest snapshot when supported.
	c.catalogMu.Lock()
	changed := revision != c.catalogRevision
	revision = c.catalogRevision
	c.catalogMu.Unlock()
	if changed && c.caps.options {
		latest, err := acp.SendRequest[json.RawMessage](c.conn, ctx, "session/options", map[string]any{"cwd": fields["cwd"], "sessionId": id})
		if err == nil {
			reply = v2Fields(latest)
		}
	}
	return c.publishCommands(ctx, id, reply["availableCommands"], &revision)
}

func (c *acpV2Connection) ListSessions(ctx context.Context, p acp.ListSessionsRequest) (acp.ListSessionsResponse, error) {
	return acp.SendRequest[acp.ListSessionsResponse](c.conn, ctx, "session/list", p)
}
func (c *acpV2Connection) SessionOptions(ctx context.Context, p acp.UnstableSessionOptionsRequest) ([]acp.SessionConfigOption, []acp.AvailableCommand, error) {
	if !c.caps.options {
		return nil, nil, acp.NewMethodNotFound("session/options")
	}
	if p.SessionId != nil && c.isChild(string(*p.SessionId)) {
		return nil, nil, errors.New("child session options are unavailable")
	}
	fields, err := c.setupParams(p)
	if err != nil {
		return nil, nil, err
	}
	raw, err := acp.SendRequest[json.RawMessage](c.conn, ctx, "session/options", fields)
	if err != nil {
		return nil, nil, err
	}
	converted, err := projectV2ConfigReply(raw)
	if err != nil {
		return nil, nil, err
	}
	var res acp.UnstableSessionOptionsResponse
	if err = json.Unmarshal(converted, &res); err != nil {
		return nil, nil, err
	}
	return res.ConfigOptions, v2Commands(v2Fields(raw)["availableCommands"]), nil
}
func (c *acpV2Connection) SetSessionTitle(ctx context.Context, p acp.UnstableSetSessionTitleRequest) (acp.UnstableSetSessionTitleResponse, error) {
	if !c.caps.title || c.isChild(string(p.SessionId)) {
		return acp.UnstableSetSessionTitleResponse{}, acp.NewMethodNotFound("session/set_title")
	}
	return acp.SendRequest[acp.UnstableSetSessionTitleResponse](c.conn, ctx, "session/set_title", p)
}
func (c *acpV2Connection) DeleteSession(ctx context.Context, p acp.DeleteSessionRequest) (acp.DeleteSessionResponse, error) {
	id := string(p.SessionId)
	if !c.caps.delete || c.isChild(id) {
		return acp.DeleteSessionResponse{}, acp.NewMethodNotFound("session/delete")
	}
	r, err := acp.SendRequest[acp.DeleteSessionResponse](c.conn, ctx, "session/delete", p)
	return r, c.finishRemoval(id, err)
}
func (c *acpV2Connection) CloseSession(ctx context.Context, p acp.CloseSessionRequest) (acp.CloseSessionResponse, error) {
	id := string(p.SessionId)
	if c.isChild(id) {
		return acp.CloseSessionResponse{}, errors.New("cannot close a child session")
	}
	r, err := acp.SendRequest[acp.CloseSessionResponse](c.conn, ctx, "session/close", p)
	return r, c.finishRemoval(id, err)
}

// Close and delete are idempotent. A missing-session response confirms the
// requested end state only for the exact ID that we asked to remove.
func (c *acpV2Connection) finishRemoval(id string, err error) error {
	if err != nil {
		var rpc *acp.RequestError
		if !errors.As(err, &rpc) || rpc.Code != -32002 || id == "" || v2String(v2Fields(rpc.Data)["sessionId"]) != id {
			return err
		}
	}
	c.updateMu.Lock()
	defer c.updateMu.Unlock()
	c.forget(id)
	return nil
}

func v2Commands(raw json.RawMessage) []acp.AvailableCommand {
	var items []json.RawMessage
	_ = json.Unmarshal(raw, &items)
	commands := make([]acp.AvailableCommand, 0, len(items))
	for _, item := range items {
		f := v2Fields(item)
		if v2String(f["type"]) != "command" || v2String(f["name"]) == "" {
			continue
		}
		command := acp.AvailableCommand{Name: v2String(f["name"]), Description: v2String(f["description"])}
		if input := v2Fields(f["input"]); v2String(input["type"]) == "text" {
			command.Input = &acp.AvailableCommandInput{Unstructured: &acp.UnstructuredCommandInput{Hint: v2String(input["hint"])}}
		}
		commands = append(commands, command)
	}
	return commands
}

func (c *acpV2Connection) publishCommands(ctx context.Context, id string, raw json.RawMessage, expected *uint64) error {
	c.catalogMu.Lock()
	defer c.catalogMu.Unlock()
	if expected != nil && *expected != c.catalogRevision {
		return nil
	}
	c.catalogRevision++
	return c.client.SessionUpdate(ctx, acp.SessionNotification{SessionId: acp.SessionId(id), Update: acp.SessionUpdate{AvailableCommandsUpdate: &acp.SessionAvailableCommandsUpdate{SessionUpdate: "available_commands_update", AvailableCommands: v2Commands(raw)}}})
}

func projectV2ConfigReply(raw json.RawMessage) (json.RawMessage, error) {
	fields := v2Fields(raw)
	if fields == nil {
		return nil, fmt.Errorf("invalid ACP setup reply")
	}
	var options []map[string]json.RawMessage
	if value, ok := fields["configOptions"]; ok {
		if err := json.Unmarshal(value, &options); err != nil {
			return nil, err
		}
	}
	supported := make([]map[string]json.RawMessage, 0, len(options))
	for _, option := range options {
		switch v2String(option["type"]) {
		case "select":
			var choices []map[string]json.RawMessage
			if err := json.Unmarshal(option["options"], &choices); err != nil {
				return nil, err
			}
			for _, choice := range choices {
				if group, ok := choice["groupId"]; ok {
					choice["group"] = group
					delete(choice, "groupId")
				}
			}
			option["options"], _ = json.Marshal(choices)
		case "boolean":
		default:
			continue
		}
		option["id"] = option["configId"]
		delete(option, "configId")
		supported = append(supported, option)
	}
	fields["configOptions"], _ = json.Marshal(supported)
	return json.Marshal(fields)
}
