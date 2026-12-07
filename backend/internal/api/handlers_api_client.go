package api

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"web-db-client/internal/db"
	"web-db-client/internal/ssh"
	"web-db-client/internal/store"
)

const (
	maxAPIClientBodyBytes   = 32 * 1024 * 1024 // 32 MB upload limit
	maxAPIClientRespBytes   = 20 * 1024 * 1024 // 20 MB response read cap
	defaultAPIClientTimeout = 30
	maxAPIClientTimeout     = 300
)

var apiVarPattern = regexp.MustCompile(`\{\{\s*([^{}\s]+)\s*\}\}`)

func (s *Server) addAPIClientRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/client/send", s.handleAPIClientSend)

	mux.HandleFunc("GET /api/client/collections", s.handleAPIClientListCollections)
	mux.HandleFunc("POST /api/client/collections", s.handleAPIClientSaveCollection)
	mux.HandleFunc("POST /api/client/collections/import", s.handleAPIClientImportPostman)
	mux.HandleFunc("PUT /api/client/collections/{id}", s.handleAPIClientUpdateCollection)
	mux.HandleFunc("DELETE /api/client/collections/{id}", s.handleAPIClientDeleteCollection)
	mux.HandleFunc("GET /api/client/collections/{id}/export", s.handleAPIClientExportPostman)

	mux.HandleFunc("GET /api/client/environments", s.handleAPIClientListEnvironments)
	mux.HandleFunc("POST /api/client/environments", s.handleAPIClientSaveEnvironment)
	mux.HandleFunc("PUT /api/client/environments/{id}", s.handleAPIClientUpdateEnvironment)
	mux.HandleFunc("DELETE /api/client/environments/{id}", s.handleAPIClientDeleteEnvironment)

	mux.HandleFunc("GET /api/client/history", s.handleAPIClientListHistory)
	mux.HandleFunc("DELETE /api/client/history", s.handleAPIClientClearHistory)
}

type apiClientSendPayload struct {
	Request       store.APIRequestDef `json:"request"`
	EnvironmentID string              `json:"environmentId,omitempty"`
	Variables     map[string]string   `json:"variables,omitempty"`
	SkipHistory   bool                `json:"skipHistory,omitempty"`
}

type apiClientHeader struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

type apiClientCookie struct {
	Name     string `json:"name"`
	Value    string `json:"value"`
	Domain   string `json:"domain,omitempty"`
	Path     string `json:"path,omitempty"`
	Expires  string `json:"expires,omitempty"`
	HttpOnly bool   `json:"httpOnly,omitempty"`
	Secure   bool   `json:"secure,omitempty"`
}

type apiClientSendResponse struct {
	OK          bool              `json:"ok"`
	StatusCode  int               `json:"statusCode"`
	StatusText  string            `json:"statusText"`
	DurationMs  int64             `json:"durationMs"`
	SizeBytes   int64             `json:"sizeBytes"`
	ContentType string            `json:"contentType"`
	ResolvedURL string            `json:"resolvedUrl"`
	Headers     []apiClientHeader `json:"headers"`
	Cookies     []apiClientCookie `json:"cookies"`
	Body        string            `json:"body"`
	BodyBase64  string            `json:"bodyBase64,omitempty"`
	IsBinary    bool              `json:"isBinary"`
	Truncated   bool              `json:"truncated"`
	Error       string            `json:"error,omitempty"`
}

type uploadedFormFile struct {
	FieldName string
	Filename  string
	Data      []byte
}

