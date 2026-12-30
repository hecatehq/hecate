package gateway

import (
	"testing"

	"github.com/hecatehq/hecate/internal/providers"
	"github.com/hecatehq/hecate/pkg/types"
)

type appModelProvider struct {
	toolProbeProvider
	enabled bool
}

func (p *appModelProvider) Enabled() bool { return p.enabled }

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
