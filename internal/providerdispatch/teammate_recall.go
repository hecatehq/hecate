package providerdispatch

import (
	"context"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/hecatehq/hecate/pkg/types"
)

type recallKey struct{}

type recallDispatch struct {
	grant    types.TeammateRecall
	withdraw func()
	begin    func(context.Context) (string, error)
}

// WithTeammateRecall carries a body-free grant and a per-attempt admission
// callback. No public request field can opt into this capability.
func WithTeammateRecall(ctx context.Context, grant types.TeammateRecall, withdraw func(), begin func(context.Context) (string, error)) context.Context {
	return context.WithValue(ctx, recallKey{}, &recallDispatch{grant: grant, withdraw: withdraw, begin: begin})
}

// WithdrawTeammateAttempt is only for a final refusal after a successful
// reservation but before provider I/O. Transport errors are never withdrawals.
func WithdrawTeammateAttempt(ctx context.Context) {
	if hook, _ := ctx.Value(recallKey{}).(*recallDispatch); hook != nil && hook.withdraw != nil {
		hook.withdraw()
	}
}

func HasTeammateRecall(ctx context.Context) bool {
	_, ok := ctx.Value(recallKey{}).(*recallDispatch)
	return ok
}

func firstUser(messages []types.Message) int {
	return slices.IndexFunc(messages, func(m types.Message) bool { return m.Role != "system" })
}

// ReserveTeammateRecall charges the exact UTF-8 byte budget to normal policy
// and usage estimation. Keep rich input and earlier system layers untouched.
func ReserveTeammateRecall(req *types.ChatRequest, grant types.TeammateRecall) error {
	r := &req.Requirements
	i := firstUser(req.Messages)
	if i < 0 || req.Messages[i].Role != "user" || grant.Bytes <= 0 || grant.Bytes > 4096 ||
		grant.Provider == "" || grant.Model == "" || !grant.Instance.Valid() ||
		req.Scope.ProviderHint != grant.Provider || req.Model != grant.Model ||
		(r.ProviderInstance != (types.ProviderInstanceIdentity{}) && r.ProviderInstance != grant.Instance) ||
		(r.ToolCallingVerified && r.ToolCallingVerifiedModel != grant.Model) {
		return types.ErrTeammateRecallStale
	}
	r.NoProviderFailover, r.ExactProvider, r.ProviderInstance = true, true, grant.Instance
	placeholder := types.Message{Role: "user", Content: strings.Repeat("x", grant.Bytes)}
	req.Messages = slices.Insert(slices.Clone(req.Messages), i, placeholder)
	return nil
}

// PrepareTeammateRecall is called after routing and the final provider fence,
// for each retry separately. Never mutate the plan used by telemetry or reuse
// an earlier attempt's body after the operator may have withdrawn approval.
func PrepareTeammateRecall(ctx context.Context, route types.RouteDecision, req types.ChatRequest) (types.ChatRequest, error) {
	hook, _ := ctx.Value(recallKey{}).(*recallDispatch)
	if hook == nil {
		return req, nil
	}
	g := hook.grant
	r := req.Requirements
	i := firstUser(req.Messages)
	if hook.begin == nil || !r.NoProviderFailover || !r.ExactProvider ||
		!g.Instance.Valid() || route.ProviderInstance != g.Instance || r.ProviderInstance != g.Instance ||
		route.Provider != g.Provider || req.Scope.ProviderHint != g.Provider || route.Model != g.Model || req.Model != g.Model ||
		g.Bytes <= 0 || g.Bytes > 4096 || i < 0 || req.Messages[i].Role != "user" ||
		req.Messages[i].Content != strings.Repeat("x", g.Bytes) {
		return types.ChatRequest{}, types.ErrTeammateRecallStale
	}
	if err := ctx.Err(); err != nil {
		return types.ChatRequest{}, err
	}
	body, err := hook.begin(ctx)
	if err != nil || len(body) != g.Bytes || !utf8.ValidString(body) {
		WithdrawTeammateAttempt(ctx)
		return types.ChatRequest{}, errors.New("private lesson dispatch could not be verified")
	}
	if err := ctx.Err(); err != nil {
		WithdrawTeammateAttempt(ctx)
		return types.ChatRequest{}, err
	}
	req.Messages = slices.Clone(req.Messages)
	req.Messages[i] = types.Message{Role: "user", Content: body}
	return req, nil
}
