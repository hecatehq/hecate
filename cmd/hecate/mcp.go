package main

import (
	"context"
	"fmt"
	"io"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/hecatehq/hecate/internal/mcp/server"
	"github.com/hecatehq/hecate/internal/version"
)

// runMCPServer is the entry point for `hecate mcp serve`. It runs an
// MCP server on stdio, talking back to a running Hecate gateway over
// HTTP.
//
// Configuration is environment-only:
//   - HECATE_BASE_URL   — gateway URL, e.g. http://127.0.0.1:8765
//     (default: http://127.0.0.1:8765)
//   - HECATE_RUNTIME_TOKEN — optional token for Hecate-native APIs when
//     the gateway was started with the same value.
//
// We deliberately don't read config.LoadFromEnv() — the MCP subprocess
// runs out-of-process from the gateway and shouldn't share its config
// surface. Operators add this to Claude Desktop / Cursor / Zed by
// pointing their `mcpServers` config at the hecate binary.
func runMCPServer(commandName string) {
	baseURL := mcpBaseURL()
	srv := server.NewServer("hecate", version.Version)
	srv.SetDescription("Hecate operator tools can inspect tasks and traffic, create tasks, resolve approvals and cancel runs.")
	client := server.NewGatewayClient(baseURL)
	client.SetRuntimeToken(os.Getenv("HECATE_RUNTIME_TOKEN"))
	server.RegisterDefaultTools(srv, client)
	server.RegisterDefaultResources(srv, client)
	server.RegisterDefaultPrompts(srv)

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	// SIGINT / SIGTERM cancels the context so Serve unwinds cleanly
	// when the parent process kills us. Most MCP-aware editors send
	// SIGTERM on subprocess shutdown.
	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		<-sigCh
		cancel()
	}()

	fmt.Fprintln(os.Stderr, commandName+": started on stdio, talking to "+baseURL)
	if err := srv.Serve(ctx, os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, commandName+": "+err.Error())
		os.Exit(1)
	}
}

func mcpBaseURL() string {
	if value := strings.TrimSpace(os.Getenv("HECATE_BASE_URL")); value != "" {
		return value
	}
	return "http://127.0.0.1:8765"
}

func runProjectBot(parent context.Context, in io.Reader, out io.Writer, projectID string, preview bool) error {
	bot, err := server.NewProjectBot(version.Version, mcpBaseURL(), os.Getenv("HECATE_RUNTIME_TOKEN"), projectID)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(parent, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	if preview {
		guide, err := bot.Preview(ctx)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintln(out, guide)
		return err
	}
	return bot.Serve(ctx, in, out)
}

func runProjectWorker(parent context.Context, in io.Reader, out io.Writer, projectID, workerID string) error {
	worker, err := server.NewProjectWorker(mcpBaseURL(), os.Getenv("HECATE_RUNTIME_TOKEN"), projectID, workerID)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(parent, syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	// Inherited stdin can be a blocking OS pipe. Closing it from another
	// goroutine may not interrupt an outstanding read. The CLI must be able
	// to exit on a signal even when the parent keeps its end of stdin open.
	done := make(chan error, 1)
	go func() { done <- worker.Serve(ctx, in, out) }()
	select {
	case <-ctx.Done():
		return nil
	case err := <-done:
		if ctx.Err() != nil {
			return nil
		}
		return err
	}
}
