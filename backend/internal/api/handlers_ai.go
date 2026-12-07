package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"path"
	"strings"
	"sync"
	"time"

	"web-db-client/internal/db"
	"web-db-client/internal/llm"
	"web-db-client/internal/sqlutil"
)

type aiApprovalDecision struct {
	Decision string `json:"decision"` // "approve" | "approve_session" | "reject"
	Reason   string `json:"reason,omitempty"`
}

type aiRunManager struct {
	mu                 sync.Mutex
	cancels            map[string]context.CancelFunc
	approvals          map[string]chan aiApprovalDecision
	sessionAutoApprove map[string]bool // keyed by terminalSessionId
}

func newAIRunManager() *aiRunManager {
	return &aiRunManager{
		cancels:            make(map[string]context.CancelFunc),
		approvals:          make(map[string]chan aiApprovalDecision),
		sessionAutoApprove: make(map[string]bool),
	}
}

func (m *aiRunManager) registerRun(runID string, cancel context.CancelFunc) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cancels[runID] = cancel
}

func (m *aiRunManager) unregisterRun(runID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.cancels, runID)
}

func (m *aiRunManager) abortRun(runID string) bool {
	m.mu.Lock()
	cancel, ok := m.cancels[runID]
	m.mu.Unlock()
	if ok && cancel != nil {
		cancel()
		return true
	}
	return false
}

func (m *aiRunManager) createApproval(approvalID string) chan aiApprovalDecision {
	m.mu.Lock()
	defer m.mu.Unlock()
	ch := make(chan aiApprovalDecision, 1)
	m.approvals[approvalID] = ch
	return ch
}

func (m *aiRunManager) removeApproval(approvalID string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.approvals, approvalID)
}

func (m *aiRunManager) resolveApproval(approvalID string, dec aiApprovalDecision) bool {
	m.mu.Lock()
	ch, ok := m.approvals[approvalID]
	if ok {
		delete(m.approvals, approvalID)
	}
	m.mu.Unlock()
	if !ok {
		return false
	}
	select {
	case ch <- dec:
	default:
	}
	return true
}

func (m *aiRunManager) isSessionAutoApproved(sessionID string) bool {
	if sessionID == "" {
		return false
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.sessionAutoApprove[sessionID]
}

func (m *aiRunManager) setSessionAutoApproved(sessionID string) {
	if sessionID == "" {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	m.sessionAutoApprove[sessionID] = true
}

func (s *Server) addAIRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/ai/providers", s.handleListAIProviders)
	mux.HandleFunc("POST /api/ai/providers", s.handleCreateAIProvider)
	mux.HandleFunc("PUT /api/ai/providers/{id}", s.handleUpdateAIProvider)
	mux.HandleFunc("DELETE /api/ai/providers/{id}", s.handleDeleteAIProvider)
	mux.HandleFunc("POST /api/ai/providers/test", s.handleTestAIProvider)
	mux.HandleFunc("POST /api/ai/providers/models", s.handleListAIModels)
	mux.HandleFunc("PUT /api/ai/settings", s.handleUpdateAISettings)
	mux.HandleFunc("POST /api/ai/chat", s.handleAIChat)
	mux.HandleFunc("POST /api/ai/approvals/{id}", s.handleAIApprovalReply)
	mux.HandleFunc("POST /api/ai/runs/{id}/abort", s.handleAIAbortRun)
	s.addAIPhase2Routes(mux)
}

func (s *Server) ensureLLMStore(w http.ResponseWriter) bool {
	if s.llmStore == nil {
		writeError(w, http.StatusServiceUnavailable, "ai_store_unavailable", "AI 配置存储尚未初始化")
		return false
	}
	return true
}

func (s *Server) handleListAIProviders(w http.ResponseWriter, _ *http.Request) {
	if !s.ensureLLMStore(w) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"providers": s.llmStore.List(),
		"settings":  s.llmStore.GetSettings(),
	})
}

