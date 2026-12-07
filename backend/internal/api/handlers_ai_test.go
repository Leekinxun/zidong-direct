package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"web-db-client/internal/config"
	"web-db-client/internal/crypto"
	"web-db-client/internal/llm"
)

func TestAIProvidersAndStreamingChat(t *testing.T) {
	// Mock intranet vLLM server
	mockVLLM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/models" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"data":[{"id":"Qwen/Qwen2.5-72B-Instruct"}]}`))
			return
		}
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		msgs, _ := req["messages"].([]any)
		w.Header().Set("Content-Type", "text/event-stream")
		flusher, _ := w.(http.Flusher)

		// If last message is a tool result, emit final text; if tools are supplied on turn 1, emit propose_sql_edit
		hasToolResult := false
		for _, m := range msgs {
			if mm, ok := m.(map[string]any); ok && mm["role"] == "tool" {
				hasToolResult = true
			}
		}
		_, hasTools := req["tools"]

		var events []string
		if hasTools && !hasToolResult {
			events = []string{
				`{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_sql_1","type":"function","function":{"name":"propose_sql_edit","arguments":"{\"sql\":\"SELECT * FROM users LIMIT 10;\",\"mode\":\"replace\",\"explanation\":\"查询前 10 条用户\"}"}}]}}]}`,
			}
		} else {
			events = []string{
				`{"choices":[{"delta":{"content":"已为您生成查询语句。"}}]}`,
			}
		}
		for _, e := range events {
			fmt.Fprintf(w, "data: %s\n\n", e)
			if flusher != nil {
				flusher.Flush()
			}
		}
		fmt.Fprint(w, "data: [DONE]\n\n")
	}))
	defer mockVLLM.Close()

	dir := t.TempDir()
	cipher, err := crypto.NewCipher("fixture-key", "")
	if err != nil {
		t.Fatal(err)
	}
	llmStore, err := llm.NewStore(dir, cipher)
	if err != nil {
		t.Fatal(err)
	}
	srv := NewServer(config.Config{DesktopMode: true}, nil, nil, cipher, "", nil).SetLLMStore(llmStore)
	const host, token = "127.0.0.1:8080", "fixture-token"
	handler := DesktopHandler(host, token, srv.Handler())

	doReq := func(method, path, body string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, "http://"+host+path, strings.NewReader(body))
		req.Header.Set(DesktopTokenHeader, token)
		req.Header.Set("Content-Type", "application/json")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec
	}

	// 1. Fetch models from vLLM
	rec := doReq(http.MethodPost, "/api/ai/providers/models", fmt.Sprintf(`{"protocol":"openai","baseUrl":"%s/v1"}`, mockVLLM.URL))
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Qwen/Qwen2.5-72B-Instruct") {
		t.Fatalf("list models failed: code=%d body=%s", rec.Code, rec.Body.String())
	}

	// 2. Create provider
	rec = doReq(http.MethodPost, "/api/ai/providers", fmt.Sprintf(`{"name":"内网 vLLM","preset":"vllm","protocol":"openai","baseUrl":"%s/v1","model":"Qwen/Qwen2.5-72B-Instruct"}`, mockVLLM.URL))
	if rec.Code != http.StatusCreated {
		t.Fatalf("create provider failed: code=%d body=%s", rec.Code, rec.Body.String())
	}

	// 3. Test connection
	rec = doReq(http.MethodPost, "/api/ai/providers/test", fmt.Sprintf(`{"protocol":"openai","baseUrl":"%s/v1","model":"Qwen/Qwen2.5-72B-Instruct"}`, mockVLLM.URL))
	if rec.Code != http.StatusOK {
		t.Fatalf("test provider failed: code=%d body=%s", rec.Code, rec.Body.String())
	}

	// 4. Streaming SQL agent chat with propose_sql_edit tool
	chatBody := `{"profile":"sql","messages":[{"role":"user","content":"查一下前10个用户"}],"context":{"connectionId":"conn-1","database":"mydb","engine":"mysql"}}`
	rec = doReq(http.MethodPost, "/api/ai/chat", chatBody)
	if rec.Code != http.StatusOK {
		t.Fatalf("chat failed: code=%d body=%s", rec.Code, rec.Body.String())
	}
	sse := rec.Body.String()
	if !strings.Contains(sse, "event: sql_draft") || !strings.Contains(sse, "SELECT * FROM users LIMIT 10;") || !strings.Contains(sse, "已为您生成查询语句。") {
		t.Fatalf("unexpected SSE stream:\n%s", sse)
	}
}
