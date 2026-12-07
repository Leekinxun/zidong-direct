package api

import (
	"context"
	"net/http"
	"strings"

	"web-db-client/internal/db"
)

func (s *Server) addMongoRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/mongo/{id}/collection/info", s.handleMongoCollectionInfo)
	mux.HandleFunc("POST /api/mongo/{id}/collection/create", s.handleMongoCreateCollection)
	mux.HandleFunc("POST /api/mongo/{id}/collection/drop", s.handleMongoDropCollection)
	mux.HandleFunc("POST /api/mongo/{id}/documents/find", s.handleMongoFindDocuments)
	mux.HandleFunc("POST /api/mongo/{id}/documents/aggregate", s.handleMongoAggregate)
	mux.HandleFunc("POST /api/mongo/{id}/documents/insert", s.handleMongoInsertDocuments)
	mux.HandleFunc("POST /api/mongo/{id}/documents/replace", s.handleMongoReplaceDocument)
	mux.HandleFunc("POST /api/mongo/{id}/documents/delete", s.handleMongoDeleteDocuments)
}

func (s *Server) acquireMongo(ctx context.Context, connID string) (db.ConnectionConfig, *db.MongoClient, error) {
	cfg, err := s.store.Get(connID)
	if err != nil {
		return db.ConnectionConfig{}, nil, err
	}
	client, err := s.pools.AcquireMongo(ctx, cfg)
	if err != nil {
		return db.ConnectionConfig{}, nil, err
	}
	return cfg, client, nil
}

func (s *Server) handleMongoCollectionInfo(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	database := strings.TrimSpace(r.URL.Query().Get("database"))
	collection := strings.TrimSpace(r.URL.Query().Get("collection"))
	if collection == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collection parameter is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMongo(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if database == "" {
		database = cfg.Database
	}
	info, err := client.GetCollectionInfo(ctx, database, collection)
	if err != nil {
		writeError(w, http.StatusBadRequest, "mongo_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"collection": info})
}

func (s *Server) handleMongoCreateCollection(w http.ResponseWriter, r *http.Request) {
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

	cfg, client, err := s.acquireMongo(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := client.CreateCollection(ctx, req.Database, req.CollectionName); err != nil {
		writeError(w, http.StatusBadRequest, "mongo_error", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"ok": true})
}

func (s *Server) handleMongoDropCollection(w http.ResponseWriter, r *http.Request) {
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

	cfg, client, err := s.acquireMongo(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := client.DropCollection(ctx, req.Database, req.CollectionName); err != nil {
		writeError(w, http.StatusBadRequest, "mongo_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleMongoFindDocuments(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req db.MongoFindRequest
	if !decodeJSONBody(w, r, 1024*1024, &req) {
		return
	}
	if strings.TrimSpace(req.CollectionName) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collectionName is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMongo(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	res, err := client.FindDocuments(ctx, req)
	if err != nil {
		writeError(w, http.StatusBadRequest, "mongo_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleMongoAggregate(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		Database       string `json:"database"`
		CollectionName string `json:"collectionName"`
		Pipeline       string `json:"pipeline"`
	}
	if !decodeJSONBody(w, r, 2*1024*1024, &req) {
		return
	}
	if strings.TrimSpace(req.CollectionName) == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "collectionName is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMongo(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	res, err := client.Aggregate(ctx, req.Database, req.CollectionName, req.Pipeline)
	if err != nil {
		writeError(w, http.StatusBadRequest, "mongo_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleMongoInsertDocuments(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		Database       string `json:"database"`
		CollectionName string `json:"collectionName"`
		Documents      string `json:"documents"`
	}
	if !decodeJSONBody(w, r, 16*1024*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMongo(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	cnt, err := client.InsertDocuments(ctx, req.Database, req.CollectionName, req.Documents)
	if err != nil {
		writeError(w, http.StatusBadRequest, "mongo_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "insertedCount": cnt})
}

func (s *Server) handleMongoReplaceDocument(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		Database       string `json:"database"`
		CollectionName string `json:"collectionName"`
		Filter         string `json:"filter"`
		Replacement    string `json:"replacement"`
	}
	if !decodeJSONBody(w, r, 8*1024*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMongo(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	cnt, err := client.ReplaceDocument(ctx, req.Database, req.CollectionName, req.Filter, req.Replacement)
	if err != nil {
		writeError(w, http.StatusBadRequest, "mongo_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "modifiedCount": cnt})
}

func (s *Server) handleMongoDeleteDocuments(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		Database       string `json:"database"`
		CollectionName string `json:"collectionName"`
		Filter         string `json:"filter"`
		DeleteMany     bool   `json:"deleteMany"`
	}
	if !decodeJSONBody(w, r, 1024*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireMongo(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	cnt, err := client.DeleteDocuments(ctx, req.Database, req.CollectionName, req.Filter, req.DeleteMany)
	if err != nil {
		writeError(w, http.StatusBadRequest, "mongo_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deletedCount": cnt})
}
