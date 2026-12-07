package db

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"
)

// SearchCapabilities describes Elasticsearch / OpenSearch engine capabilities.
func SearchCapabilities(engine EngineType) EngineCapabilities {
	return EngineCapabilities{
		Engine:              engine,
		DefaultPort:         9200,
		SupportsSchemas:     false,
		SupportsSSH:         true,
		SupportsAlterColumn: false,
		SupportsForeignKeys: false,
		DataTypes: []string{
			"text", "keyword", "long", "integer", "double", "float",
			"boolean", "date", "object", "nested", "dense_vector", "knn_vector",
		},
	}
}

// SearchHTTPClient communicates with Elasticsearch (7.x/8.x/9.x) and OpenSearch (1.x/2.x/3.x) via HTTP REST API.
type SearchHTTPClient struct {
	engine     EngineType
	baseURL    string
	authHeader string
	httpClient *http.Client
}

func NewSearchHTTPClient(cfg ConnectionConfig, targetHost string, targetPort int) *SearchHTTPClient {
	if targetPort <= 0 {
		targetPort = 9200
	}
	baseURL := buildHTTPBaseURL(cfg, targetHost, targetPort, 9200)

	authHeader := ""
	user := strings.TrimSpace(cfg.Username)
	pass := cfg.Password
	if strings.EqualFold(user, "apikey") || strings.EqualFold(user, "_apikey") {
		authHeader = "ApiKey " + pass
	} else if user != "" || pass != "" {
		if user == "" && (strings.HasPrefix(pass, "ApiKey ") || strings.HasPrefix(pass, "Bearer ")) {
			authHeader = pass
		} else {
			authHeader = "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+pass))
		}
	}

	skipVerify := cfg.TrustServerCer || strings.EqualFold(cfg.SSLMode, "require")
	transport := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   10 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		MaxIdleConns:    10,
		IdleConnTimeout: 90 * time.Second,
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: skipVerify, //nolint:gosec
		},
	}

	return &SearchHTTPClient{
		engine:     cfg.Engine,
		baseURL:    strings.TrimRight(baseURL, "/"),
		authHeader: authHeader,
		httpClient: &http.Client{Transport: transport},
	}
}

func buildHTTPBaseURL(cfg ConnectionConfig, targetHost string, targetPort, defaultPort int) string {
	rawHost := strings.TrimSpace(targetHost)
	if strings.HasPrefix(rawHost, "http://") || strings.HasPrefix(rawHost, "https://") {
		if u, err := url.Parse(rawHost); err == nil {
			if cfg.SSH.Enabled {
				u.Host = net.JoinHostPort(targetHost, strconv.Itoa(targetPort))
			} else if u.Port() == "" && targetPort > 0 {
				u.Host = net.JoinHostPort(u.Hostname(), strconv.Itoa(targetPort))
			}
			return strings.TrimRight(u.String(), "/")
		}
	}

	scheme := "http"
	ssl := strings.ToLower(strings.TrimSpace(cfg.SSLMode))
	if ssl == "require" || ssl == "verify-full" || ssl == "true" || strings.HasPrefix(strings.TrimSpace(cfg.Host), "https://") {
		scheme = "https"
	}
	if targetPort <= 0 {
		if scheme == "https" && defaultPort == 80 {
			targetPort = 443
		} else {
			targetPort = defaultPort
		}
	}
	return fmt.Sprintf("%s://%s", scheme, net.JoinHostPort(rawHost, strconv.Itoa(targetPort)))
}

func (c *SearchHTTPClient) Close() {
	if c != nil && c.httpClient != nil {
		c.httpClient.CloseIdleConnections()
	}
}