func (s *Server) handleCreateAIProvider(w http.ResponseWriter, r *http.Request) {
	if !s.ensureLLMStore(w) {
		return
	}
	var req llm.ProviderConfig
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	view, err := s.llmStore.Create(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_ai_provider", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"provider": view})
}

func (s *Server) handleUpdateAIProvider(w http.ResponseWriter, r *http.Request) {
	if !s.ensureLLMStore(w) {
		return
	}
	id := routeConnectionID(r)
	var req struct {
		llm.ProviderConfig
		ClearAPIKey bool `json:"clearApiKey"`
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	view, err := s.llmStore.Update(id, req.ProviderConfig, req.ClearAPIKey)
	if err != nil {
		if errors.Is(err, llm.ErrProviderNotFound) {
			writeError(w, http.StatusNotFound, "provider_not_found", err.Error())
			return
		}
		writeError(w, http.StatusBadRequest, "invalid_ai_provider", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"provider": view})
}

func (s *Server) handleDeleteAIProvider(w http.ResponseWriter, r *http.Request) {
	if !s.ensureLLMStore(w) {
		return
	}
	if err := s.llmStore.Delete(routeConnectionID(r)); err != nil {
		writeError(w, http.StatusInternalServerError, "delete_failed", err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) resolveInlineOrSavedProvider(r *http.Request, providerID string, inline llm.ProviderConfig) (llm.ProviderConfig, error) {
	if providerID != "" && s.llmStore != nil {
		saved, err := s.llmStore.Get(providerID)
		if err != nil {
			return llm.ProviderConfig{}, err
		}
		// Allow overriding fields if user edited form before saving
		if strings.TrimSpace(inline.Protocol) != "" {
			saved.Protocol = inline.Protocol
		}
		if strings.TrimSpace(inline.BaseURL) != "" {
			saved.BaseURL = inline.BaseURL
		}
		if strings.TrimSpace(inline.Model) != "" {
			saved.Model = inline.Model
		}
		if strings.TrimSpace(inline.APIKey) != "" {
			saved.APIKey = inline.APIKey
		}
		return saved, nil
	}
	if inline.Protocol == "" {
		inline.Protocol = "openai"
	}
	return inline, nil
}

func (s *Server) handleTestAIProvider(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ProviderID string `json:"providerId"`
		llm.ProviderConfig
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	cfg, err := s.resolveInlineOrSavedProvider(r, req.ProviderID, req.ProviderConfig)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_ai_provider", err.Error())
		return
	}
	if strings.TrimSpace(cfg.BaseURL) == "" || strings.TrimSpace(cfg.Model) == "" {
		writeError(w, http.StatusBadRequest, "invalid_ai_provider", "请填写 API 地址和模型名称后再测试连接")
		return
	}
	latencyMs, reply, err := llm.TestConnection(r.Context(), cfg)
	if err != nil {
		writeError(w, http.StatusBadRequest, "ai_test_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"latencyMs": latencyMs,
		"reply":     reply,
	})
}

func (s *Server) handleListAIModels(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ProviderID string `json:"providerId"`
		llm.ProviderConfig
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	cfg, err := s.resolveInlineOrSavedProvider(r, req.ProviderID, req.ProviderConfig)
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_ai_provider", err.Error())
		return
	}
	if strings.TrimSpace(cfg.BaseURL) == "" {
		writeError(w, http.StatusBadRequest, "invalid_ai_provider", "请先填写 API 地址 (Base URL)")
		return
	}
	models, err := llm.ListModels(r.Context(), cfg)
	if err != nil {
		writeError(w, http.StatusBadRequest, "list_models_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"models": models})
}

func (s *Server) handleUpdateAISettings(w http.ResponseWriter, r *http.Request) {
	if !s.ensureLLMStore(w) {
		return
	}
	var req llm.Settings
	if !decodeJSONBody(w, r, 8*1024, &req) {
		return
	}
	settings, err := s.llmStore.UpdateSettings(req)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "settings_save_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"settings": settings})
}

func (s *Server) handleAIApprovalReply(w http.ResponseWriter, r *http.Request) {
	approvalID := routeConnectionID(r)
	var dec aiApprovalDecision
	if !decodeJSONBody(w, r, 8*1024, &dec) {
		return
	}
	dec.Decision = strings.TrimSpace(dec.Decision)
	if dec.Decision != "approve" && dec.Decision != "approve_session" && dec.Decision != "reject" {
		writeError(w, http.StatusBadRequest, "invalid_decision", "审批决定必须为 approve、approve_session 或 reject")
		return
	}
	if !s.aiRuns.resolveApproval(approvalID, dec) {
		writeError(w, http.StatusNotFound, "approval_not_found", "审批请求已过期或已完成")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (s *Server) handleAIAbortRun(w http.ResponseWriter, r *http.Request) {
	runID := routeConnectionID(r)
	s.aiRuns.abortRun(runID)
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

type aiChatContext struct {
	// Terminal profile
	TerminalSessionID string `json:"terminalSessionId,omitempty"`
	TerminalBuffer    string `json:"terminalBuffer,omitempty"`
	HostLabel         string `json:"hostLabel,omitempty"`
	// SQL profile
	ConnectionID string `json:"connectionId,omitempty"`
	Database     string `json:"database,omitempty"`
	Schema       string `json:"schema,omitempty"`
	Engine       string `json:"engine,omitempty"`
	EditorSQL    string `json:"editorSql,omitempty"`
	// Global Agent profile
	AISessionID  string   `json:"aiSessionId,omitempty"`
	BoundHostIDs []string `json:"boundHostIds,omitempty"`
	BoundConnIDs []string `json:"boundConnIds,omitempty"`
}

type aiChatRequest struct {
	RunID      string        `json:"runId,omitempty"`
	ProviderID string        `json:"providerId,omitempty"`
	Profile    string        `json:"profile"` // "terminal" | "sql" | "global"
	Messages   []llm.Message `json:"messages"`
	Context    aiChatContext `json:"context"`
}

func (s *Server) handleAIChat(w http.ResponseWriter, r *http.Request) {
	if !s.ensureLLMStore(w) {
		return
	}
	var req aiChatRequest
	if !decodeJSONBody(w, r, 2*1024*1024, &req) {
		return
	}
	if len(req.Messages) == 0 {
		writeError(w, http.StatusBadRequest, "empty_messages", "消息不能为空")
		return
	}
	if req.Profile != "terminal" && req.Profile != "sql" && req.Profile != "global" {
		writeError(w, http.StatusBadRequest, "invalid_profile", "不支持的 AI 场景模式")
		return
	}

	var cfg llm.ProviderConfig
	var err error
	if req.ProviderID != "" {
		cfg, err = s.llmStore.Get(req.ProviderID)
	} else {
		cfg, err = s.llmStore.GetDefault()
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, "no_ai_provider", llm.ErrNoProviderConfigured.Error())
		return
	}

	runID := strings.TrimSpace(req.RunID)
	if runID == "" {
		runID = randomHexID("run-")
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "streaming_unsupported", "当前连接不支持流式输出")
		return
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)

	var sseMu sync.Mutex
	emit := func(event string, payload any) {
		raw, mErr := json.Marshal(payload)
		if mErr != nil {
			return
		}
		sseMu.Lock()
		fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, raw)
		flusher.Flush()
		sseMu.Unlock()
	}

	runCtx, cancel := context.WithCancel(r.Context())
	s.aiRuns.registerRun(runID, cancel)
	defer func() {
		cancel()
		s.aiRuns.unregisterRun(runID)
	}()

	emit("run_started", map[string]any{"runId": runID, "model": cfg.Model, "providerName": cfg.Name})

	sshCache := newAISSHRunCache()
	defer sshCache.CloseAll()

	// Build system prompt & tools based on profile
	var systemPrompt string
	var tools []llm.ToolDefinition
	switch req.Profile {
	case "terminal":
		systemPrompt = buildTerminalSystemPrompt(req.Context)
		if req.Context.TerminalSessionID != "" {
			tools = terminalToolDefinitions()
		}
	case "sql":
		systemPrompt = buildSQLSystemPrompt(req.Context)
		if req.Context.ConnectionID != "" {
			tools = sqlToolDefinitions()
		}
	case "global":
		systemPrompt = s.buildGlobalSystemPrompt(req.Context)
		tools = globalToolDefinitions(len(req.Context.BoundHostIDs) > 0, len(req.Context.BoundConnIDs) > 0)
	}

	history := make([]llm.Message, 0, len(req.Messages)+4)
	history = append(history, llm.Message{Role: "system", Content: systemPrompt})
	for _, m := range req.Messages {
		if m.Role == "user" || m.Role == "assistant" {
			history = append(history, llm.Message{Role: m.Role, Content: m.Content})
		}
	}

	const maxSteps = 10
	var totalUsage llm.Usage

	for step := 0; step < maxSteps; step++ {
		if runCtx.Err() != nil {
			emit("done", map[string]any{"aborted": true})
			return
		}

		res, streamErr := llm.StreamChat(runCtx, cfg, history, tools, llm.StreamCallbacks{
			OnThinking: func(delta string) {
				emit("thinking", map[string]any{"delta": delta})
			},
			OnText: func(delta string) {
				emit("text", map[string]any{"delta": delta})
			},
			OnNotice: func(msg string) {
				emit("notice", map[string]any{"message": msg})
			},
		})
		if streamErr != nil {
			if runCtx.Err() != nil {
				emit("done", map[string]any{"aborted": true})
				return
			}
			emit("error", map[string]any{"message": streamErr.Error()})
			emit("done", map[string]any{"error": true})
			return
		}

		totalUsage.PromptTokens += res.Usage.PromptTokens
		totalUsage.CompletionTokens += res.Usage.CompletionTokens
		totalUsage.TotalTokens += res.Usage.TotalTokens
		if totalUsage.TotalTokens > 0 {
			emit("usage", totalUsage)
		}

		if len(res.ToolCalls) == 0 {
			emit("done", map[string]any{"aborted": false})
			return
		}

		// Record assistant message with tool calls
		history = append(history, llm.Message{
			Role:      "assistant",
			Content:   res.Content,
			ToolCalls: res.ToolCalls,
		})

		// Execute each tool call sequentially
		for _, tc := range res.ToolCalls {
			if runCtx.Err() != nil {
				emit("done", map[string]any{"aborted": true})
				return
			}
			toolOut := s.executeAITool(runCtx, req.Profile, req.Context, sshCache, tc, emit)
			history = append(history, llm.Message{
				Role:       "tool",
				ToolCallID: tc.ID,
				Name:       tc.Name,
				Content:    toolOut,
			})
		}
	}

	emit("notice", map[string]any{"message": "已达到单轮最大工具调用步数上限，请继续提问以深入排查。"})
	emit("done", map[string]any{"aborted": false})
}

func buildTerminalSystemPrompt(ctx aiChatContext) string {
	var b strings.Builder
	b.WriteString("你是集成在「紫东直连」桌面端中的 AI 运维助手，负责协助用户诊断和管理当前已连接的 SSH 远程主机。\n")
	b.WriteString("请始终使用简体中文简洁、准确地回答。\n")
	if ctx.HostLabel != "" {
		b.WriteString(fmt.Sprintf("当前 SSH 远程主机：%s\n", ctx.HostLabel))
	}
	b.WriteString("\n工具使用规范：\n")
	b.WriteString("- 优先使用只读命令（如 nvidia-smi、df -h、free -m、ps aux、ss -tulpn、docker ps、systemctl status、journalctl -n 100）排查问题，只读命令会自动放行执行。\n")
	b.WriteString("- 如需查看远程文件内容或目录，优先调用 read_remote_file 和 list_remote_dir，路径必须为绝对路径。\n")
	b.WriteString("- 如需排查容器，可直接调用 docker_inspect 或 docker_logs。\n")
	b.WriteString("- 如需执行修改、重启、安装、删除等写操作或高危命令，请调用 run_ssh_command 并清晰填写 reason，系统会自动弹窗请求用户审批；切勿尝试绕过安全限制。\n")
	b.WriteString("- 绝不执行会无限阻塞的命令（如 tail -f、top 不加 -bn1、docker logs -f）。\n")
	if buf := strings.TrimSpace(ctx.TerminalBuffer); buf != "" {
		if len(buf) > 6000 {
			buf = buf[len(buf)-6000:]
		}
		b.WriteString("\n以下是当前终端屏幕最近可见输出（可供直接诊断报错）：\n```text\n")
		b.WriteString(buf)
		b.WriteString("\n```\n")
	}
	return b.String()
}

func buildSQLSystemPrompt(ctx aiChatContext) string {
	var b strings.Builder
	b.WriteString("你是集成在「紫东直连」桌面端中的 AI SQL 助手，仅服务于当前可见的 SQL 查询编辑器。\n")
	b.WriteString("请始终使用简体中文简洁、准确地回答。\n")
	b.WriteString(fmt.Sprintf("当前数据库引擎：%s；数据库：%s；Schema：%s\n", ctx.Engine, ctx.Database, ctx.Schema))
	b.WriteString("\n工具使用规范：\n")
	b.WriteString("- 写 SQL 前请先用 list_tables 和 describe_table 查看真实表名、字段类型、主键和索引，不要凭空猜测字段名。\n")
	b.WriteString("- 如需探查样本数据或分析执行计划，可调用 execute_readonly_sql（仅允许 SELECT / EXPLAIN / SHOW / DESCRIBE）。\n")
	b.WriteString("- 当你需要为用户编写、修改或优化 SQL 时，请调用 propose_sql_edit 将完整可执行的 SQL 推送为可审查的草稿卡片，由用户决定是否应用到编辑器并执行。\n")
	b.WriteString("- 不要声称可以访问 Shell、本地文件或 Docker。\n")
	if ed := strings.TrimSpace(ctx.EditorSQL); ed != "" {
		if len(ed) > 6000 {
			ed = ed[:6000] + "\n-- (truncated)"
		}
		b.WriteString("\n以下是用户当前 SQL 编辑器中的内容：\n```sql\n")
		b.WriteString(ed)
		b.WriteString("\n```\n")
	}
	return b.String()
}

func terminalToolDefinitions() []llm.ToolDefinition {
	return []llm.ToolDefinition{
		{
			Name:        "run_ssh_command",
			Description: "在当前已连接的 SSH 远程服务器上执行一条 Shell 命令。只读排查命令会自动执行；写操作或高危命令会暂停并弹窗由用户审批。",
			Parameters: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"command": map[string]interface{}{
						"type":        "string",
						"description": "要执行的单行 Shell 命令（禁止使用 tail -f 等持续阻塞命令）",
					},
					"reason": map[string]interface{}{
						"type":        "string",
						"description": "简短说明执行该命令的目的",
					},
				},
				"required": []string{"command"},
			},
		},
		{
			Name:        "read_remote_file",
			Description: "通过 SFTP 只读查看远程服务器上的文本文件内容（支持按行号范围读取，最大 300 行）。",
			Parameters: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"path": map[string]interface{}{
						"type":        "string",
						"description": "远程文件的绝对路径，例如 /etc/nginx/nginx.conf",
					},
					"start_line": map[string]interface{}{
						"type":        "integer",
						"description": "起始行号（从 1 开始，默认 1）",
					},
					"end_line": map[string]interface{}{
						"type":        "integer",
						"description": "结束行号（默认 200，最多读取 300 行）",
					},
				},
				"required": []string{"path"},
			},
		},
		{
			Name:        "list_remote_dir",
			Description: "通过 SFTP 列出远程服务器指定目录下的文件和子目录。",
			Parameters: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"path": map[string]interface{}{
						"type":        "string",
						"description": "远程目录的绝对路径，例如 /var/log",
					},
				},
				"required": []string{"path"},
			},
		},
		{
			Name:        "docker_inspect",
			Description: "查看远程服务器上 Docker 守护进程状态及所有容器列表（名称、镜像、状态、端口）。",
			Parameters: map[string]interface{}{
				"type":       "object",
				"properties": map[string]interface{}{},
			},
		},
		{
			Name:        "docker_logs",
			Description: "获取远程服务器上指定 Docker 容器最近 N 行运行日志。",
			Parameters: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"container": map[string]interface{}{
						"type":        "string",
						"description": "容器名称或容器 ID",
					},
					"tail": map[string]interface{}{
						"type":        "integer",
						"description": "日志行数（默认 100，最大 500）",
					},
				},
				"required": []string{"container"},
			},
		},
		{
			Name:        "edit_remote_file",
			Description: "精准替换远程文本文件中的一段唯一文本（会弹出 Unified Diff 审批卡片并在修改后保存快照，支持一键回滚）。请先调用 read_remote_file 确认内容。",
			Parameters: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"path":     map[string]interface{}{"type": "string", "description": "远程文件绝对路径"},
					"old_text": map[string]interface{}{"type": "string", "description": "要替换的精确原文"},
					"new_text": map[string]interface{}{"type": "string", "description": "替换后的新文本"},
					"reason":   map[string]interface{}{"type": "string", "description": "修改说明"},
				},
				"required": []string{"path", "old_text", "new_text"},
			},
		},
		{
			Name:        "write_remote_file",
			Description: "新建或完整写入远程文本文件（会弹出 Unified Diff 审批卡片并保存回滚快照）。",
			Parameters: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"path":    map[string]interface{}{"type": "string", "description": "远程文件绝对路径"},
					"content": map[string]interface{}{"type": "string", "description": "完整文件内容"},
					"reason":  map[string]interface{}{"type": "string", "description": "写入说明"},
				},
				"required": []string{"path", "content"},
			},
		},
		{
			Name:        "docker_action",
			Description: "对远程服务器上的 Docker 容器执行 start / stop / restart（会弹窗由用户审批）。",
			Parameters: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"container": map[string]interface{}{"type": "string", "description": "容器名称或 ID"},
					"action":    map[string]interface{}{"type": "string", "enum": []string{"start", "stop", "restart"}},
					"reason":    map[string]interface{}{"type": "string", "description": "操作原因"},
				},
				"required": []string{"container", "action"},
			},
		},
	}
}

