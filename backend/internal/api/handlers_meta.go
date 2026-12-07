package api

import (
	"context"
	"database/sql"
	"net/http"

	"web-db-client/internal/db"
)

func (s *Server) acquireDB(ctx context.Context, connID, database string) (db.ConnectionConfig, *sql.DB, db.Dialect, error) {
	cfg, err := s.store.Get(connID)
	if err != nil {
		return db.ConnectionConfig{}, nil, nil, err
	}
	handle, dialect, err := s.pools.Acquire(ctx, cfg, database)
	if err != nil {
		return db.ConnectionConfig{}, nil, nil, err
	}
	return cfg, handle, dialect, nil
}

func (s *Server) handleListDatabases(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	if cfg, err := s.store.Get(connID); err == nil && cfg.Engine.IsNonSQL() {
		switch cfg.Engine {
		case db.EngineMilvus:
			client, mErr := s.pools.AcquireMilvus(ctx, cfg)
			if mErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", mErr.Error())
				return
			}
			dbs, qErr := client.ListDatabases(ctx)
			if qErr != nil {
				writeError(w, http.StatusBadRequest, "query_failed", qErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"databases": dbs})
			return
		case db.EngineRedis:
			client, rErr := s.pools.AcquireRedis(ctx, cfg)
			if rErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", rErr.Error())
				return
			}
			dbs, qErr := client.ListDatabases(ctx)
			if qErr != nil {
				writeError(w, http.StatusBadRequest, "query_failed", qErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"databases": dbs})
			return
		case db.EngineMongoDB:
			client, mErr := s.pools.AcquireMongo(ctx, cfg)
			if mErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", mErr.Error())
				return
			}
			dbs, qErr := client.ListDatabases(ctx)
			if qErr != nil {
				writeError(w, http.StatusBadRequest, "query_failed", qErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"databases": dbs})
			return
		case db.EngineElasticsearch, db.EngineOpenSearch:
			client, sErr := s.pools.AcquireSearch(ctx, cfg)
			if sErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", sErr.Error())
				return
			}
			dbs, qErr := client.ListDatabases(ctx)
			if qErr != nil {
				writeError(w, http.StatusBadRequest, "query_failed", qErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"databases": dbs})
			return
		case db.EngineQdrant, db.EngineWeaviate, db.EngineTencentVectorDB:
			client, vErr := s.pools.AcquireVector(ctx, cfg)
			if vErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", vErr.Error())
				return
			}
			dbs, qErr := client.ListDatabases(ctx)
			if qErr != nil {
				writeError(w, http.StatusBadRequest, "query_failed", qErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"databases": dbs})
			return
		}
	}

	cfg, handle, dialect, err := s.acquireDB(ctx, connID, "")
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	dbs, err := dialect.ListDatabases(ctx, handle, cfg)
	if err != nil {
		writeError(w, http.StatusBadRequest, "query_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"databases": dbs})
}

func (s *Server) handleDescribeDatabase(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	database := r.URL.Query().Get("database")
	if database == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "database parameter is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	if cfg, err := s.store.Get(connID); err == nil && cfg.Engine.IsNonSQL() {
		comment := "Vector / NoSQL Database"
		switch cfg.Engine {
		case db.EngineMilvus:
			comment = "Milvus Vector Database (REST API v2)"
		case db.EngineRedis:
			comment = "Redis Key-Value Store (RESP2)"
		case db.EngineMongoDB:
			comment = "MongoDB Document Database"
		case db.EngineElasticsearch:
			comment = "Elasticsearch Search Engine"
		case db.EngineOpenSearch:
			comment = "OpenSearch Search Engine"
		case db.EngineQdrant:
			comment = "Qdrant Vector Database"
		case db.EngineWeaviate:
			comment = "Weaviate Vector Database"
		case db.EngineTencentVectorDB:
			comment = "Tencent Cloud VectorDB"
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"database": db.DatabaseDetails{
				Name:             database,
				Comment:          comment,
				CommentSupported: false,
			},
		})
		return
	}

	_, handle, dialect, err := s.acquireDB(ctx, connID, database)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	details, err := db.ReadDatabaseDetails(ctx, handle, dialect.Engine(), database)
	if err != nil {
		writeError(w, http.StatusBadRequest, "describe_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"database": details})
}

func (s *Server) handleUpdateDatabaseComment(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	var req struct {
		Database string `json:"database"`
		Comment  string `json:"comment"`
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	if req.Database == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "database is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	_, handle, dialect, err := s.acquireDB(ctx, connID, req.Database)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if err := db.UpdateDatabaseComment(ctx, handle, dialect, req.Database, req.Comment); err != nil {
		writeError(w, http.StatusBadRequest, "comment_update_failed", err.Error())
		return
	}
	details, err := db.ReadDatabaseDetails(ctx, handle, dialect.Engine(), req.Database)
	if err != nil {
		details = db.DatabaseDetails{Name: req.Database, Comment: req.Comment, CommentSupported: true}
	}
	writeJSON(w, http.StatusOK, map[string]any{"database": details})
}

func (s *Server) handleUpdateTableComment(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	var req struct {
		Database string `json:"database"`
		Schema   string `json:"schema"`
		Table    string `json:"table"`
		Type     string `json:"type"`
		Comment  string `json:"comment"`
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	if req.Table == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "table is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	cfg, handle, dialect, err := s.acquireDB(ctx, connID, req.Database)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if req.Database == "" {
		req.Database = cfg.Database
	}
	if err := db.UpdateTableComment(ctx, handle, dialect, req.Database, req.Schema, req.Table, req.Type, req.Comment); err != nil {
		writeError(w, http.StatusBadRequest, "comment_update_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"comment": req.Comment})
}

func (s *Server) handleListSchemas(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	database := r.URL.Query().Get("database")
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	if cfg, err := s.store.Get(connID); err == nil && cfg.Engine.IsNonSQL() {
		writeJSON(w, http.StatusOK, map[string]any{"schemas": []string{}})
		return
	}

	cfg, handle, dialect, err := s.acquireDB(ctx, connID, database)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	schemas, err := dialect.ListSchemas(ctx, handle, cfg, database)
	if err != nil {
		writeError(w, http.StatusBadRequest, "query_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"schemas": schemas})
}

func (s *Server) handleListObjects(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	database := r.URL.Query().Get("database")
	schema := r.URL.Query().Get("schema")
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	if cfg, err := s.store.Get(connID); err == nil && cfg.Engine.IsNonSQL() {
		if database == "" {
			database = cfg.Database
		}
		switch cfg.Engine {
		case db.EngineMilvus:
			client, mErr := s.pools.AcquireMilvus(ctx, cfg)
			if mErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", mErr.Error())
				return
			}
			objs, qErr := client.ListCollections(ctx, database)
			if qErr != nil {
				writeError(w, http.StatusBadRequest, "query_failed", qErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"objects": objs})
			return
		case db.EngineMongoDB:
			client, mErr := s.pools.AcquireMongo(ctx, cfg)
			if mErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", mErr.Error())
				return
			}
			objs, qErr := client.ListCollections(ctx, database)
			if qErr != nil {
				writeError(w, http.StatusBadRequest, "query_failed", qErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"objects": objs})
			return
		case db.EngineRedis:
			client, rErr := s.pools.AcquireRedis(ctx, cfg)
			if rErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", rErr.Error())
				return
			}
			info, _ := client.GetInfo(ctx, database)
			cnt := info.DBSize
			writeJSON(w, http.StatusOK, map[string]any{
				"objects": []db.DatabaseObject{
					{
						Name:        "键值浏览器 & CLI",
						Type:        "KEYSPACE",
						RowEstimate: &cnt,
						Engine:      info.Version,
						Comment:     "打开 Redis 键值管理与终端",
					},
				},
			})
			return
		case db.EngineElasticsearch, db.EngineOpenSearch:
			client, sErr := s.pools.AcquireSearch(ctx, cfg)
			if sErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", sErr.Error())
				return
			}
			objs, qErr := client.ListIndices(ctx)
			if qErr != nil {
				writeError(w, http.StatusBadRequest, "query_failed", qErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"objects": objs})
			return
		case db.EngineQdrant, db.EngineWeaviate, db.EngineTencentVectorDB:
			client, vErr := s.pools.AcquireVector(ctx, cfg)
			if vErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", vErr.Error())
				return
			}
			objs, qErr := client.ListCollections(ctx, database)
			if qErr != nil {
				writeError(w, http.StatusBadRequest, "query_failed", qErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"objects": objs})
			return
		}
	}

	cfg, handle, dialect, err := s.acquireDB(ctx, connID, database)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if database == "" {
		database = cfg.Database
	}
	objs, err := dialect.ListObjects(ctx, handle, database, schema)
	if err != nil {
		writeError(w, http.StatusBadRequest, "query_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"objects": objs})
}

func (s *Server) handleDescribeTable(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	database := r.URL.Query().Get("database")
	schema := r.URL.Query().Get("schema")
	table := r.URL.Query().Get("table")
	if table == "" {
		writeError(w, http.StatusBadRequest, "bad_request", "table parameter is required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	if cfg, err := s.store.Get(connID); err == nil && cfg.Engine.IsNonSQL() {
		if database == "" {
			database = cfg.Database
		}
		switch cfg.Engine {
		case db.EngineMilvus:
			client, mErr := s.pools.AcquireMilvus(ctx, cfg)
			if mErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", mErr.Error())
				return
			}
			detail, dErr := client.GetCollectionDetail(ctx, database, table)
			if dErr != nil {
				writeError(w, http.StatusBadRequest, "describe_failed", dErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"schema": detail.ToTableSchema()})
			return
		case db.EngineMongoDB:
			client, mErr := s.pools.AcquireMongo(ctx, cfg)
			if mErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", mErr.Error())
				return
			}
			info, dErr := client.GetCollectionInfo(ctx, database, table)
			if dErr != nil {
				writeError(w, http.StatusBadRequest, "describe_failed", dErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"schema": info.ToTableSchema()})
			return
		case db.EngineRedis:
			writeJSON(w, http.StatusOK, map[string]any{
				"schema": db.TableSchema{
					Database:    database,
					Table:       table,
					Columns:     []db.ColumnDef{},
					Indexes:     []db.IndexDef{},
					ForeignKeys: []db.ForeignKeyDef{},
				},
			})
			return
		case db.EngineElasticsearch, db.EngineOpenSearch:
			client, sErr := s.pools.AcquireSearch(ctx, cfg)
			if sErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", sErr.Error())
				return
			}
			info, dErr := client.GetIndexInfo(ctx, table)
			if dErr != nil {
				writeError(w, http.StatusBadRequest, "describe_failed", dErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"schema": info.ToTableSchema()})
			return
		case db.EngineQdrant, db.EngineWeaviate, db.EngineTencentVectorDB:
			client, vErr := s.pools.AcquireVector(ctx, cfg)
			if vErr != nil {
				writeError(w, http.StatusBadRequest, "connect_failed", vErr.Error())
				return
			}
			info, dErr := client.GetCollectionInfo(ctx, database, table)
			if dErr != nil {
				writeError(w, http.StatusBadRequest, "describe_failed", dErr.Error())
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{"schema": info.ToTableSchema()})
			return
		}
	}

	cfg, handle, dialect, err := s.acquireDB(ctx, connID, database)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if database == "" {
		database = cfg.Database
	}
	desc, err := dialect.DescribeTable(ctx, handle, database, schema, table)
	if err != nil {
		writeError(w, http.StatusBadRequest, "describe_failed", err.Error())
		return
	}
	if desc.DDL == "" && len(desc.Columns) > 0 {
		desc.DDL = db.BuildCreateTableSQL(dialect, desc) + ";"
	}
	if comment, err := db.ReadTableComment(ctx, handle, dialect.Engine(), desc); err == nil {
		desc.Comment = comment
	}
	writeJSON(w, http.StatusOK, map[string]any{"schema": desc})
}

