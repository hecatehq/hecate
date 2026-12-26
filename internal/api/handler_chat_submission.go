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
	_, message := dst.(*CreateChatMessageRequest)
	if err == nil && validChatSelections(body, message) && json.Unmarshal(body, dst) == nil {
		return true
	}
	WriteError(w, http.StatusBadRequest, errCodeInvalidRequest, "expected one chat request object with valid, unique routing fields")
	return false
}

func validSelectionKeys(body json.RawMessage) bool {
	return validChatSelections(body, false)
}

func validChatSelections(body json.RawMessage, allowDelegation bool) bool {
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
		for _, field := range []string{"teammate_id", "expected_membership_revision", "expected_execution_revision", "project_id", "agent_preset_id", "teammate_recall_token", "start_fresh", "expected_recall_task_id", "delegation_targets", "goal"} {
			if !strings.EqualFold(name, field) {
				continue
			}
			if seen[field] || name != field || bytes.Equal(value, []byte("null")) {
				return false
			}
			seen[field] = true
			if field == "goal" && (!allowDelegation || !validGoalCommand(value)) {
				return false
			}
			if field == "delegation_targets" {
				var targets []json.RawMessage
				if !allowDelegation || json.Unmarshal(value, &targets) != nil || len(targets) < 1 || len(targets) > 2 {
					return false
				}
				for _, target := range targets {
					var selection ChatDelegationTarget
					decoder := json.NewDecoder(bytes.NewReader(target))
					decoder.DisallowUnknownFields()
					if decoder.Decode(&selection) != nil || !validSelectionKeys(target) {
						return false
					}
				}
			}
		}
	}
	return true
}

func validGoalCommand(raw json.RawMessage) bool {
	d := json.NewDecoder(bytes.NewReader(raw))
	if token, err := d.Token(); err != nil || token != json.Delim('{') {
		return false
	}
	seen := map[string]bool{}
	var action string
	for d.More() {
		key, err := d.Token()
		field, ok := key.(string)
		var value string
		if err != nil || !ok || (field != "action" && field != "goal_id" && field != "expected_turn_id") ||
			seen[field] || d.Decode(&value) != nil || strings.TrimSpace(value) == "" || value != strings.TrimSpace(value) {
			return false
		}
		seen[field] = true
		if field == "action" {
			action = value
		}
	}
	return (action == "start" || (action == "continue" && seen["goal_id"])) && seen["goal_id"] == seen["expected_turn_id"]
}
