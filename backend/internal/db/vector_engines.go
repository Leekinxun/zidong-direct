package db

import (
	"bytes"
	"context"
	"crypto/tls"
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

// VectorStoreCapabilities describes capabilities for Qdrant, Weaviate, and Tencent VectorDB.
func VectorStoreCapabilities(engine EngineType) EngineCapabilities {
	port := 6333
	switch engine {
	case EngineWeaviate:
		port = 8080
	case EngineTencentVectorDB:
		port = 80
	}
	return EngineCapabilities{
		Engine:              engine,
		DefaultPort:         port,
		SupportsSchemas:     false,
		SupportsSSH:         true,
		SupportsAlterColumn: false,
		SupportsForeignKeys: false,
		DataTypes:           []string{"Vector", "String", "Int64", "Float64", "Boolean", "JSON", "Array"},
	}
}

// Unified DTOs for Qdrant, Weaviate, and Tencent VectorDB.
type VectorFieldMeta struct {
	Name        string `json:"name"`
	Type        string `json:"type"`
	Dimension   int    `json:"dimension,omitempty"`
	MetricType  string `json:"metricType,omitempty"`
	IndexType   string `json:"indexType,omitempty"`
	Description string `json:"description,omitempty"`
	IsVector    bool   `json:"isVector"`
}

type VectorCollectionInfo struct {
	Engine         EngineType        `json:"engine"`
	Database       string            `json:"database"`
	CollectionName string            `json:"collectionName"`
	Status         string            `json:"status,omitempty"`
	PointCount     int64             `json:"pointCount"`
	Dimension      int               `json:"dimension,omitempty"`
	MetricType     string            `json:"metricType,omitempty"`
	VectorFields   []string          `json:"vectorFields"`
	Fields         []VectorFieldMeta `json:"fields"`
	RawConfig      json.RawMessage   `json:"rawConfig,omitempty"`
}

func (info VectorCollectionInfo) ToTableSchema() TableSchema {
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
			Comment:  f.Description,
			Ordinal:  i + 1,
		})
	}
	pretty, _ := json.MarshalIndent(info, "", "  ")
	return TableSchema{
		Database:    info.Database,
		Table:       info.CollectionName,
		Columns:     cols,
		Indexes:     []IndexDef{},
		ForeignKeys: []ForeignKeyDef{},
		DDL:         string(pretty),
	}
}

type VectorBrowseRequest struct {
	Database       string `json:"database"`
	CollectionName string `json:"collectionName"`
	Filter         string `json:"filter"` // JSON filter (Qdrant/Weaviate) or filter expr (Tencent VectorDB)
	Limit          int    `json:"limit"`
	Offset         int    `json:"offset"`
	Cursor         string `json:"cursor,omitempty"`
	IncludeVectors bool   `json:"includeVectors"`
}

type VectorSearchRequest struct {
	Database       string    `json:"database"`
	CollectionName string    `json:"collectionName"`
	VectorField    string    `json:"vectorField,omitempty"`
	Vector         []float64 `json:"vector"`
	Limit          int       `json:"limit"`
	Filter         string    `json:"filter,omitempty"`
	IncludeVectors bool      `json:"includeVectors"`
}

type VectorQueryResult struct {
	Rows       []map[string]any `json:"rows"`
	RowCount   int              `json:"rowCount"`
	NextCursor string           `json:"nextCursor,omitempty"`
	DurationMs int64            `json:"durationMs"`
}

type VectorCreateCollectionRequest struct {
	Database       string         `json:"database"`
	CollectionName string         `json:"collectionName"`
	Dimension      int            `json:"dimension"`
	MetricType     string         `json:"metricType"`
	CustomPayload  map[string]any `json:"customPayload,omitempty"`
}

type VectorUpsertRequest struct {
	Database       string           `json:"database"`
	CollectionName string           `json:"collectionName"`
	Items          []map[string]any `json:"items"`
}

type VectorDeleteRequest struct {
	Database       string   `json:"database"`
	CollectionName string   `json:"collectionName"`
	IDs            []any    `json:"ids,omitempty"`
	Filter         string   `json:"filter,omitempty"`
	StringIDs      []string `json:"stringIds,omitempty"`
}

// VectorStoreClient is implemented by Qdrant, Weaviate, and Tencent VectorDB.
type VectorStoreClient interface {
	Engine() EngineType
	Close()
	Ping(ctx context.Context) error
	ListDatabases(ctx context.Context) ([]string, error)
	ListCollections(ctx context.Context, dbName string) ([]DatabaseObject, error)
	GetCollectionInfo(ctx context.Context, dbName, colName string) (VectorCollectionInfo, error)
	CreateCollection(ctx context.Context, req VectorCreateCollectionRequest) error
	DropCollection(ctx context.Context, dbName, colName string) error
	BrowsePoints(ctx context.Context, req VectorBrowseRequest) (VectorQueryResult, error)
	SearchPoints(ctx context.Context, req VectorSearchRequest) (VectorQueryResult, error)
	UpsertPoints(ctx context.Context, req VectorUpsertRequest) (int64, error)
	DeletePoints(ctx context.Context, req VectorDeleteRequest) error
}

