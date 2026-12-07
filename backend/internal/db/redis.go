package db

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// RedisCapabilities describes the Redis engine capabilities.
func RedisCapabilities() EngineCapabilities {
	return EngineCapabilities{
		Engine:              EngineRedis,
		DefaultPort:         6379,
		SupportsSchemas:     false,
		SupportsSSH:         true,
		SupportsAlterColumn: false,
		SupportsForeignKeys: false,
		DataTypes:           []string{"string", "hash", "list", "set", "zset", "stream"},
	}
}

// RedisClient is a pure-Go RESP2 TCP/TLS client for Redis (zero third-party deps, Go 1.20 / Win7 safe).
type RedisClient struct {
	mu           sync.Mutex
	addr         string
	username     string
	password     string
	defaultDB    int
	useTLS       bool
	insecureTLS  bool
	conn         net.Conn
	reader       *bufio.Reader
	selectedDB   int
}

func NewRedisClient(cfg ConnectionConfig, targetHost string, targetPort int) *RedisClient {
	if targetPort <= 0 {
		targetPort = 6379
	}
	dbIdx := 0
	if s := strings.TrimSpace(cfg.Database); s != "" {
		s = strings.TrimPrefix(strings.ToLower(s), "db")
		if n, err := strconv.Atoi(s); err == nil && n >= 0 {
			dbIdx = n
		}
	}
	ssl := strings.ToLower(strings.TrimSpace(cfg.SSLMode))
	useTLS := ssl == "require" || ssl == "verify-full" || ssl == "true"
	insecure := cfg.TrustServerCer || ssl == "require"

	return &RedisClient{
		addr:        net.JoinHostPort(strings.TrimSpace(targetHost), strconv.Itoa(targetPort)),
		username:    strings.TrimSpace(cfg.Username),
		password:    cfg.Password,
		defaultDB:   dbIdx,
		useTLS:      useTLS,
		insecureTLS: insecure,
		selectedDB:  -1,
	}
}

func (c *RedisClient) Close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn != nil {
		_ = c.conn.Close()
		c.conn = nil
		c.reader = nil
		c.selectedDB = -1
	}
}

func (c *RedisClient) ensureConnLocked(ctx context.Context) error {
	if c.conn != nil {
		return nil
	}
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	var conn net.Conn
	var err error
	if c.useTLS {
		conn, err = tls.DialWithDialer(dialer, "tcp", c.addr, &tls.Config{
			InsecureSkipVerify: c.insecureTLS, //nolint:gosec
		})
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", c.addr)
	}
	if err != nil {
		return fmt.Errorf("connect redis (%s): %w", c.addr, err)
	}
	c.conn = conn
	c.reader = bufio.NewReaderSize(conn, 64*1024)
	c.selectedDB = 0

	if c.password != "" {
		var authErr error
		if c.username != "" {
			_, authErr = c.doRawLocked(ctx, "AUTH", c.username, c.password)
			if authErr != nil && strings.Contains(strings.ToLower(authErr.Error()), "wrong number of arguments") {
				_, authErr = c.doRawLocked(ctx, "AUTH", c.password)
			}
		} else {
			_, authErr = c.doRawLocked(ctx, "AUTH", c.password)
		}
		if authErr != nil {
			_ = c.conn.Close()
			c.conn = nil
			c.reader = nil
			return fmt.Errorf("Redis 认证失败: %w", authErr)
		}
	}
	return nil
}

func (c *RedisClient) Do(ctx context.Context, dbIdx int, args ...string) (any, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	val, err := c.doWithSelectLocked(ctx, dbIdx, args...)
	if err != nil && isRedisConnBroken(err) {
		// Reconnect once transparently on stale idle socket
		if c.conn != nil {
			_ = c.conn.Close()
			c.conn = nil
			c.reader = nil
			c.selectedDB = -1
		}
		return c.doWithSelectLocked(ctx, dbIdx, args...)
	}
	return val, err
}

