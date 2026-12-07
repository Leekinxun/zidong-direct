package store

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"web-db-client/internal/crypto"
)

var (
	ErrAPICollectionNotFound  = errors.New("API collection not found")
	ErrAPIEnvironmentNotFound = errors.New("API environment not found")
)

type APIKeyValue struct {
	Key         string `json:"key"`
	Value       string `json:"value"`
	Description string `json:"description,omitempty"`
	Enabled     bool   `json:"enabled"`
}

type APIAuthConfig struct {
	Type        string `json:"type"` // none | bearer | basic | apikey
	Token       string `json:"token,omitempty"`
	Username    string `json:"username,omitempty"`
	Password    string `json:"password,omitempty"`
	ApiKeyName  string `json:"apiKeyName,omitempty"`
	ApiKeyValue string `json:"apiKeyValue,omitempty"`
	ApiKeyIn    string `json:"apiKeyIn,omitempty"` // header | query
}

type APIBodyConfig struct {
	Mode      string        `json:"mode"` // none | json | raw | urlencoded | formdata
	Raw       string        `json:"raw,omitempty"`
	RawType   string        `json:"rawType,omitempty"` // text | json | xml | html | javascript
	FormItems []APIKeyValue `json:"formItems,omitempty"`
}

type APIRequestSettings struct {
	TimeoutSec      int    `json:"timeoutSec,omitempty"`
	InsecureTLS     bool   `json:"insecureTls"`
	FollowRedirects bool   `json:"followRedirects"`
	SSHHostID       string `json:"sshHostId,omitempty"`
}

type APIRequestDef struct {
	ID        string             `json:"id"`
	Name      string             `json:"name"`
	Method    string             `json:"method"`
	URL       string             `json:"url"`
	Params    []APIKeyValue      `json:"params,omitempty"`
	Headers   []APIKeyValue      `json:"headers,omitempty"`
	Auth      APIAuthConfig      `json:"auth"`
	Body      APIBodyConfig      `json:"body"`
	Settings  APIRequestSettings `json:"settings"`
	UpdatedAt time.Time          `json:"updatedAt"`
}

type APIFolder struct {
	ID       string          `json:"id"`
	Name     string          `json:"name"`
	Folders  []APIFolder     `json:"folders,omitempty"`
	Requests []APIRequestDef `json:"requests,omitempty"`
}

type APICollection struct {
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	Description string          `json:"description,omitempty"`
	Folders     []APIFolder     `json:"folders,omitempty"`
	Requests    []APIRequestDef `json:"requests,omitempty"`
	CreatedAt   time.Time       `json:"createdAt"`
	UpdatedAt   time.Time       `json:"updatedAt"`
}

type APIEnvironment struct {
	ID        string        `json:"id"`
	Name      string        `json:"name"`
	Variables []APIKeyValue `json:"variables"`
	UpdatedAt time.Time     `json:"updatedAt"`
}

type APIHistoryItem struct {
	ID         string        `json:"id"`
	Timestamp  time.Time     `json:"timestamp"`
	Method     string        `json:"method"`
	URL        string        `json:"url"`
	StatusCode int           `json:"statusCode"`
	StatusText string        `json:"statusText"`
	DurationMs int64         `json:"durationMs"`
	SizeBytes  int64         `json:"sizeBytes"`
	Error      string        `json:"error,omitempty"`
	Request    APIRequestDef `json:"request"`
}

type apiClientPersistedState struct {
	Collections  []APICollection  `json:"collections"`
	Environments []APIEnvironment `json:"environments"`
	History      []APIHistoryItem `json:"history"`
}

type apiClientFileEnvelope struct {
	Encrypted bool   `json:"encrypted"`
	Payload   string `json:"payload"`
}

// APIClientStore persists Postman-like collections, environments, and history encrypted via crypto.Cipher.
type APIClientStore struct {
	mu       sync.RWMutex
	filePath string
	cipher   *crypto.Cipher
	state    apiClientPersistedState
}

func NewAPIClientStore(metaDir string, cipher *crypto.Cipher) (*APIClientStore, error) {
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		return nil, err
	}
	s := &APIClientStore{
		filePath: filepath.Join(metaDir, "api_client.json"),
		cipher:   cipher,
		state: apiClientPersistedState{
			Collections:  []APICollection{},
			Environments: []APIEnvironment{},
			History:      []APIHistoryItem{},
		},
	}
	raw, err := os.ReadFile(s.filePath)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	if len(strings.TrimSpace(string(raw))) == 0 {
		return s, nil
	}

	var env apiClientFileEnvelope
	if err := json.Unmarshal(raw, &env); err == nil && env.Payload != "" {
		plain := env.Payload
		if env.Encrypted && cipher != nil {
			dec, dErr := cipher.Decrypt(env.Payload)
			if dErr != nil {
				return nil, dErr
			}
			plain = dec
		}
		if err := json.Unmarshal([]byte(plain), &s.state); err != nil {
			return nil, err
		}
	} else if err := json.Unmarshal(raw, &s.state); err != nil {
		return nil, err
	}
	s.normalizeLocked()
	return s, nil
}

func (s *APIClientStore) normalizeLocked() {
	if s.state.Collections == nil {
		s.state.Collections = []APICollection{}
	}
	if s.state.Environments == nil {
		s.state.Environments = []APIEnvironment{}
	}
	if s.state.History == nil {
		s.state.History = []APIHistoryItem{}
	}
}