func (s *Server) handleAPIClientSend(w http.ResponseWriter, r *http.Request) {
	var payload apiClientSendPayload
	var uploadedFiles []uploadedFormFile

	ct := r.Header.Get("Content-Type")
	mediaType, _, _ := mime.ParseMediaType(ct)
	if mediaType == "multipart/form-data" {
		r.Body = http.MaxBytesReader(w, r.Body, maxAPIClientBodyBytes)
		if err := r.ParseMultipartForm(8 * 1024 * 1024); err != nil {
			writeError(w, http.StatusBadRequest, "bad_multipart", "解析 multipart 请求失败: "+err.Error())
			return
		}
		metaStr := r.FormValue("meta")
		if strings.TrimSpace(metaStr) == "" {
			writeError(w, http.StatusBadRequest, "missing_meta", "缺少请求元数据 meta")
			return
		}
		if err := json.Unmarshal([]byte(metaStr), &payload); err != nil {
			writeError(w, http.StatusBadRequest, "bad_meta", "解析请求元数据失败: "+err.Error())
			return
		}
		if r.MultipartForm != nil {
			for fieldName, headers := range r.MultipartForm.File {
				for _, fh := range headers {
					f, err := fh.Open()
					if err != nil {
						writeError(w, http.StatusBadRequest, "file_open_failed", "读取上传文件失败: "+err.Error())
						return
					}
					data, rErr := io.ReadAll(f)
					_ = f.Close()
					if rErr != nil {
						writeError(w, http.StatusBadRequest, "file_read_failed", "读取上传文件失败: "+rErr.Error())
						return
					}
					uploadedFiles = append(uploadedFiles, uploadedFormFile{
						FieldName: fieldName,
						Filename:  fh.Filename,
						Data:      data,
					})
				}
			}
		}
	} else {
		if !decodeJSONBody(w, r, maxAPIClientBodyBytes, &payload) {
			return
		}
	}

	reqDef := payload.Request
	method := strings.ToUpper(strings.TrimSpace(reqDef.Method))
	if method == "" {
		method = http.MethodGet
	}
	switch method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch,
		http.MethodDelete, http.MethodHead, http.MethodOptions:
	default:
		writeError(w, http.StatusBadRequest, "invalid_method", "不支持的 HTTP 方法: "+method)
		return
	}

	// Build variable map from active environment + inline overrides
	vars := make(map[string]string)
	if s.apiClient != nil && strings.TrimSpace(payload.EnvironmentID) != "" {
		if env, err := s.apiClient.GetEnvironment(payload.EnvironmentID); err == nil {
			for _, v := range env.Variables {
				if v.Enabled && strings.TrimSpace(v.Key) != "" {
					vars[strings.TrimSpace(v.Key)] = v.Value
				}
			}
		}
	}
	for k, v := range payload.Variables {
		if strings.TrimSpace(k) != "" {
			vars[strings.TrimSpace(k)] = v
		}
	}

	rawURL := strings.TrimSpace(substituteVars(reqDef.URL, vars))
	if rawURL == "" {
		writeError(w, http.StatusBadRequest, "missing_url", "请输入请求 URL")
		return
	}
	if !strings.Contains(rawURL, "://") {
		rawURL = "http://" + rawURL
	}
	parsedURL, err := url.Parse(rawURL)
	if err != nil || parsedURL.Host == "" {
		writeError(w, http.StatusBadRequest, "invalid_url", "无效的 URL: "+rawURL)
		return
	}
	if parsedURL.Scheme != "http" && parsedURL.Scheme != "https" {
		writeError(w, http.StatusBadRequest, "invalid_scheme", "仅支持 http:// 或 https:// 协议")
		return
	}

	// Merge enabled query params into URL
	query := parsedURL.Query()
	for _, p := range reqDef.Params {
		if !p.Enabled {
			continue
		}
		k := strings.TrimSpace(substituteVars(p.Key, vars))
		if k == "" {
			continue
		}
		query.Add(k, substituteVars(p.Value, vars))
	}
	// Apply API Key in query if configured
	if strings.ToLower(reqDef.Auth.Type) == "apikey" && strings.ToLower(reqDef.Auth.ApiKeyIn) == "query" {
		k := strings.TrimSpace(substituteVars(reqDef.Auth.ApiKeyName, vars))
		if k != "" {
			query.Set(k, substituteVars(reqDef.Auth.ApiKeyValue, vars))
		}
	}
	parsedURL.RawQuery = query.Encode()
	resolvedURL := parsedURL.String()

	// Build request body
	var bodyReader io.Reader
	var autoContentType string

	bodyMode := strings.ToLower(strings.TrimSpace(reqDef.Body.Mode))
	switch bodyMode {
	case "", "none":
		bodyReader = nil
	case "json":
		raw := substituteVars(reqDef.Body.Raw, vars)
		bodyReader = strings.NewReader(raw)
		autoContentType = "application/json; charset=utf-8"
	case "raw":
		raw := substituteVars(reqDef.Body.Raw, vars)
		bodyReader = strings.NewReader(raw)
		switch strings.ToLower(reqDef.Body.RawType) {
		case "json":
			autoContentType = "application/json; charset=utf-8"
		case "xml":
			autoContentType = "application/xml; charset=utf-8"
		case "html":
			autoContentType = "text/html; charset=utf-8"
		case "javascript":
			autoContentType = "application/javascript; charset=utf-8"
		default:
			autoContentType = "text/plain; charset=utf-8"
		}
	case "urlencoded":
		form := url.Values{}
		for _, item := range reqDef.Body.FormItems {
			if !item.Enabled {
				continue
			}
			k := strings.TrimSpace(substituteVars(item.Key, vars))
			if k == "" {
				continue
			}
			form.Add(k, substituteVars(item.Value, vars))
		}
		bodyReader = strings.NewReader(form.Encode())
		autoContentType = "application/x-www-form-urlencoded"
	case "formdata":
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		for _, item := range reqDef.Body.FormItems {
			if !item.Enabled {
				continue
			}
			k := strings.TrimSpace(substituteVars(item.Key, vars))
			if k == "" {
				continue
			}
			_ = mw.WriteField(k, substituteVars(item.Value, vars))
		}
		for _, uf := range uploadedFiles {
			fieldKey := strings.TrimSpace(substituteVars(uf.FieldName, vars))
			if fieldKey == "" {
				fieldKey = "file"
			}
			part, pErr := mw.CreateFormFile(fieldKey, uf.Filename)
			if pErr != nil {
				writeError(w, http.StatusInternalServerError, "multipart_build_failed", pErr.Error())
				return
			}
			if _, wErr := part.Write(uf.Data); wErr != nil {
				writeError(w, http.StatusInternalServerError, "multipart_write_failed", wErr.Error())
				return
			}
		}
		_ = mw.Close()
		bodyReader = &buf
		autoContentType = mw.FormDataContentType()
	default:
		writeError(w, http.StatusBadRequest, "invalid_body_mode", "不支持的 Body 模式: "+reqDef.Body.Mode)
		return
	}

	timeoutSec := reqDef.Settings.TimeoutSec
	if timeoutSec <= 0 {
		timeoutSec = defaultAPIClientTimeout
	}
	if timeoutSec > maxAPIClientTimeout {
		timeoutSec = maxAPIClientTimeout
	}
	ctx, cancel := context.WithTimeout(r.Context(), time.Duration(timeoutSec)*time.Second)
	defer cancel()

	outReq, err := http.NewRequestWithContext(ctx, method, resolvedURL, bodyReader)
	if err != nil {
		writeError(w, http.StatusBadRequest, "request_build_failed", "构造请求失败: "+err.Error())
		return
	}

	// Set headers
	hasContentType := false
	hasUserAgent := false
	for _, h := range reqDef.Headers {
		if !h.Enabled {
			continue
		}
		k := strings.TrimSpace(substituteVars(h.Key, vars))
		if k == "" {
			continue
		}
		v := substituteVars(h.Value, vars)
		if strings.EqualFold(k, "Host") {
			outReq.Host = v
			continue
		}
		if strings.EqualFold(k, "Content-Type") {
			hasContentType = true
		}
		if strings.EqualFold(k, "User-Agent") {
			hasUserAgent = true
		}
		outReq.Header.Add(k, v)
	}
	if autoContentType != "" && (!hasContentType || bodyMode == "formdata") {
		outReq.Header.Set("Content-Type", autoContentType)
	}
	if !hasUserAgent {
		outReq.Header.Set("User-Agent", "Zidong-Direct-API-Client/1.0")
	}

	// Apply Auth headers
	switch strings.ToLower(strings.TrimSpace(reqDef.Auth.Type)) {
	case "bearer":
		token := strings.TrimSpace(substituteVars(reqDef.Auth.Token, vars))
		if token != "" && outReq.Header.Get("Authorization") == "" {
			outReq.Header.Set("Authorization", "Bearer "+token)
		}
	case "basic":
		user := substituteVars(reqDef.Auth.Username, vars)
		pass := substituteVars(reqDef.Auth.Password, vars)
		if (user != "" || pass != "") && outReq.Header.Get("Authorization") == "" {
			cred := base64.StdEncoding.EncodeToString([]byte(user + ":" + pass))
			outReq.Header.Set("Authorization", "Basic "+cred)
		}
	case "apikey":
		if strings.ToLower(reqDef.Auth.ApiKeyIn) != "query" {
			k := strings.TrimSpace(substituteVars(reqDef.Auth.ApiKeyName, vars))
			if k != "" && outReq.Header.Get(k) == "" {
				outReq.Header.Set(k, substituteVars(reqDef.Auth.ApiKeyValue, vars))
			}
		}
	}

	// Build HTTP Transport (with optional SSH jump host dialer)
	transport := &http.Transport{
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: reqDef.Settings.InsecureTLS, //nolint:gosec
		},
		ForceAttemptHTTP2:     false,
		ResponseHeaderTimeout: time.Duration(timeoutSec) * time.Second,
	}
	var sshCloser func()
	if sshID := strings.TrimSpace(reqDef.Settings.SSHHostID); sshID != "" {
		sshCfg, sshErr := s.resolveSSHConfigForAPIClient(sshID)
		if sshErr != nil {
			s.recordAPIClientHistory(payload.SkipHistory, reqDef, resolvedURL, 0, "", 0, 0, sshErr.Error())
			writeJSON(w, http.StatusOK, apiClientSendResponse{
				OK:          false,
				ResolvedURL: resolvedURL,
				Headers:     []apiClientHeader{},
				Cookies:     []apiClientCookie{},
				Error:       "SSH 跳板机配置错误: " + sshErr.Error(),
			})
			return
		}
		sshClient, dialErr := ssh.DialClient(ctx, ssh.Spec{
			Host:                  sshCfg.Host,
			Port:                  sshCfg.Port,
			Username:              sshCfg.Username,
			AuthType:              sshCfg.AuthType,
			Password:              sshCfg.Password,
			PrivateKey:            sshCfg.PrivateKey,
			Passphrase:            sshCfg.Passphrase,
			HostKeyFingerprint:    sshCfg.HostKeyFingerprint,
			InsecureIgnoreHostKey: sshCfg.InsecureIgnoreHostKey,
		})
		if dialErr != nil {
			s.recordAPIClientHistory(payload.SkipHistory, reqDef, resolvedURL, 0, "", 0, 0, dialErr.Error())
			writeJSON(w, http.StatusOK, apiClientSendResponse{
				OK:          false,
				ResolvedURL: resolvedURL,
				Headers:     []apiClientHeader{},
				Cookies:     []apiClientCookie{},
				Error:       "连接 SSH 跳板机失败: " + dialErr.Error(),
			})
			return
		}
		sshCloser = func() { _ = sshClient.Close() }
		transport.DialContext = func(dialCtx context.Context, network, addr string) (net.Conn, error) {
			type dialResult struct {
				conn net.Conn
				err  error
			}
			ch := make(chan dialResult, 1)
			go func() {
				c, e := sshClient.Dial(network, addr)
				ch <- dialResult{c, e}
			}()
			select {
			case <-dialCtx.Done():
				return nil, dialCtx.Err()
			case res := <-ch:
				return res.conn, res.err
			}
		}
	}
	defer func() {
		transport.CloseIdleConnections()
		if sshCloser != nil {
			sshCloser()
		}
	}()

	client := &http.Client{
		Transport: transport,
		Timeout:   time.Duration(timeoutSec) * time.Second,
	}
	if !reqDef.Settings.FollowRedirects {
		client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		}
	}

	start := time.Now()
	resp, doErr := client.Do(outReq)
	durationMs := time.Since(start).Milliseconds()
	if doErr != nil {
		s.recordAPIClientHistory(payload.SkipHistory, reqDef, resolvedURL, 0, "", durationMs, 0, doErr.Error())
		writeJSON(w, http.StatusOK, apiClientSendResponse{
			OK:          false,
			DurationMs:  durationMs,
			ResolvedURL: resolvedURL,
			Headers:     []apiClientHeader{},
			Cookies:     []apiClientCookie{},
			Error:       doErr.Error(),
		})
		return
	}
	defer resp.Body.Close()

	limited := io.LimitReader(resp.Body, maxAPIClientRespBytes+1)
	rawBytes, readErr := io.ReadAll(limited)
	durationMs = time.Since(start).Milliseconds()
	if readErr != nil {
		s.recordAPIClientHistory(payload.SkipHistory, reqDef, resolvedURL, resp.StatusCode, resp.Status, durationMs, int64(len(rawBytes)), readErr.Error())
		writeJSON(w, http.StatusOK, apiClientSendResponse{
			OK:          false,
			StatusCode:  resp.StatusCode,
			StatusText:  resp.Status,
			DurationMs:  durationMs,
			SizeBytes:   int64(len(rawBytes)),
			ResolvedURL: resolvedURL,
			Headers:     flattenHeaders(resp.Header),
			Cookies:     extractCookies(resp),
			Error:       "读取响应体失败: " + readErr.Error(),
		})
		return
	}

	truncated := false
	if int64(len(rawBytes)) > maxAPIClientRespBytes {
		rawBytes = rawBytes[:maxAPIClientRespBytes]
		truncated = true
	}

	respCT := resp.Header.Get("Content-Type")
	isBinary := detectBinaryResponse(respCT, rawBytes)
	outResp := apiClientSendResponse{
		OK:          true,
		StatusCode:  resp.StatusCode,
		StatusText:  resp.Status,
		DurationMs:  durationMs,
		SizeBytes:   int64(len(rawBytes)),
		ContentType: respCT,
		ResolvedURL: resolvedURL,
		Headers:     flattenHeaders(resp.Header),
		Cookies:     extractCookies(resp),
		IsBinary:    isBinary,
		Truncated:   truncated,
	}
	if isBinary {
		outResp.BodyBase64 = base64.StdEncoding.EncodeToString(rawBytes)
	} else {
		outResp.Body = string(rawBytes)
	}

	s.recordAPIClientHistory(payload.SkipHistory, reqDef, resolvedURL, resp.StatusCode, resp.Status, durationMs, int64(len(rawBytes)), "")
	writeJSON(w, http.StatusOK, outResp)
}

