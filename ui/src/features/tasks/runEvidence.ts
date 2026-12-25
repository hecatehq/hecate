import type { TaskArtifactRecord, TaskRunRecord, TaskStepRecord } from "../../types/task";

// Labels identify the invocation, never its output, assertion results or
// coverage. Do not copy command arguments (potential credentials) into the recap.
const runners = [
  "go test",
  "cargo test",
  "pytest",
  "python -m pytest",
  "python3 -m pytest",
  "bun run test",
  "bun test",
  "npm test",
  "npm run test",
  "pnpm test",
  "yarn test",
  "node --test",
  "vitest",
  "npx vitest",
  "npx playwright test",
  "just test",
  "make test",
];

function commandLabel(step: TaskStepRecord) {
  if (step.kind !== "shell" && !(step.kind === "tool" && step.tool_name === "shell_exec"))
    return null;
  const command = step.input?.command;
  if (typeof command !== "string" || !command.trim()) return "Shell command";
  const text = command.trim();
  if (/[;&|<>$`\\\r\n]/.test(text)) return "Shell command";
  return runners.find((name) => text === name || text.startsWith(name + " ")) ?? "Shell command";
}

export function runEvidence(
  run: TaskRunRecord,
  steps: TaskStepRecord[],
  artifacts: TaskArtifactRecord[],
) {
  const belongs = (item: TaskStepRecord | TaskArtifactRecord) =>
    item.run_id === run.id && item.task_id === run.task_id;
  const ownSteps = steps.filter(belongs);
  const ownArtifacts = artifacts.filter(belongs);
  const patches = ownArtifacts.filter((a) => a.kind === "patch");
  const failures = ownSteps.filter((step) => step.status === "failed");
  const commands = ownSteps.flatMap((step) => {
    const label = commandLabel(step);
    return label === null ? [] : [{ label, step }];
  });
  return {
    incomplete:
      ownSteps.length !== steps.length ||
      ownArtifacts.length !== artifacts.length ||
      (run.step_count ?? 0) > ownSteps.length ||
      (run.artifact_count ?? 0) > ownArtifacts.length,
    patches,
    failures,
    commands,
  };
}
