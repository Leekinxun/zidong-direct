package llm

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

var ErrSessionNotFound = errors.New("AI 会话不存在")

type ChatSession struct {
	ID           string            `json:"id"`
	Title        string            `json:"title"`
	ProviderID   string            `json:"providerId,omitempty"`
	BoundHostIDs []string          `json:"boundHostIds,omitempty"`
	BoundConnIDs []string          `json:"boundConnIds,omitempty"`
	Messages     []json.RawMessage `json:"messages"`
	CreatedAt    int64             `json:"createdAt"`
	UpdatedAt    int64             `json:"updatedAt"`
}

type SessionSummary struct {
	ID           string   `json:"id"`
	Title        string   `json:"title"`
	ProviderID   string   `json:"providerId,omitempty"`
	BoundHostIDs []string `json:"boundHostIds,omitempty"`
	BoundConnIDs []string `json:"boundConnIds,omitempty"`
	MessageCount int      `json:"messageCount"`
	CreatedAt    int64    `json:"createdAt"`
	UpdatedAt    int64    `json:"updatedAt"`
}

func (c ChatSession) Summary() SessionSummary {
	return SessionSummary{
		ID:           c.ID,
		Title:        c.Title,
		ProviderID:   c.ProviderID,
		BoundHostIDs: c.BoundHostIDs,
		BoundConnIDs: c.BoundConnIDs,
		MessageCount: len(c.Messages),
		CreatedAt:    c.CreatedAt,
		UpdatedAt:    c.UpdatedAt,
	}
}

type SessionStore struct {
	mu       sync.RWMutex
	filePath string
	sessions map[string]ChatSession
}

func NewSessionStore(metaDir string) (*SessionStore, error) {
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		return nil, err
	}
	s := &SessionStore{
		filePath: filepath.Join(metaDir, "ai_sessions.json"),
		sessions: make(map[string]ChatSession),
	}
	raw, err := os.ReadFile(s.filePath)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	var list []ChatSession
	if err := json.Unmarshal(raw, &list); err != nil {
		return s, nil
	}
	for _, sess := range list {
		if sess.ID != "" {
			if sess.Messages == nil {
				sess.Messages = []json.RawMessage{}
			}
			s.sessions[sess.ID] = sess
		}
	}
	return s, nil
}

func (s *SessionStore) List() []SessionSummary {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]SessionSummary, 0, len(s.sessions))
	for _, sess := range s.sessions {
		out = append(out, sess.Summary())
	}
	sort.Slice(out, func(i, j int) bool { return out[i].UpdatedAt > out[j].UpdatedAt })
	return out
}

func (s *SessionStore) Get(id string) (ChatSession, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	sess, ok := s.sessions[id]
	if !ok {
		return ChatSession{}, ErrSessionNotFound
	}
	return sess, nil
}

func (s *SessionStore) Create(title, providerID string, boundHostIDs, boundConnIDs []string) (ChatSession, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UnixMilli()
	title = strings.TrimSpace(title)
	if title == "" {
		title = "新对话"
	}
	sess := ChatSession{
		ID:           newSessionID(),
		Title:        title,
		ProviderID:   providerID,
		BoundHostIDs: dedupeStrings(boundHostIDs),
		BoundConnIDs: dedupeStrings(boundConnIDs),
		Messages:     []json.RawMessage{},
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	s.sessions[sess.ID] = sess
	if err := s.saveLocked(); err != nil {
		delete(s.sessions, sess.ID)
		return ChatSession{}, err
	}
	return sess, nil
}

func (s *SessionStore) Update(id string, title *string, providerID *string, boundHostIDs *[]string, boundConnIDs *[]string, messages *[]json.RawMessage) (ChatSession, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	existing, ok := s.sessions[id]
	if !ok {
		return ChatSession{}, ErrSessionNotFound
	}
	updated := existing
	if title != nil {
		t := strings.TrimSpace(*title)
		if t != "" {
			updated.Title = t
		}
	}
	if providerID != nil {
		updated.ProviderID = strings.TrimSpace(*providerID)
	}
	if boundHostIDs != nil {
		updated.BoundHostIDs = dedupeStrings(*boundHostIDs)
	}
	if boundConnIDs != nil {
		updated.BoundConnIDs = dedupeStrings(*boundConnIDs)
	}
	if messages != nil {
		if *messages == nil {
			updated.Messages = []json.RawMessage{}
		} else {
			updated.Messages = *messages
		}
	}
	updated.UpdatedAt = time.Now().UnixMilli()
	s.sessions[id] = updated
	if err := s.saveLocked(); err != nil {
		s.sessions[id] = existing
		return ChatSession{}, err
	}
	return updated, nil
}

func (s *SessionStore) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	existing, ok := s.sessions[id]
	if !ok {
		return nil
	}
	delete(s.sessions, id)
	if err := s.saveLocked(); err != nil {
		s.sessions[id] = existing
		return err
	}
	return nil
}

func (s *SessionStore) saveLocked() error {
	list := make([]ChatSession, 0, len(s.sessions))
	for _, sess := range s.sessions {
		list = append(list, sess)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].UpdatedAt > list[j].UpdatedAt })

	tmp, err := os.CreateTemp(filepath.Dir(s.filePath), "ai_sessions-*.tmp")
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

func dedupeStrings(in []string) []string {
	if len(in) == 0 {
		return nil
	}
	seen := make(map[string]bool, len(in))
	out := make([]string, 0, len(in))
	for _, v := range in {
		v = strings.TrimSpace(v)
		if v != "" && !seen[v] {
			seen[v] = true
			out = append(out, v)
		}
	}
	return out
}

func newSessionID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return "aisess-" + hex.EncodeToString(b[:])
}
