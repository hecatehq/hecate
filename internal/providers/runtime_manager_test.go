package providers

import (
	"context"
	"encoding/base64"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/controlplane"
	"github.com/hecatehq/hecate/internal/secrets"
)

func TestControlPlaneProviderInstanceGenerationTracksPersistedMutation(t *testing.T) {
	t.Parallel()

	createdAt := time.Date(2026, 7, 13, 12, 0, 0, 0, time.UTC)
	provider := controlplane.Provider{
		ID:        "provider-prod",
		CreatedAt: createdAt,
		UpdatedAt: createdAt.Add(time.Minute),
	}
	first := controlPlaneProviderInstanceGeneration(provider)
	if first == "" {
		t.Fatal("control-plane generation is empty")
	}
	if got := controlPlaneProviderInstanceGeneration(provider); got != first {
		t.Fatalf("stable generation = %q, want %q", got, first)
	}
	provider.UpdatedAt = provider.UpdatedAt.Add(time.Second)
	if got := controlPlaneProviderInstanceGeneration(provider); got == first {
		t.Fatal("control-plane generation did not change with UpdatedAt")
	}
}

func TestControlPlaneRuntimeManagerUpsertReloadsRegistryAndEncryptsSecrets(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	store := controlplane.NewMemoryStore()
	key := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
	cipher, err := secrets.NewAESGCMCipher(key)
	if err != nil {
		t.Fatalf("NewAESGCMCipher() error = %v", err)
	}

	manager := NewControlPlaneRuntimeManager(logger, []config.OpenAICompatibleProviderConfig{
		{Name: "openai", Kind: "cloud", Protocol: "openai", BaseURL: "https://api.openai.com", APIKey: "env-secret", DefaultModel: "gpt-4o-mini"},
	}, store, cipher)

	if err := manager.Reload(context.Background()); err != nil {
		t.Fatalf("Reload() error = %v", err)
	}

	if _, err := manager.Upsert(context.Background(), controlplane.Provider{
		Name:         "groq",
		Kind:         "cloud",
		Protocol:     "openai",
		BaseURL:      "https://api.groq.com/openai/v1",
		DefaultModel: "llama-3.3-70b-versatile",
		Enabled:      true,
	}, "groq-secret"); err != nil {
		t.Fatalf("Upsert() error = %v", err)
	}

	registry := manager.Registry()
	groq, ok := registry.Get("groq")
	if !ok {
		t.Fatal("expected groq provider in registry after reload")
	}
	if groq.Kind() != KindCloud {
		t.Fatalf("groq.Kind() = %q, want cloud", groq.Kind())
	}
	stored, ok := registry.GetInstance("groq")
	if !ok || !stored.Identity.Valid() {
		t.Fatal("expected a stored provider identity")
	}
	restarted := NewControlPlaneRuntimeManager(logger, nil, store, cipher)
	if err := restarted.Reload(t.Context()); err != nil {
		t.Fatal(err)
	}
	if next, ok := restarted.Registry().GetInstance("groq"); !ok || next.Identity != stored.Identity {
		t.Fatal("unchanged encrypted credential lost its identity on restart")
	}

	state, err := store.Snapshot(context.Background())
	if err != nil {
		t.Fatalf("Snapshot() error = %v", err)
	}
	if len(state.ProviderSecrets) != 1 {
		t.Fatalf("provider secret count = %d, want 1", len(state.ProviderSecrets))
	}
	if state.ProviderSecrets[0].APIKeyEncrypted == "groq-secret" {
		t.Fatal("expected provider secret to be encrypted at rest")
	}
	if state.ProviderSecrets[0].APIKeyPreview == "" {
		t.Fatal("expected provider secret preview to be stored")
	}
}