func sqlToolDefinitions() []llm.ToolDefinition {
	return []llm.ToolDefinition{
		{
			Name:        "list_tables",
			Description: "列出当前数据库 / Schema 中的所有表和视图。",
			Parameters: map[string]interface{}{
				"type":       "object",
				"properties": map[string]interface{}{},
			},
		},
		{
			Name:        "describe_table",
			Description: "查询指定表的详细结构，包括列名、数据类型、是否主键、索引、注释和建表 DDL。",
			Parameters: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"table": map[string]interface{}{
						"type":        "string",
						"description": "表名或视图名",
					},
				},
				"required": []string{"table"},
			},
		},
		{
			Name:        "execute_readonly_sql",
			Description: "执行一条只读 SQL 语句（仅支持 SELECT / WITH / EXPLAIN / SHOW / DESCRIBE）并返回最多 50 行样本结果。",
			Parameters: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"sql": map[string]interface{}{
						"type":        "string",
						"description": "单条只读 SQL 语句",
					},
				},
				"required": []string{"sql"},
			},
		},
		{
			Name:        "propose_sql_edit",
			Description: "向用户展示一份可审查的 SQL 草稿卡片，供用户一键替换或追加到 SQL 编辑器中。",
			Parameters: map[string]interface{}{
				"type": "object",
				"properties": map[string]interface{}{
					"sql": map[string]interface{}{
						"type":        "string",
						"description": "建议的完整 SQL 语句",
					},
					"mode": map[string]interface{}{
						"type":        "string",
						"enum":        []string{"replace", "append"},
						"description": "replace（替换编辑器内容）或 append（追加到末尾）",
					},
					"explanation": map[string]interface{}{
						"type":        "string",
						"description": "简短说明这段 SQL 的作用或优化点",
					},
				},
				"required": []string{"sql"},
			},
		},
	}
}

