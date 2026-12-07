package db

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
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

// MilvusCapabilities describes the Milvus RESTful API v2 engine capabilities.
func MilvusCapabilities() EngineCapabilities {
	return EngineCapabilities{
		Engine:              EngineMilvus,
		DefaultPort:         19530,
		SupportsSchemas:     false,
		SupportsSSH:         true,
		SupportsAlterColumn: false,
		SupportsForeignKeys: false,
		DataTypes: []string{
			"Int64",
			"Int32",
			"Int16",
			"Int8",
			"Bool",
			"Float",
			"Double",
			"VarChar",
			"JSON",
			"Array",
			"FloatVector",
			"Float16Vector",
			"BFloat16Vector",
			"BinaryVector",
			"SparseFloatVector",
		},
	}
}

// MilvusClient communicates with Milvus 2.4+ / 2.5+ via RESTful API v2 (/v2/vectordb/*).
// Pure net/http + JSON, zero third-party dependencies, 100% Go 1.20 / Win7 compatible.
type MilvusClient struct {
	baseURL    string
	token      string
	defaultDB  string
	httpClient *http.Client
}

// NewMilvusClient creates a RESTful API v2 client targeting targetHost:targetPort.
func NewMilvusClient(cfg ConnectionConfig, targetHost string, targetPort int) *MilvusClient {
	baseURL := buildMilvusBaseURL(cfg, targetHost, targetPort)

	token := ""
	user := strings.TrimSpace(cfg.Username)
	pass := cfg.Password
	if user != "" && pass != "" {
		token = user + ":" + pass
	} else if pass != "" {
		// Allow pasting raw token / Zilliz Cloud API key in password field
		token = pass
	} else if user != "" {
		token = user
	}

	defaultDB := strings.TrimSpace(cfg.Database)
	if defaultDB == "" {
		defaultDB = "default"
	}

	skipVerify := cfg.TrustServerCer || strings.EqualFold(cfg.SSLMode, "require")
	transport := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   10 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		MaxIdleConns:          10,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: skipVerify, //nolint:gosec // user-controlled TLS mode
		},
	}

	return &MilvusClient{
		baseURL:   strings.TrimRight(baseURL, "/"),
		token:     token,
		defaultDB: defaultDB,
		httpClient: &http.Client{
			Transport: transport,
		},
	}
}

