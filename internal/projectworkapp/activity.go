package projectworkapp

import (
	"fmt"
	"strings"

	"github.com/hecatehq/hecate/internal/projectwork"
)

type ActivityLinkedChat struct {
	ID           string
	Status       string
	LatestRole   string
	LatestStatus string
	LatestError  string
	MessageCount int
	Missing      bool
}

type ActivityAssignmentInput struct {
	Status        string
	DriverKind    string
	Started       bool
	ClaimExpired  bool
	Execution     *AssignmentExecutionSummary
	ExecutionRef  *AssignmentExecutionRef
	LinkedChat    *ActivityLinkedChat
	ArtifactCount int
}

type ActivityAssignmentState struct {
	Status         string
	BlockingSignal string
	StatusSummary  string
	LinkedTaskID   string
	LinkedRunID    string
	LinkedChatID   string
	Bucket         string
}

func ProjectActivityAssignmentState(input ActivityAssignmentInput) ActivityAssignmentState {
	status := strings.TrimSpace(ProjectActivityProjectedStatus(input))
	if status == "" {
		status = "unknown"
	}
	signal := ProjectActivityBlockingSignal(input)
	return ActivityAssignmentState{
		Status:         status,
		BlockingSignal: signal,
		StatusSummary:  ProjectActivityStatusSummary(input, signal),
		LinkedTaskID:   activityExecutionTaskID(input),
		LinkedRunID:    activityExecutionRunID(input),
		LinkedChatID:   activityExecutionChatID(input),
		Bucket:         ProjectActivityBucket(signal),
	}
}

func ProjectActivityBucket(signal string) string {
	switch strings.TrimSpace(signal) {
	case "claim_expired", "awaiting_review", "awaiting_approval", "failed", "cancelled", "not_started", "stale_unknown":
		return "blocked"
	case "completed":
		return "completed"
	case "running":
		return "active"
	default:
		return "active"
	}
}

func ProjectActivityBlockingSignal(input ActivityAssignmentInput) string {
	if input.LinkedChat != nil && input.LinkedChat.Missing {
		return "stale_unknown"
	}
	status := strings.TrimSpace(ProjectActivityProjectedStatus(input))
	switch status {
	case projectwork.AssignmentStatusClaimed:
		if input.ClaimExpired {
			return "claim_expired"
		}
		return "claimed"
	case projectwork.AssignmentStatusAwaitingReview:
		return "awaiting_review"
	case projectwork.AssignmentStatusAwaitingApproval:
		return "awaiting_approval"
	case projectwork.AssignmentStatusFailed:
		return "failed"
	case projectwork.AssignmentStatusCancelled, "closed":
		return "cancelled"
	case projectwork.AssignmentStatusCompleted:
		return "completed"
	case projectwork.AssignmentStatusRunning, projectwork.AssignmentStatusQueued:
		if input.Execution == nil && activityExecutionTaskID(input) == "" && activityExecutionRunID(input) != "" {
			return "stale_unknown"
		}
		if input.Execution != nil && input.Execution.Missing {
			return "stale_unknown"
		}
		if status == projectwork.AssignmentStatusQueued &&
			activityExecutionTaskID(input) == "" &&
			activityExecutionRunID(input) == "" &&
			activityExecutionChatID(input) == "" {
			if input.DriverKind == projectwork.AssignmentDriverMCPPull {
				return "waiting_for_worker"
			}
			return "not_started"
		}
		return "running"
	default:
		if input.Execution != nil && input.Execution.Missing {
			return "stale_unknown"
		}
		return "stale_unknown"
	}
}