func (s *Server) executeAITool(ctx context.Context, profile string, chatCtx aiChatContext, sshCache *aiSSHRunCache, tc llm.ToolCall, emit func(string, any)) string {
	var args map[string]interface{}
	_ = json.Unmarshal([]byte(tc.Arguments), &args)
	if args == nil {
		args = map[string]interface{}{}
	}

	switch profile {
	case "terminal":
		return s.executeTerminalAITool(ctx, chatCtx, tc, args, emit)
	case "global":
		return s.executeGlobalAITool(ctx, chatCtx, sshCache, tc, args, emit)
	default:
		return s.executeSQLAITool(ctx, chatCtx, tc, args, emit)
	}
}

func (s *Server) executeTerminalAITool(ctx context.Context, chatCtx aiChatContext, tc llm.ToolCall, args map[string]interface{}, emit func(string, any)) string {
	session := s.terminals.get(chatCtx.TerminalSessionID)
	if session == nil || session.terminal == nil || session.terminal.SSHClient() == nil {
		msg := "当前未连接到远程 SSH 会话，无法执行远程工具。"
		emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true})
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
		return "Error: " + msg
	}

	switch tc.Name {
	case "run_ssh_command":
		cmd := strings.TrimSpace(stringArg(args, "command"))
		reason := strings.TrimSpace(stringArg(args, "reason"))
		if cmd == "" {
			msg := "缺少 command 参数"
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}

		approvalMode := s.llmStore.GetSettings().TerminalApprovalMode
		isReadOnly := llm.IsReadOnlyShellCommand(cmd)
		autoApproved := (approvalMode == llm.ApprovalReadonlyAuto && isReadOnly) || s.aiRuns.isSessionAutoApproved(chatCtx.TerminalSessionID)

		emit("tool_call", map[string]any{
			"id":           tc.ID,
			"name":         tc.Name,
			"arguments":    args,
			"autoApproved": autoApproved,
			"readOnly":     isReadOnly,
			"summary":      cmd,
		})

		if !autoApproved {
			approvalID := randomHexID("appr-")
			ch := s.aiRuns.createApproval(approvalID)
			defer s.aiRuns.removeApproval(approvalID)

			emit("approval_required", map[string]any{
				"approvalId": approvalID,
				"toolCallId": tc.ID,
				"kind":       "shell",
				"command":    cmd,
				"reason":     reason,
				"readOnly":   isReadOnly,
			})

			select {
			case dec := <-ch:
				if dec.Decision == "reject" {
					rejectMsg := "用户拒绝执行此命令"
					if dec.Reason != "" {
						rejectMsg += "：" + dec.Reason
					}
					emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": rejectMsg, "rejected": true})
					return rejectMsg
				}
				if dec.Decision == "approve_session" {
					s.aiRuns.setSessionAutoApproved(chatCtx.TerminalSessionID)
				}
			case <-ctx.Done():
				return "Error: 操作已取消"
			}
		}

		out, err := session.runSSHCommand(cmd, 30*time.Second)
		truncatedOut, truncated := truncateToolOutput(out, 12000)
		if err != nil {
			errText := err.Error()
			if len(errText) > 4000 {
				errText = errText[:4000] + "...(truncated)"
			}
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": truncatedOut, "error": errText, "truncated": truncated})
			return fmt.Sprintf("Command failed: %s\nOutput:\n%s", errText, truncatedOut)
		}
		if truncatedOut == "" {
			truncatedOut = "(命令执行成功，无输出)"
		}
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": truncatedOut, "truncated": truncated})
		return truncatedOut

	case "read_remote_file":
		filePath := strings.TrimSpace(stringArg(args, "path"))
		emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true, "summary": filePath})
		if filePath == "" || !strings.HasPrefix(filePath, "/") {
			msg := "path 必须为远程绝对路径"
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		startLine := intArg(args, "start_line", 1)
		endLine := intArg(args, "end_line", 200)
		if startLine < 1 {
			startLine = 1
		}
		if endLine < startLine {
			endLine = startLine + 199
		}
		if endLine-startLine > 299 {
			endLine = startLine + 299
		}
		client, err := session.getSFTP()
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		f, err := client.Open(path.Clean(filePath))
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		defer f.Close()
		raw, err := io.ReadAll(io.LimitReader(f, 512*1024))
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		lines := strings.Split(string(raw), "\n")
		if startLine > len(lines) {
			out := fmt.Sprintf("文件共 %d 行，起始行 %d 超出范围。", len(lines), startLine)
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": out})
			return out
		}
		if endLine > len(lines) {
			endLine = len(lines)
		}
		var sb strings.Builder
		sb.WriteString(fmt.Sprintf("文件 %s（第 %d-%d 行，共 %d 行）：\n", filePath, startLine, endLine, len(lines)))
		for i := startLine - 1; i < endLine; i++ {
			sb.WriteString(fmt.Sprintf("%d: %s\n", i+1, lines[i]))
		}
		out, truncated := truncateToolOutput(sb.String(), 12000)
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": out, "truncated": truncated})
		return out

	case "list_remote_dir":
		dirPath := strings.TrimSpace(stringArg(args, "path"))
		if dirPath == "" {
			dirPath = "."
		}
		emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true, "summary": dirPath})
		client, err := session.getSFTP()
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		entries, err := client.ReadDir(dirPath)
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		var sb strings.Builder
		limit := len(entries)
		if limit > 150 {
			limit = 150
		}
		for i := 0; i < limit; i++ {
			e := entries[i]
			kind := "file"
			if e.IsDir() {
				kind = "dir "
			}
			sb.WriteString(fmt.Sprintf("%s  %10d  %s\n", kind, e.Size(), e.Name()))
		}
		if len(entries) > limit {
			sb.WriteString(fmt.Sprintf("... 另有 %d 项未显示\n", len(entries)-limit))
		}
		out := sb.String()
		if out == "" {
			out = "(空目录)"
		}
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": out})
		return out

	case "docker_inspect":
		emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true, "summary": "docker ps -a"})
		out, err := session.runSSHCommand("docker ps -a --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'", 15*time.Second)
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		out, truncated := truncateToolOutput(out, 12000)
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": out, "truncated": truncated})
		return out

	case "docker_logs":
		container := strings.TrimSpace(stringArg(args, "container"))
		tail := intArg(args, "tail", 100)
		if tail < 1 || tail > 500 {
			tail = 100
		}
		emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true, "summary": fmt.Sprintf("docker logs --tail %d %s", tail, container)})
		if !isSafeDockerIdentifier(container) {
			msg := "非法的容器名称或 ID"
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		out, err := session.runSSHCommand(fmt.Sprintf("docker logs --tail %d %s", tail, container), 20*time.Second)
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		out, truncated := truncateToolOutput(out, 12000)
		if out == "" {
			out = "(无日志输出)"
		}
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": out, "truncated": truncated})
		return out

	case "edit_remote_file", "write_remote_file":
		client, err := session.getSFTP()
		if err != nil {
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false})
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		return s.executeRemoteFileModify(ctx, remoteFileModifyTarget{
			sessionKey:  chatCtx.TerminalSessionID,
			targetType:  "terminal_session",
			targetID:    chatCtx.TerminalSessionID,
			targetLabel: chatCtx.HostLabel,
			sftpClient:  client,
		}, tc, args, tc.Name == "write_remote_file", emit)

	case "docker_action":
		return s.executeDockerActionWithApproval(ctx, session.runSSHCommand, chatCtx.HostLabel, tc, args, emit)

	default:
		msg := "未知工具: " + tc.Name
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
		return "Error: " + msg
	}
}