func (s *Server) resolveSSHConfigForAPIClient(sshID string) (db.SSHConfig, error) {
	if strings.HasPrefix(sshID, "conn:") {
		connID := strings.TrimPrefix(sshID, "conn:")
		if s.store == nil {
			return db.SSHConfig{}, errors.New("连接存储不可用")
		}
		conn, err := s.store.Get(connID)
		if err != nil {
			return db.SSHConfig{}, fmt.Errorf("找不到数据库连接 %s", connID)
		}
		if !conn.SSH.Enabled {
			return db.SSHConfig{}, errors.New("该数据库连接未启用 SSH 隧道")
		}
		return conn.SSH, nil
	}
	if s.sshHosts == nil {
		return db.SSHConfig{}, errors.New("SSH 主机存储不可用（请先在 SSH 终端面板添加主机，或选择已启用 SSH 的数据库连接）")
	}
	return s.sshHosts.Get(sshID)
}

func (s *Server) recordAPIClientHistory(skip bool, req store.APIRequestDef, resolvedURL string, statusCode int, statusText string, durationMs, sizeBytes int64, errMsg string) {
	if skip || s.apiClient == nil {
		return
	}
	_ = s.apiClient.AppendHistory(store.APIHistoryItem{
		Timestamp:  time.Now(),
		Method:     strings.ToUpper(req.Method),
		URL:        resolvedURL,
		StatusCode: statusCode,
		StatusText: statusText,
		DurationMs: durationMs,
		SizeBytes:  sizeBytes,
		Error:      errMsg,
		Request:    req,
	})
}

