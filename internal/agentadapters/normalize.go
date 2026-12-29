package agentadapters

import (
	"encoding/json"
	"errors"
	"os/exec"
	"strings"

	acp "github.com/coder/acp-go-sdk"
	"github.com/hecatehq/hecate/internal/agentcontrols"
)

func normalizeOutput(adapterID, raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return ""
	}
	switch adapterID {
	case "codex":
		if normalized := normalizeJSONLines(raw); normalized != "" {
			return normalized
		}
	}
	return raw
}

func NormalizeOutput(adapterID, raw string) string {
	return normalizeOutput(adapterID, raw)
}

// DescribeTurnFailure separates recovery evidence from display text. A peer's
// stdout, stderr or JSON-looking prose must never select a recovery control.
func DescribeTurnFailure(adapterName string, err error) (string, agentcontrols.FailureKind) {
	// A second failure (e.g. private file cleanup) must not disappear behind
	// a setup suggestion for the first.
	var joined interface{ Unwrap() []error }
	if errors.As(err, &joined) {
		return "The coding agent reported multiple failures. Review the run diagnostics, including cleanup, before retrying.", ""
	}
	switch {
	case errors.Is(err, ErrExecutableTrustRequired):
		return "This coding agent needs approval. Open Connections, review the measured executable identity, and approve it before retrying.", agentcontrols.FailureAppUnapproved
	case errors.Is(err, ErrExecutableIdentityChanged), errors.Is(err, ErrExecutableTrustConflict):
		return "The coding agent changed after approval. Open Connections, review the new executable identity, and approve it again if expected.", agentcontrols.FailureAppChanged
	case errors.Is(err, ErrExecutableIdentityUnavailable), errors.Is(err, ErrExecutableIdentityRaced):
		return "Hecate could not verify the coding agent’s executable identity. Check the installation and refresh Connections before retrying.", agentcontrols.FailureAppUnavailable
	case errors.Is(err, exec.ErrNotFound):
		return "Hecate couldn't find " + adapterName + " on this runtime. Check its installation in Connections.", agentcontrols.FailureAppUnavailable
	case errors.Is(err, ErrRemoteCredentialRequired):
		return adapterName + " needs credentials on the remote runtime. Review the supported sign-in methods in Connections.", agentcontrols.FailureRemoteCredentialRequired
	case isNativeSessionMissingError(err), matchesMissingSession(err, -32603, "Prompt command failed"):
		return adapterName + " couldn't restore its conversation. Your Hecate transcript is still here. Start a new conversation with the coding agent.", agentcontrols.FailureNativeSessionMissing
	}
	// Command bridges also use -32000 for generic prompt failures. Require
	// the ACP auth response, not just its number or a substring of its data.
	var rpcErr *acp.RequestError
	if errors.As(err, &rpcErr) && rpcErr.Code == -32000 {
		if adapterName == "Mistral Vibe" && (rpcErr.Message == "Sign in to Mistral to continue." || rpcErr.Message == "Missing API key for mistral provider.") {
			return vibeSignInHint, agentcontrols.FailureAuthRequired
		}
		if adapterName == "Gemini CLI" && rpcErr.Message == "Gemini API key is missing or not configured." {
			return geminiSignInHint, agentcontrols.FailureAuthRequired
		}
		if rpcErr.Message == "Authentication required" {
			return adapterName + " requires sign-in. Check the agent's credentials in Connections, separate from Hecate's model provider keys.", agentcontrols.FailureAuthRequired
		}
	}
	return normalizeOtherError(adapterName, err), ""
}

func NormalizeError(adapterName string, err error) string {
	message, _ := DescribeTurnFailure(adapterName, err)
	return message
}

