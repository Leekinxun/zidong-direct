package llm

import (
	"strings"
)

// IsReadOnlyShellCommand returns true ONLY when every command segment in cmd
// is a vetted read-only diagnostic command with no write/redirection/subshell syntax.
// Anything uncertain returns false so the user gets an explicit approval prompt.
func IsReadOnlyShellCommand(cmd string) bool {
	trimmed := strings.TrimSpace(cmd)
	if trimmed == "" || len(trimmed) > 4096 {
		return false
	}
	if strings.ContainsAny(trimmed, "\n\r") {
		return false
	}

	// Disallow redirection, command substitution, backgrounding, or subshells outside quotes.
	if hasDangerousShellSyntax(trimmed) {
		return false
	}

	segments, ok := splitShellSegments(trimmed)
	if !ok || len(segments) == 0 {
		return false
	}

	for _, seg := range segments {
		if !isReadOnlySegment(seg) {
			return false
		}
	}
	return true
}

func hasDangerousShellSyntax(cmd string) bool {
	inSingle := false
	inDouble := false
	escaped := false

	for i := 0; i < len(cmd); i++ {
		c := cmd[i]
		if escaped {
			escaped = false
			continue
		}
		if c == '\\' && !inSingle {
			escaped = true
			continue
		}
		if c == '\'' && !inDouble {
			inSingle = !inSingle
			continue
		}
		if c == '"' && !inSingle {
			inDouble = !inDouble
			continue
		}
		if inSingle {
			continue
		}
		// Inside double quotes, ` and $( are still executed by the shell!
		if c == '`' {
			return true
		}
		if c == '$' && i+1 < len(cmd) && cmd[i+1] == '(' {
			return true
		}
		if inDouble {
			continue
		}
		// Outside any quotes:
		if c == '>' || c == '<' || c == '(' || c == ')' {
			return true
		}
		// Single '&' (background execution) is disallowed; '&&' is handled in splitShellSegments.
		if c == '&' {
			prevAmp := i > 0 && cmd[i-1] == '&'
			nextAmp := i+1 < len(cmd) && cmd[i+1] == '&'
			if !prevAmp && !nextAmp {
				return true
			}
		}
	}
	// Unclosed quote -> treat as unsafe
	return inSingle || inDouble || escaped
}

func splitShellSegments(cmd string) ([]string, bool) {
	var segments []string
	var cur strings.Builder
	inSingle := false
	inDouble := false
	escaped := false

	flush := func() bool {
		s := strings.TrimSpace(cur.String())
		cur.Reset()
		if s == "" {
			return false
		}
		segments = append(segments, s)
		return true
	}

	for i := 0; i < len(cmd); i++ {
		c := cmd[i]
		if escaped {
			cur.WriteByte(c)
			escaped = false
			continue
		}
		if c == '\\' && !inSingle {
			cur.WriteByte(c)
			escaped = true
			continue
		}
		if c == '\'' && !inDouble {
			inSingle = !inSingle
			cur.WriteByte(c)
			continue
		}
		if c == '"' && !inSingle {
			inDouble = !inDouble
			cur.WriteByte(c)
			continue
		}
		if !inSingle && !inDouble {
			if c == '|' {
				if !flush() {
					return nil, false
				}
				if i+1 < len(cmd) && cmd[i+1] == '|' {
					i++
				}
				continue
			}
			if c == ';' {
				if !flush() {
					return nil, false
				}
				continue
			}
			if c == '&' && i+1 < len(cmd) && cmd[i+1] == '&' {
				if !flush() {
					return nil, false
				}
				i++
				continue
			}
		}
		cur.WriteByte(c)
	}
	if !flush() {
		return nil, false
	}
	return segments, true
}

func tokenizeSegment(seg string) []string {
	var tokens []string
	var cur strings.Builder
	inSingle := false
	inDouble := false
	escaped := false

	for i := 0; i < len(seg); i++ {
		c := seg[i]
		if escaped {
			cur.WriteByte(c)
			escaped = false
			continue
		}
		if c == '\\' && !inSingle {
			escaped = true
			continue
		}
		if c == '\'' && !inDouble {
			inSingle = !inSingle
			continue
		}
		if c == '"' && !inSingle {
			inDouble = !inDouble
			continue
		}
		if !inSingle && !inDouble && (c == ' ' || c == '\t') {
			if cur.Len() > 0 {
				tokens = append(tokens, cur.String())
				cur.Reset()
			}
			continue
		}
		cur.WriteByte(c)
	}
	if cur.Len() > 0 {
		tokens = append(tokens, cur.String())
	}
	return tokens
}

