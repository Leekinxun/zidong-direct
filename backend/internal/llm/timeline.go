package llm

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

var ErrSnapshotNotFound = errors.New("文件回滚快照不存在")

const maxStoredSnapshots = 100
const maxSnapshotContentBytes = 512 * 1024

type FileSnapshot struct {
	ID            string `json:"id"`
	SessionKey    string `json:"sessionKey,omitempty"` // terminalSessionId or aiSessionId
	TargetType    string `json:"targetType"`           // "terminal_session" | "ssh_host"
	TargetID      string `json:"targetId"`
	TargetLabel   string `json:"targetLabel,omitempty"`
	FilePath      string `json:"filePath"`
	ExistedBefore bool   `json:"existedBefore"`
	BeforeContent string `json:"beforeContent"`
	AfterContent  string `json:"afterContent"`
	Diff          string `json:"diff"`
	Additions     int    `json:"additions"`
	Deletions     int    `json:"deletions"`
	CreatedAt     int64  `json:"createdAt"`
	RolledBack    bool   `json:"rolledBack"`
	RolledBackAt  int64  `json:"rolledBackAt,omitempty"`
}

type FileSnapshotView struct {
	ID            string `json:"id"`
	SessionKey    string `json:"sessionKey,omitempty"`
	TargetType    string `json:"targetType"`
	TargetID      string `json:"targetId"`
	TargetLabel   string `json:"targetLabel,omitempty"`
	FilePath      string `json:"filePath"`
	ExistedBefore bool   `json:"existedBefore"`
	Diff          string `json:"diff"`
	Additions     int    `json:"additions"`
	Deletions     int    `json:"deletions"`
	CreatedAt     int64  `json:"createdAt"`
	RolledBack    bool   `json:"rolledBack"`
	RolledBackAt  int64  `json:"rolledBackAt,omitempty"`
}

func (f FileSnapshot) View() FileSnapshotView {
	return FileSnapshotView{
		ID:            f.ID,
		SessionKey:    f.SessionKey,
		TargetType:    f.TargetType,
		TargetID:      f.TargetID,
		TargetLabel:   f.TargetLabel,
		FilePath:      f.FilePath,
		ExistedBefore: f.ExistedBefore,
		Diff:          f.Diff,
		Additions:     f.Additions,
		Deletions:     f.Deletions,
		CreatedAt:     f.CreatedAt,
		RolledBack:    f.RolledBack,
		RolledBackAt:  f.RolledBackAt,
	}
}

type TimelineStore struct {
	mu        sync.RWMutex
	filePath  string
	snapshots map[string]FileSnapshot
}

func NewTimelineStore(metaDir string) (*TimelineStore, error) {
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		return nil, err
	}
	s := &TimelineStore{
		filePath:  filepath.Join(metaDir, "ai_timeline.json"),
		snapshots: make(map[string]FileSnapshot),
	}
	raw, err := os.ReadFile(s.filePath)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	var list []FileSnapshot
	if err := json.Unmarshal(raw, &list); err != nil {
		return s, nil
	}
	for _, snap := range list {
		if snap.ID != "" {
			s.snapshots[snap.ID] = snap
		}
	}
	return s, nil
}

func (s *TimelineStore) Record(snap FileSnapshot) (FileSnapshot, error) {
	if len(snap.BeforeContent) > maxSnapshotContentBytes || len(snap.AfterContent) > maxSnapshotContentBytes {
		return FileSnapshot{}, errors.New("文件内容过大，超出快照保存限制 (512KB)")
	}
	s.mu.Lock()
	defer s.mu.Unlock()

	if snap.ID == "" {
		snap.ID = newSnapshotID()
	}
	if snap.CreatedAt == 0 {
		snap.CreatedAt = time.Now().UnixMilli()
	}
	s.snapshots[snap.ID] = snap

	// Evict oldest snapshots beyond maxStoredSnapshots
	if len(s.snapshots) > maxStoredSnapshots {
		all := make([]FileSnapshot, 0, len(s.snapshots))
		for _, item := range s.snapshots {
			all = append(all, item)
		}
		sort.Slice(all, func(i, j int) bool { return all[i].CreatedAt > all[j].CreatedAt })
		next := make(map[string]FileSnapshot, maxStoredSnapshots)
		for i := 0; i < maxStoredSnapshots && i < len(all); i++ {
			next[all[i].ID] = all[i]
		}
		s.snapshots = next
	}

	if err := s.saveLocked(); err != nil {
		return FileSnapshot{}, err
	}
	return snap, nil
}

func (s *TimelineStore) Get(id string) (FileSnapshot, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	snap, ok := s.snapshots[id]
	if !ok {
		return FileSnapshot{}, ErrSnapshotNotFound
	}
	return snap, nil
}

func (s *TimelineStore) List(sessionKey string) []FileSnapshotView {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]FileSnapshotView, 0, len(s.snapshots))
	for _, snap := range s.snapshots {
		if sessionKey != "" && snap.SessionKey != sessionKey {
			continue
		}
		out = append(out, snap.View())
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt > out[j].CreatedAt })
	return out
}