func buildMilvusBaseURL(cfg ConnectionConfig, targetHost string, targetPort int) string {
	rawHost := strings.TrimSpace(targetHost)
	if strings.HasPrefix(rawHost, "http://") || strings.HasPrefix(rawHost, "https://") {
		if u, err := url.Parse(rawHost); err == nil {
			if cfg.SSH.Enabled {
				// Over SSH tunnel, preserve scheme but target local tunnel host:port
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
		if scheme == "https" {
			targetPort = 443
		} else {
			targetPort = 19530
		}
	}
	return fmt.Sprintf("%s://%s", scheme, net.JoinHostPort(rawHost, strconv.Itoa(targetPort)))
}

func (c *MilvusClient) Close() {
	if c != nil && c.httpClient != nil {
		c.httpClient.CloseIdleConnections()
	}
}

func (c *MilvusClient) resolveDB(dbName string) string {
	dbName = strings.TrimSpace(dbName)
	if dbName == "" {
		return c.defaultDB
	}
	return dbName
}

type milvusEnvelope struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data"`
}

func (c *MilvusClient) post(ctx context.Context, path string, body any, out any) error {
	if body == nil {
		body = map[string]any{}
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return fmt.Errorf("marshal milvus request: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(payload))
	if err != nil {
		return fmt.Errorf("create milvus request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("connect milvus (%s): %w", path, err)
	}
	defer resp.Body.Close()

	raw, err := io.ReadAll(io.LimitReader(resp.Body, 32*1024*1024))
	if err != nil {
		return fmt.Errorf("read milvus response: %w", err)
	}

	if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden {
		return fmt.Errorf("Milvus 认证失败 (HTTP %d): 请检查用户名/密码或 Token", resp.StatusCode)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var env milvusEnvelope
		if json.Unmarshal(raw, &env) == nil && env.Message != "" {
			return fmt.Errorf("Milvus API 错误 (HTTP %d, code %d): %s", resp.StatusCode, env.Code, env.Message)
		}
		snippet := strings.TrimSpace(string(raw))
		if len(snippet) > 300 {
			snippet = snippet[:300] + "..."
		}
		return fmt.Errorf("Milvus HTTP %d (%s): %s", resp.StatusCode, path, snippet)
	}

	var env milvusEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return fmt.Errorf("解析 Milvus 响应 JSON 失败 (%s): %w", path, err)
	}
	if env.Code != 0 && env.Code != 200 {
		msg := strings.TrimSpace(env.Message)
		if msg == "" {
			msg = fmt.Sprintf("code=%d", env.Code)
		}
		return fmt.Errorf("Milvus 错误 (code %d): %s", env.Code, msg)
	}

	if out != nil && len(env.Data) > 0 && string(env.Data) != "null" {
		if err := json.Unmarshal(env.Data, out); err != nil {
			return fmt.Errorf("解析 Milvus data 字段失败 (%s): %w", path, err)
		}
	}
	return nil
}

// Ping verifies connectivity and authentication against Milvus RESTful API v2.
func (c *MilvusClient) Ping(ctx context.Context) error {
	var dbs []string
	err := c.post(ctx, "/v2/vectordb/databases/list", map[string]any{}, &dbs)
	if err == nil {
		return nil
	}
	// Fallback for Milvus / Zilliz Serverless instances where /databases/list is restricted
	var cols []string
	if colErr := c.post(ctx, "/v2/vectordb/collections/list", map[string]any{"dbName": c.defaultDB}, &cols); colErr == nil {
		return nil
	}
	return err
}

// ListDatabases returns available Milvus databases.
func (c *MilvusClient) ListDatabases(ctx context.Context) ([]string, error) {
	var dbs []string
	err := c.post(ctx, "/v2/vectordb/databases/list", map[string]any{}, &dbs)
	if err != nil {
		// Graceful fallback to configured default DB if collections/list succeeds
		var cols []string
		if colErr := c.post(ctx, "/v2/vectordb/collections/list", map[string]any{"dbName": c.defaultDB}, &cols); colErr == nil {
			return []string{c.defaultDB}, nil
		}
		return nil, err
	}
	if len(dbs) == 0 {
		return []string{c.defaultDB}, nil
	}
	sort.Strings(dbs)
	return dbs, nil
}

// ListCollections returns collections as DatabaseObject entries.
func (c *MilvusClient) ListCollections(ctx context.Context, dbName string) ([]DatabaseObject, error) {
	dbTarget := c.resolveDB(dbName)
	var names []string
	if err := c.post(ctx, "/v2/vectordb/collections/list", map[string]any{"dbName": dbTarget}, &names); err != nil {
		return nil, err
	}
	sort.Strings(names)
	objs := make([]DatabaseObject, 0, len(names))
	enrich := len(names) <= 25
	for _, name := range names {
		obj := DatabaseObject{
			Name: name,
			Type: "COLLECTION",
		}
		if enrich {
			if rc, err := c.GetCollectionStats(ctx, dbTarget, name); err == nil {
				v := rc
				obj.RowEstimate = &v
			}
			if ls, _, err := c.GetLoadState(ctx, dbTarget, name); err == nil && ls != "" {
				obj.Engine = normalizeLoadState(ls)
			}
		}
		objs = append(objs, obj)
	}
	return objs, nil
}

// MilvusFieldInfo describes a single field in a Milvus collection schema.
type MilvusFieldInfo struct {
	ID             int64             `json:"id"`
	Name           string            `json:"name"`
	Type           string            `json:"type"`
	PrimaryKey     bool              `json:"primaryKey"`
	AutoID         bool              `json:"autoId"`
	Nullable       bool              `json:"nullable,omitempty"`
	PartitionKey   bool              `json:"partitionKey,omitempty"`
	Description    string            `json:"description,omitempty"`
	Dimension      int               `json:"dimension,omitempty"`
	MaxLength      int               `json:"maxLength,omitempty"`
	ElementType    string            `json:"elementType,omitempty"`
	MaxCapacity    int               `json:"maxCapacity,omitempty"`
	IsVector       bool              `json:"isVector"`
	Params         map[string]string `json:"params,omitempty"`
}

// MilvusIndexInfo describes an index attached to a field in a Milvus collection.
type MilvusIndexInfo struct {
	IndexName   string `json:"indexName"`
	FieldName   string `json:"fieldName"`
	IndexType   string `json:"indexType,omitempty"`
	MetricType  string `json:"metricType,omitempty"`
	IndexState  string `json:"indexState,omitempty"`
	TotalRows   int64  `json:"totalRows,omitempty"`
	IndexedRows int64  `json:"indexedRows,omitempty"`
	PendingRows int64  `json:"pendingRows,omitempty"`
}

// MilvusCollectionDetail aggregates full metadata for a Milvus collection.
type MilvusCollectionDetail struct {
	Database           string            `json:"database"`
	CollectionName     string            `json:"collectionName"`
	Description        string            `json:"description,omitempty"`
	AutoID             bool              `json:"autoId"`
	EnableDynamicField bool              `json:"enableDynamicField"`
	ShardsNum          int               `json:"shardsNum"`
	LoadState          string            `json:"loadState"`
	LoadProgress       int               `json:"loadProgress"`
	RowCount           int64             `json:"rowCount"`
	PrimaryField       string            `json:"primaryField,omitempty"`
	VectorFields       []string          `json:"vectorFields"`
	Fields             []MilvusFieldInfo `json:"fields"`
	Indexes            []MilvusIndexInfo `json:"indexes"`
	Partitions         []string          `json:"partitions"`
	Aliases            []string          `json:"aliases,omitempty"`
}

type milvusRawParam struct {
	Key   string `json:"key"`
	Value any    `json:"value"`
}

type milvusRawField struct {
	ID           int64            `json:"id"`
	Name         string           `json:"name"`
	Type         string           `json:"type"`
	PrimaryKey   bool             `json:"primaryKey"`
	AutoID       bool             `json:"autoId"`
	Nullable     bool             `json:"nullable"`
	PartitionKey bool             `json:"partitionKey"`
	Description  string           `json:"description"`
	Params       []milvusRawParam `json:"params"`
}

type milvusRawDescIndex struct {
	IndexName  string `json:"indexName"`
	FieldName  string `json:"fieldName"`
	MetricType string `json:"metricType"`
}

type milvusRawDescribe struct {
	CollectionName     string               `json:"collectionName"`
	Description        string               `json:"description"`
	AutoID             bool                 `json:"autoId"`
	EnableDynamicField bool                 `json:"enableDynamicField"`
	ShardsNum          int                  `json:"shardsNum"`
	Load               string               `json:"load"`
	Fields             []milvusRawField     `json:"fields"`
	Indexes            []milvusRawDescIndex `json:"indexes"`
	Aliases            []string             `json:"aliases"`
}

func isMilvusVectorType(t string) bool {
	u := strings.ToLower(strings.TrimSpace(t))
	return strings.Contains(u, "vector")
}

func normalizeLoadState(s string) string {
	s = strings.TrimSpace(s)
	switch s {
	case "LoadStateLoaded", "Loaded":
		return "Loaded"
	case "LoadStateLoading", "Loading":
		return "Loading"
	case "LoadStateNotLoad", "NotLoad", "NotLoaded":
		return "NotLoaded"
	default:
		return s
	}
}

func parseFlexibleInt64(raw any) int64 {
	switch v := raw.(type) {
	case float64:
		return int64(v)
	case int64:
		return v
	case int:
		return int64(v)
	case json.Number:
		n, _ := v.Int64()
		return n
	case string:
		n, _ := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
		return n
	default:
		return 0
	}
}

func parseFlexibleInt(raw any) int {
	return int(parseFlexibleInt64(raw))
}

// GetCollectionStats fetches the entity row count for a collection.
func (c *MilvusClient) GetCollectionStats(ctx context.Context, dbName, collectionName string) (int64, error) {
	var data map[string]any
	err := c.post(ctx, "/v2/vectordb/collections/get_stats", map[string]any{
		"dbName":         c.resolveDB(dbName),
		"collectionName": collectionName,
	}, &data)
	if err != nil {
		return 0, err
	}
	return parseFlexibleInt64(data["rowCount"]), nil
}

// GetLoadState fetches the collection load state and load progress percentage.
func (c *MilvusClient) GetLoadState(ctx context.Context, dbName, collectionName string) (string, int, error) {
	var data map[string]any
	err := c.post(ctx, "/v2/vectordb/collections/get_load_state", map[string]any{
		"dbName":         c.resolveDB(dbName),
		"collectionName": collectionName,
	}, &data)
	if err != nil {
		return "", 0, err
	}
	state, _ := data["loadState"].(string)
	progress := parseFlexibleInt(data["loadProgress"])
	return normalizeLoadState(state), progress, nil
}

// ListPartitions lists all partitions of a collection.
func (c *MilvusClient) ListPartitions(ctx context.Context, dbName, collectionName string) ([]string, error) {
	var parts []string
	err := c.post(ctx, "/v2/vectordb/partitions/list", map[string]any{
		"dbName":         c.resolveDB(dbName),
		"collectionName": collectionName,
	}, &parts)
	if err != nil {
		return nil, err
	}
	return parts, nil
}

// DescribeIndexes fetches detailed index metadata for all indexes on a collection.
func (c *MilvusClient) DescribeIndexes(ctx context.Context, dbName, collectionName string, fallback []milvusRawDescIndex) []MilvusIndexInfo {
	dbTarget := c.resolveDB(dbName)
	var indexNames []string
	_ = c.post(ctx, "/v2/vectordb/indexes/list", map[string]any{
		"dbName":         dbTarget,
		"collectionName": collectionName,
	}, &indexNames)

	if len(indexNames) == 0 && len(fallback) > 0 {
		for _, idx := range fallback {
			if idx.IndexName != "" {
				indexNames = append(indexNames, idx.IndexName)
			}
		}
	}

	out := make([]MilvusIndexInfo, 0, len(indexNames))
	seen := map[string]bool{}
	for _, idxName := range indexNames {
		if idxName == "" || seen[idxName] {
			continue
		}
		seen[idxName] = true
		var raw json.RawMessage
		err := c.post(ctx, "/v2/vectordb/indexes/describe", map[string]any{
			"dbName":         dbTarget,
			"collectionName": collectionName,
			"indexName":      idxName,
		}, &raw)
		if err != nil || len(raw) == 0 {
			continue
		}
		var arr []map[string]any
		if json.Unmarshal(raw, &arr) == nil && len(arr) > 0 {
			for _, m := range arr {
				out = append(out, mapRawIndexInfo(idxName, m))
			}
			continue
		}
		var single map[string]any
		if json.Unmarshal(raw, &single) == nil && len(single) > 0 {
			out = append(out, mapRawIndexInfo(idxName, single))
		}
	}

	if len(out) == 0 && len(fallback) > 0 {
		for _, f := range fallback {
			out = append(out, MilvusIndexInfo{
				IndexName:  f.IndexName,
				FieldName:  f.FieldName,
				MetricType: f.MetricType,
			})
		}
	}
	return out
}

func mapRawIndexInfo(defaultName string, m map[string]any) MilvusIndexInfo {
	str := func(k string) string {
		if v, ok := m[k].(string); ok {
			return v
		}
		return ""
	}
	name := str("indexName")
	if name == "" {
		name = defaultName
	}
	return MilvusIndexInfo{
		IndexName:   name,
		FieldName:   str("fieldName"),
		IndexType:   str("indexType"),
		MetricType:  str("metricType"),
		IndexState:  str("indexState"),
		TotalRows:   parseFlexibleInt64(m["totalRows"]),
		IndexedRows: parseFlexibleInt64(m["indexedRows"]),
		PendingRows: parseFlexibleInt64(m["pendingRows"]),
	}
}

// GetCollectionDetail fetches complete schema, stats, load state, partitions, and indexes.
func (c *MilvusClient) GetCollectionDetail(ctx context.Context, dbName, collectionName string) (MilvusCollectionDetail, error) {
	dbTarget := c.resolveDB(dbName)
	var raw milvusRawDescribe
	if err := c.post(ctx, "/v2/vectordb/collections/describe", map[string]any{
		"dbName":         dbTarget,
		"collectionName": collectionName,
	}, &raw); err != nil {
		return MilvusCollectionDetail{}, err
	}

	detail := MilvusCollectionDetail{
		Database:           dbTarget,
		CollectionName:     raw.CollectionName,
		Description:        raw.Description,
		AutoID:             raw.AutoID,
		EnableDynamicField: raw.EnableDynamicField,
		ShardsNum:          raw.ShardsNum,
		LoadState:          normalizeLoadState(raw.Load),
		VectorFields:       []string{},
		Fields:             make([]MilvusFieldInfo, 0, len(raw.Fields)),
		Aliases:            raw.Aliases,
	}
	if detail.CollectionName == "" {
		detail.CollectionName = collectionName
	}

	for _, f := range raw.Fields {
		fi := MilvusFieldInfo{
			ID:           f.ID,
			Name:         f.Name,
			Type:         f.Type,
			PrimaryKey:   f.PrimaryKey,
			AutoID:       f.AutoID,
			Nullable:     f.Nullable,
			PartitionKey: f.PartitionKey,
			Description:  f.Description,
			IsVector:     isMilvusVectorType(f.Type),
		}
		if len(f.Params) > 0 {
			fi.Params = make(map[string]string, len(f.Params))
			for _, p := range f.Params {
				valStr := fmt.Sprint(p.Value)
				fi.Params[p.Key] = valStr
				switch p.Key {
				case "dim":
					fi.Dimension = parseFlexibleInt(p.Value)
				case "max_length":
					fi.MaxLength = parseFlexibleInt(p.Value)
				case "max_capacity":
					fi.MaxCapacity = parseFlexibleInt(p.Value)
				case "element_type":
					fi.ElementType = valStr
				}
			}
		}
		if fi.PrimaryKey {
			detail.PrimaryField = fi.Name
		}
		if fi.IsVector {
			detail.VectorFields = append(detail.VectorFields, fi.Name)
		}
		detail.Fields = append(detail.Fields, fi)
	}

	if rc, err := c.GetCollectionStats(ctx, dbTarget, collectionName); err == nil {
		detail.RowCount = rc
	}
	if ls, lp, err := c.GetLoadState(ctx, dbTarget, collectionName); err == nil && ls != "" {
		detail.LoadState = ls
		detail.LoadProgress = lp
	}
	if parts, err := c.ListPartitions(ctx, dbTarget, collectionName); err == nil {
		detail.Partitions = parts
	} else {
		detail.Partitions = []string{"_default"}
	}
	detail.Indexes = c.DescribeIndexes(ctx, dbTarget, collectionName, raw.Indexes)

	return detail, nil
}

// ToTableSchema converts MilvusCollectionDetail into standard TableSchema for RightInfoPane & common describe API.
func (d MilvusCollectionDetail) ToTableSchema() TableSchema {
	cols := make([]ColumnDef, 0, len(d.Fields))
	for i, f := range d.Fields {
		typeDisplay := f.Type
		if f.Dimension > 0 {
			typeDisplay = fmt.Sprintf("%s(%d)", f.Type, f.Dimension)
		} else if f.MaxLength > 0 {
			typeDisplay = fmt.Sprintf("%s(%d)", f.Type, f.MaxLength)
		}
		cols = append(cols, ColumnDef{
			Name:          f.Name,
			Type:          typeDisplay,
			Nullable:      f.Nullable,
			PrimaryKey:    f.PrimaryKey,
			AutoIncrement: f.AutoID,
			Comment:       f.Description,
			Ordinal:       i + 1,
		})
	}
	idxs := make([]IndexDef, 0, len(d.Indexes))
	for _, idx := range d.Indexes {
		label := idx.IndexName
		if idx.IndexType != "" || idx.MetricType != "" {
			label = fmt.Sprintf("%s [%s / %s]", idx.IndexName, idx.IndexType, idx.MetricType)
		}
		idxs = append(idxs, IndexDef{
			Name:    label,
			Columns: []string{idx.FieldName},
		})
	}

	prettyJSON, _ := json.MarshalIndent(d, "", "  ")
	var commentPtr *string
	if d.Description != "" {
		c := d.Description
		commentPtr = &c
	}
	return TableSchema{
		Database:    d.Database,
		Table:       d.CollectionName,
		Comment:     commentPtr,
		Columns:     cols,
		Indexes:     idxs,
		ForeignKeys: []ForeignKeyDef{},
		DDL:         string(prettyJSON),
	}
}

// LoadCollection loads the collection into Milvus memory.
func (c *MilvusClient) LoadCollection(ctx context.Context, dbName, collectionName string) error {
	return c.post(ctx, "/v2/vectordb/collections/load", map[string]any{
		"dbName":         c.resolveDB(dbName),
		"collectionName": collectionName,
	}, nil)
}

// ReleaseCollection releases the collection from Milvus memory.
func (c *MilvusClient) ReleaseCollection(ctx context.Context, dbName, collectionName string) error {
	return c.post(ctx, "/v2/vectordb/collections/release", map[string]any{
		"dbName":         c.resolveDB(dbName),
		"collectionName": collectionName,
	}, nil)
}

// DropCollection permanently deletes a Milvus collection.
func (c *MilvusClient) DropCollection(ctx context.Context, dbName, collectionName string) error {
	return c.post(ctx, "/v2/vectordb/collections/drop", map[string]any{
		"dbName":         c.resolveDB(dbName),
		"collectionName": collectionName,
	}, nil)
}

// MilvusCreateCollectionRequest creates a quick or custom collection via REST v2.
type MilvusCreateCollectionRequest struct {
	Database         string         `json:"database"`
	CollectionName   string         `json:"collectionName"`
	Dimension        int            `json:"dimension"`
	MetricType       string         `json:"metricType"`       // COSINE | L2 | IP
	PrimaryFieldName string         `json:"primaryFieldName"` // default: id
	VectorFieldName  string         `json:"vectorFieldName"`  // default: vector
	IDType           string         `json:"idType"`           // Int64 | VarChar
	AutoID           bool           `json:"autoID"`
	CustomPayload    map[string]any `json:"customPayload,omitempty"`
}

// CreateCollection creates a new Milvus collection.
func (c *MilvusClient) CreateCollection(ctx context.Context, req MilvusCreateCollectionRequest) error {
	dbTarget := c.resolveDB(req.Database)
	if len(req.CustomPayload) > 0 {
		payload := make(map[string]any, len(req.CustomPayload)+2)
		for k, v := range req.CustomPayload {
			payload[k] = v
		}
		if _, ok := payload["dbName"]; !ok {
			payload["dbName"] = dbTarget
		}
		if _, ok := payload["collectionName"]; !ok && req.CollectionName != "" {
			payload["collectionName"] = req.CollectionName
		}
		return c.post(ctx, "/v2/vectordb/collections/create", payload, nil)
	}

	if strings.TrimSpace(req.CollectionName) == "" {
		return fmt.Errorf("collectionName 不能为空")
	}
	if req.Dimension <= 0 {
		return fmt.Errorf("向量维度 dimension 必须大于 0")
	}
	metric := strings.ToUpper(strings.TrimSpace(req.MetricType))
	if metric == "" {
		metric = "COSINE"
	}
	pkName := strings.TrimSpace(req.PrimaryFieldName)
	if pkName == "" {
		pkName = "id"
	}
	vecName := strings.TrimSpace(req.VectorFieldName)
	if vecName == "" {
		vecName = "vector"
	}
	idType := strings.TrimSpace(req.IDType)
	if idType == "" {
		idType = "Int64"
	}

	payload := map[string]any{
		"dbName":           dbTarget,
		"collectionName":   strings.TrimSpace(req.CollectionName),
		"dimension":        req.Dimension,
		"metricType":       metric,
		"primaryFieldName": pkName,
		"vectorFieldName":  vecName,
		"idType":           idType,
		"autoID":           req.AutoID,
	}
	return c.post(ctx, "/v2/vectordb/collections/create", payload, nil)
}

// MilvusQueryRequest queries entities using a Milvus boolean filter expression.
type MilvusQueryRequest struct {
	Database       string   `json:"database"`
	CollectionName string   `json:"collectionName"`
	Filter         string   `json:"filter"`
	OutputFields   []string `json:"outputFields,omitempty"`
	PartitionNames []string `json:"partitionNames,omitempty"`
	Limit          int      `json:"limit"`
	Offset         int      `json:"offset"`
}

// MilvusEntityResult holds query or search results.
type MilvusEntityResult struct {
	Rows       []map[string]any `json:"rows"`
	RowCount   int              `json:"rowCount"`
	DurationMs int64            `json:"durationMs"`
}

// QueryEntities executes POST /v2/vectordb/entities/query.
func (c *MilvusClient) QueryEntities(ctx context.Context, req MilvusQueryRequest) (MilvusEntityResult, error) {
	start := time.Now()
	limit := req.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 1000 {
		limit = 1000
	}
	offset := req.Offset
	if offset < 0 {
		offset = 0
	}

	payload := map[string]any{
		"dbName":         c.resolveDB(req.Database),
		"collectionName": req.CollectionName,
		"filter":         strings.TrimSpace(req.Filter),
		"limit":          limit,
		"offset":         offset,
	}
	if len(req.OutputFields) > 0 {
		payload["outputFields"] = req.OutputFields
	} else {
		payload["outputFields"] = []string{"*"}
	}
	if len(req.PartitionNames) > 0 {
		payload["partitionNames"] = req.PartitionNames
	}

	var rows []map[string]any
	if err := c.post(ctx, "/v2/vectordb/entities/query", payload, &rows); err != nil {
		return MilvusEntityResult{}, err
	}
	if rows == nil {
		rows = []map[string]any{}
	}
	return MilvusEntityResult{
		Rows:       rows,
		RowCount:   len(rows),
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

// MilvusSearchRequest performs ANN vector similarity search via REST v2.
type MilvusSearchRequest struct {
	Database       string         `json:"database"`
	CollectionName string         `json:"collectionName"`
	AnnsField      string         `json:"annsField"`
	Vector         []float64      `json:"vector"`
	Limit          int            `json:"limit"`
	Offset         int            `json:"offset"`
	Filter         string         `json:"filter"`
	OutputFields   []string       `json:"outputFields,omitempty"`
	PartitionNames []string       `json:"partitionNames,omitempty"`
	SearchParams   map[string]any `json:"searchParams,omitempty"`
}

// SearchEntities executes POST /v2/vectordb/entities/search.
func (c *MilvusClient) SearchEntities(ctx context.Context, req MilvusSearchRequest) (MilvusEntityResult, error) {
	start := time.Now()
	if len(req.Vector) == 0 {
		return MilvusEntityResult{}, fmt.Errorf("检索向量不能为空")
	}
	limit := req.Limit
	if limit <= 0 {
		limit = 10
	}
	if limit > 500 {
		limit = 500
	}

	payload := map[string]any{
		"dbName":         c.resolveDB(req.Database),
		"collectionName": req.CollectionName,
		"data":           [][]float64{req.Vector},
		"limit":          limit,
	}
	if strings.TrimSpace(req.AnnsField) != "" {
		payload["annsField"] = strings.TrimSpace(req.AnnsField)
	}
	if req.Offset > 0 {
		payload["offset"] = req.Offset
	}
	if strings.TrimSpace(req.Filter) != "" {
		payload["filter"] = strings.TrimSpace(req.Filter)
	}
	if len(req.OutputFields) > 0 {
		payload["outputFields"] = req.OutputFields
	} else {
		payload["outputFields"] = []string{"*"}
	}
	if len(req.PartitionNames) > 0 {
		payload["partitionNames"] = req.PartitionNames
	}
	if len(req.SearchParams) > 0 {
		payload["searchParams"] = req.SearchParams
	}

	var rows []map[string]any
	if err := c.post(ctx, "/v2/vectordb/entities/search", payload, &rows); err != nil {
		return MilvusEntityResult{}, err
	}
	if rows == nil {
		rows = []map[string]any{}
	}
	return MilvusEntityResult{
		Rows:       rows,
		RowCount:   len(rows),
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

// MilvusInsertRequest inserts or upserts JSON entities into a collection.
type MilvusInsertRequest struct {
	Database       string           `json:"database"`
	CollectionName string           `json:"collectionName"`
	PartitionName  string           `json:"partitionName,omitempty"`
	Upsert         bool             `json:"upsert"`
	Data           []map[string]any `json:"data"`
}

// InsertEntities executes POST /v2/vectordb/entities/insert or /upsert.
func (c *MilvusClient) InsertEntities(ctx context.Context, req MilvusInsertRequest) (int64, error) {
	if len(req.Data) == 0 {
		return 0, fmt.Errorf("插入数据不能为空")
	}
	payload := map[string]any{
		"dbName":         c.resolveDB(req.Database),
		"collectionName": req.CollectionName,
		"data":           req.Data,
	}
	if strings.TrimSpace(req.PartitionName) != "" {
		payload["partitionName"] = strings.TrimSpace(req.PartitionName)
	}
	endpoint := "/v2/vectordb/entities/insert"
	if req.Upsert {
		endpoint = "/v2/vectordb/entities/upsert"
	}
	var res map[string]any
	if err := c.post(ctx, endpoint, payload, &res); err != nil {
		return 0, err
	}
	if cnt := parseFlexibleInt64(res["insertCount"]); cnt > 0 {
		return cnt, nil
	}
	if cnt := parseFlexibleInt64(res["upsertCount"]); cnt > 0 {
		return cnt, nil
	}
	return int64(len(req.Data)), nil
}

// MilvusDeleteRequest deletes entities matching a filter expression.
type MilvusDeleteRequest struct {
	Database       string `json:"database"`
	CollectionName string `json:"collectionName"`
	PartitionName  string `json:"partitionName,omitempty"`
	Filter         string `json:"filter"`
}

// DeleteEntities executes POST /v2/vectordb/entities/delete.
func (c *MilvusClient) DeleteEntities(ctx context.Context, req MilvusDeleteRequest) error {
	if strings.TrimSpace(req.Filter) == "" {
		return fmt.Errorf("删除条件 filter 不能为空（如 id in [1, 2]）")
	}
	payload := map[string]any{
		"dbName":         c.resolveDB(req.Database),
		"collectionName": req.CollectionName,
		"filter":         strings.TrimSpace(req.Filter),
	}
	if strings.TrimSpace(req.PartitionName) != "" {
		payload["partitionName"] = strings.TrimSpace(req.PartitionName)
	}
	return c.post(ctx, "/v2/vectordb/entities/delete", payload, nil)
}

// QueryTableDataMilvus adapts standard TableDataRequest to Milvus query API so shared views & AI tools work seamlessly.
func (c *MilvusClient) QueryTableDataMilvus(ctx context.Context, req TableDataRequest, maxRows int) (QueryResult, error) {
	detail, err := c.GetCollectionDetail(ctx, req.Database, req.Table)
	if err != nil {
		return QueryResult{}, err
	}

	pageSize := req.PageSize
	if pageSize <= 0 {
		pageSize = 50
	}
	if maxRows > 0 && pageSize > maxRows {
		pageSize = maxRows
	}
	page := req.Page
	if page <= 0 {
		page = 1
	}
	offset := (page - 1) * pageSize

	filterExpr := buildMilvusFilterExpr(req.Filters, detail.Fields)
	outputFields := make([]string, 0, len(detail.Fields))
	for _, f := range detail.Fields {
		// Exclude heavy vector arrays in generic SQL-style table preview
		if !f.IsVector {
			outputFields = append(outputFields, f.Name)
		}
	}
	if len(outputFields) == 0 {
		outputFields = []string{"*"}
	}

	res, err := c.QueryEntities(ctx, MilvusQueryRequest{
		Database:       req.Database,
		CollectionName: req.Table,
		Filter:         filterExpr,
		OutputFields:   outputFields,
		Limit:          pageSize,
		Offset:         offset,
	})
	if err != nil {
		return QueryResult{}, err
	}

	cols := make([]ColumnMeta, 0, len(detail.Fields))
	colNames := make([]string, 0, len(detail.Fields))
	seen := map[string]bool{}
	for _, f := range detail.Fields {
		if f.IsVector {
			continue
		}
		cols = append(cols, ColumnMeta{Name: f.Name, Type: f.Type, Nullable: f.Nullable})
		colNames = append(colNames, f.Name)
		seen[f.Name] = true
	}
	// Include any dynamic fields returned by Milvus
	for _, row := range res.Rows {
		for k := range row {
			if !seen[k] {
				seen[k] = true
				cols = append(cols, ColumnMeta{Name: k, Type: "Dynamic", Nullable: true})
				colNames = append(colNames, k)
			}
		}
	}

	matrix := make([][]any, 0, len(res.Rows))
	for _, row := range res.Rows {
		r := make([]any, len(colNames))
		for i, name := range colNames {
			v := row[name]
			if m, ok := v.(map[string]any); ok {
				b, _ := json.Marshal(m)
				r[i] = string(b)
			} else if arr, ok := v.([]any); ok {
				b, _ := json.Marshal(arr)
				r[i] = string(b)
			} else {
				r[i] = v
			}
		}
		matrix = append(matrix, r)
	}

	total := detail.RowCount
	var pks []string
	if detail.PrimaryField != "" {
		pks = []string{detail.PrimaryField}
	}
	return QueryResult{
		Columns:     cols,
		Rows:        matrix,
		RowCount:    len(matrix),
		TotalCount:  &total,
		DurationMs:  res.DurationMs,
		PrimaryKeys: pks,
		Statement:   filterExpr,
	}, nil
}

func buildMilvusFilterExpr(filters []FilterCondition, fields []MilvusFieldInfo) string {
	if len(filters) == 0 {
		return ""
	}
	fieldTypeMap := map[string]string{}
	for _, f := range fields {
		fieldTypeMap[f.Name] = strings.ToLower(f.Type)
	}
	parts := make([]string, 0, len(filters))
	for _, flt := range filters {
		col := strings.TrimSpace(flt.Column)
		if col == "" {
			continue
		}
		op := strings.ToUpper(strings.TrimSpace(flt.Operator))
		val := strings.TrimSpace(flt.Value)
		ft := fieldTypeMap[col]
		isStr := ft == "varchar" || ft == "string"

		formatVal := func(v string) string {
			if isStr {
				escaped := strings.ReplaceAll(v, `"`, `\"`)
				return `"` + escaped + `"`
			}
			return v
		}

		switch op {
		case "=", "==":
			parts = append(parts, fmt.Sprintf("%s == %s", col, formatVal(val)))
		case "!=", "<>":
			parts = append(parts, fmt.Sprintf("%s != %s", col, formatVal(val)))
		case ">", ">=", "<", "<=":
			parts = append(parts, fmt.Sprintf("%s %s %s", col, op, formatVal(val)))
		case "LIKE":
			escaped := strings.ReplaceAll(val, `"`, `\"`)
			parts = append(parts, fmt.Sprintf(`%s like "%s"`, col, escaped))
		case "IS NULL":
			parts = append(parts, fmt.Sprintf("%s is null", col))
		case "IS NOT NULL":
			parts = append(parts, fmt.Sprintf("%s is not null", col))
		}
	}
	return strings.Join(parts, " and ")
}
