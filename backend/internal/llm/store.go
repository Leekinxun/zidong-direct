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

	"web-db-client/internal/crypto"
)

var ErrProviderNotFound = errors.New("AI 模型供应商不存在")

const (
	ApprovalReadonlyAuto = "readonly_auto"
	ApprovalAlwaysAsk    = "always_ask"
)

type ProviderConfig struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Preset      string  `json:"preset"`
	Protocol    string  `json:"protocol"` // "openai" | "claude" | "gemini"
	BaseURL     string  `json:"baseUrl"`
	Model       string  `json:"model"`
	APIKey      string  `json:"apiKey,omitempty"`
	MaxTokens   int     `json:"maxTokens,omitempty"`
	Temperature float64 `json:"temperature,omitempty"`
	IsDefault   bool    `json:"isDefault"`
}

type ProviderView struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Preset      string  `json:"preset"`
	Protocol    string  `json:"protocol"`
	BaseURL     string  `json:"baseUrl"`
	Model       string  `json:"model"`
	HasAPIKey   bool    `json:"hasApiKey"`
	MaxTokens   int     `json:"maxTokens"`
	Temperature float64 `json:"temperature"`
	IsDefault   bool    `json:"isDefault"`
}

type Settings struct {
	TerminalApprovalMode string `json:"terminalApprovalMode"` // "readonly_auto" | "always_ask"
}

type persistedProvider struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Preset      string  `json:"preset"`
	Protocol    string  `json:"protocol"`
	BaseURL     string  `json:"baseUrl"`
	Model       string  `json:"model"`
	APIKeyEnc   string  `json:"apiKeyEnc,omitempty"`
	MaxTokens   int     `json:"maxTokens,omitempty"`
	Temperature float64 `json:"temperature,omitempty"`
	IsDefault   bool    `json:"isDefault"`
}

type persistedFile struct {
	Settings  Settings            `json:"settings"`
	Providers []persistedProvider `json:"providers"`
}

func (p persistedProvider) view() ProviderView {
	maxTokens := p.MaxTokens
	if maxTokens <= 0 {
		maxTokens = 4096
	}
	return ProviderView{
		ID:          p.ID,
		Name:        p.Name,
		Preset:      p.Preset,
		Protocol:    p.Protocol,
		BaseURL:     p.BaseURL,
		Model:       p.Model,
		HasAPIKey:   p.APIKeyEnc != "",
		MaxTokens:   maxTokens,
		Temperature: p.Temperature,
		IsDefault:   p.IsDefault,
	}
}

type Store struct {
	mu        sync.RWMutex
	filePath  string
	cipher    *crypto.Cipher
	settings  Settings
	providers map[string]persistedProvider
}

func NewStore(metaDir string, cipher *crypto.Cipher) (*Store, error) {
	if err := os.MkdirAll(metaDir, 0o700); err != nil {
		return nil, err
	}
	s := &Store{
		filePath:  filepath.Join(metaDir, "llm_providers.json"),
		cipher:    cipher,
		settings:  Settings{TerminalApprovalMode: ApprovalReadonlyAuto},
		providers: make(map[string]persistedProvider),
	}
	raw, err := os.ReadFile(s.filePath)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	var pf persistedFile
	if err := json.Unmarshal(raw, &pf); err != nil {
		return nil, fmt.Errorf("parse llm_providers.json: %w", err)
	}
	s.settings = normalizeSettings(pf.Settings)
	for _, p := range pf.Providers {
		if p.ID == "" {
			continue
		}
		if p.APIKeyEnc != "" && s.cipher != nil {
			if _, err := s.cipher.Decrypt(p.APIKeyEnc); err != nil {
				// Keep entry loadable even if key changed; user can re-save API key.
				p.APIKeyEnc = ""
			}
		}
		s.providers[p.ID] = p
	}
	return s, nil
}

func normalizeSettings(in Settings) Settings {
	mode := strings.TrimSpace(in.TerminalApprovalMode)
	if mode != ApprovalAlwaysAsk && mode != ApprovalReadonlyAuto {
		mode = ApprovalReadonlyAuto
	}
	return Settings{TerminalApprovalMode: mode}
}

