package api

import (
	"strconv"

	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/pkg/types"
)

// Context packets are copied into debug reports. Keep private wording,
// review tokens, fingerprints and provider configuration out of them.
func appendLessonReceipts(packet *chat.ContextPacket, grant *types.TeammateRecall) {
	if grant == nil {
		return
	}
	for _, lesson := range grant.Lessons {
		status := "withheld"
		if lesson.Selected {
			status = "selected"
		}
		title := "Private " + lesson.Scope + " lesson"
		if lesson.Scope == "shared" {
			title = "Shared project lesson"
		}
		packet.Items = append(packet.Items, chat.ContextItem{
			Section: "teammate_memory", Kind: "teammate_lesson", TrustLevel: contextTrustOperatorMemory,
			Origin: "teammate_memory", Title: title, Included: lesson.Selected, InclusionReason: lesson.Reason,
			Metadata: map[string]string{
				"lesson_id": lesson.ID, "version": strconv.Itoa(lesson.Version), "scope": lesson.Scope, "reason": lesson.Reason,
				"provider": grant.Provider, "model": grant.Model, "status": status,
			},
		})
	}
}

func lessonDeliveryStatus(d types.TeammateDelivery, terminal bool) string {
	switch {
	case d.Attempts > d.Sent:
		return "uncertain"
	case d.Sent > 0:
		return "sent"
	case d.Withheld > 0 || terminal:
		return "withheld"
	default:
		return "selected"
	}
}

func updateLessonDelivery(packet *chat.ContextPacket, run types.TaskRun) {
	d := run.TeammateDelivery
	status := lessonDeliveryStatus(d, types.IsTerminalTaskRunStatus(run.Status))
	for i := range packet.Items {
		item := &packet.Items[i]
		if item.Kind != "teammate_lesson" || !item.Included || item.Metadata == nil {
			continue
		}
		item.Metadata["status"] = status
		item.Metadata["attempts"] = strconv.Itoa(d.Attempts)
		item.Metadata["confirmed"] = strconv.Itoa(d.Sent)
		item.Metadata["withheld"] = strconv.Itoa(d.Withheld)
	}
}

func projectLessonReceipts(packet *chat.ContextPacket, task types.Task, run types.TaskRun) {
	if task.TeammateRecall == nil {
		return
	}
	if packet.Empty() {
		*packet = baseChatContextPacket(chat.ExecutionModeHecateTask, task.RequestedProvider, task.RequestedModel, "")
	}
	for _, item := range packet.Items {
		if item.Kind == "teammate_lesson" {
			updateLessonDelivery(packet, run)
			return
		}
	}
	appendLessonReceipts(packet, task.TeammateRecall)
	updateLessonDelivery(packet, run)
}
