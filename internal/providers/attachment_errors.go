package providers

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"

	"github.com/hecatehq/hecate/internal/providerdispatch"
	"github.com/hecatehq/hecate/pkg/types"
)

const attachmentProviderError = "provider request with private workspace content failed; upstream details withheld to protect its contents"

// A provider can echo arbitrary attachment or skill text in an error. Pattern-based secret
// redaction cannot recognize it, so keep only retry/cancellation classification
// and never retain the original error as an unwrap-able cause.
func attachmentSafeError(req types.ChatRequest, err error) error {
	if err == nil {
		return nil
	}
	privateInput := false
	for _, message := range req.Messages {
		for _, block := range message.ContentBlocks {
			privateInput = privateInput || block.AttachmentInput || block.WorkspaceSkillInput
		}
	}
	if !privateInput {
		return err
	}
	return PrivateInputError(err)
}

// PrivateInputError retains retry semantics without retaining any upstream
// content. Recall uses an out-of-band grant, not an attachment block.
func PrivateInputError(err error) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, context.Canceled) {
		return context.Canceled
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return context.DeadlineExceeded
	}
	var upstream *UpstreamError
	if errors.As(err, &upstream) {
		return &UpstreamError{StatusCode: upstream.StatusCode, Type: "attachment_request_failed", Message: attachmentProviderError}
	}
	var network net.Error
	if errors.As(err, &network) {
		return attachmentNetworkError{timeout: network.Timeout(), temporary: network.Temporary()}
	}
	return errors.New(attachmentProviderError)
}

// A 307/308 can replay the request body to a different destination.
// Never mutate the shared client, including during concurrent public calls.
func doChatRequest(client *http.Client, req *http.Request) (*http.Response, error) {
	benchmark := providerdispatch.IsTeammateBenchmark(req.Context())
	if !providerdispatch.HasTeammateRecall(req.Context()) && !benchmark {
		return client.Do(req)
	}
	pinned := *client
	// In particular HTTP/2 can retry a buffered POST beneath the gateway
	// on REFUSED_STREAM. Only the gateway may authorize another attempt.
	req.GetBody = nil
	pinned.CheckRedirect = func(*http.Request, []*http.Request) error {
		return errors.New("private requests cannot follow redirects")
	}
	if benchmark {
		if err := providerdispatch.CheckTeammateBenchmark(req.Context()); err != nil {
			providerdispatch.WithdrawTeammateAttempt(req.Context())
			return nil, err
		}
	}
	resp, err := pinned.Do(req)
	// With a non-rewindable body, 307 and 308 can be returned directly.
	if err == nil && resp.StatusCode >= 300 && resp.StatusCode < 400 {
		resp.Body.Close()
		return nil, errors.New("private requests cannot follow redirects")
	}
	if err == nil && benchmark {
		// The requested token cap isn't a transport limit. Reject oversize
		// envelopes before either adapter can decode or grade a prefix.
		const limit = 64 << 10
		body, readErr := io.ReadAll(io.LimitReader(resp.Body, limit+1))
		resp.Body.Close()
		if readErr != nil || len(body) > limit {
			return nil, errors.New("invalid benchmark response")
		}
		resp.Body = io.NopCloser(bytes.NewReader(body))
	}
	return resp, err
}

type attachmentNetworkError struct {
	timeout, temporary bool
}

func (attachmentNetworkError) Error() string     { return attachmentProviderError }
func (e attachmentNetworkError) Timeout() bool   { return e.timeout }
func (e attachmentNetworkError) Temporary() bool { return e.temporary }
