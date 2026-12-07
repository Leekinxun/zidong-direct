package db

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

func TestElasticsearchHTTPClient(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/":
			_, _ = w.Write([]byte(`{"cluster_name":"weknora-es","version":{"number":"8.14.0"}}`))
		case strings.HasPrefix(r.URL.Path, "/_cat/indices"):
			_, _ = w.Write([]byte(`[{"index":"kb_docs","health":"green","status":"open","docs.count":"128","store.size":"4mb"}]`))
		case r.URL.Path == "/kb_docs/_count":
			_, _ = w.Write([]byte(`{"count":128}`))
		case r.URL.Path == "/kb_docs/_mapping":
			_, _ = w.Write([]byte(`{"kb_docs":{"mappings":{"properties":{"title":{"type":"text","analyzer":"ik_max_word"},"embedding":{"type":"dense_vector","dims":1024}}}}}`))
		case r.URL.Path == "/kb_docs/_settings":
			_, _ = w.Write([]byte(`{"kb_docs":{"settings":{"index":{"number_of_shards":"1"}}}}`))
		case r.URL.Path == "/kb_docs/_search":
			_, _ = w.Write([]byte(`{"took":5,"hits":{"total":{"value":1},"hits":[{"_id":"doc-1","_index":"kb_docs","_score":1.5,"_source":{"title":"WeKnora Guide"}}]}}`))
		default:
			_, _ = w.Write([]byte(`{"_id":"doc-2","result":"created"}`))
		}
	}))
	defer srv.Close()

	u, _ := url.Parse(srv.URL)
	port, _ := strconv.Atoi(u.Port())
	client := NewSearchHTTPClient(ConnectionConfig{Engine: EngineElasticsearch, Host: u.Hostname(), Port: port}, u.Hostname(), port)
	defer client.Close()

	ctx := context.Background()
	if err := client.Ping(ctx); err != nil {
		t.Fatalf("Ping: %v", err)
	}
	dbs, err := client.ListDatabases(ctx)
	if err != nil || len(dbs) != 1 || dbs[0] != "weknora-es" {
		t.Fatalf("ListDatabases = %v, err=%v", dbs, err)
	}
	indices, err := client.ListIndices(ctx)
	if err != nil || len(indices) != 1 || indices[0].Name != "kb_docs" {
		t.Fatalf("ListIndices = %+v, err=%v", indices, err)
	}
	info, err := client.GetIndexInfo(ctx, "kb_docs")
	if err != nil || info.DocCount != 128 || len(info.Fields) != 2 {
		t.Fatalf("GetIndexInfo = %+v, err=%v", info, err)
	}
	res, err := client.Search(ctx, "kb_docs", "", 0, 10)
	if err != nil || res.Total != 1 || len(res.Hits) != 1 {
		t.Fatalf("Search = %+v, err=%v", res, err)
	}
}

