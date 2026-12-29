package controlplane

import (
	"context"
	"io"
	"log/slog"
	"testing"

	"github.com/hecatehq/hecate/internal/config"
)

func newImportTestLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func TestAutoImportEnvProviders_AddsMissing(t *testing.T) {
	store := NewMemoryStore()
	cfgs := []config.OpenAICompatibleProviderConfig{{
		Name:         "openai",
		Kind:         "cloud",
		Protocol:     "openai",
		BaseURL:      "https://api.openai.com/v1",
		APIKey:       "sk-test",
		DefaultModel: "gpt-4o-mini",
	}}
	if err := AutoImportEnvProviders(context.Background(), newImportTestLogger(), store, cfgs, true); err != nil {
		t.Fatalf("AutoImportEnvProviders: %v", err)
	}
	state, err := store.Snapshot(context.Background())
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	if len(state.Providers) != 1 {
		t.Fatalf("want 1 provider in CP store, got %d", len(state.Providers))
	}
	got := state.Providers[0]
	if got.ID != "openai" || got.BaseURL != "https://api.openai.com/v1" {
		t.Fatalf("unexpected imported provider: %+v", got)
	}
}

func TestAutoImportEnvProviders_MetaMuseKeepsCustomNameDistinct(t *testing.T) {
	store := NewMemoryStore()
	preset, _ := config.BuiltInProviderByID("meta_muse")
	cfgs := []config.OpenAICompatibleProviderConfig{
		preset.RuntimeConfig(),
		{Name: "metamuse", Kind: "cloud", Protocol: "openai", BaseURL: "https://example.test/v1"},
	}
	if err := AutoImportEnvProviders(t.Context(), newImportTestLogger(), store, cfgs, true); err != nil {
		t.Fatal(err)
	}
	state, err := store.Snapshot(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, p := range state.Providers {
		got[p.ID] = p.PresetID
	}
	if len(got) != 2 || got["meta-muse"] != "meta_muse" || got["metamuse"] != "" {
		t.Fatalf("imported presets: %#v", got)
	}
}

func TestAutoImportEnvProviders_NamedInstanceDoesNotHideBase(t *testing.T) {
	store := NewMemoryStore()
	if _, err := store.UpsertProvider(t.Context(), Provider{ID: "ollama-dev", PresetID: "ollama", Name: "ollama", Kind: "local", BaseURL: "http://localhost:9001/v1"}, nil); err != nil {
		t.Fatal(err)
	}
	preset, _ := config.BuiltInProviderByID("ollama")
	if err := AutoImportEnvProviders(t.Context(), newImportTestLogger(), store, []config.OpenAICompatibleProviderConfig{preset.RuntimeConfig()}, true); err != nil {
		t.Fatal(err)
	}
	state, err := store.Snapshot(t.Context())
	if err != nil || len(state.Providers) != 2 {
		t.Fatalf("expected both named and default providers, got %d: %v", len(state.Providers), err)
	}
}

func TestAutoImportEnvProviders_PreservesExisting(t *testing.T) {
	store := NewMemoryStore()
	ctx := context.Background()
	if _, err := store.UpsertProvider(ctx, Provider{
		ID: "openai", Name: "openai", Kind: "cloud", Protocol: "openai",
		BaseURL: "https://operator-edited.example/v1",
	}, nil); err != nil {
		t.Fatalf("seed: %v", err)
	}
	cfgs := []config.OpenAICompatibleProviderConfig{{
		Name:    "openai",
		Kind:    "cloud",
		BaseURL: "https://api.openai.com/v1",
	}}
	if err := AutoImportEnvProviders(ctx, newImportTestLogger(), store, cfgs, true); err != nil {
		t.Fatalf("AutoImportEnvProviders: %v", err)
	}
	state, _ := store.Snapshot(ctx)
	if len(state.Providers) != 1 {
		t.Fatalf("want 1 provider, got %d", len(state.Providers))
	}
	if state.Providers[0].BaseURL != "https://operator-edited.example/v1" {
		t.Fatalf("CP edit was overwritten by env import: %+v", state.Providers[0])
	}
}

func TestAutoImportEnvProviders_SkipsLocalProvidersWhenDisabled(t *testing.T) {
	store := NewMemoryStore()
	cfgs := []config.OpenAICompatibleProviderConfig{
		{
			Name:     "ollama",
			Kind:     "local",
			Protocol: "openai",
			BaseURL:  "http://127.0.0.1:11434/v1",
		},
		{
			Name:     "openai",
			Kind:     "cloud",
			Protocol: "openai",
			BaseURL:  "https://api.openai.com/v1",
			APIKey:   "sk-test",
		},
	}
	if err := AutoImportEnvProviders(context.Background(), newImportTestLogger(), store, cfgs, false); err != nil {
		t.Fatalf("AutoImportEnvProviders: %v", err)
	}
	state, err := store.Snapshot(context.Background())
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	if len(state.Providers) != 1 || state.Providers[0].ID != "openai" {
		t.Fatalf("providers = %+v, want only openai", state.Providers)
	}
}

func TestAutoImportEnvProviders_NilStoreNoop(t *testing.T) {
	if err := AutoImportEnvProviders(context.Background(), newImportTestLogger(), nil, []config.OpenAICompatibleProviderConfig{{Name: "x"}}, true); err != nil {
		t.Fatalf("nil store should noop, got %v", err)
	}
}
