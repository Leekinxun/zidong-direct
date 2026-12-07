package db

import (
	"context"
	"database/sql"
	"fmt"
	"net"
	"strconv"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"
)

// --- MariaDB ---

type mariadbDialect struct {
	mysqlDialect
}

func init() {
	RegisterDialect(&mariadbDialect{})
	RegisterDialect(&dorisDialect{})
	RegisterDialect(&starrocksDialect{})
}

func (d *mariadbDialect) Engine() EngineType { return EngineMariaDB }

func (d *mariadbDialect) Capabilities() EngineCapabilities {
	cap := d.mysqlDialect.Capabilities()
	cap.Engine = EngineMariaDB
	return cap
}

// --- Apache Doris (MySQL wire protocol, default port 9030) ---

type dorisDialect struct {
	mysqlDialect
}

func (d *dorisDialect) Engine() EngineType { return EngineDoris }

func (d *dorisDialect) Capabilities() EngineCapabilities {
	return EngineCapabilities{
		Engine:              EngineDoris,
		DefaultPort:         9030,
		SupportsSchemas:     false,
		SupportsSSH:         true,
		SupportsAlterColumn: true,
		SupportsForeignKeys: false,
		DataTypes: []string{
			"BIGINT", "INT", "SMALLINT", "TINYINT", "LARGEINT",
			"VARCHAR(255)", "STRING", "CHAR(36)",
			"DECIMAL(18,2)", "DOUBLE", "FLOAT", "BOOLEAN",
			"DATE", "DATETIME", "JSON", "ARRAY<STRING>", "BITMAP", "HLL",
		},
	}
}

func (d *dorisDialect) BuildDSN(cfg ConnectionConfig, targetHost string, targetPort int, databaseOverride string) (string, error) {
	return buildOLAPMySQLDSN(cfg, targetHost, targetPort, databaseOverride)
}

func (d *dorisDialect) ListDatabases(ctx context.Context, conn *sql.DB, _ ConnectionConfig) ([]string, error) {
	return listMySQLShowDatabases(ctx, conn)
}

func (d *dorisDialect) ListObjects(ctx context.Context, conn *sql.DB, database, schema string) ([]DatabaseObject, error) {
	objs, err := d.mysqlDialect.ListObjects(ctx, conn, database, schema)
	if err == nil {
		return objs, nil
	}
	return listOLAPTablesFallback(ctx, conn, d.QuoteIdent(database))
}

func (d *dorisDialect) DescribeTable(ctx context.Context, conn *sql.DB, database, schema, table string) (TableSchema, error) {
	return describeOLAPTable(ctx, conn, d, database, table)
}

// --- StarRocks (MySQL wire protocol, default port 9030) ---

type starrocksDialect struct {
	mysqlDialect
}

func (d *starrocksDialect) Engine() EngineType { return EngineStarRocks }

func (d *starrocksDialect) Capabilities() EngineCapabilities {
	return EngineCapabilities{
		Engine:              EngineStarRocks,
		DefaultPort:         9030,
		SupportsSchemas:     false,
		SupportsSSH:         true,
		SupportsAlterColumn: true,
		SupportsForeignKeys: false,
		DataTypes: []string{
			"BIGINT", "INT", "SMALLINT", "TINYINT", "LARGEINT",
			"VARCHAR(255)", "STRING", "CHAR(36)",
			"DECIMAL(18,2)", "DOUBLE", "FLOAT", "BOOLEAN",
			"DATE", "DATETIME", "JSON", "ARRAY<VARCHAR>", "BITMAP", "HLL",
		},
	}
}

func (d *starrocksDialect) BuildDSN(cfg ConnectionConfig, targetHost string, targetPort int, databaseOverride string) (string, error) {
	return buildOLAPMySQLDSN(cfg, targetHost, targetPort, databaseOverride)
}

func (d *starrocksDialect) ListDatabases(ctx context.Context, conn *sql.DB, _ ConnectionConfig) ([]string, error) {
	return listMySQLShowDatabases(ctx, conn)
}

func (d *starrocksDialect) ListObjects(ctx context.Context, conn *sql.DB, database, schema string) ([]DatabaseObject, error) {
	objs, err := d.mysqlDialect.ListObjects(ctx, conn, database, schema)
	if err == nil {
		return objs, nil
	}
	return listOLAPTablesFallback(ctx, conn, d.QuoteIdent(database))
}

func (d *starrocksDialect) DescribeTable(ctx context.Context, conn *sql.DB, database, schema, table string) (TableSchema, error) {
	return describeOLAPTable(ctx, conn, d, database, table)
}

