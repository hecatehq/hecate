package providerdispatch

import "context"

type appInputKey struct{}

// WithPrivateAppInput marks live model context containing a connected app
// result. It carries no body or permissions and never enables lesson recall.
func WithPrivateAppInput(ctx context.Context) context.Context {
	return context.WithValue(ctx, appInputKey{}, true)
}

// HasPrivateInput keeps bodies and provider-controlled error details out of
// diagnostics, including when a model request is retried or streamed.
func HasPrivateInput(ctx context.Context) bool {
	app, _ := ctx.Value(appInputKey{}).(bool)
	return app || HasTeammateRecall(ctx)
}
