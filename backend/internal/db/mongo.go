package db

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"
)

// MongoCapabilities describes the MongoDB engine capabilities.
func MongoCapabilities() EngineCapabilities {
	return EngineCapabilities{
		Engine:              EngineMongoDB,
		DefaultPort:         27017,
		SupportsSchemas:     false,
		SupportsSSH:         true,
		SupportsAlterColumn: false,
		SupportsForeignKeys: false,
		DataTypes: []string{
			"String", "Int32", "Int64", "Double", "Decimal128",
			"Boolean", "Date", "ObjectId", "Object", "Array", "Binary", "Null",
		},
	}
}

// MongoClient wraps the pure-Go official MongoDB driver (v1.15.x, Go 1.20 / Win7 compatible).
type MongoClient struct {
	client    *mongo.Client
	defaultDB string
}

func NewMongoClient(ctx context.Context, cfg ConnectionConfig, targetHost string, targetPort int) (*MongoClient, error) {
	if targetPort <= 0 {
		targetPort = 27017
	}
	u := &url.URL{
		Scheme: "mongodb",
		Host:   net.JoinHostPort(strings.TrimSpace(targetHost), strconv.Itoa(targetPort)),
		Path:   "/",
	}
	if cfg.Username != "" || cfg.Password != "" {
		u.User = url.UserPassword(cfg.Username, cfg.Password)
	}
	q := u.Query()
	// Direct connection is vital when traversing SSH tunnels or Docker NAT port mapping
	q.Set("directConnection", "true")
	if cfg.Username != "" {
		authSource := strings.TrimSpace(cfg.Database)
		if authSource == "" {
			authSource = "admin"
		}
		q.Set("authSource", authSource)
	}
	u.RawQuery = q.Encode()

	opts := options.Client().
		ApplyURI(u.String()).
		SetDirect(true).
		SetConnectTimeout(10 * time.Second).
		SetServerSelectionTimeout(10 * time.Second)

	ssl := strings.ToLower(strings.TrimSpace(cfg.SSLMode))
	if ssl == "require" || ssl == "verify-full" || ssl == "true" {
		opts.SetTLSConfig(&tls.Config{
			InsecureSkipVerify: cfg.TrustServerCer || ssl == "require", //nolint:gosec
		})
	}

	connectCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	client, err := mongo.Connect(connectCtx, opts)
	if err != nil {
		return nil, fmt.Errorf("connect mongodb: %w", err)
	}

	defaultDB := strings.TrimSpace(cfg.Database)
	if defaultDB == "" {
		defaultDB = "test"
	}
	return &MongoClient{
		client:    client,
		defaultDB: defaultDB,
	}, nil
}

func (c *MongoClient) Close() {
	if c != nil && c.client != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = c.client.Disconnect(ctx)
	}
}

func (c *MongoClient) resolveDB(dbName string) string {
	dbName = strings.TrimSpace(dbName)
	if dbName == "" {
		return c.defaultDB
	}
	return dbName
}

func (c *MongoClient) Ping(ctx context.Context) error {
	return c.client.Ping(ctx, nil)
}

func (c *MongoClient) ListDatabases(ctx context.Context) ([]string, error) {
	names, err := c.client.ListDatabaseNames(ctx, bson.D{})
	if err != nil {
		// Graceful fallback if user only has permission on their target database
		if c.defaultDB != "" {
			if _, colErr := c.client.Database(c.defaultDB).ListCollectionNames(ctx, bson.D{}); colErr == nil {
				return []string{c.defaultDB}, nil
			}
		}
		return nil, err
	}
	sort.Strings(names)
	return names, nil
}

func (c *MongoClient) ListCollections(ctx context.Context, dbName string) ([]DatabaseObject, error) {
	targetDB := c.resolveDB(dbName)
	names, err := c.client.Database(targetDB).ListCollectionNames(ctx, bson.D{})
	if err != nil {
		return nil, err
	}
	sort.Strings(names)
	objs := make([]DatabaseObject, 0, len(names))
	enrich := len(names) <= 30
	for _, name := range names {
		obj := DatabaseObject{
			Name: name,
			Type: "COLLECTION",
		}
		if enrich {
			if cnt, cntErr := c.client.Database(targetDB).Collection(name).EstimatedDocumentCount(ctx); cntErr == nil {
				v := cnt
				obj.RowEstimate = &v
			}
		}
		objs = append(objs, obj)
	}
	return objs, nil
}

