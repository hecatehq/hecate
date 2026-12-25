package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"strings"
)

// encoding/json merges repeated keys and turns null into an absent pointer.
// Check routing fields before binding to keep selections unambiguous without
// changing how existing clients' extra fields (e.g. preset snapshots) are ignored.
func decodeChatSubmission(w http.ResponseWriter, r *http.Request, dst any) bool {
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxInferenceRequestBodyBytes))
	if err == nil && validSelectionKeys(body) && json.Unmarshal(body, dst) == nil {
		return true
	}
	WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "expected one chat request object with valid, unique routing fields")
	return false
}

func validSelectionKeys(body json.RawMessage) bool {
	d := json.NewDecoder(bytes.NewReader(body))
	if start, err := d.Token(); err != nil || start != json.Delim('{') {
		return false
	}
	seen := make(map[string]bool)
	for d.More() {
		key, err := d.Token()
		name, ok := key.(string)
		if err != nil || !ok {
			return false
		}
		var value json.RawMessage
		if d.Decode(&value) != nil {
			return false
		}
		for _, field := range []string{"teammate_id", "expected_membership_revision", "expected_execution_revision", "project_id", "agent_preset_id", "teammate_recall_token", "start_fresh", "expected_recall_task_id"} {
			if !strings.EqualFold(name, field) {
				continue
			}
			if seen[field] || name != field || bytes.Equal(value, []byte("null")) {
				return false
			}
			seen[field] = true
		}
	}
	return true
}