func isRedisConnBroken(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, io.EOF) || errors.Is(err, net.ErrClosed) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "broken pipe") || strings.Contains(msg, "connection reset") || strings.Contains(msg, "eof")
}

func (c *RedisClient) doWithSelectLocked(ctx context.Context, dbIdx int, args ...string) (any, error) {
	if err := c.ensureConnLocked(ctx); err != nil {
		return nil, err
	}
	if dbIdx >= 0 && dbIdx != c.selectedDB {
		if _, err := c.doRawLocked(ctx, "SELECT", strconv.Itoa(dbIdx)); err != nil {
			return nil, err
		}
		c.selectedDB = dbIdx
	}
	return c.doRawLocked(ctx, args...)
}

func (c *RedisClient) doRawLocked(ctx context.Context, args ...string) (any, error) {
	if deadline, ok := ctx.Deadline(); ok {
		_ = c.conn.SetDeadline(deadline)
	} else {
		_ = c.conn.SetDeadline(time.Now().Add(30 * time.Second))
	}
	defer func() {
		if c.conn != nil {
			_ = c.conn.SetDeadline(time.Time{})
		}
	}()

	var sb strings.Builder
	sb.WriteString("*")
	sb.WriteString(strconv.Itoa(len(args)))
	sb.WriteString("\r\n")
	for _, arg := range args {
		sb.WriteString("$")
		sb.WriteString(strconv.Itoa(len(arg)))
		sb.WriteString("\r\n")
		sb.WriteString(arg)
		sb.WriteString("\r\n")
	}
	if _, err := io.WriteString(c.conn, sb.String()); err != nil {
		return nil, err
	}
	return readRESPValue(c.reader)
}

func readRESPValue(r *bufio.Reader) (any, error) {
	line, err := r.ReadString('\n')
	if err != nil {
		return nil, err
	}
	line = strings.TrimRight(line, "\r\n")
	if len(line) == 0 {
		return nil, errors.New("empty RESP response")
	}
	prefix := line[0]
	payload := line[1:]

	switch prefix {
	case '+':
		return payload, nil
	case '-':
		return nil, errors.New(payload)
	case ':':
		n, err := strconv.ParseInt(payload, 10, 64)
		if err != nil {
			return nil, err
		}
		return n, nil
	case '$':
		n, err := strconv.Atoi(payload)
		if err != nil {
			return nil, err
		}
		if n < 0 {
			return nil, nil
		}
		buf := make([]byte, n+2)
		if _, err := io.ReadFull(r, buf); err != nil {
			return nil, err
		}
		return string(buf[:n]), nil
	case '*':
		n, err := strconv.Atoi(payload)
		if err != nil {
			return nil, err
		}
		if n < 0 {
			return nil, nil
		}
		out := make([]any, 0, n)
		for i := 0; i < n; i++ {
			v, err := readRESPValue(r)
			if err != nil {
				return nil, err
			}
			out = append(out, v)
		}
		return out, nil
	default:
		return line, nil
	}
}

func parseRedisDBIndex(name string, fallback int) int {
	s := strings.TrimSpace(strings.ToLower(name))
	if s == "" {
		return fallback
	}
	s = strings.TrimPrefix(s, "db")
	if n, err := strconv.Atoi(s); err == nil && n >= 0 {
		return n
	}
	return fallback
}

// Ping verifies Redis connectivity & auth.
func (c *RedisClient) Ping(ctx context.Context) error {
	_, err := c.Do(ctx, c.defaultDB, "PING")
	return err
}

