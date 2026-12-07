package db

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"
)

func newMockMilvusServer(t *testing.T) (*httptest.Server, *MilvusClient) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer root:Milvus" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"code":401,"message":"unauthorized"}`))
			return
		}
		var reqBody map[string]any
		_ = json.NewDecoder(r.Body).Decode(&reqBody)

		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/v2/vectordb/databases/list":
			_, _ = w.Write([]byte(`{"code":0,"data":["default","rag_kb"]}`))
		case "/v2/vectordb/collections/list":
			_, _ = w.Write([]byte(`{"code":0,"data":["docs_chunks"]}`))
		case "/v2/vectordb/collections/describe":
			_, _ = w.Write([]byte(`{
				"code":0,
				"data":{
					"collectionName":"docs_chunks",
					"description":"RAG knowledge chunks",
					"autoId":false,
					"enableDynamicField":true,
					"shardsNum":2,
					"load":"LoadStateLoaded",
					"fields":[
						{"id":100,"name":"id","type":"Int64","primaryKey":true,"autoId":false,"description":"pk"},
						{"id":101,"name":"title","type":"VarChar","params":[{"key":"max_length","value":"512"}]},
						{"id":102,"name":"embedding","type":"FloatVector","params":[{"key":"dim","value":"4"}]}
					],
					"indexes":[{"indexName":"idx_emb","fieldName":"embedding","metricType":"COSINE"}]
				}
			}`))
		case "/v2/vectordb/collections/get_stats":
			_, _ = w.Write([]byte(`{"code":0,"data":{"rowCount":"42"}}`))
		case "/v2/vectordb/collections/get_load_state":
			_, _ = w.Write([]byte(`{"code":0,"data":{"loadState":"LoadStateLoaded","loadProgress":100}}`))
		case "/v2/vectordb/partitions/list":
			_, _ = w.Write([]byte(`{"code":0,"data":["_default","p2026"]}`))
		case "/v2/vectordb/indexes/list":
			_, _ = w.Write([]byte(`{"code":0,"data":["idx_emb"]}`))
		case "/v2/vectordb/indexes/describe":
			_, _ = w.Write([]byte(`{"code":0,"data":[{"fieldName":"embedding","indexName":"idx_emb","indexType":"HNSW","metricType":"COSINE","indexState":"Finished","totalRows":42,"indexedRows":42}]}`))
		case "/v2/vectordb/entities/query":
			_, _ = w.Write([]byte(`{"code":0,"data":[{"id":1,"title":"hello milvus","embedding":[0.1,0.2,0.3,0.4]}]}`))
		case "/v2/vectordb/entities/search":
			_, _ = w.Write([]byte(`{"code":0,"data":[{"id":1,"distance":0.985,"title":"hello milvus"}]}`))
		case "/v2/vectordb/collections/load",
			"/v2/vectordb/collections/release",
			"/v2/vectordb/collections/create",
			"/v2/vectordb/collections/drop",
			"/v2/vectordb/entities/delete":
			_, _ = w.Write([]byte(`{"code":0,"data":{}}`))
		case "/v2/vectordb/entities/insert":
			_, _ = w.Write([]byte(`{"code":0,"data":{"insertCount":1}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"code":404,"message":"not found"}`))
		}
	}))

	u, err := url.Parse(srv.URL)
	if err != nil {
		t.Fatalf("parse mock server url: %v", err)
	}
	port, _ := strconv.Atoi(u.Port())
	cfg := ConnectionConfig{
		Engine:   EngineMilvus,
		Host:     u.Hostname(),
		Port:     port,
		Database: "default",
		Username: "root",
		Password: "Milvus",
	}
	client := NewMilvusClient(cfg, u.Hostname(), port)
	return srv, client
}