func normalizeProvider(cfg ProviderConfig) (ProviderConfig, error) {
	cfg.Name = strings.TrimSpace(cfg.Name)
	cfg.Preset = strings.TrimSpace(cfg.Preset)
	cfg.Protocol = strings.ToLower(strings.TrimSpace(cfg.Protocol))
	cfg.BaseURL = strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	cfg.Model = strings.TrimSpace(cfg.Model)
	cfg.APIKey = strings.TrimSpace(cfg.APIKey)

	if cfg.Preset == "" {
		cfg.Preset = "vllm"
	}
	if cfg.Protocol == "" {
		cfg.Protocol = "openai"
	}
	if cfg.Protocol != "openai" && cfg.Protocol != "claude" && cfg.Protocol != "gemini" {
		return cfg, fmt.Errorf("不支持的模型协议: %s", cfg.Protocol)
	}
	if cfg.BaseURL == "" {
		return cfg, errors.New("请填写 API 地址 (Base URL)")
	}
	if !strings.HasPrefix(cfg.BaseURL, "http://") && !strings.HasPrefix(cfg.BaseURL, "https://") {
		return cfg, errors.New("API 地址必须以 http:// 或 https:// 开头")
	}
	if cfg.Model == "" {
		return cfg, errors.New("请填写模型名称 (Model ID)")
	}
	if cfg.Name == "" {
		cfg.Name = cfg.Model
	}
	if cfg.MaxTokens <= 0 || cfg.MaxTokens > 131072 {
		cfg.MaxTokens = 4096
	}
	if cfg.Temperature < 0 || cfg.Temperature > 2 {
		cfg.Temperature = 0.2
	}
	return cfg, nil
}

