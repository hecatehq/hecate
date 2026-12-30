package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/hecatehq/cairnline"
	"github.com/hecatehq/hecate/internal/agentprofiles"
	"github.com/hecatehq/hecate/internal/chat"
	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/memory"
	"github.com/hecatehq/hecate/internal/orchestrator"
	"github.com/hecatehq/hecate/internal/projectassistant"
	"github.com/hecatehq/hecate/internal/projects"
	"github.com/hecatehq/hecate/internal/projectskills"
	"github.com/hecatehq/hecate/internal/projectwork"
)

func newProjectsTestServer() http.Handler {
	handler := NewHandler(config.Config{}, quietLogger(), nil, nil, nil, nil)
	handler.SetProjectStore(projects.NewMemoryStore())
	return NewServer(quietLogger(), handler)
}

func newProjectsCairnlineReadTestServer() http.Handler {
	handler := NewHandler(config.Config{
		Projects: config.ProjectsConfig{CoordinationBackend: "cairnline"},
	}, quietLogger(), nil, nil, nil, nil)
	handler.SetProjectStore(projects.NewMemoryStore())
	return NewServer(quietLogger(), handler)
}

func newProjectsCairnlineMirrorTestServer(t *testing.T) (*Handler, http.Handler) {
	t.Helper()
	handler := NewHandler(config.Config{
		Server:   config.ServerConfig{DataDir: t.TempDir()},
		Projects: config.ProjectsConfig{CoordinationBackend: "cairnline"},
	}, quietLogger(), nil, nil, nil, nil)
	handler.SetProjectStore(projects.NewMemoryStore())
	handler.SetProjectWorkStore(projectwork.NewMemoryStore())
	handler.SetProjectSkillStore(projectskills.NewMemoryStore())
	handler.SetMemoryStore(memory.NewMemoryStore())
	handler.SetAgentProfileStore(agentprofiles.NewMemoryStore())
	handler.SetProjectAssistantProposalStore(projectassistant.NewMemoryProposalStore())
	return handler, NewServer(quietLogger(), handler)
}

func newProjectsCairnlineMetadataDefaultsAuthorityTestServer(t *testing.T) (*Handler, http.Handler) {
	t.Helper()
	handler := NewHandler(config.Config{
		Server: config.ServerConfig{DataDir: t.TempDir()},
		Projects: config.ProjectsConfig{
			CoordinationBackend:     "cairnline",
			CairnlineWriteAuthority: projectCairnlineWriteAuthorityProjectMetadataDefaults,
		},
	}, quietLogger(), nil, nil, nil, nil)
	handler.SetProjectStore(projects.NewMemoryStore())
	handler.SetProjectWorkStore(projectwork.NewMemoryStore())
	handler.SetProjectSkillStore(projectskills.NewMemoryStore())
	handler.SetMemoryStore(memory.NewMemoryStore())
	handler.SetAgentProfileStore(agentprofiles.NewMemoryStore())
	handler.SetProjectAssistantProposalStore(projectassistant.NewMemoryProposalStore())
	return handler, NewServer(quietLogger(), handler)
}

func newProjectsCairnlineIdentityAuthorityTestServer(t *testing.T) (*Handler, http.Handler) {
	t.Helper()
	handler := NewHandler(config.Config{
		Server: config.ServerConfig{DataDir: t.TempDir()},
		Projects: config.ProjectsConfig{
			CoordinationBackend:     "cairnline",
			CairnlineWriteAuthority: projectCairnlineWriteAuthorityProjectIdentity,
		},
	}, quietLogger(), nil, nil, nil, nil)
	handler.SetProjectStore(projects.NewMemoryStore())
	return handler, NewServer(quietLogger(), handler)
}

func newProjectsCairnlineReplacementIdentityAuthorityTestServer(t *testing.T) (*Handler, http.Handler) {
	t.Helper()
	return newEmbeddedProjectServerWithQueue(t, nil)
}

func newEmbeddedProjectServerWithQueue(t *testing.T, queue orchestrator.RunQueue) (*Handler, http.Handler) {
	t.Helper()
	handler := NewHandler(config.Config{
		Server: config.ServerConfig{DataDir: t.TempDir()},
		Projects: config.ProjectsConfig{
			CoordinationBackend:      "cairnline",
			CairnlineConnector:       "embedded",
			CairnlineReadSource:      "embedded",
			CairnlineReplacementMode: "embedded",
		},
	}, quietLogger(), nil, nil, nil, queue)
	handler.SetProjectStore(projects.NewMemoryStore())
	return handler, NewServer(quietLogger(), handler)
}

func newProjectsCairnlineRootSourceAuthorityTestServer(t *testing.T) (*Handler, http.Handler) {
	t.Helper()
	handler := NewHandler(config.Config{
		Server: config.ServerConfig{DataDir: t.TempDir()},
		Projects: config.ProjectsConfig{
			CoordinationBackend:     "cairnline",
			CairnlineWriteAuthority: projectCairnlineWriteAuthorityProjectRoots + "," + projectCairnlineWriteAuthorityProjectContextSources,
		},
	}, quietLogger(), nil, nil, nil, nil)
	handler.SetProjectStore(projects.NewMemoryStore())
	return handler, NewServer(quietLogger(), handler)
}

func newSeededProjectsTestServer(t *testing.T, cfg config.Config, project projects.Project) http.Handler {
	t.Helper()
	handler := NewHandler(cfg, quietLogger(), nil, nil, nil, nil)
	store := projects.NewMemoryStore()
	if _, err := store.Create(t.Context(), project); err != nil {
		t.Fatalf("seed project: %v", err)
	}
	handler.SetProjectStore(store)
	return NewServer(quietLogger(), handler)
}

func TestProjectsAPI_ProjectUpdateSeparatesPortableAndRuntimeDefaults(t *testing.T) {
	t.Parallel()

	rootID := "root_main"
	provider := "openai"
	model := "gpt-5"
	preset := "implementation"
	toolsEnabled := false
	workspaceMode := "worktree"
	systemPrompt := "Use project context."
	compactOutput := true

	runtimeOnly := updateProjectRequest{
		DefaultProvider:          &provider,
		DefaultModel:             &model,
		DefaultAgentProfile:      &preset,
		DefaultToolsEnabled:      &toolsEnabled,
		DefaultWorkspaceMode:     &workspaceMode,
		DefaultSystemPrompt:      &systemPrompt,
		DefaultCompactToolOutput: &compactOutput,
	}
	if projectUpdateTouchesPortableDefaults(runtimeOnly) {
		t.Fatalf("runtime-only update was classified as portable defaults")
	}
	if !projectUpdateTouchesHecateRuntimeDefaults(runtimeOnly) {
		t.Fatalf("runtime-only update was not classified as Hecate runtime defaults")
	}
	if !projectUpdateCanUseCairnlineMetadataDefaultsAuthority(runtimeOnly) {
		t.Fatalf("runtime-only update cannot use Cairnline-authority path for Cairnline-owned projects")
	}

	portableOnly := updateProjectRequest{DefaultRootID: &rootID}
	if !projectUpdateTouchesPortableDefaults(portableOnly) {
		t.Fatalf("default-root update was not classified as portable defaults")
	}
	if projectUpdateTouchesHecateRuntimeDefaults(portableOnly) {
		t.Fatalf("default-root update was classified as Hecate runtime defaults")
	}

	roots := []projectRootRequest{{ID: "root_next", Path: "/workspace/next"}}
	mixedListReplacement := runtimeOnly
	mixedListReplacement.Roots = &roots
	if projectUpdateCanUseCairnlineMetadataDefaultsAuthority(mixedListReplacement) {
		t.Fatalf("root list replacement with runtime defaults should use the list-replace path")
	}
}

func TestProjectsAPI_CRUD(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	createBody := []byte(`{
		"name":"Hecate",
		"description":"main repo",
		"roots":[{"path":"/tmp/hecate","kind":"local","git_remote":"git@example.com:hecate/hecate.git","git_branch":"main"}],
		"context_sources":[{"path":"README.md","title":"README"}],
		"default_provider":"ollama",
		"default_model":"llama3.1:8b",
		"default_tools_enabled":true
	}`)
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader(createBody)))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if created.Data.ID == "" || created.Data.Roots[0].ID == "" {
		t.Fatalf("created project missing generated ids: %+v", created.Data)
	}
	if created.Data.DefaultRootID != created.Data.Roots[0].ID {
		t.Fatalf("default_root_id = %q, want first root id %q", created.Data.DefaultRootID, created.Data.Roots[0].ID)
	}
	if len(created.Data.ContextSources) != 1 || created.Data.ContextSources[0].ID == "" {
		t.Fatalf("created project missing generated context source id: %+v", created.Data)
	}
	if created.Data.ContextSources[0].Kind != "doc" || !created.Data.ContextSources[0].Enabled {
		t.Fatalf("context source = %+v, want enabled doc source", created.Data.ContextSources[0])
	}
	if created.Data.LastOpenedAt != "" {
		t.Fatalf("last_opened_at = %q, want omitted until explicitly opened", created.Data.LastOpenedAt)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{
		"name":"Renamed",
		"default_model":"ministral-3:latest",
		"context_sources":[{"id":"ctx_architecture","path":"docs/contributor/architecture.md","enabled":false}]
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("patch status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var updated ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode patch response: %v", err)
	}
	if updated.Data.Name != "Renamed" || updated.Data.DefaultModel != "ministral-3:latest" {
		t.Fatalf("updated project = %+v, want patched name/model", updated.Data)
	}
	if len(updated.Data.ContextSources) != 1 || updated.Data.ContextSources[0].ID != "ctx_architecture" || updated.Data.ContextSources[0].Enabled {
		t.Fatalf("updated context sources = %+v, want disabled architecture source", updated.Data.ContextSources)
	}

	openedAt := time.Date(2026, 5, 20, 12, 30, 0, 0, time.UTC)
	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{"last_opened_at":"`+openedAt.Format(time.RFC3339Nano)+`"}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("last-opened patch status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode last-opened patch response: %v", err)
	}
	if updated.Data.LastOpenedAt != openedAt.Format(time.RFC3339Nano) {
		t.Fatalf("last_opened_at = %q, want %q", updated.Data.LastOpenedAt, openedAt.Format(time.RFC3339Nano))
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/hecate/v1/projects", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("list status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var listed ProjectsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &listed); err != nil {
		t.Fatalf("decode list response: %v", err)
	}
	if len(listed.Data) != 1 || listed.Data[0].ID != created.Data.ID {
		t.Fatalf("listed projects = %+v, want created project", listed.Data)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+created.Data.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var deleted ProjectDeleteResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &deleted); err != nil {
		t.Fatalf("decode delete response: %v", err)
	}
	if deleted.Object != "project_delete" ||
		deleted.Data.ProjectID != created.Data.ID ||
		deleted.Data.ProjectName != "Renamed" {
		t.Fatalf("delete response = %+v, want project id/name", deleted)
	}
}

func TestProjectsAPI_HecateFirstCreateAndUpdatePersistRuntimeDefaults(t *testing.T) {
	t.Parallel()
	handler := NewHandler(config.Config{}, quietLogger(), nil, nil, nil, nil)
	handler.SetProjectStore(projects.NewMemoryStore())
	server := NewServer(quietLogger(), handler)
	client := newAPITestClient(t, server)

	created := mustRequestJSONStatus[ProjectResponse](client, http.StatusCreated, http.MethodPost, "/hecate/v1/projects", `{
		"name":"Runtime Defaults",
		"default_provider":"openai",
		"default_model":"gpt-5",
		"default_agent_profile":"implementation",
		"default_tools_enabled":true,
		"default_workspace_mode":"worktree",
		"default_system_prompt":"Use project context.",
		"default_compact_tool_output":true
	}`)
	defaults, ok, err := handler.projectRuntime.GetProjectDefaults(t.Context(), created.Data.ID)
	if err != nil || !ok {
		t.Fatalf("project runtime defaults after create ok=%v err=%v, want stored defaults", ok, err)
	}
	if defaults.DefaultProvider != "openai" || defaults.DefaultModel != "gpt-5" || defaults.DefaultAgentProfile != "implementation" || defaults.DefaultWorkspaceMode != "worktree" || defaults.DefaultSystemPrompt != "Use project context." {
		t.Fatalf("project runtime defaults after create = %+v, want created runtime defaults", defaults)
	}
	if defaults.DefaultToolsEnabled == nil || !*defaults.DefaultToolsEnabled || defaults.DefaultCompactToolOutput == nil || !*defaults.DefaultCompactToolOutput {
		t.Fatalf("project runtime bool defaults after create = tools %v compact %v, want true/true", defaults.DefaultToolsEnabled, defaults.DefaultCompactToolOutput)
	}

	renamed := mustRequestJSONStatus[ProjectResponse](client, http.StatusOK, http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, `{
		"name":"Runtime Defaults Renamed"
	}`)
	if renamed.Data.DefaultProvider != "openai" || renamed.Data.DefaultModel != "gpt-5" {
		t.Fatalf("metadata-only update response defaults = %+v, want runtime defaults preserved", renamed.Data)
	}
	defaults, ok, err = handler.projectRuntime.GetProjectDefaults(t.Context(), created.Data.ID)
	if err != nil || !ok {
		t.Fatalf("project runtime defaults after rename ok=%v err=%v, want stored defaults", ok, err)
	}
	if defaults.DefaultProvider != "openai" || defaults.DefaultModel != "gpt-5" || defaults.DefaultAgentProfile != "implementation" {
		t.Fatalf("project runtime defaults after rename = %+v, want preserved defaults", defaults)
	}

	updated := mustRequestJSONStatus[ProjectResponse](client, http.StatusOK, http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, `{
		"default_provider":"anthropic",
		"default_model":"claude-sonnet-4-5",
		"default_agent_profile":"architecture",
		"default_tools_enabled":false
	}`)
	if updated.Data.DefaultProvider != "anthropic" || updated.Data.DefaultModel != "claude-sonnet-4-5" || updated.Data.DefaultAgentProfile != "architecture" {
		t.Fatalf("runtime update response defaults = %+v, want updated runtime defaults", updated.Data)
	}
	defaults, ok, err = handler.projectRuntime.GetProjectDefaults(t.Context(), created.Data.ID)
	if err != nil || !ok {
		t.Fatalf("project runtime defaults after update ok=%v err=%v, want stored defaults", ok, err)
	}
	if defaults.DefaultProvider != "anthropic" || defaults.DefaultModel != "claude-sonnet-4-5" || defaults.DefaultAgentProfile != "architecture" || defaults.DefaultToolsEnabled == nil || *defaults.DefaultToolsEnabled {
		t.Fatalf("project runtime defaults after update = %+v, want updated runtime defaults", defaults)
	}
}

func TestProjectsAPI_ReadsUseCairnlineReadModelWhenConfigured(t *testing.T) {
	t.Parallel()
	server := newProjectsCairnlineReadTestServer()

	createBody := []byte(`{
		"name":"Cairnline Project",
		"description":"project identity read projection",
		"roots":[{"id":"root_main","path":"/tmp/cairnline-project","kind":"git","git_remote":"git@example.com:hecate/hecate.git","git_branch":"main"}],
		"context_sources":[{
			"id":"ctx_agents",
			"kind":"workspace_instruction",
			"title":"AGENTS.md",
			"path":"AGENTS.md",
			"enabled":true,
			"format":"agents_md",
			"scope":"workspace",
			"trust_label":"workspace_guidance",
			"source_category":"instructions",
			"metadata":{"root_id":"root_main"}
		}],
		"default_provider":"openai",
		"default_model":"gpt-5",
		"default_agent_profile":"architecture",
		"default_tools_enabled":false,
		"default_workspace_mode":"worktree",
		"default_system_prompt":"Stay crisp.",
		"default_compact_tool_output":true
	}`)
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader(createBody)))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if created.Data.ReadBackend != "hecate" {
		t.Fatalf("created read_backend = %q, want hecate mutation response", created.Data.ReadBackend)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/hecate/v1/projects/"+created.Data.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("get status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var fetched ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &fetched); err != nil {
		t.Fatalf("decode get response: %v", err)
	}
	assertCairnlineProjectProjectionForTest(t, fetched.Data, created.Data.ID)

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/hecate/v1/projects", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("list status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var listed ProjectsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &listed); err != nil {
		t.Fatalf("decode list response: %v", err)
	}
	if len(listed.Data) != 1 {
		t.Fatalf("listed projects = %+v, want one project", listed.Data)
	}
	assertCairnlineProjectProjectionForTest(t, listed.Data[0], created.Data.ID)
}