func buildOLAPMySQLDSN(cfg ConnectionConfig, targetHost string, targetPort int, databaseOverride string) (string, error) {
	c := mysql.NewConfig()
	c.User = cfg.Username
	c.Passwd = cfg.Password
	c.Net = "tcp"
	c.Addr = net.JoinHostPort(targetHost, strconv.Itoa(targetPort))
	if databaseOverride != "" {
		c.DBName = databaseOverride
	} else {
		c.DBName = cfg.Database
	}
	c.ParseTime = true
	// InterpolateParams avoids binary prepared statement incompatibilities on Doris/StarRocks FE
	c.InterpolateParams = true
	c.Timeout = 10 * time.Second
	c.ReadTimeout = 60 * time.Second
	c.WriteTimeout = 60 * time.Second

	switch strings.ToLower(cfg.SSLMode) {
	case "prefer":
		c.TLSConfig = "preferred"
	case "require":
		c.TLSConfig = "skip-verify"
	case "verify-full":
		c.TLSConfig = "true"
	}
	return c.FormatDSN(), nil
}

func listMySQLShowDatabases(ctx context.Context, conn *sql.DB) ([]string, error) {
	rows, err := conn.QueryContext(ctx, "SHOW DATABASES")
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

func listOLAPTablesFallback(ctx context.Context, conn *sql.DB, quotedDB string) ([]DatabaseObject, error) {
	q := "SHOW FULL TABLES"
	if quotedDB != "" && quotedDB != "``" {
		q += " FROM " + quotedDB
	}
	rows, err := conn.QueryContext(ctx, q)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	cols, _ := rows.Columns()
	var out []DatabaseObject
	for rows.Next() {
		if len(cols) >= 2 {
			var name, tType string
			if err := rows.Scan(&name, &tType); err != nil {
				return nil, err
			}
			objType := "TABLE"
			if strings.Contains(strings.ToUpper(tType), "VIEW") {
				objType = "VIEW"
			}
			out = append(out, DatabaseObject{Name: name, Type: objType})
		} else {
			var name string
			if err := rows.Scan(&name); err != nil {
				return nil, err
			}
			out = append(out, DatabaseObject{Name: name, Type: "TABLE"})
		}
	}
	return out, rows.Err()
}

func describeOLAPTable(ctx context.Context, conn *sql.DB, d Dialect, database, table string) (TableSchema, error) {
	schema := TableSchema{
		Database:    database,
		Table:       table,
		Columns:     []ColumnDef{},
		Indexes:     []IndexDef{},
		ForeignKeys: []ForeignKeyDef{},
	}

	// Try information_schema.COLUMNS first (works on Doris 2.x+ & StarRocks 2.x/3.x)
	colSQL := `
SELECT COLUMN_NAME, COALESCE(COLUMN_TYPE, DATA_TYPE), IS_NULLABLE, COLUMN_DEFAULT,
       COALESCE(COLUMN_KEY, ''), COALESCE(COLUMN_COMMENT, ''), ORDINAL_POSITION
FROM information_schema.COLUMNS
WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
ORDER BY ORDINAL_POSITION`
	rows, err := conn.QueryContext(ctx, colSQL, database, table)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var name, colType, nullable, colKey, comment string
			var defVal sql.NullString
			var ord int
			if scanErr := rows.Scan(&name, &colType, &nullable, &defVal, &colKey, &comment, &ord); scanErr != nil {
				return schema, scanErr
			}
			var defPtr *string
			if defVal.Valid {
				v := defVal.String
				defPtr = &v
			}
			schema.Columns = append(schema.Columns, ColumnDef{
				Name:         name,
				OriginalName: name,
				Type:         colType,
				Nullable:     strings.EqualFold(nullable, "YES"),
				DefaultValue: defPtr,
				PrimaryKey:   strings.EqualFold(colKey, "PRI") || strings.EqualFold(colKey, "KEY"),
				Comment:      comment,
				Ordinal:      ord,
			})
		}
	} else {
		// Fallback to DESC db.table
		descQ := fmt.Sprintf("DESC %s", QualifiedTable(d, database, "", table))
		dRows, dErr := conn.QueryContext(ctx, descQ)
		if dErr != nil {
			return schema, dErr
		}
		defer dRows.Close()
		cols, _ := dRows.Columns()
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		ord := 0
		for dRows.Next() {
			if scanErr := dRows.Scan(ptrs...); scanErr != nil {
				return schema, scanErr
			}
			ord++
			strAt := func(idx int) string {
				if idx >= len(vals) || vals[idx] == nil {
					return ""
				}
				if b, ok := vals[idx].([]byte); ok {
					return string(b)
				}
				return fmt.Sprint(vals[idx])
			}
			schema.Columns = append(schema.Columns, ColumnDef{
				Name:         strAt(0),
				OriginalName: strAt(0),
				Type:         strAt(1),
				Nullable:     strings.EqualFold(strAt(2), "YES"),
				PrimaryKey:   strings.EqualFold(strAt(3), "true") || strings.EqualFold(strAt(3), "PRI"),
				Ordinal:      ord,
			})
		}
	}

	// Fetch SHOW CREATE TABLE DDL
	var ddlObjName, ddlSQL string
	if ddlErr := conn.QueryRowContext(ctx, "SHOW CREATE TABLE "+QualifiedTable(d, database, "", table)).Scan(&ddlObjName, &ddlSQL); ddlErr == nil {
		schema.DDL = ddlSQL
	}

	return schema, nil
}