func substituteVars(input string, vars map[string]string) string {
	if len(vars) == 0 || !strings.Contains(input, "{{") {
		return input
	}
	return apiVarPattern.ReplaceAllStringFunc(input, func(match string) string {
		sub := apiVarPattern.FindStringSubmatch(match)
		if len(sub) != 2 {
			return match
		}
		if val, ok := vars[sub[1]]; ok {
			return val
		}
		return match
	})
}

func flattenHeaders(h http.Header) []apiClientHeader {
	out := make([]apiClientHeader, 0, len(h))
	for k, vals := range h {
		for _, v := range vals {
			out = append(out, apiClientHeader{Key: k, Value: v})
		}
	}
	return out
}

func extractCookies(resp *http.Response) []apiClientCookie {
	cookies := resp.Cookies()
	out := make([]apiClientCookie, 0, len(cookies))
	for _, c := range cookies {
		exp := ""
		if !c.Expires.IsZero() {
			exp = c.Expires.Format(time.RFC3339)
		}
		out = append(out, apiClientCookie{
			Name:     c.Name,
			Value:    c.Value,
			Domain:   c.Domain,
			Path:     c.Path,
			Expires:  exp,
			HttpOnly: c.HttpOnly,
			Secure:   c.Secure,
		})
	}
	return out
}