func normalizeOtherError(adapterName string, err error) string {
	if err == nil {
		return ""
	}
	raw := strings.TrimSpace(err.Error())
	if raw == "" {
		return ""
	}
	if adapterName == "Claude Code" && isAuthErrorText(raw) {
		return claudeCodeAuthErrorMessage()
	}
	parsed, ok := parseJSONRPCError(raw)
	if !ok {
		return raw
	}
	message := strings.TrimSpace(strings.TrimPrefix(parsed.Message, "Internal error:"))
	if strings.EqualFold(message, "Internal error") && parsed.DataText != "" {
		message = parsed.DataText
	}
	if message == "" {
		message = strings.TrimSpace(parsed.Message)
	}
	if message == "" && parsed.DataText != "" {
		message = parsed.DataText
	}
	if message == "" {
		message = raw
	}
	if adapterName == "" {
		adapterName = "Agent adapter"
	}
	if adapterName == "Claude Code" && isAuthErrorText(message) {
		return claudeCodeAuthErrorMessage()
	}
	if adapterName == "Grok Build" && strings.Contains(strings.ToLower(message), "no healthy upstream") {
		return adapterName + " error: " + message + ". Hecate is using Grok Build's ACP agent runtime; check Grok Build/xAI service health, the selected agent-mode model, or XAI_API_KEY/grok login."
	}
	if parsed.Data.ErrorKind == "native_session_missing" {
		return adapterName + " could not restore its native conversation. Hecate retries only after saving the replacement session. If the problem persists, start a new conversation with the coding agent."
	}
	if kind := parsed.Data.ErrorKind; kind != "" {
		return adapterName + " error (" + kind + "): " + message
	}
	return adapterName + " error: " + message
}

func isAuthErrorText(text string) bool {
	lower := strings.ToLower(text)
	return strings.Contains(lower, "authentication required") ||
		strings.Contains(lower, "not logged in") ||
		strings.Contains(lower, "please log in") ||
		strings.Contains(lower, "please login") ||
		strings.Contains(lower, "unauthenticated")
}

type jsonRPCErrorPayload struct {
	Message  string `json:"message"`
	DataText string
	Data     struct {
		ErrorKind string `json:"errorKind"`
	} `json:"data"`
}

func parseJSONRPCError(raw string) (jsonRPCErrorPayload, bool) {
	if payload, ok := parseJSONRPCErrorObject([]byte(raw)); ok {
		return payload, true
	}
	start := strings.Index(raw, "{")
	end := strings.LastIndex(raw, "}")
	if start < 0 || end <= start {
		return jsonRPCErrorPayload{}, false
	}
	return parseJSONRPCErrorObject([]byte(raw[start : end+1]))
}

func parseJSONRPCErrorObject(raw []byte) (jsonRPCErrorPayload, bool) {
	var wire struct {
		Message string          `json:"message"`
		Data    json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &wire); err != nil || strings.TrimSpace(wire.Message) == "" {
		return jsonRPCErrorPayload{}, false
	}
	payload := jsonRPCErrorPayload{Message: wire.Message}
	if len(wire.Data) > 0 && string(wire.Data) != "null" {
		var dataText string
		if err := json.Unmarshal(wire.Data, &dataText); err == nil {
			payload.DataText = strings.TrimSpace(dataText)
			return payload, true
		}
		_ = json.Unmarshal(wire.Data, &payload.Data)
	}
	return payload, true
}

func normalizeJSONLines(raw string) string {
	var out []string
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var value any
		if err := json.Unmarshal([]byte(line), &value); err != nil {
			continue
		}
		out = append(out, extractAgentText(value)...)
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

func extractAgentText(value any) []string {
	switch v := value.(type) {
	case string:
		text := strings.TrimSpace(v)
		if text == "" {
			return nil
		}
		return []string{text}
	case []any:
		var out []string
		for _, item := range v {
			out = append(out, extractAgentText(item)...)
		}
		return out
	case map[string]any:
		for _, key := range []string{"text", "content", "message", "output", "summary"} {
			if extracted := extractAgentText(v[key]); len(extracted) > 0 {
				return extracted
			}
		}
		for _, key := range []string{"delta", "item", "result", "response"} {
			if extracted := extractAgentText(v[key]); len(extracted) > 0 {
				return extracted
			}
		}
	}
	return nil
}
