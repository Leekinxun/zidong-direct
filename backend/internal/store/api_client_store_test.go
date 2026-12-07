package store

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"web-db-client/internal/crypto"
)

func TestAPIClientStoreEncryptedPersistence(t *testing.T) {
	dir := t.TempDir()
	cipher, err := crypto.NewCipher("test-secret-key-for-api-client", filepath.Join(dir, ".master.key"))
	if err != nil {
		t.Fatalf("NewCipher: %v", err)
	}

	st, err := NewAPIClientStore(dir, cipher)
	if err != nil {
		t.Fatalf("NewAPIClientStore: %v", err)
	}

	col, err := st.SaveCollection(APICollection{
		Name: "Intranet vLLM",
		Requests: []APIRequestDef{
			{
				Name:   "List Models",
				Method: "GET",
				URL:    "{{base_url}}/v1/models",
				Auth:   APIAuthConfig{Type: "bearer", Token: "super-secret-token-xyz"},
			},
		},
	})
	if err != nil {
		t.Fatalf("SaveCollection: %v", err)
	}
	if col.ID == "" || col.Requests[0].ID == "" {
		t.Fatalf("expected generated IDs, got %+v", col)
	}

	env, err := st.SaveEnvironment(APIEnvironment{
		Name: "Prod",
		Variables: []APIKeyValue{
			{Key: "base_url", Value: "http://127.0.0.1:8000", Enabled: true},
			{Key: "api_key", Value: "env-secret-999", Enabled: true},
		},
	})
	if err != nil {
		t.Fatalf("SaveEnvironment: %v", err)
	}

	if err := st.AppendHistory(APIHistoryItem{
		Method:     "GET",
		URL:        "http://127.0.0.1:8000/v1/models",
		StatusCode: 200,
		StatusText: "200 OK",
		DurationMs: 12,
	}); err != nil {
		t.Fatalf("AppendHistory: %v", err)
	}

	// Verify file on disk does NOT contain plaintext secrets
	rawBytes, err := os.ReadFile(filepath.Join(dir, "api_client.json"))
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	if strings.Contains(string(rawBytes), "super-secret-token-xyz") || strings.Contains(string(rawBytes), "env-secret-999") {
		t.Fatalf("expected secrets to be encrypted on disk, found plaintext")
	}

	// Reload from disk and verify round-trip
	reloaded, err := NewAPIClientStore(dir, cipher)
	if err != nil {
		t.Fatalf("reload NewAPIClientStore: %v", err)
	}
	if cols := reloaded.ListCollections(); len(cols) != 1 || cols[0].Requests[0].Auth.Token != "super-secret-token-xyz" {
		t.Fatalf("unexpected reloaded collections: %+v", cols)
	}
	if envs := reloaded.ListEnvironments(); len(envs) != 1 || envs[0].ID != env.ID {
		t.Fatalf("unexpected reloaded environments: %+v", envs)
	}
	if his := reloaded.ListHistory(); len(his) != 1 || his[0].StatusCode != 200 {
		t.Fatalf("unexpected reloaded history: %+v", his)
	}
}