// ListDatabases returns db0..dbN (based on CONFIG GET databases or default 16).
func (c *RedisClient) ListDatabases(ctx context.Context) ([]string, error) {
	count := 16
	if raw, err := c.Do(ctx, -1, "CONFIG", "GET", "databases"); err == nil {
		if arr, ok := raw.([]any); ok && len(arr) >= 2 {
			if n, convErr := strconv.Atoi(fmt.Sprint(arr[1])); convErr == nil && n > 0 && n <= 64 {
				count = n
			}
		}
	}
	dbs := make([]string, 0, count)
	for i := 0; i < count; i++ {
		dbs = append(dbs, fmt.Sprintf("db%d", i))
	}
	return dbs, nil
}

// RedisServerInfo summarizes Redis server health and keyspace.
type RedisServerInfo struct {
	Version          string           `json:"version"`
	Mode             string           `json:"mode"`
	UsedMemoryHuman  string           `json:"usedMemoryHuman"`
	ConnectedClients string           `json:"connectedClients"`
	UptimeDays       string           `json:"uptimeDays"`
	DBSize           int64            `json:"dbSize"`
	Keyspace         map[string]int64 `json:"keyspace"`
}

func (c *RedisClient) GetInfo(ctx context.Context, dbName string) (RedisServerInfo, error) {
	dbIdx := parseRedisDBIndex(dbName, c.defaultDB)
	info := RedisServerInfo{Keyspace: map[string]int64{}}

	if sz, err := c.Do(ctx, dbIdx, "DBSIZE"); err == nil {
		if n, ok := sz.(int64); ok {
			info.DBSize = n
		}
	}
	raw, err := c.Do(ctx, dbIdx, "INFO")
	if err != nil {
		return info, nil
	}
	text, _ := raw.(string)
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		kv := strings.SplitN(line, ":", 2)
		if len(kv) != 2 {
			continue
		}
		k, v := kv[0], kv[1]
		switch k {
		case "redis_version":
			info.Version = v
		case "redis_mode":
			info.Mode = v
		case "used_memory_human":
			info.UsedMemoryHuman = v
		case "connected_clients":
			info.ConnectedClients = v
		case "uptime_in_days":
			info.UptimeDays = v
		default:
			if strings.HasPrefix(k, "db") && strings.Contains(v, "keys=") {
				for _, part := range strings.Split(v, ",") {
					if strings.HasPrefix(part, "keys=") {
						if n, e := strconv.ParseInt(strings.TrimPrefix(part, "keys="), 10, 64); e == nil {
							info.Keyspace[k] = n
						}
					}
				}
			}
		}
	}
	return info, nil
}

// RedisKeyEntry is a lightweight summary returned by SCAN.
type RedisKeyEntry struct {
	Key  string `json:"key"`
	Type string `json:"type"`
	TTL  int64  `json:"ttl"` // -1 = no expiry, -2 = missing
}

type RedisScanResult struct {
	Cursor string          `json:"cursor"`
	Keys   []RedisKeyEntry `json:"keys"`
	DBSize int64           `json:"dbSize"`
}

func (c *RedisClient) ScanKeys(ctx context.Context, dbName, pattern, cursor string, count int) (RedisScanResult, error) {
	dbIdx := parseRedisDBIndex(dbName, c.defaultDB)
	if strings.TrimSpace(pattern) == "" {
		pattern = "*"
	}
	if strings.TrimSpace(cursor) == "" {
		cursor = "0"
	}
	if count <= 0 || count > 500 {
		count = 100
	}

	raw, err := c.Do(ctx, dbIdx, "SCAN", cursor, "MATCH", pattern, "COUNT", strconv.Itoa(count))
	if err != nil {
		return RedisScanResult{}, err
	}
	arr, ok := raw.([]any)
	if !ok || len(arr) < 2 {
		return RedisScanResult{}, errors.New("unexpected Redis SCAN response")
	}
	nextCursor := fmt.Sprint(arr[0])
	rawKeys, _ := arr[1].([]any)

	keyNames := make([]string, 0, len(rawKeys))
	seen := map[string]bool{}
	for _, rk := range rawKeys {
		k := fmt.Sprint(rk)
		if !seen[k] {
			seen[k] = true
			keyNames = append(keyNames, k)
		}
	}
	sort.Strings(keyNames)

	entries := make([]RedisKeyEntry, 0, len(keyNames))
	for _, k := range keyNames {
		t := "string"
		if tr, tErr := c.Do(ctx, dbIdx, "TYPE", k); tErr == nil && tr != nil {
			t = fmt.Sprint(tr)
		}
		var ttl int64 = -1
		if tr, ttlErr := c.Do(ctx, dbIdx, "TTL", k); ttlErr == nil {
			if n, ok := tr.(int64); ok {
				ttl = n
			}
		}
		entries = append(entries, RedisKeyEntry{Key: k, Type: t, TTL: ttl})
	}

	var dbSize int64
	if sz, err := c.Do(ctx, dbIdx, "DBSIZE"); err == nil {
		if n, ok := sz.(int64); ok {
			dbSize = n
		}
	}

	return RedisScanResult{
		Cursor: nextCursor,
		Keys:   entries,
		DBSize: dbSize,
	}, nil
}

