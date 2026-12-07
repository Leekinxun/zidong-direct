package api

import (
	"context"
	"net/http"
	"strings"

	"web-db-client/internal/db"
)

func (s *Server) addRedisRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/redis/{id}/info", s.handleRedisInfo)
	mux.HandleFunc("POST /api/redis/{id}/keys/scan", s.handleRedisScanKeys)
	mux.HandleFunc("GET /api/redis/{id}/key", s.handleRedisGetKey)
	mux.HandleFunc("POST /api/redis/{id}/key/set", s.handleRedisSetKey)
	mux.HandleFunc("POST /api/redis/{id}/key/delete", s.handleRedisDeleteKeys)
	mux.HandleFunc("POST /api/redis/{id}/key/ttl", s.handleRedisSetTTL)
	mux.HandleFunc("POST /api/redis/{id}/exec", s.handleRedisExec)
}

func (s *Server) acquireRedis(ctx context.Context, connID string) (db.ConnectionConfig, *db.RedisClient, error) {
	cfg, err := s.store.Get(connID)
	if err != nil {
		return db.ConnectionConfig{}, nil, err
	}
	client, err := s.pools.AcquireRedis(ctx, cfg)
	if err != nil {
		return db.ConnectionConfig{}, nil, err
	}
	return cfg, client, nil
}

func (s *Server) handleRedisInfo(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	database := strings.TrimSpace(r.URL.Query().Get("database"))
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireRedis(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if database == "" {
		database = cfg.Database
	}
	info, err := client.GetInfo(ctx, database)
	if err != nil {
		writeError(w, http.StatusBadRequest, "redis_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"info": info})
}

func (s *Server) handleRedisScanKeys(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		Database string `json:"database"`
		Pattern  string `json:"pattern"`
		Cursor   string `json:"cursor"`
		Count    int    `json:"count"`
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireRedis(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	res, err := client.ScanKeys(ctx, req.Database, req.Pattern, req.Cursor, req.Count)
	if err != nil {
		writeError(w, http.StatusBadRequest, "redis_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleRedisGetKey(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	database := strings.TrimSpace(r.URL.Query().Get("database"))
	key := r.URL.Query().Get("key")
	if key == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "key parameter is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireRedis(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if database == "" {
		database = cfg.Database
	}
	detail, err := client.GetKeyDetail(ctx, database, key)
	if err != nil {
		writeError(w, http.StatusBadRequest, "redis_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"detail": detail})
}

func (s *Server) handleRedisSetKey(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req db.RedisSetKeyRequest
	if !decodeJSONBody(w, r, 4*1024*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireRedis(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := client.SetKey(ctx, req); err != nil {
		writeError(w, http.StatusBadRequest, "redis_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRedisDeleteKeys(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		Database string   `json:"database"`
		Keys     []string `json:"keys"`
	}
	if !decodeJSONBody(w, r, 512*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireRedis(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	deleted, err := client.DeleteKeys(ctx, req.Database, req.Keys)
	if err != nil {
		writeError(w, http.StatusBadRequest, "redis_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": deleted})
}

func (s *Server) handleRedisSetTTL(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		Database string `json:"database"`
		Key      string `json:"key"`
		TTL      int64  `json:"ttl"`
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	if req.Key == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "key is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireRedis(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := client.SetTTL(ctx, req.Database, req.Key, req.TTL); err != nil {
		writeError(w, http.StatusBadRequest, "redis_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleRedisExec(w http.ResponseWriter, r *http.Request) {
	connID := routeConnectionID(r)
	var req struct {
		Database string `json:"database"`
		Command  string `json:"command"`
	}
	if !decodeJSONBody(w, r, 512*1024, &req) {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, client, err := s.acquireRedis(ctx, connID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	output, durationMs, err := client.ExecCommand(ctx, req.Database, req.Command)
	if err != nil {
		writeError(w, http.StatusBadRequest, "redis_error", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"output":     output,
		"durationMs": durationMs,
	})
}
