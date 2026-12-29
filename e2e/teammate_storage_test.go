//go:build e2e

package e2e

import (
	"net/http"
	"slices"
	"testing"
)

func TestTeammateDefaultStorageRestart(t *testing.T) {
	dir := t.TempDir()
	start := func(t *testing.T) string {
		t.Helper()
		return gatewayServer(t, "HECATE_BACKEND=", "HECATE_DATA_DIR="+dir, "HECATE_SQLITE_PATH=") + "/hecate/v1/teammates"
	}
	type teammate struct{ ID, Name string }
	var saved teammate
	if !t.Run("create", func(t *testing.T) {
		saved = postJSONDecodeStatus[struct{ Data teammate }](t, start(t), `{"name":"Athena"}`, http.StatusCreated).Data
		if saved.ID == "" || saved.Name != "Athena" {
			t.Fatal("missing teammate")
		}
	}) {
		return
	}
	if got := getJSON[struct{ Data []teammate }](t, start(t)).Data; !slices.Contains(got, saved) {
		t.Fatalf("teammates after restart = %+v, missing %+v", got, saved)
	}
}
