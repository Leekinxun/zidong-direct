package db

import (
	"context"
	"database/sql"
	"net"
	"net/url"
	"strconv"
)

// kingbaseDialect supports KingbaseES (人大金仓 KES V8/V9) via PostgreSQL-compatible wire protocol (default port 54321).
type kingbaseDialect struct {
	postgresDialect
}

func init() {
	RegisterDialect(&kingbaseDialect{})
}

func (d *kingbaseDialect) Engine() EngineType { return EngineKingbase }

func (d *kingbaseDialect) Capabilities() EngineCapabilities {
	cap := d.postgresDialect.Capabilities()
	cap.Engine = EngineKingbase
	cap.DefaultPort = 54321
	return cap
}

func (d *kingbaseDialect) BuildDSN(cfg ConnectionConfig, targetHost string, targetPort int, databaseOverride string) (string, error) {
	dbName := cfg.Database
	if databaseOverride != "" {
		dbName = databaseOverride
	}
	if dbName == "" {
		dbName = "test"
	}
	sslMode := cfg.SSLMode
	if sslMode == "" {
		sslMode = "disable"
	}
	u := &url.URL{
		Scheme: "postgres",
		User:   url.UserPassword(cfg.Username, cfg.Password),
		Host:   net.JoinHostPort(targetHost, strconv.Itoa(targetPort)),
		Path:   "/" + dbName,
	}
	q := u.Query()
	q.Set("sslmode", sslMode)
	q.Set("connect_timeout", "10")
	// Simple protocol avoids prepared statement quirks across KES PG/Oracle compatibility modes
	q.Set("default_query_exec_mode", "simple_protocol")
	u.RawQuery = q.Encode()
	return u.String(), nil
}

func (d *kingbaseDialect) ListDatabases(ctx context.Context, conn *sql.DB, cfg ConnectionConfig) ([]string, error) {
	rows, err := conn.QueryContext(ctx, "SELECT datname FROM sys_database WHERE datistemplate = false ORDER BY datname")
	if err != nil {
		return d.postgresDialect.ListDatabases(ctx, conn, cfg)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		out = append(out, name)
	}
	if len(out) == 0 {
		return d.postgresDialect.ListDatabases(ctx, conn, cfg)
	}
	return out, rows.Err()
}

func (d *kingbaseDialect) ListSchemas(ctx context.Context, conn *sql.DB, _ ConnectionConfig, _ string) ([]string, error) {
	q := `
SELECT schema_name
FROM information_schema.schemata
WHERE schema_name NOT LIKE 'pg_%'
  AND schema_name NOT LIKE 'sys_%'
  AND schema_name NOT IN ('information_schema', 'sys', 'sysmac', 'anon', 'xlog_record_read')
ORDER BY CASE WHEN schema_name = 'public' THEN 0 ELSE 1 END, schema_name`
	rows, err := conn.QueryContext(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		out = append(out, name)
	}
	return out, rows.Err()
}
