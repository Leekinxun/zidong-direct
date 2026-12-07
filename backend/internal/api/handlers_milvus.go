package api

import (
	"context"
	"net/http"
	"strings"

	"web-db-client/internal/db"
)

func (s *Server) addMilvusRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/milvus/{id}/collection/info", s.handleMilvusCollectionInfo)
	mux.HandleFunc("POST /api/milvus/{id}/collection/load", s.handleMilvusLoadCollection)
	mux.HandleFunc("POST /api/milvus/{id}/collection/release", s.handleMilvusReleaseCollection)
	mux.HandleFunc("POST /api/milvus/{id}/collection/create", s.handleMilvusCreateCollection)
	mux.HandleFunc("POST /api/milvus/{id}/collection/drop", s.handleMilvusDropCollection)
	mux.HandleFunc("POST /api/milvus/{id}/entities/query", s.handleMilvusQueryEntities)
	mux.HandleFunc("POST /api/milvus/{id}/entities/search", s.handleMilvusSearchEntities)
	mux.HandleFunc("POST /api/milvus/{id}/entities/insert", s.handleMilvusInsertEntities)
	mux.HandleFunc("POST /api/milvus/{id}/entities/delete", s.handleMilvusDeleteEntities)
}

func (s *Server) acquireMilvus(ctx context.Context, connID string) (db.ConnectionConfig, *db.MilvusClient, error) {
	cfg, err := s.store.Get(connID)
	if err != nil {
		return db.ConnectionConfig{}, nil, err
	}
	client, err := s.pools.AcquireMilvus(ctx, cfg)
	if err != nil {
		return db.ConnectionConfig{}, nil, err
	}
	return cfg, client, nil
}

func (s *Server) handleMilvusCollectionInfo(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	database := strings.TrimSpace(r.URL.Query().Get("database"))
	collection := strings.TrimSpace(r.URL.Query().Get("collection"))
	if collection == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collection parameter is required")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMilvus(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if database == "" {
		database = cfg.Database
	}
	detail, err := client.GetCollectionDetail(ctx, database, collection)
	if err != nil {
		writeError(w, http.StatusBadRequest, "milvus_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"collection": detail})
}

func (s *Server) handleMilvusLoadCollection(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		Database       string `json:"database"`
		CollectionName string `json:"collectionName"`
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	if strings.TrimSpace(req.CollectionName) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collectionName is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMilvus(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := client.LoadCollection(ctx, req.Database, req.CollectionName); err != nil {
		writeError(w, http.StatusBadRequest, "milvus_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleMilvusReleaseCollection(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		Database       string `json:"database"`
		CollectionName string `json:"collectionName"`
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	if strings.TrimSpace(req.CollectionName) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collectionName is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMilvus(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := client.ReleaseCollection(ctx, req.Database, req.CollectionName); err != nil {
		writeError(w, http.StatusBadRequest, "milvus_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleMilvusCreateCollection(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req db.MilvusCreateCollectionRequest
	if !decodeJSONBody(w, r, 1024*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMilvus(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := client.CreateCollection(ctx, req); err != nil {
		writeError(w, http.StatusBadRequest, "milvus_error", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true})
}

func (s *Server) handleMilvusDropCollection(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		Database       string `json:"database"`
		CollectionName string `json:"collectionName"`
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	if strings.TrimSpace(req.CollectionName) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collectionName is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMilvus(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := client.DropCollection(ctx, req.Database, req.CollectionName); err != nil {
		writeError(w, http.StatusBadRequest, "milvus_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleMilvusQueryEntities(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req db.MilvusQueryRequest
	if !decodeJSONBody(w, r, 2*1024*1024, &req) {
		return
	}
	if strings.TrimSpace(req.CollectionName) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collectionName is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMilvus(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	res, err := client.QueryEntities(ctx, req)
	if err != nil {
		writeError(w, http.StatusBadRequest, "milvus_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleMilvusSearchEntities(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req db.MilvusSearchRequest
	if !decodeJSONBody(w, r, 8*1024*1024, &req) {
		return
	}
	if strings.TrimSpace(req.CollectionName) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collectionName is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMilvus(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	res, err := client.SearchEntities(ctx, req)
	if err != nil {
		writeError(w, http.StatusBadRequest, "milvus_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleMilvusInsertEntities(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req db.MilvusInsertRequest
	if !decodeJSONBody(w, r, 16*1024*1024, &req) {
		return
	}
	if strings.TrimSpace(req.CollectionName) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collectionName is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMilvus(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	cnt, err := client.InsertEntities(ctx, req)
	if err != nil {
		writeError(w, http.StatusBadRequest, "milvus_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "affectedRows": cnt})
}

func (s *Server) handleMilvusDeleteEntities(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req db.MilvusDeleteRequest
	if !decodeJSONBody(w, r, 1024*1024, &req) {
		return
	}
	if strings.TrimSpace(req.CollectionName) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collectionName is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMilvus(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := client.DeleteEntities(ctx, req); err != nil {
		writeError(w, http.StatusBadRequest, "milvus_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
