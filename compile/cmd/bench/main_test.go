package main

import (
	"os"
	"path/filepath"
	"testing"
)

// -json writes the fields backend/cmd/recseval reads (CompileTiming).
func TestWriteJSON(t *testing.T) {
	path := filepath.Join(t.TempDir(), "bench.json")
	if err := writeJSON(path, result{Pages: atoi("10"), Runs: 5, P50: 2.25, Max: 2.5}); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(path) //nolint:gosec // a file in the test's own temporary folder
	if err != nil {
		t.Fatal(err)
	}
	if want := `{"pages":10,"runs":5,"p50_s":2.25,"max_s":2.5}` + "\n"; string(b) != want {
		t.Errorf("wrote %q, want %q", b, want)
	}
	if atoi("") != 0 {
		t.Error(`atoi("") should be 0`)
	}
}
