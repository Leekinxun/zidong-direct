package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"web-db-client/internal/config"
)

func TestDockerRoutesRequireAuthorizationAndSession(t *testing.T) {
	const host = "127.0.0.1:8080"

	// Test 1: With auth enabled and no session cookie -> 401 Unauthorized
	authServer := NewServer(config.Config{AuthEnabled: true, AdminUser: "admin", AdminPassword: "secret"}, nil, nil, nil, "", nil)
	req := httptest.NewRequest(http.MethodGet, "http://"+host+"/api/terminal/sessions/dummy-session/docker/status", nil)
	rec := httptest.NewRecorder()
	authServer.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("got status %d, want %d", rec.Code, http.StatusUnauthorized)
	}

	// Test 2: Authenticated / open mode but non-existent session -> 404 (terminal closed / session not found)
	openServer := NewServer(config.Config{}, nil, nil, nil, "", nil)
	req2 := httptest.NewRequest(http.MethodGet, "http://"+host+"/api/terminal/sessions/non-existent-session/docker/status", nil)
	rec2 := httptest.NewRecorder()
	openServer.Handler().ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusNotFound {
		t.Fatalf("got status %d, want %d", rec2.Code, http.StatusNotFound)
	}
	var errResp map[string]interface{}
	if err := json.Unmarshal(rec2.Body.Bytes(), &errResp); err != nil {
		t.Fatalf("failed to parse json response: %v", err)
	}
	if errResp["error"] != "terminal_closed" {
		t.Fatalf("got code %v, want terminal_closed", errResp["error"])
	}
}

func TestDockerIdentifierValidation(t *testing.T) {
	validIDs := []string{"ubuntu", "my_container", "c-123.456", "sha256:abcd", "1234567890ab"}
	for _, id := range validIDs {
		if !isSafeDockerIdentifier(id) {
			t.Errorf("expected %q to be safe identifier, got false", id)
		}
	}

	invalidIDs := []string{"", "rm -rf /", "cont;whoami", "foo|bar", "foo`bar`", "foo$bar", "a b"}
	for _, id := range invalidIDs {
		if isSafeDockerIdentifier(id) {
			t.Errorf("expected %q to be unsafe identifier, got true", id)
		}
	}
}

func TestDockerContainerParsing(t *testing.T) {
	rawLine := `{"ID":"e4c6b8a2e1d09f7a","Names":"/my-nginx","Image":"nginx:alpine","Command":"nginx -g daemon off","CreatedAt":"2023-01-01","RunningFor":"2 days","Status":"Up 2 days","State":"running","Ports":"0.0.0.0:80->80/tcp","Size":"0B"}`

	var raw rawContainerJSON
	if err := json.Unmarshal([]byte(rawLine), &raw); err != nil {
		t.Fatalf("unmarshal failed: %v", err)
	}

	shortID := raw.ID
	if len(shortID) > 12 {
		shortID = shortID[:12]
	}

	c := DockerContainer{
		ID:         raw.ID,
		ShortID:    shortID,
		Names:      strings.TrimPrefix(raw.Names, "/"),
		Image:      raw.Image,
		Command:    raw.Command,
		CreatedAt:  raw.CreatedAt,
		RunningFor: raw.RunningFor,
		Status:     raw.Status,
		State:      strings.ToLower(raw.State),
		Ports:      raw.Ports,
		Size:       raw.Size,
	}

	if c.ShortID != "e4c6b8a2e1d0" {
		t.Errorf("expected short ID e4c6b8a2e1d0, got %s", c.ShortID)
	}
	if c.Names != "my-nginx" {
		t.Errorf("expected name my-nginx, got %s", c.Names)
	}
	if c.State != "running" {
		t.Errorf("expected state running, got %s", c.State)
	}
}

func TestOpenTerminalRejectsLocalInWebMode(t *testing.T) {
	srv := NewServer(config.Config{}, nil, nil, nil, "", nil)
	req := httptest.NewRequest(
		http.MethodPost,
		"http://127.0.0.1:8080/api/terminal/sessions",
		strings.NewReader(`{"local":true,"shell":"cmd","rows":24,"cols":80}`),
	)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("got status %d, want %d (body=%s)", rec.Code, http.StatusForbidden, rec.Body.String())
	}
	var resp map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if resp["error"] != "local_terminal_disabled" {
		t.Fatalf("got error code %v, want local_terminal_disabled", resp["error"])
	}
}