func (c *SearchHTTPClient) doJSON(ctx context.Context, method, path string, body []byte) ([]byte, error) {
	var bodyReader io.Reader
	if len(body) > 0 {
		bodyReader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, bodyReader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	if len(body) > 0 {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.authHeader != "" {
		req.Header.Set("Authorization", c.authHeader)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return nil, fmt.Errorf("connect %s (%s): %w", c.engine, path, err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 32*1024*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return nil, fmt.Errorf("%s 认证失败 (HTTP %d): 请检查用户名/密码或 API Key", c.engine, resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := extractESErrorMessage(raw)
		if msg == "" {
			msg = strings.TrimSpace(string(raw))
			if len(msg) > 400 {
				msg = msg[:400] + "..."
			}
		}
		return nil, fmt.Errorf("%s HTTP %d: %s", c.engine, resp.StatusCode, msg)
	}
	return raw, nil
}

func extractESErrorMessage(raw []byte) string {
	var m map[string]any
	if json.Unmarshal(raw, &m) != nil {
		return ""
	}
	if eObj, ok := m["error"].(map[string]any); ok {
		if reason, ok := eObj["reason"].(string); ok && reason != "" {
			return reason
		}
		if root, ok := eObj["root_cause"].([]any); ok && len(root) > 0 {
			if rc, ok := root[0].(map[string]any); ok {
				if reason, ok := rc["reason"].(string); ok {
					return reason
				}
			}
		}
	}
	if s, ok := m["error"].(string); ok {
		return s
	}
	return ""
}

func (c *SearchHTTPClient) Ping(ctx context.Context) error {
	_, err := c.doJSON(ctx, http.MethodGet, "/", nil)
	return err
}

func (c *SearchHTTPClient) ListDatabases(ctx context.Context) ([]string, error) {
	raw, err := c.doJSON(ctx, http.MethodGet, "/", nil)
	if err != nil {
		return nil, err
	}
	var root map[string]any
	if json.Unmarshal(raw, &root) == nil {
		if name, ok := root["cluster_name"].(string); ok && strings.TrimSpace(name) != "" {
			return []string{name}, nil
		}
	}
	return []string{"indices"}, nil
}

func (c *SearchHTTPClient) ListIndices(ctx context.Context) ([]DatabaseObject, error) {
	raw, err := c.doJSON(ctx, http.MethodGet, "/_cat/indices?format=json&h=index,health,status,docs.count,store.size", nil)
	if err != nil {
		// Fallback to _aliases if _cat is restricted
		aliasRaw, aliasErr := c.doJSON(ctx, http.MethodGet, "/_aliases", nil)
		if aliasErr != nil {
			return nil, err
		}
		var aliases map[string]any
		if json.Unmarshal(aliasRaw, &aliases) != nil {
			return nil, err
		}
		names := make([]string, 0, len(aliases))
		for k := range aliases {
			names = append(names, k)
		}
		sort.Strings(names)
		out := make([]DatabaseObject, 0, len(names))
		for _, n := range names {
			out = append(out, DatabaseObject{Name: n, Type: "COLLECTION"})
		}
		return out, nil
	}

	var rows []map[string]any
	if err := json.Unmarshal(raw, &rows); err != nil {
		return nil, err
	}
	out := make([]DatabaseObject, 0, len(rows))
	for _, r := range rows {
		name := fmt.Sprint(r["index"])
		if name == "" || name == "<nil>" {
			continue
		}
		health := fmt.Sprint(r["health"])
		if health == "<nil>" {
			health = ""
		}
		sizeStr := fmt.Sprint(r["store.size"])
		if sizeStr == "<nil>" {
			sizeStr = ""
		}
		var cntPtr *int64
		if rawCnt, ok := r["docs.count"]; ok && rawCnt != nil {
			v := parseFlexibleInt64(rawCnt)
			cntPtr = &v
		}
		out = append(out, DatabaseObject{
			Name:        name,
			Type:        "COLLECTION",
			Engine:      health,
			RowEstimate: cntPtr,
			Comment:     sizeStr,
		})
	}
	sort.Slice(out, func(i, j int) bool {
		iSys := strings.HasPrefix(out[i].Name, ".")
		jSys := strings.HasPrefix(out[j].Name, ".")
		if iSys != jSys {
			return !iSys
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

type SearchFieldMapping struct {
	Name      string `json:"name"`
	Type      string `json:"type"`
	Dimension int    `json:"dimension,omitempty"`
	Analyzer  string `json:"analyzer,omitempty"`
}

type SearchIndexInfo struct {
	IndexName   string               `json:"indexName"`
	Engine      EngineType           `json:"engine"`
	DocCount    int64                `json:"docCount"`
	Fields      []SearchFieldMapping `json:"fields"`
	RawMapping  json.RawMessage      `json:"rawMapping"`
	RawSettings json.RawMessage      `json:"rawSettings,omitempty"`
}

func (c *SearchHTTPClient) GetIndexInfo(ctx context.Context, indexName string) (SearchIndexInfo, error) {
	escaped := url.PathEscape(indexName)
	info := SearchIndexInfo{
		IndexName: indexName,
		Engine:    c.engine,
		Fields:    []SearchFieldMapping{},
	}

	if cntRaw, err := c.doJSON(ctx, http.MethodGet, "/"+escaped+"/_count", nil); err == nil {
		var m map[string]any
		if json.Unmarshal(cntRaw, &m) == nil {
			info.DocCount = parseFlexibleInt64(m["count"])
		}
	}

	mapRaw, err := c.doJSON(ctx, http.MethodGet, "/"+escaped+"/_mapping", nil)
	if err != nil {
		return info, err
	}
	info.RawMapping = json.RawMessage(mapRaw)

	var mapObj map[string]any
	if json.Unmarshal(mapRaw, &mapObj) == nil {
		for _, idxVal := range mapObj {
			idxMap, ok := idxVal.(map[string]any)
			if !ok {
				continue
			}
			mappings, _ := idxMap["mappings"].(map[string]any)
			if mappings == nil {
				mappings = idxMap
			}
			if props, ok := mappings["properties"].(map[string]any); ok {
				flattenESProperties("", props, &info.Fields)
			}
			break
		}
	}
	sort.Slice(info.Fields, func(i, j int) bool { return info.Fields[i].Name < info.Fields[j].Name })

	if setRaw, err := c.doJSON(ctx, http.MethodGet, "/"+escaped+"/_settings", nil); err == nil {
		info.RawSettings = json.RawMessage(setRaw)
	}
	return info, nil
}

func flattenESProperties(prefix string, props map[string]any, out *[]SearchFieldMapping) {
	for name, raw := range props {
		fullName := name
		if prefix != "" {
			fullName = prefix + "." + name
		}
		m, ok := raw.(map[string]any)
		if !ok {
			continue
		}
		fType, _ := m["type"].(string)
		dim := parseFlexibleInt(m["dims"])
		if dim == 0 {
			dim = parseFlexibleInt(m["dimension"])
		}
		analyzer, _ := m["analyzer"].(string)
		if fType != "" {
			*out = append(*out, SearchFieldMapping{
				Name:      fullName,
				Type:      fType,
				Dimension: dim,
				Analyzer:  analyzer,
			})
		}
		if subProps, ok := m["properties"].(map[string]any); ok {
			flattenESProperties(fullName, subProps, out)
		}
	}
}

func (info SearchIndexInfo) ToTableSchema() TableSchema {
	cols := make([]ColumnDef, 0, len(info.Fields))
	for i, f := range info.Fields {
		t := f.Type
		if f.Dimension > 0 {
			t = fmt.Sprintf("%s(%d)", t, f.Dimension)
		}
		cols = append(cols, ColumnDef{
			Name:     f.Name,
			Type:     t,
			Nullable: true,
			Comment:  f.Analyzer,
			Ordinal:  i + 1,
		})
	}
	return TableSchema{
		Database:    string(info.Engine),
		Table:       info.IndexName,
		Columns:     cols,
		Indexes:     []IndexDef{},
		ForeignKeys: []ForeignKeyDef{},
		DDL:         string(info.RawMapping),
	}
}

type SearchHit struct {
	ID     string          `json:"id"`
	Index  string          `json:"index"`
	Score  *float64        `json:"score,omitempty"`
	Source json.RawMessage `json:"source"`
}

type SearchQueryResponse struct {
	Hits       []SearchHit     `json:"hits"`
	Total      int64           `json:"total"`
	TookMs     int64           `json:"tookMs"`
	Raw        json.RawMessage `json:"raw,omitempty"`
}

func (c *SearchHTTPClient) Search(ctx context.Context, indexName, dslJSON string, from, size int) (SearchQueryResponse, error) {
	start := time.Now()
	trimmed := strings.TrimSpace(dslJSON)
	if trimmed == "" {
		if size <= 0 {
			size = 20
		}
		bodyObj := map[string]any{
			"from":  from,
			"size":  size,
			"query": map[string]any{"match_all": map[string]any{}},
		}
		b, _ := json.Marshal(bodyObj)
		trimmed = string(b)
	} else {
		// Validate JSON & inject from/size only if not explicitly present
		var bodyObj map[string]any
		if err := json.Unmarshal([]byte(trimmed), &bodyObj); err != nil {
			return SearchQueryResponse{}, fmt.Errorf("DSL JSON 语法错误: %w", err)
		}
		if _, hasFrom := bodyObj["from"]; !hasFrom && from > 0 {
			bodyObj["from"] = from
		}
		if _, hasSize := bodyObj["size"]; !hasSize && size > 0 {
			bodyObj["size"] = size
		}
		b, _ := json.Marshal(bodyObj)
		trimmed = string(b)
	}

	path := "/" + url.PathEscape(indexName) + "/_search"
	raw, err := c.doJSON(ctx, http.MethodPost, path, []byte(trimmed))
	if err != nil {
		return SearchQueryResponse{}, err
	}

	var parsed struct {
		Took int64 `json:"took"`
		Hits struct {
			Total any `json:"total"`
			Hits  []struct {
				ID     string          `json:"_id"`
				Index  string          `json:"_index"`
				Score  *float64        `json:"_score"`
				Source json.RawMessage `json:"_source"`
			} `json:"hits"`
		} `json:"hits"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return SearchQueryResponse{}, fmt.Errorf("解析搜索结果失败: %w", err)
	}

	var total int64
	switch tv := parsed.Hits.Total.(type) {
	case map[string]any:
		total = parseFlexibleInt64(tv["value"])
	default:
		total = parseFlexibleInt64(tv)
	}

	hits := make([]SearchHit, 0, len(parsed.Hits.Hits))
	for _, h := range parsed.Hits.Hits {
		hits = append(hits, SearchHit{
			ID:     h.ID,
			Index:  h.Index,
			Score:  h.Score,
			Source: h.Source,
		})
	}
	took := parsed.Took
	if took == 0 {
		took = time.Since(start).Milliseconds()
	}
	return SearchQueryResponse{
		Hits:   hits,
		Total:  total,
		TookMs: took,
		Raw:    json.RawMessage(raw),
	}, nil
}

func (c *SearchHTTPClient) IndexDocument(ctx context.Context, indexName, docID, docJSON string) (string, error) {
	trimmed := strings.TrimSpace(docJSON)
	if !json.Valid([]byte(trimmed)) {
		return "", errors.New("文档必须是合法 JSON 对象")
	}
	var raw []byte
	var err error
	if strings.TrimSpace(docID) != "" {
		path := "/" + url.PathEscape(indexName) + "/_doc/" + url.PathEscape(strings.TrimSpace(docID)) + "?refresh=true"
		raw, err = c.doJSON(ctx, http.MethodPut, path, []byte(trimmed))
	} else {
		path := "/" + url.PathEscape(indexName) + "/_doc?refresh=true"
		raw, err = c.doJSON(ctx, http.MethodPost, path, []byte(trimmed))
	}
	if err != nil {
		return "", err
	}
	var res map[string]any
	if json.Unmarshal(raw, &res) == nil {
		if id, ok := res["_id"].(string); ok {
			return id, nil
		}
	}
	return docID, nil
}

func (c *SearchHTTPClient) DeleteDocument(ctx context.Context, indexName, docID string) error {
	if strings.TrimSpace(docID) == "" {
		return errors.New("docId 不能为空")
	}
	path := "/" + url.PathEscape(indexName) + "/_doc/" + url.PathEscape(strings.TrimSpace(docID)) + "?refresh=true"
	_, err := c.doJSON(ctx, http.MethodDelete, path, nil)
	return err
}

func (c *SearchHTTPClient) CreateIndex(ctx context.Context, indexName, bodyJSON string) error {
	indexName = strings.TrimSpace(indexName)
	if indexName == "" {
		return errors.New("索引名称不能为空")
	}
	var payload []byte
	if trimmed := strings.TrimSpace(bodyJSON); trimmed != "" {
		if !json.Valid([]byte(trimmed)) {
			return errors.New("索引配置必须是合法 JSON")
		}
		payload = []byte(trimmed)
	}
	_, err := c.doJSON(ctx, http.MethodPut, "/"+url.PathEscape(indexName), payload)
	return err
}

func (c *SearchHTTPClient) DropIndex(ctx context.Context, indexName string) error {
	indexName = strings.TrimSpace(indexName)
	if indexName == "" {
		return errors.New("索引名称不能为空")
	}
	_, err := c.doJSON(ctx, http.MethodDelete, "/"+url.PathEscape(indexName), nil)
	return err
}