func TestControlPlaneRuntimeManager_MetaMuseRequiresExplicitPreset(t *testing.T) {
	t.Parallel()
	store := controlplane.NewMemoryStore()
	cipher, err := secrets.NewAESGCMCipher(base64.StdEncoding.EncodeToString(make([]byte, 32)))
	if err != nil {
		t.Fatal(err)
	}
	m := NewControlPlaneRuntimeManager(slog.Default(), nil, store, cipher)
	for _, item := range []controlplane.Provider{
		{ID: "meta-muse", Name: "Meta Muse", BaseURL: "https://example.test/v1", Enabled: true},
		{ID: "meta-muse-team", Name: "Meta Muse", PresetID: "meta_muse", Enabled: true},
	} {
		got, err := m.Upsert(t.Context(), item, "fixture-key")
		if err != nil {
			t.Fatal(err)
		}
		if got.PresetID != item.PresetID {
			t.Fatalf("preset = %q, want %q", got.PresetID, item.PresetID)
		}
		if err := m.Reload(t.Context()); err != nil {
			t.Fatal(err)
		}
		p, ok := m.Registry().Get(item.ID)
		if !ok || p.(*OpenAICompatibleProvider).CapabilityFamily() != item.PresetID {
			t.Fatalf("incorrect family for %q after reload", item.ID)
		}
	}
}

func TestControlPlaneRuntimeManagerHydratesBuiltInProviderDefaults(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	store := controlplane.NewMemoryStore()
	key := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
	cipher, err := secrets.NewAESGCMCipher(key)
	if err != nil {
		t.Fatalf("NewAESGCMCipher() error = %v", err)
	}

	manager := NewControlPlaneRuntimeManager(logger, nil, store, cipher)
	if _, err := manager.Upsert(context.Background(), controlplane.Provider{
		Name:    "groq",
		Enabled: true,
	}, "groq-secret"); err != nil {
		t.Fatalf("Upsert() error = %v", err)
	}

	state, err := store.Snapshot(context.Background())
	if err != nil {
		t.Fatalf("Snapshot() error = %v", err)
	}
	if len(state.Providers) != 1 {
		t.Fatalf("provider count = %d, want 1", len(state.Providers))
	}
	got := state.Providers[0]
	if got.BaseURL != "https://api.groq.com/openai/v1" {
		t.Fatalf("base url = %q, want groq default", got.BaseURL)
	}
	if got.Protocol != "openai" {
		t.Fatalf("protocol = %q, want openai", got.Protocol)
	}
	if got.Kind != "cloud" {
		t.Fatalf("kind = %q, want cloud", got.Kind)
	}
	if got.PresetID != "groq" {
		t.Fatalf("preset id = %q, want groq", got.PresetID)
	}
}

func TestControlPlaneRuntimeManagerRejectsLocalProvidersWhenDisabled(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	store := controlplane.NewMemoryStore()
	manager := NewControlPlaneRuntimeManager(logger, nil, store, nil)
	manager.SetLocalProvidersAllowed(false)

	_, err := manager.Upsert(context.Background(), controlplane.Provider{
		ID:       "ollama",
		Name:     "Ollama",
		PresetID: "ollama",
		Kind:     "local",
		Protocol: "openai",
		BaseURL:  "http://127.0.0.1:11434/v1",
		Enabled:  true,
	}, "")
	if err == nil {
		t.Fatal("Upsert(local provider) error = nil, want disabled-local-provider error")
	}
	if !strings.Contains(err.Error(), "local providers are disabled") {
		t.Fatalf("Upsert(local provider) error = %v, want local providers disabled", err)
	}
}

func TestControlPlaneRuntimeManagerSkipsExistingLocalProvidersWhenDisabled(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	store := controlplane.NewMemoryStore()
	if _, err := store.UpsertProvider(context.Background(), controlplane.Provider{
		ID:       "ollama",
		Name:     "ollama",
		PresetID: "ollama",
		Kind:     "local",
		Protocol: "openai",
		BaseURL:  "http://127.0.0.1:11434/v1",
		Enabled:  true,
	}, nil); err != nil {
		t.Fatalf("UpsertProvider(local): %v", err)
	}
	key := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
	cipher, err := secrets.NewAESGCMCipher(key)
	if err != nil {
		t.Fatalf("NewAESGCMCipher() error = %v", err)
	}
	if _, err := store.UpsertProvider(context.Background(), controlplane.Provider{
		ID:       "anthropic",
		Name:     "anthropic",
		PresetID: "anthropic",
		Kind:     "cloud",
		Protocol: "anthropic",
		BaseURL:  "https://api.anthropic.com",
		Enabled:  true,
	}, &controlplane.ProviderSecret{ProviderID: "anthropic", APIKeyEncrypted: mustEncryptForTest(t, cipher, "anthropic-secret")}); err != nil {
		t.Fatalf("UpsertProvider(cloud): %v", err)
	}

	manager := NewControlPlaneRuntimeManager(logger, nil, store, cipher)
	manager.SetLocalProvidersAllowed(false)
	if err := manager.Reload(context.Background()); err != nil {
		t.Fatalf("Reload() error = %v", err)
	}

	registry := manager.Registry()
	if _, ok := registry.Get("ollama"); ok {
		t.Fatal("registry contains ollama, want local provider skipped")
	}
	if _, ok := registry.Get("anthropic"); !ok {
		t.Fatal("registry missing anthropic cloud provider")
	}
}