// RedisKeyDetail holds full value details for a single Redis key.
type RedisKeyDetail struct {
	Key    string `json:"key"`
	Type   string `json:"type"`
	TTL    int64  `json:"ttl"`
	Length int64  `json:"length"`
	Value  any    `json:"value"`
}

type RedisZSetMember struct {
	Member string `json:"member"`
	Score  string `json:"score"`
}

func (c *RedisClient) GetKeyDetail(ctx context.Context, dbName, key string) (RedisKeyDetail, error) {
	dbIdx := parseRedisDBIndex(dbName, c.defaultDB)
	tRaw, err := c.Do(ctx, dbIdx, "TYPE", key)
	if err != nil {
		return RedisKeyDetail{}, err
	}
	keyType := fmt.Sprint(tRaw)
	if keyType == "none" {
		return RedisKeyDetail{}, fmt.Errorf("Key %q 不存在或已过期", key)
	}
	var ttl int64 = -1
	if ttlRaw, err := c.Do(ctx, dbIdx, "TTL", key); err == nil {
		if n, ok := ttlRaw.(int64); ok {
			ttl = n
		}
	}

	detail := RedisKeyDetail{
		Key:  key,
		Type: keyType,
		TTL:  ttl,
	}

	switch keyType {
	case "string":
		val, err := c.Do(ctx, dbIdx, "GET", key)
		if err != nil {
			return detail, err
		}
		s := ""
		if val != nil {
			s = fmt.Sprint(val)
		}
		detail.Value = s
		detail.Length = int64(len(s))
	case "hash":
		raw, err := c.Do(ctx, dbIdx, "HGETALL", key)
		if err != nil {
			return detail, err
		}
		arr, _ := raw.([]any)
		m := make(map[string]string, len(arr)/2)
		for i := 0; i+1 < len(arr); i += 2 {
			m[fmt.Sprint(arr[i])] = fmt.Sprint(arr[i+1])
		}
		detail.Value = m
		detail.Length = int64(len(m))
	case "list":
		if ln, err := c.Do(ctx, dbIdx, "LLEN", key); err == nil {
			if n, ok := ln.(int64); ok {
				detail.Length = n
			}
		}
		raw, err := c.Do(ctx, dbIdx, "LRANGE", key, "0", "499")
		if err != nil {
			return detail, err
		}
		arr, _ := raw.([]any)
		items := make([]string, len(arr))
		for i, v := range arr {
			items[i] = fmt.Sprint(v)
		}
		detail.Value = items
	case "set":
		if ln, err := c.Do(ctx, dbIdx, "SCARD", key); err == nil {
			if n, ok := ln.(int64); ok {
				detail.Length = n
			}
		}
		raw, err := c.Do(ctx, dbIdx, "SMEMBERS", key)
		if err != nil {
			return detail, err
		}
		arr, _ := raw.([]any)
		items := make([]string, len(arr))
		for i, v := range arr {
			items[i] = fmt.Sprint(v)
		}
		sort.Strings(items)
		detail.Value = items
	case "zset":
		if ln, err := c.Do(ctx, dbIdx, "ZCARD", key); err == nil {
			if n, ok := ln.(int64); ok {
				detail.Length = n
			}
		}
		raw, err := c.Do(ctx, dbIdx, "ZRANGE", key, "0", "499", "WITHSCORES")
		if err != nil {
			return detail, err
		}
		arr, _ := raw.([]any)
		members := make([]RedisZSetMember, 0, len(arr)/2)
		for i := 0; i+1 < len(arr); i += 2 {
			members = append(members, RedisZSetMember{
				Member: fmt.Sprint(arr[i]),
				Score:  fmt.Sprint(arr[i+1]),
			})
		}
		detail.Value = members
	default:
		detail.Value = fmt.Sprintf("(暂不支持可视化编辑 %s 类型，可在下方 CLI 命令行中操作)", keyType)
	}
	return detail, nil
}

