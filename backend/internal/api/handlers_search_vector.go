package api

import (
	"context"
	"net/http"
	"strings"

	"web-db-client/internal/db"
)

func (s *Server) addSearchAndVectorRoutes(mux *http.ServeMux) {
	// Elasticsearch / OpenSearch
	mux.HandleFunc("GET /api/search/{id}/index/info", s.handleSearchIndexInfo)
	mux.HandleFunc("POST /api/search/{id}/index/create", s.handleSearchCreateIndex)
	mux.HandleFunc("POST /api/search/{id}/index/drop", s.handleSearchDropIndex)
	mux.HandleFunc("POST /api/search/{id}/query", s.handleSearchQuery)
	mux.HandleFunc("POST /api/search/{id}/document/index", s.handleSearchIndexDoc)
	mux.HandleFunc("POST /api/search/{id}/document/delete", s.handleSearchDeleteDoc)

	// Unified Vector Stores (Qdrant / Weaviate / Tencent VectorDB)
	mux.HandleFunc("GET /api/vector/{id}/collection/info", s.handleVectorCollectionInfo)
	mux.HandleFunc("POST /api/vector/{id}/collection/create", s.handleVectorCreateCollection)
	mux.HandleFunc("POST /api/vector/{id}/collection/drop", s.handleVectorDropCollection)
	mux.HandleFunc("POST /api/vector/{id}/points/browse", s.handleVectorBrowsePoints)
	mux.HandleFunc("POST /api/vector/{id}/points/search", s.handleVectorSearchPoints)
	mux.HandleFunc("POST /api/vector/{id}/points/upsert", s.handleVectorUpsertPoints)
	mux.HandleFunc("POST /api/vector/{id}/points/delete", s.handleVectorDeletePoints)
}

func (s *Server) acquireSearch(ctx context.Context, connID string) (db.ConnectionConfig, *db.SearchHTTPClient, error) {
	cfg, err := s.store.Get(connID)
	if err != nil {
		return db.ConnectionConfig{}, nil, err
	}
	client, err := s.pools.AcquireSearch(ctx, cfg)
	if err != nil {
		return db.ConnectionConfig{}, nil, err
	}
	return cfg, client, nil
}

func (s *Server) acquireVector(ctx context.Context, connID string) (db.ConnectionConfig, db.VectorStoreClient, error) {
	cfg, err := s.store.Get(connID)
	if err != nil {
		return db.ConnectionConfig{}, nil, err
	}
	client, err := s.pools.AcquireVector(ctx, cfg)
	if err != nil {
		return db.ConnectionConfig{}, nil, err
	}
	return cfg, client, nil
}

// --- Elasticsearch / OpenSearch handlers ---

func (s *Server) handleSearchIndexInfo(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	indexName := strings.TrimSpace(r.URL.Query().Get("index"))
	if indexName == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "index parameter is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	_, client, err := s.acquireSearch(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	info, err := client.GetIndexInfo(ctx, indexName)
	if err != nil {
		writeError(w, http.StatusBadRequest, "search_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"index": info})
}

func (s *Server) handleSearchCreateIndex(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		IndexName string `json:"indexName"`
		Body      string `json:"body"`
	}
	if !decodeJSONBody(w, r, 1024*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	_, client, err := s.acquireSearch(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if err := client.CreateIndex(ctx, req.IndexName, req.Body); err != nil {
		writeError(w, http.StatusBadRequest, "search_error", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true})
}

func (s *Server) handleSearchDropIndex(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		IndexName string `json:"indexName"`
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	_, client, err := s.acquireSearch(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if err := client.DropIndex(ctx, req.IndexName); err != nil {
		writeError(w, http.StatusBadRequest, "search_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleSearchQuery(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		IndexName string `json:"indexName"`
		DSL       string `json:"dsl"`
		From      int    `json:"from"`
		Size      int    `json:"size"`
	}
	if !decodeJSONBody(w, r, 4*1024*1024, &req) {
		return
	}
	if strings.TrimSpace(req.IndexName) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "indexName is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	_, client, err := s.acquireSearch(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	res, err := client.Search(ctx, req.IndexName, req.DSL, req.From, req.Size)
	if err != nil {
		writeError(w, http.StatusBadRequest, "search_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleSearchIndexDoc(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		IndexName string `json:"indexName"`
		DocID     string `json:"docId"`
		Document  string `json:"document"`
	}
	if !decodeJSONBody(w, r, 8*1024*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	_, client, err := s.acquireSearch(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	id, err := client.IndexDocument(ctx, req.IndexName, req.DocID, req.Document)
	if err != nil {
		writeError(w, http.StatusBadRequest, "search_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
}

func (s *Server) handleSearchDeleteDoc(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		IndexName string `json:"indexName"`
		DocID     string `json:"docId"`
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	_, client, err := s.acquireSearch(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if err := client.DeleteDocument(ctx, req.IndexName, req.DocID); err != nil {
		writeError(w, http.StatusBadRequest, "search_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

// --- Unified Vector Store handlers (Qdrant / Weaviate / Tencent VectorDB) ---

func (s *Server) handleVectorCollectionInfo(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	database := strings.TrimSpace(r.URL.Query().Get("database"))
	collection := strings.TrimSpace(r.URL.Query().Get("collection"))
	if collection == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collection parameter is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireVector(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if database == "" {
		database = cfg.Database
	}
	info, err := client.GetCollectionInfo(ctx, database, collection)
	if err != nil {
		writeError(w, http.StatusBadRequest, "vector_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"collection": info})
}

func (s *Server) handleVectorCreateCollection(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req db.VectorCreateCollectionRequest
	if !decodeJSONBody(w, r, 1024*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireVector(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := client.CreateCollection(ctx, req); err != nil {
		writeError(w, http.StatusBadRequest, "vector_error", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true})
}

func (s *Server) handleVectorDropCollection(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		Database       string `json:"database"`
		CollectionName string `json:"collectionName"`
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireVector(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := client.DropCollection(ctx, req.Database, req.CollectionName); err != nil {
		writeError(w, http.StatusBadRequest, "vector_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleVectorBrowsePoints(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req db.VectorBrowseRequest
	if !decodeJSONBody(w, r, 2*1024*1024, &req) {
		return
	}
	if strings.TrimSpace(req.CollectionName) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collectionName is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireVector(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	res, err := client.BrowsePoints(ctx, req)
	if err != nil {
		writeError(w, http.StatusBadRequest, "vector_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleVectorSearchPoints(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req db.VectorSearchRequest
	if !decodeJSONBody(w, r, 8*1024*1024, &req) {
		return
	}
	if strings.TrimSpace(req.CollectionName) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collectionName is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireVector(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	res, err := client.SearchPoints(ctx, req)
	if err != nil {
		writeError(w, http.StatusBadRequest, "vector_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleVectorUpsertPoints(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req db.VectorUpsertRequest
	if !decodeJSONBody(w, r, 16*1024*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireVector(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	cnt, err := client.UpsertPoints(ctx, req)
	if err != nil {
		writeError(w, http.StatusBadRequest, "vector_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "affectedRows": cnt})
}

func (s *Server) handleVectorDeletePoints(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req db.VectorDeleteRequest
	if !decodeJSONBody(w, r, 1024*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireVector(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := client.DeletePoints(ctx, req); err != nil {
		writeError(w, http.StatusBadRequest, "vector_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
