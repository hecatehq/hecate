package controlplane

import (
	"context"
	"fmt"
	"log/slog"
	"strings"

	"github.com/hecatehq/hecate/internal/config"
)

// ProviderID is the stable key used by both persisted and bootstrap connections.
func ProviderID(name string) string { return canonicalID("", name) }

// MatchesEnvProvider binds environment-only settings to the original destination.
// Neither a family alias nor an edited endpoint may inherit another route's key.
func MatchesEnvProvider(p Provider, base config.OpenAICompatibleProviderConfig) bool {
	return p.ID != "" && p.ID == ProviderID(base.Name) && p.BaseURL != "" && p.BaseURL == base.BaseURL &&
		p.Kind == base.Kind && p.Protocol == base.Protocol
}

// AutoImportEnvProviders mirrors each env-PRECONFIGURED provider config into
// the control-plane store as a Provider row, so the admin UI shows a single
// source of truth instead of a hidden env-only branch. CP store edits win on
// conflict: if a row already exists for the same id we leave it alone and let
// the operator's admin-panel changes stand.
//
// Called once at startup from cmd/hecate/main.go after the provider runtime
// reload. Logs each upsert at info level and tolerates per-row failures
// (logs at warn) so a single bad config can't keep the gateway from booting.
func AutoImportEnvProviders(ctx context.Context, logger *slog.Logger, store Store, configs []config.OpenAICompatibleProviderConfig, localProvidersAllowed bool) error {
	if store == nil || len(configs) == 0 {
		return nil
	}
	state, err := store.Snapshot(ctx)
	if err != nil {
		return fmt.Errorf("snapshot control plane: %w", err)
	}
	existing := make(map[string]struct{}, len(state.Providers))
	for _, p := range state.Providers {
		if id := strings.TrimSpace(p.ID); id != "" {
			existing[id] = struct{}{}
		}
	}
	importCtx := WithActor(ctx, "system:env-import")
	for _, c := range configs {
		if !localProvidersAllowed && strings.EqualFold(strings.TrimSpace(c.Kind), "local") {
			continue
		}
		id := ProviderID(c.Name)
		if id == "" {
			continue
		}
		if _, ok := existing[id]; ok {
			continue
		}
		provider := Provider{
			ID:           id,
			Name:         c.Name,
			Kind:         c.Kind,
			Protocol:     c.Protocol,
			BaseURL:      c.BaseURL,
			APIVersion:   c.APIVersion,
			DefaultModel: c.DefaultModel,
			Enabled:      true,
		}
		if preset, ok := config.ConnectionPreset(c.ProviderFamily, id); ok {
			provider.PresetID = preset.ID
		}
		if _, err := store.UpsertProvider(importCtx, provider, nil); err != nil {
			logger.Warn("auto-import provider failed",
				slog.String("provider", id),
				slog.Any("error", err),
			)
			continue
		}
		logger.Info("auto-imported env-preconfigured provider into control plane", slog.String("provider", id))
	}
	return nil
}
