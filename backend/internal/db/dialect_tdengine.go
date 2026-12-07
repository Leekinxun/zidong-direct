package db

import (
	"bytes"
	"context"
	"crypto/tls"
	"database/sql"
	"database/sql/driver"
	"encoding/base64"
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
	sql.Register("tdengine_http", &tdengineHTTPDriver{})
	RegisterDialect(&tdengineDialect{})
}

// --- Pure Go HTTP database/sql driver for TDengine REST API (/rest/sql, default port 6041) ---

type tdengineHTTPDriver struct{}

func (d *tdengineHTTPDriver) Open(dsn string) (driver.Conn, error) {
	u, err := url.Parse(dsn)
	if err != nil {
		return nil, fmt.Errorf("invalid tdengine dsn: %w", err)
	}
	user := "root"
	pass := "taosdata"
	if u.User != nil {
		if u.User.Username() != "" {
			user = u.User.Username()
		}
		if p, ok := u.User.Password(); ok {
			pass = p
		}
	}
	dbName := strings.TrimPrefix(u.Path, "/")
	q := u.Query()
	insecure := q.Get("insecure") == "1" || strings.EqualFold(q.Get("insecure"), "true")

	authHeader := "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+pass))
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

	return &tdengineHTTPConn{
		baseURL:    fmt.Sprintf("%s://%s", u.Scheme, u.Host),
		database:   dbName,
		authHeader: authHeader,
		client:     &http.Client{Transport: transport},
	}, nil
}

type tdengineHTTPConn struct {
	baseURL    string
	database   string
	authHeader string
	client     *http.Client
}

func (c *tdengineHTTPConn) Prepare(query string) (driver.Stmt, error) {
	return nil, errors.New("tdengine_http: prepared statements not supported")
}

func (c *tdengineHTTPConn) Close() error {
	c.client.CloseIdleConnections()
	return nil
}

func (c *tdengineHTTPConn) Begin() (driver.Tx, error) {
	return nil, errors.New("tdengine_http: transactions not supported")
}

func (c *tdengineHTTPConn) Ping(ctx context.Context) error {
	rows, err := c.QueryContext(ctx, "SELECT SERVER_VERSION()", nil)
	if err != nil {
		return err
	}
	return rows.Close()
}

type tdengineRESTResp struct {
	Code       int      `json:"code"`
	Status     string   `json:"status"` // TDengine 2.x: "succ" | "error"
	Desc       string   `json:"desc"`
	Head       []string `json:"head"`        // TDengine 2.x
	ColumnMeta [][]any  `json:"column_meta"` // [name, typeCodeOrName, length]
	Data       [][]any  `json:"data"`
	Rows       int64    `json:"rows"`
}

func (c *tdengineHTTPConn) execREST(ctx context.Context, sqlText string) (tdengineRESTResp, error) {
	endpoint := c.baseURL + "/rest/sql"
	if c.database != "" {
		endpoint += "/" + url.PathEscape(c.database)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewBufferString(sqlText))
	if err != nil {
		return tdengineRESTResp{}, err
	}
	req.Header.Set("Authorization", c.authHeader)
	req.Header.Set("Content-Type", "text/plain; charset=utf-8")

	resp, err := c.client.Do(req)
	if err != nil {
		return tdengineRESTResp{}, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, 64*1024*1024))
	if err != nil {
		return tdengineRESTResp{}, err
	}
	if resp.StatusCode == http.StatusUnauthorized {
		return tdengineRESTResp{}, fmt.Errorf("TDengine 认证失败 (HTTP 401): 请检查用户名和密码")
	}

	var parsed tdengineRESTResp
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	if err := dec.Decode(&parsed); err != nil {
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return tdengineRESTResp{}, fmt.Errorf("TDengine HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
		}
		return tdengineRESTResp{}, fmt.Errorf("解析 TDengine 响应失败: %w", err)
	}
	if parsed.Code != 0 || strings.EqualFold(parsed.Status, "error") {
		msg := strings.TrimSpace(parsed.Desc)
		if msg == "" {
			msg = fmt.Sprintf("code=%d", parsed.Code)
		}
		return tdengineRESTResp{}, fmt.Errorf("TDengine 错误 (%d): %s", parsed.Code, msg)
	}
	return parsed, nil
}

func (c *tdengineHTTPConn) ExecContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	res, err := c.execREST(ctx, interpolateQuestionParams(query, args))
	if err != nil {
		return nil, err
	}
	return driver.RowsAffected(res.Rows), nil
}

