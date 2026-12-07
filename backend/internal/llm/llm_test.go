package llm

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"web-db-client/internal/crypto"
)

func TestStoreCRUDAndEncryption(t *testing.T) {
	dir := t.TempDir()
	cipher, err := crypto.NewCipher("test-secret-key", "")
	if err != nil {
		t.Fatal(err)
	}
	st, err := NewStore(dir, cipher)
	if err != nil {
		t.Fatal(err)
	}

	if st.GetSettings().TerminalApprovalMode != ApprovalReadonlyAuto {
		t.Fatalf("expected default approval mode %q, got %q", ApprovalReadonlyAuto, st.GetSettings().TerminalApprovalMode)
	}

	v1, err := st.Create(ProviderConfig{
		Name:     "内网 vLLM",
		Preset:   "vllm",
		Protocol: "openai",
		BaseURL:  "http://10.0.0.5:8000/v1",
		Model:    "Qwen/Qwen2.5-72B-Instruct",
		APIKey:   "secret-vllm-token-123",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !v1.IsDefault || !v1.HasAPIKey {
		t.Fatalf("unexpected created view: %+v", v1)
	}

	rawFile, err := os.ReadFile(filepath.Join(dir, "llm_providers.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(rawFile), "secret-vllm-token-123") {
		t.Fatal("API key was stored in plaintext!")
	}

	// Update keeping existing key
	v1Updated, err := st.Update(v1.ID, ProviderConfig{
		Name:      "内网 vLLM 生产",
		Preset:    "vllm",
		Protocol:  "openai",
		BaseURL:   "http://10.0.0.5:8000/v1",
		Model:     "Qwen/Qwen2.5-72B-Instruct",
		IsDefault: true,
	}, false)
	if err != nil {
		t.Fatal(err)
	}
	if !v1Updated.HasAPIKey || v1Updated.Name != "内网 vLLM 生产" {
		t.Fatalf("unexpected updated view: %+v", v1Updated)
	}

	got, err := st.Get(v1.ID)
	if err != nil || got.APIKey != "secret-vllm-token-123" {
		t.Fatalf("decrypted key mismatch: got=%q err=%v", got.APIKey, err)
	}

	// Reload from disk
	reloaded, err := NewStore(dir, cipher)
	if err != nil {
		t.Fatal(err)
	}
	if len(reloaded.List()) != 1 {
		t.Fatalf("expected 1 provider after reload, got %d", len(reloaded.List()))
	}
}

func TestReadOnlyShellWhitelist(t *testing.T) {
	allowed := []string{
		"nvidia-smi",
		"df -h && free -m",
		"ps aux | grep python | head -n 20",
		"ls -la /var/log",
		"docker ps -a",
		"docker logs --tail 100 my-app",
		"docker stats --no-stream",
		"systemctl status nginx",
		"ss -tulpn | grep 8000",
		"cat /etc/os-release",
		"git status && git log -n 5",
		"find /var/log -name '*.log' | wc -l",
		"ip -br addr",
		"top -bn1 | head -n 20",
	}
	for _, cmd := range allowed {
		if !IsReadOnlyShellCommand(cmd) {
			t.Errorf("expected read-only command to be allowed: %q", cmd)
		}
	}

	blocked := []string{
		"rm -rf /tmp/test",
		"echo hello > /tmp/a.txt",
		"cat /etc/passwd > /tmp/leak",
		"ls $(whoami)",
		"ls `id`",
		"docker rm -f my-app",
		"docker stop my-app",
		"docker logs -f my-app",
		"systemctl restart nginx",
		"tail -f /var/log/syslog",
		"sed -i 's/a/b/g' file.txt",
		"find /tmp -name '*.tmp' -delete",
		"find /tmp -exec rm {} \\;",
		"sudo ls /root",
		"kill -9 1234",
		"python3 train.py",
		"pip install torch",
		"ls &",
		"awk '{system(\"rm -rf /\")}' a.txt",
	}
	for _, cmd := range blocked {
		if IsReadOnlyShellCommand(cmd) {
			t.Errorf("expected dangerous/mutating command to require approval: %q", cmd)
		}
	}
}

func TestIsReadOnlySQL(t *testing.T) {
	allowed := []string{
		"SELECT * FROM users LIMIT 10;",
		"-- comment\nSELECT id, name FROM orders WHERE note = 'DELETE FROM users'",
		"WITH cte AS (SELECT 1 AS a) SELECT * FROM cte",
		"EXPLAIN SELECT * FROM users",
		"SHOW TABLES",
		"DESCRIBE users",
	}
	for _, q := range allowed {
		if !IsReadOnlySQL(q) {
			t.Errorf("expected read-only SQL to be allowed: %q", q)
		}
	}

	blocked := []string{
		"DELETE FROM users WHERE id = 1",
		"UPDATE users SET name = 'a'",
		"DROP TABLE users",
		"INSERT INTO users VALUES (1)",
		"SELECT 1; DROP TABLE users;",
		"WITH d AS (DELETE FROM users RETURNING *) SELECT * FROM d",
		"PRAGMA journal_mode = WAL",
	}
	for _, q := range blocked {
		if IsReadOnlySQL(q) {
			t.Errorf("expected mutating SQL to be blocked: %q", q)
		}
	}
}

func TestStreamOpenAIThinkAndToolCalls(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"Qwen/Qwen2.5-72B-Instruct"}]}`))
			return
		}
		var body map[string]interface{}
		_ = json.NewDecoder(r.Body).Decode(&body)
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)

		events := []string{
			`{"choices":[{"delta":{"content":"<think>先检查 GPU"}}]}`,
			`{"choices":[{"delta":{"content":"状态</think>好的，我来检查。"}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"run_ssh_command","arguments":"{\"command\":"}}]}}]}`,
			`{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"nvidia-smi\"}"}}]}}]}`,
			`{"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":20,"total_tokens":30}}`,
		}
		for _, e := range events {
			fmt.Fprintf(w, "data: %s\n\n", e)
			if flusher != nil {
				flusher.Flush()
			}
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer srv.Close()

	cfg := ProviderConfig{
		Protocol: "openai",
		BaseURL:  srv.URL + "/v1",
		Model:    "Qwen/Qwen2.5-72B-Instruct",
	}

	models, err := ListModels(context.Background(), cfg)
	if err != nil || len(models) != 1 || models[0] != "Qwen/Qwen2.5-72B-Instruct" {
		t.Fatalf("unexpected models: %v err=%v", models, err)
	}

	var gotThink, gotText string
	res, err := StreamChat(context.Background(), cfg, []Message{{Role: "user", Content: "check gpu"}}, []ToolDefinition{
		{Name: "run_ssh_command", Description: "run", Parameters: map[string]interface{}{"type": "object"}},
	}, StreamCallbacks{
		OnThinking: func(d string) { gotThink += d },
		OnText:     func(d string) { gotText += d },
	})
	if err != nil {
		t.Fatal(err)
	}
	if gotThink != "先检查 GPU状态" {
		t.Fatalf("unexpected thinking: %q", gotThink)
	}
	if gotText != "好的，我来检查。" {
		t.Fatalf("unexpected text: %q", gotText)
	}
	if len(res.ToolCalls) != 1 || res.ToolCalls[0].Name != "run_ssh_command" || res.ToolCalls[0].Arguments != `{"command":"nvidia-smi"}` {
		t.Fatalf("unexpected tool calls: %+v", res.ToolCalls)
	}
	if res.Usage.TotalTokens != 30 {
		t.Fatalf("unexpected usage: %+v", res.Usage)
	}
}

func TestTimelineDiffAndSessionStore(t *testing.T) {
	dir := t.TempDir()

	// 1. Unified Diff
	before := "line1\nline2\nold_val=1\nline4\n"
	after := "line1\nline2\nnew_val=2\nadded_line\nline4\n"
	diff, adds, dels := BuildUnifiedDiff("/etc/app.conf", before, after)
	if adds != 2 || dels != 1 || !strings.Contains(diff, "-old_val=1") || !strings.Contains(diff, "+new_val=2") {
		t.Fatalf("unexpected diff: adds=%d dels=%d\n%s", adds, dels, diff)
	}

	// 2. Timeline Store persistence & rollback marking
	tl, err := NewTimelineStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	snap, err := tl.Record(FileSnapshot{
		SessionKey:    "sess-1",
		TargetType:    "ssh_host",
		TargetID:      "host-1",
		FilePath:      "/etc/app.conf",
		ExistedBefore: true,
		BeforeContent: before,
		AfterContent:  after,
		Diff:          diff,
		Additions:     adds,
		Deletions:     dels,
	})
	if err != nil || snap.ID == "" {
		t.Fatalf("record snapshot failed: %v", err)
	}
	view, err := tl.MarkRolledBack(snap.ID)
	if err != nil || !view.RolledBack {
		t.Fatalf("mark rolled back failed: %+v err=%v", view, err)
	}

	// 3. Session Store CRUD
	ss, err := NewSessionStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	created, err := ss.Create("GPU 节点巡检", "llm-1", []string{"h1", "h2"}, []string{"c1"})
	if err != nil || created.ID == "" || len(created.BoundHostIDs) != 2 {
		t.Fatalf("create session failed: %+v err=%v", created, err)
	}
	newTitle := "GPU 节点巡检（已完成）"
	msgs := []json.RawMessage{json.RawMessage(`{"id":"m1","role":"user","content":"check gpu"}`)}
	updated, err := ss.Update(created.ID, &newTitle, nil, nil, nil, &msgs)
	if err != nil || updated.Title != newTitle || len(updated.Messages) != 1 {
		t.Fatalf("update session failed: %+v err=%v", updated, err)
	}

	// Reload from disk
	ss2, err := NewSessionStore(dir)
	if err != nil || len(ss2.List()) != 1 || ss2.List()[0].MessageCount != 1 {
		t.Fatalf("reloaded sessions mismatch: %+v err=%v", ss2.List(), err)
	}
}
