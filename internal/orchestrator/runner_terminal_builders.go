package orchestrator

import (
	"strings"
	"time"

	"github.com/hecatehq/hecate/internal/profiler"
	"github.com/hecatehq/hecate/internal/taskstate"
	"github.com/hecatehq/hecate/pkg/types"
)

type executionResultTerminalTransitionInput struct {
	Task               types.Task
	Run                types.TaskRun
	Execution          *ExecutionResult
	PersistedSteps     []types.TaskStep
	PersistedArtifacts []types.TaskArtifact
	RequestID          string
	Trace              *profiler.Trace
	FinishedAt         time.Time
}

// A rejected claimant or recovery worker only owns the state it observed.
// Never cancel a run that another worker has since started or advanced.
func unavailableOriginTransition(task types.Task, run types.TaskRun, requestID, traceID string, trace *profiler.Trace) terminalRunTransition {
	tr := cancelRunTerminalTransition(task, run, "run cancelled: task origin is unavailable", requestID, traceID, trace, time.Now().UTC())
	tr.ExpectedRunStatus = run.Status
	return tr
}

func cancelRunTerminalTransition(task types.Task, run types.TaskRun, message, requestID, traceID string, trace *profiler.Trace, now time.Time) terminalRunTransition {
	return terminalRunTransition{
		Task:                     task,
		Run:                      run,
		Status:                   "cancelled",
		Message:                  message,
		RequestID:                requestID,
		TraceID:                  traceID,
		Trace:                    trace,
		Now:                      now,
		CancelActiveSteps:        true,
		CancelStreamingArtifacts: true,
		CancelPendingApprovals:   true,
		EmitTaskUpdated:          true,
		EventData:                map[string]any{"reason": message},
	}
}

func failedRunTerminalTransition(task types.Task, run types.TaskRun, requestID, status, message string, trace *profiler.Trace, now time.Time) terminalRunTransition {
	return terminalRunTransition{
		Task:                       task,
		Run:                        run,
		Status:                     status,
		Message:                    message,
		RequestID:                  requestID,
		TraceID:                    trace.TraceID,
		Trace:                      trace,
		Now:                        now,
		SkipIfStoredTerminalStatus: true,
	}
}

func executionResultTerminalTransition(input executionResultTerminalTransitionInput) terminalRunTransition {
	run := input.Run
	run.Provider = firstNonEmpty(input.Execution.Provider, run.Provider)
	run.ProviderKind = firstNonEmpty(input.Execution.ProviderKind, run.ProviderKind)
	run.Model = firstNonEmpty(input.Execution.Model, run.Model)
	if strings.TrimSpace(run.InputRef) != "" && input.Execution.ProviderInstance.Valid() {
		if !run.InputProviderInstance.Valid() {
			run.InputProviderInstance = input.Execution.ProviderInstance
		}
		run.InputProviderDispatchRecorded = true
		run.InputProviderDisclosedInstance = input.Execution.ProviderInstance
	}
	run.Status = firstNonEmpty(input.Execution.Status, "completed")
	run.StepCount = len(input.PersistedSteps)
	if input.Execution.ModelCallCount > run.ModelCallCount {
		run.ModelCallCount = input.Execution.ModelCallCount
	}
	run.ArtifactCount = len(input.PersistedArtifacts)
	run.FinishedAt = input.FinishedAt
	run.LastError = input.Execution.LastError
	run.OtelStatusCode = firstNonEmpty(input.Execution.OtelStatusCode, "ok")
	run.OtelStatusMessage = input.Execution.OtelStatusMessage
	if input.Execution.CostMicrosUSD > 0 {
		// Agent loop accumulates per-model-call LLM cost and surfaces the
		// total here. Other executors don't talk to the LLM and leave
		// CostMicrosUSD zero, so preserve any existing total.
		run.TotalCostMicrosUSD = input.Execution.CostMicrosUSD
	}

	return terminalRunTransition{
		Task:                   input.Task,
		Run:                    run,
		Status:                 run.Status,
		Message:                input.Execution.LastError,
		RequestID:              input.RequestID,
		TraceID:                input.Trace.TraceID,
		Trace:                  input.Trace,
		Now:                    input.FinishedAt,
		SuppressDuplicateEvent: true,
		TrustedSupplementalRunMetadata: &taskstate.TerminalRunSupplementalMetadata{
			Provider:                       run.Provider,
			ProviderKind:                   run.ProviderKind,
			InputProviderInstance:          run.InputProviderInstance,
			InputProviderDispatchRecorded:  run.InputProviderDispatchRecorded,
			InputProviderDisclosedInstance: run.InputProviderDisclosedInstance,
			Model:                          run.Model,
			StepCount:                      run.StepCount,
			ModelCallCount:                 run.ModelCallCount,
			ArtifactCount:                  run.ArtifactCount,
			TotalCostMicrosUSD:             run.TotalCostMicrosUSD,
		},
		UpdateRun: func(target *types.TaskRun) {
			target.Provider = run.Provider
			target.ProviderKind = run.ProviderKind
			target.InputProviderInstance = run.InputProviderInstance
			target.InputProviderDispatchRecorded = run.InputProviderDispatchRecorded
			target.InputProviderDisclosedInstance = run.InputProviderDisclosedInstance
			target.Model = run.Model
			target.StepCount = run.StepCount
			target.ModelCallCount = run.ModelCallCount
			target.ArtifactCount = run.ArtifactCount
			target.TotalCostMicrosUSD = run.TotalCostMicrosUSD
			target.OtelStatusCode = run.OtelStatusCode
			target.OtelStatusMessage = run.OtelStatusMessage
		},
		UpdateTask: func(target *types.Task) {
			target.RootTraceID = input.Trace.TraceID
		},
	}
}