func (c *tdengineHTTPConn) QueryContext(ctx context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	res, err := c.execREST(ctx, interpolateQuestionParams(query, args))
	if err != nil {
		return nil, err
	}
	var cols []string
	var types []string
	if len(res.ColumnMeta) > 0 {
		cols = make([]string, len(res.ColumnMeta))
		types = make([]string, len(res.ColumnMeta))
		for i, cm := range res.ColumnMeta {
			if len(cm) > 0 {
				cols[i] = fmt.Sprint(cm[0])
			}
			if len(cm) > 1 {
				types[i] = tdengineTypeName(cm[1])
			}
		}
	} else if len(res.Head) > 0 {
		cols = res.Head
		types = make([]string, len(res.Head))
	}
	return &httpStaticRows{
		cols:  cols,
		types: types,
		data:  res.Data,
	}, nil
}

func tdengineTypeName(raw any) string {
	switch v := raw.(type) {
	case string:
		return v
	case json.Number:
		code, _ := v.Int64()
		return tdengineTypeCode(int(code))
	case float64:
		return tdengineTypeCode(int(v))
	default:
		return fmt.Sprint(raw)
	}
}

func tdengineTypeCode(code int) string {
	switch code {
	case 1:
		return "BOOL"
	case 2:
		return "TINYINT"
	case 3:
		return "SMALLINT"
	case 4:
		return "INT"
	case 5:
		return "BIGINT"
	case 6:
		return "FLOAT"
	case 7:
		return "DOUBLE"
	case 8:
		return "VARCHAR"
	case 9:
		return "TIMESTAMP"
	case 10:
		return "NCHAR"
	case 11:
		return "TINYINT UNSIGNED"
	case 12:
		return "SMALLINT UNSIGNED"
	case 13:
		return "INT UNSIGNED"
	case 14:
		return "BIGINT UNSIGNED"
	case 15:
		return "JSON"
	case 16:
		return "VARBINARY"
	default:
		return fmt.Sprintf("TYPE(%d)", code)
	}
}

// --- TDengine Dialect ---

type tdengineDialect struct{}

func (d *tdengineDialect) Engine() EngineType { return EngineTDengine }
func (d *tdengineDialect) DriverName() string { return "tdengine_http" }

func (d *tdengineDialect) Capabilities() EngineCapabilities {
	return EngineCapabilities{
		Engine:              EngineTDengine,
		DefaultPort:         6041,
		SupportsSchemas:     false,
		SupportsSSH:         true,
		SupportsAlterColumn: false,
		SupportsForeignKeys: false,
		DataTypes: []string{
			"TIMESTAMP", "INT", "BIGINT", "SMALLINT", "TINYINT",
			"FLOAT", "DOUBLE", "BOOL", "VARCHAR(128)", "NCHAR(64)",
			"BINARY(64)", "JSON", "INT UNSIGNED", "BIGINT UNSIGNED",
		},
	}
}

func (d *tdengineDialect) QuoteIdent(ident string) string {
	return "`" + strings.ReplaceAll(ident, "`", "``") + "`"
}

func (d *tdengineDialect) Placeholder(_ int) string { return "?" }