func (s *Server) handleAutocomplete(w http.ResponseWriter, r *http.Request) {
	connID := r.PathValue("id")
	database := r.URL.Query().Get("database")
	schema := r.URL.Query().Get("schema")
	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.QueryTimeout)
	defer cancel()

	if cfg, err := s.store.Get(connID); err == nil && cfg.Engine.IsNonSQL() {
		writeJSON(w, http.StatusOK, map[string]any{"tables": []db.AutocompleteTable{}})
		return
	}

	cfg, handle, dialect, err := s.acquireDB(ctx, connID, database)
	if err != nil {
		writeError(w, http.StatusBadRequest, "connect_failed", err.Error())
		return
	}
	if database == "" {
		database = cfg.Database
	}
	objs, err := dialect.ListObjects(ctx, handle, database, schema)
	if err != nil {
		writeError(w, http.StatusBadRequest, "query_failed", err.Error())
		return
	}

	limit := len(objs)
	if limit > 80 {
		limit = 80
	}
	tables := make([]db.AutocompleteTable, 0, limit)
	for i := 0; i < limit; i++ {
		obj := objs[i]
		entry := db.AutocompleteTable{
			Schema: obj.Schema,
			Name:   obj.Name,
			Type:   obj.Type,
		}
		if desc, descErr := dialect.DescribeTable(ctx, handle, database, obj.Schema, obj.Name); descErr == nil {
			cols := make([]string, len(desc.Columns))
			for j, c := range desc.Columns {
				cols[j] = c.Name
			}
			entry.Columns = cols
		}
		tables = append(tables, entry)
	}
	writeJSON(w, http.StatusOK, map[string]any{"tables": tables})
}
