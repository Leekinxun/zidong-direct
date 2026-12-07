package db

import (
	"bufio"
	"context"
	"database/sql"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"
)

func TestClickHouseHTTPDriverAndDialect(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-ClickHouse-User") != "default" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		buf := make([]byte, 4096)
		n, _ := r.Body.Read(buf)
		q := string(buf[:n])
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.Contains(q, "system.databases"):
			_, _ = w.Write([]byte(`{"meta":[{"name":"name","type":"String"}],"data":[["analytics"],["default"]],"rows":2}`))
		case strings.Contains(q, "system.tables"):
			_, _ = w.Write([]byte(`{"meta":[{"name":"name","type":"String"},{"name":"engine","type":"String"},{"name":"total_rows","type":"Nullable(UInt64)"},{"name":"comment","type":"String"}],"data":[["events","MergeTree",1024,"click events"]],"rows":1}`))
		case strings.Contains(q, "system.columns"):
			_, _ = w.Write([]byte(`{"meta":[{"name":"name","type":"String"},{"name":"type","type":"String"},{"name":"default_kind","type":"String"},{"name":"default_expression","type":"String"},{"name":"comment","type":"String"},{"name":"is_in_primary_key","type":"UInt8"}],"data":[["id","UInt64","","","pk",1],["msg","Nullable(String)","","","",0]],"rows":2}`))
		case strings.HasPrefix(strings.ToUpper(strings.TrimSpace(q)), "SHOW CREATE TABLE"):
			_, _ = w.Write([]byte(`{"meta":[{"name":"statement","type":"String"}],"data":[["CREATE TABLE analytics.events (id UInt64) ENGINE = MergeTree ORDER BY id"]],"rows":1}`))
		default:
			_, _ = w.Write([]byte(`{"meta":[{"name":"1","type":"UInt8"}],"data":[[1]],"rows":1}`))
		}
	}))
	defer srv.Close()

	u, _ := url.Parse(srv.URL)
	port, _ := strconv.Atoi(u.Port())
	d, err := GetDialect(EngineClickHouse)
	if err != nil {
		t.Fatalf("GetDialect(clickhouse): %v", err)
	}
	cfg := ConnectionConfig{Engine: EngineClickHouse, Host: u.Hostname(), Port: port, Database: "analytics", Username: "default"}
	dsn, err := d.BuildDSN(cfg, u.Hostname(), port, "analytics")
	if err != nil {
		t.Fatalf("BuildDSN: %v", err)
	}
	conn, err := sql.Open(d.DriverName(), dsn)
	if err != nil {
		t.Fatalf("sql.Open: %v", err)
	}
	defer conn.Close()

	ctx := context.Background()
	if err := conn.PingContext(ctx); err != nil {
		t.Fatalf("Ping: %v", err)
	}
	dbs, err := d.ListDatabases(ctx, conn, cfg)
	if err != nil || len(dbs) != 2 {
		t.Fatalf("ListDatabases = %v, err=%v", dbs, err)
	}
	objs, err := d.ListObjects(ctx, conn, "analytics", "")
	if err != nil || len(objs) != 1 || objs[0].Name != "events" {
		t.Fatalf("ListObjects = %+v, err=%v", objs, err)
	}
	schema, err := d.DescribeTable(ctx, conn, "analytics", "", "events")
	if err != nil || len(schema.Columns) != 2 || !schema.Columns[0].PrimaryKey || !schema.Columns[1].Nullable {
		t.Fatalf("DescribeTable = %+v, err=%v", schema, err)
	}
}

