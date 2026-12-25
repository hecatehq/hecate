package providerdispatch

import (
	"context"
	"errors"

	"github.com/hecatehq/hecate/pkg/types"
)

type benchmarkKey struct{}
type benchmarkCheck func(context.Context) error

// WithTeammateBenchmark pins transport for both arms. Even the baseline
// contains a private question, but it does not carry a recall grant.
func WithTeammateBenchmark(ctx context.Context, check func(context.Context) error) context.Context {
	return context.WithValue(ctx, benchmarkKey{}, benchmarkCheck(check))
}

func IsTeammateBenchmark(ctx context.Context) bool {
	_, ok := ctx.Value(benchmarkKey{}).(benchmarkCheck)
	return ok
}

// CheckTeammateBenchmark runs at the HTTP boundary after any delayed
// capability discovery. Never let a callback error reveal operator data.
func CheckTeammateBenchmark(ctx context.Context) error {
	check, _ := ctx.Value(benchmarkKey{}).(benchmarkCheck)
	if check == nil || ctx.Err() != nil {
		return types.ErrTeammateRecallStale
	}
	if err := check(ctx); err != nil {
		if errors.Is(err, types.ErrTeammateRecallStale) {
			return types.ErrTeammateRecallStale
		}
		return errors.New("benchmark authorization unavailable")
	}
	return ctx.Err()
}
