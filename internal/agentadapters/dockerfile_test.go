package agentadapters

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestDockerfilesUseEmbeddedACPAdapters(t *testing.T) {
	t.Parallel()

	for _, name := range []string{"Dockerfile", "Dockerfile.release"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			text := readRepoFile(t, name)
			for _, required := range []string{
				"@openai/codex@${OPENAI_CODEX_VERSION}",
				"@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}",
				"@xai-official/grok@${GROK_VERSION}",
			} {
				if !strings.Contains(text, required) {
					t.Fatalf("%s is missing provider CLI contract %q", name, required)
				}
			}
			for _, forbidden := range []string{
				"adapter-downloader",
				"ACP_ADAPTER_VERSION",
				"/usr/local/bin/codex-acp-adapter",
				"/usr/local/bin/claude-code-acp-adapter",
				"@hecatehq/codex-acp-adapter",
				"@hecatehq/claude-code-acp-adapter",
				"@zed-industries/codex-acp",
				"@agentclientprotocol/claude-agent-acp",
			} {
				if strings.Contains(text, forbidden) {
					t.Fatalf("%s contains standalone ACP adapter packaging %q", name, forbidden)
				}
			}
		})
	}
}

func TestDockerfilesPinTheSameCodingAgents(t *testing.T) {
	t.Parallel()
	dev := readRepoFile(t, "Dockerfile")
	release := readRepoFile(t, "Dockerfile.release")
	version := regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)
	for _, arg := range []string{"OPENAI_CODEX_VERSION", "CLAUDE_CODE_VERSION", "GROK_VERSION"} {
		want := dockerfileArgValue(dev, arg)
		got := dockerfileArgValue(release, arg)
		if !version.MatchString(want) || want != got {
			t.Errorf("%s must be pinned consistently, Dockerfile=%q Dockerfile.release=%q", arg, want, got)
		}
	}
}

func TestMainWorkflowExposesStableRequiredCheck(t *testing.T) {
	t.Parallel()

	workflow := readRepoFile(t, ".github/workflows/test.yml")
	for _, required := range []string{
		"required:",
		"name: Required checks",
		"if: always()",
		"NEEDS_JSON: ${{ toJSON(needs) }}",
		`all(.[]; .result == "success" or .result == "skipped")`,
	} {
		if !strings.Contains(workflow, required) {
			t.Errorf("test.yml is missing stable required-check contract %q", required)
		}
	}
}

func readRepoFile(t testing.TB, name string) string {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", name))
	if err != nil {
		t.Fatalf("read %s: %v", name, err)
	}
	return string(raw)
}

func dockerfileArgValue(text string, name string) string {
	prefix := "ARG " + name + "="
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, prefix) {
			return strings.TrimSpace(strings.TrimPrefix(line, prefix))
		}
	}
	return ""
}