func TestTDengineRESTDriverAndDialect(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		buf := make([]byte, 4096)
		n, _ := r.Body.Read(buf)
		q := strings.ToUpper(strings.TrimSpace(string(buf[:n])))
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.Contains(q, "SHOW DATABASES"):
			_, _ = w.Write([]byte(`{"code":0,"column_meta":[["name","VARCHAR",64]],"data":[["iot_metrics"]],"rows":1}`))
		case strings.Contains(q, "STABLES"):
			_, _ = w.Write([]byte(`{"code":0,"column_meta":[["stable_name","VARCHAR",64]],"data":[["meters"]],"rows":1}`))
		case strings.Contains(q, "TABLES"):
			_, _ = w.Write([]byte(`{"code":0,"column_meta":[["table_name","VARCHAR",64]],"data":[["d1001"]],"rows":1}`))
		case strings.HasPrefix(q, "DESCRIBE"):
			_, _ = w.Write([]byte(`{"code":0,"column_meta":[["field","VARCHAR",64],["type","VARCHAR",32],["length","INT",4],["note","VARCHAR",16]],"data":[["ts","TIMESTAMP",8,""],["current","FLOAT",4,""],["location","VARCHAR",64,"TAG"]],"rows":3}`))
		case strings.HasPrefix(q, "SHOW CREATE"):
			_, _ = w.Write([]byte(`{"code":0,"column_meta":[["Table","VARCHAR",64],["Create Table","VARCHAR",256]],"data":[["meters","CREATE STABLE meters (ts TIMESTAMP, current FLOAT) TAGS (location VARCHAR(64))"]],"rows":1}`))
		default:
			_, _ = w.Write([]byte(`{"code":0,"column_meta":[["server_version()","VARCHAR",32]],"data":[["3.3.0.0"]],"rows":1}`))
		}
	}))
	defer srv.Close()

	u, _ := url.Parse(srv.URL)
	port, _ := strconv.Atoi(u.Port())
	d, err := GetDialect(EngineTDengine)
	if err != nil {
		t.Fatalf("GetDialect(tdengine): %v", err)
	}
	cfg := ConnectionConfig{Engine: EngineTDengine, Host: u.Hostname(), Port: port, Username: "root", Password: "taosdata"}
	dsn, err := d.BuildDSN(cfg, u.Hostname(), port, "iot_metrics")
	if err != nil {
		t.Fatalf("BuildDSN: %v", err)
	}
	conn, err := sql.Open(d.DriverName(), dsn)
	if err != nil {
		t.Fatalf("sql.Open: %v", err)
	}
	defer conn.Close()

	ctx := context.Background()
	if err := conn.PingContext(ctx); err != nil {
		t.Fatalf("Ping: %v", err)
	}
	dbs, err := d.ListDatabases(ctx, conn, cfg)
	if err != nil || len(dbs) != 1 || dbs[0] != "iot_metrics" {
		t.Fatalf("ListDatabases = %v, err=%v", dbs, err)
	}
	objs, err := d.ListObjects(ctx, conn, "iot_metrics", "")
	if err != nil || len(objs) != 2 {
		t.Fatalf("ListObjects = %+v, err=%v", objs, err)
	}
	schema, err := d.DescribeTable(ctx, conn, "iot_metrics", "", "meters")
	if err != nil || len(schema.Columns) != 3 || schema.Columns[2].Comment != "TAG" {
		t.Fatalf("DescribeTable = %+v, err=%v", schema, err)
	}
}

func TestRedisRESP2Client(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen mock redis: %v", err)
	}
	defer ln.Close()

	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go func(conn net.Conn) {
				defer conn.Close()
				r := bufio.NewReader(conn)
				for {
					val, err := readRESPValue(r)
					if err != nil {
						return
					}
					arr, ok := val.([]any)
					if !ok || len(arr) == 0 {
						return
					}
					cmd := strings.ToUpper(fmt.Sprint(arr[0]))
					switch cmd {
					case "PING":
						_, _ = conn.Write([]byte("+PONG\r\n"))
					case "SELECT", "SET", "EXPIRE", "PERSIST":
						_, _ = conn.Write([]byte("+OK\r\n"))
					case "CONFIG":
						_, _ = conn.Write([]byte("*2\r\n$9\r\ndatabases\r\n$2\r\n16\r\n"))
					case "DBSIZE":
						_, _ = conn.Write([]byte(":2\r\n"))
					case "SCAN":
						_, _ = conn.Write([]byte("*2\r\n$1\r\n0\r\n*1\r\n$8\r\napp:name\r\n"))
					case "TYPE":
						_, _ = conn.Write([]byte("+string\r\n"))
					case "TTL":
						_, _ = conn.Write([]byte(":-1\r\n"))
					case "GET":
						_, _ = conn.Write([]byte("$6\r\nzidong\r\n"))
					case "DEL":
						_, _ = conn.Write([]byte(":1\r\n"))
					default:
						_, _ = conn.Write([]byte("+OK\r\n"))
					}
				}
			}(c)
		}
	}()

	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portStr)
	client := NewRedisClient(ConnectionConfig{Engine: EngineRedis, Host: host, Port: port}, host, port)
	defer client.Close()

	ctx := context.Background()
	if err := client.Ping(ctx); err != nil {
		t.Fatalf("Ping: %v", err)
	}
	dbs, err := client.ListDatabases(ctx)
	if err != nil || len(dbs) != 16 {
		t.Fatalf("ListDatabases = %v, err=%v", dbs, err)
	}
	scan, err := client.ScanKeys(ctx, "db0", "*", "0", 50)
	if err != nil || len(scan.Keys) != 1 || scan.Keys[0].Key != "app:name" {
		t.Fatalf("ScanKeys = %+v, err=%v", scan, err)
	}
	detail, err := client.GetKeyDetail(ctx, "db0", "app:name")
	if err != nil || detail.Value != "zidong" {
		t.Fatalf("GetKeyDetail = %+v, err=%v", detail, err)
	}
	out, _, err := client.ExecCommand(ctx, "db0", `GET "app:name"`)
	if err != nil || out != "zidong" {
		t.Fatalf("ExecCommand = %q, err=%v", out, err)
	}
}

func TestAllCapabilitiesIncludesNewEngines(t *testing.T) {
	caps := AllCapabilities()
	seen := map[EngineType]bool{}
	for _, c := range caps {
		seen[c.Engine] = true
	}
	expected := []EngineType{
		EngineMySQL, EngineMariaDB, EnginePostgres, EngineKingbase,
		EngineSQLite, EngineSQLServer, EngineOracle, EngineDameng,
		EngineDoris, EngineStarRocks, EngineClickHouse, EngineTDengine,
		EngineMilvus, EngineRedis, EngineMongoDB,
	}
	for _, e := range expected {
		if !seen[e] {
			t.Errorf("missing engine %q in AllCapabilities()", e)
		}
	}
}
