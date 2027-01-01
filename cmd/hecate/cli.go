package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"strings"

	"github.com/spf13/cobra"

	"github.com/hecatehq/hecate/internal/version"
)

func main() {
	if err := newRootCommand().Execute(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(2)
	}
}

func newRootCommand() *cobra.Command {
	var printVersion bool

	root := &cobra.Command{
		Use:           "hecate",
		Short:         "Local AI runtime console",
		SilenceUsage:  true,
		SilenceErrors: true,
		RunE: func(cmd *cobra.Command, args []string) error {
			if printVersion {
				printVersionString(cmd.OutOrStdout())
				return nil
			}
			return runInteractiveShell(cmd.InOrStdin(), cmd.OutOrStdout())
		},
	}
	root.CompletionOptions.DisableDefaultCmd = true
	root.Flags().BoolVarP(&printVersion, "version", "v", false, "print the version and exit")

	root.AddCommand(newServeCommand())
	root.AddCommand(newVersionCommand())
	root.AddCommand(newACPCommand())
	root.AddCommand(newMCPCommand())
	root.AddCommand(newLegacyMCPServerCommand())

	return root
}

func newACPCommand() *cobra.Command {
	acp := &cobra.Command{
		Use:   "acp",
		Short: "Run Hecate as an ACP agent",
	}
	acp.AddCommand(&cobra.Command{
		Use:   "serve",
		Short: "Start the Hecate ACP agent over stdio",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return runACPServer(cmd.Context(), cmd.InOrStdin(), cmd.OutOrStdout(), cmd.ErrOrStderr())
		},
	})
	return acp
}

func newServeCommand() *cobra.Command {
	return &cobra.Command{
		Use:   "serve",
		Short: "Start the Hecate runtime",
		Args:  cobra.NoArgs,
		Run: func(cmd *cobra.Command, args []string) {
			runServe()
		},
	}
}

func newVersionCommand() *cobra.Command {
	return &cobra.Command{
		Use:   "version",
		Short: "Print the Hecate version",
		Args:  cobra.NoArgs,
		Run: func(cmd *cobra.Command, args []string) {
			printVersionString(cmd.OutOrStdout())
		},
	}
}

func newMCPCommand() *cobra.Command {
	mcp := &cobra.Command{
		Use:   "mcp",
		Short: "Run Hecate protocol surfaces",
	}
	mcp.AddCommand(&cobra.Command{
		Use:   "serve",
		Short: "Start the operator MCP server with read and write tools",
		Args:  cobra.NoArgs,
		Run: func(cmd *cobra.Command, args []string) {
			runMCPServer("hecate mcp serve")
		},
	})
	var projectID string
	var preview bool
	bot := &cobra.Command{
		Use:     "bot --project ID",
		Short:   "Connect a bot to one project's read-only guide over stdio",
		Example: "  hecate mcp bot --project proj_example --preview",
		Args:    cobra.NoArgs,
		RunE: func(cmd *cobra.Command, args []string) error {
			return runProjectBot(cmd.Context(), cmd.InOrStdin(), cmd.OutOrStdout(), projectID, preview)
		},
	}
	bot.Flags().StringVar(&projectID, "project", "", "project ID from the Hecate project URL (required)")
	bot.Flags().BoolVar(&preview, "preview", false, "print the guide the bot would receive and exit")
	mcp.AddCommand(bot)
	var workerProject, workerID string
	worker := &cobra.Command{
		Use: "worker --project ID --worker ID", Args: cobra.NoArgs,
		Short: "Work on one project's MCP pull queue over stdio",
		RunE: func(cmd *cobra.Command, args []string) error {
			return runProjectWorker(cmd.Context(), cmd.InOrStdin(), cmd.OutOrStdout(), workerProject, workerID)
		},
	}
	worker.Flags().StringVar(&workerProject, "project", "", "project ID (required)")
	worker.Flags().StringVar(&workerID, "worker", "", "worker identity (required)")
	mcp.AddCommand(worker)
	return mcp
}

func newLegacyMCPServerCommand() *cobra.Command {
	return &cobra.Command{
		Use:    "mcp-server",
		Short:  "Start the Hecate MCP server over stdio",
		Hidden: true,
		Args:   cobra.NoArgs,
		Run: func(cmd *cobra.Command, args []string) {
			runMCPServer("hecate mcp-server")
		},
	}
}

func printVersionString(w io.Writer) {
	fmt.Fprintln(w, version.Version)
}

func runInteractiveShell(in io.Reader, out io.Writer) error {
	fmt.Fprintln(out, "Hecate operator shell")
	fmt.Fprintln(out, "Type help for commands. Use `hecate serve` to start the runtime.")
	fmt.Fprintln(out)

	scanner := bufio.NewScanner(in)
	for {
		fmt.Fprint(out, "hecate> ")
		if !scanner.Scan() {
			fmt.Fprintln(out)
			return scanner.Err()
		}
		switch strings.ToLower(strings.TrimSpace(scanner.Text())) {
		case "", "status":
			fmt.Fprintln(out, "Runtime status is available from the browser UI or `hecate serve` logs.")
		case "help", "h", "?":
			fmt.Fprintln(out, "Commands: status, serve, ui, help, quit")
		case "serve":
			fmt.Fprintln(out, "Start the runtime with: hecate serve")
		case "ui":
			fmt.Fprintln(out, "Start the runtime with `hecate serve`, then open http://127.0.0.1:8765")
		case "quit", "exit", "q":
			fmt.Fprintln(out, "bye")
			return nil
		default:
			fmt.Fprintln(out, "Unknown command. Type help for commands.")
		}
	}
}