func (s *Store) List() []ProviderView {
	s.mu.RLock()
	defer s.mu.RUnlock()
	out := make([]ProviderView, 0, len(s.providers))
	for _, p := range s.providers {
		out = append(out, p.view())
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].IsDefault != out[j].IsDefault {
			return out[i].IsDefault
		}
		if out[i].Name != out[j].Name {
			return out[i].Name < out[j].Name
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func (s *Store) GetSettings() Settings {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.settings
}

func (s *Store) UpdateSettings(in Settings) (Settings, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	prev := s.settings
	s.settings = normalizeSettings(in)
	if err := s.saveLocked(); err != nil {
		s.settings = prev
		return prev, err
	}
	return s.settings, nil
}

func (s *Store) decrypt(p persistedProvider) (ProviderConfig, error) {
	var apiKey string
	if p.APIKeyEnc != "" {
		if s.cipher == nil {
			return ProviderConfig{}, errors.New("cipher unavailable")
		}
		var err error
		apiKey, err = s.cipher.Decrypt(p.APIKeyEnc)
		if err != nil {
			return ProviderConfig{}, err
		}
	}
	maxTokens := p.MaxTokens
	if maxTokens <= 0 {
		maxTokens = 4096
	}
	return ProviderConfig{
		ID:          p.ID,
		Name:        p.Name,
		Preset:      p.Preset,
		Protocol:    p.Protocol,
		BaseURL:     p.BaseURL,
		Model:       p.Model,
		APIKey:      apiKey,
		MaxTokens:   maxTokens,
		Temperature: p.Temperature,
		IsDefault:   p.IsDefault,
	}, nil
}

func (s *Store) Get(id string) (ProviderConfig, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	p, ok := s.providers[id]
	if !ok {
		return ProviderConfig{}, ErrProviderNotFound
	}
	return s.decrypt(p)
}

func (s *Store) GetDefault() (ProviderConfig, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	var fallback *persistedProvider
	for _, p := range s.providers {
		item := p
		if item.IsDefault {
			return s.decrypt(item)
		}
		if fallback == nil || item.ID < fallback.ID {
			fallback = &item
		}
	}
	if fallback != nil {
		return s.decrypt(*fallback)
	}
	return ProviderConfig{}, ErrProviderNotFound
}

func (s *Store) Create(in ProviderConfig) (ProviderView, error) {
	cfg, err := normalizeProvider(in)
	if err != nil {
		return ProviderView{}, err
	}
	var keyEnc string
	if cfg.APIKey != "" && s.cipher != nil {
		keyEnc, err = s.cipher.Encrypt(cfg.APIKey)
		if err != nil {
			return ProviderView{}, err
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	id := newProviderID()
	for _, exists := s.providers[id]; exists; _, exists = s.providers[id] {
		id = newProviderID()
	}

	isDefault := cfg.IsDefault || len(s.providers) == 0
	if isDefault {
		for k, v := range s.providers {
			if v.IsDefault {
				v.IsDefault = false
				s.providers[k] = v
			}
		}
	}

	p := persistedProvider{
		ID:          id,
		Name:        cfg.Name,
		Preset:      cfg.Preset,
		Protocol:    cfg.Protocol,
		BaseURL:     cfg.BaseURL,
		Model:       cfg.Model,
		APIKeyEnc:   keyEnc,
		MaxTokens:   cfg.MaxTokens,
		Temperature: cfg.Temperature,
		IsDefault:   isDefault,
	}
	s.providers[id] = p
	if err := s.saveLocked(); err != nil {
		delete(s.providers, id)
		return ProviderView{}, err
	}
	return p.view(), nil
}

func (s *Store) Update(id string, in ProviderConfig, clearAPIKey bool) (ProviderView, error) {
	cfg, err := normalizeProvider(in)
	if err != nil {
		return ProviderView{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	existing, ok := s.providers[id]
	if !ok {
		return ProviderView{}, ErrProviderNotFound
	}

	keyEnc := existing.APIKeyEnc
	if clearAPIKey {
		keyEnc = ""
	} else if cfg.APIKey != "" && s.cipher != nil {
		keyEnc, err = s.cipher.Encrypt(cfg.APIKey)
		if err != nil {
			return ProviderView{}, err
		}
	}

	snapshot := make(map[string]persistedProvider, len(s.providers))
	for k, v := range s.providers {
		snapshot[k] = v
	}

	if cfg.IsDefault {
		for k, v := range s.providers {
			if v.IsDefault {
				v.IsDefault = false
				s.providers[k] = v
			}
		}
	}

	updated := persistedProvider{
		ID:          id,
		Name:        cfg.Name,
		Preset:      cfg.Preset,
		Protocol:    cfg.Protocol,
		BaseURL:     cfg.BaseURL,
		Model:       cfg.Model,
		APIKeyEnc:   keyEnc,
		MaxTokens:   cfg.MaxTokens,
		Temperature: cfg.Temperature,
		IsDefault:   cfg.IsDefault,
	}
	s.providers[id] = updated

	// Ensure at least one default exists if providers non-empty
	hasDefault := false
	for _, v := range s.providers {
		if v.IsDefault {
			hasDefault = true
			break
		}
	}
	if !hasDefault {
		updated.IsDefault = true
		s.providers[id] = updated
	}

	if err := s.saveLocked(); err != nil {
		s.providers = snapshot
		return ProviderView{}, err
	}
	return updated.view(), nil
}

func (s *Store) Delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	existing, ok := s.providers[id]
	if !ok {
		return nil
	}
	snapshot := make(map[string]persistedProvider, len(s.providers))
	for k, v := range s.providers {
		snapshot[k] = v
	}

	delete(s.providers, id)
	if existing.IsDefault && len(s.providers) > 0 {
		var firstKey string
		for k := range s.providers {
			if firstKey == "" || k < firstKey {
				firstKey = k
			}
		}
		if firstKey != "" {
			v := s.providers[firstKey]
			v.IsDefault = true
			s.providers[firstKey] = v
		}
	}

	if err := s.saveLocked(); err != nil {
		s.providers = snapshot
		return err
	}
	return nil
}

func (s *Store) saveLocked() error {
	list := make([]persistedProvider, 0, len(s.providers))
	for _, p := range s.providers {
		list = append(list, p)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].ID < list[j].ID })

	pf := persistedFile{
		Settings:  s.settings,
		Providers: list,
	}
	tmp, err := os.CreateTemp(filepath.Dir(s.filePath), "llm_providers-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())

	enc := json.NewEncoder(tmp)
	enc.SetIndent("", "  ")
	if err := enc.Encode(pf); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), s.filePath)
}

func newProviderID() string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return "llm-" + hex.EncodeToString(b[:])
}