// RedisSetKeyRequest creates or overwrites a Redis key.
type RedisSetKeyRequest struct {
	Database string            `json:"database"`
	Key      string            `json:"key"`
	Type     string            `json:"type"` // string | hash | list | set | zset
	TTL      int64             `json:"ttl"`  // <= 0 means no expiration (PERSIST)
	String   string            `json:"stringValue,omitempty"`
	Hash     map[string]string `json:"hashValue,omitempty"`
	List     []string          `json:"listValue,omitempty"`
	Set      []string          `json:"setValue,omitempty"`
	ZSet     []RedisZSetMember `json:"zsetValue,omitempty"`
}

func (c *RedisClient) SetKey(ctx context.Context, req RedisSetKeyRequest) error {
	dbIdx := parseRedisDBIndex(req.Database, c.defaultDB)
	key := strings.TrimSpace(req.Key)
	if key == "" {
		return errors.New("Key 名称不能为空")
	}

	switch strings.ToLower(strings.TrimSpace(req.Type)) {
	case "", "string":
		if _, err := c.Do(ctx, dbIdx, "SET", key, req.String); err != nil {
			return err
		}
	case "hash":
		_, _ = c.Do(ctx, dbIdx, "DEL", key)
		if len(req.Hash) == 0 {
			return errors.New("Hash 至少需要一个字段")
		}
		args := make([]string, 0, 2+len(req.Hash)*2)
		args = append(args, "HSET", key)
		for k, v := range req.Hash {
			args = append(args, k, v)
		}
		if _, err := c.Do(ctx, dbIdx, args...); err != nil {
			return err
		}
	case "list":
		_, _ = c.Do(ctx, dbIdx, "DEL", key)
		if len(req.List) == 0 {
			return errors.New("List 至少需要一个元素")
		}
		args := append([]string{"RPUSH", key}, req.List...)
		if _, err := c.Do(ctx, dbIdx, args...); err != nil {
			return err
		}
	case "set":
		_, _ = c.Do(ctx, dbIdx, "DEL", key)
		if len(req.Set) == 0 {
			return errors.New("Set 至少需要一个成员")
		}
		args := append([]string{"SADD", key}, req.Set...)
		if _, err := c.Do(ctx, dbIdx, args...); err != nil {
			return err
		}
	case "zset":
		_, _ = c.Do(ctx, dbIdx, "DEL", key)
		if len(req.ZSet) == 0 {
			return errors.New("ZSet 至少需要一个成员")
		}
		args := make([]string, 0, 2+len(req.ZSet)*2)
		args = append(args, "ZADD", key)
		for _, m := range req.ZSet {
			score := strings.TrimSpace(m.Score)
			if score == "" {
				score = "0"
			}
			args = append(args, score, m.Member)
		}
		if _, err := c.Do(ctx, dbIdx, args...); err != nil {
			return err
		}
	default:
		return fmt.Errorf("不支持的 Redis 类型: %s", req.Type)
	}

	if req.TTL > 0 {
		if _, err := c.Do(ctx, dbIdx, "EXPIRE", key, strconv.FormatInt(req.TTL, 10)); err != nil {
			return err
		}
	} else {
		_, _ = c.Do(ctx, dbIdx, "PERSIST", key)
	}
	return nil
}