func NewVectorStoreClient(cfg ConnectionConfig, targetHost string, targetPort int) (VectorStoreClient, error) {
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
	httpClient := &http.Client{Transport: transport}

	switch cfg.Engine {
	case EngineQdrant:
		return &qdrantClient{
			baseURL:    buildHTTPBaseURL(cfg, targetHost, targetPort, 6333),
			apiKey:     cfg.Password,
			httpClient: httpClient,
		}, nil
	case EngineWeaviate:
		return &weaviateClient{
			baseURL:    buildHTTPBaseURL(cfg, targetHost, targetPort, 8080),
			apiKey:     cfg.Password,
			httpClient: httpClient,
		}, nil
	case EngineTencentVectorDB:
		account := strings.TrimSpace(cfg.Username)
		if account == "" {
			account = "root"
		}
		defaultDB := strings.TrimSpace(cfg.Database)
		return &tencentVectorDBClient{
			baseURL:    buildHTTPBaseURL(cfg, targetHost, targetPort, 80),
			account:    account,
			apiKey:     cfg.Password,
			defaultDB:  defaultDB,
			httpClient: httpClient,
		}, nil
	default:
		return nil, fmt.Errorf("unsupported vector engine %q", cfg.Engine)
	}
}

// =============================================================================
// 1. Qdrant HTTP REST Client (default port 6333)
// =============================================================================

type qdrantClient struct {
	baseURL    string
	apiKey     string
	httpClient *http.Client
}

func (c *qdrantClient) Engine() EngineType { return EngineQdrant }
func (c *qdrantClient) Close()             { c.httpClient.CloseIdleConnections() }

func (c *qdrantClient) do(ctx context.Context, method, path string, body any, out any) error {
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.apiKey != "" {
		req.Header.Set("api-key", c.apiKey)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("connect qdrant (%s): %w", path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 32*1024*1024))
	if err != nil {
		return err
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return fmt.Errorf("Qdrant 认证失败 (HTTP %d): 请检查 API Key", resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(raw))
		if len(msg) > 400 {
			msg = msg[:400] + "..."
		}
		return fmt.Errorf("Qdrant HTTP %d: %s", resp.StatusCode, msg)
	}
	if out != nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("解析 Qdrant 响应失败: %w", err)
		}
	}
	return nil
}

func (c *qdrantClient) Ping(ctx context.Context) error {
	var resp map[string]any
	return c.do(ctx, http.MethodGet, "/collections", nil, &resp)
}

func (c *qdrantClient) ListDatabases(_ context.Context) ([]string, error) {
	return []string{"default"}, nil
}

func (c *qdrantClient) ListCollections(ctx context.Context, _ string) ([]DatabaseObject, error) {
	var resp struct {
		Result struct {
			Collections []struct {
				Name string `json:"name"`
			} `json:"collections"`
		} `json:"result"`
	}
	if err := c.do(ctx, http.MethodGet, "/collections", nil, &resp); err != nil {
		return nil, err
	}
	names := make([]string, 0, len(resp.Result.Collections))
	for _, col := range resp.Result.Collections {
		names = append(names, col.Name)
	}
	sort.Strings(names)
	enrich := len(names) <= 25
	out := make([]DatabaseObject, 0, len(names))
	for _, name := range names {
		obj := DatabaseObject{Name: name, Type: "COLLECTION"}
		if enrich {
			if info, err := c.GetCollectionInfo(ctx, "default", name); err == nil {
				cnt := info.PointCount
				obj.RowEstimate = &cnt
				obj.Engine = info.Status
			}
		}
		out = append(out, obj)
	}
	return out, nil
}