func (s *TimelineStore) MarkRolledBack(id string) (FileSnapshotView, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	snap, ok := s.snapshots[id]
	if !ok {
		return FileSnapshotView{}, ErrSnapshotNotFound
	}
	snap.RolledBack = true
	snap.RolledBackAt = time.Now().UnixMilli()
	s.snapshots[id] = snap
	if err := s.saveLocked(); err != nil {
		return FileSnapshotView{}, err
	}
	return snap.View(), nil
}

func (s *TimelineStore) saveLocked() error {
	list := make([]FileSnapshot, 0, len(s.snapshots))
	for _, snap := range s.snapshots {
		list = append(list, snap)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].CreatedAt > list[j].CreatedAt })

	tmp, err := os.CreateTemp(filepath.Dir(s.filePath), "ai_timeline-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	enc := json.NewEncoder(tmp)
	enc.SetIndent("", "  ")
	if err := enc.Encode(list); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), s.filePath)
}

func newSnapshotID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return "snap-" + hex.EncodeToString(b[:])
}

// BuildUnifiedDiff computes a concise unified diff with 3 lines of context and addition/deletion counts.
func BuildUnifiedDiff(filePath, before, after string) (string, int, int) {
	if before == after {
		return "(无内容变化)", 0, 0
	}
	a := splitLines(before)
	b := splitLines(after)

	type op struct {
		kind byte // ' ', '-', '+'
		line string
	}

	var ops []op
	// Strip common prefix and suffix to keep DP matrix tiny even on large files
	prefix := 0
	for prefix < len(a) && prefix < len(b) && a[prefix] == b[prefix] {
		prefix++
	}
	suffix := 0
	for suffix < len(a)-prefix && suffix < len(b)-prefix && a[len(a)-1-suffix] == b[len(b)-1-suffix] {
		suffix++
	}

	for i := 0; i < prefix; i++ {
		ops = append(ops, op{' ', a[i]})
	}

	midA := a[prefix : len(a)-suffix]
	midB := b[prefix : len(b)-suffix]

	if len(midA)*len(midB) <= 250000 {
		// Exact LCS DP on the changed middle region
		m, n := len(midA), len(midB)
		dp := make([][]int, m+1)
		for i := range dp {
			dp[i] = make([]int, n+1)
		}
		for i := m - 1; i >= 0; i-- {
			for j := n - 1; j >= 0; j-- {
				if midA[i] == midB[j] {
					dp[i][j] = dp[i+1][j+1] + 1
				} else if dp[i+1][j] >= dp[i][j+1] {
					dp[i][j] = dp[i+1][j]
				} else {
					dp[i][j] = dp[i][j+1]
				}
			}
		}
		i, j := 0, 0
		for i < m && j < n {
			if midA[i] == midB[j] {
				ops = append(ops, op{' ', midA[i]})
				i++
				j++
			} else if dp[i+1][j] >= dp[i][j+1] {
				ops = append(ops, op{'-', midA[i]})
				i++
			} else {
				ops = append(ops, op{'+', midB[j]})
				j++
			}
		}
		for i < m {
			ops = append(ops, op{'-', midA[i]})
			i++
		}
		for j < n {
			ops = append(ops, op{'+', midB[j]})
			j++
		}
	} else {
		for _, line := range midA {
			ops = append(ops, op{'-', line})
		}
		for _, line := range midB {
			ops = append(ops, op{'+', line})
		}
	}

	for i := len(a) - suffix; i < len(a); i++ {
		ops = append(ops, op{' ', a[i]})
	}

	additions := 0
	deletions := 0
	for _, o := range ops {
		if o.kind == '+' {
			additions++
		} else if o.kind == '-' {
			deletions++
		}
	}

	// Render unified diff hunks with 3 lines of context
	const ctxLines = 3
	changed := make([]bool, len(ops))
	for i, o := range ops {
		if o.kind != ' ' {
			lo := i - ctxLines
			if lo < 0 {
				lo = 0
			}
			hi := i + ctxLines
			if hi >= len(ops) {
				hi = len(ops) - 1
			}
			for k := lo; k <= hi; k++ {
				changed[k] = true
			}
		}
	}

	var sb strings.Builder
	sb.WriteString(fmt.Sprintf("--- a%s\n+++ b%s\n", filePath, filePath))
	inHunk := false
	lineA, lineB := 1, 1
	emittedLines := 0
	const maxDiffLines = 220

	for i, o := range ops {
		if changed[i] {
			if !inHunk {
				sb.WriteString(fmt.Sprintf("@@ -%d +%d @@\n", lineA, lineB))
				inHunk = true
			}
			if emittedLines < maxDiffLines {
				sb.WriteByte(o.kind)
				sb.WriteString(o.line)
				sb.WriteByte('\n')
				emittedLines++
			}
		} else {
			inHunk = false
		}
		switch o.kind {
		case ' ':
			lineA++
			lineB++
		case '-':
			lineA++
		case '+':
			lineB++
		}
	}
	if emittedLines >= maxDiffLines {
		sb.WriteString("... (Diff 过长已截断)\n")
	}
	return strings.TrimRight(sb.String(), "\n"), additions, deletions
}

func splitLines(s string) []string {
	if s == "" {
		return nil
	}
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.TrimSuffix(s, "\n")
	return strings.Split(s, "\n")
}
