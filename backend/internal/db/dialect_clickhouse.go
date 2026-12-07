package db

import (
	"bytes"
	"context"
	"crypto/tls"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

func init() {
	sql.Register("clickhouse_http", &clickhouseHTTPDriver{})
	RegisterDialect(&clickhouseDialect{})
}

// --- Pure Go HTTP database/sql driver for ClickHouse (zero deps, Go 1.20 / Win7 safe) ---

type clickhouseHTTPDriver struct{}

func (d *clickhouseHTTPDriver) Open(dsn string) (driver.Conn, error) {
	u, err := url.Parse(dsn)
	if err != nil {
		return nil, fmt.Errorf("invalid clickhouse dsn: %w", err)
	}
	user := ""
	pass := ""
	if u.User != nil {
		user = u.User.Username()
		pass, _ = u.User.Password()
	}
	q := u.Query()
	dbName := strings.TrimPrefix(u.Path, "/")
	if dbName == "" {
		dbName = q.Get("database")
	}
	if dbName == "" {
		dbName = "default"
	}
	insecure := q.Get("insecure") == "1" || strings.EqualFold(q.Get("insecure"), "true")

	base := fmt.Sprintf("%s://%s/", u.Scheme, u.Host)
	transport := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   10 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		MaxIdleConns:    10,
		IdleConnTimeout: 90 * time.Second,
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: insecure, //nolint:gosec
		},
	}
	return &clickhouseHTTPConn{
		baseURL:  base,
		user:     user,
		password: pass,
		database: dbName,
		client:   &http.Client{Transport: transport},
	}, nil
}

type clickhouseHTTPConn struct {
	baseURL  string
	user     string
	password string
	database string
	client   *http.Client
}

func (c *clickhouseHTTPConn) Prepare(query string) (driver.Stmt, error) {
	return nil, errors.New("clickhouse_http: prepared statements not supported")
}

func (c *clickhouseHTTPConn) Close() error {
	c.client.CloseIdleConnections()
	return nil
}

func (c *clickhouseHTTPConn) Begin() (driver.Tx, error) {
	return nil, errors.New("clickhouse_http: transactions not supported")
}

func (c *clickhouseHTTPConn) Ping(ctx context.Context) error {
	rows, err := c.QueryContext(ctx, "SELECT 1", nil)
	if err != nil {
		return err
	}
	return rows.Close()
}

func (c *clickhouseHTTPConn) doRequest(ctx context.Context, sqlText string, wantJSON bool) ([]byte, error) {
	endpoint, err := url.Parse(c.baseURL)
	if err != nil {
		return nil, err
	}
	q := endpoint.Query()
	if c.database != "" {
		q.Set("database", c.database)
	}
	if wantJSON {
		q.Set("default_format", "JSONCompact")
	}
	endpoint.RawQuery = q.Encode()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint.String(), bytes.NewBufferString(sqlText))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "text/plain; charset=utf-8")
	if c.user != "" {
		req.Header.Set("X-ClickHouse-User", c.user)
	}
	if c.password != "" {
		req.Header.Set("X-ClickHouse-Key", c.password)
	}

	resp, err := c.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024*1024))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		msg := strings.TrimSpace(string(body))
		if len(msg) > 500 {
			msg = msg[:500] + "..."
		}
		return nil, fmt.Errorf("ClickHouse HTTP %d: %s", resp.StatusCode, msg)
	}
	return body, nil
}

func (c *clickhouseHTTPConn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	sqlText := interpolateQuestionParams(query, args)
	if _, err := c.doRequest(ctx, sqlText, false); err != nil {
		return nil, err
	}
	return driver.RowsAffected(0), nil
}

type clickhouseJSONCompact struct {
	Meta []struct {
		Name string `json:"name"`
		Type string `json:"type"`
	} `json:"meta"`
	Data [][]any `json:"data"`
	Rows int64   `json:"rows"`
}

func (c *clickhouseHTTPConn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	sqlText := strings.TrimSpace(interpolateQuestionParams(query, args))
	body, err := c.doRequest(ctx, sqlText, true)
	if err != nil {
		return nil, err
	}
	if len(bytes.TrimSpace(body)) == 0 {
		return &httpStaticRows{cols: []string{}, types: []string{}, data: [][]any{}}, nil
	}

	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	var parsed clickhouseJSONCompact
	if err := dec.Decode(&parsed); err != nil {
		// Some queries with explicit FORMAT return raw text
		return &httpStaticRows{
			cols:  []string{"result"},
			types: []string{"String"},
			data:  [][]any{{strings.TrimSpace(string(body))}},
		}, nil
	}

	cols := make([]string, len(parsed.Meta))
	types := make([]string, len(parsed.Meta))
	for i, m := range parsed.Meta {
		cols[i] = m.Name
		types[i] = m.Type
	}
	return &httpStaticRows{
		cols:  cols,
		types: types,
		data:  parsed.Data,
	}, nil
}

