package api

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"web-db-client/internal/config"
	"web-db-client/internal/crypto"
	"web-db-client/internal/db"
	"web-db-client/internal/store"
)

func newTestAPIClientServer(t *testing.T) http.Handler {
	t.Helper()
	dir := t.TempDir()
	cipher, err := crypto.NewCipher("test-secret-key-32-chars-minimum!!", filepath.Join(dir, ".master.key"))
	if err != nil {
		t.Fatalf("NewCipher: %v", err)
	}
	connStore, err := store.NewConnectionStore(dir, cipher)
	if err != nil {
		t.Fatalf("NewConnectionStore: %v", err)
	}
	apiStore, err := store.NewAPIClientStore(dir, cipher)
	if err != nil {
		t.Fatalf("NewAPIClientStore: %v", err)
	}
	pools := db.NewPoolManager(func(p string) (string, error) { return p, nil })
	t.Cleanup(func() { pools.CloseAll() })
	cfg := config.Config{AuthEnabled: false, MetaDir: dir, SQLiteDir: dir}
	return NewServer(cfg, connStore, pools, cipher, "", nil).
		SetAPIClientStore(apiStore).
		Handler()
}

func TestAPIClientSendAndHistory(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/echo":
			bodyBytes, _ := io.ReadAll(r.Body)
			http.SetCookie(w, &http.Cookie{Name: "sid", Value: "xyz123", Path: "/"})
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("X-Upstream", "ok")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"method": r.Method,
				"query":  r.URL.Query().Get("q"),
				"auth":   r.Header.Get("Authorization"),
				"custom": r.Header.Get("X-Env-Header"),
				"body":   string(bodyBytes),
			})
		case "/upload":
			if err := r.ParseMultipartForm(4 << 20); err != nil {
				http.Error(w, err.Error(), 400)
				return
			}
			f, fh, err := r.FormFile("attachment")
			if err != nil {
				http.Error(w, err.Error(), 400)
				return
			}
			defer f.Close()
			data, _ := io.ReadAll(f)
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"note":     r.FormValue("note"),
				"filename": fh.Filename,
				"content":  string(data),
			})
		case "/pixel.png":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write([]byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a})
		default:
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()

	h := newTestAPIClientServer(t)

	// 1. Create an environment with variables
	envBody := `{"name":"Local","variables":[{"key":"baseUrl","value":"` + upstream.URL + `","enabled":true},{"key":"tok","value":"secret-tok","enabled":true},{"key":"hdr","value":"hello-env","enabled":true}]}`
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/client/environments", strings.NewReader(envBody)))
	if rec.Code != http.StatusOK {
		t.Fatalf("save env status=%d body=%s", rec.Code, rec.Body.String())
	}
	var envResp struct {
		Environment store.APIEnvironment `json:"environment"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &envResp)

	// 2. Send JSON request with {{vars}}, query params, headers, Bearer auth
	sendPayload := apiClientSendPayload{
		EnvironmentID: envResp.Environment.ID,
		Request: store.APIRequestDef{
			Name:   "Echo Test",
			Method: "POST",
			URL:    "{{baseUrl}}/echo",
			Params: []store.APIKeyValue{{Key: "q", Value: "search-1", Enabled: true}},
			Headers: []store.APIKeyValue{
				{Key: "X-Env-Header", Value: "{{hdr}}", Enabled: true},
				{Key: "X-Disabled", Value: "no", Enabled: false},
			},
			Auth: store.APIAuthConfig{Type: "bearer", Token: "{{tok}}"},
			Body: store.APIBodyConfig{Mode: "json", Raw: `{"msg":"hi {{hdr}}"}`},
		},
	}
	pb, _ := json.Marshal(sendPayload)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/client/send", bytes.NewReader(pb)))
	if rec.Code != http.StatusOK {
		t.Fatalf("send status=%d body=%s", rec.Code, rec.Body.String())
	}
	var sendResp apiClientSendResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &sendResp); err != nil {
		t.Fatalf("unmarshal sendResp: %v", err)
	}
	if !sendResp.OK || sendResp.StatusCode != 200 {
		t.Fatalf("unexpected sendResp: %+v", sendResp)
	}
	if len(sendResp.Cookies) != 1 || sendResp.Cookies[0].Name != "sid" || sendResp.Cookies[0].Value != "xyz123" {
		t.Fatalf("expected cookie sid=xyz123, got %+v", sendResp.Cookies)
	}
	var echoed map[string]string
	_ = json.Unmarshal([]byte(sendResp.Body), &echoed)
	if echoed["auth"] != "Bearer secret-tok" || echoed["query"] != "search-1" || echoed["custom"] != "hello-env" || echoed["body"] != `{"msg":"hi hello-env"}` {
		t.Fatalf("unexpected echoed payload: %+v", echoed)
	}

	// 3. Send multipart formdata file upload
	var mbuf bytes.Buffer
	mw := multipart.NewWriter(&mbuf)
	metaJSON, _ := json.Marshal(apiClientSendPayload{
		EnvironmentID: envResp.Environment.ID,
		Request: store.APIRequestDef{
			Method: "POST",
			URL:    "{{baseUrl}}/upload",
			Body: store.APIBodyConfig{
				Mode:      "formdata",
				FormItems: []store.APIKeyValue{{Key: "note", Value: "from-{{hdr}}", Enabled: true}},
			},
		},
	})
	_ = mw.WriteField("meta", string(metaJSON))
	fw, _ := mw.CreateFormFile("attachment", "demo.txt")
	_, _ = fw.Write([]byte("file-body-123"))
	_ = mw.Close()

	upReq := httptest.NewRequest(http.MethodPost, "/api/client/send", &mbuf)
	upReq.Header.Set("Content-Type", mw.FormDataContentType())
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, upReq)
	if rec.Code != http.StatusOK {
		t.Fatalf("upload status=%d body=%s", rec.Code, rec.Body.String())
	}
	var upResp apiClientSendResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &upResp)
	if !upResp.OK || !strings.Contains(upResp.Body, "file-body-123") || !strings.Contains(upResp.Body, "from-hello-env") {
		t.Fatalf("unexpected upload resp: %+v", upResp)
	}

	// 4. Send binary image request
	binPayload, _ := json.Marshal(apiClientSendPayload{
		Request: store.APIRequestDef{Method: "GET", URL: upstream.URL + "/pixel.png"},
	})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/client/send", bytes.NewReader(binPayload)))
	var binResp apiClientSendResponse
	_ = json.Unmarshal(rec.Body.Bytes(), &binResp)
	if !binResp.OK || !binResp.IsBinary {
		t.Fatalf("expected binary response, got %+v", binResp)
	}
	decoded, err := base64.StdEncoding.DecodeString(binResp.BodyBase64)
	if err != nil || len(decoded) != 8 || decoded[1] != 'P' {
		t.Fatalf("unexpected binary base64: %v %x", err, decoded)
	}

	// 5. Verify history recorded 3 entries
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/client/history", nil))
	var histResp struct {
		History []store.APIHistoryItem `json:"history"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &histResp)
	if len(histResp.History) != 3 {
		t.Fatalf("expected 3 history items, got %d", len(histResp.History))
	}
}