func detectBinaryResponse(contentType string, data []byte) bool {
	ct := strings.ToLower(contentType)
	if strings.HasPrefix(ct, "image/") ||
		strings.HasPrefix(ct, "audio/") ||
		strings.HasPrefix(ct, "video/") ||
		strings.Contains(ct, "application/octet-stream") ||
		strings.Contains(ct, "application/pdf") ||
		strings.Contains(ct, "application/zip") ||
		strings.Contains(ct, "application/gzip") ||
		strings.Contains(ct, "font/") {
		return true
	}
	if strings.HasPrefix(ct, "text/") ||
		strings.Contains(ct, "json") ||
		strings.Contains(ct, "xml") ||
		strings.Contains(ct, "javascript") ||
		strings.Contains(ct, "event-stream") ||
		strings.Contains(ct, "x-www-form-urlencoded") {
		return false
	}
	if len(data) == 0 {
		return false
	}
	sample := data
	if len(sample) > 8192 {
		sample = sample[:8192]
	}
	if bytes.IndexByte(sample, 0) >= 0 {
		return true
	}
	return !utf8.Valid(sample)
}

// --- Collections CRUD ---

func (s *Server) requireAPIClientStore(w http.ResponseWriter) bool {
	if s.apiClient == nil {
		writeError(w, http.StatusServiceUnavailable, "api_client_unavailable", "API Client 存储未初始化")
		return false
	}
	return true
}

func (s *Server) handleAPIClientListCollections(w http.ResponseWriter, _ *http.Request) {
	if !s.requireAPIClientStore(w) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"collections": s.apiClient.ListCollections()})
}

func (s *Server) handleAPIClientSaveCollection(w http.ResponseWriter, r *http.Request) {
	if !s.requireAPIClientStore(w) {
		return
	}
	var col store.APICollection
	if !decodeJSONBody(w, r, 10*1024*1024, &col) {
		return
	}
	saved, err := s.apiClient.SaveCollection(col)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "save_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"collection": saved})
}

func (s *Server) handleAPIClientUpdateCollection(w http.ResponseWriter, r *http.Request) {
	if !s.requireAPIClientStore(w) {
		return
	}
	id := routeConnectionID(r)
	var col store.APICollection
	if !decodeJSONBody(w, r, 10*1024*1024, &col) {
		return
	}
	col.ID = id
	saved, err := s.apiClient.SaveCollection(col)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "save_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"collection": saved})
}