func TestMilvusClientRestV2(t *testing.T) {
	srv, client := newMockMilvusServer(t)
	defer srv.Close()
	defer client.Close()

	ctx := context.Background()

	if err := client.Ping(ctx); err != nil {
		t.Fatalf("Ping failed: %v", err)
	}

	dbs, err := client.ListDatabases(ctx)
	if err != nil || len(dbs) != 2 {
		t.Fatalf("ListDatabases = %v, err = %v", dbs, err)
	}

	objs, err := client.ListCollections(ctx, "default")
	if err != nil || len(objs) != 1 || objs[0].Name != "docs_chunks" {
		t.Fatalf("ListCollections = %+v, err = %v", objs, err)
	}
	if objs[0].RowEstimate == nil || *objs[0].RowEstimate != 42 {
		t.Fatalf("expected rowEstimate 42, got %+v", objs[0].RowEstimate)
	}
	if objs[0].Engine != "Loaded" {
		t.Fatalf("expected load state Loaded, got %q", objs[0].Engine)
	}

	detail, err := client.GetCollectionDetail(ctx, "default", "docs_chunks")
	if err != nil {
		t.Fatalf("GetCollectionDetail failed: %v", err)
	}
	if detail.RowCount != 42 || detail.PrimaryField != "id" || len(detail.VectorFields) != 1 || detail.VectorFields[0] != "embedding" {
		t.Fatalf("unexpected detail: %+v", detail)
	}
	if detail.Fields[2].Dimension != 4 || detail.Indexes[0].IndexType != "HNSW" {
		t.Fatalf("unexpected field/index metadata: fields=%+v indexes=%+v", detail.Fields, detail.Indexes)
	}

	schema := detail.ToTableSchema()
	if len(schema.Columns) != 3 || schema.Columns[2].Type != "FloatVector(4)" {
		t.Fatalf("unexpected TableSchema: %+v", schema)
	}

	qRes, err := client.QueryEntities(ctx, MilvusQueryRequest{
		Database:       "default",
		CollectionName: "docs_chunks",
		Filter:         "id > 0",
		Limit:          10,
	})
	if err != nil || qRes.RowCount != 1 {
		t.Fatalf("QueryEntities = %+v, err = %v", qRes, err)
	}

	sRes, err := client.SearchEntities(ctx, MilvusSearchRequest{
		Database:       "default",
		CollectionName: "docs_chunks",
		AnnsField:      "embedding",
		Vector:         []float64{0.1, 0.2, 0.3, 0.4},
		Limit:          5,
	})
	if err != nil || sRes.RowCount != 1 {
		t.Fatalf("SearchEntities = %+v, err = %v", sRes, err)
	}

	inserted, err := client.InsertEntities(ctx, MilvusInsertRequest{
		Database:       "default",
		CollectionName: "docs_chunks",
		Data:           []map[string]any{{"id": 2, "title": "new", "embedding": []float64{0.5, 0.5, 0.5, 0.5}}},
	})
	if err != nil || inserted != 1 {
		t.Fatalf("InsertEntities = %d, err = %v", inserted, err)
	}

	if err := client.DeleteEntities(ctx, MilvusDeleteRequest{
		Database:       "default",
		CollectionName: "docs_chunks",
		Filter:         "id in [2]",
	}); err != nil {
		t.Fatalf("DeleteEntities failed: %v", err)
	}

	if err := client.LoadCollection(ctx, "default", "docs_chunks"); err != nil {
		t.Fatalf("LoadCollection failed: %v", err)
	}
	if err := client.ReleaseCollection(ctx, "default", "docs_chunks"); err != nil {
		t.Fatalf("ReleaseCollection failed: %v", err)
	}
	if err := client.CreateCollection(ctx, MilvusCreateCollectionRequest{
		Database:       "default",
		CollectionName: "test_new",
		Dimension:      768,
		MetricType:     "COSINE",
	}); err != nil {
		t.Fatalf("CreateCollection failed: %v", err)
	}
	if err := client.DropCollection(ctx, "default", "test_new"); err != nil {
		t.Fatalf("DropCollection failed: %v", err)
	}
}