var simpleReadOnlyCommands = map[string]bool{
	// System / hardware / GPU / network
	"uname": true, "hostname": true, "uptime": true, "whoami": true, "id": true,
	"date": true, "cal": true, "nproc": true, "lscpu": true, "lspci": true,
	"lsusb": true, "free": true, "df": true, "du": true, "lsblk": true,
	"mount": true, "ps": true, "pgrep": true, "nvidia-smi": true, "rocm-smi": true,
	"lsof": true, "ss": true, "netstat": true, "ifconfig": true, "dig": true,
	"nslookup": true, "host": true, "env": true, "printenv": true, "which": true,
	"whereis": true, "type": true, "echo": true, "printf": true, "dmesg": true,
	"vmstat": true, "iostat": true, "mpstat": true, "sar": true, "last": true, "w": true, "who": true,
	// File & text inspection
	"pwd": true, "ls": true, "ll": true, "la": true, "dir": true, "stat": true,
	"file": true, "wc": true, "head": true, "tail": true, "cat": true, "tac": true,
	"nl": true, "grep": true, "egrep": true, "fgrep": true, "rg": true, "tree": true,
	"md5sum": true, "sha256sum": true, "sha1sum": true, "cksum": true,
	"readlink": true, "realpath": true, "basename": true, "dirname": true, "diff": true,
	// Pure pipe filters
	"sort": true, "uniq": true, "cut": true, "tr": true, "jq": true, "column": true,
	"rev": true, "fold": true, "fmt": true, "paste": true, "comm": true, "strings": true,
	// Logs
	"journalctl": true,
}

func isReadOnlySegment(seg string) bool {
	tokens := tokenizeSegment(seg)
	if len(tokens) == 0 {
		return false
	}

	// Strip leading VAR=val env assignments? Reject for simplicity unless safe
	cmd := strings.ToLower(tokens[0])
	// Strip path prefix like /usr/bin/ls
	if idx := strings.LastIndex(cmd, "/"); idx >= 0 {
		cmd = cmd[idx+1:]
	}
	args := tokens[1:]

	if simpleReadOnlyCommands[cmd] {
		// Special guard: tail -f / journalctl -f would hang indefinitely; disallow blocking follow
		if cmd == "tail" || cmd == "journalctl" {
			for _, a := range args {
				if a == "-f" || a == "--follow" || strings.HasPrefix(a, "-f") {
					return false
				}
			}
		}
		return true
	}

	switch cmd {
	case "top":
		// Only batch single-iteration top (-b and -n)
		hasBatch := false
		for _, a := range args {
			if strings.Contains(a, "b") && strings.HasPrefix(a, "-") {
				hasBatch = true
			}
		}
		return hasBatch

	case "ping":
		// Require bounded -c count so it doesn't hang
		for _, a := range args {
			if a == "-c" || strings.HasPrefix(a, "-c") {
				return true
			}
		}
		return false

	case "find":
		for _, a := range args {
			la := strings.ToLower(a)
			if la == "-exec" || la == "-execdir" || la == "-ok" || la == "-okdir" || la == "-delete" || la == "-fls" || la == "-fprint" || la == "-fprintf" {
				return false
			}
		}
		return true

	case "sed":
		for _, a := range args {
			if a == "-i" || strings.HasPrefix(a, "-i") || a == "--in-place" || strings.HasPrefix(a, "--in-place=") {
				return false
			}
		}
		return true

	case "awk", "gawk", "mawk":
		joined := strings.ToLower(strings.Join(args, " "))
		if strings.Contains(joined, "system(") || strings.Contains(joined, "getline") || strings.Contains(joined, ">") {
			return false
		}
		return true

	case "ip":
		if len(args) == 0 {
			return false
		}
		sub := strings.ToLower(args[0])
		if sub == "-o" || sub == "-4" || sub == "-6" || sub == "-br" || sub == "-c" {
			if len(args) < 2 {
				return false
			}
			sub = strings.ToLower(args[1])
		}
		switch sub {
		case "a", "addr", "address", "r", "route", "l", "link", "n", "neigh", "rule":
			// Only allow default/show/list
			for _, a := range args {
				la := strings.ToLower(a)
				if la == "add" || la == "del" || la == "delete" || la == "set" || la == "change" || la == "replace" || la == "flush" {
					return false
				}
			}
			return true
		}
		return false

	case "systemctl":
		if len(args) == 0 {
			return false
		}
		sub := strings.ToLower(args[0])
		return sub == "status" || sub == "is-active" || sub == "is-enabled" || sub == "is-failed" ||
			sub == "list-units" || sub == "list-unit-files" || sub == "list-sockets" || sub == "list-timers" || sub == "show" || sub == "cat"

	case "docker":
		if len(args) == 0 {
			return false
		}
		sub := strings.ToLower(args[0])
		switch sub {
		case "ps", "images", "info", "version", "inspect", "top", "port", "diff", "history":
			return true
		case "logs":
			for _, a := range args[1:] {
				if a == "-f" || a == "--follow" {
					return false
				}
			}
			return true
		case "stats":
			for _, a := range args[1:] {
				if a == "--no-stream" {
					return true
				}
			}
			return false
		case "network", "volume", "container", "image":
			if len(args) >= 2 {
				act := strings.ToLower(args[1])
				return act == "ls" || act == "list" || act == "inspect"
			}
			return false
		case "compose":
			if len(args) >= 2 {
				act := strings.ToLower(args[1])
				return act == "ps" || act == "ls" || act == "config" || act == "images"
			}
			return false
		}
		return false

	case "git":
		if len(args) == 0 {
			return false
		}
		sub := strings.ToLower(args[0])
		return sub == "status" || sub == "log" || sub == "diff" || sub == "show" || sub == "branch" || sub == "tag" || sub == "remote" || sub == "rev-parse"

	case "python", "python3", "node", "npm", "go", "java", "gcc", "g++", "rustc", "cargo", "pip", "pip3", "conda", "nvcc":
		if len(args) == 1 && (args[0] == "-v" || args[0] == "-V" || args[0] == "--version" || args[0] == "version") {
			return true
		}
		if (cmd == "pip" || cmd == "pip3") && len(args) >= 1 && (args[0] == "list" || args[0] == "show" || args[0] == "freeze") {
			return true
		}
		if cmd == "conda" && len(args) >= 1 && (args[0] == "info" || args[0] == "list") {
			return true
		}
		return false
	}

	return false
}