func TestProjectsAPI_CairnlineReadsMatchHecateProjectProjection(t *testing.T) {
	t.Parallel()

	project := projectReadParityFixture()
	hecateServer := newSeededProjectsTestServer(t, config.Config{}, project)
	cairnlineServer := newSeededProjectsTestServer(t, config.Config{
		Projects: config.ProjectsConfig{CoordinationBackend: "cairnline"},
	}, project)

	hecateDetail := getProjectForTest(t, hecateServer, project.ID)
	cairnlineDetail := getProjectForTest(t, cairnlineServer, project.ID)
	assertProjectProjectionParity(t, hecateDetail, cairnlineDetail, "detail")

	hecateList := listProjectsForTest(t, hecateServer)
	cairnlineList := listProjectsForTest(t, cairnlineServer)
	if len(hecateList) != 1 || len(cairnlineList) != 1 {
		t.Fatalf("project list counts = hecate:%d cairnline:%d, want one each", len(hecateList), len(cairnlineList))
	}
	assertProjectProjectionParity(t, hecateList[0], cairnlineList[0], "list")
}

func TestProjectsAPI_CairnlineProjectListAndDetailUseEmbeddedMirrorMembership(t *testing.T) {
	t.Parallel()

	handler, server := newProjectsCairnlineMirrorTestServer(t)
	handler.config.Projects.CairnlineReadSource = "embedded"
	if err := handler.withCairnlineEmbeddedService(t.Context(), func(service *cairnline.Service) error {
		_, err := service.CreateProject(t.Context(), cairnline.Project{
			ID:          "proj_cairnline_only",
			Name:        "Cairnline only",
			Description: "Exists only in the embedded Cairnline mirror",
		})
		return err
	}); err != nil {
		t.Fatalf("seed embedded Cairnline project: %v", err)
	}
	seedCairnlineOnlyProjectGraphForTest(t, handler, "proj_cairnline_only")

	items := listProjectsForTest(t, server)
	if len(items) != 1 {
		t.Fatalf("project list = %+v, want one Cairnline-backed project", items)
	}
	if items[0].ID != "proj_cairnline_only" || items[0].ReadBackend != "cairnline" || items[0].Name != "Cairnline only" {
		t.Fatalf("project list item = %+v, want embedded Cairnline mirror membership", items[0])
	}

	detail := getProjectForTest(t, server, "proj_cairnline_only")
	if detail.ID != "proj_cairnline_only" || detail.ReadBackend != "cairnline" || detail.Name != "Cairnline only" {
		t.Fatalf("project detail = %+v, want embedded Cairnline mirror membership", detail)
	}

	cairnlineOnlyProjectRoutes := map[string][]string{
		"/hecate/v1/projects/proj_cairnline_only/setup-readiness":                            {`"read_backend":"cairnline"`, `"role_count":1`, `"skill_count":1`},
		"/hecate/v1/projects/proj_cairnline_only/health":                                     {`"read_backend":"cairnline"`, `"pending_memory_candidate_count":1`},
		"/hecate/v1/projects/proj_cairnline_only/operations/brief":                           {`"read_backend":"cairnline"`, `"project_id":"proj_cairnline_only"`},
		"/hecate/v1/projects/proj_cairnline_only/activity":                                   {`"read_backend":"cairnline"`, `"assignment_count":1`},
		"/hecate/v1/projects/proj_cairnline_only/skills":                                     {`"read_backend":"cairnline"`, `"id":"skill_cairnline_only"`},
		"/hecate/v1/projects/proj_cairnline_only/memory?include_disabled=1":                  {`"read_backend":"cairnline"`, `"id":"mem_cairnline_only"`},
		"/hecate/v1/projects/proj_cairnline_only/memory/candidates?include_resolved=1":       {`"read_backend":"cairnline"`, `"id":"memcand_cairnline_only"`},
		"/hecate/v1/projects/proj_cairnline_only/roles":                                      {`"read_backend":"cairnline"`, `"id":"role_cairnline_only"`},
		"/hecate/v1/projects/proj_cairnline_only/work-items":                                 {`"read_backend":"cairnline"`, `"id":"work_cairnline_only"`},
		"/hecate/v1/projects/proj_cairnline_only/work-items/work_cairnline_only":             {`"read_backend":"cairnline"`, `"id":"work_cairnline_only"`},
		"/hecate/v1/projects/proj_cairnline_only/work-items/work_cairnline_only/readiness":   {`"read_backend":"cairnline"`, `"work_item_id":"work_cairnline_only"`},
		"/hecate/v1/projects/proj_cairnline_only/work-items/work_cairnline_only/assignments": {`"read_backend":"cairnline"`, `"id":"asgn_cairnline_only"`},
		"/hecate/v1/projects/proj_cairnline_only/work-items/work_cairnline_only/artifacts":   {`"read_backend":"cairnline"`, `"id":"ev_cairnline_only"`, `"id":"rev_cairnline_only"`},
		"/hecate/v1/projects/proj_cairnline_only/work-items/work_cairnline_only/handoffs":    {`"read_backend":"cairnline"`, `"id":"handoff_cairnline_only"`},
	}
	for path, fragments := range cairnlineOnlyProjectRoutes {
		assertProjectRouteOKContainsForTest(t, server, path, fragments...)
	}
}

func assertProjectRouteOKContainsForTest(t *testing.T, server http.Handler, path string, fragments ...string) {
	t.Helper()
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("GET %s status = %d body=%s, want 200", path, rec.Code, rec.Body.String())
	}
	body := rec.Body.String()
	for _, fragment := range fragments {
		if !strings.Contains(body, fragment) {
			t.Fatalf("GET %s body = %s, want fragment %q", path, body, fragment)
		}
	}
}

func TestProjectsAPI_CairnlineConfiguredProjectDetailReadsEmbeddedMirror(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineMirrorTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Embedded Mirror Read"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	service, store, err := cairnline.NewSQLiteService(t.Context(), handler.cairnlineEmbeddedDatabasePath())
	if err != nil {
		t.Fatalf("open Cairnline mirror: %v", err)
	}
	if _, _, err := service.CreateRoot(t.Context(), created.Data.ID, cairnline.Root{
		ID:     "root_mirror_only",
		Path:   "/workspace/mirror-only",
		Kind:   "local",
		Active: true,
	}); err != nil {
		store.Close()
		t.Fatalf("CreateRoot(root_mirror_only): %v", err)
	}
	store.Close()

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/hecate/v1/projects/"+created.Data.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("detail status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var detail ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &detail); err != nil {
		t.Fatalf("decode detail response: %v", err)
	}
	if detail.Data.ReadBackend != "cairnline" {
		t.Fatalf("read backend = %q, want cairnline", detail.Data.ReadBackend)
	}
	if len(detail.Data.Roots) != 1 || detail.Data.Roots[0].ID != "root_mirror_only" || detail.Data.Roots[0].Path != "/workspace/mirror-only" {
		t.Fatalf("detail roots = %+v, want mirror-only root from embedded Cairnline DB", detail.Data.Roots)
	}
}

func TestProjectsAPI_StrictEmbeddedReadModelReadsProjectsWithoutHecateStore(t *testing.T) {
	t.Parallel()
	handler := NewHandler(config.Config{
		Server: config.ServerConfig{DataDir: t.TempDir()},
		Projects: config.ProjectsConfig{
			CoordinationBackend: "cairnline",
			CairnlineReadSource: "embedded",
		},
	}, quietLogger(), nil, nil, nil, nil)
	server := NewServer(quietLogger(), handler)
	client := newAPITestClient(t, server)
	const projectID = "proj_embedded_project"

	if err := handler.withCairnlineEmbeddedService(t.Context(), func(service *cairnline.Service) error {
		_, err := service.CreateProject(t.Context(), cairnline.Project{
			ID:            projectID,
			Name:          "Embedded Project",
			Description:   "Read directly from Cairnline.",
			DefaultRootID: "root_main",
			Roots: []cairnline.Root{{
				ID:        "root_main",
				Path:      "/workspace/embedded",
				Kind:      "git",
				GitBranch: "main",
				Active:    true,
			}},
			ContextSources: []cairnline.Source{{
				ID:         "ctx_agents",
				Kind:       "workspace_instruction",
				Title:      "AGENTS.md",
				Locator:    "AGENTS.md",
				Enabled:    true,
				Format:     "agents_md",
				TrustLabel: "workspace_guidance",
				Metadata:   map[string]string{"root_id": "root_main"},
			}},
		})
		return err
	}); err != nil {
		t.Fatalf("seed embedded Cairnline project: %v", err)
	}

	listed := mustRequestJSON[ProjectsResponse](client, http.MethodGet, "/hecate/v1/projects", "")
	if listed.Object != "projects" || len(listed.Data) != 1 {
		t.Fatalf("projects response = %+v, want one embedded Cairnline project", listed)
	}
	assertStrictEmbeddedProjectProjectionForTest(t, listed.Data[0], projectID)

	detail := mustRequestJSON[ProjectResponse](client, http.MethodGet, "/hecate/v1/projects/"+projectID, "")
	assertStrictEmbeddedProjectProjectionForTest(t, detail.Data, projectID)

	client.mustRequestStatus(http.StatusNotFound, http.MethodGet, "/hecate/v1/projects/proj_missing", "")
}

