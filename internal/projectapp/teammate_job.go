package projectapp

import (
	"context"
	"encoding/hex"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/hecatehq/hecate/internal/agentprofiles"
	"github.com/hecatehq/hecate/internal/projectruntime"
)

type TeammateJob struct {
	RequestID    string
	Instructions string
	Provider     string
	Model        string
}

// Creating a job can only install this restricted native policy. Access
// changes require a separate, explicit Work policy edit.
func (job TeammateJob) policy(t projectruntime.Teammate) agentprofiles.Profile {
	return agentprofiles.Profile{
		ID: "prof_" + t.ID, Name: t.Name + " (teammate)", Instructions: job.Instructions,
		Surface: agentprofiles.SurfaceHecateChat, ProviderHint: job.Provider, ModelHint: job.Model,
		ToolsEnabled: true, ExecutionProfile: "review", ApprovalPolicy: agentprofiles.ApprovalRequire,
		ProjectMemoryPolicy: agentprofiles.MemoryExclude, ContextSourcePolicy: agentprofiles.ContextExclude,
	}
}

func (job TeammateJob) Create(ctx context.Context, directory projectruntime.TeammateStore, profiles agentprofiles.Store, t projectruntime.Teammate) (projectruntime.Teammate, agentprofiles.Profile, error) {
	validRoute := func(value string) bool {
		return value != "" && value == strings.TrimSpace(value) && len(value) <= 512 && !strings.ContainsFunc(value, func(r rune) bool {
			return unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) || r == '\u2028' || r == '\u2029'
		})
	}
	key, err := hex.DecodeString(job.RequestID)
	if err != nil || len(key) != 16 || job.RequestID != strings.ToLower(job.RequestID) ||
		job.Instructions == "" || job.Instructions != strings.TrimSpace(job.Instructions) ||
		utf8.RuneCountInString(job.Instructions) > 2000 || strings.ContainsRune(job.Instructions, 0) ||
		!validRoute(job.Provider) || strings.EqualFold(job.Provider, "auto") || !validRoute(job.Model) || t.AgentPresetID != "" {
		return projectruntime.Teammate{}, agentprofiles.Profile{}, projectruntime.ErrInvalid
	}
	policy := job.policy(t)
	t.AgentPresetID = policy.ID
	saved, err := directory.CreateTeammateWithPolicy(ctx, t, job.RequestID, policy, profiles)
	if err != nil {
		return projectruntime.Teammate{}, agentprofiles.Profile{}, err
	}
	// A retry gets the first server-generated ID. Never derive identity
	// from a client key or restore a binding a user has since changed.
	if saved.ID != t.ID {
		policy = job.policy(saved)
		if saved.Name != t.Name || saved.Description != t.Description || saved.AgentPresetID != policy.ID {
			return projectruntime.Teammate{}, agentprofiles.Profile{}, projectruntime.ErrTeammateJobChanged
		}
	}
	return saved, policy, nil
}