func (s *APIClientStore) persistLocked() error {
	plain, err := json.Marshal(s.state)
	if err != nil {
		return err
	}
	env := apiClientFileEnvelope{
		Encrypted: false,
		Payload:   string(plain),
	}
	if s.cipher != nil {
		enc, eErr := s.cipher.Encrypt(string(plain))
		if eErr != nil {
			return eErr
		}
		env.Encrypted = true
		env.Payload = enc
	}
	raw, err := json.MarshalIndent(env, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.filePath + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.filePath)
}

func randomAPIID(prefix string) string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return prefix + "_" + hex.EncodeToString(b)
}

// --- Collections ---

func (s *APIClientStore) ListCollections() []APICollection {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]APICollection, len(s.state.Collections))
	copy(out, s.state.Collections)
	return out
}

func (s *APIClientStore) GetCollection(id string) (APICollection, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, c := range s.state.Collections {
		if c.ID == id {
			return c, nil
		}
	}
	return APICollection{}, ErrAPICollectionNotFound
}

func (s *APIClientStore) SaveCollection(col APICollection) (APICollection, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	if strings.TrimSpace(col.Name) == "" {
		col.Name = "未命名集合"
	}
	ensureCollectionIDs(&col, now)

	found := false
	for i := range s.state.Collections {
		if s.state.Collections[i].ID == col.ID {
			if col.CreatedAt.IsZero() {
				col.CreatedAt = s.state.Collections[i].CreatedAt
			}
			col.UpdatedAt = now
			s.state.Collections[i] = col
			found = true
			break
		}
	}
	if !found {
		if col.ID == "" {
			col.ID = randomAPIID("col")
		}
		if col.CreatedAt.IsZero() {
			col.CreatedAt = now
		}
		col.UpdatedAt = now
		s.state.Collections = append(s.state.Collections, col)
	}
	if err := s.persistLocked(); err != nil {
		return APICollection{}, err
	}
	return col, nil
}

func ensureCollectionIDs(col *APICollection, now time.Time) {
	if col.ID == "" {
		col.ID = randomAPIID("col")
	}
	for i := range col.Requests {
		ensureRequestID(&col.Requests[i], now)
	}
	for i := range col.Folders {
		ensureFolderIDs(&col.Folders[i], now)
	}
}

func ensureFolderIDs(f *APIFolder, now time.Time) {
	if f.ID == "" {
		f.ID = randomAPIID("fld")
	}
	for i := range f.Requests {
		ensureRequestID(&f.Requests[i], now)
	}
	for i := range f.Folders {
		ensureFolderIDs(&f.Folders[i], now)
	}
}

func ensureRequestID(r *APIRequestDef, now time.Time) {
	if r.ID == "" {
		r.ID = randomAPIID("req")
	}
	if r.Method == "" {
		r.Method = "GET"
	}
	if r.Auth.Type == "" {
		r.Auth.Type = "none"
	}
	if r.Body.Mode == "" {
		r.Body.Mode = "none"
	}
	if r.UpdatedAt.IsZero() {
		r.UpdatedAt = now
	}
}

func (s *APIClientStore) DeleteCollection(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	idx := -1
	for i, c := range s.state.Collections {
		if c.ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		return ErrAPICollectionNotFound
	}
	s.state.Collections = append(s.state.Collections[:idx], s.state.Collections[idx+1:]...)
	return s.persistLocked()
}

// --- Environments ---

func (s *APIClientStore) ListEnvironments() []APIEnvironment {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]APIEnvironment, len(s.state.Environments))
	copy(out, s.state.Environments)
	return out
}

func (s *APIClientStore) GetEnvironment(id string) (APIEnvironment, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, e := range s.state.Environments {
		if e.ID == id {
			return e, nil
		}
	}
	return APIEnvironment{}, ErrAPIEnvironmentNotFound
}

func (s *APIClientStore) SaveEnvironment(env APIEnvironment) (APIEnvironment, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	if strings.TrimSpace(env.Name) == "" {
		env.Name = "新环境"
	}
	if env.Variables == nil {
		env.Variables = []APIKeyValue{}
	}
	env.UpdatedAt = now

	found := false
	for i := range s.state.Environments {
		if s.state.Environments[i].ID == env.ID && env.ID != "" {
			s.state.Environments[i] = env
			found = true
			break
		}
	}
	if !found {
		if env.ID == "" {
			env.ID = randomAPIID("env")
		}
		s.state.Environments = append(s.state.Environments, env)
	}
	if err := s.persistLocked(); err != nil {
		return APIEnvironment{}, err
	}
	return env, nil
}

func (s *APIClientStore) DeleteEnvironment(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	idx := -1
	for i, e := range s.state.Environments {
		if e.ID == id {
			idx = i
			break
		}
	}
	if idx < 0 {
		return ErrAPIEnvironmentNotFound
	}
	s.state.Environments = append(s.state.Environments[:idx], s.state.Environments[idx+1:]...)
	return s.persistLocked()
}

// --- History ---

func (s *APIClientStore) ListHistory() []APIHistoryItem {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]APIHistoryItem, len(s.state.History))
	copy(out, s.state.History)
	return out
}

func (s *APIClientStore) AppendHistory(item APIHistoryItem) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if item.ID == "" {
		item.ID = randomAPIID("his")
	}
	if item.Timestamp.IsZero() {
		item.Timestamp = time.Now()
	}
	// Truncate oversized raw body in history snapshot so api_client.json stays compact
	if len(item.Request.Body.Raw) > 64*1024 {
		item.Request.Body.Raw = item.Request.Body.Raw[:64*1024]
	}
	s.state.History = append([]APIHistoryItem{item}, s.state.History...)
	if len(s.state.History) > 100 {
		s.state.History = s.state.History[:100]
	}
	return s.persistLocked()
}

func (s *APIClientStore) ClearHistory() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.History = []APIHistoryItem{}
	return s.persistLocked()
}