func (d *tdengineDialect) BuildDSN(cfg ConnectionConfig, targetHost string, targetPort int, databaseOverride string) (string, error) {
	scheme := "http"
	ssl := strings.ToLower(strings.TrimSpace(cfg.SSLMode))
	if ssl == "require" || ssl == "verify-full" || ssl == "true" {
		scheme = "https"
	}
	if targetPort <= 0 {
		targetPort = 6041
	}
	dbName := strings.TrimSpace(databaseOverride)
	if dbName == "" {
		dbName = strings.TrimSpace(cfg.Database)
	}
	u := &url.URL{
		Scheme: scheme,
		Host:   net.JoinHostPort(targetHost, strconv.Itoa(targetPort)),
	}
	if dbName != "" {
		u.Path = "/" + dbName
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

func (d *tdengineDialect) ListDatabases(ctx context.Context, conn *sql.DB, _ ConnectionConfig) ([]string, error) {
	rows, err := conn.QueryContext(ctx, "SHOW DATABASES")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, _ := rows.Columns()
	vals := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range vals {
		ptrs[i] = &vals[i]
	}
	var out []string
	for rows.Next() {
		if err := rows.Scan(ptrs...); err != nil {
			return nil, err
		}
		if len(vals) > 0 && vals[0] != nil {
			out = append(out, fmt.Sprint(vals[0]))
		}
	}
	return out, rows.Err()
}

func (d *tdengineDialect) ListSchemas(_ context.Context, _ *sql.DB, _ ConnectionConfig, _ string) ([]string, error) {
	return []string{}, nil
}

func (d *tdengineDialect) ListObjects(ctx context.Context, conn *sql.DB, database, _ string) ([]DatabaseObject, error) {
	var out []DatabaseObject
	seen := map[string]bool{}

	// 1. Super Tables (STABLES)
	if sRows, err := conn.QueryContext(ctx, "SHOW `"+strings.ReplaceAll(database, "`", "``")+"`.STABLES"); err == nil {
		cols, _ := sRows.Columns()
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		for sRows.Next() {
			if sRows.Scan(ptrs...) == nil && len(vals) > 0 && vals[0] != nil {
				name := fmt.Sprint(vals[0])
				if !seen[name] {
					seen[name] = true
					out = append(out, DatabaseObject{
						Name:    name,
						Type:    "TABLE",
						Engine:  "STABLE",
						Comment: "超级表 (Super Table)",
					})
				}
			}
		}
		_ = sRows.Close()
	}

	// 2. Normal & Child Tables
	tRows, err := conn.QueryContext(ctx, "SHOW `"+strings.ReplaceAll(database, "`", "``")+"`.TABLES")
	if err != nil {
		if len(out) > 0 {
			return out, nil
		}
		return nil, err
	}
	defer tRows.Close()
	cols, _ := tRows.Columns()
	vals := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range vals {
		ptrs[i] = &vals[i]
	}
	for tRows.Next() {
		if err := tRows.Scan(ptrs...); err != nil {
			return nil, err
		}
		if len(vals) > 0 && vals[0] != nil {
			name := fmt.Sprint(vals[0])
			if !seen[name] {
				seen[name] = true
				out = append(out, DatabaseObject{
					Name:   name,
					Type:   "TABLE",
					Engine: "TABLE",
				})
			}
		}
	}
	return out, tRows.Err()
}

func (d *tdengineDialect) DescribeTable(ctx context.Context, conn *sql.DB, database, _, table string) (TableSchema, error) {
	schema := TableSchema{
		Database:    database,
		Table:       table,
		Columns:     []ColumnDef{},
		Indexes:     []IndexDef{},
		ForeignKeys: []ForeignKeyDef{},
	}

	target := QualifiedTable(d, database, "", table)
	rows, err := conn.QueryContext(ctx, "DESCRIBE "+target)
	if err != nil {
		return schema, err
	}
	defer rows.Close()
	cols, _ := rows.Columns()
	vals := make([]any, len(cols))
	ptrs := make([]any, len(cols))
	for i := range vals {
		ptrs[i] = &vals[i]
	}
	ord := 0
	for rows.Next() {
		if err := rows.Scan(ptrs...); err != nil {
			return schema, err
		}
		ord++
		strAt := func(i int) string {
			if i >= len(vals) || vals[i] == nil {
				return ""
			}
			return fmt.Sprint(vals[i])
		}
		fName := strAt(0)
		fType := strAt(1)
		fLen := strAt(2)
		fNote := strAt(3)
		if fLen != "" && fLen != "0" && (strings.EqualFold(fType, "VARCHAR") || strings.EqualFold(fType, "NCHAR") || strings.EqualFold(fType, "BINARY")) {
			fType = fmt.Sprintf("%s(%s)", fType, fLen)
		}
		schema.Columns = append(schema.Columns, ColumnDef{
			Name:         fName,
			OriginalName: fName,
			Type:         fType,
			Nullable:     ord > 1,
			PrimaryKey:   ord == 1,
			Comment:      fNote,
			Ordinal:      ord,
		})
	}

	// Fetch SHOW CREATE TABLE / STABLE
	for _, stmt := range []string{"SHOW CREATE STABLE " + target, "SHOW CREATE TABLE " + target} {
		var name, ddl string
		if err := conn.QueryRowContext(ctx, stmt).Scan(&name, &ddl); err == nil && ddl != "" {
			schema.DDL = ddl
			break
		}
	}
	return schema, nil
}

func (d *tdengineDialect) PaginateSelect(baseSelect string, orderBy string, limit, offset, _ int) (string, []any) {
	q := baseSelect
	if orderBy != "" {
		q += " ORDER BY " + orderBy
	}
	q += " LIMIT ? OFFSET ?"
	return q, []any{limit, offset}
}
