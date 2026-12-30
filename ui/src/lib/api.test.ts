import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { onApprovalResolved } from "./approval-changes";

import {
  acceptProjectHandoffWithFollowUp,
  approveAgentAdapterExecutable,
  buildRequestOptions,
  confirmTeammateMemory,
  cancelChatApproval,
  cancelTaskRun,
  chatCompletions,
  authenticateAgentAdapter,
  createProjectCollaborationArtifact,
  createProjectAssignment,
  createProjectHandoff,
  createProjectMemory,
  createProjectMemoryCandidate,
  createProjectContextSource,
  createProjectRoot,
  createProjectWorktreeRoot,
  createProjectWorkRole,
  createProjectWorkItem,
  createTeammate,
  createDictationTranscription,
  deleteChatAttachment,
  deleteChatGrant,
  deletePolicyRule,
  deleteProjectAssignment,
  deleteProjectHandoff,
  deleteProjectMemory,
  deleteProjectContextSource,
  deleteProjectRoot,
  deleteProjectWorkRole,
  deleteProjectWorkItem,
  deleteProjectRosterMember,
  deleteTeammate,
  discoverLocalProviders,
  discoverProjectRoots,
  dispatchChatStreamEvent,
  getChatMessageContext,
  getChatAttachmentContentBlob,
  getChatMessageFileDiff,
  getChatWorkspaceDiff,
  getChatWorkspaceFileDiff,
  getChatWorkspaceFiles,
  getDictationOptions,
  getChatApproval,
  getProjectAssignmentContext,
  getProjectAssignmentLaunchReadiness,
  getProjectAssignmentPreflight,
  getProjectAssignments,
  getProjectActivity,
  getProjectAssistantProposal,
  getProjectHealth,
  getProjectCollaborationArtifacts,
  getProjectHandoffs,
  getProjectMemory,
  getProjectMemoryCandidates,
  getProjectOperationsBrief,
  getProjectSetupReadiness,
  getProjectWorkItem,
  getProjectWorkItemReadiness,
  getProjectWorkItems,
  getProjectWorkRoles,
  getProjectRoster,
  getTeammateMemory,
  getTeammateOutcomes,
  getTeammates,
  getTeammateActivity,
  previewTeammateBenchmark,
  runTeammateBenchmark,
  previewTeammateMemory,
  previewTeammateRecall,
  putProjectRosterMember,
  getUsageEvents,
  getUsageSummary,
  getWorkspaceSkills,
  getSession,
  getTaskSchedules,
  getTaskRunContext,
  getTrace,
  listChatApprovals,
  listChatGrants,
  listChatMessageFiles,
  logoutAgentAdapter,
  openWorkspaceTargetViaAPI,
  probeAgentAdapter,
  promoteProjectMemoryCandidate,
  rejectProjectMemoryCandidate,
  retryTaskRunFromModelCall,
  revokeAgentAdapterExecutable,
  revertChatWorkspaceFiles,
  resolveChatApproval,
  resolveTaskApproval,
  setChatSettings,
  setProviderAPIKey,
  setProviderBaseURL,
  startProjectAssignment,
  streamChatSession,
  upsertPolicyRule,
  updateChatSession,
  updateProject,
  updateTeammate,
  updateProjectContextSource,
  updateProjectRoot,
  updateProjectAssignment,
  updateProjectHandoff,
  updateProjectHandoffStatus,
  updateProjectMemory,
  updateProjectWorkRole,
  updateProjectWorkItem,
  uploadChatAttachment,
  verifyModelToolSupport,
  type ApiError,
} from "./api";