func TestQdrantWeaviateTencentClients(t *testing.T) {
	// 1. Qdrant
	qSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/collections":
			_, _ = w.Write([]byte(`{"result":{"collections":[{"name":"kb_qdrant"}]}}`))
		case r.Method == http.MethodGet && r.URL.Path == "/collections/kb_qdrant":
			_, _ = w.Write([]byte(`{"result":{"status":"green","points_count":10,"config":{"params":{"vectors":{"size":4,"distance":"Cosine"}}}}}`))
		case r.URL.Path == "/collections/kb_qdrant/points/scroll":
			_, _ = w.Write([]byte(`{"result":{"points":[{"id":1,"payload":{"text":"hi"},"vector":[0.1,0.2,0.3,0.4]}]}}`))
		case r.URL.Path == "/collections/kb_qdrant/points/search":
			_, _ = w.Write([]byte(`{"result":[{"id":1,"score":0.99,"payload":{"text":"hi"}}]}`))
		default:
			_, _ = w.Write([]byte(`{"result":true,"status":"ok"}`))
		}
	}))
	defer qSrv.Close()
	qu, _ := url.Parse(qSrv.URL)
	qPort, _ := strconv.Atoi(qu.Port())
	qc, err := NewVectorStoreClient(ConnectionConfig{Engine: EngineQdrant, Host: qu.Hostname(), Port: qPort}, qu.Hostname(), qPort)
	if err != nil {
		t.Fatalf("NewVectorStoreClient(qdrant): %v", err)
	}
	defer qc.Close()

	ctx := context.Background()
	if err := qc.Ping(ctx); err != nil {
		t.Fatalf("Qdrant Ping: %v", err)
	}
	if info, err := qc.GetCollectionInfo(ctx, "default", "kb_qdrant"); err != nil || info.Dimension != 4 || info.PointCount != 10 {
		t.Fatalf("Qdrant GetCollectionInfo = %+v, err=%v", info, err)
	}
	if sRes, err := qc.SearchPoints(ctx, VectorSearchRequest{CollectionName: "kb_qdrant", Vector: []float64{0.1, 0.2, 0.3, 0.4}, Limit: 5}); err != nil || sRes.RowCount != 1 {
		t.Fatalf("Qdrant SearchPoints = %+v, err=%v", sRes, err)
	}

	// 2. Weaviate
	wSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/v1/.well-known/ready":
			w.WriteHeader(http.StatusOK)
		case r.URL.Path == "/v1/schema":
			_, _ = w.Write([]byte(`{"classes":[{"class":"Article","vectorizer":"none"}]}`))
		case r.URL.Path == "/v1/schema/Article":
			_, _ = w.Write([]byte(`{"class":"Article","vectorizer":"none","vectorIndexType":"hnsw","vectorIndexConfig":{"distance":"cosine"},"properties":[{"name":"title","dataType":["text"]}]}`))
		case r.URL.Path == "/v1/graphql":
			_, _ = w.Write([]byte(`{"data":{"Aggregate":{"Article":[{"meta":{"count":5}}]},"Get":{"Article":[{"_additional":{"id":"uuid-1","distance":0.05},"title":"hello"}]}}}`))
		case strings.HasPrefix(r.URL.Path, "/v1/objects"):
			_, _ = w.Write([]byte(`{"objects":[{"id":"uuid-1","properties":{"title":"hello"}}]}`))
		}
	}))
	defer wSrv.Close()
	wu, _ := url.Parse(wSrv.URL)
	wPort, _ := strconv.Atoi(wu.Port())
	wc, err := NewVectorStoreClient(ConnectionConfig{Engine: EngineWeaviate, Host: wu.Hostname(), Port: wPort}, wu.Hostname(), wPort)
	if err != nil {
		t.Fatalf("NewVectorStoreClient(weaviate): %v", err)
	}
	defer wc.Close()

	if err := wc.Ping(ctx); err != nil {
		t.Fatalf("Weaviate Ping: %v", err)
	}
	if sRes, err := wc.SearchPoints(ctx, VectorSearchRequest{CollectionName: "Article", Vector: []float64{0.1, 0.2}, Limit: 3}); err != nil || sRes.RowCount != 1 {
		t.Fatalf("Weaviate SearchPoints = %+v, err=%v", sRes, err)
	}

	// 3. Tencent VectorDB
	tSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer account=root&api_key=secret" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/database/list":
			_, _ = w.Write([]byte(`{"code":0,"databases":["weknora_db"]}`))
		case "/collection/list":
			_, _ = w.Write([]byte(`{"code":0,"collections":[{"collection":"chunks","documentCount":88,"indexStatus":{"status":"ready"}}]}`))
		case "/collection/describe":
			_, _ = w.Write([]byte(`{"code":0,"collection":{"database":"weknora_db","collection":"chunks","documentCount":88,"indexes":[{"fieldName":"id","fieldType":"string","indexType":"primaryKey"},{"fieldName":"vector","fieldType":"vector","indexType":"HNSW","metricType":"COSINE","dimension":768}]}}`))
		case "/document/search":
			_, _ = w.Write([]byte(`{"code":0,"documents":[[{"id":"c1","score":0.95,"text":"tencent"}]]}`))
		default:
			_, _ = w.Write([]byte(`{"code":0}`))
		}
	}))
	defer tSrv.Close()
	tu, _ := url.Parse(tSrv.URL)
	tPort, _ := strconv.Atoi(tu.Port())
	tc, err := NewVectorStoreClient(ConnectionConfig{Engine: EngineTencentVectorDB, Host: tu.Hostname(), Port: tPort, Username: "root", Password: "secret", Database: "weknora_db"}, tu.Hostname(), tPort)
	if err != nil {
		t.Fatalf("NewVectorStoreClient(tencent_vectordb): %v", err)
	}
	defer tc.Close()

	if err := tc.Ping(ctx); err != nil {
		t.Fatalf("Tencent VectorDB Ping: %v", err)
	}
	if info, err := tc.GetCollectionInfo(ctx, "weknora_db", "chunks"); err != nil || info.Dimension != 768 || info.PointCount != 88 {
		t.Fatalf("Tencent VectorDB GetCollectionInfo = %+v, err=%v", info, err)
	}
	if sRes, err := tc.SearchPoints(ctx, VectorSearchRequest{Database: "weknora_db", CollectionName: "chunks", Vector: []float64{0.1, 0.2}, Limit: 3}); err != nil || sRes.RowCount != 1 {
		t.Fatalf("Tencent VectorDB SearchPoints = %+v, err=%v", sRes, err)
	}
}