// httpStaticRows implements driver.Rows and driver.RowsColumnTypeDatabaseTypeName for HTTP SQL drivers.
type httpStaticRows struct {
	cols  []string
	types []string
	data  [][]any
	idx   int
}

func (r *httpStaticRows) Columns() []string { return r.cols }
func (r *httpStaticRows) Close() error      { return nil }

func (r *httpStaticRows) ColumnTypeDatabaseTypeName(index int) string {
	if index >= 0 && index < len(r.types) {
		return r.types[index]
	}
	return ""
}

func (r *httpStaticRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	row := r.data[r.idx]
	r.idx++
	for i := range dest {
		if i >= len(row) || row[i] == nil {
			dest[i] = nil
			continue
		}
		dest[i] = normalizeDriverValue(row[i])
	}
	return nil
}

func normalizeDriverValue(v any) driver.Value {
	switch val := v.(type) {
	case nil:
		return nil
	case bool:
		return val
	case string:
		return val
	case int64:
		return val
	case float64:
		return val
	case json.Number:
		if i, err := val.Int64(); err == nil {
			return i
		}
		if f, err := val.Float64(); err == nil {
			return f
		}
		return val.String()
	default:
		b, err := json.Marshal(val)
		if err != nil {
			return fmt.Sprint(val)
		}
		return string(b)
	}
}

// interpolateQuestionParams safely interpolates positional ? parameters outside single-quoted literals.
func interpolateQuestionParams(query string, args []driver.NamedValue) string {
	if len(args) == 0 {
		return query
	}
	var sb strings.Builder
	argIdx := 0
	inSingle := false
	for i := 0; i < len(query); i++ {
		ch := query[i]
		if ch == '\'' {
			if inSingle && i+1 < len(query) && query[i+1] == '\'' {
				sb.WriteByte(ch)
				sb.WriteByte(query[i+1])
				i++
				continue
			}
			if inSingle && i > 0 && query[i-1] == '\\' {
				sb.WriteByte(ch)
				continue
			}
			inSingle = !inSingle
			sb.WriteByte(ch)
			continue
		}
		if !inSingle && ch == '?' && argIdx < len(args) {
			sb.WriteString(formatSQLParamLiteral(args[argIdx].Value))
			argIdx++
			continue
		}
		sb.WriteByte(ch)
	}
	return sb.String()
}

func formatSQLParamLiteral(v any) string {
	switch val := v.(type) {
	case nil:
		return "NULL"
	case bool:
		if val {
			return "1"
		}
		return "0"
	case int:
		return strconv.Itoa(val)
	case int64:
		return strconv.FormatInt(val, 10)
	case float64:
		return strconv.FormatFloat(val, 'f', -1, 64)
	case time.Time:
		return "'" + val.Format("2006-01-02 15:04:05") + "'"
	case []byte:
		return "'" + escapeSQLString(string(val)) + "'"
	default:
		return "'" + escapeSQLString(fmt.Sprint(val)) + "'"
	}
}

func escapeSQLString(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `'`, `\'`)
	return s
}

// --- ClickHouse Dialect ---

type clickhouseDialect struct{}

func (d *clickhouseDialect) Engine() EngineType { return EngineClickHouse }
func (d *clickhouseDialect) DriverName() string { return "clickhouse_http" }

func (d *clickhouseDialect) Capabilities() EngineCapabilities {
	return EngineCapabilities{
		Engine:              EngineClickHouse,
		DefaultPort:         8123,
		SupportsSchemas:     false,
		SupportsSSH:         true,
		SupportsAlterColumn: true,
		SupportsForeignKeys: false,
		DataTypes: []string{
			"Int64", "Int32", "UInt64", "UInt32", "Float64", "Float32", "Decimal(18, 2)",
			"String", "LowCardinality(String)", "UUID", "Bool",
			"Date", "Date32", "DateTime", "DateTime64(3)",
			"Array(String)", "Map(String, String)", "JSON", "Nullable(String)",
		},
	}
}

func (d *clickhouseDialect) QuoteIdent(ident string) string {
	return "`" + strings.ReplaceAll(ident, "`", "``") + "`"
}

func (d *clickhouseDialect) Placeholder(_ int) string { return "?" }