func (s *Server) handleAPIClientDeleteCollection(w http.ResponseWriter, r *http.Request) {
	if !s.requireAPIClientStore(w) {
		return
	}
	id := routeConnectionID(r)
	if err := s.apiClient.DeleteCollection(id); err != nil {
		if errors.Is(err, store.ErrAPICollectionNotFound) {
			writeError(w, http.StatusNotFound, "not_found", "集合不存在")
			return
		}
		writeError(w, http.StatusInternalServerError, "delete_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- Environments CRUD ---

func (s *Server) handleAPIClientListEnvironments(w http.ResponseWriter, _ *http.Request) {
	if !s.requireAPIClientStore(w) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"environments": s.apiClient.ListEnvironments()})
}

func (s *Server) handleAPIClientSaveEnvironment(w http.ResponseWriter, r *http.Request) {
	if !s.requireAPIClientStore(w) {
		return
	}
	var env store.APIEnvironment
	if !decodeJSONBody(w, r, 2*1024*1024, &env) {
		return
	}
	saved, err := s.apiClient.SaveEnvironment(env)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "save_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"environment": saved})
}

func (s *Server) handleAPIClientUpdateEnvironment(w http.ResponseWriter, r *http.Request) {
	if !s.requireAPIClientStore(w) {
		return
	}
	id := routeConnectionID(r)
	var env store.APIEnvironment
	if !decodeJSONBody(w, r, 2*1024*1024, &env) {
		return
	}
	env.ID = id
	saved, err := s.apiClient.SaveEnvironment(env)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "save_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"environment": saved})
}

func (s *Server) handleAPIClientDeleteEnvironment(w http.ResponseWriter, r *http.Request) {
	if !s.requireAPIClientStore(w) {
		return
	}
	id := routeConnectionID(r)
	if err := s.apiClient.DeleteEnvironment(id); err != nil {
		if errors.Is(err, store.ErrAPIEnvironmentNotFound) {
			writeError(w, http.StatusNotFound, "not_found", "环境不存在")
			return
		}
		writeError(w, http.StatusInternalServerError, "delete_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- History ---

func (s *Server) handleAPIClientListHistory(w http.ResponseWriter, _ *http.Request) {
	if !s.requireAPIClientStore(w) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"history": s.apiClient.ListHistory()})
}

func (s *Server) handleAPIClientClearHistory(w http.ResponseWriter, _ *http.Request) {
	if !s.requireAPIClientStore(w) {
		return
	}
	if err := s.apiClient.ClearHistory(); err != nil {
		writeError(w, http.StatusInternalServerError, "clear_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- Postman Collection v2.1 Import & Export ---

type postmanCollectionV21 struct {
	Info postmanInfo   `json:"info"`
	Item []postmanItem `json:"item"`
}

type postmanInfo struct {
	PostmanID   string `json:"_postman_id,omitempty"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
	Schema      string `json:"schema"`
}

type postmanItem struct {
	Name    string          `json:"name"`
	Item    []postmanItem   `json:"item,omitempty"`
	Request *postmanRequest `json:"request,omitempty"`
}

type postmanRequest struct {
	Method string           `json:"method"`
	Header []postmanKV      `json:"header,omitempty"`
	URL    json.RawMessage  `json:"url"`
	Body   *postmanBody     `json:"body,omitempty"`
	Auth   *postmanAuth     `json:"auth,omitempty"`
}

type postmanKV struct {
	Key         string `json:"key"`
	Value       string `json:"value"`
	Type        string `json:"type,omitempty"`
	Description string `json:"description,omitempty"`
	Disabled    bool   `json:"disabled,omitempty"`
}

type postmanURLObj struct {
	Raw   string      `json:"raw"`
	Query []postmanKV `json:"query,omitempty"`
}

type postmanBody struct {
	Mode       string                 `json:"mode"`
	Raw        string                 `json:"raw,omitempty"`
	Urlencoded []postmanKV            `json:"urlencoded,omitempty"`
	Formdata   []postmanKV            `json:"formdata,omitempty"`
	Options    map[string]interface{} `json:"options,omitempty"`
}

type postmanAuth struct {
	Type   string      `json:"type"`
	Bearer []postmanKV `json:"bearer,omitempty"`
	Basic  []postmanKV `json:"basic,omitempty"`
	Apikey []postmanKV `json:"apikey,omitempty"`
}

func (s *Server) handleAPIClientImportPostman(w http.ResponseWriter, r *http.Request) {
	if !s.requireAPIClientStore(w) {
		return
	}
	var pm postmanCollectionV21
	if !decodeJSONBody(w, r, 10*1024*1024, &pm) {
		return
	}
	if strings.TrimSpace(pm.Info.Name) == "" && len(pm.Item) == 0 {
		writeError(w, http.StatusBadRequest, "invalid_postman", "无效的 Postman Collection v2.1 JSON 格式")
		return
	}
	col := convertPostmanToCollection(pm)
	saved, err := s.apiClient.SaveCollection(col)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "import_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"collection": saved})
}

func (s *Server) handleAPIClientExportPostman(w http.ResponseWriter, r *http.Request) {
	if !s.requireAPIClientStore(w) {
		return
	}
	id := routeConnectionID(r)
	col, err := s.apiClient.GetCollection(id)
	if err != nil {
		writeError(w, http.StatusNotFound, "not_found", "集合不存在")
		return
	}
	pm := convertCollectionToPostman(col)
	safeName := strings.ReplaceAll(col.Name, "\"", "")
	if safeName == "" {
		safeName = "collection"
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s.postman_collection.json"`, safeName))
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(pm)
}

func convertPostmanToCollection(pm postmanCollectionV21) store.APICollection {
	name := strings.TrimSpace(pm.Info.Name)
	if name == "" {
		name = "导入的 Postman 集合"
	}
	folders, reqs := convertPostmanItems(pm.Item)
	return store.APICollection{
		Name:        name,
		Description: pm.Info.Description,
		Folders:     folders,
		Requests:    reqs,
	}
}

func convertPostmanItems(items []postmanItem) ([]store.APIFolder, []store.APIRequestDef) {
	var folders []store.APIFolder
	var reqs []store.APIRequestDef
	for _, it := range items {
		if it.Request != nil {
			reqs = append(reqs, convertPostmanRequest(it.Name, it.Request))
		} else {
			subFolders, subReqs := convertPostmanItems(it.Item)
			folders = append(folders, store.APIFolder{
				Name:     it.Name,
				Folders:  subFolders,
				Requests: subReqs,
			})
		}
	}
	return folders, reqs
}

func convertPostmanRequest(name string, pr *postmanRequest) store.APIRequestDef {
	req := store.APIRequestDef{
		Name:   name,
		Method: strings.ToUpper(strings.TrimSpace(pr.Method)),
		Auth:   store.APIAuthConfig{Type: "none"},
		Body:   store.APIBodyConfig{Mode: "none"},
		Settings: store.APIRequestSettings{
			TimeoutSec:      defaultAPIClientTimeout,
			FollowRedirects: true,
		},
	}
	if req.Method == "" {
		req.Method = http.MethodGet
	}

	// Parse URL (string or object)
	var urlStr string
	if err := json.Unmarshal(pr.URL, &urlStr); err == nil {
		req.URL = urlStr
	} else {
		var uObj postmanURLObj
		if err := json.Unmarshal(pr.URL, &uObj); err == nil {
			req.URL = stripQueryFromRawURL(uObj.Raw, len(uObj.Query) > 0)
			for _, q := range uObj.Query {
				req.Params = append(req.Params, store.APIKeyValue{
					Key:         q.Key,
					Value:       q.Value,
					Description: q.Description,
					Enabled:     !q.Disabled,
				})
			}
		}
	}

	for _, h := range pr.Header {
		req.Headers = append(req.Headers, store.APIKeyValue{
			Key:         h.Key,
			Value:       h.Value,
			Description: h.Description,
			Enabled:     !h.Disabled,
		})
	}

	if pr.Auth != nil {
		switch strings.ToLower(pr.Auth.Type) {
		case "bearer":
			req.Auth.Type = "bearer"
			for _, kv := range pr.Auth.Bearer {
				if kv.Key == "token" {
					req.Auth.Token = kv.Value
				}
			}
		case "basic":
			req.Auth.Type = "basic"
			for _, kv := range pr.Auth.Basic {
				if kv.Key == "username" {
					req.Auth.Username = kv.Value
				} else if kv.Key == "password" {
					req.Auth.Password = kv.Value
				}
			}
		case "apikey":
			req.Auth.Type = "apikey"
			req.Auth.ApiKeyIn = "header"
			for _, kv := range pr.Auth.Apikey {
				switch kv.Key {
				case "key":
					req.Auth.ApiKeyName = kv.Value
				case "value":
					req.Auth.ApiKeyValue = kv.Value
				case "in":
					if kv.Value == "query" {
						req.Auth.ApiKeyIn = "query"
					}
				}
			}
		}
	}

	if pr.Body != nil {
		switch strings.ToLower(pr.Body.Mode) {
		case "raw":
			lang := ""
			if rawOpt, ok := pr.Body.Options["raw"].(map[string]interface{}); ok {
				if l, ok := rawOpt["language"].(string); ok {
					lang = strings.ToLower(l)
				}
			}
			if lang == "json" {
				req.Body.Mode = "json"
				req.Body.RawType = "json"
			} else {
				req.Body.Mode = "raw"
				req.Body.RawType = lang
				if req.Body.RawType == "" {
					req.Body.RawType = "text"
				}
			}
			req.Body.Raw = pr.Body.Raw
		case "urlencoded":
			req.Body.Mode = "urlencoded"
			for _, kv := range pr.Body.Urlencoded {
				req.Body.FormItems = append(req.Body.FormItems, store.APIKeyValue{
					Key:         kv.Key,
					Value:       kv.Value,
					Description: kv.Description,
					Enabled:     !kv.Disabled,
				})
			}
		case "formdata":
			req.Body.Mode = "formdata"
			for _, kv := range pr.Body.Formdata {
				if kv.Type == "file" {
					continue
				}
				req.Body.FormItems = append(req.Body.FormItems, store.APIKeyValue{
					Key:         kv.Key,
					Value:       kv.Value,
					Description: kv.Description,
					Enabled:     !kv.Disabled,
				})
			}
		}
	}

	return req
}

func stripQueryFromRawURL(raw string, hasQueryItems bool) string {
	if !hasQueryItems {
		return raw
	}
	if idx := strings.IndexByte(raw, '?'); idx >= 0 {
		return raw[:idx]
	}
	return raw
}

func convertCollectionToPostman(col store.APICollection) postmanCollectionV21 {
	return postmanCollectionV21{
		Info: postmanInfo{
			PostmanID:   col.ID,
			Name:        col.Name,
			Description: col.Description,
			Schema:      "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
		},
		Item: convertFoldersAndReqsToPostman(col.Folders, col.Requests),
	}
}

func convertFoldersAndReqsToPostman(folders []store.APIFolder, reqs []store.APIRequestDef) []postmanItem {
	items := make([]postmanItem, 0, len(folders)+len(reqs))
	for _, f := range folders {
		items = append(items, postmanItem{
			Name: f.Name,
			Item: convertFoldersAndReqsToPostman(f.Folders, f.Requests),
		})
	}
	for _, r := range reqs {
		items = append(items, postmanItem{
			Name:    r.Name,
			Request: convertReqToPostman(r),
		})
	}
	return items
}

func convertReqToPostman(r store.APIRequestDef) *postmanRequest {
	uObj := postmanURLObj{Raw: r.URL}
	for _, p := range r.Params {
		uObj.Query = append(uObj.Query, postmanKV{
			Key:         p.Key,
			Value:       p.Value,
			Description: p.Description,
			Disabled:    !p.Enabled,
		})
	}
	urlBytes, _ := json.Marshal(uObj)

	pr := &postmanRequest{
		Method: r.Method,
		URL:    urlBytes,
	}
	for _, h := range r.Headers {
		pr.Header = append(pr.Header, postmanKV{
			Key:         h.Key,
			Value:       h.Value,
			Description: h.Description,
			Disabled:    !h.Enabled,
		})
	}
	switch strings.ToLower(r.Auth.Type) {
	case "bearer":
		pr.Auth = &postmanAuth{
			Type:   "bearer",
			Bearer: []postmanKV{{Key: "token", Value: r.Auth.Token, Type: "string"}},
		}
	case "basic":
		pr.Auth = &postmanAuth{
			Type: "basic",
			Basic: []postmanKV{
				{Key: "username", Value: r.Auth.Username, Type: "string"},
				{Key: "password", Value: r.Auth.Password, Type: "string"},
			},
		}
	case "apikey":
		inWhere := r.Auth.ApiKeyIn
		if inWhere == "" {
			inWhere = "header"
		}
		pr.Auth = &postmanAuth{
			Type: "apikey",
			Apikey: []postmanKV{
				{Key: "key", Value: r.Auth.ApiKeyName, Type: "string"},
				{Key: "value", Value: r.Auth.ApiKeyValue, Type: "string"},
				{Key: "in", Value: inWhere, Type: "string"},
			},
		}
	}
	switch strings.ToLower(r.Body.Mode) {
	case "json":
		pr.Body = &postmanBody{
			Mode:    "raw",
			Raw:     r.Body.Raw,
			Options: map[string]interface{}{"raw": map[string]string{"language": "json"}},
		}
	case "raw":
		lang := r.Body.RawType
		if lang == "" {
			lang = "text"
		}
		pr.Body = &postmanBody{
			Mode:    "raw",
			Raw:     r.Body.Raw,
			Options: map[string]interface{}{"raw": map[string]string{"language": lang}},
		}
	case "urlencoded":
		var items []postmanKV
		for _, kv := range r.Body.FormItems {
			items = append(items, postmanKV{Key: kv.Key, Value: kv.Value, Description: kv.Description, Disabled: !kv.Enabled})
		}
		pr.Body = &postmanBody{Mode: "urlencoded", Urlencoded: items}
	case "formdata":
		var items []postmanKV
		for _, kv := range r.Body.FormItems {
			items = append(items, postmanKV{Key: kv.Key, Value: kv.Value, Type: "text", Description: kv.Description, Disabled: !kv.Enabled})
		}
		pr.Body = &postmanBody{Mode: "formdata", Formdata: items}
	}
	return pr
}

// Keep strconv used if needed in future helpers
var _ = strconv.Itoa