func TestProjectsAPI_MirrorsIdentityMutationsToCairnlineWhenConfigured(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineMirrorTestServer(t)

	createBody := []byte(`{
		"name":"Mirror Project",
		"description":"project identity mirror",
		"roots":[{"id":"root_main","path":"/workspace/main","kind":"git","git_branch":"main"}],
		"context_sources":[{"id":"ctx_agents","path":"AGENTS.md","kind":"workspace_instruction","title":"AGENTS.md"}],
		"default_provider":"openai",
		"default_model":"gpt-5"
	}`)
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader(createBody)))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if mirrored.ID != created.Data.ID || mirrored.Name != "Mirror Project" || mirrored.DefaultRootID != "root_main" {
		t.Fatalf("mirrored project = %+v, want created project identity", mirrored)
	}
	if len(mirrored.Roots) != 1 || mirrored.Roots[0].ID != "root_main" || mirrored.Roots[0].Path != "/workspace/main" {
		t.Fatalf("mirrored roots = %+v, want root_main", mirrored.Roots)
	}
	if len(mirrored.ContextSources) != 1 || mirrored.ContextSources[0].ID != "ctx_agents" || mirrored.ContextSources[0].Locator != "AGENTS.md" {
		t.Fatalf("mirrored context sources = %+v, want AGENTS.md source", mirrored.ContextSources)
	}
	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{
		"name":"Mirrored Rename",
		"default_model":"gpt-5.1"
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("update status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if mirrored.Name != "Mirrored Rename" {
		t.Fatalf("mirrored name = %q, want patched name", mirrored.Name)
	}
	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+created.Data.ID+"/roots", bytes.NewReader([]byte(`{
		"id":"root_worktree",
		"path":"/workspace/.worktrees/feature",
		"kind":"git_worktree",
		"git_branch":"feature/mirror"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create root status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if len(mirrored.Roots) != 2 || mirrored.Roots[1].ID != "root_worktree" || mirrored.Roots[1].GitBranch != "feature/mirror" {
		t.Fatalf("mirrored roots after create = %+v, want worktree root", mirrored.Roots)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID+"/roots/root_worktree", bytes.NewReader([]byte(`{
		"path":"/workspace/.worktrees/root-mirror-updated",
		"kind":"git_worktree",
		"git_branch":"feature/root-mirror-updated",
		"active":false
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("update root status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	worktreeRoot := findMirroredCairnlineRootForTest(mirrored.Roots, "root_worktree")
	if worktreeRoot == nil || worktreeRoot.Path != "/workspace/.worktrees/root-mirror-updated" || worktreeRoot.GitBranch != "feature/root-mirror-updated" || worktreeRoot.Active {
		t.Fatalf("mirrored root_worktree after update = %+v in %+v, want inactive updated worktree root", worktreeRoot, mirrored.Roots)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+created.Data.ID+"/roots/root_worktree", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete root status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if len(mirrored.Roots) != 1 || findMirroredCairnlineRootForTest(mirrored.Roots, "root_worktree") != nil || findMirroredCairnlineRootForTest(mirrored.Roots, "root_main") == nil {
		t.Fatalf("mirrored roots after delete = %+v, want only original root", mirrored.Roots)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+created.Data.ID+"/context-sources", bytes.NewReader([]byte(`{
		"id":"ctx_design",
		"path":"docs/design/accepted/projects.md",
		"kind":"doc",
		"title":"Projects"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create source status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if len(mirrored.ContextSources) != 2 || mirrored.ContextSources[1].ID != "ctx_design" || mirrored.ContextSources[1].Locator != "docs/design/accepted/projects.md" {
		t.Fatalf("mirrored context sources after create = %+v, want design source", mirrored.ContextSources)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID+"/context-sources/ctx_design", bytes.NewReader([]byte(`{
		"path":"docs/design/proposals/cairnline-portable-project-coordination.md",
		"kind":"doc",
		"title":"Cairnline proposal",
		"enabled":false,
		"trust_label":"workspace_guidance"
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("update source status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	designSource := findMirroredCairnlineSourceForTest(mirrored.ContextSources, "ctx_design")
	if designSource == nil || designSource.Title != "Cairnline proposal" || designSource.Locator != "docs/design/proposals/cairnline-portable-project-coordination.md" || designSource.Enabled {
		t.Fatalf("mirrored ctx_design after update = %+v in %+v, want disabled Cairnline proposal source", designSource, mirrored.ContextSources)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+created.Data.ID+"/context-sources/ctx_design", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete source status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if len(mirrored.ContextSources) != 1 || findMirroredCairnlineSourceForTest(mirrored.ContextSources, "ctx_design") != nil || findMirroredCairnlineSourceForTest(mirrored.ContextSources, "ctx_agents") == nil {
		t.Fatalf("mirrored context sources after delete = %+v, want only original AGENTS.md source", mirrored.ContextSources)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+created.Data.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	service, store, err := cairnline.NewSQLiteService(t.Context(), handler.cairnlineEmbeddedDatabasePath())
	if err != nil {
		t.Fatalf("open Cairnline mirror after delete: %v", err)
	}
	defer store.Close()
	if _, err := service.GetProject(t.Context(), created.Data.ID); !errors.Is(err, cairnline.ErrNotFound) {
		t.Fatalf("mirrored deleted project error = %v, want ErrNotFound", err)
	}
}

func TestProjectsAPI_CairnlineIdentityAuthorityCommitsCreateFirst(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineIdentityAuthorityTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Identity Authority",
		"description":"created through Cairnline",
		"roots":[{"id":"root_main","path":"/workspace/identity","kind":"git","git_branch":"main"}],
		"context_sources":[{"id":"ctx_agents","path":"AGENTS.md","kind":"workspace_instruction","title":"AGENTS.md","format":"agents_md"}],
		"default_provider":"openai",
		"default_model":"gpt-5",
		"default_workspace_mode":"worktree"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if created.Data.Name != "Identity Authority" || created.Data.DefaultRootID != "root_main" || created.Data.DefaultProvider != "openai" || created.Data.DefaultModel != "gpt-5" || len(created.Data.Roots) != 1 || len(created.Data.ContextSources) != 1 {
		t.Fatalf("created project = %+v, want Cairnline-authored project shadowed into Hecate", created.Data)
	}
	if created.Data.ReadBackend != "cairnline" {
		t.Fatalf("created read_backend = %q, want Cairnline-authoritative mutation response", created.Data.ReadBackend)
	}

	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if mirrored.Name != "Identity Authority" || mirrored.Description != "created through Cairnline" || mirrored.DefaultRootID != "root_main" || len(mirrored.Roots) != 1 || len(mirrored.ContextSources) != 1 {
		t.Fatalf("mirrored project = %+v, want identity create committed to Cairnline", mirrored)
	}
}

func TestProjectsAPI_CairnlineReplacementModeCreatesCairnlineOnlyIdentity(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Replacement Identity",
		"description":"created only in Cairnline",
		"roots":[{"id":"root_main","path":"/workspace/replacement","kind":"git","git_branch":"main"}],
		"default_provider":"openai",
		"default_model":"gpt-5"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if created.Data.Name != "Replacement Identity" || created.Data.DefaultRootID != "root_main" || created.Data.DefaultProvider != "openai" || created.Data.DefaultModel != "gpt-5" {
		t.Fatalf("created project = %+v, want Cairnline-authored replacement identity", created.Data)
	}
	if created.Data.ReadBackend != "cairnline" {
		t.Fatalf("created read_backend = %q, want Cairnline-authoritative replacement response", created.Data.ReadBackend)
	}
	if _, ok, err := handler.projects.Get(t.Context(), created.Data.ID); err != nil || ok {
		t.Fatalf("Hecate project store ok=%v err=%v after replacement create, want no native identity row", ok, err)
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if mirrored.Name != "Replacement Identity" || mirrored.Description != "created only in Cairnline" || mirrored.DefaultRootID != "root_main" || len(mirrored.Roots) != 1 {
		t.Fatalf("mirrored project = %+v, want Cairnline-only replacement identity", mirrored)
	}
	listed := listProjectsForTest(t, server)
	if len(listed) != 1 || listed[0].ID != created.Data.ID || listed[0].ReadBackend != "cairnline" {
		t.Fatalf("listed projects = %+v, want strict embedded Cairnline read of replacement identity", listed)
	}
	detail := getProjectForTest(t, server, created.Data.ID)
	if detail.ID != created.Data.ID || detail.ReadBackend != "cairnline" || detail.Name != "Replacement Identity" {
		t.Fatalf("project detail = %+v, want strict embedded Cairnline replacement identity", detail)
	}
}

func TestProjectsAPI_CairnlineReplacementModeIgnoresLastOpenedAtPatch(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	client := newAPITestClient(t, server)

	created := mustRequestJSONStatus[ProjectResponse](client, http.StatusCreated, http.MethodPost, "/hecate/v1/projects", `{
		"name":"Replacement Auto Open"
	}`)
	if _, ok, err := handler.projects.Get(t.Context(), created.Data.ID); err != nil || ok {
		t.Fatalf("Hecate project store ok=%v err=%v after replacement create, want no native identity row", ok, err)
	}

	openedAt := time.Date(2026, 7, 19, 9, 30, 0, 0, time.UTC).Format(time.RFC3339Nano)
	opened := mustRequestJSONStatus[ProjectResponse](client, http.StatusOK, http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, fmt.Sprintf(`{
		"last_opened_at":%q
	}`, openedAt))
	if opened.Data.ID != created.Data.ID || opened.Data.Name != "Replacement Auto Open" || opened.Data.ReadBackend != "cairnline" {
		t.Fatalf("last-opened response = %+v, want Cairnline-backed created project", opened.Data)
	}
	if opened.Data.LastOpenedAt != "" {
		t.Fatalf("last_opened_at = %q, want omitted without native Hecate project state", opened.Data.LastOpenedAt)
	}
	if _, ok, err := handler.projects.Get(t.Context(), created.Data.ID); err != nil || ok {
		t.Fatalf("Hecate project store ok=%v err=%v after last-opened patch, want no native identity row", ok, err)
	}
}

func TestProjectsAPI_CairnlineReplacementModeRejectsDuplicateNameAndRootPath(t *testing.T) {
	t.Parallel()
	_, server := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	client := newAPITestClient(t, server)

	created := mustRequestJSONStatus[ProjectResponse](client, http.StatusCreated, http.MethodPost, "/hecate/v1/projects", `{
		"name":"Replacement Duplicate",
		"roots":[{"id":"root_main","path":"/workspace/replacement-duplicate","kind":"git"}]
	}`)

	nameConflict := client.mustRequestStatus(http.StatusConflict, http.MethodPost, "/hecate/v1/projects", `{
		"name":"Replacement Duplicate",
		"roots":[{"id":"root_other","path":"/workspace/replacement-duplicate-other","kind":"git"}]
	}`)
	if !strings.Contains(nameConflict.Body.String(), "project name") {
		t.Fatalf("duplicate name response = %s, want project name conflict", nameConflict.Body.String())
	}

	rootConflict := client.mustRequestStatus(http.StatusConflict, http.MethodPost, "/hecate/v1/projects", fmt.Sprintf(`{
		"name":"Replacement Duplicate Root",
		"roots":[{"id":"root_conflict","path":%q,"kind":"git"}]
	}`, created.Data.Roots[0].Path))
	if !strings.Contains(rootConflict.Body.String(), "project root path") {
		t.Fatalf("duplicate root response = %s, want project root path conflict", rootConflict.Body.String())
	}

	other := mustRequestJSONStatus[ProjectResponse](client, http.StatusCreated, http.MethodPost, "/hecate/v1/projects", `{
		"name":"Replacement Unique",
		"roots":[{"id":"root_unique","path":"/workspace/replacement-unique","kind":"git"}]
	}`)
	renameConflict := client.mustRequestStatus(http.StatusConflict, http.MethodPatch, "/hecate/v1/projects/"+other.Data.ID, `{
		"name":"Replacement Duplicate"
	}`)
	if !strings.Contains(renameConflict.Body.String(), "project name") {
		t.Fatalf("rename conflict response = %s, want project name conflict", renameConflict.Body.String())
	}
	updateRootConflict := client.mustRequestStatus(http.StatusConflict, http.MethodPatch, "/hecate/v1/projects/"+other.Data.ID, fmt.Sprintf(`{
		"roots":[{"id":"root_unique","path":%q,"kind":"git"}]
	}`, created.Data.Roots[0].Path))
	if !strings.Contains(updateRootConflict.Body.String(), "project root path") {
		t.Fatalf("update root conflict response = %s, want project root path conflict", updateRootConflict.Body.String())
	}
}

func TestProjectsAPI_CairnlineReplacementModeSkipsNativeProjectRowShadows(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	client := newAPITestClient(t, server)

	created := mustRequestJSONStatus[ProjectResponse](client, http.StatusCreated, http.MethodPost, "/hecate/v1/projects", `{
		"name":"Replacement Project Row",
		"roots":[{"id":"root_main","path":"/workspace/replacement-row","kind":"git","git_branch":"main"}]
	}`)
	projectID := created.Data.ID
	if _, err := handler.projects.Create(t.Context(), projects.Project{
		ID:          projectID,
		Name:        "Stale native row",
		Description: "This compatibility row should not be refreshed.",
		Roots: []projects.Root{{
			ID:     "root_native",
			Path:   "/workspace/native-row",
			Kind:   "git",
			Active: true,
		}},
		ContextSources: []projects.ContextSource{{
			ID:      "ctx_native",
			Path:    "NATIVE.md",
			Kind:    "doc",
			Title:   "Native",
			Enabled: true,
		}},
		DefaultRootID:   "root_native",
		DefaultProvider: "native",
		DefaultModel:    "native-model",
	}); err != nil {
		t.Fatalf("seed native compatibility project row: %v", err)
	}

	updated := mustRequestJSONStatus[ProjectResponse](client, http.StatusOK, http.MethodPatch, "/hecate/v1/projects/"+projectID, `{
		"name":"Replacement Project Row Updated",
		"description":"Cairnline owns the replacement row.",
		"default_root_id":"root_main",
		"default_provider":"anthropic",
		"default_model":"claude-sonnet-4-5"
	}`)
	if updated.Data.Name != "Replacement Project Row Updated" || updated.Data.DefaultRootID != "root_main" || updated.Data.DefaultProvider != "anthropic" {
		t.Fatalf("metadata update response = %+v, want Cairnline-updated metadata/defaults", updated.Data)
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, projectID)
	if mirrored.Name != "Replacement Project Row Updated" || mirrored.DefaultRootID != "root_main" {
		t.Fatalf("Cairnline project after metadata update = %+v, want updated portable row", mirrored)
	}
	native, ok, err := handler.projects.Get(t.Context(), projectID)
	if err != nil || !ok {
		t.Fatalf("native compatibility row = ok %v err %v, want seeded stale row", ok, err)
	}
	if native.Name != "Stale native row" || native.DefaultProvider != "native" || native.DefaultRootID != "root_native" {
		t.Fatalf("native compatibility row after metadata update = %+v, want stale row unchanged", native)
	}
	runtimeDefaults, ok, err := handler.projectRuntime.GetProjectDefaults(t.Context(), projectID)
	if err != nil || !ok {
		t.Fatalf("project runtime defaults ok=%v err=%v, want Hecate runtime defaults", ok, err)
	}
	if runtimeDefaults.DefaultProvider != "anthropic" || runtimeDefaults.DefaultModel != "claude-sonnet-4-5" {
		t.Fatalf("project runtime defaults = %+v, want provider/model runtime overlay", runtimeDefaults)
	}

	renamed := mustRequestJSONStatus[ProjectResponse](client, http.StatusOK, http.MethodPatch, "/hecate/v1/projects/"+projectID, `{
		"description":"Rename without changing runtime defaults."
	}`)
	if renamed.Data.DefaultProvider != "anthropic" || renamed.Data.DefaultModel != "claude-sonnet-4-5" {
		t.Fatalf("metadata-only update defaults = provider/model %q/%q, want preserved runtime overlay", renamed.Data.DefaultProvider, renamed.Data.DefaultModel)
	}
	runtimeDefaults, ok, err = handler.projectRuntime.GetProjectDefaults(t.Context(), projectID)
	if err != nil || !ok {
		t.Fatalf("project runtime defaults after metadata-only update ok=%v err=%v, want preserved defaults", ok, err)
	}
	if runtimeDefaults.DefaultProvider != "anthropic" || runtimeDefaults.DefaultModel != "claude-sonnet-4-5" {
		t.Fatalf("project runtime defaults after metadata-only update = %+v, want preserved provider/model", runtimeDefaults)
	}

	withRoot := mustRequestJSONStatus[ProjectResponse](client, http.StatusCreated, http.MethodPost, "/hecate/v1/projects/"+projectID+"/roots", `{
		"id":"root_feature",
		"path":"/workspace/replacement-row-feature",
		"kind":"git_worktree",
		"git_branch":"feature/replacement-row",
		"active":false
	}`)
	if findProjectResponseRootForTest(withRoot.Data.Roots, "root_feature") == nil {
		t.Fatalf("root create response roots = %+v, want Cairnline-created root_feature", withRoot.Data.Roots)
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, projectID)
	if findMirroredCairnlineRootForTest(mirrored.Roots, "root_feature") == nil {
		t.Fatalf("Cairnline roots after root create = %+v, want root_feature", mirrored.Roots)
	}
	native, ok, err = handler.projects.Get(t.Context(), projectID)
	if err != nil || !ok {
		t.Fatalf("native compatibility row after root create = ok %v err %v, want seeded stale row", ok, err)
	}
	if findProjectRootByIDForTest(native.Roots, "root_feature") != nil || findProjectRootByIDForTest(native.Roots, "root_native") == nil {
		t.Fatalf("native roots after root create = %+v, want stale native roots only", native.Roots)
	}

	withSource := mustRequestJSONStatus[ProjectResponse](client, http.StatusCreated, http.MethodPost, "/hecate/v1/projects/"+projectID+"/context-sources", `{
		"id":"ctx_agents",
		"path":"AGENTS.md",
		"kind":"workspace_instruction",
		"title":"AGENTS.md",
		"format":"agents_md",
		"scope":"workspace",
		"trust_label":"workspace_guidance"
	}`)
	if findProjectResponseContextSourceForTest(withSource.Data.ContextSources, "ctx_agents") == nil {
		t.Fatalf("source create response sources = %+v, want ctx_agents", withSource.Data.ContextSources)
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, projectID)
	if findMirroredCairnlineSourceForTest(mirrored.ContextSources, "ctx_agents") == nil {
		t.Fatalf("Cairnline sources after source create = %+v, want ctx_agents", mirrored.ContextSources)
	}
	native, ok, err = handler.projects.Get(t.Context(), projectID)
	if err != nil || !ok {
		t.Fatalf("native compatibility row after source create = ok %v err %v, want seeded stale row", ok, err)
	}
	if findProjectContextSourceByIDForTest(native.ContextSources, "ctx_agents") != nil || findProjectContextSourceByIDForTest(native.ContextSources, "ctx_native") == nil {
		t.Fatalf("native sources after source create = %+v, want stale native sources only", native.ContextSources)
	}
}

func TestProjectsAPI_CairnlineReplacementModeImpliesPortableAuthority(t *testing.T) {
	t.Parallel()
	handler := NewHandler(config.Config{
		Server: config.ServerConfig{DataDir: t.TempDir()},
		Projects: config.ProjectsConfig{
			CoordinationBackend:      "cairnline",
			CairnlineConnector:       "embedded",
			CairnlineReadSource:      "embedded",
			CairnlineReplacementMode: "embedded",
		},
	}, quietLogger(), nil, nil, nil, nil)
	handler.SetProjectStore(projects.NewMemoryStore())
	server := NewServer(quietLogger(), handler)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Replacement Identity",
		"description":"replacement mode implies portable write authority",
		"default_provider":"openai",
		"default_model":"gpt-5"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if _, ok, err := handler.projects.Get(t.Context(), created.Data.ID); err != nil || ok {
		t.Fatalf("Hecate project store ok=%v err=%v after replacement-mode create, want no native identity shadow", ok, err)
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if mirrored.Name != "Replacement Identity" || mirrored.Description != "replacement mode implies portable write authority" {
		t.Fatalf("mirrored project = %+v, want Cairnline-owned replacement identity", mirrored)
	}
	if !handler.config.ProjectsUseCairnlineOnly() {
		t.Fatal("ProjectsUseCairnlineOnly() = false, want replacement mode to select Cairnline-only authority")
	}
}

func TestProjectsAPI_CairnlineIdentityAuthorityCommitsDeleteFirst(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineIdentityAuthorityTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Identity Delete Authority",
		"roots":[{"id":"root_main","path":"/workspace/delete-authority","kind":"git"}],
		"default_provider":"openai",
		"default_model":"gpt-5"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID); mirrored.ID != created.Data.ID {
		t.Fatalf("mirrored project = %+v, want created project before delete", mirrored)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+created.Data.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if _, ok, err := handler.projects.Get(t.Context(), created.Data.ID); err != nil || ok {
		t.Fatalf("Hecate project after delete ok=%v err=%v, want missing", ok, err)
	}
	service, store, err := cairnline.NewSQLiteService(t.Context(), handler.cairnlineEmbeddedDatabasePath())
	if err != nil {
		t.Fatalf("open Cairnline mirror after delete: %v", err)
	}
	defer store.Close()
	if _, err := service.GetProject(t.Context(), created.Data.ID); !errors.Is(err, cairnline.ErrNotFound) {
		t.Fatalf("Cairnline project after delete error = %v, want ErrNotFound", err)
	}
}

func TestProjectsAPI_CairnlineIdentityAuthorityDeletesCairnlineOnlyProject(t *testing.T) {
	t.Parallel()
	const projectID = "proj_identity_delete_cairnline_only"
	handler, server := newProjectsCairnlineIdentityAuthorityTestServer(t)
	handler.SetProjectWorkStore(projectwork.NewMemoryStore())
	chatStore := chat.NewMemoryStore()
	handler.SetAgentChatStore(chatStore)
	runner := &fakeAgentChatRunner{}
	handler.SetAgentChatRunner(runner)
	if err := handler.withCairnlineEmbeddedService(t.Context(), func(service *cairnline.Service) error {
		_, err := service.CreateProject(t.Context(), cairnline.Project{
			ID:   projectID,
			Name: "Cairnline-only delete",
		})
		return err
	}); err != nil {
		t.Fatalf("seed Cairnline-only project: %v", err)
	}
	if _, err := handler.projectWork.CreateWorkItem(t.Context(), projectwork.WorkItem{
		ID:        "work_shadow",
		ProjectID: projectID,
		Title:     "Shadow cleanup",
	}); err != nil {
		t.Fatalf("seed Hecate shadow work item: %v", err)
	}
	if _, err := chatStore.Create(t.Context(), chat.Session{
		ID:        "chat_cairnline_only_project",
		ProjectID: projectID,
		AgentID:   chat.DefaultAgentID,
	}); err != nil {
		t.Fatalf("seed Hecate chat shadow: %v", err)
	}
	if _, err := chatStore.Create(t.Context(), chat.Session{
		ID:              "chat_cairnline_only_external",
		ProjectID:       projectID,
		AgentID:         "codex",
		DriverKind:      "acp",
		NativeSessionID: "native_cairnline_only_external",
	}); err != nil {
		t.Fatalf("seed external chat shadow: %v", err)
	}
	if _, err := chatStore.Create(t.Context(), chat.Session{
		ID:        "chat_other_project",
		ProjectID: "proj_other",
		AgentID:   chat.DefaultAgentID,
	}); err != nil {
		t.Fatalf("seed unrelated chat: %v", err)
	}
	if _, ok, err := handler.projects.Get(t.Context(), projectID); err != nil || ok {
		t.Fatalf("native project exists = %t err=%v, want missing before delete", ok, err)
	}

	deleted := mustRequestJSONStatus[ProjectDeleteResponse](newAPITestClient(t, server), http.StatusOK, http.MethodDelete, "/hecate/v1/projects/"+projectID, "")
	if deleted.Data.ProjectID != projectID || deleted.Data.ProjectName != "Cairnline-only delete" || deleted.Data.ProjectWorkRowsDeleted != 1 || deleted.Data.ChatSessionsDeleted != 2 {
		t.Fatalf("delete response = %+v, want Cairnline project identity plus shadow work/chat cleanup", deleted.Data)
	}
	service, store, err := cairnline.NewSQLiteService(t.Context(), handler.cairnlineEmbeddedDatabasePath())
	if err != nil {
		t.Fatalf("open Cairnline mirror after delete: %v", err)
	}
	defer store.Close()
	if _, err := service.GetProject(t.Context(), projectID); !errors.Is(err, cairnline.ErrNotFound) {
		t.Fatalf("Cairnline project after delete error = %v, want ErrNotFound", err)
	}
	workItems, err := handler.projectWork.ListWorkItems(t.Context(), projectID)
	if err != nil {
		t.Fatalf("ListWorkItems after delete: %v", err)
	}
	if len(workItems) != 0 {
		t.Fatalf("shadow work items after delete = %+v, want none", workItems)
	}
	sessions, err := chatStore.List(t.Context())
	if err != nil {
		t.Fatalf("List chat sessions after delete: %v", err)
	}
	if len(sessions) != 1 || sessions[0].ID != "chat_other_project" {
		t.Fatalf("chat sessions after delete = %+v, want only unrelated chat", sessions)
	}
	if len(runner.deletedSessions) != 1 || runner.deletedSessions[0] != "chat_cairnline_only_external" {
		t.Fatalf("deleted native sessions = %#v, want external project chat deleted", runner.deletedSessions)
	}
}

func TestProjectsAPI_CairnlineIdentityAuthorityRollsBackCairnlineOnlyDeleteWhenShadowCleanupFails(t *testing.T) {
	t.Parallel()
	const projectID = "proj_identity_delete_cairnline_only_rollback"
	handler, server := newProjectsCairnlineIdentityAuthorityTestServer(t)
	handler.SetProjectSkillStore(failingProjectSkillDeleteStore{
		Store: projectskills.NewMemoryStore(),
		err:   errors.New("skill cleanup failed"),
	})
	if err := handler.withCairnlineEmbeddedService(t.Context(), func(service *cairnline.Service) error {
		_, err := service.CreateProject(t.Context(), cairnline.Project{
			ID:   projectID,
			Name: "Cairnline-only rollback",
		})
		return err
	}); err != nil {
		t.Fatalf("seed Cairnline-only project: %v", err)
	}
	if _, ok, err := handler.projects.Get(t.Context(), projectID); err != nil || ok {
		t.Fatalf("native project exists = %t err=%v, want missing before delete", ok, err)
	}

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+projectID, nil))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("delete status = %d body=%s, want 500", rec.Code, rec.Body.String())
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, projectID)
	if mirrored.Name != "Cairnline-only rollback" {
		t.Fatalf("rolled-back Cairnline project = %+v, want restored project", mirrored)
	}
}

func TestProjectsAPI_CairnlineOnlyDeleteRollbackPreservesConcurrentUnrelatedProjectUpdate(t *testing.T) {
	t.Parallel()
	const (
		deletedProjectID = "proj_identity_delete_concurrent_rollback"
		otherProjectID   = "proj_identity_delete_concurrent_other"
	)
	handler, server := newProjectsCairnlineIdentityAuthorityTestServer(t)
	cleanupStarted := make(chan struct{})
	releaseCleanup := make(chan struct{})
	var releaseOnce sync.Once
	release := func() {
		releaseOnce.Do(func() { close(releaseCleanup) })
	}
	t.Cleanup(release)
	handler.SetProjectSkillStore(&blockingFailingProjectSkillDeleteStore{
		Store:   projectskills.NewMemoryStore(),
		started: cleanupStarted,
		release: releaseCleanup,
		err:     errors.New("skill cleanup failed"),
	})
	if err := handler.withCairnlineEmbeddedService(t.Context(), func(service *cairnline.Service) error {
		if _, err := service.CreateProject(t.Context(), cairnline.Project{
			ID:   deletedProjectID,
			Name: "Deleted project",
		}); err != nil {
			return err
		}
		_, err := service.CreateProject(t.Context(), cairnline.Project{
			ID:   otherProjectID,
			Name: "Other project before concurrent update",
		})
		return err
	}); err != nil {
		t.Fatalf("seed Cairnline projects: %v", err)
	}

	deleteDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+deletedProjectID, nil))
		deleteDone <- rec
	}()
	select {
	case <-cleanupStarted:
	case rec := <-deleteDone:
		t.Fatalf("project deletion completed before blocking cleanup: status=%d body=%s", rec.Code, rec.Body.String())
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for Hecate shadow cleanup")
	}

	service, store, err := cairnline.NewSQLiteService(t.Context(), handler.cairnlineEmbeddedDatabasePath())
	if err != nil {
		t.Fatalf("open Cairnline during blocked cleanup: %v", err)
	}
	defer store.Close()
	if _, err := service.GetProject(t.Context(), deletedProjectID); !errors.Is(err, cairnline.ErrNotFound) {
		t.Fatalf("deleted project during shadow cleanup error = %v, want ErrNotFound", err)
	}
	other, err := service.GetProject(t.Context(), otherProjectID)
	if err != nil {
		t.Fatalf("get unrelated project during cleanup: %v", err)
	}
	other.Name = "Other project after concurrent update"
	if _, err := service.UpdateProject(t.Context(), other); err != nil {
		t.Fatalf("update unrelated project during cleanup: %v", err)
	}

	release()
	var rec *httptest.ResponseRecorder
	select {
	case rec = <-deleteDone:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for failed project deletion")
	}
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("delete status = %d body=%s, want 500", rec.Code, rec.Body.String())
	}
	restored, err := service.GetProject(t.Context(), deletedProjectID)
	if err != nil {
		t.Fatalf("get restored deleted project: %v", err)
	}
	if restored.Name != "Deleted project" {
		t.Fatalf("restored deleted project name = %q, want %q", restored.Name, "Deleted project")
	}
	other, err = service.GetProject(t.Context(), otherProjectID)
	if err != nil {
		t.Fatalf("get unrelated project after rollback: %v", err)
	}
	if other.Name != "Other project after concurrent update" {
		t.Fatalf("unrelated project name after rollback = %q, want concurrent update preserved", other.Name)
	}
}

func TestProjectsAPI_CairnlineOnlyDeleteRollbackFencesSameProjectFacadeMutation(t *testing.T) {
	t.Parallel()
	const (
		deletedProjectID = "proj_delete_fenced"
		otherProjectID   = "proj_delete_fenced_other"
	)
	handler, server := newProjectsCairnlineReplacementIdentityAuthorityTestServer(t)
	handler.SetProjectWorkStore(projectwork.NewMemoryStore())
	cleanupStarted := make(chan struct{})
	releaseCleanup := make(chan struct{})
	var releaseOnce sync.Once
	release := func() {
		releaseOnce.Do(func() { close(releaseCleanup) })
	}
	t.Cleanup(release)
	handler.SetProjectSkillStore(&blockingFailingProjectSkillDeleteStore{
		Store:   projectskills.NewMemoryStore(),
		started: cleanupStarted,
		release: releaseCleanup,
		err:     errors.New("skill cleanup failed"),
	})
	if err := handler.withCairnlineEmbeddedService(t.Context(), func(service *cairnline.Service) error {
		if _, err := service.CreateProject(t.Context(), cairnline.Project{
			ID:   deletedProjectID,
			Name: "Deleted project before rollback",
		}); err != nil {
			return err
		}
		_, err := service.CreateProject(t.Context(), cairnline.Project{
			ID:   otherProjectID,
			Name: "Other project before update",
		})
		return err
	}); err != nil {
		t.Fatalf("seed Cairnline projects: %v", err)
	}

	deleteDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+deletedProjectID, nil))
		deleteDone <- rec
	}()
	select {
	case <-cleanupStarted:
	case rec := <-deleteDone:
		t.Fatalf("project deletion completed before blocking cleanup: status=%d body=%s", rec.Code, rec.Body.String())
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for Hecate shadow cleanup")
	}

	sameProjectUpdate := httptest.NewRecorder()
	server.ServeHTTP(sameProjectUpdate, httptest.NewRequest(
		http.MethodPatch,
		"/hecate/v1/projects/"+deletedProjectID,
		bytes.NewReader([]byte(`{"name":"Same project after rollback"}`)),
	))
	if sameProjectUpdate.Code != http.StatusConflict {
		t.Fatalf("same-project update status = %d body=%s, want conflict during delete cleanup", sameProjectUpdate.Code, sameProjectUpdate.Body.String())
	}

	otherProjectUpdateDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		rec := httptest.NewRecorder()
		server.ServeHTTP(rec, httptest.NewRequest(
			http.MethodPatch,
			"/hecate/v1/projects/"+otherProjectID,
			bytes.NewReader([]byte(`{"name":"Other project during cleanup"}`)),
		))
		otherProjectUpdateDone <- rec
	}()
	select {
	case rec := <-otherProjectUpdateDone:
		if rec.Code != http.StatusOK {
			t.Fatalf("different-project update status = %d body=%s, want 200", rec.Code, rec.Body.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("different-project update was blocked by unrelated project deletion")
	}

	release()
	select {
	case rec := <-deleteDone:
		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("delete status = %d body=%s, want 500", rec.Code, rec.Body.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for failed project deletion")
	}
	sameProjectUpdate = httptest.NewRecorder()
	server.ServeHTTP(sameProjectUpdate, httptest.NewRequest(
		http.MethodPatch,
		"/hecate/v1/projects/"+deletedProjectID,
		bytes.NewReader([]byte(`{"name":"Same project after rollback"}`)),
	))
	if sameProjectUpdate.Code != http.StatusOK {
		t.Fatalf("same-project update retry status = %d body=%s, want 200 after rollback", sameProjectUpdate.Code, sameProjectUpdate.Body.String())
	}

	service, store, err := cairnline.NewSQLiteService(t.Context(), handler.cairnlineEmbeddedDatabasePath())
	if err != nil {
		t.Fatalf("open Cairnline after rollback: %v", err)
	}
	defer store.Close()
	restored, err := service.GetProject(t.Context(), deletedProjectID)
	if err != nil {
		t.Fatalf("get restored project: %v", err)
	}
	if restored.Name != "Same project after rollback" {
		t.Fatalf("restored project name = %q, want acknowledged same-project update", restored.Name)
	}
	other, err := service.GetProject(t.Context(), otherProjectID)
	if err != nil {
		t.Fatalf("get other project: %v", err)
	}
	if other.Name != "Other project during cleanup" {
		t.Fatalf("other project name = %q, want concurrent different-project update", other.Name)
	}
}

func TestProjectsAPI_CairnlineOnlyDeleteWaitsForProjectAssistantResponseBeforeSnapshot(t *testing.T) {
	t.Parallel()
	const (
		projectID  = "proj_delete_assistant_fenced"
		proposalID = "pa_delete_assistant_fenced"
	)
	handler, server := newProjectsCairnlineIdentityAuthorityTestServer(t)
	proposalWritten := make(chan struct{})
	releaseProposal := make(chan struct{})
	proposalStore := &blockingProjectAssistantProposalStore{
		ProposalStore: projectassistant.NewMemoryProposalStore(),
		written:       proposalWritten,
		release:       releaseProposal,
	}
	handler.SetProjectAssistantProposalStore(proposalStore)
	cleanupStarted := make(chan struct{})
	releaseCleanup := make(chan struct{})
	handler.SetProjectSkillStore(&blockingFailingProjectSkillDeleteStore{
		Store:   projectskills.NewMemoryStore(),
		started: cleanupStarted,
		release: releaseCleanup,
		err:     errors.New("skill cleanup failed"),
	})
	var releaseProposalOnce sync.Once
	var releaseCleanupOnce sync.Once
	releaseProposalWrite := func() { releaseProposalOnce.Do(func() { close(releaseProposal) }) }
	releaseCleanupWrite := func() { releaseCleanupOnce.Do(func() { close(releaseCleanup) }) }
	t.Cleanup(releaseProposalWrite)
	t.Cleanup(releaseCleanupWrite)
	if err := handler.withCairnlineEmbeddedService(t.Context(), func(service *cairnline.Service) error {
		_, err := service.CreateProject(t.Context(), cairnline.Project{ID: projectID, Name: "Assistant fence"})
		return err
	}); err != nil {
		t.Fatalf("seed Cairnline project: %v", err)
	}

	proposeDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		recorder := httptest.NewRecorder()
		server.ServeHTTP(recorder, httptest.NewRequest(
			http.MethodPost,
			"/hecate/v1/project-assistant/propose",
			bytes.NewReader([]byte(`{
				"id":"`+proposalID+`",
				"title":"Fence assistant proposal",
				"actions":[{
					"kind":"create_work_item",
					"target":{"project_id":"`+projectID+`"},
					"patch":{"project_id":"`+projectID+`","id":"work_fenced","title":"Fenced work"}
				}]
			}`)),
		))
		proposeDone <- recorder
	}()
	select {
	case <-proposalWritten:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for Project Assistant proposal write")
	}

	deleteDone := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		recorder := httptest.NewRecorder()
		server.ServeHTTP(recorder, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+projectID, nil))
		deleteDone <- recorder
	}()
	waitForProjectMutationDestructive(t, &handler.projectMutationGate, projectID)
	select {
	case <-cleanupStarted:
		t.Fatal("project delete reached cleanup before the admitted Assistant response completed")
	default:
	}
	if err := handler.withCairnlineEmbeddedService(t.Context(), func(service *cairnline.Service) error {
		_, err := service.GetProject(t.Context(), projectID)
		return err
	}); err != nil {
		t.Fatalf("project identity was removed before admitted Assistant response completed: %v", err)
	}

	releaseProposalWrite()
	select {
	case recorder := <-proposeDone:
		if recorder.Code != http.StatusOK {
			t.Fatalf("Project Assistant propose status = %d body=%s, want 200", recorder.Code, recorder.Body.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for Project Assistant response")
	}
	select {
	case <-cleanupStarted:
	case recorder := <-deleteDone:
		t.Fatalf("project deletion completed before blocking cleanup: status=%d body=%s", recorder.Code, recorder.Body.String())
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for Hecate cleanup after Assistant response")
	}
	releaseCleanupWrite()
	select {
	case recorder := <-deleteDone:
		if recorder.Code != http.StatusInternalServerError {
			t.Fatalf("delete status = %d body=%s, want 500", recorder.Code, recorder.Body.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for failed project deletion")
	}
	if err := handler.withCairnlineEmbeddedService(t.Context(), func(service *cairnline.Service) error {
		proposal, err := service.GetAssistantProposal(t.Context(), proposalID)
		if err != nil {
			return err
		}
		if proposal.ProjectID != projectID {
			return fmt.Errorf("restored proposal project_id = %q, want %q", proposal.ProjectID, projectID)
		}
		return nil
	}); err != nil {
		t.Fatalf("get rolled-back Assistant proposal: %v", err)
	}
}

func TestProjectsAPI_CairnlineIdentityAuthorityRollsBackDeleteWhenCompatibilityCleanupFails(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineIdentityAuthorityTestServer(t)
	handler.SetProjectSkillStore(failingProjectSkillDeleteStore{
		Store: projectskills.NewMemoryStore(),
		err:   errors.New("skill cleanup failed"),
	})

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Identity Delete Rollback",
		"roots":[{"id":"root_main","path":"/workspace/delete-rollback","kind":"git"}],
		"default_provider":"openai",
		"default_model":"gpt-5"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+created.Data.ID, nil))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("delete status = %d body=%s, want 500", rec.Code, rec.Body.String())
	}
	if _, ok, err := handler.projects.Get(t.Context(), created.Data.ID); err != nil || !ok {
		t.Fatalf("Hecate project after failed delete ok=%v err=%v, want retained", ok, err)
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if mirrored.Name != "Identity Delete Rollback" || findMirroredCairnlineRootForTest(mirrored.Roots, "root_main") == nil {
		t.Fatalf("rolled-back Cairnline project = %+v, want restored project snapshot", mirrored)
	}
}

func TestProjectsAPI_CairnlineIdentityAuthorityRejectsDuplicateNameBeforeCommit(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineIdentityAuthorityTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":"Existing"}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create existing status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":" existing "}`))))
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate create status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "project name") {
		t.Fatalf("duplicate create body = %s, want project name conflict", rec.Body.String())
	}
	items := listMirroredCairnlineProjectsForTest(t, handler)
	if len(items) != 1 || items[0].Name != "Existing" {
		t.Fatalf("mirrored projects = %+v, want rejected duplicate create to leave only original Cairnline row", items)
	}
}

func TestProjectsAPI_CairnlineMetadataDefaultsAuthorityCommitsScopedUpdatesFirst(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineMetadataDefaultsAuthorityTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Authority Project",
		"description":"initial",
		"roots":[{"id":"root_main","path":"/workspace/main","kind":"git","git_branch":"main"}],
		"default_provider":"openai",
		"default_model":"gpt-5"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{
		"name":"Authority Rename",
		"description":"Cairnline owns scoped project settings.",
		"default_root_id":"root_main",
		"default_provider":"anthropic",
		"default_model":"claude-sonnet-4-5",
		"default_agent_profile":"architecture",
		"default_tools_enabled":false,
		"default_workspace_mode":"worktree",
		"default_system_prompt":"Use the portable project context.",
		"default_compact_tool_output":true
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("metadata/default patch status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var updated ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode metadata/default patch response: %v", err)
	}
	if updated.Data.Name != "Authority Rename" || updated.Data.DefaultProvider != "anthropic" || updated.Data.DefaultModel != "claude-sonnet-4-5" || updated.Data.DefaultAgentProfile != "architecture" || updated.Data.DefaultWorkspaceMode != "worktree" || updated.Data.DefaultSystemPrompt != "Use the portable project context." {
		t.Fatalf("updated project = %+v, want Cairnline-authority settings shadowed into Hecate", updated.Data)
	}
	if updated.Data.DefaultToolsEnabled == nil || *updated.Data.DefaultToolsEnabled {
		t.Fatalf("default_tools_enabled = %+v, want false", updated.Data.DefaultToolsEnabled)
	}
	if updated.Data.DefaultCompactToolOutput == nil || !*updated.Data.DefaultCompactToolOutput {
		t.Fatalf("default_compact_tool_output = %+v, want true", updated.Data.DefaultCompactToolOutput)
	}

	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if mirrored.Name != "Authority Rename" || mirrored.Description != "Cairnline owns scoped project settings." || mirrored.DefaultRootID != "root_main" {
		t.Fatalf("mirrored project = %+v, want scoped metadata/default authority", mirrored)
	}
	if len(mirrored.Roots) != 1 || mirrored.Roots[0].ID != "root_main" {
		t.Fatalf("mirrored roots = %+v, want existing root preserved", mirrored.Roots)
	}
	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{
		"name":"Mixed Root Replacement",
		"roots":[{"id":"root_replaced","path":"/workspace/replaced","kind":"git","git_branch":"feature/root"}]
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("mixed root patch status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode mixed root patch response: %v", err)
	}
	if updated.Data.Name != "Mixed Root Replacement" || len(updated.Data.Roots) != 1 || updated.Data.Roots[0].ID != "root_replaced" {
		t.Fatalf("mixed root patch project = %+v, want Hecate-owned root replacement path", updated.Data)
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if mirrored.Name != "Mixed Root Replacement" || len(mirrored.Roots) != 1 || mirrored.Roots[0].ID != "root_replaced" {
		t.Fatalf("mirrored mixed root patch = %+v, want root replacement still mirrored through Hecate-owned path", mirrored)
	}
}

func TestProjectsAPI_CairnlineMetadataDefaultsAuthorityValidatesDefaultRootFromEmbeddedProject(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineMetadataDefaultsAuthorityTestServer(t)
	client := newAPITestClient(t, server)

	if err := handler.withCairnlineEmbeddedService(t.Context(), func(service *cairnline.Service) error {
		if _, err := service.CreateProject(t.Context(), cairnline.Project{
			ID:   "proj_cairnline_defaults_only",
			Name: "Cairnline defaults only",
		}); err != nil {
			return err
		}
		_, _, err := service.CreateRoot(t.Context(), "proj_cairnline_defaults_only", cairnline.Root{
			ID:     "root_cairnline_defaults_only",
			Path:   "/workspace/cairnline-defaults-only",
			Kind:   "folder",
			Active: true,
		})
		return err
	}); err != nil {
		t.Fatalf("seed Cairnline-only defaults project: %v", err)
	}

	updated := mustRequestJSONStatus[ProjectResponse](client, http.StatusOK, http.MethodPatch, "/hecate/v1/projects/proj_cairnline_defaults_only", projectJourneyJSON(t, map[string]any{
		"default_root_id": "root_cairnline_defaults_only",
	}))
	if updated.Data.ID != "proj_cairnline_defaults_only" || updated.Data.DefaultRootID != "root_cairnline_defaults_only" {
		t.Fatalf("updated project = %+v, want Cairnline default root", updated.Data)
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, "proj_cairnline_defaults_only")
	if mirrored.DefaultRootID != "root_cairnline_defaults_only" {
		t.Fatalf("mirrored default_root_id = %q, want root_cairnline_defaults_only", mirrored.DefaultRootID)
	}
}

func TestProjectsAPI_CairnlineMetadataDefaultsAuthorityRejectsDuplicateNameBeforeCommit(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineMetadataDefaultsAuthorityTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":"Existing"}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create existing status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":"Target"}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create target status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var target ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &target); err != nil {
		t.Fatalf("decode target response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+target.Data.ID, bytes.NewReader([]byte(`{"name":" existing "}`))))
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate metadata authority rename status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "project name") {
		t.Fatalf("duplicate metadata authority rename body = %s, want project name conflict", rec.Body.String())
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, target.Data.ID)
	if mirrored.Name != "Target" {
		t.Fatalf("mirrored target name = %q, want rejected duplicate rename to leave Cairnline row unchanged", mirrored.Name)
	}
}

func TestProjectsAPI_CairnlineRootAuthorityCommitsDirectMutationsFirst(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineRootSourceAuthorityTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Root Authority",
		"roots":[{"id":"root_main","path":"/workspace/root-main","kind":"git","git_branch":"main"}]
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+created.Data.ID+"/roots", bytes.NewReader([]byte(`{
		"id":"root_feature",
		"path":"/workspace/root-feature",
		"kind":"git_worktree",
		"git_branch":"feature/cairnline-roots",
		"active":false
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create root status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var withRoot ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &withRoot); err != nil {
		t.Fatalf("decode root create response: %v", err)
	}
	if len(withRoot.Data.Roots) != 2 || withRoot.Data.DefaultRootID != "root_main" {
		t.Fatalf("root create response = %+v, want Hecate compatibility row shadowed with two roots and stable default", withRoot.Data)
	}
	if withRoot.Data.ReadBackend != "cairnline" {
		t.Fatalf("root create read_backend = %q, want cairnline for Cairnline-authoritative response", withRoot.Data.ReadBackend)
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if feature := findMirroredCairnlineRootForTest(mirrored.Roots, "root_feature"); feature == nil || feature.Path != "/workspace/root-feature" || feature.Active {
		t.Fatalf("mirrored root_feature = %+v in %+v, want inactive created root", feature, mirrored.Roots)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID+"/roots/root_feature", bytes.NewReader([]byte(`{
		"path":"/workspace/root-feature-updated",
		"kind":"git_worktree",
		"git_branch":"feature/cairnline-roots-updated",
		"active":true
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("update root status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &withRoot); err != nil {
		t.Fatalf("decode root update response: %v", err)
	}
	if feature := findProjectResponseRootForTest(withRoot.Data.Roots, "root_feature"); feature == nil || feature.Path != "/workspace/root-feature-updated" || !feature.Active {
		t.Fatalf("updated response root_feature = %+v in %+v, want active updated root", feature, withRoot.Data.Roots)
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if feature := findMirroredCairnlineRootForTest(mirrored.Roots, "root_feature"); feature == nil || feature.Path != "/workspace/root-feature-updated" || !feature.Active {
		t.Fatalf("updated mirrored root_feature = %+v in %+v, want active updated root", feature, mirrored.Roots)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+created.Data.ID+"/roots/root_main", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete root status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &withRoot); err != nil {
		t.Fatalf("decode root delete response: %v", err)
	}
	if len(withRoot.Data.Roots) != 1 || withRoot.Data.Roots[0].ID != "root_feature" || withRoot.Data.DefaultRootID != "root_feature" {
		t.Fatalf("root delete response = %+v, want remaining root promoted to default", withRoot.Data)
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if len(mirrored.Roots) != 1 || mirrored.Roots[0].ID != "root_feature" || mirrored.DefaultRootID != "root_feature" {
		t.Fatalf("mirrored roots after delete = %+v default=%q, want remaining root promoted", mirrored.Roots, mirrored.DefaultRootID)
	}
}

func TestProjectsAPI_CairnlineRootAuthorityRejectsDuplicatePathBeforeCommit(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineRootSourceAuthorityTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Existing Root Project",
		"roots":[{"id":"root_existing","path":"/workspace/shared-root","kind":"git"}]
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create existing status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":"Root Target"}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create target status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var target ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &target); err != nil {
		t.Fatalf("decode target response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+target.Data.ID+"/roots", bytes.NewReader([]byte(`{
		"id":"root_conflict",
		"path":"/workspace/shared-root/",
		"kind":"git"
	}`))))
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate root path status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, target.Data.ID)
	if findMirroredCairnlineRootForTest(mirrored.Roots, "root_conflict") != nil {
		t.Fatalf("mirrored roots = %+v, want rejected duplicate root path to leave Cairnline row unchanged", mirrored.Roots)
	}
}

func TestProjectsAPI_CairnlineRootAuthorityCommitsListReplacementFirst(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineRootSourceAuthorityTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Root List Authority",
		"roots":[
			{"id":"root_main","path":"/workspace/root-list-main","kind":"git","git_branch":"main"},
			{"id":"root_old","path":"/workspace/root-list-old","kind":"git_worktree","git_branch":"old"}
		],
		"default_root_id":"root_old"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{
		"roots":[
			{"id":"root_next","path":"/workspace/root-list-next","kind":"git_worktree","git_branch":"next"},
			{"id":"root_docs","path":"/workspace/root-list-docs","kind":"directory","active":false}
		]
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("replace roots status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var updated ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode root replacement response: %v", err)
	}
	if len(updated.Data.Roots) != 2 || updated.Data.Roots[0].ID != "root_next" || updated.Data.Roots[1].ID != "root_docs" || updated.Data.DefaultRootID != "root_next" {
		t.Fatalf("root replacement response = %+v, want replacement roots with first root promoted to default", updated.Data)
	}
	if updated.Data.ReadBackend != "cairnline" {
		t.Fatalf("root replacement read_backend = %q, want cairnline for Cairnline-authoritative response", updated.Data.ReadBackend)
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if len(mirrored.Roots) != 2 || mirrored.Roots[0].ID != "root_next" || mirrored.Roots[1].ID != "root_docs" || mirrored.DefaultRootID != "root_next" {
		t.Fatalf("mirrored roots after list replacement = %+v default=%q, want replacement committed to Cairnline first", mirrored.Roots, mirrored.DefaultRootID)
	}
}

func TestProjectsAPI_CairnlineContextSourceAuthorityCommitsDirectMutationsFirst(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineRootSourceAuthorityTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":"Source Authority"}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+created.Data.ID+"/context-sources", bytes.NewReader([]byte(`{
		"id":"ctx_agents",
		"path":"AGENTS.md",
		"kind":"workspace_instruction",
		"title":"AGENTS.md",
		"format":"agents_md",
		"scope":"workspace",
		"trust_label":"workspace_guidance"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create source status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var withSource ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &withSource); err != nil {
		t.Fatalf("decode source create response: %v", err)
	}
	if len(withSource.Data.ContextSources) != 1 || withSource.Data.ContextSources[0].ID != "ctx_agents" {
		t.Fatalf("source create response = %+v, want ctx_agents", withSource.Data.ContextSources)
	}
	if withSource.Data.ReadBackend != "cairnline" {
		t.Fatalf("source create read_backend = %q, want cairnline for Cairnline-authoritative response", withSource.Data.ReadBackend)
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if source := findMirroredCairnlineSourceForTest(mirrored.ContextSources, "ctx_agents"); source == nil || source.Locator != "AGENTS.md" || source.Format != "agents_md" {
		t.Fatalf("mirrored ctx_agents = %+v in %+v, want created source", source, mirrored.ContextSources)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID+"/context-sources/ctx_agents", bytes.NewReader([]byte(`{
		"path":"docs/AGENTS.md",
		"kind":"workspace_instruction",
		"title":"Project agents",
		"format":"agents_md",
		"scope":"project",
		"trust_label":"workspace_guidance",
		"enabled":false
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("update source status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &withSource); err != nil {
		t.Fatalf("decode source update response: %v", err)
	}
	if source := findProjectResponseContextSourceForTest(withSource.Data.ContextSources, "ctx_agents"); source == nil || source.Path != "docs/AGENTS.md" || source.Enabled {
		t.Fatalf("updated response ctx_agents = %+v in %+v, want disabled updated source", source, withSource.Data.ContextSources)
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if source := findMirroredCairnlineSourceForTest(mirrored.ContextSources, "ctx_agents"); source == nil || source.Locator != "docs/AGENTS.md" || source.Enabled {
		t.Fatalf("updated mirrored ctx_agents = %+v in %+v, want disabled updated source", source, mirrored.ContextSources)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+created.Data.ID+"/context-sources", bytes.NewReader([]byte(`{
		"id":"ctx_agents",
		"path":"duplicate.md"
	}`))))
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate source id status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+created.Data.ID+"/context-sources/ctx_agents", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete source status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &withSource); err != nil {
		t.Fatalf("decode source delete response: %v", err)
	}
	if len(withSource.Data.ContextSources) != 0 {
		t.Fatalf("source delete response = %+v, want no sources", withSource.Data.ContextSources)
	}
	mirrored = getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if len(mirrored.ContextSources) != 0 {
		t.Fatalf("mirrored sources after delete = %+v, want none", mirrored.ContextSources)
	}
}

func TestProjectsAPI_CairnlineContextSourceAuthorityCommitsListReplacementFirst(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineRootSourceAuthorityTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Source List Authority",
		"context_sources":[
			{"id":"ctx_old","path":"AGENTS.md","kind":"workspace_instruction","title":"Old agents","format":"agents_md","scope":"workspace","trust_label":"workspace_guidance"}
		]
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{
		"context_sources":[
			{"id":"ctx_agents","path":"AGENTS.md","kind":"workspace_instruction","title":"AGENTS.md","format":"agents_md","scope":"workspace","trust_label":"workspace_guidance"},
			{"id":"ctx_claude","path":"CLAUDE.md","kind":"workspace_instruction","title":"CLAUDE.md","format":"claude_md","scope":"workspace","trust_label":"workspace_guidance","enabled":false}
		]
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("replace sources status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var updated ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode source replacement response: %v", err)
	}
	if len(updated.Data.ContextSources) != 2 || updated.Data.ContextSources[0].ID != "ctx_agents" || updated.Data.ContextSources[1].ID != "ctx_claude" || updated.Data.ContextSources[1].Enabled {
		t.Fatalf("source replacement response = %+v, want replacement sources with disabled ctx_claude", updated.Data.ContextSources)
	}
	if updated.Data.ReadBackend != "cairnline" {
		t.Fatalf("source replacement read_backend = %q, want cairnline for Cairnline-authoritative response", updated.Data.ReadBackend)
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if len(mirrored.ContextSources) != 2 || mirrored.ContextSources[0].ID != "ctx_agents" || mirrored.ContextSources[1].ID != "ctx_claude" || mirrored.ContextSources[1].Enabled {
		t.Fatalf("mirrored sources after list replacement = %+v, want replacement committed to Cairnline first", mirrored.ContextSources)
	}
}

func TestProjectsAPI_RuntimeDefaultPatchPreservesCairnlinePortableState(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineMirrorTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Defaults Mirror",
		"roots":[{"id":"root_main","path":"/workspace/main","kind":"git"}],
		"context_sources":[{"id":"ctx_agents","path":"AGENTS.md","kind":"workspace_instruction","title":"AGENTS.md"}],
		"default_provider":"openai",
		"default_model":"gpt-5"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	seedCairnlineOnlyProjectGraphForTest(t, handler, created.Data.ID)

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{
		"default_provider":"anthropic",
		"default_model":"claude-sonnet-4-5",
		"default_agent_profile":"architecture",
		"default_tools_enabled":false,
		"default_workspace_mode":"worktree"
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("defaults update status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if findMirroredCairnlineRootForTest(mirrored.Roots, "root_cairnline_only") == nil {
		t.Fatalf("mirrored roots = %+v, want Cairnline-only root preserved", mirrored.Roots)
	}
	if findMirroredCairnlineSourceForTest(mirrored.ContextSources, "ctx_cairnline_only") == nil {
		t.Fatalf("mirrored context sources = %+v, want Cairnline-only source preserved", mirrored.ContextSources)
	}
}

func TestProjectsAPI_DefaultRootPatchCairnlineAuthorityUsesCairnlineOnlyRoots(t *testing.T) {
	t.Parallel()
	handler := NewHandler(config.Config{
		Server: config.ServerConfig{DataDir: t.TempDir()},
		Projects: config.ProjectsConfig{
			CoordinationBackend:     "cairnline",
			CairnlineReadSource:     "embedded",
			CairnlineWriteAuthority: projectCairnlineWriteAuthorityProjectMetadataDefaults,
		},
	}, quietLogger(), nil, nil, nil, nil)
	server := NewServer(quietLogger(), handler)
	const projectID = "proj_defaults_cairnline_only_root"
	if err := handler.withCairnlineEmbeddedService(t.Context(), func(service *cairnline.Service) error {
		_, err := service.CreateProject(t.Context(), cairnline.Project{
			ID:            projectID,
			Name:          "Defaults Cairnline Only Root",
			DefaultRootID: "root_main",
			Roots: []cairnline.Root{
				{ID: "root_main", Path: "/workspace/main", Kind: "git", Active: true},
				{ID: "root_next", Path: "/workspace/next", Kind: "git_worktree", Active: true},
			},
		})
		return err
	}); err != nil {
		t.Fatalf("seed Cairnline-only project: %v", err)
	}
	if _, ok, err := handler.projects.Get(t.Context(), projectID); err != nil || ok {
		t.Fatalf("Hecate project store ok=%v err=%v before patch, want no native project row", ok, err)
	}

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+projectID, bytes.NewReader([]byte(`{
		"default_root_id":"root_next",
		"default_provider":"anthropic",
		"default_model":"claude-sonnet-4-5"
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("defaults update status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var updated ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode update response: %v", err)
	}
	if updated.Data.DefaultRootID != "root_next" || updated.Data.DefaultProvider != "anthropic" || updated.Data.DefaultModel != "claude-sonnet-4-5" {
		t.Fatalf("updated defaults = root %q provider/model %q/%q, want root_next anthropic/claude-sonnet-4-5", updated.Data.DefaultRootID, updated.Data.DefaultProvider, updated.Data.DefaultModel)
	}
	if updated.Data.ReadBackend != "cairnline" {
		t.Fatalf("defaults update read_backend = %q, want cairnline for Cairnline-authoritative response", updated.Data.ReadBackend)
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, projectID)
	if mirrored.DefaultRootID != "root_next" {
		t.Fatalf("mirrored default root = %q, want root_next", mirrored.DefaultRootID)
	}
	if findMirroredCairnlineRootForTest(mirrored.Roots, "root_next") == nil {
		t.Fatalf("mirrored roots = %+v, want root_next preserved", mirrored.Roots)
	}
	if _, ok, err := handler.projects.Get(t.Context(), projectID); err != nil || ok {
		t.Fatalf("Hecate project store ok=%v err=%v after patch, want no native project row", ok, err)
	}
}

func TestProjectsAPI_MetadataPatchMirrorsMetadataWithoutReplacingCairnlineState(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineMirrorTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Metadata Mirror",
		"description":"Before",
		"roots":[{"id":"root_main","path":"/workspace/main","kind":"git"}],
		"context_sources":[{"id":"ctx_agents","path":"AGENTS.md","kind":"workspace_instruction","title":"AGENTS.md"}],
		"default_provider":"openai",
		"default_model":"gpt-5"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	seedCairnlineOnlyProjectGraphForTest(t, handler, created.Data.ID)

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{
		"name":"Metadata Mirror Renamed",
		"description":"After",
		"default_provider":"anthropic",
		"default_model":"claude-sonnet-4-5",
		"default_agent_profile":"architecture"
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("metadata update status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if mirrored.Name != "Metadata Mirror Renamed" || mirrored.Description != "After" {
		t.Fatalf("mirrored metadata = %+v, want renamed project with updated description", mirrored)
	}
	if findMirroredCairnlineRootForTest(mirrored.Roots, "root_cairnline_only") == nil {
		t.Fatalf("mirrored roots = %+v, want Cairnline-only root preserved", mirrored.Roots)
	}
	if findMirroredCairnlineSourceForTest(mirrored.ContextSources, "ctx_cairnline_only") == nil {
		t.Fatalf("mirrored context sources = %+v, want Cairnline-only source preserved", mirrored.ContextSources)
	}
}

func TestProjectsAPI_RootListPatchMirrorsRootReplacementWithoutReplacingSources(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineMirrorTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Root Replace Mirror",
		"roots":[{"id":"root_main","path":"/workspace/main","kind":"git"}],
		"context_sources":[{"id":"ctx_agents","path":"AGENTS.md","kind":"workspace_instruction","title":"AGENTS.md"}]
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	seedCairnlineOnlyProjectGraphForTest(t, handler, created.Data.ID)

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{
		"roots":[{"id":"root_replacement","path":"/workspace/replacement","kind":"git","active":true}]
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("roots update status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if len(mirrored.Roots) != 1 || mirrored.Roots[0].ID != "root_replacement" || mirrored.DefaultRootID != "root_replacement" {
		t.Fatalf("mirrored roots = %+v default=%q, want replacement root only", mirrored.Roots, mirrored.DefaultRootID)
	}
	if findMirroredCairnlineSourceForTest(mirrored.ContextSources, "ctx_cairnline_only") == nil {
		t.Fatalf("mirrored context sources = %+v, want Cairnline-only source preserved", mirrored.ContextSources)
	}
}

func TestProjectsAPI_ContextSourceListPatchMirrorsSourceReplacementWithoutReplacingRoots(t *testing.T) {
	t.Parallel()
	handler, server := newProjectsCairnlineMirrorTestServer(t)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Source Replace Mirror",
		"roots":[{"id":"root_main","path":"/workspace/main","kind":"git"}],
		"context_sources":[{"id":"ctx_agents","path":"AGENTS.md","kind":"workspace_instruction","title":"AGENTS.md"}]
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	seedCairnlineOnlyProjectGraphForTest(t, handler, created.Data.ID)

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{
		"context_sources":[{"id":"ctx_replacement","path":"docs/replacement.md","kind":"doc","title":"Replacement"}]
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("sources update status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, created.Data.ID)
	if len(mirrored.ContextSources) != 1 || mirrored.ContextSources[0].ID != "ctx_replacement" {
		t.Fatalf("mirrored context sources = %+v, want replacement source only", mirrored.ContextSources)
	}
	if findMirroredCairnlineRootForTest(mirrored.Roots, "root_cairnline_only") == nil {
		t.Fatalf("mirrored roots = %+v, want Cairnline-only root preserved", mirrored.Roots)
	}
}

func TestProjectChildMirrorsPreserveCairnlineProjectGraph(t *testing.T) {
	t.Parallel()
	handler, _ := newProjectsCairnlineMirrorTestServer(t)
	now := time.Date(2026, 6, 28, 10, 30, 0, 0, time.UTC)
	project, err := handler.projects.Create(t.Context(), projects.Project{
		ID:   "proj_child_mirror",
		Name: "Child Mirror",
		Roots: []projects.Root{{
			ID:     "root_main",
			Path:   "/workspace/main",
			Kind:   "git",
			Active: true,
		}},
		ContextSources: []projects.ContextSource{{
			ID:      "ctx_agents",
			Kind:    "workspace_instruction",
			Title:   "AGENTS.md",
			Path:    "AGENTS.md",
			Enabled: true,
		}},
		CreatedAt: now,
		UpdatedAt: now,
	})
	if err != nil {
		t.Fatalf("Create project: %v", err)
	}
	if err := handler.writeProjectIdentityToCairnline(t.Context(), project); err != nil {
		t.Fatalf("write initial Cairnline project: %v", err)
	}
	seedCairnlineOnlyProjectGraphForTest(t, handler, project.ID)

	role := projectwork.AgentRoleProfile{
		ID:                "architect",
		ProjectID:         project.ID,
		Name:              "Architect",
		DefaultDriverKind: projectwork.AssignmentDriverHecateTask,
		CreatedAt:         now,
		UpdatedAt:         now,
	}
	if err := handler.writeProjectRoleToCairnline(t.Context(), project, role); err != nil {
		t.Fatalf("write role mirror: %v", err)
	}
	workItem := projectwork.WorkItem{
		ID:          "work_design",
		ProjectID:   project.ID,
		Title:       "Design child mirrors",
		Status:      projectwork.WorkItemStatusReady,
		Priority:    "normal",
		OwnerRoleID: role.ID,
		RootID:      "root_main",
		CreatedAt:   now,
		UpdatedAt:   now,
	}
	if err := handler.writeProjectWorkItemToCairnline(t.Context(), project, workItem); err != nil {
		t.Fatalf("write work item mirror: %v", err)
	}
	if err := handler.writeProjectMemoryEntryToCairnline(t.Context(), memory.Entry{
		ID:         "mem_child",
		Scope:      memory.ScopeProject,
		ProjectID:  project.ID,
		Title:      "Child mirror note",
		Body:       "Preserve graph state when child rows change.",
		TrustLabel: memory.TrustLabelOperatorMemory,
		SourceKind: memory.SourceKindOperator,
		Enabled:    true,
		CreatedAt:  now,
		UpdatedAt:  now,
	}); err != nil {
		t.Fatalf("write memory mirror: %v", err)
	}
	if err := handler.writeProjectMemoryCandidateToCairnline(t.Context(), memory.Candidate{
		ID:                  "cand_child",
		ProjectID:           project.ID,
		Title:               "Candidate child mirror note",
		Body:                "Reviewable child mirror candidate.",
		SuggestedKind:       "project_note",
		SuggestedTrustLabel: memory.TrustLabelGenerated,
		SuggestedSourceKind: memory.SourceKindGenerated,
		Status:              memory.CandidateStatusPending,
		CreatedAt:           now,
		UpdatedAt:           now,
	}); err != nil {
		t.Fatalf("write memory candidate mirror: %v", err)
	}
	if err := handler.writeProjectSkillsToCairnline(t.Context(), project, []projectskills.Skill{{
		ID:           "backend",
		ProjectID:    project.ID,
		Title:        "Backend",
		Path:         "docs-ai/skills/backend/SKILL.md",
		RootID:       "root_main",
		Format:       projectskills.FormatSkillMD,
		Enabled:      true,
		Status:       projectskills.StatusAvailable,
		TrustLabel:   projectskills.TrustWorkspaceSkill,
		DiscoveredAt: now,
		CreatedAt:    now,
		UpdatedAt:    now,
	}}); err != nil {
		t.Fatalf("write skills mirror: %v", err)
	}

	service, store, err := cairnline.NewSQLiteService(t.Context(), handler.cairnlineEmbeddedDatabasePath())
	if err != nil {
		t.Fatalf("open Cairnline mirror: %v", err)
	}
	defer store.Close()
	roles, err := service.ListRoles(t.Context(), project.ID)
	if err != nil {
		t.Fatalf("ListRoles: %v", err)
	}
	foundRole := false
	for _, mirroredRole := range roles {
		if mirroredRole.ID == role.ID {
			foundRole = true
			break
		}
	}
	if !foundRole {
		t.Fatalf("mirrored roles = %+v, want architect role preserved", roles)
	}
	if _, err := service.GetWorkItem(t.Context(), project.ID, workItem.ID); err != nil {
		t.Fatalf("GetWorkItem: %v", err)
	}
	if _, err := service.GetMemoryEntry(t.Context(), project.ID, "mem_child"); err != nil {
		t.Fatalf("GetMemoryEntry: %v", err)
	}
	if _, err := service.GetMemoryCandidate(t.Context(), project.ID, "cand_child"); err != nil {
		t.Fatalf("GetMemoryCandidate: %v", err)
	}
	if _, err := service.GetProjectSkill(t.Context(), project.ID, "backend"); err != nil {
		t.Fatalf("GetProjectSkill: %v", err)
	}
	mirrored := getMirroredCairnlineProjectForTest(t, handler, project.ID)
	if findMirroredCairnlineRootForTest(mirrored.Roots, "root_cairnline_only") == nil {
		t.Fatalf("mirrored roots = %+v, want Cairnline-only root preserved", mirrored.Roots)
	}
	if findMirroredCairnlineSourceForTest(mirrored.ContextSources, "ctx_cairnline_only") == nil {
		t.Fatalf("mirrored context sources = %+v, want Cairnline-only source preserved", mirrored.ContextSources)
	}
}

func assertCairnlineProjectProjectionForTest(t *testing.T, project ProjectResponseItem, projectID string) {
	t.Helper()
	if project.ID != projectID || project.ReadBackend != "cairnline" {
		t.Fatalf("project = %+v, want Cairnline-backed project %s", project, projectID)
	}
	if project.DefaultProvider != "openai" || project.DefaultModel != "gpt-5" || project.DefaultAgentProfile != "architecture" || project.DefaultWorkspaceMode != "worktree" || project.DefaultSystemPrompt != "Stay crisp." {
		t.Fatalf("project defaults = %+v, want Cairnline-projected defaults", project)
	}
	if project.DefaultToolsEnabled == nil || *project.DefaultToolsEnabled {
		t.Fatalf("default_tools_enabled = %v, want false from Cairnline execution profile", project.DefaultToolsEnabled)
	}
	if project.DefaultCompactToolOutput == nil || !*project.DefaultCompactToolOutput {
		t.Fatalf("default_compact_tool_output = %v, want true from Cairnline execution profile", project.DefaultCompactToolOutput)
	}
	if len(project.Roots) != 1 || project.Roots[0].ID != "root_main" || project.Roots[0].Path != "/tmp/cairnline-project" || project.Roots[0].Kind != "git" || project.Roots[0].GitBranch != "main" {
		t.Fatalf("project roots = %+v, want Cairnline-projected root metadata", project.Roots)
	}
	if project.DefaultRootID != "root_main" {
		t.Fatalf("default_root_id = %q, want root_main", project.DefaultRootID)
	}
	if len(project.ContextSources) != 1 {
		t.Fatalf("context sources = %+v, want one source", project.ContextSources)
	}
	source := project.ContextSources[0]
	if source.ID != "ctx_agents" || source.Kind != "workspace_instruction" || source.Path != "AGENTS.md" || source.Format != "agents_md" || source.TrustLabel != "workspace_guidance" {
		t.Fatalf("context source = %+v, want Cairnline-projected source metadata", source)
	}
	if source.Metadata["root_id"] != "root_main" {
		t.Fatalf("context source metadata = %+v, want root_id", source.Metadata)
	}
}

func assertStrictEmbeddedProjectProjectionForTest(t *testing.T, project ProjectResponseItem, projectID string) {
	t.Helper()
	if project.ID != projectID || project.ReadBackend != "cairnline" || project.Name != "Embedded Project" || project.Description != "Read directly from Cairnline." {
		t.Fatalf("project = %+v, want direct embedded Cairnline project %s", project, projectID)
	}
	if project.DefaultRootID != "root_main" || project.DefaultAgentProfile != "" {
		t.Fatalf("project defaults = %+v, want Cairnline project defaults", project)
	}
	if project.DefaultProvider != "" || project.DefaultModel != "" || project.DefaultWorkspaceMode != "" {
		t.Fatalf("runtime defaults = provider %q model %q workspace %q, want unset without native Hecate runtime state", project.DefaultProvider, project.DefaultModel, project.DefaultWorkspaceMode)
	}
	if project.DefaultToolsEnabled != nil || project.DefaultCompactToolOutput != nil {
		t.Fatalf("runtime option defaults = tools %v compact %v, want unset without native Hecate runtime state", project.DefaultToolsEnabled, project.DefaultCompactToolOutput)
	}
	if project.CreatedAt == "" || project.UpdatedAt == "" {
		t.Fatalf("project timestamps = created %q updated %q, want Cairnline timestamps", project.CreatedAt, project.UpdatedAt)
	}
	if len(project.Roots) != 1 || project.Roots[0].ID != "root_main" || project.Roots[0].Path != "/workspace/embedded" || project.Roots[0].Kind != "git" || project.Roots[0].GitBranch != "main" || !project.Roots[0].Active {
		t.Fatalf("project roots = %+v, want embedded Cairnline root metadata", project.Roots)
	}
	if len(project.ContextSources) != 1 || project.ContextSources[0].ID != "ctx_agents" || project.ContextSources[0].Path != "AGENTS.md" || project.ContextSources[0].TrustLabel != "workspace_guidance" || project.ContextSources[0].Metadata["root_id"] != "root_main" {
		t.Fatalf("project context sources = %+v, want embedded Cairnline source metadata", project.ContextSources)
	}
}

func projectReadParityFixture() projects.Project {
	toolsEnabled := true
	compactToolOutput := true
	createdAt := time.Date(2026, 6, 10, 9, 0, 0, 0, time.UTC)
	updatedAt := time.Date(2026, 6, 11, 10, 30, 0, 0, time.UTC)
	lastOpenedAt := time.Date(2026, 6, 12, 15, 45, 0, 0, time.UTC)
	rootCreatedAt := time.Date(2026, 6, 10, 9, 5, 0, 0, time.UTC)
	rootUpdatedAt := time.Date(2026, 6, 10, 9, 10, 0, 0, time.UTC)
	sourceCreatedAt := time.Date(2026, 6, 10, 9, 15, 0, 0, time.UTC)
	sourceUpdatedAt := time.Date(2026, 6, 10, 9, 20, 0, 0, time.UTC)
	return projects.Project{
		ID:                       "proj_cairnline_parity",
		Name:                     "Cairnline parity",
		Description:              "portable project identity projection",
		DefaultRootID:            "root_main",
		DefaultProvider:          "openai",
		DefaultModel:             "gpt-5",
		DefaultAgentProfile:      "architecture",
		DefaultToolsEnabled:      &toolsEnabled,
		DefaultWorkspaceMode:     "worktree",
		DefaultSystemPrompt:      "Stay crisp.",
		DefaultCompactToolOutput: &compactToolOutput,
		CreatedAt:                createdAt,
		UpdatedAt:                updatedAt,
		LastOpenedAt:             lastOpenedAt,
		Roots: []projects.Root{
			{
				ID:        "root_main",
				Path:      "/workspace/hecate",
				Kind:      "git",
				GitRemote: "git@example.com:hecate/hecate.git",
				GitBranch: "main",
				Active:    true,
				CreatedAt: rootCreatedAt,
				UpdatedAt: rootUpdatedAt,
			},
			{
				ID:        "root_feature",
				Path:      "/workspace/hecate/.worktrees/feature",
				Kind:      "git_worktree",
				GitBranch: "feature/cairnline",
				Active:    false,
				CreatedAt: rootCreatedAt.Add(time.Minute),
				UpdatedAt: rootUpdatedAt.Add(time.Minute),
			},
		},
		ContextSources: []projects.ContextSource{
			{
				ID:             "ctx_agents",
				Kind:           "workspace_instruction",
				Title:          "AGENTS.md",
				Path:           "AGENTS.md",
				Enabled:        true,
				Format:         "agents_md",
				Scope:          "workspace",
				TrustLabel:     "workspace_guidance",
				SourceCategory: "instructions",
				Metadata: map[string]string{
					"root_id": "root_main",
					"scope":   "workspace",
				},
				CreatedAt: sourceCreatedAt,
				UpdatedAt: sourceUpdatedAt,
			},
			{
				ID:             "ctx_design",
				Kind:           "doc",
				Title:          "Projects design",
				Path:           "docs/design/accepted/projects.md",
				Enabled:        false,
				Format:         "markdown",
				Scope:          "project",
				TrustLabel:     "operator_guidance",
				SourceCategory: "design",
				Metadata: map[string]string{
					"root_id": "root_main",
				},
				CreatedAt: sourceCreatedAt.Add(time.Minute),
				UpdatedAt: sourceUpdatedAt.Add(time.Minute),
			},
		},
	}
}

func getProjectForTest(t *testing.T, server http.Handler, projectID string) ProjectResponseItem {
	t.Helper()
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/hecate/v1/projects/"+projectID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("get project status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var response ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode project response: %v", err)
	}
	return response.Data
}

func listProjectsForTest(t *testing.T, server http.Handler) []ProjectResponseItem {
	t.Helper()
	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/hecate/v1/projects", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("list projects status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var response ProjectsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode projects response: %v", err)
	}
	return response.Data
}

func assertProjectProjectionParity(t *testing.T, hecate, cairnline ProjectResponseItem, label string) {
	t.Helper()
	if hecate.ReadBackend != "hecate" {
		t.Fatalf("%s hecate read_backend = %q, want hecate", label, hecate.ReadBackend)
	}
	if cairnline.ReadBackend != "cairnline" {
		t.Fatalf("%s cairnline read_backend = %q, want cairnline", label, cairnline.ReadBackend)
	}
	hecate.ReadBackend = ""
	cairnline.ReadBackend = ""
	if !reflect.DeepEqual(hecate, cairnline) {
		t.Fatalf("%s project projection mismatch\nhecate:   %+v\ncairnline: %+v", label, hecate, cairnline)
	}
}

func getMirroredCairnlineProjectForTest(t *testing.T, handler *Handler, projectID string) cairnline.Project {
	t.Helper()
	service, store, err := cairnline.NewSQLiteService(t.Context(), handler.cairnlineEmbeddedDatabasePath())
	if err != nil {
		t.Fatalf("open Cairnline mirror: %v", err)
	}
	defer store.Close()
	project, err := service.GetProject(t.Context(), projectID)
	if err != nil {
		t.Fatalf("GetProject(%q): %v", projectID, err)
	}
	return project
}

func listMirroredCairnlineProjectsForTest(t *testing.T, handler *Handler) []cairnline.Project {
	t.Helper()
	service, store, err := cairnline.NewSQLiteService(t.Context(), handler.cairnlineEmbeddedDatabasePath())
	if err != nil {
		t.Fatalf("open Cairnline mirror: %v", err)
	}
	defer store.Close()
	items, err := service.ListProjects(t.Context())
	if err != nil {
		t.Fatalf("ListProjects(): %v", err)
	}
	return items
}

func findMirroredCairnlineRootForTest(roots []cairnline.Root, id string) *cairnline.Root {
	for idx := range roots {
		if roots[idx].ID == id {
			return &roots[idx]
		}
	}
	return nil
}

func findProjectResponseRootForTest(roots []ProjectRootResponseItem, id string) *ProjectRootResponseItem {
	for idx := range roots {
		if roots[idx].ID == id {
			return &roots[idx]
		}
	}
	return nil
}

func findProjectRootByIDForTest(roots []projects.Root, id string) *projects.Root {
	for idx := range roots {
		if roots[idx].ID == id {
			return &roots[idx]
		}
	}
	return nil
}

func findProjectResponseContextSourceForTest(sources []ProjectContextSourceResponseItem, id string) *ProjectContextSourceResponseItem {
	for idx := range sources {
		if sources[idx].ID == id {
			return &sources[idx]
		}
	}
	return nil
}

func findProjectContextSourceByIDForTest(sources []projects.ContextSource, id string) *projects.ContextSource {
	for idx := range sources {
		if sources[idx].ID == id {
			return &sources[idx]
		}
	}
	return nil
}

func findMirroredCairnlineSourceForTest(sources []cairnline.Source, id string) *cairnline.Source {
	for idx := range sources {
		if sources[idx].ID == id {
			return &sources[idx]
		}
	}
	return nil
}

type failingProjectSkillDeleteStore struct {
	projectskills.Store
	err error
}

type blockingFailingProjectSkillDeleteStore struct {
	projectskills.Store
	started chan struct{}
	release chan struct{}
	err     error
}

type blockingProjectAssistantProposalStore struct {
	projectassistant.ProposalStore
	written chan struct{}
	release chan struct{}
	once    sync.Once
}

func (s *blockingProjectAssistantProposalStore) UpsertProposal(ctx context.Context, record projectassistant.ProposalRecord) (projectassistant.ProposalRecord, error) {
	written, err := s.ProposalStore.UpsertProposal(ctx, record)
	if err != nil {
		return projectassistant.ProposalRecord{}, err
	}
	s.once.Do(func() { close(s.written) })
	select {
	case <-s.release:
		return written, nil
	case <-ctx.Done():
		return projectassistant.ProposalRecord{}, ctx.Err()
	}
}

func (s *blockingFailingProjectSkillDeleteStore) DeleteProject(ctx context.Context, _ string) (int, error) {
	close(s.started)
	select {
	case <-s.release:
		return 0, s.err
	case <-ctx.Done():
		return 0, ctx.Err()
	}
}

func (s failingProjectSkillDeleteStore) DeleteProject(context.Context, string) (int, error) {
	return 0, s.err
}

func seedCairnlineOnlyProjectGraphForTest(t *testing.T, handler *Handler, projectID string) {
	t.Helper()
	service, store, err := cairnline.NewSQLiteService(t.Context(), handler.cairnlineEmbeddedDatabasePath())
	if err != nil {
		t.Fatalf("open Cairnline mirror: %v", err)
	}
	defer store.Close()
	if _, _, err := service.CreateRoot(t.Context(), projectID, cairnline.Root{
		ID:     "root_cairnline_only",
		Path:   "/workspace/cairnline-only",
		Kind:   "folder",
		Active: true,
	}); err != nil {
		t.Fatalf("CreateRoot(cairnline-only): %v", err)
	}
	if _, _, err := service.CreateContextSource(t.Context(), projectID, cairnline.Source{
		ID:      "ctx_cairnline_only",
		Kind:    "operator_note",
		Title:   "Cairnline-only source",
		Locator: "cairnline://source",
		Enabled: true,
	}); err != nil {
		t.Fatalf("CreateContextSource(cairnline-only): %v", err)
	}
	if _, err := service.CreateProjectSkill(t.Context(), cairnline.ProjectSkill{
		ID:          "skill_cairnline_only",
		ProjectID:   projectID,
		Title:       "Cairnline-only skill",
		Description: "Metadata-only portable skill.",
		Path:        ".agents/skills/cairnline-only/SKILL.md",
		RootID:      "root_cairnline_only",
		Format:      cairnline.SkillFormatMarkdown,
		Status:      cairnline.SkillStatusAvailable,
		TrustLabel:  cairnline.SkillTrustWorkspace,
		SourceRefs:  []string{"ctx_cairnline_only"},
	}); err != nil {
		t.Fatalf("CreateProjectSkill(cairnline-only): %v", err)
	}
	role, err := service.CreateRole(t.Context(), cairnline.Role{
		ID:                   "role_cairnline_only",
		ProjectID:            projectID,
		Name:                 "Cairnline coordinator",
		Description:          "Coordinates portable project work.",
		DefaultSkillIDs:      []string{"skill_cairnline_only"},
		DefaultExecutionMode: cairnline.ExecutionMCPPull,
	})
	if err != nil {
		t.Fatalf("CreateRole(cairnline-only): %v", err)
	}
	work, err := service.CreateWorkItem(t.Context(), cairnline.WorkItem{
		ID:              "work_cairnline_only",
		ProjectID:       projectID,
		Title:           "Coordinate Cairnline-only work",
		Brief:           "Prove read routes do not require native Hecate rows.",
		OwnerRoleID:     role.ID,
		ReviewerRoleIDs: []string{role.ID},
		RootID:          "root_cairnline_only",
	})
	if err != nil {
		t.Fatalf("CreateWorkItem(cairnline-only): %v", err)
	}
	assignment, err := service.CreateAssignment(t.Context(), cairnline.Assignment{
		ID:            "asgn_cairnline_only",
		ProjectID:     projectID,
		WorkItemID:    work.ID,
		RoleID:        role.ID,
		RootID:        "root_cairnline_only",
		ExecutionMode: cairnline.ExecutionMCPPull,
		DesiredAgent:  cairnline.DesiredAgent{Kind: cairnline.DesiredAgentAny, SkillIDs: []string{"skill_cairnline_only"}},
	})
	if err != nil {
		t.Fatalf("CreateAssignment(cairnline-only): %v", err)
	}
	if _, err := service.CreateEvidence(t.Context(), cairnline.Evidence{
		ID:           "ev_cairnline_only",
		ProjectID:    projectID,
		WorkItemID:   work.ID,
		AssignmentID: assignment.ID,
		Title:        "Cairnline-only evidence",
		Locator:      "https://example.test/cairnline-only",
	}); err != nil {
		t.Fatalf("CreateEvidence(cairnline-only): %v", err)
	}
	review, err := service.CreateReview(t.Context(), cairnline.Review{
		ID:             "rev_cairnline_only",
		ProjectID:      projectID,
		WorkItemID:     work.ID,
		AssignmentID:   assignment.ID,
		ReviewerRoleID: role.ID,
		Title:          "Cairnline-only review",
		Body:           "Needs a follow-up to stay visible in health and operations.",
		Verdict:        cairnline.ReviewVerdictChangesRequested,
	})
	if err != nil {
		t.Fatalf("CreateReview(cairnline-only): %v", err)
	}
	if _, err := service.CreateHandoff(t.Context(), cairnline.Handoff{
		ID:                 "handoff_cairnline_only",
		ProjectID:          projectID,
		WorkItemID:         work.ID,
		SourceAssignmentID: assignment.ID,
		FromRoleID:         role.ID,
		ToRoleID:           role.ID,
		Title:              "Cairnline-only handoff",
		Body:               "Continue this portable project from Cairnline state.",
		LinkedArtifactIDs:  []string{review.ID},
	}); err != nil {
		t.Fatalf("CreateHandoff(cairnline-only): %v", err)
	}
	if _, err := service.CreateMemoryEntry(t.Context(), cairnline.MemoryEntry{
		ID:         "mem_cairnline_only",
		ProjectID:  projectID,
		Title:      "Cairnline-only memory",
		Body:       "Portable project state is authoritative.",
		TrustLabel: cairnline.MemoryTrustOperator,
	}); err != nil {
		t.Fatalf("CreateMemoryEntry(cairnline-only): %v", err)
	}
	if _, err := service.CreateMemoryCandidate(t.Context(), cairnline.MemoryCandidate{
		ID:                  "memcand_cairnline_only",
		ProjectID:           projectID,
		Title:               "Cairnline-only candidate",
		Body:                "Review this candidate from Cairnline state.",
		SuggestedTrustLabel: cairnline.MemoryTrustGenerated,
		SourceRefs:          []cairnline.MemoryCandidateSourceRef{{Kind: "assignment", ID: assignment.ID, Title: assignment.ID}},
	}); err != nil {
		t.Fatalf("CreateMemoryCandidate(cairnline-only): %v", err)
	}
}

func TestProjectsAPI_Validation(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":" "}`))))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("blank-name status = %d body=%s, want 400", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/hecate/v1/projects/proj_missing", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing status = %d body=%s, want 404", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":"Broken","roots":[{"id":"root_a","path":"/tmp/a"}],"default_root_id":"root_missing"}`))))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid default root status = %d body=%s, want 400", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "root_missing") || !strings.Contains(rec.Body.String(), "root_a") {
		t.Fatalf("invalid default root body = %s, want invalid and available root ids", rec.Body.String())
	}
}

func TestProjectsAPI_CreateWithWorkspacePathDefaultsRoot(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Workspace project",
		"workspace_path":"/tmp/hecate-workspace",
		"workspace_kind":"git"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if len(created.Data.Roots) != 1 {
		t.Fatalf("roots = %+v, want one generated workspace root", created.Data.Roots)
	}
	root := created.Data.Roots[0]
	if root.ID == "" || root.Path != "/tmp/hecate-workspace" || root.Kind != "git" || !root.Active {
		t.Fatalf("root = %+v, want generated active git workspace root", root)
	}
	if created.Data.DefaultRootID != root.ID {
		t.Fatalf("default_root_id = %q, want generated root id %q", created.Data.DefaultRootID, root.ID)
	}
}

func TestProjectsAPI_ContextSourcesSupportRootlessOperatorSources(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Research plan",
		"context_sources":[
			{
				"kind":"url",
				"title":"Design brief",
				"path":"https://example.invalid/design",
				"enabled":true,
				"format":"url",
				"trust_label":"operator_source",
				"source_category":"operator_source",
				"metadata":{"note":"Reviewed by the operator"}
			},
			{
				"kind":"note",
				"title":"Research goals",
				"path":"note:research-goals",
				"format":"text",
				"metadata":{"note":"Keep this source as provenance metadata."}
			},
			{
				"kind":"external_ref",
				"title":"Ticket",
				"path":"OPS-123",
				"enabled":false,
				"format":"reference"
			}
		]
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if len(created.Data.Roots) != 0 {
		t.Fatalf("roots = %+v, want rootless project", created.Data.Roots)
	}
	if len(created.Data.ContextSources) != 3 {
		t.Fatalf("context sources = %+v, want three operator sources", created.Data.ContextSources)
	}
	byTitle := make(map[string]ProjectContextSourceResponseItem)
	for _, source := range created.Data.ContextSources {
		if source.ID == "" {
			t.Fatalf("source missing generated id: %+v", source)
		}
		byTitle[source.Title] = source
	}
	if got := byTitle["Design brief"]; got.Kind != "url" || got.Path != "https://example.invalid/design" || got.Metadata["note"] != "Reviewed by the operator" {
		t.Fatalf("url source = %+v, want preserved url metadata", got)
	}
	if got := byTitle["Research goals"]; got.Kind != "note" || got.Format != "text" || got.Metadata["note"] == "" || !got.Enabled {
		t.Fatalf("note source = %+v, want enabled note metadata source", got)
	}
	if got := byTitle["Ticket"]; got.Kind != "external_ref" || got.Enabled {
		t.Fatalf("external ref source = %+v, want disabled external reference", got)
	}
}

func TestProjectsAPI_RootMutations(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Workspace plan"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var project ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &project); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+project.Data.ID+"/roots", bytes.NewReader([]byte(`{
		"path":"/workspace/main",
		"kind":"git",
		"git_branch":"main",
		"active":true
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create root status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var withRoot ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &withRoot); err != nil {
		t.Fatalf("decode root create response: %v", err)
	}
	if len(withRoot.Data.Roots) != 1 || withRoot.Data.Roots[0].ID == "" || withRoot.Data.DefaultRootID != withRoot.Data.Roots[0].ID {
		t.Fatalf("project after root create = %+v, want generated default root", withRoot.Data)
	}
	root := withRoot.Data.Roots[0]
	if root.Kind != "git" || root.GitBranch != "main" || !root.Active {
		t.Fatalf("created root = %+v, want active git main root", root)
	}
	createdAt := root.CreatedAt

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+project.Data.ID+"/roots", bytes.NewReader([]byte(`{
		"id":"root_other",
		"path":"/workspace/other",
		"active":true
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create second root status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+project.Data.ID+"/roots/"+root.ID, bytes.NewReader([]byte(`{
		"path":"/workspace/main-renamed",
		"kind":"git_worktree",
		"git_branch":"feature/root",
		"active":false
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("update root status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var updated ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode root update response: %v", err)
	}
	if len(updated.Data.Roots) != 2 {
		t.Fatalf("roots after update = %+v, want two", updated.Data.Roots)
	}
	root = updated.Data.Roots[0]
	if root.ID != withRoot.Data.Roots[0].ID || root.Path != "/workspace/main-renamed" || root.Kind != "git_worktree" || root.Active {
		t.Fatalf("updated root = %+v, want same id inactive worktree root", root)
	}
	if root.CreatedAt != createdAt {
		t.Fatalf("updated root created_at = %q, want original %q", root.CreatedAt, createdAt)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+project.Data.ID+"/roots/"+root.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete root status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var deleted ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &deleted); err != nil {
		t.Fatalf("decode root delete response: %v", err)
	}
	if len(deleted.Data.Roots) != 1 || deleted.Data.Roots[0].ID != "root_other" || deleted.Data.DefaultRootID != "root_other" {
		t.Fatalf("roots after delete = %+v default=%q, want remaining root as default", deleted.Data.Roots, deleted.Data.DefaultRootID)
	}
}

func TestProjectsAPI_RootMutationValidation(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Workspace plan",
		"roots":[{"id":"root_existing","path":"/workspace/main"}]
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var project ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &project); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+project.Data.ID+"/roots", bytes.NewReader([]byte(`{"path":" "}`))))
	if rec.Code != http.StatusBadRequest || !strings.Contains(rec.Body.String(), "project root path is required") {
		t.Fatalf("blank root path response = %d %s, want 400 path required", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+project.Data.ID+"/roots", bytes.NewReader([]byte(`{
		"id":"root_existing",
		"path":"/workspace/other"
	}`))))
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate root status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+project.Data.ID+"/roots/root_missing", bytes.NewReader([]byte(`{
		"path":"/workspace/new"
	}`))))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing update root status = %d body=%s, want 404", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+project.Data.ID+"/roots/root_missing", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing delete root status = %d body=%s, want 404", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/proj_missing/roots", bytes.NewReader([]byte(`{
		"path":"/workspace/new"
	}`))))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing project root create status = %d body=%s, want 404", rec.Code, rec.Body.String())
	}
}

func TestProjectsAPI_ContextSourceMutations(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Research plan"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var project ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &project); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+project.Data.ID+"/context-sources", bytes.NewReader([]byte(`{
		"kind":"url",
		"title":"Design brief",
		"path":"https://example.invalid/design",
		"enabled":true,
		"format":"url",
		"trust_label":"operator_source",
		"source_category":"operator_source",
		"metadata":{"note":"Reviewed by the operator"}
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create source status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var withSource ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &withSource); err != nil {
		t.Fatalf("decode source create response: %v", err)
	}
	if len(withSource.Data.ContextSources) != 1 {
		t.Fatalf("sources after create = %+v, want one", withSource.Data.ContextSources)
	}
	source := withSource.Data.ContextSources[0]
	if source.ID == "" || source.Kind != "url" || source.Metadata["note"] != "Reviewed by the operator" {
		t.Fatalf("created source = %+v, want generated url source", source)
	}
	createdAt := source.CreatedAt

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+project.Data.ID+"/context-sources/"+source.ID, bytes.NewReader([]byte(`{
		"kind":"note",
		"title":"Research goals",
		"path":"note:research-goals",
		"format":"text",
		"enabled":false,
		"metadata":{"note":"Keep as source metadata"}
	}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("update source status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var updated ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode source update response: %v", err)
	}
	if len(updated.Data.ContextSources) != 1 {
		t.Fatalf("sources after update = %+v, want one", updated.Data.ContextSources)
	}
	source = updated.Data.ContextSources[0]
	if source.ID == "" || source.ID != withSource.Data.ContextSources[0].ID || source.Kind != "note" || source.Enabled {
		t.Fatalf("updated source = %+v, want same id disabled note source", source)
	}
	if source.CreatedAt != createdAt {
		t.Fatalf("updated source created_at = %q, want original %q", source.CreatedAt, createdAt)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+project.Data.ID+"/context-sources/"+source.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete source status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var deleted ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &deleted); err != nil {
		t.Fatalf("decode source delete response: %v", err)
	}
	if len(deleted.Data.ContextSources) != 0 {
		t.Fatalf("sources after delete = %+v, want none", deleted.Data.ContextSources)
	}
}

func TestProjectsAPI_ContextSourceMutationValidation(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Research plan",
		"context_sources":[{"id":"ctx_existing","path":"README.md"}]
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var project ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &project); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+project.Data.ID+"/context-sources", bytes.NewReader([]byte(`{"title":"Broken","path":" "}`))))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("blank source path status = %d body=%s, want 400", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects/"+project.Data.ID+"/context-sources", bytes.NewReader([]byte(`{"id":"ctx_existing","path":"docs/README.md"}`))))
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate source status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+project.Data.ID+"/context-sources/ctx_missing", bytes.NewReader([]byte(`{"path":"README.md"}`))))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing source patch status = %d body=%s, want 404", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+project.Data.ID+"/context-sources/ctx_missing", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing source delete status = %d body=%s, want 404", rec.Code, rec.Body.String())
	}
}

func TestProjectsAPI_RejectsDuplicateProjectIdentity(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Hecate",
		"workspace_path":"/tmp/hecate",
		"workspace_kind":"git"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":" hecate ",
		"workspace_path":"/tmp/other",
		"workspace_kind":"git"
	}`))))
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate name status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "project name") {
		t.Fatalf("duplicate name body = %s, want project name conflict", rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Runtime",
		"workspace_path":"/tmp/hecate/",
		"workspace_kind":"git"
	}`))))
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate root status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "project root path") {
		t.Fatalf("duplicate root body = %s, want root path conflict", rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":"Other"}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create other status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var other ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &other); err != nil {
		t.Fatalf("decode other response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+other.Data.ID, bytes.NewReader([]byte(`{"name":"HECATE"}`))))
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate rename status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+other.Data.ID, bytes.NewReader([]byte(`{"roots":[{"path":"/tmp/hecate/"}]}`))))
	if rec.Code != http.StatusConflict {
		t.Fatalf("duplicate root patch status = %d body=%s, want 409", rec.Code, rec.Body.String())
	}
}

func TestProjectsAPI_CreateWithoutWorkspace(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":"No workspace"}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	if len(created.Data.Roots) != 0 || created.Data.DefaultRootID != "" {
		t.Fatalf("project = %+v, want workspace-less project", created.Data)
	}
}

func TestProjectsAPI_CreateWorkspacePathRejectsConflictingRootFields(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	cases := []struct {
		name string
		body string
		want string
	}{
		{
			name: "explicit roots",
			body: `{"name":"Broken","workspace_path":"/tmp/hecate","roots":[{"path":"/tmp/other"}]}`,
			want: "workspace_path cannot be combined with roots",
		},
		{
			name: "workspace kind without path",
			body: `{"name":"Broken","workspace_kind":"git"}`,
			want: "workspace_kind requires workspace_path",
		},
		{
			name: "default root id",
			body: `{"name":"Broken","workspace_path":"/tmp/hecate","default_root_id":"root_a"}`,
			want: "default_root_id cannot be supplied with workspace_path",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			rec := httptest.NewRecorder()
			server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(tc.body))))
			if rec.Code != http.StatusBadRequest {
				t.Fatalf("create status = %d body=%s, want 400", rec.Code, rec.Body.String())
			}
			if !strings.Contains(rec.Body.String(), tc.want) {
				t.Fatalf("create body = %s, want %q", rec.Body.String(), tc.want)
			}
		})
	}
}

func TestProjectsAPI_InvalidDefaultRootPatchDoesNotMutate(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Original",
		"roots":[{"id":"root_a","path":"/tmp/a"}],
		"default_root_id":"root_a"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{"default_root_id":"root_missing"}`))))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("patch status = %d body=%s, want 400", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/hecate/v1/projects/"+created.Data.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("get status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var got ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode get response: %v", err)
	}
	if got.Data.DefaultRootID != "root_a" {
		t.Fatalf("default_root_id mutated to %q, want root_a", got.Data.DefaultRootID)
	}
}

func TestProjectsAPI_ReplacingRootsDefaultsToFirstNewRoot(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{
		"name":"Original",
		"roots":[{"id":"root_a","path":"/tmp/a"}],
		"default_root_id":"root_a"
	}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{"roots":[{"id":"root_b","path":"/tmp/b"}]}`))))
	if rec.Code != http.StatusOK {
		t.Fatalf("patch status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var updated ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("decode patch response: %v", err)
	}
	if updated.Data.DefaultRootID != "root_b" {
		t.Fatalf("default_root_id = %q, want root_b", updated.Data.DefaultRootID)
	}
}

func TestProjectsAPI_InvalidPatchDoesNotMutate(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":"Original","description":"before"}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{"description":"after","roots":[{"path":" "} ]}`))))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("patch status = %d body=%s, want 400", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/hecate/v1/projects/"+created.Data.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("get status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var got ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode get response: %v", err)
	}
	if got.Data.Description != "before" || len(got.Data.Roots) != 0 {
		t.Fatalf("project mutated after invalid patch: %+v", got.Data)
	}
}