func TestControlPlaneRuntimeManagerSkipsBaseLocalProvidersWhenDisabled(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	manager := NewControlPlaneRuntimeManager(logger, []config.OpenAICompatibleProviderConfig{
		{Name: "ollama", Kind: "local", Protocol: "openai", BaseURL: "http://127.0.0.1:11434/v1"},
		{Name: "openai", Kind: "cloud", Protocol: "openai", BaseURL: "https://api.openai.com/v1", APIKey: "sk-openai"},
	}, nil, nil)
	manager.SetLocalProvidersAllowed(false)
	if err := manager.Reload(context.Background()); err != nil {
		t.Fatalf("Reload() error = %v", err)
	}

	registry := manager.Registry()
	if _, ok := registry.Get("ollama"); ok {
		t.Fatal("registry contains ollama, want base local provider skipped")
	}
	if _, ok := registry.Get("openai"); !ok {
		t.Fatal("registry missing openai cloud provider")
	}
}

func TestControlPlaneRuntimeManagerDefaultsToSkippingLocalProviders(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	store := controlplane.NewMemoryStore()
	if _, err := store.UpsertProvider(context.Background(), controlplane.Provider{
		ID:       "ollama-cp",
		Name:     "ollama-cp",
		Kind:     "local",
		Protocol: "openai",
		BaseURL:  "http://127.0.0.1:11434/v1",
		Enabled:  true,
	}, nil); err != nil {
		t.Fatalf("UpsertProvider(local): %v", err)
	}

	manager := NewControlPlaneRuntimeManager(logger, []config.OpenAICompatibleProviderConfig{
		{Name: "ollama", Kind: "local", Protocol: "openai", BaseURL: "http://127.0.0.1:11434/v1"},
		{Name: "openai", Kind: "cloud", Protocol: "openai", BaseURL: "https://api.openai.com/v1", APIKey: "sk-openai"},
	}, store, nil)
	if err := manager.Reload(context.Background()); err != nil {
		t.Fatalf("Reload() error = %v", err)
	}

	registry := manager.Registry()
	if _, ok := registry.Get("ollama"); ok {
		t.Fatal("registry contains base local provider, want default skip")
	}
	if _, ok := registry.Get("ollama-cp"); ok {
		t.Fatal("registry contains control-plane local provider, want default skip")
	}
	if _, ok := registry.Get("openai"); !ok {
		t.Fatal("registry missing openai cloud provider")
	}
}

func TestNamedProviderRoutesSurviveReload(t *testing.T) {
	t.Parallel()
	store := controlplane.NewMemoryStore()
	manager := NewControlPlaneRuntimeManager(slog.Default(), nil, store, nil)
	manager.SetLocalProvidersAllowed(true)
	endpoints := map[string]string{"ollama-dev": "http://127.0.0.1:38001/v1", "ollama-prod": "http://127.0.0.1:38002/v1"}
	for id, endpoint := range endpoints {
		_, err := manager.Upsert(t.Context(), controlplane.Provider{ID: id, Name: "Ollama", PresetID: "ollama", CustomName: strings.TrimPrefix(id, "ollama-"), Kind: "local", BaseURL: endpoint, Enabled: true}, "")
		if err != nil {
			t.Fatal(err)
		}
	}
	if err := manager.Reload(t.Context()); err != nil {
		t.Fatal(err)
	}
	if got := len(manager.Registry().All()); got != 2 {
		t.Fatalf("got %d runtime connections, want 2", got)
	}
	for id, endpoint := range endpoints {
		p, ok := manager.Registry().Get(id)
		if !ok {
			t.Fatalf("missing route %q", id)
		}
		conn := p.(*OpenAICompatibleProvider)
		if conn.BaseURL() != endpoint || !conn.isOllamaProvider() || len(conn.Aliases()) != 1 || conn.Aliases()[0] != "ollama" {
			t.Fatalf("wrong endpoint, family or aliases for %s", id)
		}
	}
}