describe("api client", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    window.sessionStorage.clear();
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("signals a refresh without passing approval data and only after success", async () => {
    const refresh = vi.fn();
    const unsubscribe = onApprovalResolved(refresh);
    try {
      fetchMock.mockResolvedValueOnce(new Response("", { status: 409 }));
      await expect(resolveTaskApproval("t", "a", { decision: "approve" })).rejects.toMatchObject({
        status: 409,
      });
      expect(refresh).not.toHaveBeenCalled();
      fetchMock.mockImplementation(async () => jsonResponse({ data: {} }));
      await resolveTaskApproval("t", "a", { decision: "reject" });
      await resolveChatApproval("s", "a", {
        decision: "approve",
        scope: "once",
        selected_option: "opt-1",
      });
      await cancelChatApproval("s", "a");
      await cancelTaskRun("t", "run");
      expect(refresh).toHaveBeenCalledTimes(4);
      for (const [event] of refresh.mock.calls) expect(event).not.toHaveProperty("detail");
    } finally {
      unsubscribe();
    }
  });

  it("sets the json content-type when posting a body", () => {
    const options = buildRequestOptions({
      method: "POST",
      body: { hello: "world" },
    });

    const headers = new Headers(options.headers);
    expect(options.method).toBe("POST");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(options.body).toBe(JSON.stringify({ hello: "world" }));
  });

  it("posts workspace skill inspection as a JSON object and preserves cancellation", async () => {
    const response = { object: "workspace_skills", data: [] };
    fetchMock.mockResolvedValueOnce(jsonResponse(response));
    const controller = new AbortController();

    await expect(getWorkspaceSkills("/workspace", controller.signal)).resolves.toEqual(response);

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe("/hecate/v1/workspace-skills");
    expect(options?.method).toBe("POST");
    expect(new Headers(options?.headers).get("Content-Type")).toBe("application/json");
    expect(JSON.parse(String(options?.body))).toEqual({ workspace: "/workspace" });
    expect(options?.signal).toBe(controller.signal);
  });

  it("encodes every visible Task ID in the batched schedules request", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ object: "task_schedules", data: [] }));

    await getTaskSchedules(["task/one", "task two"]);

    expect(fetchMock.mock.calls[0][0]).toBe(
      "/hecate/v1/task-schedules?task_id=task%2Fone&task_id=task+two",
    );
  });

  it("uploads, reads, and deletes chat attachments with encoded ids", async () => {
    const metadata = {
      id: "att/1",
      session_id: "chat/1",
      filename: "map.png",
      media_type: "image/png",
      size_bytes: 5,
      sha256: "abc",
      created_at: "2026-07-13T10:00:00Z",
      content_url: "/hecate/v1/chat/sessions/chat%2F1/attachments/att%2F1/content",
    };
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ object: "chat_attachment", data: metadata }))
      .mockResolvedValueOnce(new Response("image", { headers: { "Content-Type": "image/png" } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));

    const file = new File(["image"], "map.png", { type: "image/png" });
    await expect(uploadChatAttachment("chat/1", file)).resolves.toEqual(metadata);
    const uploadOptions = fetchMock.mock.calls[0][1] as RequestInit;
    expect(fetchMock.mock.calls[0][0]).toBe("/hecate/v1/chat/sessions/chat%2F1/attachments");
    expect(new Headers(uploadOptions.headers).has("Content-Type")).toBe(false);
    expect((uploadOptions.body as FormData).get("file")).toMatchObject({
      name: "map.png",
      type: "image/png",
    });

    const controller = new AbortController();
    const content = await getChatAttachmentContentBlob("chat/1", "att/1", controller.signal);
    expect(content.size).toBe(5);
    expect(content.type).toBe("image/png");
    await expect(content.text()).resolves.toBe("image");
    expect(fetchMock.mock.calls[1][0]).toBe(
      "/hecate/v1/chat/sessions/chat%2F1/attachments/att%2F1/content",
    );
    expect((fetchMock.mock.calls[1][1] as RequestInit).signal).toBe(controller.signal);

    await deleteChatAttachment("chat/1", "att/1");
    expect(fetchMock.mock.calls[2]).toEqual([
      "/hecate/v1/chat/sessions/chat%2F1/attachments/att%2F1",
      expect.objectContaining({ method: "DELETE" }),
    ]);
  });

  it("loads dictation routes and uploads audio without setting multipart content-type", async () => {
    fetchMock.mockClear();
    const optionsPayload = {
      object: "dictation_options",
      data: [
        {
          provider: "localai",
          provider_kind: "local",
          default_model: "whisper-1",
          available: true,
        },
      ],
    } as const;
    const transcription = {
      provider: "localai",
      provider_kind: "local",
      model: "whisper-1",
      text: "voice draft",
    } as const;
    fetchMock
      .mockResolvedValueOnce(jsonResponse(optionsPayload))
      .mockResolvedValueOnce(
        jsonResponse({ object: "dictation_transcription", data: transcription }),
      );
    const controller = new AbortController();

    await expect(getDictationOptions(controller.signal)).resolves.toEqual(optionsPayload);
    const file = new File(["audio"], "dictation.webm", { type: "audio/webm" });
    await expect(createDictationTranscription("localai", file, controller.signal)).resolves.toEqual(
      transcription,
    );

    expect(fetchMock.mock.calls[0]).toEqual([
      "/hecate/v1/dictation/options",
      expect.objectContaining({ signal: controller.signal }),
    ]);
    const uploadOptions = fetchMock.mock.calls[1][1] as RequestInit;
    expect(fetchMock.mock.calls[1][0]).toBe("/hecate/v1/dictation/transcriptions");
    expect(uploadOptions.method).toBe("POST");
    expect(uploadOptions.signal).toBe(controller.signal);
    expect(new Headers(uploadOptions.headers).has("Content-Type")).toBe(false);
    expect((uploadOptions.body as FormData).get("provider")).toBe("localai");
    expect((uploadOptions.body as FormData).get("file")).toMatchObject({
      name: "dictation.webm",
      type: "audio/webm",
    });
  });

  it("preserves arbitrary file metadata in chat attachment uploads", async () => {
    const metadata = {
      id: "att-file",
      session_id: "external-chat",
      filename: "report.pdf",
      media_type: "application/pdf",
      size_bytes: 6,
      sha256: "def",
      created_at: "2026-07-15T10:00:00Z",
      content_url: "/hecate/v1/chat/sessions/external-chat/attachments/att-file/content",
    };
    fetchMock.mockResolvedValueOnce(jsonResponse({ object: "chat_attachment", data: metadata }));
    const file = new File(["report"], "report.pdf", { type: "application/pdf" });

    await expect(uploadChatAttachment("external-chat", file)).resolves.toEqual(metadata);

    const options = fetchMock.mock.calls.at(-1)?.[1] as RequestInit;
    const uploadedFile = (options.body as FormData).get("file") as File;
    expect(uploadedFile.name).toBe("report.pdf");
    expect(uploadedFile.type).toBe("application/pdf");
  });

  it("builds usage summary requests with query strings intact", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ object: "usage_summary", data: { key: "global" } }));

    await getUsageSummary("?scope=provider&provider=ollama");

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/usage/summary?scope=provider&provider=ollama",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("builds usage event requests with encoded limits", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ object: "usage_events", data: [] }));

    await getUsageEvents(7);

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/usage/events?limit=7",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("opens a workspace target through the local gateway", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        object: "workspace_open",
        data: { path: "/Users/alice/dev/hecate", target: "zed" },
      }),
    );

    await openWorkspaceTargetViaAPI("/Users/alice/dev/hecate", "zed");

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/workspace-open",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ path: "/Users/alice/dev/hecate", target: "zed" }),
      }),
    );
  });

  it("surfaces text error bodies when the local gateway lacks an endpoint", async () => {
    fetchMock.mockResolvedValue(
      new Response("404 page not found\n", {
        status: 404,
        headers: { "Content-Type": "text/plain" },
      }),
    );

    await expect(openWorkspaceTargetViaAPI("/Users/alice/dev/hecate", "terminal")).rejects.toThrow(
      "request failed (404): 404 page not found",
    );
  });

  it("fetches session details for whoami", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        object: "session",
        data: {
          authenticated: true,
          invalid_token: false,
          role: "admin",
          source: "anonymous",
          runtime_host: {
            id: "runtime_test",
            label: "Test host",
            runtime_mode: "local",
            operator_access: "local_operator",
            local_only_actions_available: true,
          },
          capabilities: {
            local_providers_allowed: true,
          },
        },
      }),
    );

    const result = await getSession();

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/whoami",
      expect.objectContaining({ method: "GET" }),
    );
    expect(result.data.role).toBe("admin");
    expect(result.data.runtime_host.label).toBe("Test host");
    expect(result.data.capabilities?.local_providers_allowed).toBe(true);
  });

  it("fetches Project Assistant proposal records by id", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ object: "project_assistant.proposal_record", data: { id: "pa_1" } }),
    );

    await getProjectAssistantProposal("pa/1");

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/project-assistant/proposals/pa%2F1",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("returns chat payload plus runtime headers", async () => {
    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "chatcmpl-123",
          model: "gpt-4o-mini",
          choices: [
            { index: 0, finish_reason: "stop", message: { role: "assistant", content: "Hello!" } },
          ],
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json",
            "X-Request-Id": "req-123",
            "X-Trace-Id": "trace-123",
            "X-Span-Id": "span-123",
            "X-Runtime-Provider": "openai",
            "X-Runtime-Provider-Kind": "cloud",
            "X-Runtime-Route-Reason": "requested_model",
            "X-Runtime-Requested-Model": "gpt-4o-mini",
            "X-Runtime-Model": "gpt-4o-mini",
            "X-Runtime-Attempts": "2",
            "X-Runtime-Retries": "1",
            "X-Runtime-Fallback-From": "ollama",
            "X-Runtime-Cost-USD": "0.000123",
          },
        },
      ),
    );

    const result = await chatCompletions({
      model: "gpt-4o-mini",
      provider: "",
      user: "",
      messages: [{ role: "user", content: "hello" }],
    });

    expect(result.data.id).toBe("chatcmpl-123");
    expect(result.headers.traceId).toBe("trace-123");
    expect(result.headers.spanId).toBe("span-123");
    expect(result.headers.provider).toBe("openai");
    expect(result.headers.routeReason).toBe("requested_model");
    expect(result.headers.attempts).toBe("2");
    expect(result.headers.retries).toBe("1");
    expect(result.headers.fallbackFrom).toBe("ollama");
  });

  it("turns browser fetch failures into actionable gateway errors", async () => {
    fetchMock.mockRejectedValue(new TypeError("Load failed"));

    await expect(
      chatCompletions({
        model: "llama3.1:8b",
        provider: "ollama",
        user: "",
        messages: [{ role: "user", content: "hello" }],
      }),
    ).rejects.toThrow("Check that the gateway is running on http://127.0.0.1:8765");
  });

  it("fetches a request trace by request id", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        object: "trace",
        data: {
          request_id: "req-123",
          trace_id: "req-123",
          started_at: "2026-04-21T00:00:00Z",
          spans: [
            {
              trace_id: "req-123",
              span_id: "span-1",
              name: "gateway.request",
              kind: "server",
              events: [
                {
                  name: "request.received",
                  timestamp: "2026-04-21T00:00:00Z",
                  attributes: { model: "gpt-4o-mini" },
                },
                {
                  name: "response.returned",
                  timestamp: "2026-04-21T00:00:01Z",
                  attributes: { provider: "openai" },
                },
              ],
            },
          ],
        },
      }),
    );

    const result = await getTrace("req-123");

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/traces?request_id=req-123",
      expect.objectContaining({ method: "GET" }),
    );
    expect(result.data.request_id).toBe("req-123");
    expect(result.data.spans).toHaveLength(1);
    expect(result.data.spans?.[0]?.events).toHaveLength(2);
  });

  it("reads only the requested teammate's personal or revision-bound project history", async () => {
    const { signal } = new AbortController();
    const personal = { scope: "personal", teammate_id: "personal" } as const;
    const project = {
      scope: "project",
      teammate_id: "id/1",
      project_id: "p/2",
      membership_revision: "m+1&2",
    } as const;
    for (const target of [personal, project]) {
      const payload = {
        object: "teammate_outcomes",
        data: { ...target, sample_limit: 20, outcomes: [] },
      };
      fetchMock.mockResolvedValueOnce(jsonResponse(payload));
      expect(await getTeammateOutcomes(target, signal)).toEqual(payload);
    }
    const get = expect.objectContaining({ method: "GET", signal });
    expect(fetchMock.mock.calls).toEqual([
      ["/hecate/v1/teammates/personal/outcomes?scope=personal", get],
      [
        "/hecate/v1/teammates/id%2F1/outcomes?scope=project&project_id=p%2F2&expected_membership_revision=m%2B1%262",
        get,
      ],
    ]);
  });

  it("keeps private lessons in uncached request bodies and confirms only with a digest", async () => {
    const { signal } = new AbortController();
    const target = {
      scope: "project",
      teammate_id: "id/1",
      project_id: "a&b",
      membership_revision: "m+1",
    } as const;
    const change = { expected_revision: "", action: "add", text: "Operator note" } as const;
    const confirm = { ...change, preview_digest: "digest" };
    const data = { ...target, revision: "", lessons: [] };
    const book = { object: "teammate_memory", data };
    const preview = { ...book, data: { ...data, preview_digest: "digest" } };
    fetchMock
      .mockResolvedValueOnce(jsonResponse(book))
      .mockResolvedValueOnce(jsonResponse(preview))
      .mockResolvedValueOnce(jsonResponse(book));
    expect(await getTeammateMemory(target, signal)).toEqual(book);
    expect(await previewTeammateMemory(target, change, signal)).toEqual(preview);
    expect(await confirmTeammateMemory(target, confirm, signal)).toEqual(book);
    const base = "/hecate/v1/teammates/id%2F1/memory";
    const query = "?scope=project&project_id=a%26b&expected_membership_revision=m%2B1";
    const opts = { cache: "no-store", signal };
    expect(fetchMock.mock.calls).toEqual([
      [base + query, expect.objectContaining({ ...opts, method: "GET" })],
      [
        base + "/preview" + query,
        expect.objectContaining({ ...opts, method: "POST", body: JSON.stringify(change) }),
      ],
      [
        base + "/confirm" + query,
        expect.objectContaining({ ...opts, method: "POST", body: JSON.stringify(confirm) }),
      ],
    ]);
  });

  it("keeps benchmark input and consent in separate uncached scoped POST bodies", async () => {
    const { signal } = new AbortController();
    const target = {
      scope: "project",
      project_id: "p/2",
      membership_revision: "m&2",
      teammate_id: "tm+1",
    } as const;
    const route = { provider: "local", model: "small" };
    const input = { ...route, cases: [{ question: "Which test runner?", expected: "Vitest" }] };
    const run = { ...input, review_token: "benchmark-only" };
    const preview = {
      object: "teammate_benchmark_preview",
      data: { ...target, ...route, lessons: [] },
    };
    const result = {
      object: "teammate_benchmark",
      data: { ...target, ...route, results: [{ without: "fail", with: "pass" }] },
    };
    fetchMock
      .mockResolvedValueOnce(jsonResponse(preview))
      .mockResolvedValueOnce(jsonResponse(result));
    expect(await previewTeammateBenchmark(target, input, signal)).toEqual(preview);
    expect(await runTeammateBenchmark(target, run, signal)).toEqual(result);
    const url = "/hecate/v1/teammates/tm%2B1/benchmark/";
    const query = "?scope=project&project_id=p%2F2&expected_membership_revision=m%262";
    const opts = { cache: "no-store", redirect: "error", signal, method: "POST" };
    expect(fetchMock.mock.calls).toEqual([
      [url + "preview" + query, expect.objectContaining({ ...opts, body: JSON.stringify(input) })],
      [url + "run" + query, expect.objectContaining({ ...opts, body: JSON.stringify(run) })],
    ]);
  });

  it("uses the uncached scoped recall endpoint and sends just a token on native launch", async () => {
    const { signal } = new AbortController();
    const target = {
      scope: "project",
      project_id: "p/2",
      membership_revision: "m&2",
      teammate_id: "tm+1",
    } as const;
    const route = { provider: "cloud", model: "large" };
    const selection = {
      teammate_id: "tm+1",
      name: "Sam",
      membership_revision: "m&2",
      role_id: "developer",
      teammate_recall_token: "review-token",
    };
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({ object: "teammate_recall", data: { ...target, ...route, lessons: [] } }),
      )
      .mockResolvedValueOnce(jsonResponse({ object: "project_assignment", data: {} }));
    await previewTeammateRecall(target, route, signal);
    await startProjectAssignment("p/2", "w", "a", "hecate_task", selection);
    expect(fetchMock.mock.calls).toEqual([
      [
        "/hecate/v1/teammates/tm%2B1/memory/recall?scope=project&project_id=p%2F2&expected_membership_revision=m%262",
        expect.objectContaining({
          cache: "no-store",
          signal,
          method: "POST",
          body: JSON.stringify(route),
        }),
      ],
      [
        "/hecate/v1/projects/p%2F2/work-items/w/assignments/a/start",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            driver_kind: "hecate_task",
            teammate_id: "tm+1",
            expected_membership_revision: "m&2",
            teammate_recall_token: "review-token",
          }),
        }),
      ],
    ]);
  });

  it("requests only the selected activity scope without caching", async () => {
    const signal = new AbortController().signal;
    fetchMock.mockImplementation(async () =>
      jsonResponse({ object: "teammate_activity", data: [] }),
    );
    await getTeammateActivity("", signal);
    await getTeammateActivity("p/&", signal);
    const options = expect.objectContaining({ signal, cache: "no-store" });
    expect(fetchMock.mock.calls).toEqual([
      ["/hecate/v1/teammate-activity?scope=personal", options],
      ["/hecate/v1/teammate-activity?scope=project&project_id=p%2F%26", options],
    ]);
  });

  it("keeps teammate edits global and roster changes on the encoded project path", async () => {
    const profile = { name: "Athena", description: "Reviews design" };
    const requests = [
      ["/hecate/v1/teammates", "GET"],
      ["/hecate/v1/teammates", "POST", profile],
      ["/hecate/v1/teammates/id%2F1", "PUT", profile],
      ["/hecate/v1/projects/p%2F2/roster", "GET"],
      ["/hecate/v1/projects/p%2F2/roster/id%2F1", "PUT", { role_id: "reviewer" }],
      ["/hecate/v1/projects/p%2F2/roster/id%2F1", "PUT", { role_id: "" }],
      ["/hecate/v1/projects/p%2F2/roster/id%2F1", "DELETE", { expected_membership_revision: "m1" }],
      [
        "/hecate/v1/projects/p%2F2/roster/id%2F1",
        "DELETE",
        {
          expected_membership_revision: "m1",
          mode: "stop",
          review_token: "r1",
        },
      ],
      ["/hecate/v1/teammates/id%2F1", "DELETE"],
    ];
    fetchMock.mockImplementation(async () => jsonResponse({ object: "ok", data: [] }));
    await getTeammates();
    await createTeammate(profile);
    await updateTeammate("id/1", profile);
    await getProjectRoster("p/2");
    await putProjectRosterMember("p/2", "id/1", "reviewer");
    await putProjectRosterMember("p/2", "id/1", "");
    await deleteProjectRosterMember("p/2", "id/1", { expected_membership_revision: "m1" });
    await deleteProjectRosterMember("p/2", "id/1", {
      expected_membership_revision: "m1",
      mode: "stop",
      review_token: "r1",
    });
    await deleteTeammate("id/1");
    expect(
      fetchMock.mock.calls.map(([url, options]) =>
        typeof options?.body === "string"
          ? [url, options.method, JSON.parse(options.body)]
          : [url, options?.method],
      ),
    ).toEqual(requests);
  });

  it("builds project work coordination requests", async () => {
    fetchMock.mockClear();
    for (let i = 0; i < 11; i += 1) {
      fetchMock.mockResolvedValueOnce(jsonResponse({ object: "ok", data: [] }));
    }

    await getProjectActivity("proj/1");
    await getProjectHealth("proj/1");
    await getProjectOperationsBrief("proj/1");
    await getProjectSetupReadiness("proj/1");
    await getProjectWorkRoles("proj/1");
    await getProjectWorkItems("proj/1");
    await getProjectWorkItem("proj/1", "work/1");
    await getProjectWorkItemReadiness("proj/1", "work/1");
    await getProjectAssignments("proj/1", "work/1");
    await getProjectCollaborationArtifacts("proj/1", "work/1");
    await getProjectHandoffs("proj/1", "work/1");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/hecate/v1/projects/proj%2F1/activity",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/hecate/v1/projects/proj%2F1/health",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/hecate/v1/projects/proj%2F1/operations/brief",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/hecate/v1/projects/proj%2F1/setup-readiness",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/hecate/v1/projects/proj%2F1/roles",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/hecate/v1/projects/proj%2F1/work-items",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      8,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/readiness",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      9,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/assignments",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      10,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/artifacts",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      11,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/handoffs",
      expect.objectContaining({ method: "GET" }),
    );
  });

  it("manages project handoff records", async () => {
    fetchMock.mockClear();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ object: "project_handoff", data: { id: "handoff/1" } }))
      .mockResolvedValueOnce(jsonResponse({ object: "project_handoff", data: { id: "handoff/1" } }))
      .mockResolvedValueOnce(jsonResponse({ object: "project_handoff", data: { id: "handoff/1" } }))
      .mockResolvedValueOnce(
        jsonResponse({
          object: "project_handoff_follow_up",
          data: {
            handoff: { id: "handoff/1" },
            assignment: { id: "asgn/2" },
            outcome: "created",
            replayed: false,
          },
        }),
      )
      .mockResolvedValueOnce(jsonResponse(null));

    await createProjectHandoff("proj/1", "work/1", {
      title: "Review next",
      summary: "Implementation is ready.",
      recommended_next_action: "Start QA.",
      source_assignment_id: "asgn/1",
      target_role_id: "reviewer_qa",
      linked_artifact_ids: ["art/1"],
      linked_memory_ids: ["mem/1"],
      context_refs: ["ctx/1"],
      provenance_kind: "agent_draft",
      trust_label: "operator_reviewed",
    });
    await updateProjectHandoff(
      "proj/1",
      "work/1",
      "handoff/1",
      { target_assignment_id: "asgn/2" },
      "2026-06-03T12:00:00Z",
    );
    await updateProjectHandoffStatus(
      "proj/1",
      "work/1",
      "handoff/1",
      "accepted",
      "2026-06-03T12:01:00Z",
    );
    await acceptProjectHandoffWithFollowUp("proj/1", "work/1", "handoff/1", {
      expected_updated_at: "2026-06-03T12:02:00Z",
      idempotency_key: "9bcf9f16-9b28-4da5-987f-9c602ac46a38",
      intent: "accept_and_ensure_follow_up",
    });
    await deleteProjectHandoff("proj/1", "work/1", "handoff/1", "2026-06-03T12:03:00Z");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/handoffs",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          title: "Review next",
          summary: "Implementation is ready.",
          recommended_next_action: "Start QA.",
          source_assignment_id: "asgn/1",
          target_role_id: "reviewer_qa",
          linked_artifact_ids: ["art/1"],
          linked_memory_ids: ["mem/1"],
          context_refs: ["ctx/1"],
          provenance_kind: "agent_draft",
          trust_label: "operator_reviewed",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/handoffs/handoff%2F1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          target_assignment_id: "asgn/2",
          expected_updated_at: "2026-06-03T12:00:00Z",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/handoffs/handoff%2F1/status",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          status: "accepted",
          expected_updated_at: "2026-06-03T12:01:00Z",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/handoffs/handoff%2F1/accept-with-follow-up",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          expected_updated_at: "2026-06-03T12:02:00Z",
          idempotency_key: "9bcf9f16-9b28-4da5-987f-9c602ac46a38",
          intent: "accept_and_ensure_follow_up",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/handoffs/handoff%2F1",
      expect.objectContaining({
        method: "DELETE",
        body: JSON.stringify({ expected_updated_at: "2026-06-03T12:03:00Z" }),
      }),
    );
  });

  it("creates project collaboration artifacts", async () => {
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ object: "project_collaboration_artifact", data: { id: "art/1" } }),
    );

    await createProjectCollaborationArtifact("proj/1", "work/1", {
      kind: "review",
      assignment_id: "asgn/1",
      title: "QA review",
      body: "Verdict: Approved",
      author_role_id: "reviewer_qa",
      reviewed_assignment_id: "asgn/source",
      review_verdict: "approved",
      review_risk: "low",
      review_follow_up_required: false,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/artifacts",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          kind: "review",
          assignment_id: "asgn/1",
          title: "QA review",
          body: "Verdict: Approved",
          author_role_id: "reviewer_qa",
          reviewed_assignment_id: "asgn/source",
          review_verdict: "approved",
          review_risk: "low",
          review_follow_up_required: false,
        }),
      }),
    );
  });

  it("manages project memory requests", async () => {
    fetchMock.mockClear();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ object: "project_memory", data: [] }))
      .mockResolvedValueOnce(
        jsonResponse({ object: "project_memory_entry", data: { id: "mem/1" } }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ object: "project_memory_entry", data: { id: "mem/1" } }),
      )
      .mockResolvedValueOnce(jsonResponse(null))
      .mockResolvedValueOnce(jsonResponse({ object: "project_memory_candidates", data: [] }))
      .mockResolvedValueOnce(
        jsonResponse({ object: "project_memory_candidate", data: { id: "memcand/1" } }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ object: "project_memory_candidate", data: { id: "memcand/1" } }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ object: "project_memory_candidate", data: { id: "memcand/2" } }),
      );

    await getProjectMemory("proj/1", true);
    await createProjectMemory("proj/1", {
      title: "Commit style",
      body: "Use conventional commits.",
      trust_label: "operator_memory",
      source_kind: "operator",
    });
    await updateProjectMemory("proj/1", "mem/1", {
      body: "Prefer small commits.",
      enabled: false,
    });
    await deleteProjectMemory("proj/1", "mem/1");
    await getProjectMemoryCandidates("proj/1", true);
    await createProjectMemoryCandidate("proj/1", {
      title: "Candidate",
      body: "Review me.",
      suggested_trust_label: "generated_summary",
      suggested_source_kind: "task_output",
      source_refs: [{ kind: "task_run", id: "run/1" }],
    });
    await promoteProjectMemoryCandidate("proj/1", "memcand/1", {
      title: "Reviewed",
      body: "Reviewed body.",
      trust_label: "operator_memory",
      source_kind: "operator",
      enabled: true,
    });
    await rejectProjectMemoryCandidate("proj/1", "memcand/2", {
      reason: "Too speculative",
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/hecate/v1/projects/proj%2F1/memory?include_disabled=true",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/hecate/v1/projects/proj%2F1/memory",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          title: "Commit style",
          body: "Use conventional commits.",
          trust_label: "operator_memory",
          source_kind: "operator",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/hecate/v1/projects/proj%2F1/memory/mem%2F1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          body: "Prefer small commits.",
          enabled: false,
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/hecate/v1/projects/proj%2F1/memory/mem%2F1",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      5,
      "/hecate/v1/projects/proj%2F1/memory/candidates?include_resolved=true",
      expect.objectContaining({ method: "GET" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      6,
      "/hecate/v1/projects/proj%2F1/memory/candidates",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          title: "Candidate",
          body: "Review me.",
          suggested_trust_label: "generated_summary",
          suggested_source_kind: "task_output",
          source_refs: [{ kind: "task_run", id: "run/1" }],
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      7,
      "/hecate/v1/projects/proj%2F1/memory/candidates/memcand%2F1/promote",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          title: "Reviewed",
          body: "Reviewed body.",
          trust_label: "operator_memory",
          source_kind: "operator",
          enabled: true,
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      8,
      "/hecate/v1/projects/proj%2F1/memory/candidates/memcand%2F2/reject",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ reason: "Too speculative" }),
      }),
    );
  });

  it("starts native project assignments with the hecate driver kind", async () => {
    fetchMock.mockClear();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ object: "project_assignment", data: { id: "asgn_1" } }))
      .mockResolvedValueOnce(
        jsonResponse({ object: "project_assignment", data: { id: "asgn_2" } }),
      );

    await startProjectAssignment("proj_1", "work_1", "asgn_1");
    await startProjectAssignment("proj_1", "work_1", "asgn_2", "external_agent");

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/projects/proj_1/work-items/work_1/assignments/asgn_1/start",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ driver_kind: "hecate_task" }),
      }),
    );
    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/projects/proj_1/work-items/work_1/assignments/asgn_2/start",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ driver_kind: "external_agent" }),
      }),
    );
  });

  it("only sends the selected teammate ID and the reviewed membership revision", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ object: "project_assignment", data: { id: "asgn_1" } }),
    );
    await startProjectAssignment("proj_1", "work_1", "asgn_1", "hecate_task", {
      teammate_id: "tm_1",
      name: "Athena",
      role_id: "review",
      membership_revision: "m7",
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/projects/proj_1/work-items/work_1/assignments/asgn_1/start",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          driver_kind: "hecate_task",
          teammate_id: "tm_1",
          expected_membership_revision: "m7",
        }),
      }),
    );
  });

  it("fetches project assignment context snapshots", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ object: "context_packet", data: { id: "ctx_1", version: "chat.context.v1" } }),
    );

    const result = await getProjectAssignmentContext("proj/1", "work/1", "asgn/1");

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/assignments/asgn%2F1/context",
      expect.objectContaining({ method: "GET" }),
    );
    expect(result.data.id).toBe("ctx_1");
  });

  it("fetches project assignment launch preflight packets", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        object: "context_packet",
        data: { id: "ctx_preflight", version: "chat.context.v1" },
      }),
    );

    const result = await getProjectAssignmentPreflight("proj/1", "work/1", "asgn/1");

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/assignments/asgn%2F1/preflight",
      expect.objectContaining({ method: "GET" }),
    );
    expect(result.data.id).toBe("ctx_preflight");
  });

  it("fetches project assignment launch readiness", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        object: "project_assignment_launch_readiness",
        data: {
          project_id: "proj/1",
          work_item_id: "work/1",
          assignment_id: "asgn/1",
          ready: true,
          status: "ready",
        },
      }),
    );

    const result = await getProjectAssignmentLaunchReadiness("proj/1", "work/1", "asgn/1");

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/assignments/asgn%2F1/launch-readiness",
      expect.objectContaining({ method: "GET" }),
    );
    expect(result.data.ready).toBe(true);
  });

  it("creates project work items and assignments", async () => {
    fetchMock.mockClear();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ object: "project_work_item", data: { id: "work_1" } }))
      .mockResolvedValueOnce(
        jsonResponse({ object: "project_assignment", data: { id: "asgn_1" } }),
      );

    await createProjectWorkItem("proj_1", {
      title: "Project cockpit",
      brief: "Create records from the UI.",
      status: "ready",
      priority: "high",
      owner_role_id: "software_developer",
      root_id: "root_worktree",
    });
    await createProjectAssignment("proj_1", "work_1", {
      role_id: "software_developer",
      root_id: "root_worktree",
      driver_kind: "hecate_task",
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/hecate/v1/projects/proj_1/work-items",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          title: "Project cockpit",
          brief: "Create records from the UI.",
          status: "ready",
          priority: "high",
          owner_role_id: "software_developer",
          root_id: "root_worktree",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/hecate/v1/projects/proj_1/work-items/work_1/assignments",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          role_id: "software_developer",
          root_id: "root_worktree",
          driver_kind: "hecate_task",
        }),
      }),
    );
  });

  it("creates, updates, and deletes project roles with execution defaults", async () => {
    fetchMock.mockClear();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ object: "project_role", data: { id: "role/1" } }))
      .mockResolvedValueOnce(jsonResponse({ object: "project_role", data: { id: "role/1" } }))
      .mockResolvedValueOnce(jsonResponse(null));

    await createProjectWorkRole("proj/1", {
      name: "Frontend implementer",
      description: "Builds UI",
      instructions: "Use existing UI primitives.",
      default_driver_kind: "hecate_task",
      default_provider: "ollama",
      default_model: "ministral-3:latest",
      default_agent_profile: "implementation",
    });
    await updateProjectWorkRole("proj/1", "role/1", {
      default_driver_kind: "external_agent",
      default_provider: "anthropic",
      default_model: "claude-sonnet-4",
      default_agent_profile: "safe_external_review",
    });
    await deleteProjectWorkRole("proj/1", "role/1");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/hecate/v1/projects/proj%2F1/roles",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          name: "Frontend implementer",
          description: "Builds UI",
          instructions: "Use existing UI primitives.",
          default_driver_kind: "hecate_task",
          default_provider: "ollama",
          default_model: "ministral-3:latest",
          default_agent_profile: "implementation",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/hecate/v1/projects/proj%2F1/roles/role%2F1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          default_driver_kind: "external_agent",
          default_provider: "anthropic",
          default_model: "claude-sonnet-4",
          default_agent_profile: "safe_external_review",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/hecate/v1/projects/proj%2F1/roles/role%2F1",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("updates and deletes project work items and assignments", async () => {
    fetchMock.mockClear();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ object: "project_work_item", data: { id: "work/1" } }))
      .mockResolvedValueOnce(jsonResponse(null))
      .mockResolvedValueOnce(jsonResponse({ object: "project_assignment", data: { id: "asgn/1" } }))
      .mockResolvedValueOnce(jsonResponse(null));

    await updateProjectWorkItem("proj/1", "work/1", {
      title: "Edited work",
      status: "ready",
      priority: "urgent",
      owner_role_id: "frontend_engineer",
      root_id: "",
    });
    await deleteProjectWorkItem("proj/1", "work/1");
    await updateProjectAssignment("proj/1", "work/1", "asgn/1", {
      role_id: "frontend_engineer",
      root_id: "root_review",
      driver_kind: "external_agent",
      status: "running",
    });
    await deleteProjectAssignment("proj/1", "work/1", "asgn/1");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          title: "Edited work",
          status: "ready",
          priority: "urgent",
          owner_role_id: "frontend_engineer",
          root_id: "",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/assignments/asgn%2F1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          role_id: "frontend_engineer",
          root_id: "root_review",
          driver_kind: "external_agent",
          status: "running",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      4,
      "/hecate/v1/projects/proj%2F1/work-items/work%2F1/assignments/asgn%2F1",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("updates project execution defaults", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ object: "project", data: { id: "proj_1" } }));

    await updateProject("proj_1", {
      default_provider: "ollama",
      default_model: "ministral-3:latest",
      default_workspace_mode: "in_place",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/projects/proj_1",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          default_provider: "ollama",
          default_model: "ministral-3:latest",
          default_workspace_mode: "in_place",
        }),
      }),
    );
  });

  it("mutates project roots through root-specific endpoints", async () => {
    fetchMock.mockClear();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ object: "project", data: { id: "proj_1" } }))
      .mockResolvedValueOnce(jsonResponse({ object: "project", data: { id: "proj_1" } }))
      .mockResolvedValueOnce(jsonResponse({ object: "project", data: { id: "proj_1" } }));

    await createProjectRoot("proj/1", {
      path: "/workspace/main",
      kind: "git",
      git_branch: "main",
      active: true,
    });
    await updateProjectRoot("proj/1", "root/main", {
      path: "/workspace/main-renamed",
      kind: "git_worktree",
      git_branch: "feature/root",
      active: false,
    });
    await deleteProjectRoot("proj/1", "root/main");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/hecate/v1/projects/proj%2F1/roots",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          path: "/workspace/main",
          kind: "git",
          git_branch: "main",
          active: true,
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/hecate/v1/projects/proj%2F1/roots/root%2Fmain",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          path: "/workspace/main-renamed",
          kind: "git_worktree",
          git_branch: "feature/root",
          active: false,
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/hecate/v1/projects/proj%2F1/roots/root%2Fmain",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("mutates project context sources through source-specific endpoints", async () => {
    fetchMock.mockClear();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ object: "project", data: { id: "proj_1" } }))
      .mockResolvedValueOnce(jsonResponse({ object: "project", data: { id: "proj_1" } }))
      .mockResolvedValueOnce(jsonResponse({ object: "project", data: { id: "proj_1" } }));

    await createProjectContextSource("proj/1", {
      kind: "url",
      title: "Design",
      path: "https://example.invalid/design",
      enabled: true,
      format: "url",
    });
    await updateProjectContextSource("proj/1", "ctx/source", {
      kind: "note",
      title: "Research",
      path: "note:research",
      enabled: false,
      format: "text",
    });
    await deleteProjectContextSource("proj/1", "ctx/source");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/hecate/v1/projects/proj%2F1/context-sources",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          kind: "url",
          title: "Design",
          path: "https://example.invalid/design",
          enabled: true,
          format: "url",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/hecate/v1/projects/proj%2F1/context-sources/ctx%2Fsource",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({
          kind: "note",
          title: "Research",
          path: "note:research",
          enabled: false,
          format: "text",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/hecate/v1/projects/proj%2F1/context-sources/ctx%2Fsource",
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("discovers project roots and worktrees", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ object: "project", data: { id: "proj_1" } }));

    await discoverProjectRoots("proj/1");

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/projects/proj%2F1/roots/discover",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({}),
      }),
    );
  });

  it("creates project worktree roots", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ object: "project", data: { id: "proj_1" } }));

    await createProjectWorktreeRoot("proj/1", {
      base_root_id: "root_main",
      branch: "feature/projects",
      start_point: "origin/main",
      active: true,
      set_default: true,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/projects/proj%2F1/roots/worktrees",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          base_root_id: "root_main",
          branch: "feature/projects",
          start_point: "origin/main",
          active: true,
          set_default: true,
        }),
      }),
    );
  });

  describe("provider REST API", () => {
    it("PATCH /providers/{id} updates the base_url", async () => {
      fetchMock.mockResolvedValue(jsonResponse({}));

      await setProviderBaseURL("ollama", "http://192.168.1.10:11434/v1");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/settings/providers/ollama",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ base_url: "http://192.168.1.10:11434/v1" }),
        }),
      );
    });

    it("PATCH /providers/{id} URL-encodes provider names with special characters", async () => {
      fetchMock.mockResolvedValue(jsonResponse({}));

      await setProviderBaseURL("my provider", "http://localhost:11434/v1");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/settings/providers/my%20provider",
        expect.anything(),
      );
    });

    it("PUT /providers/{id}/api-key to set credentials", async () => {
      fetchMock.mockResolvedValue(jsonResponse({}));

      await setProviderAPIKey("anthropic", "sk-new-key");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/settings/providers/anthropic/api-key",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ key: "sk-new-key" }),
        }),
      );
    });

    it("PUT /providers/{id}/api-key with empty key clears credentials", async () => {
      fetchMock.mockResolvedValue(jsonResponse({}));

      await setProviderAPIKey("anthropic", "");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/settings/providers/anthropic/api-key",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ key: "" }),
        }),
      );
    });

    it("GET /hecate/v1/settings/providers/local-discovery discovers local presets", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ object: "local_provider_discovery", data: [] }));

      await discoverLocalProviders();

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/settings/providers/local-discovery",
        expect.objectContaining({ method: "GET" }),
      );
    });
  });

  describe("policy rule REST API", () => {
    it("POST /policy-rules sends the full payload through verbatim", async () => {
      fetchMock.mockResolvedValue(jsonResponse({}));

      await upsertPolicyRule({
        id: "deny-cloud",
        action: "deny",
        reason: "local-only",
        provider_kinds: ["cloud"],
      });

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/settings/policy-rules",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            id: "deny-cloud",
            action: "deny",
            reason: "local-only",
            provider_kinds: ["cloud"],
          }),
        }),
      );
    });

    it("POST /policy-rules with rewrite_model carries the target model", async () => {
      fetchMock.mockResolvedValue(jsonResponse({}));

      await upsertPolicyRule({
        id: "downgrade-to-mini",
        action: "rewrite_model",
        models: ["gpt-4o"],
        rewrite_model_to: "gpt-4o-mini",
      });

      const call = fetchMock.mock.calls.at(-1);
      const body = JSON.parse((call?.[1] as RequestInit | undefined)?.body as string);
      expect(body.action).toBe("rewrite_model");
      expect(body.rewrite_model_to).toBe("gpt-4o-mini");
    });

    it("DELETE /policy-rules/{id} sends the id in the path", async () => {
      fetchMock.mockResolvedValue(jsonResponse({}));

      await deletePolicyRule("deny-cloud");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/settings/policy-rules/deny-cloud",
        expect.objectContaining({
          method: "DELETE",
        }),
      );
    });
  });

  describe("buildRequestOptions edge cases", () => {
    it("omits Content-Type for body-less requests", () => {
      const options = buildRequestOptions({ method: "DELETE" });
      const headers = new Headers(options.headers);
      expect(headers.get("Content-Type")).toBeNull();
      expect(options.body).toBeUndefined();
    });

    it("defaults method to GET when not specified", () => {
      const options = buildRequestOptions({});
      expect(options.method).toBe("GET");
    });

    it("does not send Authorization by default", () => {
      const options = buildRequestOptions({ method: "POST", body: { x: 1 } });
      const headers = new Headers(options.headers);
      expect(headers.get("Authorization")).toBeNull();
    });

    it("sends the optional runtime token from session storage", () => {
      window.sessionStorage.setItem("hecate.runtimeToken", "local-runtime-token-123456");

      const options = buildRequestOptions({ method: "POST", body: { x: 1 } }, "/hecate/v1/tasks");
      const headers = new Headers(options.headers);

      expect(headers.get("X-Hecate-Runtime-Token")).toBe("local-runtime-token-123456");
    });

    it("falls back to the optional runtime token from local storage", () => {
      window.localStorage.setItem("hecate.runtimeToken", "local-runtime-token-abcdef");

      const options = buildRequestOptions({ method: "GET" }, "/hecate/v1/whoami");
      const headers = new Headers(options.headers);

      expect(headers.get("X-Hecate-Runtime-Token")).toBe("local-runtime-token-abcdef");
    });

    it("does not send the optional runtime token to provider-compatible paths", () => {
      window.sessionStorage.setItem("hecate.runtimeToken", "local-runtime-token-123456");

      const options = buildRequestOptions(
        { method: "POST", body: { messages: [] } },
        "/v1/chat/completions",
      );
      const headers = new Headers(options.headers);

      expect(headers.get("X-Hecate-Runtime-Token")).toBeNull();
    });

    it("sends the optional inference token to local provider-compatible paths", () => {
      window.sessionStorage.setItem("hecate.inferenceToken", "local-inference-token-123456");

      const options = buildRequestOptions(
        { method: "POST", body: { messages: [] } },
        "/v1/chat/completions",
      );
      const headers = new Headers(options.headers);

      expect(headers.get("Authorization")).toBe("Bearer local-inference-token-123456");
    });

    it("sends the optional inference token to local models lookup", () => {
      window.localStorage.setItem("hecate.inferenceToken", "local-inference-token-abcdef");

      const options = buildRequestOptions({ method: "GET" }, "/v1/models?refresh=1");
      const headers = new Headers(options.headers);

      expect(headers.get("Authorization")).toBe("Bearer local-inference-token-abcdef");
    });

    it("does not send the optional inference token to hecate native paths", () => {
      window.sessionStorage.setItem("hecate.inferenceToken", "local-inference-token-123456");

      const options = buildRequestOptions({ method: "GET" }, "/hecate/v1/whoami");
      const headers = new Headers(options.headers);

      expect(headers.get("Authorization")).toBeNull();
    });

    it("does not send the optional inference token to external origins", () => {
      window.sessionStorage.setItem("hecate.inferenceToken", "local-inference-token-123456");

      const options = buildRequestOptions(
        { method: "POST", body: { messages: [] } },
        "https://api.openai.com/v1/chat/completions",
      );
      const headers = new Headers(options.headers);

      expect(headers.get("Authorization")).toBeNull();
    });
  });

  describe("error-mapping edge cases", () => {
    it("surfaces the gateway's error.message when the body is well-formed JSON", async () => {
      fetchMock.mockResolvedValue(
        new Response(
          JSON.stringify({ error: { type: "rate_limit_exceeded", message: "slow down" } }),
          { status: 429, headers: { "Content-Type": "application/json" } },
        ),
      );
      await expect(getUsageSummary("?scope=global")).rejects.toMatchObject({
        message: "slow down",
        status: 429,
        code: "rate_limit_exceeded",
      } satisfies Partial<ApiError>);
    });

    it("preserves stable operator-facing error metadata from the gateway envelope", async () => {
      fetchMock.mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              type: "route_impossible",
              message: "route request: no provider available",
              user_message: "No configured provider can serve this request.",
              operator_action: "Open Connections to inspect readiness checks.",
              request_id: "req-body",
              trace_id: "trace-body",
            },
          }),
          {
            status: 503,
            headers: {
              "Content-Type": "application/json",
              "X-Request-Id": "req-header",
              "X-Trace-Id": "trace-header",
            },
          },
        ),
      );

      await expect(getUsageSummary("?scope=global")).rejects.toMatchObject({
        message: "No configured provider can serve this request.",
        status: 503,
        code: "route_impossible",
        userMessage: "No configured provider can serve this request.",
        operatorAction: "Open Connections to inspect readiness checks.",
        requestId: "req-body",
        traceId: "trace-body",
      } satisfies Partial<ApiError>);
    });

    it("preserves nonstandard error fields from the gateway envelope", async () => {
      fetchMock.mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              type: "conflict",
              message: "project assistant apply failed",
              apply_status: "partial_due_to_runtime_failure",
              failed_action_index: 1,
              total_action_count: 2,
              committed_action_count: 1,
              resume_action_index: 1,
              partial_result: {
                proposal_id: "pa_partial",
                status: "partial_due_to_runtime_failure",
                applied: false,
                total_action_count: 2,
                committed_action_count: 1,
                failed_action_index: 1,
                resume_action_index: 1,
                actions: [{ kind: "create_assignment", id: "asgn_1" }],
              },
            },
          }),
          { status: 409, headers: { "Content-Type": "application/json" } },
        ),
      );

      await expect(getUsageSummary("?scope=global")).rejects.toMatchObject({
        fields: {
          apply_status: "partial_due_to_runtime_failure",
          failed_action_index: 1,
          total_action_count: 2,
          committed_action_count: 1,
          resume_action_index: 1,
          partial_result: {
            proposal_id: "pa_partial",
            status: "partial_due_to_runtime_failure",
            applied: false,
            total_action_count: 2,
            committed_action_count: 1,
            failed_action_index: 1,
            resume_action_index: 1,
            actions: [{ kind: "create_assignment", id: "asgn_1" }],
          },
        },
      } satisfies Partial<ApiError>);
    });

    it("falls back to request and trace headers when the error body omits correlation IDs", async () => {
      fetchMock.mockResolvedValue(
        new Response(
          JSON.stringify({
            error: { type: "provider_unavailable", message: "provider unavailable" },
          }),
          {
            status: 502,
            headers: {
              "Content-Type": "application/json",
              "X-Request-Id": "req-header",
              "X-Trace-Id": "trace-header",
            },
          },
        ),
      );

      await expect(getUsageSummary("?scope=global")).rejects.toMatchObject({
        requestId: "req-header",
        traceId: "trace-header",
      } satisfies Partial<ApiError>);
    });

    it("falls back to the static label when the error body is not valid JSON", async () => {
      fetchMock.mockResolvedValue(
        new Response("<html>500</html>", {
          status: 500,
          headers: { "Content-Type": "text/html" },
        }),
      );
      await expect(getUsageSummary("?scope=global")).rejects.toThrow(/request failed/);
    });

    it("returns undefined for a 204 No Content response", async () => {
      fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
      await expect(setProviderAPIKey("anthropic", "")).resolves.not.toThrow();
    });

    it("rewrites 'Failed to fetch' network errors into actionable gateway URLs", async () => {
      fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
      await expect(getUsageSummary("?scope=global")).rejects.toThrow(
        /Check that the gateway is running/,
      );
    });

    it("rewrites 'NetworkError' substring matches the same way", async () => {
      fetchMock.mockRejectedValue(new TypeError("NetworkError when attempting to fetch resource."));
      await expect(getUsageSummary("?scope=global")).rejects.toThrow(
        /Check that the gateway is running/,
      );
    });

    it("preserves non-network error messages with the request URL prepended", async () => {
      fetchMock.mockRejectedValue(new Error("AbortError: aborted"));
      await expect(getUsageSummary("?scope=global")).rejects.toThrow(
        /\/hecate\/v1\/usage\/summary.*AbortError: aborted/,
      );
    });
  });

  // ─── Agent-chat approvals & grants ─────────────────────────────────────────

  describe("chat approvals", () => {
    it("PATCH /chat/sessions/{id} sends a renamed title", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ object: "chat_session", data: { id: "s 1", title: "Renamed chat" } }),
      );

      await updateChatSession("s 1", "Renamed chat");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/s%201",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ title: "Renamed chat" }),
        }),
      );
    });

    it("PATCH /chat/sessions/{id}/settings sends per-chat settings", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ object: "chat_session", data: { id: "s 1", rtk_enabled: true } }),
      );

      await setChatSettings("s 1", { rtk_enabled: true, workspace_mode: "persistent" });

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/s%201/settings",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ rtk_enabled: true, workspace_mode: "persistent" }),
        }),
      );
    });

    it("lists approvals scoped to status=pending", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ object: "list", data: [] }));

      await listChatApprovals("sess-1", "pending");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/sess-1/approvals?status=pending",
        expect.objectContaining({ method: "GET" }),
      );
    });

    it("omits the status query string when no filter is passed", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ object: "list", data: [] }));

      await listChatApprovals("sess-1");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/sess-1/approvals",
        expect.objectContaining({ method: "GET" }),
      );
    });

    it("URL-encodes ids on get", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({ object: "chat_approval", data: { id: "ap/1", session_id: "s 1" } }),
      );

      await getChatApproval("s 1", "ap/1");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/s%201/approvals/ap%2F1",
        expect.objectContaining({ method: "GET" }),
      );
    });

    it("posts the resolve decision body", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ object: "chat_approval", data: { id: "ap-1" } }));

      await resolveChatApproval("sess-1", "ap-1", {
        decision: "approve",
        scope: "once",
        selected_option: "opt-1",
        note: "looks fine",
      });

      const [url, options] = fetchMock.mock.lastCall ?? [];
      expect(url).toBe("/hecate/v1/chat/sessions/sess-1/approvals/ap-1/resolve");
      expect(options?.method).toBe("POST");
      const body = options?.body;
      expect(typeof body === "string" ? JSON.parse(body) : body).toEqual({
        decision: "approve",
        scope: "once",
        selected_option: "opt-1",
        note: "looks fine",
      });
    });

    it("posts an empty body to cancel", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ object: "chat_approval", data: { id: "ap-1" } }));

      await cancelChatApproval("sess-1", "ap-1");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/sess-1/approvals/ap-1/cancel",
        expect.objectContaining({ method: "POST" }),
      );
    });

    it("builds the grants list query string from non-empty filter fields only", async () => {
      fetchMock.mockResolvedValue(jsonResponse({ object: "list", data: [] }));

      await listChatGrants({ adapter_id: "codex", scope: "session" });

      const [url] = fetchMock.mock.lastCall ?? [];
      // URLSearchParams ordering is insertion-order; both forms are
      // acceptable so long as the query string contains both pairs.
      expect(url).toContain("/hecate/v1/chat/grants?");
      expect(url).toContain("adapter_id=codex");
      expect(url).toContain("scope=session");
    });

    it("sends DELETE on grant revocation", async () => {
      fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

      await deleteChatGrant("grant-1");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/grants/grant-1",
        expect.objectContaining({ method: "DELETE" }),
      );
    });
  });

  describe("verifyModelToolSupport", () => {
    it("posts one configured provider/model pair and returns the capability projection", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "model_tool_capability_probe",
          data: {
            provider: "Local Runtime",
            model: "custom-tool-model",
            capabilities: {
              tool_calling: "basic",
              tool_verification: {
                status: "supported",
                checked_at: "2026-07-21T10:00:00Z",
                expires_at: "2026-08-20T10:00:00Z",
              },
            },
            verification: {
              status: "supported",
              checked_at: "2026-07-21T10:00:00Z",
              expires_at: "2026-08-20T10:00:00Z",
            },
            performed: true,
          },
        }),
      );

      const result = await verifyModelToolSupport("Local Runtime", "custom-tool-model");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/model-capabilities/tool-probes",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ provider: "Local Runtime", model: "custom-tool-model" }),
        }),
      );
      expect(result.data.capabilities.tool_calling).toBe("basic");
      expect(result.data.verification?.status).toBe("supported");
    });
  });

  // ─── Agent adapter health probe ────────────────────────────────────────────

  describe("probeAgentAdapter", () => {
    it("URL-encodes the adapter id and returns the typed payload", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "agent_adapter_probe",
          data: {
            adapter: {
              id: "codex",
              name: "Codex",
              kind: "acp",
              command: "codex-acp-adapter",
              available: true,
              status: "available",
            },
            health: {
              adapter_id: "codex",
              status: "ready",
              stage: "ready",
              path: "/usr/local/bin/codex-acp-adapter",
              duration_ms: 412,
            },
          },
        }),
      );

      const result = await probeAgentAdapter("codex");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/agent-adapters/codex/probe",
        expect.objectContaining({ method: "POST" }),
      );
      expect(result.data.health.status).toBe("ready");
      expect(result.data.health.duration_ms).toBe(412);
    });

    it("escapes ids with special characters", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "agent_adapter_probe",
          data: {
            adapter: {
              id: "weird id",
              name: "Weird",
              kind: "acp",
              command: "weird",
              available: false,
              status: "missing",
            },
            health: { adapter_id: "weird id", status: "error", stage: "lookup", duration_ms: 0 },
          },
        }),
      );

      await probeAgentAdapter("weird id");

      const [url] = fetchMock.mock.lastCall ?? [];
      expect(url).toBe("/hecate/v1/agent-adapters/weird%20id/probe");
    });
  });

  describe("logoutAgentAdapter", () => {
    it("URL-encodes the adapter id and returns the typed payload", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "agent_adapter_logout",
          data: {
            adapter_id: "claude_code",
            status: "logged_out",
            path: "/usr/local/bin/claude-code-acp-adapter",
            duration_ms: 328,
          },
        }),
      );

      const result = await logoutAgentAdapter("claude_code");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/agent-adapters/claude_code/logout",
        expect.objectContaining({ method: "POST" }),
      );
      expect(result.data.status).toBe("logged_out");
      expect(result.data.duration_ms).toBe(328);
    });

    it("escapes ids with special characters", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "agent_adapter_logout",
          data: { adapter_id: "weird id", status: "logged_out", duration_ms: 0 },
        }),
      );

      await logoutAgentAdapter("weird id");

      const [url] = fetchMock.mock.lastCall ?? [];
      expect(url).toBe("/hecate/v1/agent-adapters/weird%20id/logout");
    });
  });

  describe("authenticateAgentAdapter", () => {
    it("URL-encodes the adapter id and returns the typed payload", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "agent_adapter_authenticate",
          data: {
            adapter_id: "codex",
            status: "authenticated",
            method_id: "agent-login",
            path: "/usr/local/bin/codex-acp-adapter",
            duration_ms: 512,
          },
        }),
      );

      const result = await authenticateAgentAdapter("codex");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/agent-adapters/codex/authenticate",
        expect.objectContaining({ method: "POST" }),
      );
      expect(result.data.status).toBe("authenticated");
      expect(result.data.method_id).toBe("agent-login");
      expect(result.data.duration_ms).toBe(512);
    });

    it("escapes ids with special characters", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "agent_adapter_authenticate",
          data: {
            adapter_id: "weird id",
            status: "authenticated",
            method_id: "agent-login",
            duration_ms: 0,
          },
        }),
      );

      await authenticateAgentAdapter("weird id");

      const [url] = fetchMock.mock.lastCall ?? [];
      expect(url).toBe("/hecate/v1/agent-adapters/weird%20id/authenticate");
    });
  });

  describe("agent adapter executable trust", () => {
    it("approves only the exact reviewed identity", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "agent_adapter_executable_trust",
          data: {
            schema_version: "hecate.external-agent-executable.v1",
            state: "approved",
            reason: "identity_approved",
            current: {
              identity_token: "sha256:identity",
              invocation_path: "/usr/local/bin/codex",
              canonical_path: "/opt/codex/bin/codex",
              sha256: "abc123",
              coverage: "binary",
              size_bytes: 42,
              publisher: { status: "unavailable" },
            },
          },
        }),
      );

      const result = await approveAgentAdapterExecutable("weird id", "sha256:identity");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/agent-adapters/weird%20id/executable-trust",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ expected_identity: "sha256:identity" }),
        }),
      );
      expect(result.data.state).toBe("approved");
      expect(result.data.current?.canonical_path).toBe("/opt/codex/bin/codex");
    });

    it("revokes executable approval with a no-content response", async () => {
      fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

      await expect(revokeAgentAdapterExecutable("claude code")).resolves.toBeUndefined();

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/agent-adapters/claude%20code/executable-trust",
        expect.objectContaining({ method: "DELETE" }),
      );
    });
  });

  describe("chat changed-file endpoints", () => {
    it("fetches a stored context packet for a chat message", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "context_packet",
          data: { id: "ctx_2", version: "chat.context.v1" },
        }),
      );

      const result = await getChatMessageContext("s 1", "m/1");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/s%201/messages/m%2F1/context",
        expect.anything(),
      );
      expect(result.data.id).toBe("ctx_2");
    });

    it("lists changed files for an agent message", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "chat_changed_files",
          data: [{ path: "src/app.go", additions: 2, deletions: 1, status: "modified" }],
        }),
      );

      const result = await listChatMessageFiles("s 1", "m/1");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/s%201/messages/m%2F1/files",
        expect.anything(),
      );
      expect(result.data[0]?.path).toBe("src/app.go");
    });

    it("fetches a single changed-file diff", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "chat_changed_file_diff",
          data: {
            path: "src/app.go",
            additions: 2,
            deletions: 1,
            status: "modified",
            diff: "diff --git a/src/app.go b/src/app.go",
          },
        }),
      );

      const result = await getChatMessageFileDiff("s1", "m1", "src/app.go");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/s1/messages/m1/files/src%2Fapp.go",
        expect.anything(),
      );
      expect(result.data.diff).toContain("src/app.go");
    });

    it("fetches the current workspace diff for a chat session", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "chat_workspace_diff",
          discard_result: {
            outcome: "applied",
            refresh_required: true,
            cleanup_failed: true,
          },
          data: {
            workspace: "/tmp/hecate",
            revision: "sha256:reviewed",
            diff_stat: "README.md | 1 +",
            diff: "diff --git a/README.md b/README.md",
            has_changes: true,
            files: [{ path: "README.md", additions: 1, deletions: 0, status: "modified" }],
            review_complete: true,
            layers: [
              { kind: "staged", complete: true, files: [] },
              {
                kind: "working_tree",
                complete: true,
                files: [
                  {
                    id: "entry-readme",
                    layer: "working_tree",
                    path: "README.md",
                    additions: 1,
                    deletions: 0,
                    status: "modified",
                    preview: {
                      kind: "text_diff",
                      content: "diff --git a/README.md b/README.md",
                    },
                  },
                ],
              },
              { kind: "untracked", complete: true, files: [] },
            ],
            discard: { available: true, revision: "sha256:reviewed" },
          },
        }),
      );

      const result = await getChatWorkspaceDiff("s 1");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/s%201/workspace-diff",
        expect.anything(),
      );
      expect(result.data.files[0]?.path).toBe("README.md");
      expect(result.data.layers?.[1]?.files[0]?.preview.kind).toBe("text_diff");
      expect(result.data.discard?.revision).toBe("sha256:reviewed");
    });

    it("fetches the current workspace file tree for a chat session", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "chat_workspace_files",
          data: {
            workspace: "/tmp/hecate",
            files: [
              { path: "src", name: "src", kind: "directory" },
              {
                path: "src/app.go",
                name: "app.go",
                kind: "file",
                status: "modified",
                size_bytes: 42,
              },
            ],
          },
        }),
      );

      const result = await getChatWorkspaceFiles("s 1");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/s%201/workspace-files",
        expect.anything(),
      );
      expect(result.data.files[1]?.path).toBe("src/app.go");
    });

    it("fetches a single current workspace file diff", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "chat_workspace_file_diff",
          data: {
            path: "src/app.go",
            additions: 2,
            deletions: 1,
            status: "modified",
            diff: "diff --git a/src/app.go b/src/app.go",
          },
        }),
      );

      const result = await getChatWorkspaceFileDiff("s1", "src/app.go");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/s1/workspace-diff/files/src%2Fapp.go",
        expect.anything(),
      );
      expect(result.data.diff).toContain("src/app.go");
    });

    it("reverts selected current workspace files", async () => {
      fetchMock.mockResolvedValue(
        jsonResponse({
          object: "chat_workspace_diff",
          discard_result: {
            outcome: "applied",
            refresh_required: true,
            cleanup_failed: true,
          },
          data: {
            workspace: "/tmp/hecate",
            diff_stat: "",
            diff: "",
            has_changes: false,
            files: [],
            review_complete: true,
            layers: [
              { kind: "staged", complete: true, files: [] },
              { kind: "working_tree", complete: true, files: [] },
              { kind: "untracked", complete: true, files: [] },
            ],
            discard: { available: false, reason: "no_working_tree_changes" },
          },
        }),
      );

      const result = await revertChatWorkspaceFiles("s1", ["src/app.go"], "sha256:reviewed");

      expect(fetchMock).toHaveBeenCalledWith(
        "/hecate/v1/chat/sessions/s1/workspace-diff/revert",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({
            paths: ["src/app.go"],
            expected_revision: "sha256:reviewed",
          }),
        }),
      );
      expect(result.data.has_changes).toBe(false);
      expect(result.data.discard).toEqual({
        available: false,
        reason: "no_working_tree_changes",
      });
      expect(result.discard_result).toEqual({
        outcome: "applied",
        refresh_required: true,
        cleanup_failed: true,
      });
    });
  });

  it("fetches task run context snapshots", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ object: "context_packet", data: { id: "ctx_3", version: "chat.context.v1" } }),
    );

    const result = await getTaskRunContext("task/1", "run/1");

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/tasks/task%2F1/runs/run%2F1/context",
      expect.objectContaining({ method: "GET" }),
    );
    expect(result.data.id).toBe("ctx_3");
  });

  it("retries from a Run-local model_call_index without the removed model_call key", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ object: "task_run", data: { id: "run-2", model_call_count: 0 } }),
    );

    await retryTaskRunFromModelCall("task/1", "run/1", 2, "branch here");

    expect(fetchMock).toHaveBeenCalledWith(
      "/hecate/v1/tasks/task%2F1/runs/run%2F1/retry-from-model-call",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ model_call_index: 2, reason: "branch here" }),
      }),
    );
    const request = fetchMock.mock.calls.at(-1)?.[1] as RequestInit;
    expect(JSON.parse(String(request.body))).not.toHaveProperty("model_call");
  });

  // ─── Agent-chat SSE dispatch ───────────────────────────────────────────────

  describe("dispatchChatStreamEvent", () => {
    it("maps named session_update events onto the typed union", () => {
      const out = dispatchChatStreamEvent(
        "session_update",
        JSON.stringify({ object: "chat_session", data: { id: "s" } }),
      );
      expect(out).toEqual({
        type: "session_update",
        payload: { object: "chat_session", data: { id: "s" } },
      });
    });

    it("treats the default `message` event as session_update for backward compat", () => {
      const out = dispatchChatStreamEvent(
        "message",
        JSON.stringify({ object: "chat_session", data: { id: "s" } }),
      );
      expect(out?.type).toBe("session_update");
    });

    it("maps existing backend snapshot/done events onto session_update", () => {
      for (const eventName of ["snapshot", "done"]) {
        const out = dispatchChatStreamEvent(
          eventName,
          JSON.stringify({ object: "chat_session", data: { id: "s" } }),
        );
        expect(out).toEqual({
          type: "session_update",
          payload: { object: "chat_session", data: { id: "s" } },
        });
      }
    });

    it("maps approval.requested onto the requested-event payload", () => {
      const out = dispatchChatStreamEvent(
        "approval.requested",
        JSON.stringify({
          approval_id: "ap-1",
          session_id: "s",
          adapter_id: "codex",
          tool_kind: "fs",
          created_at: "t",
          expires_at: "t",
        }),
      );
      expect(out).toEqual({
        type: "approval.requested",
        payload: {
          approval_id: "ap-1",
          session_id: "s",
          adapter_id: "codex",
          tool_kind: "fs",
          created_at: "t",
          expires_at: "t",
        },
      });
    });

    it("maps approval.resolved onto the resolved-event payload", () => {
      const out = dispatchChatStreamEvent(
        "approval.resolved",
        JSON.stringify({
          approval_id: "ap-1",
          session_id: "s",
          status: "resolved",
          path: "operator",
        }),
      );
      expect(out?.type).toBe("approval.resolved");
    });

    it("returns null for unknown event names (forward-compat)", () => {
      const out = dispatchChatStreamEvent("approval.future_kind", "{}");
      expect(out).toBeNull();
    });
  });

  describe("streamChatSession", () => {
    it("dispatches mixed event types from one stream", async () => {
      const events = [
        "event: approval.requested",
        `data: ${JSON.stringify({ approval_id: "ap-1", session_id: "s", adapter_id: "codex", tool_kind: "fs", created_at: "t", expires_at: "t" })}`,
        "",
        "event: session_update",
        `data: ${JSON.stringify({ object: "chat_session", data: { id: "s" } })}`,
        "",
        "event: approval.resolved",
        `data: ${JSON.stringify({ approval_id: "ap-1", session_id: "s", status: "resolved", path: "operator" })}`,
        "",
      ].join("\n");

      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(events));
          controller.close();
        },
      });
      fetchMock.mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      );

      const seen: string[] = [];
      await streamChatSession("s", (event) => {
        seen.push(event.type);
      });
      expect(seen).toEqual(["approval.requested", "session_update", "approval.resolved"]);
    });

    it("silently drops unknown event types so old clients don't break on new server events", async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          controller.enqueue(encoder.encode("event: future.kind\ndata: {}\n\n"));
          controller.close();
        },
      });
      fetchMock.mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        }),
      );

      const seen: string[] = [];
      await streamChatSession("s", (event) => {
        seen.push(event.type);
      });
      expect(seen).toEqual([]);
    });
  });
});

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}