type MongoIndexInfo struct {
	Name   string `json:"name"`
	Keys   string `json:"keys"`
	Unique bool   `json:"unique"`
}

type MongoCollectionInfo struct {
	Database       string           `json:"database"`
	CollectionName string           `json:"collectionName"`
	DocumentCount  int64            `json:"documentCount"`
	Indexes        []MongoIndexInfo `json:"indexes"`
	SampleFields   []string         `json:"sampleFields"`
}

func (c *MongoClient) GetCollectionInfo(ctx context.Context, dbName, colName string) (MongoCollectionInfo, error) {
	targetDB := c.resolveDB(dbName)
	col := c.client.Database(targetDB).Collection(colName)
	info := MongoCollectionInfo{
		Database:       targetDB,
		CollectionName: colName,
		Indexes:        []MongoIndexInfo{},
		SampleFields:   []string{},
	}

	if cnt, err := col.EstimatedDocumentCount(ctx); err == nil {
		info.DocumentCount = cnt
	}

	if cur, err := col.Indexes().List(ctx); err == nil {
		defer cur.Close(ctx)
		for cur.Next(ctx) {
			var raw bson.M
			if cur.Decode(&raw) == nil {
				idx := MongoIndexInfo{
					Name: fmt.Sprint(raw["name"]),
				}
				if u, ok := raw["unique"].(bool); ok {
					idx.Unique = u
				}
				if keyDoc, ok := raw["key"]; ok {
					if b, mErr := bson.MarshalExtJSON(keyDoc, false, false); mErr == nil {
						idx.Keys = string(b)
					}
				}
				info.Indexes = append(info.Indexes, idx)
			}
		}
	}

	// Sample first 15 docs to infer common field names
	if cur, err := col.Find(ctx, bson.D{}, options.Find().SetLimit(15)); err == nil {
		defer cur.Close(ctx)
		seen := map[string]bool{}
		for cur.Next(ctx) {
			var doc bson.M
			if cur.Decode(&doc) == nil {
				for k := range doc {
					if !seen[k] {
						seen[k] = true
						info.SampleFields = append(info.SampleFields, k)
					}
				}
			}
		}
		sort.Strings(info.SampleFields)
	}

	return info, nil
}

func (info MongoCollectionInfo) ToTableSchema() TableSchema {
	cols := make([]ColumnDef, 0, len(info.SampleFields))
	for i, f := range info.SampleFields {
		cols = append(cols, ColumnDef{
			Name:       f,
			Type:       "BSON",
			Nullable:   f != "_id",
			PrimaryKey: f == "_id",
			Ordinal:    i + 1,
		})
	}
	idxs := make([]IndexDef, 0, len(info.Indexes))
	for _, idx := range info.Indexes {
		idxs = append(idxs, IndexDef{
			Name:    idx.Name,
			Columns: []string{idx.Keys},
			Unique:  idx.Unique,
			Primary: idx.Name == "_id_",
		})
	}
	pretty, _ := json.MarshalIndent(info, "", "  ")
	return TableSchema{
		Database:    info.Database,
		Table:       info.CollectionName,
		Columns:     cols,
		Indexes:     idxs,
		ForeignKeys: []ForeignKeyDef{},
		DDL:         string(pretty),
	}
}

type MongoFindRequest struct {
	Database       string `json:"database"`
	CollectionName string `json:"collectionName"`
	Filter         string `json:"filter"`     // JSON object string, default "{}"
	Sort           string `json:"sort"`       // JSON object string, optional
	Projection     string `json:"projection"` // JSON object string, optional
	Page           int    `json:"page"`
	PageSize       int    `json:"pageSize"`
}

type MongoQueryResult struct {
	Documents  []json.RawMessage `json:"documents"`
	TotalCount int64             `json:"totalCount"`
	RowCount   int               `json:"rowCount"`
	DurationMs int64             `json:"durationMs"`
}