func (d *clickhouseDialect) BuildDSN(cfg ConnectionConfig, targetHost string, targetPort int, databaseOverride string) (string, error) {
	scheme := "http"
	ssl := strings.ToLower(strings.TrimSpace(cfg.SSLMode))
	if ssl == "require" || ssl == "verify-full" || ssl == "true" {
		scheme = "https"
	}
	if targetPort <= 0 {
		if scheme == "https" {
			targetPort = 8443
		} else {
			targetPort = 8123
		}
	}
	dbName := strings.TrimSpace(databaseOverride)
	if dbName == "" {
		dbName = strings.TrimSpace(cfg.Database)
	}
	if dbName == "" {
		dbName = "default"
	}
	u := &url.URL{
		Scheme: scheme,
		Host:   net.JoinHostPort(targetHost, strconv.Itoa(targetPort)),
		Path:   "/" + dbName,
	}
	if cfg.Username != "" || cfg.Password != "" {
		u.User = url.UserPassword(cfg.Username, cfg.Password)
	}
	q := u.Query()
	if cfg.TrustServerCer || ssl == "require" {
		q.Set("insecure", "1")
	}
	u.RawQuery = q.Encode()
	return u.String(), nil
}

func (d *clickhouseDialect) ListDatabases(ctx context.Context, conn *sql.DB, _ ConnectionConfig) ([]string, error) {
	rows, err := conn.QueryContext(ctx, "SELECT name FROM system.databases ORDER BY name")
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

func (d *clickhouseDialect) ListSchemas(_ context.Context, _ *sql.DB, _ ConnectionConfig, _ string) ([]string, error) {
	return []string{}, nil
}

func (d *clickhouseDialect) ListObjects(ctx context.Context, conn *sql.DB, database, _ string) ([]DatabaseObject, error) {
	q := `SELECT name, engine, total_rows, comment FROM system.tables WHERE database = ? ORDER BY name`
	rows, err := conn.QueryContext(ctx, q, database)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []DatabaseObject
	for rows.Next() {
		var name, eng, comment string
		var totalRows sql.NullInt64
		if err := rows.Scan(&name, &eng, &totalRows, &comment); err != nil {
			return nil, err
		}
		objType := "TABLE"
		upperEng := strings.ToUpper(eng)
		if upperEng == "MATERIALIZEDVIEW" {
			objType = "MATERIALIZED VIEW"
		} else if strings.Contains(upperEng, "VIEW") {
			objType = "VIEW"
		}
		var rowPtr *int64
		if totalRows.Valid {
			v := totalRows.Int64
			rowPtr = &v
		}
		out = append(out, DatabaseObject{
			Name:        name,
			Type:        objType,
			Engine:      eng,
			RowEstimate: rowPtr,
			Comment:     comment,
		})
	}
	return out, rows.Err()
}

func (d *clickhouseDialect) DescribeTable(ctx context.Context, conn *sql.DB, database, _, table string) (TableSchema, error) {
	schema := TableSchema{
		Database:    database,
		Table:       table,
		Columns:     []ColumnDef{},
		Indexes:     []IndexDef{},
		ForeignKeys: []ForeignKeyDef{},
	}

	q := `SELECT name, type, default_kind, default_expression, comment, is_in_primary_key
FROM system.columns
WHERE database = ? AND table = ?
ORDER BY position`
	rows, err := conn.QueryContext(ctx, q, database, table)
	if err != nil {
		return schema, err
	}
	defer rows.Close()
	ord := 0
	for rows.Next() {
		var name, colType, defKind, defExpr, comment string
		var inPK int64
		if err := rows.Scan(&name, &colType, &defKind, &defExpr, &comment, &inPK); err != nil {
			return schema, err
		}
		ord++
		var defPtr *string
		if defExpr != "" {
			v := defExpr
			defPtr = &v
		}
		schema.Columns = append(schema.Columns, ColumnDef{
			Name:         name,
			OriginalName: name,
			Type:         colType,
			Nullable:     strings.HasPrefix(colType, "Nullable("),
			DefaultValue: defPtr,
			PrimaryKey:   inPK != 0,
			Comment:      comment,
			Ordinal:      ord,
		})
	}

	var ddl string
	if err := conn.QueryRowContext(ctx, "SHOW CREATE TABLE "+QualifiedTable(d, database, "", table)).Scan(&ddl); err == nil {
		schema.DDL = ddl
	}
	return schema, nil
}

func (d *clickhouseDialect) PaginateSelect(baseSelect string, orderBy string, limit, offset, _ int) (string, []any) {
	q := baseSelect
	if orderBy != "" {
		q += " ORDER BY " + orderBy
	}
	q += " LIMIT ? OFFSET ?"
	return q, []any{limit, offset}
}