func TestProjectsAPI_BlankLastOpenedAtPatchDoesNotMutate(t *testing.T) {
	t.Parallel()
	server := newProjectsTestServer()

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":"Original"}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}
	originalLastOpenedAt := created.Data.LastOpenedAt

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPatch, "/hecate/v1/projects/"+created.Data.ID, bytes.NewReader([]byte(`{"last_opened_at":"   "}`))))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("blank last_opened_at patch status = %d body=%s, want 400", rec.Code, rec.Body.String())
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/hecate/v1/projects/"+created.Data.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("get status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var got ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode get response: %v", err)
	}
	if got.Data.LastOpenedAt != originalLastOpenedAt {
		t.Fatalf("last_opened_at mutated to %q, want %q", got.Data.LastOpenedAt, originalLastOpenedAt)
	}
}

func TestProjectsAPI_DeleteProjectDeletesProjectChats(t *testing.T) {
	t.Parallel()
	logger := quietLogger()
	handler := NewHandler(config.Config{}, logger, nil, nil, nil, nil)
	handler.SetProjectStore(projects.NewMemoryStore())
	chatStore := chat.NewMemoryStore()
	handler.SetAgentChatStore(chatStore)
	runner := &fakeAgentChatRunner{}
	handler.SetAgentChatRunner(runner)
	server := NewServer(logger, handler)

	rec := httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/hecate/v1/projects", bytes.NewReader([]byte(`{"name":"Hecate"}`))))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create status = %d body=%s, want 201", rec.Code, rec.Body.String())
	}
	var created ProjectResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode create response: %v", err)
	}

	ctx := t.Context()
	if _, err := chatStore.Create(ctx, chat.Session{
		ID:        "chat_project",
		Title:     "Project chat",
		ProjectID: created.Data.ID,
		AgentID:   chat.DefaultAgentID,
	}); err != nil {
		t.Fatalf("create project chat: %v", err)
	}
	if _, err := chatStore.Create(ctx, chat.Session{
		ID:              "chat_project_external",
		Title:           "Project external chat",
		ProjectID:       created.Data.ID,
		AgentID:         "codex",
		DriverKind:      "acp",
		NativeSessionID: "native_project_external",
	}); err != nil {
		t.Fatalf("create project external chat: %v", err)
	}
	if _, err := chatStore.Create(ctx, chat.Session{
		ID:        "chat_other",
		Title:     "Other project chat",
		ProjectID: "proj_other",
		AgentID:   chat.DefaultAgentID,
	}); err != nil {
		t.Fatalf("create other project chat: %v", err)
	}
	if _, err := chatStore.Create(ctx, chat.Session{
		ID:      "chat_unprojected",
		Title:   "Unprojected chat",
		AgentID: chat.DefaultAgentID,
	}); err != nil {
		t.Fatalf("create unprojected chat: %v", err)
	}

	rec = httptest.NewRecorder()
	server.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/hecate/v1/projects/"+created.Data.ID, nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("delete status = %d body=%s, want 200", rec.Code, rec.Body.String())
	}
	var deleted ProjectDeleteResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &deleted); err != nil {
		t.Fatalf("decode delete response: %v", err)
	}
	if deleted.Object != "project_delete" ||
		deleted.Data.ProjectID != created.Data.ID ||
		deleted.Data.ProjectName != "Hecate" ||
		deleted.Data.ChatSessionsDeleted != 2 {
		t.Fatalf("delete response = %+v, want project id/name and 2 deleted chats", deleted)
	}

	sessions, err := chatStore.List(ctx)
	if err != nil {
		t.Fatalf("list chats: %v", err)
	}
	ids := make(map[string]bool, len(sessions))
	for _, session := range sessions {
		ids[session.ID] = true
		if session.ProjectID == created.Data.ID {
			t.Fatalf("deleted project chat remains: %+v", session)
		}
	}
	if ids["chat_project"] {
		t.Fatalf("project chat was not deleted")
	}
	if ids["chat_project_external"] {
		t.Fatalf("project external chat was not deleted")
	}
	if !ids["chat_other"] || !ids["chat_unprojected"] {
		t.Fatalf("unrelated chats = %v, want other project and unprojected chats retained", ids)
	}
	if len(runner.deletedSessions) != 1 || runner.deletedSessions[0] != "chat_project_external" {
		t.Fatalf("deleted sessions = %#v, want project external chat deleted", runner.deletedSessions)
	}
	if len(runner.closedSessions) != 0 {
		t.Fatalf("closed sessions = %#v, want project delete not close", runner.closedSessions)
	}
}