func TestImportedProviderRetainsOnlyItsOwnEnvironmentCredential(t *testing.T) {
	t.Parallel()
	store := controlplane.NewMemoryStore()
	preset, _ := config.BuiltInProviderByID("openai")
	base := preset.RuntimeConfig()
	base.APIKey = "environment-key"
	configs := []config.OpenAICompatibleProviderConfig{base}
	if err := controlplane.AutoImportEnvProviders(t.Context(), slog.Default(), store, configs, true); err != nil {
		t.Fatal(err)
	}
	manager := NewControlPlaneRuntimeManager(slog.Default(), configs, store, nil)
	check := func(want bool) {
		t.Helper()
		if err := manager.Reload(t.Context()); err != nil {
			t.Fatal(err)
		}
		provider, ok := manager.Registry().Get(base.Name)
		if !ok || (provider.(*OpenAICompatibleProvider).config.APIKey == base.APIKey) != want {
			t.Fatalf("expected environment credential present=%t", want)
		}
	}
	check(true)
	state, err := store.Snapshot(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	changed := state.Providers[0]
	changed.CustomName = "Primary"
	if _, err := manager.Upsert(t.Context(), changed, ""); err != nil {
		t.Fatalf("metadata update: %v", err)
	}
	check(true)
	changed.BaseURL = "https://another-endpoint.example.test"
	if _, err := manager.Upsert(t.Context(), changed, ""); err == nil {
		t.Fatal("endpoint edit reused an environment key")
	}
	if _, err := store.UpsertProvider(t.Context(), changed, nil); err != nil {
		t.Fatal(err)
	}
	check(false)
	changed.BaseURL = base.BaseURL
	if _, err := store.UpsertProvider(t.Context(), changed, &controlplane.ProviderSecret{ProviderID: changed.ID, APIKeyEncrypted: "unreadable"}); err != nil {
		t.Fatal(err)
	}
	check(false)
}

func TestNamedProviderCannotBorrowSiblingCredential(t *testing.T) {
	t.Parallel()
	cipher, err := secrets.NewAESGCMCipher(base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef")))
	if err != nil {
		t.Fatal(err)
	}
	manager := NewControlPlaneRuntimeManager(slog.Default(), nil, controlplane.NewMemoryStore(), cipher)
	connection := controlplane.Provider{ID: "openai-dev", Name: "openai", PresetID: "openai", BaseURL: "https://dev.example.test", Enabled: true}
	if _, err := manager.Upsert(t.Context(), connection, "dev-key"); err != nil {
		t.Fatal(err)
	}
	connection.ID = "openai-prod"
	connection.BaseURL = "https://prod.example.test"
	if _, err := manager.Upsert(t.Context(), connection, ""); err == nil || !strings.Contains(err.Error(), "require an api key") {
		t.Fatalf("missing key: %v", err)
	}
	if _, err := manager.Upsert(t.Context(), connection, "prod-key"); err != nil {
		t.Fatal(err)
	}
	for id, key := range map[string]string{"openai-dev": "dev-key", "openai-prod": "prod-key"} {
		p, ok := manager.Registry().Get(id)
		if !ok || p.(*OpenAICompatibleProvider).config.APIKey != key {
			t.Fatalf("wrong credential for %s", id)
		}
	}
}

func TestControlPlaneRuntimeManagerHydratesPresetEndpointPaths(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	store := controlplane.NewMemoryStore()
	key := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
	cipher, err := secrets.NewAESGCMCipher(key)
	if err != nil {
		t.Fatalf("NewAESGCMCipher() error = %v", err)
	}

	manager := NewControlPlaneRuntimeManager(logger, nil, store, cipher)
	if _, err := manager.Upsert(context.Background(), controlplane.Provider{
		ID:         "perplexity-eu",
		Name:       "Perplexity",
		PresetID:   "perplexity",
		CustomName: "EU",
		Enabled:    true,
	}, "pplx-secret"); err != nil {
		t.Fatalf("Upsert() error = %v", err)
	}

	registry := manager.Registry()
	provider, ok := registry.Get("perplexity-eu")
	if !ok {
		t.Fatal("expected perplexity provider in registry")
	}
	openaiProvider, ok := provider.(*OpenAICompatibleProvider)
	if !ok {
		t.Fatalf("provider type = %T, want *OpenAICompatibleProvider", provider)
	}
	if openaiProvider.config.ChatPath != "/chat/completions" {
		t.Fatalf("chat path = %q, want /chat/completions", openaiProvider.config.ChatPath)
	}
	if openaiProvider.config.ModelsPath != "/v1/models" {
		t.Fatalf("models path = %q, want /v1/models", openaiProvider.config.ModelsPath)
	}

	if _, err := manager.Upsert(context.Background(), controlplane.Provider{
		ID:       "openai-primary",
		Name:     "OpenAI",
		PresetID: "openai",
		Enabled:  true,
	}, "openai-secret"); err != nil {
		t.Fatalf("Upsert(openai) error = %v", err)
	}
	provider, ok = registry.Get("openai-primary")
	if !ok {
		t.Fatal("expected openai provider in registry")
	}
	openaiProvider, ok = provider.(*OpenAICompatibleProvider)
	if !ok {
		t.Fatalf("provider type = %T, want *OpenAICompatibleProvider", provider)
	}
	if capability := openaiProvider.TranscriptionCapability(); capability.DefaultModel != "gpt-4o-mini-transcribe" {
		t.Fatalf("transcription capability = %+v", capability)
	}
	if openaiProvider.config.TranscriptionPath != "/v1/audio/transcriptions" {
		t.Fatalf("transcription path = %q, want /v1/audio/transcriptions", openaiProvider.config.TranscriptionPath)
	}
}

func TestCustomNamesCannotReplaceOtherRoutes(t *testing.T) {
	t.Parallel()
	manager := NewControlPlaneRuntimeManager(slog.Default(), nil, controlplane.NewMemoryStore(), nil)
	manager.SetLocalProvidersAllowed(true)
	entries := []controlplane.Provider{
		{ID: "ollama-dev", Name: "ollama", PresetID: "ollama", CustomName: "Dev"},
		{ID: "ollama-dev-other", Name: "ollama-dev", CustomName: "Other"},
		{ID: "my-proxy-dev", Name: "My Proxy", CustomName: "Dev"},
		{ID: "my-proxy-prod", Name: "My Proxy", CustomName: "Prod"},
	}
	for _, entry := range entries {
		entry.Kind = "local"
		entry.Enabled = true
		entry.BaseURL = "https://" + entry.ID + ".example.test/v1"
		if _, err := manager.Upsert(t.Context(), entry, ""); err != nil {
			t.Fatal(err)
		}
	}
	for _, entry := range entries {
		p, ok := manager.Registry().Get(entry.ID)
		if !ok || p.(*OpenAICompatibleProvider).BaseURL() != "https://"+entry.ID+".example.test/v1" {
			t.Errorf("missing or incorrect endpoint for %s", entry.ID)
		}
	}
}

func TestControlPlaneRuntimeManagerKeepsLegacyNameAlias(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	store := controlplane.NewMemoryStore()
	key := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
	cipher, err := secrets.NewAESGCMCipher(key)
	if err != nil {
		t.Fatalf("NewAESGCMCipher() error = %v", err)
	}

	manager := NewControlPlaneRuntimeManager(logger, nil, store, cipher)
	if _, err := manager.Upsert(context.Background(), controlplane.Provider{
		ID:       "fake-dogfood",
		Name:     "Fake Dogfood",
		Kind:     "cloud",
		Protocol: "openai",
		BaseURL:  "https://fake-dogfood.example/v1",
		Enabled:  true,
	}, "fake-secret"); err != nil {
		t.Fatalf("Upsert() error = %v", err)
	}

	provider, ok := manager.Registry().Get("fake-dogfood")
	if !ok {
		t.Fatal("expected Fake Dogfood provider in registry")
	}
	reporter, ok := provider.(AliasReporter)
	if !ok {
		t.Fatalf("provider type = %T, want AliasReporter", provider)
	}
	aliases := reporter.Aliases()
	found := false
	for _, alias := range aliases {
		if alias == "Fake Dogfood" {
			found = true
			break
		}
	}
	if !found {
		t.Fatalf("aliases = %#v, want Fake Dogfood", aliases)
	}
}

func TestControlPlaneRuntimeManagerAppliesFireworksAccountID(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	store := controlplane.NewMemoryStore()
	key := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
	cipher, err := secrets.NewAESGCMCipher(key)
	if err != nil {
		t.Fatalf("NewAESGCMCipher() error = %v", err)
	}

	manager := NewControlPlaneRuntimeManager(logger, nil, store, cipher)
	if _, err := manager.Upsert(context.Background(), controlplane.Provider{
		ID:        "fireworks-ai",
		Name:      "fireworks",
		PresetID:  "fireworks",
		AccountID: "team-alpha",
		Enabled:   true,
	}, "fw-secret"); err != nil {
		t.Fatalf("Upsert() error = %v", err)
	}

	registry := manager.Registry()
	provider, ok := registry.Get("fireworks-ai")
	if !ok {
		t.Fatal("expected fireworks provider in registry")
	}
	openaiProvider, ok := provider.(*OpenAICompatibleProvider)
	if !ok {
		t.Fatalf("provider type = %T, want *OpenAICompatibleProvider", provider)
	}
	if openaiProvider.config.ModelsPath != config.FireworksModelsPath("team-alpha") {
		t.Fatalf("models path = %q, want team account endpoint", openaiProvider.config.ModelsPath)
	}
}

func TestControlPlaneRuntimeManagerPreservesExistingOverridesOnMinimalUpdate(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	store := controlplane.NewMemoryStore()
	key := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
	cipher, err := secrets.NewAESGCMCipher(key)
	if err != nil {
		t.Fatalf("NewAESGCMCipher() error = %v", err)
	}

	manager := NewControlPlaneRuntimeManager(logger, nil, store, cipher)
	if _, err := manager.Upsert(context.Background(), controlplane.Provider{
		Name:           "groq",
		DefaultModel:   "openai/gpt-oss-20b",
		ExplicitFields: []string{"default_model"},
		Enabled:        true,
	}, "groq-secret"); err != nil {
		t.Fatalf("initial Upsert() error = %v", err)
	}

	if _, err := manager.Upsert(context.Background(), controlplane.Provider{
		ID:      "groq",
		Name:    "groq",
		Enabled: true,
	}, ""); err != nil {
		t.Fatalf("minimal Upsert() error = %v", err)
	}

	state, err := store.Snapshot(context.Background())
	if err != nil {
		t.Fatalf("Snapshot() error = %v", err)
	}
	got := state.Providers[0]
	if got.DefaultModel != "openai/gpt-oss-20b" {
		t.Fatalf("default model = %q, want preserved explicit override", got.DefaultModel)
	}
	if len(got.ExplicitFields) != 1 || got.ExplicitFields[0] != "default_model" {
		t.Fatalf("explicit fields = %#v, want [default_model]", got.ExplicitFields)
	}
}

// TestControlPlaneRuntimeManagerNormalizesPresetNameCasing is the
// regression for the "Ollama added via UI form, model dropdown empty"
// bug. The UI's create form pre-fills `name` with the preset's display
// name ("Ollama" with capital O), but cp.id is slugified to lowercase
// ("ollama"). The catalog's provider name (used as model
// metadata.provider on /v1/models) must match cp.id so the UI's
// provider picker — which uses cp.id as the option value — finds the
// catalog's models. hydrateControlPlaneProviderDefaults is the
// normalization seam.
func TestControlPlaneRuntimeManagerNormalizesPresetNameCasing(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	store := controlplane.NewMemoryStore()

	manager := NewControlPlaneRuntimeManager(logger, nil, store, nil)
	manager.SetLocalProvidersAllowed(true)
	// Mimic what the UI form sends when the operator picks the Ollama
	// preset: name = preset.Name ("Ollama"), kind = "local", no
	// secret. cp.ID is slugified to "ollama" inside the create
	// handler before reaching Upsert; we pre-set it here.
	if _, err := manager.Upsert(context.Background(), controlplane.Provider{
		ID:       "ollama",
		Name:     "Ollama",
		PresetID: "ollama",
		Kind:     "local",
		Protocol: "openai",
		BaseURL:  "http://127.0.0.1:11434/v1",
		Enabled:  true,
	}, ""); err != nil {
		t.Fatalf("Upsert() error = %v", err)
	}

	registry := manager.Registry()
	provider, ok := registry.Get("ollama")
	if !ok {
		t.Fatal(`registry should expose the provider under its canonical lowercase id ("ollama")`)
	}
	familyReporter, ok := provider.(CapabilityFamilyReporter)
	if !ok {
		t.Fatalf("provider type = %T, want CapabilityFamilyReporter", provider)
	}
	if family := familyReporter.CapabilityFamily(); family != "ollama" {
		t.Fatalf("provider capability family = %q, want ollama", family)
	}
	if _, ok := registry.Get("Ollama"); ok {
		t.Fatal(`registry should NOT expose the provider under the display name ("Ollama"); it is the operator-facing label, not a catalog key`)
	}
}

// TestControlPlaneRuntimeManagerAppliesAnthropicCacheToggleByProtocol pins
// that the global HECATE_PROVIDER_ANTHROPIC_CACHE_ENABLED toggle reaches
// every Anthropic-protocol provider regardless of how it ended up in the
// registry. The earlier name-match-only fallback left CP-only Anthropic
// providers stuck at the default; this test guards against a regression.
func TestControlPlaneRuntimeManagerAppliesAnthropicCacheToggleByProtocol(t *testing.T) {
	t.Parallel()

	logger := slog.New(slog.NewTextHandler(testWriter{t}, nil))
	store := controlplane.NewMemoryStore()
	key := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
	cipher, err := secrets.NewAESGCMCipher(key)
	if err != nil {
		t.Fatalf("NewAESGCMCipher() error = %v", err)
	}

	manager := NewControlPlaneRuntimeManager(logger, nil, store, cipher)
	manager.SetGlobalAnthropicCacheDisabled(true)

	// CP-only Anthropic provider, no env-derived base config — exactly
	// the case the prior name-match fallback missed. PresetID="anthropic"
	// causes hydrateControlPlaneProviderDefaults to clobber Name to
	// "anthropic" (the canonical preset id), so the registry key is
	// "anthropic".
	if _, err := manager.Upsert(context.Background(), controlplane.Provider{
		ID:       "anthropic",
		Name:     "Anthropic",
		PresetID: "anthropic",
		Enabled:  true,
	}, "anthropic-secret"); err != nil {
		t.Fatalf("Upsert(anthropic) error = %v", err)
	}
	// CP-only OpenAI provider on the same manager — must NOT inherit the
	// Anthropic-specific flag.
	if _, err := manager.Upsert(context.Background(), controlplane.Provider{
		ID:       "openai",
		Name:     "OpenAI",
		PresetID: "openai",
		Enabled:  true,
	}, "openai-secret"); err != nil {
		t.Fatalf("Upsert(openai) error = %v", err)
	}

	registry := manager.Registry()
	anth, ok := registry.Get("anthropic")
	if !ok {
		t.Fatal("expected Anthropic provider in registry")
	}
	anthropicProvider, ok := anth.(*AnthropicProvider)
	if !ok {
		t.Fatalf("provider type = %T, want *AnthropicProvider", anth)
	}
	if !anthropicProvider.config.AnthropicCacheDisabled {
		t.Fatal("CP-only Anthropic provider missed the global cache toggle")
	}

	op, ok := registry.Get("openai")
	if !ok {
		t.Fatal("expected OpenAI provider in registry")
	}
	openaiProvider, ok := op.(*OpenAICompatibleProvider)
	if !ok {
		t.Fatalf("provider type = %T, want *OpenAICompatibleProvider", op)
	}
	if openaiProvider.config.AnthropicCacheDisabled {
		t.Fatal("non-Anthropic provider should NOT inherit AnthropicCacheDisabled")
	}
}

func mustEncryptForTest(t *testing.T, cipher secrets.Cipher, value string) string {
	t.Helper()
	encrypted, err := cipher.Encrypt(value)
	if err != nil {
		t.Fatalf("Encrypt() error = %v", err)
	}
	return encrypted
}

type testWriter struct {
	t *testing.T
}

func (w testWriter) Write(p []byte) (int, error) {
	w.t.Log(string(p))
	return len(p), nil
}
