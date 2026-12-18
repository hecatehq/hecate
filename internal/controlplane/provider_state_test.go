package controlplane

import (
	"context"
	"testing"
)

func newTestStore(t *testing.T) *MemoryStore {
	t.Helper()
	return NewMemoryStore()
}

func TestRotateProviderSecret_AutoCreatesPlaceholder(t *testing.T) {
	t.Parallel()
	store := newTestStore(t)
	ctx := context.Background()

	p, err := store.RotateProviderSecret(ctx, "openai", ProviderSecret{
		ProviderID:      "openai",
		APIKeyEncrypted: "ciphertext",
		APIKeyPreview:   "sk...xyz",
	})
	if err != nil {
		t.Fatalf("RotateProviderSecret() error = %v", err)
	}
	if p.Kind != "cloud" {
		t.Fatalf("Kind = %q, want cloud (placeholder hydrated)", p.Kind)
	}
	if p.CredentialID == "" {
		t.Fatal("CredentialID not set after rotate")
	}
}

func TestRotateProviderSecretRequiresExplicitWorkspaceEndpoint(t *testing.T) {
	t.Parallel()
	store := newTestStore(t)
	_, err := store.RotateProviderSecret(t.Context(), "alibaba", ProviderSecret{APIKeyEncrypted: "ciphertext"})
	if err == nil {
		t.Fatal("created a preset without a workspace endpoint")
	}
	state, err := store.Snapshot(t.Context())
	if err != nil || len(state.Providers) != 0 || len(state.ProviderSecrets) != 0 {
		t.Fatal("failed rotation must not persist a provider or credential")
	}
}

func TestSavedKeyCannotFollowEndpointEdit(t *testing.T) {
	t.Parallel()
	store := newTestStore(t)
	p := Provider{ID: "custom", Name: "Custom", BaseURL: "https://first.example.test"}
	secret := &ProviderSecret{ProviderID: p.ID, APIKeyEncrypted: "first"}
	if _, err := store.UpsertProvider(t.Context(), p, secret); err != nil {
		t.Fatal(err)
	}
	p.BaseURL = "https://other.example.test"
	if _, err := store.UpsertProvider(t.Context(), p, nil); err == nil {
		t.Fatal("moved a saved key to a new endpoint")
	}
	state, err := store.Snapshot(t.Context())
	if err != nil || state.Providers[0].BaseURL != "https://first.example.test" || state.ProviderSecrets[0].APIKeyEncrypted != "first" {
		t.Fatal("rejected update changed connection")
	}
	secret.APIKeyEncrypted = "replacement"
	if _, err := store.UpsertProvider(t.Context(), p, secret); err != nil {
		t.Fatal(err)
	}
}

func TestRotateProviderSecret_RejectsUnknownProvider(t *testing.T) {
	t.Parallel()
	store := newTestStore(t)

	_, err := store.RotateProviderSecret(context.Background(), "totally-not-real", ProviderSecret{
		ProviderID:      "totally-not-real",
		APIKeyEncrypted: "x",
	})
	if err == nil {
		t.Fatal("expected error for unknown provider")
	}
}

func TestRotateProviderSecret_RejectsEmptyCiphertext(t *testing.T) {
	t.Parallel()
	store := newTestStore(t)

	_, err := store.RotateProviderSecret(context.Background(), "openai", ProviderSecret{
		ProviderID:      "openai",
		APIKeyEncrypted: "",
	})
	if err == nil {
		t.Fatal("expected error for empty ciphertext")
	}
}

func TestDeleteProviderCredential_KeepsRecordRemovesSecret(t *testing.T) {
	t.Parallel()
	store := newTestStore(t)
	ctx := context.Background()

	_, _ = store.RotateProviderSecret(ctx, "openai", ProviderSecret{
		ProviderID: "openai", APIKeyEncrypted: "ciphertext",
	})

	p, err := store.DeleteProviderCredential(ctx, "openai")
	if err != nil {
		t.Fatalf("DeleteProviderCredential() error = %v", err)
	}
	if p.CredentialID != "" {
		t.Fatal("CredentialID should be cleared")
	}
	state, _ := store.Snapshot(ctx)
	for _, s := range state.ProviderSecrets {
		if s.ProviderID == "openai" {
			t.Fatal("secret should be removed from store")
		}
	}
	// The provider record itself stays so other state (e.g., enabled flag) survives.
	found := false
	for _, p := range state.Providers {
		if p.ID == "openai" {
			found = true
			break
		}
	}
	if !found {
		t.Fatal("provider record should remain after credential delete")
	}
}