func ProjectActivityStatusSummary(input ActivityAssignmentInput, signal string) string {
	manual := strings.TrimSpace(input.DriverKind) == projectwork.AssignmentDriverManual
	switch strings.TrimSpace(signal) {
	case "waiting_for_worker":
		return "Waiting for an MCP worker"
	case "claim_expired":
		return "Confirm no work started before recovering the expired worker reservation"
	case "claimed":
		return "Reserved, awaiting start"
	case "awaiting_review":
		if manual {
			return "Human work needs review"
		}
		return "Result needs review"
	case "awaiting_approval":
		if manual {
			return "Human work needs review"
		}
		count := 0
		if input.Execution != nil {
			count = input.Execution.PendingApprovalCount
		}
		if input.ExecutionRef != nil && input.ExecutionRef.PendingApprovalCount > count {
			count = input.ExecutionRef.PendingApprovalCount
		}
		if count > 0 {
			return fmt.Sprintf("%d approval pending", count)
		}
		return "awaiting approval"
	case "failed":
		if manual {
			return "Human work ended without completion"
		}
		if input.LinkedChat != nil && input.LinkedChat.LatestError != "" {
			return input.LinkedChat.LatestError
		}
		if input.Execution != nil && input.Execution.LastError != "" {
			return input.Execution.LastError
		}
		if input.LinkedChat != nil {
			return "linked chat failed"
		}
		return "failed run"
	case "cancelled":
		if manual {
			return "Human work was cancelled"
		}
		if input.LinkedChat != nil {
			return "linked chat cancelled"
		}
		return "cancelled"
	case "not_started":
		if manual {
			return "Human work is ready"
		}
		return "not started"
	case "running":
		if manual {
			if !input.Started {
				return "Human work is still starting"
			}
			return "Human work is in progress"
		}
		if input.LinkedChat != nil {
			return ProjectActivityLinkedChatSummary(input.LinkedChat)
		}
		return "running"
	case "completed":
		if manual && input.ArtifactCount == 0 {
			return "Human work is complete"
		}
		if input.ArtifactCount > 0 {
			return fmt.Sprintf("completed with %d artifact%s", input.ArtifactCount, pluralSuffix(input.ArtifactCount))
		}
		if input.LinkedChat != nil {
			return ProjectActivityLinkedChatSummary(input.LinkedChat)
		}
		return "completed"
	default:
		if input.LinkedChat != nil && input.LinkedChat.Missing {
			return "linked chat missing"
		}
		return "stale or unknown"
	}
}

func ProjectActivityProjectedStatus(input ActivityAssignmentInput) string {
	if input.LinkedChat != nil {
		if input.LinkedChat.Missing {
			return "stale_unknown"
		}
		if status := AssignmentStatusFromChatStatus(input.LinkedChat.LatestStatus); AssignmentIsTerminal(status) {
			return status
		}
		if status := AssignmentStatusFromChatStatus(input.LinkedChat.Status); status != "" {
			return status
		}
		if strings.TrimSpace(input.LinkedChat.Status) == "idle" {
			return firstNonEmpty(activityExecutionStatus(input), input.Status, projectwork.AssignmentStatusRunning)
		}
		if status := AssignmentStatusFromChatStatus(input.LinkedChat.LatestStatus); status != "" {
			return status
		}
	}
	return firstNonEmpty(activityExecutionStatus(input), input.Status)
}

func ProjectActivityLinkedChatSummary(linkedChat *ActivityLinkedChat) string {
	if linkedChat == nil {
		return ""
	}
	parts := []string{"linked chat"}
	if linkedChat.Status != "" {
		parts = append(parts, linkedChat.Status)
	}
	if linkedChat.LatestRole != "" && linkedChat.LatestStatus != "" {
		parts = append(parts, linkedChat.LatestRole+" "+linkedChat.LatestStatus)
	}
	if linkedChat.MessageCount > 0 {
		parts = append(parts, fmt.Sprintf("%d message%s", linkedChat.MessageCount, pluralSuffix(linkedChat.MessageCount)))
	}
	return strings.Join(parts, " · ")
}

func activityExecutionStatus(input ActivityAssignmentInput) string {
	if input.ExecutionRef != nil {
		return input.ExecutionRef.Status
	}
	if input.Execution == nil {
		return ""
	}
	return input.Execution.Status
}

func activityExecutionTaskID(input ActivityAssignmentInput) string {
	if input.ExecutionRef == nil {
		return ""
	}
	return input.ExecutionRef.TaskID
}

func activityExecutionRunID(input ActivityAssignmentInput) string {
	if input.ExecutionRef == nil {
		return ""
	}
	return input.ExecutionRef.RunID
}

func activityExecutionChatID(input ActivityAssignmentInput) string {
	if input.ExecutionRef == nil {
		return ""
	}
	return input.ExecutionRef.ChatSessionID
}

func pluralSuffix(count int) string {
	if count == 1 {
		return ""
	}
	return "s"
}