func (c *qdrantClient) GetCollectionInfo(ctx context.Context, dbName, colName string) (VectorCollectionInfo, error) {
	var resp struct {
		Result json.RawMessage `json:"result"`
	}
	if err := c.do(ctx, http.MethodGet, "/collections/"+url.PathEscape(colName), nil, &resp); err != nil {
		return VectorCollectionInfo{}, err
	}
	var m map[string]any
	_ = json.Unmarshal(resp.Result, &m)

	info := VectorCollectionInfo{
		Engine:         EngineQdrant,
		Database:       "default",
		CollectionName: colName,
		Status:         fmt.Sprint(m["status"]),
		PointCount:     parseFlexibleInt64(m["points_count"]),
		VectorFields:   []string{},
		Fields:         []VectorFieldMeta{},
		RawConfig:      resp.Result,
	}
	if info.Status == "<nil>" {
		info.Status = ""
	}

	if cfg, ok := m["config"].(map[string]any); ok {
		if params, ok := cfg["params"].(map[string]any); ok {
			if vecs, ok := params["vectors"].(map[string]any); ok {
				if sz := parseFlexibleInt(vecs["size"]); sz > 0 {
					dist := fmt.Sprint(vecs["distance"])
					info.Dimension = sz
					info.MetricType = dist
					info.VectorFields = append(info.VectorFields, "vector")
					info.Fields = append(info.Fields, VectorFieldMeta{
						Name:       "vector",
						Type:       "DenseVector",
						Dimension:  sz,
						MetricType: dist,
						IsVector:   true,
					})
				} else {
					for vName, vRaw := range vecs {
						if vm, ok := vRaw.(map[string]any); ok {
							sz := parseFlexibleInt(vm["size"])
							dist := fmt.Sprint(vm["distance"])
							if info.Dimension == 0 {
								info.Dimension = sz
								info.MetricType = dist
							}
							info.VectorFields = append(info.VectorFields, vName)
							info.Fields = append(info.Fields, VectorFieldMeta{
								Name:       vName,
								Type:       "DenseVector",
								Dimension:  sz,
								MetricType: dist,
								IsVector:   true,
							})
						}
					}
					sort.Strings(info.VectorFields)
				}
			}
		}
	}

	if ps, ok := m["payload_schema"].(map[string]any); ok {
		keys := make([]string, 0, len(ps))
		for k := range ps {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		for _, k := range keys {
			if pm, ok := ps[k].(map[string]any); ok {
				info.Fields = append(info.Fields, VectorFieldMeta{
					Name: k,
					Type: fmt.Sprint(pm["data_type"]),
				})
			}
		}
	}
	return info, nil
}

func (c *qdrantClient) CreateCollection(ctx context.Context, req VectorCreateCollectionRequest) error {
	if strings.TrimSpace(req.CollectionName) == "" {
		return errors.New("集合名称不能为空")
	}
	var payload any
	if len(req.CustomPayload) > 0 {
		payload = req.CustomPayload
	} else {
		if req.Dimension <= 0 {
			return errors.New("向量维度必须大于 0")
		}
		dist := "Cosine"
		switch strings.ToUpper(strings.TrimSpace(req.MetricType)) {
		case "IP", "DOT":
			dist = "Dot"
		case "L2", "EUCLID":
			dist = "Euclid"
		case "MANHATTAN":
			dist = "Manhattan"
		}
		payload = map[string]any{
			"vectors": map[string]any{
				"size":     req.Dimension,
				"distance": dist,
			},
		}
	}
	return c.do(ctx, http.MethodPut, "/collections/"+url.PathEscape(strings.TrimSpace(req.CollectionName)), payload, nil)
}

func (c *qdrantClient) DropCollection(ctx context.Context, _, colName string) error {
	return c.do(ctx, http.MethodDelete, "/collections/"+url.PathEscape(colName), nil, nil)
}

func (c *qdrantClient) BrowsePoints(ctx context.Context, req VectorBrowseRequest) (VectorQueryResult, error) {
	start := time.Now()
	limit := req.Limit
	if limit <= 0 {
		limit = 50
	}
	payload := map[string]any{
		"limit":        limit,
		"with_payload": true,
		"with_vector":  req.IncludeVectors,
	}
	if strings.TrimSpace(req.Cursor) != "" {
		if n, err := strconv.ParseInt(req.Cursor, 10, 64); err == nil {
			payload["offset"] = n
		} else {
			payload["offset"] = req.Cursor
		}
	}
	if strings.TrimSpace(req.Filter) != "" {
		var f map[string]any
		if err := json.Unmarshal([]byte(req.Filter), &f); err != nil {
			return VectorQueryResult{}, fmt.Errorf("Qdrant filter 必须是合法 JSON 对象: %w", err)
		}
		payload["filter"] = f
	}

	var resp struct {
		Result struct {
			Points         []map[string]any `json:"points"`
			NextPageOffset any              `json:"next_page_offset"`
		} `json:"result"`
	}
	if err := c.do(ctx, http.MethodPost, "/collections/"+url.PathEscape(req.CollectionName)+"/points/scroll", payload, &resp); err != nil {
		return VectorQueryResult{}, err
	}

	rows := make([]map[string]any, 0, len(resp.Result.Points))
	for _, pt := range resp.Result.Points {
		row := map[string]any{"id": pt["id"]}
		if pl, ok := pt["payload"].(map[string]any); ok {
			for k, v := range pl {
				row[k] = v
			}
		}
		if req.IncludeVectors && pt["vector"] != nil {
			row["vector"] = pt["vector"]
		}
		rows = append(rows, row)
	}
	nextCursor := ""
	if resp.Result.NextPageOffset != nil {
		nextCursor = fmt.Sprint(resp.Result.NextPageOffset)
	}
	return VectorQueryResult{
		Rows:       rows,
		RowCount:   len(rows),
		NextCursor: nextCursor,
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (c *qdrantClient) SearchPoints(ctx context.Context, req VectorSearchRequest) (VectorQueryResult, error) {
	start := time.Now()
	if len(req.Vector) == 0 {
		return VectorQueryResult{}, errors.New("查询向量不能为空")
	}
	limit := req.Limit
	if limit <= 0 {
		limit = 10
	}
	payload := map[string]any{
		"limit":        limit,
		"with_payload": true,
		"with_vector":  req.IncludeVectors,
	}
	if req.VectorField != "" && req.VectorField != "vector" {
		payload["vector"] = map[string]any{"name": req.VectorField, "vector": req.Vector}
	} else {
		payload["vector"] = req.Vector
	}
	if strings.TrimSpace(req.Filter) != "" {
		var f map[string]any
		if err := json.Unmarshal([]byte(req.Filter), &f); err != nil {
			return VectorQueryResult{}, fmt.Errorf("Qdrant filter 必须是合法 JSON 对象: %w", err)
		}
		payload["filter"] = f
	}

	var resp struct {
		Result []map[string]any `json:"result"`
	}
	if err := c.do(ctx, http.MethodPost, "/collections/"+url.PathEscape(req.CollectionName)+"/points/search", payload, &resp); err != nil {
		return VectorQueryResult{}, err
	}

	rows := make([]map[string]any, 0, len(resp.Result))
	for _, pt := range resp.Result {
		row := map[string]any{
			"id":    pt["id"],
			"score": pt["score"],
		}
		if pl, ok := pt["payload"].(map[string]any); ok {
			for k, v := range pl {
				row[k] = v
			}
		}
		if req.IncludeVectors && pt["vector"] != nil {
			row["vector"] = pt["vector"]
		}
		rows = append(rows, row)
	}
	return VectorQueryResult{
		Rows:       rows,
		RowCount:   len(rows),
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (c *qdrantClient) UpsertPoints(ctx context.Context, req VectorUpsertRequest) (int64, error) {
	if len(req.Items) == 0 {
		return 0, errors.New("写入数据不能为空")
	}
	payload := map[string]any{"points": req.Items}
	if err := c.do(ctx, http.MethodPut, "/collections/"+url.PathEscape(req.CollectionName)+"/points?wait=true", payload, nil); err != nil {
		return 0, err
	}
	return int64(len(req.Items)), nil
}

func (c *qdrantClient) DeletePoints(ctx context.Context, req VectorDeleteRequest) error {
	payload := map[string]any{}
	if len(req.IDs) > 0 {
		payload["points"] = req.IDs
	} else if len(req.StringIDs) > 0 {
		payload["points"] = req.StringIDs
	} else if strings.TrimSpace(req.Filter) != "" {
		var f map[string]any
		if err := json.Unmarshal([]byte(req.Filter), &f); err != nil {
			return fmt.Errorf("Qdrant 删除 filter 必须是合法 JSON: %w", err)
		}
		payload["filter"] = f
	} else {
		return errors.New("请提供要删除的点 ID 或 filter 条件")
	}
	return c.do(ctx, http.MethodPost, "/collections/"+url.PathEscape(req.CollectionName)+"/points/delete?wait=true", payload, nil)
}

// =============================================================================
// 2. Weaviate HTTP REST + GraphQL Client (default port 8080)
// =============================================================================

type weaviateClient struct {
	baseURL    string
	apiKey     string
	httpClient *http.Client
}

func (c *weaviateClient) Engine() EngineType { return EngineWeaviate }
func (c *weaviateClient) Close()             { c.httpClient.CloseIdleConnections() }

func (c *weaviateClient) do(ctx context.Context, method, path string, body any, out any) error {
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.apiKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.apiKey)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("connect weaviate (%s): %w", path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 32*1024*1024))
	if err != nil {
		return err
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return fmt.Errorf("Weaviate 认证失败 (HTTP %d): 请检查 API Key", resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(raw))
		if len(msg) > 400 {
			msg = msg[:400] + "..."
		}
		return fmt.Errorf("Weaviate HTTP %d: %s", resp.StatusCode, msg)
	}
	if out != nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("解析 Weaviate 响应失败: %w", err)
		}
	}
	return nil
}

func (c *weaviateClient) Ping(ctx context.Context) error {
	if err := c.do(ctx, http.MethodGet, "/v1/.well-known/ready", nil, nil); err == nil {
		return nil
	}
	var meta map[string]any
	return c.do(ctx, http.MethodGet, "/v1/meta", nil, &meta)
}

func (c *weaviateClient) ListDatabases(_ context.Context) ([]string, error) {
	return []string{"default"}, nil
}

func (c *weaviateClient) ListCollections(ctx context.Context, _ string) ([]DatabaseObject, error) {
	var resp struct {
		Classes []struct {
			Class       string `json:"class"`
			Description string `json:"description"`
			Vectorizer  string `json:"vectorizer"`
		} `json:"classes"`
	}
	if err := c.do(ctx, http.MethodGet, "/v1/schema", nil, &resp); err != nil {
		return nil, err
	}
	out := make([]DatabaseObject, 0, len(resp.Classes))
	for _, cls := range resp.Classes {
		out = append(out, DatabaseObject{
			Name:    cls.Class,
			Type:    "COLLECTION",
			Engine:  cls.Vectorizer,
			Comment: cls.Description,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (c *weaviateClient) GetCollectionInfo(ctx context.Context, _, colName string) (VectorCollectionInfo, error) {
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodGet, "/v1/schema/"+url.PathEscape(colName), nil, &raw); err != nil {
		return VectorCollectionInfo{}, err
	}
	var cls struct {
		Class           string `json:"class"`
		Vectorizer      string `json:"vectorizer"`
		VectorIndexType string `json:"vectorIndexType"`
		VectorIndexCfg  struct {
			Distance string `json:"distance"`
		} `json:"vectorIndexConfig"`
		Properties []struct {
			Name        string   `json:"name"`
			DataType    []string `json:"dataType"`
			Description string   `json:"description"`
		} `json:"properties"`
	}
	_ = json.Unmarshal(raw, &cls)

	info := VectorCollectionInfo{
		Engine:         EngineWeaviate,
		Database:       "default",
		CollectionName: colName,
		Status:         cls.Vectorizer,
		MetricType:     cls.VectorIndexCfg.Distance,
		VectorFields:   []string{"vector"},
		Fields:         make([]VectorFieldMeta, 0, len(cls.Properties)+1),
		RawConfig:      raw,
	}
	info.Fields = append(info.Fields, VectorFieldMeta{
		Name:       "vector",
		Type:       "Vector",
		IndexType:  cls.VectorIndexType,
		MetricType: cls.VectorIndexCfg.Distance,
		IsVector:   true,
	})
	for _, p := range cls.Properties {
		info.Fields = append(info.Fields, VectorFieldMeta{
			Name:        p.Name,
			Type:        strings.Join(p.DataType, ", "),
			Description: p.Description,
		})
	}

	// Fetch count via GraphQL Aggregate
	gql := map[string]any{
		"query": fmt.Sprintf("{ Aggregate { %s { meta { count } } } }", colName),
	}
	var aggResp struct {
		Data struct {
			Aggregate map[string][]struct {
				Meta struct {
					Count int64 `json:"count"`
				} `json:"meta"`
			} `json:"Aggregate"`
		} `json:"data"`
	}
	if c.do(ctx, http.MethodPost, "/v1/graphql", gql, &aggResp) == nil {
		if arr := aggResp.Data.Aggregate[colName]; len(arr) > 0 {
			info.PointCount = arr[0].Meta.Count
		}
	}
	return info, nil
}

func (c *weaviateClient) CreateCollection(ctx context.Context, req VectorCreateCollectionRequest) error {
	if len(req.CustomPayload) > 0 {
		return c.do(ctx, http.MethodPost, "/v1/schema", req.CustomPayload, nil)
	}
	name := strings.TrimSpace(req.CollectionName)
	if name == "" {
		return errors.New("Class 名称不能为空（Weaviate 要求首字母大写，如 Document）")
	}
	dist := "cosine"
	switch strings.ToLower(strings.TrimSpace(req.MetricType)) {
	case "ip", "dot":
		dist = "dot"
	case "l2", "l2-squared":
		dist = "l2-squared"
	}
	payload := map[string]any{
		"class":             name,
		"vectorizer":        "none",
		"vectorIndexConfig": map[string]any{"distance": dist},
		"properties": []map[string]any{
			{"name": "content", "dataType": []string{"text"}},
		},
	}
	return c.do(ctx, http.MethodPost, "/v1/schema", payload, nil)
}

func (c *weaviateClient) DropCollection(ctx context.Context, _, colName string) error {
	return c.do(ctx, http.MethodDelete, "/v1/schema/"+url.PathEscape(colName), nil, nil)
}

func (c *weaviateClient) BrowsePoints(ctx context.Context, req VectorBrowseRequest) (VectorQueryResult, error) {
	start := time.Now()
	limit := req.Limit
	if limit <= 0 {
		limit = 50
	}
	q := url.Values{}
	q.Set("class", req.CollectionName)
	q.Set("limit", fmt.Sprintf("%d", limit))
	if req.Offset > 0 {
		q.Set("offset", fmt.Sprintf("%d", req.Offset))
	}
	if req.IncludeVectors {
		q.Set("include", "vector")
	}

	var resp struct {
		Objects []struct {
			ID         string         `json:"id"`
			Properties map[string]any `json:"properties"`
			Vector     []float64      `json:"vector"`
		} `json:"objects"`
	}
	if err := c.do(ctx, http.MethodGet, "/v1/objects?"+q.Encode(), nil, &resp); err != nil {
		return VectorQueryResult{}, err
	}

	rows := make([]map[string]any, 0, len(resp.Objects))
	for _, obj := range resp.Objects {
		row := map[string]any{"id": obj.ID}
		for k, v := range obj.Properties {
			row[k] = v
		}
		if req.IncludeVectors && len(obj.Vector) > 0 {
			row["vector"] = obj.Vector
		}
		rows = append(rows, row)
	}
	return VectorQueryResult{
		Rows:       rows,
		RowCount:   len(rows),
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (c *weaviateClient) SearchPoints(ctx context.Context, req VectorSearchRequest) (VectorQueryResult, error) {
	start := time.Now()
	if len(req.Vector) == 0 {
		return VectorQueryResult{}, errors.New("查询向量不能为空")
	}
	limit := req.Limit
	if limit <= 0 {
		limit = 10
	}

	info, err := c.GetCollectionInfo(ctx, "default", req.CollectionName)
	if err != nil {
		return VectorQueryResult{}, err
	}
	propNames := make([]string, 0, len(info.Fields))
	for _, f := range info.Fields {
		if !f.IsVector {
			propNames = append(propNames, f.Name)
		}
	}
	vecJSON, _ := json.Marshal(req.Vector)
	addFields := "id distance certainty"
	if req.IncludeVectors {
		addFields += " vector"
	}
	selectClause := strings.Join(propNames, " ")
	whereClause := ""
	if strings.TrimSpace(req.Filter) != "" {
		whereClause = ", where: " + strings.TrimSpace(req.Filter)
	}
	gql := fmt.Sprintf(
		`{ Get { %s(nearVector: { vector: %s }, limit: %d%s) { _additional { %s } %s } } }`,
		req.CollectionName, string(vecJSON), limit, whereClause, addFields, selectClause,
	)

	var resp struct {
		Data struct {
			Get map[string][]map[string]any `json:"Get"`
		} `json:"data"`
		Errors []struct {
			Message string `json:"message"`
		} `json:"errors"`
	}
	if err := c.do(ctx, http.MethodPost, "/v1/graphql", map[string]any{"query": gql}, &resp); err != nil {
		return VectorQueryResult{}, err
	}
	if len(resp.Errors) > 0 {
		return VectorQueryResult{}, fmt.Errorf("Weaviate GraphQL 错误: %s", resp.Errors[0].Message)
	}

	items := resp.Data.Get[req.CollectionName]
	rows := make([]map[string]any, 0, len(items))
	for _, it := range items {
		row := map[string]any{}
		if add, ok := it["_additional"].(map[string]any); ok {
			if id, ok := add["id"]; ok {
				row["id"] = id
			}
			if dist, ok := add["distance"]; ok {
				row["distance"] = dist
			}
			if cert, ok := add["certainty"]; ok {
				row["certainty"] = cert
			}
			if req.IncludeVectors && add["vector"] != nil {
				row["vector"] = add["vector"]
			}
		}
		for k, v := range it {
			if k != "_additional" {
				row[k] = v
			}
		}
		rows = append(rows, row)
	}
	return VectorQueryResult{
		Rows:       rows,
		RowCount:   len(rows),
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (c *weaviateClient) UpsertPoints(ctx context.Context, req VectorUpsertRequest) (int64, error) {
	if len(req.Items) == 0 {
		return 0, errors.New("写入对象不能为空")
	}
	var inserted int64
	for _, item := range req.Items {
		obj := map[string]any{"class": req.CollectionName}
		if id, ok := item["id"]; ok {
			obj["id"] = id
		}
		if vec, ok := item["vector"]; ok {
			obj["vector"] = vec
		}
		if props, ok := item["properties"].(map[string]any); ok {
			obj["properties"] = props
		} else {
			props := map[string]any{}
			for k, v := range item {
				if k != "id" && k != "vector" && k != "class" {
					props[k] = v
				}
			}
			obj["properties"] = props
		}
		if err := c.do(ctx, http.MethodPost, "/v1/objects", obj, nil); err != nil {
			return inserted, err
		}
		inserted++
	}
	return inserted, nil
}

func (c *weaviateClient) DeletePoints(ctx context.Context, req VectorDeleteRequest) error {
	ids := make([]string, 0, len(req.IDs)+len(req.StringIDs))
	for _, id := range req.IDs {
		ids = append(ids, fmt.Sprint(id))
	}
	ids = append(ids, req.StringIDs...)
	if len(ids) == 0 {
		return errors.New("请提供要删除的对象 UUID")
	}
	for _, id := range ids {
		path := "/v1/objects/" + url.PathEscape(req.CollectionName) + "/" + url.PathEscape(id)
		if err := c.do(ctx, http.MethodDelete, path, nil, nil); err != nil {
			return err
		}
	}
	return nil
}

// =============================================================================
// 3. Tencent VectorDB HTTP REST Client (default port 80 / 443)
// =============================================================================

type tencentVectorDBClient struct {
	baseURL    string
	account    string
	apiKey     string
	defaultDB  string
	httpClient *http.Client
}

func (c *tencentVectorDBClient) Engine() EngineType { return EngineTencentVectorDB }
func (c *tencentVectorDBClient) Close()             { c.httpClient.CloseIdleConnections() }

func (c *tencentVectorDBClient) authHeader() string {
	if c.apiKey == "" {
		return ""
	}
	if strings.Contains(c.apiKey, "account=") && strings.Contains(c.apiKey, "api_key=") {
		return "Bearer " + c.apiKey
	}
	return fmt.Sprintf("Bearer account=%s&api_key=%s", c.account, c.apiKey)
}

func (c *tencentVectorDBClient) do(ctx context.Context, method, path string, body any, out any) error {
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if auth := c.authHeader(); auth != "" {
		req.Header.Set("Authorization", auth)
	}
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("connect tencent_vectordb (%s): %w", path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 32*1024*1024))
	if err != nil {
		return err
	}
	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return fmt.Errorf("Tencent VectorDB 认证失败 (HTTP %d): 请检查 Account 与 API Key", resp.StatusCode)
	}
	var env struct {
		Code int    `json:"code"`
		Msg  string `json:"msg"`
	}
	_ = json.Unmarshal(raw, &env)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || env.Code != 0 {
		msg := env.Msg
		if msg == "" {
			msg = strings.TrimSpace(string(raw))
			if len(msg) > 400 {
				msg = msg[:400] + "..."
			}
		}
		return fmt.Errorf("Tencent VectorDB 错误 (HTTP %d, code %d): %s", resp.StatusCode, env.Code, msg)
	}
	if out != nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("解析 Tencent VectorDB 响应失败: %w", err)
		}
	}
	return nil
}

func (c *tencentVectorDBClient) Ping(ctx context.Context) error {
	var resp map[string]any
	return c.do(ctx, http.MethodGet, "/database/list", nil, &resp)
}

func (c *tencentVectorDBClient) ListDatabases(ctx context.Context) ([]string, error) {
	var resp struct {
		Databases []string `json:"databases"`
	}
	if err := c.do(ctx, http.MethodGet, "/database/list", nil, &resp); err != nil {
		return nil, err
	}
	sort.Strings(resp.Databases)
	return resp.Databases, nil
}

func (c *tencentVectorDBClient) resolveDB(dbName string) string {
	if strings.TrimSpace(dbName) != "" {
		return strings.TrimSpace(dbName)
	}
	return c.defaultDB
}

func (c *tencentVectorDBClient) ListCollections(ctx context.Context, dbName string) ([]DatabaseObject, error) {
	var resp struct {
		Collections []struct {
			Collection    string `json:"collection"`
			DocumentCount int64  `json:"documentCount"`
			Description   string `json:"description"`
			IndexStatus   struct {
				Status string `json:"status"`
			} `json:"indexStatus"`
		} `json:"collections"`
	}
	if err := c.do(ctx, http.MethodPost, "/collection/list", map[string]any{"database": c.resolveDB(dbName)}, &resp); err != nil {
		return nil, err
	}
	out := make([]DatabaseObject, 0, len(resp.Collections))
	for _, col := range resp.Collections {
		cnt := col.DocumentCount
		out = append(out, DatabaseObject{
			Name:        col.Collection,
			Type:        "COLLECTION",
			RowEstimate: &cnt,
			Engine:      col.IndexStatus.Status,
			Comment:     col.Description,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (c *tencentVectorDBClient) GetCollectionInfo(ctx context.Context, dbName, colName string) (VectorCollectionInfo, error) {
	var raw json.RawMessage
	if err := c.do(ctx, http.MethodPost, "/collection/describe", map[string]any{
		"database":   c.resolveDB(dbName),
		"collection": colName,
	}, &raw); err != nil {
		return VectorCollectionInfo{}, err
	}
	var resp struct {
		Collection struct {
			Database      string `json:"database"`
			Collection    string `json:"collection"`
			DocumentCount int64  `json:"documentCount"`
			IndexStatus   struct {
				Status string `json:"status"`
			} `json:"indexStatus"`
			Indexes []struct {
				FieldName  string `json:"fieldName"`
				FieldType  string `json:"fieldType"`
				IndexType  string `json:"indexType"`
				MetricType string `json:"metricType"`
				Dimension  int    `json:"dimension"`
			} `json:"indexes"`
		} `json:"collection"`
	}
	_ = json.Unmarshal(raw, &resp)

	info := VectorCollectionInfo{
		Engine:         EngineTencentVectorDB,
		Database:       c.resolveDB(dbName),
		CollectionName: colName,
		Status:         resp.Collection.IndexStatus.Status,
		PointCount:     resp.Collection.DocumentCount,
		VectorFields:   []string{},
		Fields:         make([]VectorFieldMeta, 0, len(resp.Collection.Indexes)),
		RawConfig:      raw,
	}
	for _, idx := range resp.Collection.Indexes {
		isVec := strings.Contains(strings.ToLower(idx.FieldType), "vector")
		if isVec {
			info.VectorFields = append(info.VectorFields, idx.FieldName)
			if info.Dimension == 0 {
				info.Dimension = idx.Dimension
				info.MetricType = idx.MetricType
			}
		}
		info.Fields = append(info.Fields, VectorFieldMeta{
			Name:       idx.FieldName,
			Type:       idx.FieldType,
			Dimension:  idx.Dimension,
			MetricType: idx.MetricType,
			IndexType:  idx.IndexType,
			IsVector:   isVec,
		})
	}
	return info, nil
}

func (c *tencentVectorDBClient) CreateCollection(ctx context.Context, req VectorCreateCollectionRequest) error {
	if len(req.CustomPayload) > 0 {
		return c.do(ctx, http.MethodPost, "/collection/create", req.CustomPayload, nil)
	}
	if strings.TrimSpace(req.CollectionName) == "" || req.Dimension <= 0 {
		return errors.New("集合名称与向量维度不能为空")
	}
	metric := strings.ToUpper(strings.TrimSpace(req.MetricType))
	if metric == "" {
		metric = "COSINE"
	}
	payload := map[string]any{
		"database":   c.resolveDB(req.Database),
		"collection": strings.TrimSpace(req.CollectionName),
		"replicaNum": 0,
		"shardNum":   1,
		"indexes": []map[string]any{
			{"fieldName": "id", "fieldType": "string", "indexType": "primaryKey"},
			{
				"fieldName":  "vector",
				"fieldType":  "vector",
				"indexType":  "HNSW",
				"dimension":  req.Dimension,
				"metricType": metric,
				"params":     map[string]any{"M": 16, "efConstruction": 200},
			},
		},
	}
	return c.do(ctx, http.MethodPost, "/collection/create", payload, nil)
}

func (c *tencentVectorDBClient) DropCollection(ctx context.Context, dbName, colName string) error {
	return c.do(ctx, http.MethodPost, "/collection/drop", map[string]any{
		"database":   c.resolveDB(dbName),
		"collection": colName,
	}, nil)
}

func (c *tencentVectorDBClient) BrowsePoints(ctx context.Context, req VectorBrowseRequest) (VectorQueryResult, error) {
	start := time.Now()
	limit := req.Limit
	if limit <= 0 {
		limit = 50
	}
	q := map[string]any{
		"limit":          limit,
		"offset":         req.Offset,
		"retrieveVector": req.IncludeVectors,
	}
	if strings.TrimSpace(req.Filter) != "" {
		q["filter"] = strings.TrimSpace(req.Filter)
	}
	var resp struct {
		Documents []map[string]any `json:"documents"`
	}
	if err := c.do(ctx, http.MethodPost, "/document/query", map[string]any{
		"database":   c.resolveDB(req.Database),
		"collection": req.CollectionName,
		"query":      q,
	}, &resp); err != nil {
		return VectorQueryResult{}, err
	}
	if resp.Documents == nil {
		resp.Documents = []map[string]any{}
	}
	return VectorQueryResult{
		Rows:       resp.Documents,
		RowCount:   len(resp.Documents),
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (c *tencentVectorDBClient) SearchPoints(ctx context.Context, req VectorSearchRequest) (VectorQueryResult, error) {
	start := time.Now()
	if len(req.Vector) == 0 {
		return VectorQueryResult{}, errors.New("查询向量不能为空")
	}
	limit := req.Limit
	if limit <= 0 {
		limit = 10
	}
	s := map[string]any{
		"vectors":        [][]float64{req.Vector},
		"limit":          limit,
		"retrieveVector": req.IncludeVectors,
	}
	if strings.TrimSpace(req.Filter) != "" {
		s["filter"] = strings.TrimSpace(req.Filter)
	}
	var resp struct {
		Documents [][]map[string]any `json:"documents"`
	}
	if err := c.do(ctx, http.MethodPost, "/document/search", map[string]any{
		"database":   c.resolveDB(req.Database),
		"collection": req.CollectionName,
		"search":     s,
	}, &resp); err != nil {
		return VectorQueryResult{}, err
	}
	rows := []map[string]any{}
	if len(resp.Documents) > 0 {
		rows = resp.Documents[0]
	}
	return VectorQueryResult{
		Rows:       rows,
		RowCount:   len(rows),
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (c *tencentVectorDBClient) UpsertPoints(ctx context.Context, req VectorUpsertRequest) (int64, error) {
	if len(req.Items) == 0 {
		return 0, errors.New("写入文档不能为空")
	}
	var resp struct {
		AffectedCount int64 `json:"affectedCount"`
	}
	if err := c.do(ctx, http.MethodPost, "/document/upsert", map[string]any{
		"database":   c.resolveDB(req.Database),
		"collection": req.CollectionName,
		"documents":  req.Items,
	}, &resp); err != nil {
		return 0, err
	}
	if resp.AffectedCount > 0 {
		return resp.AffectedCount, nil
	}
	return int64(len(req.Items)), nil
}

func (c *tencentVectorDBClient) DeletePoints(ctx context.Context, req VectorDeleteRequest) error {
	q := map[string]any{}
	ids := make([]string, 0, len(req.IDs)+len(req.StringIDs))
	for _, id := range req.IDs {
		ids = append(ids, fmt.Sprint(id))
	}
	ids = append(ids, req.StringIDs...)
	if len(ids) > 0 {
		q["documentIds"] = ids
	} else if strings.TrimSpace(req.Filter) != "" {
		q["filter"] = strings.TrimSpace(req.Filter)
	} else {
		return errors.New("请提供要删除的 documentIds 或 filter 条件")
	}
	return c.do(ctx, http.MethodPost, "/document/delete", map[string]any{
		"database":   c.resolveDB(req.Database),
		"collection": req.CollectionName,
		"query":      q,
	}, nil)
}
