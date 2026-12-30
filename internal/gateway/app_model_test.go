package gateway

import (
	"encoding/json"
	"log/slog"
	"strconv"
	"testing"

	"github.com/hecatehq/hecate/internal/config"
	"github.com/hecatehq/hecate/internal/controlplane"
	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/pkg/types"
)

type appModelProvider struct {
	toolProbeProvider
	enabled bool
}

func (p *appModelProvider) Enabled() bool { return p.enabled }

func TestAppModelCurrentAfterEnvironmentImport(t *testing.T) {
	for _, tc := range []struct {
		preset, key string
		durable     bool
	}{
		{"openai", "test-environment-key", false},
		{"ollama", "test-environment-key", false},
		{"ollama", "", true},
	} {
		t.Run(tc.preset+"/keyed="+strconv.FormatBool(tc.key != ""), func(t *testing.T) {
			store := controlplane.NewMemoryStore()
			preset, ok := config.BuiltInProviderByID(tc.preset)
			if !ok {
				t.Fatal("expected a built-in model provider")
			}
			cfg := preset.RuntimeConfig()
			cfg.APIKey = tc.key
			if err := controlplane.AutoImportEnvProviders(t.Context(), slog.Default(), store, []config.OpenAICompatibleProviderConfig{cfg}, true); err != nil {
				t.Fatal(err)
			}
			boot := func(key string) (*Service, types.AppActionRoute) {
				t.Helper()
				base := cfg
				base.APIKey = key
				manager := providers.NewControlPlaneRuntimeManager(slog.Default(), []config.OpenAICompatibleProviderConfig{base}, store, nil)
				manager.SetLocalProvidersAllowed(true)
				if err := manager.Reload(t.Context()); err != nil {
					t.Fatal(err)
				}
				instance, ok := manager.Registry().GetInstance(cfg.Name)
				if !ok {
					t.Fatal("imported connection missing")
				}
				return &Service{providers: manager.Registry()}, types.AppActionRoute{
					Provider: cfg.Name, Model: "test-model", Instance: instance.Identity,
					EnvironmentKeyIsolated: true,
				}
			}
			service, original := boot(tc.key)
			if !service.AppModelCurrent(original) {
				t.Fatal("current connection unavailable")
			}
			restarted, _ := boot(tc.key)
			if restarted.AppModelCurrent(original) != tc.durable {
				t.Errorf("same configuration after restart, want durable=%v", tc.durable)
			}
			changed, _ := boot("replacement-test-key")
			if changed.AppModelCurrent(original) {
				t.Error("environment credential replacement accepted the previous action")
			}
			missing, route := boot("")
			if missing.AppModelCurrent(original) != tc.durable {
				t.Error("wrong identity with no environment credential")
			}
			if tc.preset == "openai" && missing.AppModelCurrent(route) {
				t.Error("cloud provider with a missing credential accepted an action")
			}
			if tc.preset == "ollama" && tc.key != "" {
				// Before environment keys were isolated, the keyed connection
				// had the same durable identity as the imported row without a
				// key. Recreate the saved checkpoint in its original format.
				wire, err := json.Marshal(map[string]any{"AppReadRoute": map[string]any{
					"Provider": route.Provider, "Model": route.Model, "Instance": route.Instance,
				}})
				if err != nil {
					t.Fatal(err)
				}
				var step types.TaskStep
				if err := json.Unmarshal(wire, &step); err != nil || !step.AppActionRoute.Valid() {
					t.Fatalf("invalid pre-upgrade checkpoint: %v", err)
				}
				if missing.AppModelCurrent(step.AppActionRoute) {
					t.Error("old local read is still authorized after removing the environment key")
				}
			}
		})
	}
}

func TestAppModelCurrent(t *testing.T) {
	p := &appModelProvider{enabled: true}
	registry := providers.NewMutableRegistry(p)
	s := &Service{providers: registry}
	instance, _ := registry.GetInstance(p.Name())
	route := types.AppActionRoute{Provider: p.Name(), Model: p.DefaultModel(), Instance: instance.Identity}
	if !s.AppModelCurrent(route) || s.AppModelCurrent(types.AppActionRoute{}) {
		t.Fatal("only the original route may use the app")
	}
	p.enabled = false
	if s.AppModelCurrent(route) {
		t.Fatal("disabled provider still authorized")
	}
	p.enabled = true
	registry.Replace(p)
	if s.AppModelCurrent(route) {
		t.Fatal("runtime-only identity survived registry replacement")
	}
	registry.Replace()
	if s.AppModelCurrent(route) || (*Service)(nil).AppModelCurrent(route) || p.calls != 0 {
		t.Fatal("a missing connection must fail without a model call")
	}
}