func TestAPIClientPostmanImportExportRoundTrip(t *testing.T) {
	h := newTestAPIClientServer(t)

	pmJSON := `{
	  "info": {
	    "name": "Demo API",
	    "description": "Imported from Postman",
	    "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
	  },
	  "item": [
	    {
	      "name": "Auth Folder",
	      "item": [
	        {
	          "name": "Login",
	          "request": {
	            "method": "POST",
	            "header": [{"key": "X-Client", "value": "web"}],
	            "url": {"raw": "{{host}}/login?lang=zh", "query": [{"key": "lang", "value": "zh"}]},
	            "body": {"mode": "raw", "raw": "{\"user\":\"admin\"}", "options": {"raw": {"language": "json"}}},
	            "auth": {"type": "bearer", "bearer": [{"key": "token", "value": "abc"}]}
	          }
	        }
	      ]
	    }
	  ]
	}`

	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/client/collections/import", strings.NewReader(pmJSON)))
	if rec.Code != http.StatusOK {
		t.Fatalf("import status=%d body=%s", rec.Code, rec.Body.String())
	}
	var impResp struct {
		Collection store.APICollection `json:"collection"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &impResp)
	col := impResp.Collection
	if col.Name != "Demo API" || len(col.Folders) != 1 || len(col.Folders[0].Requests) != 1 {
		t.Fatalf("unexpected imported collection: %+v", col)
	}
	login := col.Folders[0].Requests[0]
	if login.Method != "POST" || login.URL != "{{host}}/login" || login.Auth.Token != "abc" || login.Body.Mode != "json" {
		t.Fatalf("unexpected imported request: %+v", login)
	}

	// Export back to Postman v2.1 JSON
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/client/collections/"+col.ID+"/export", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("export status=%d body=%s", rec.Code, rec.Body.String())
	}
	var exported postmanCollectionV21
	if err := json.Unmarshal(rec.Body.Bytes(), &exported); err != nil {
		t.Fatalf("unmarshal exported: %v", err)
	}
	if exported.Info.Name != "Demo API" || len(exported.Item) != 1 || len(exported.Item[0].Item) != 1 {
		t.Fatalf("unexpected exported collection: %+v", exported)
	}
}