func parseBSONObject(raw string, defaultEmpty bool) (bson.D, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		if defaultEmpty {
			return bson.D{}, nil
		}
		return nil, nil
	}
	var doc bson.D
	if err := bson.UnmarshalExtJSON([]byte(trimmed), false, &doc); err != nil {
		return nil, fmt.Errorf("JSON 语法错误: %w", err)
	}
	return doc, nil
}

func (c *MongoClient) FindDocuments(ctx context.Context, req MongoFindRequest) (MongoQueryResult, error) {
	start := time.Now()
	targetDB := c.resolveDB(req.Database)
	col := c.client.Database(targetDB).Collection(req.CollectionName)

	filterDoc, err := parseBSONObject(req.Filter, true)
	if err != nil {
		return MongoQueryResult{}, fmt.Errorf("filter %w", err)
	}
	sortDoc, err := parseBSONObject(req.Sort, false)
	if err != nil {
		return MongoQueryResult{}, fmt.Errorf("sort %w", err)
	}
	projDoc, err := parseBSONObject(req.Projection, false)
	if err != nil {
		return MongoQueryResult{}, fmt.Errorf("projection %w", err)
	}

	pageSize := req.PageSize
	if pageSize <= 0 {
		pageSize = 20
	}
	if pageSize > 200 {
		pageSize = 200
	}
	page := req.Page
	if page <= 0 {
		page = 1
	}

	findOpts := options.Find().SetLimit(int64(pageSize)).SetSkip(int64((page - 1) * pageSize))
	if len(sortDoc) > 0 {
		findOpts.SetSort(sortDoc)
	}
	if len(projDoc) > 0 {
		findOpts.SetProjection(projDoc)
	}

	var total int64
	if len(filterDoc) == 0 {
		total, _ = col.EstimatedDocumentCount(ctx)
	} else {
		total, _ = col.CountDocuments(ctx, filterDoc)
	}

	cur, err := col.Find(ctx, filterDoc, findOpts)
	if err != nil {
		return MongoQueryResult{}, err
	}
	defer cur.Close(ctx)

	docs := make([]json.RawMessage, 0, pageSize)
	for cur.Next(ctx) {
		rawBytes, mErr := bson.MarshalExtJSON(cur.Current, false, false)
		if mErr != nil {
			continue
		}
		docs = append(docs, json.RawMessage(rawBytes))
	}
	if err := cur.Err(); err != nil {
		return MongoQueryResult{}, err
	}

	return MongoQueryResult{
		Documents:  docs,
		TotalCount: total,
		RowCount:   len(docs),
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (c *MongoClient) Aggregate(ctx context.Context, dbName, colName, pipelineJSON string) (MongoQueryResult, error) {
	start := time.Now()
	trimmed := strings.TrimSpace(pipelineJSON)
	if trimmed == "" {
		return MongoQueryResult{}, errors.New("聚合管道 pipeline JSON 不能为空")
	}
	var rawStages []json.RawMessage
	if err := json.Unmarshal([]byte(trimmed), &rawStages); err != nil {
		return MongoQueryResult{}, fmt.Errorf("pipeline 必须是 JSON 数组: %w", err)
	}
	pipeline := make(mongo.Pipeline, 0, len(rawStages))
	for i, stageRaw := range rawStages {
		var stage bson.D
		if err := bson.UnmarshalExtJSON(stageRaw, false, &stage); err != nil {
			return MongoQueryResult{}, fmt.Errorf("第 %d 个聚合阶段 JSON 解析失败: %w", i+1, err)
		}
		pipeline = append(pipeline, stage)
	}

	col := c.client.Database(c.resolveDB(dbName)).Collection(colName)
	cur, err := col.Aggregate(ctx, pipeline)
	if err != nil {
		return MongoQueryResult{}, err
	}
	defer cur.Close(ctx)

	docs := make([]json.RawMessage, 0)
	for cur.Next(ctx) {
		rawBytes, mErr := bson.MarshalExtJSON(cur.Current, false, false)
		if mErr != nil {
			continue
		}
		docs = append(docs, json.RawMessage(rawBytes))
		if len(docs) >= 500 {
			break
		}
	}
	return MongoQueryResult{
		Documents:  docs,
		TotalCount: int64(len(docs)),
		RowCount:   len(docs),
		DurationMs: time.Since(start).Milliseconds(),
	}, nil
}

func (c *MongoClient) InsertDocuments(ctx context.Context, dbName, colName, payloadJSON string) (int64, error) {
	trimmed := strings.TrimSpace(payloadJSON)
	if trimmed == "" {
		return 0, errors.New("文档 JSON 不能为空")
	}
	col := c.client.Database(c.resolveDB(dbName)).Collection(colName)

	if strings.HasPrefix(trimmed, "[") {
		var rawItems []json.RawMessage
		if err := json.Unmarshal([]byte(trimmed), &rawItems); err != nil {
			return 0, fmt.Errorf("文档数组 JSON 解析失败: %w", err)
		}
		if len(rawItems) == 0 {
			return 0, errors.New("文档数组不能为空")
		}
		docs := make([]any, 0, len(rawItems))
		for i, item := range rawItems {
			var doc bson.D
			if err := bson.UnmarshalExtJSON(item, false, &doc); err != nil {
				return 0, fmt.Errorf("第 %d 条文档 JSON 解析失败: %w", i+1, err)
			}
			docs = append(docs, doc)
		}
		res, err := col.InsertMany(ctx, docs)
		if err != nil {
			return 0, err
		}
		return int64(len(res.InsertedIDs)), nil
	}

	var doc bson.D
	if err := bson.UnmarshalExtJSON([]byte(trimmed), false, &doc); err != nil {
		return 0, fmt.Errorf("文档 JSON 解析失败: %w", err)
	}
	if _, err := col.InsertOne(ctx, doc); err != nil {
		return 0, err
	}
	return 1, nil
}

func (c *MongoClient) ReplaceDocument(ctx context.Context, dbName, colName, filterJSON, replacementJSON string) (int64, error) {
	filterDoc, err := parseBSONObject(filterJSON, false)
	if err != nil || len(filterDoc) == 0 {
		return 0, errors.New("必须提供有效的定位条件（如 {\"_id\": ...}）")
	}
	var replacement bson.D
	if err := bson.UnmarshalExtJSON([]byte(strings.TrimSpace(replacementJSON)), false, &replacement); err != nil {
		return 0, fmt.Errorf("替换文档 JSON 解析失败: %w", err)
	}
	col := c.client.Database(c.resolveDB(dbName)).Collection(colName)
	res, err := col.ReplaceOne(ctx, filterDoc, replacement)
	if err != nil {
		return 0, err
	}
	return res.ModifiedCount, nil
}

func (c *MongoClient) DeleteDocuments(ctx context.Context, dbName, colName, filterJSON string, deleteMany bool) (int64, error) {
	filterDoc, err := parseBSONObject(filterJSON, false)
	if err != nil || len(filterDoc) == 0 {
		return 0, errors.New("删除条件 filter 不能为空")
	}
	col := c.client.Database(c.resolveDB(dbName)).Collection(colName)
	if deleteMany {
		res, err := col.DeleteMany(ctx, filterDoc)
		if err != nil {
			return 0, err
		}
		return res.DeletedCount, nil
	}
	res, err := col.DeleteOne(ctx, filterDoc)
	if err != nil {
		return 0, err
	}
	return res.DeletedCount, nil
}

func (c *MongoClient) CreateCollection(ctx context.Context, dbName, colName string) error {
	if strings.TrimSpace(colName) == "" {
		return errors.New("集合名称不能为空")
	}
	return c.client.Database(c.resolveDB(dbName)).CreateCollection(ctx, strings.TrimSpace(colName))
}

func (c *MongoClient) DropCollection(ctx context.Context, dbName, colName string) error {
	if strings.TrimSpace(colName) == "" {
		return errors.New("集合名称不能为空")
	}
	return c.client.Database(c.resolveDB(dbName)).Collection(strings.TrimSpace(colName)).Drop(ctx)
}