func (s *Server) executeSQLAITool(ctx context.Context, chatCtx aiChatContext, tc llm.ToolCall, args map[string]interface{}, emit func(string, any)) string {
	switch tc.Name {
	case "propose_sql_edit":
		sqlText := strings.TrimSpace(stringArg(args, "sql"))
		mode := strings.TrimSpace(stringArg(args, "mode"))
		if mode != "append" {
			mode = "replace"
		}
		explanation := strings.TrimSpace(stringArg(args, "explanation"))
		emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true, "summary": "生成 SQL 草稿"})
		if sqlText == "" {
			msg := "缺少 sql 内容"
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		emit("sql_draft", map[string]any{
			"id":          tc.ID,
			"sql":         sqlText,
			"mode":        mode,
			"explanation": explanation,
		})
		out := "已生成 SQL 草稿卡片供用户审查和应用。"
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": out})
		return out

	case "list_tables":
		emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true, "summary": "获取表清单"})
		qCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		cfg, handle, dialect, err := s.acquireDB(qCtx, chatCtx.ConnectionID, chatCtx.Database)
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		database := chatCtx.Database
		if database == "" {
			database = cfg.Database
		}
		objs, err := dialect.ListObjects(qCtx, handle, database, chatCtx.Schema)
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		var sb strings.Builder
		for _, o := range objs {
			if o.Comment != "" {
				sb.WriteString(fmt.Sprintf("- [%s] %s (%s)\n", o.Type, o.Name, o.Comment))
			} else {
				sb.WriteString(fmt.Sprintf("- [%s] %s\n", o.Type, o.Name))
			}
		}
		out := sb.String()
		if out == "" {
			out = "(当前数据库下暂无表或视图)"
		}
		out, truncated := truncateToolOutput(out, 10000)
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": out, "truncated": truncated})
		return out

	case "describe_table":
		table := strings.TrimSpace(stringArg(args, "table"))
		emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true, "summary": "查看表结构: " + table})
		if table == "" {
			msg := "缺少 table 参数"
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		qCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		cfg, handle, dialect, err := s.acquireDB(qCtx, chatCtx.ConnectionID, chatCtx.Database)
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		database := chatCtx.Database
		if database == "" {
			database = cfg.Database
		}
		desc, err := dialect.DescribeTable(qCtx, handle, database, chatCtx.Schema, table)
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		if desc.DDL == "" && len(desc.Columns) > 0 {
			desc.DDL = db.BuildCreateTableSQL(dialect, desc) + ";"
		}
		raw, _ := json.MarshalIndent(desc, "", "  ")
		out, truncated := truncateToolOutput(string(raw), 12000)
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": out, "truncated": truncated})
		return out

	case "execute_readonly_sql":
		query := strings.TrimSpace(stringArg(args, "sql"))
		emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true, "summary": query})
		if !llm.IsReadOnlySQL(query) {
			msg := "安全拦截：execute_readonly_sql 仅允许执行单条只读查询（SELECT/EXPLAIN/SHOW/DESCRIBE）。如需写操作，请改用 propose_sql_edit 提交给用户审核。"
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		qCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		cfg, handle, dialect, err := s.acquireDB(qCtx, chatCtx.ConnectionID, chatCtx.Database)
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		stmts := sqlutil.SplitStatements(query, string(cfg.Engine))
		if len(stmts) != 1 {
			msg := "仅允许执行单条 SQL 语句"
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		conn, err := handle.Conn(qCtx)
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		defer conn.Close()
		if cfg.Engine == db.EnginePostgres && chatCtx.Schema != "" {
			if _, setErr := conn.ExecContext(qCtx, "SET search_path TO "+dialect.QuoteIdent(chatCtx.Schema)+", public"); setErr == nil {
				defer func() { _, _ = conn.ExecContext(context.Background(), "RESET search_path") }()
			}
		}
		rows, err := conn.QueryContext(qCtx, stmts[0])
		if err != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
			return "Error: " + err.Error()
		}
		cols, data, truncated, scanErr := db.ScanRows(rows, 50)
		_ = rows.Close()
		if scanErr != nil {
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": scanErr.Error()})
			return "Error: " + scanErr.Error()
		}
		raw, _ := json.Marshal(map[string]any{
			"columns":   cols,
			"rows":      data,
			"rowCount":  len(data),
			"truncated": truncated,
		})
		out, outTrunc := truncateToolOutput(string(raw), 12000)
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": out, "truncated": truncated || outTrunc})
		return out

	default:
		msg := "未知 SQL 工具: " + tc.Name
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
		return "Error: " + msg
	}
}

func stringArg(args map[string]interface{}, key string) string {
	v, ok := args[key]
	if !ok || v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	return fmt.Sprintf("%v", v)
}

func intArg(args map[string]interface{}, key string, def int) int {
	v, ok := args[key]
	if !ok || v == nil {
		return def
	}
	switch n := v.(type) {
	case float64:
		return int(n)
	case int:
		return n
	default:
		return def
	}
}

func truncateToolOutput(s string, maxBytes int) (string, bool) {
	if len(s) <= maxBytes {
		return s, false
	}
	return s[:maxBytes] + "\n...(输出过长已截断)", true
}

func randomHexID(prefix string) string {
	var b [8]byte
	_, _ = rand.Read(b[:])
	return prefix + hex.EncodeToString(b[:])
}