// IsReadOnlySQL checks whether a SQL string is strictly a single read-only statement.
func IsReadOnlySQL(query string) bool {
	cleaned := stripSQLCommentsAndStrings(query)
	cleaned = strings.TrimSpace(cleaned)
	// Strip trailing semicolons
	cleaned = strings.TrimRight(cleaned, "; \t\n\r")
	if cleaned == "" {
		return false
	}
	// Reject multiple statements separated by semicolon
	if strings.Contains(cleaned, ";") {
		return false
	}

	upper := strings.ToUpper(cleaned)
	fields := strings.Fields(upper)
	if len(fields) == 0 {
		return false
	}

	first := fields[0]
	allowedStarts := map[string]bool{
		"SELECT":   true,
		"WITH":     true,
		"SHOW":     true,
		"DESCRIBE": true,
		"DESC":     true,
		"EXPLAIN":  true,
		"PRAGMA":   true,
	}
	if !allowedStarts[first] {
		return false
	}

	// Reject any mutating keywords anywhere in the stripped statement (e.g. CTE with DELETE/UPDATE/INSERT, SELECT INTO, PRAGMA write)
	forbidden := map[string]bool{
		"INSERT": true, "UPDATE": true, "DELETE": true, "DROP": true,
		"ALTER": true, "CREATE": true, "TRUNCATE": true, "REPLACE": true,
		"MERGE": true, "GRANT": true, "REVOKE": true, "EXEC": true,
		"EXECUTE": true, "CALL": true, "LOCK": true, "UNLOCK": true,
		"SET": true, "INTO": true,
	}
	for _, tok := range fields {
		// Trim punctuation like parentheses
		t := strings.Trim(tok, "(),")
		if forbidden[t] {
			return false
		}
	}
	// For PRAGMA, disallow '=' assignments
	if first == "PRAGMA" && strings.Contains(upper, "=") {
		return false
	}
	return true
}

func stripSQLCommentsAndStrings(s string) string {
	var out strings.Builder
	out.Grow(len(s))
	n := len(s)
	for i := 0; i < n; {
		// Line comment --
		if s[i] == '-' && i+1 < n && s[i+1] == '-' {
			i += 2
			for i < n && s[i] != '\n' {
				i++
			}
			out.WriteByte(' ')
			continue
		}
		// Block comment /* ... */
		if s[i] == '/' && i+1 < n && s[i+1] == '*' {
			i += 2
			for i+1 < n && !(s[i] == '*' && s[i+1] == '/') {
				i++
			}
			if i+1 < n {
				i += 2
			}
			out.WriteByte(' ')
			continue
		}
		// Single-quoted string
		if s[i] == '\'' {
			i++
			for i < n {
				if s[i] == '\'' {
					if i+1 < n && s[i+1] == '\'' {
						i += 2
						continue
					}
					i++
					break
				}
				if s[i] == '\\' && i+1 < n {
					i += 2
					continue
				}
				i++
			}
			out.WriteString(" '' ")
			continue
		}
		out.WriteByte(s[i])
		i++
	}
	return out.String()
}