func (c *RedisClient) DeleteKeys(ctx context.Context, dbName string, keys []string) (int64, error) {
	if len(keys) == 0 {
		return 0, nil
	}
	dbIdx := parseRedisDBIndex(dbName, c.defaultDB)
	args := append([]string{"DEL"}, keys...)
	raw, err := c.Do(ctx, dbIdx, args...)
	if err != nil {
		return 0, err
	}
	if n, ok := raw.(int64); ok {
		return n, nil
	}
	return int64(len(keys)), nil
}

func (c *RedisClient) SetTTL(ctx context.Context, dbName, key string, ttl int64) error {
	dbIdx := parseRedisDBIndex(dbName, c.defaultDB)
	if ttl > 0 {
		_, err := c.Do(ctx, dbIdx, "EXPIRE", key, strconv.FormatInt(ttl, 10))
		return err
	}
	_, err := c.Do(ctx, dbIdx, "PERSIST", key)
	return err
}

// ExecCommand executes a raw Redis CLI command line and formats its output nicely.
func (c *RedisClient) ExecCommand(ctx context.Context, dbName, cmdLine string) (string, int64, error) {
	start := time.Now()
	args := splitRedisArgs(cmdLine)
	if len(args) == 0 {
		return "", 0, errors.New("命令不能为空")
	}
	dbIdx := parseRedisDBIndex(dbName, c.defaultDB)
	val, err := c.Do(ctx, dbIdx, args...)
	dur := time.Since(start).Milliseconds()
	if err != nil {
		return "", dur, err
	}
	return formatRESPOutput(val, 0), dur, nil
}

func splitRedisArgs(line string) []string {
	var args []string
	var cur strings.Builder
	inQuote := byte(0)
	escaped := false
	hasToken := false

	for i := 0; i < len(line); i++ {
		ch := line[i]
		if escaped {
			cur.WriteByte(ch)
			escaped = false
			hasToken = true
			continue
		}
		if ch == '\\' && inQuote != 0 {
			escaped = true
			continue
		}
		if inQuote != 0 {
			if ch == inQuote {
				inQuote = 0
			} else {
				cur.WriteByte(ch)
			}
			hasToken = true
			continue
		}
		if ch == '"' || ch == '\'' {
			inQuote = ch
			hasToken = true
			continue
		}
		if ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n' {
			if hasToken {
				args = append(args, cur.String())
				cur.Reset()
				hasToken = false
			}
			continue
		}
		cur.WriteByte(ch)
		hasToken = true
	}
	if hasToken {
		args = append(args, cur.String())
	}
	return args
}

func formatRESPOutput(v any, indent int) string {
	pad := strings.Repeat("  ", indent)
	switch val := v.(type) {
	case nil:
		return pad + "(nil)"
	case string:
		return pad + val
	case int64:
		return fmt.Sprintf("%s(integer) %d", pad, val)
	case []any:
		if len(val) == 0 {
			return pad + "(empty array)"
		}
		var sb strings.Builder
		for i, item := range val {
			if i > 0 {
				sb.WriteByte('\n')
			}
			if subArr, ok := item.([]any); ok {
				sb.WriteString(fmt.Sprintf("%s%d)\n%s", pad, i+1, formatRESPOutput(subArr, indent+1)))
			} else {
				sb.WriteString(fmt.Sprintf("%s%d) %s", pad, i+1, strings.TrimLeft(formatRESPOutput(item, 0), " ")))
			}
		}
		return sb.String()
	default:
		return pad + fmt.Sprint(val)
	}
}
