package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/pkg/sftp"
	gossh "golang.org/x/crypto/ssh"

	"web-db-client/internal/db"
	"web-db-client/internal/llm"
	"web-db-client/internal/ssh"
)

func (s *Server) addAIPhase2Routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/ai/sessions", s.handleListAISessions)
	mux.HandleFunc("POST /api/ai/sessions", s.handleCreateAISession)
	mux.HandleFunc("GET /api/ai/sessions/{id}", s.handleGetAISession)
	mux.HandleFunc("PUT /api/ai/sessions/{id}", s.handleUpdateAISession)
	mux.HandleFunc("DELETE /api/ai/sessions/{id}", s.handleDeleteAISession)

	mux.HandleFunc("GET /api/ai/timeline", s.handleListAITimeline)
	mux.HandleFunc("POST /api/ai/timeline/{id}/rollback", s.handleRollbackAITimeline)
}

func (s *Server) ensureAISessionStore(w http.ResponseWriter) bool {
	if s.aiSessions == nil {
		writeError(w, http.StatusServiceUnavailable, "ai_sessions_unavailable", "AI 会话存储尚未初始化")
		return false
	}
	return true
}

func (s *Server) handleListAISessions(w http.ResponseWriter, _ *http.Request) {
	if !s.ensureAISessionStore(w) {
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": s.aiSessions.List()})
}

func (s *Server) handleCreateAISession(w http.ResponseWriter, r *http.Request) {
	if !s.ensureAISessionStore(w) {
		return
	}
	var req struct {
		Title        string   `json:"title"`
		ProviderID   string   `json:"providerId"`
		BoundHostIDs []string `json:"boundHostIds"`
		BoundConnIDs []string `json:"boundConnIds"`
	}
	if !decodeJSONBody(w, r, 64*1024, &req) {
		return
	}
	sess, err := s.aiSessions.Create(req.Title, req.ProviderID, req.BoundHostIDs, req.BoundConnIDs)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "session_create_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"session": sess})
}

func (s *Server) handleGetAISession(w http.ResponseWriter, r *http.Request) {
	if !s.ensureAISessionStore(w) {
		return
	}
	sess, err := s.aiSessions.Get(routeConnectionID(r))
	if err != nil {
		if errors.Is(err, llm.ErrSessionNotFound) {
			writeError(w, http.StatusNotFound, "session_not_found", err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, "session_get_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": sess})
}

func (s *Server) handleUpdateAISession(w http.ResponseWriter, r *http.Request) {
	if !s.ensureAISessionStore(w) {
		return
	}
	var req struct {
		Title        *string            `json:"title"`
		ProviderID   *string            `json:"providerId"`
		BoundHostIDs *[]string          `json:"boundHostIds"`
		BoundConnIDs *[]string          `json:"boundConnIds"`
		Messages     *[]json.RawMessage `json:"messages"`
	}
	if !decodeJSONBody(w, r, 8*1024*1024, &req) {
		return
	}
	sess, err := s.aiSessions.Update(routeConnectionID(r), req.Title, req.ProviderID, req.BoundHostIDs, req.BoundConnIDs, req.Messages)
	if err != nil {
		if errors.Is(err, llm.ErrSessionNotFound) {
			writeError(w, http.StatusNotFound, "session_not_found", err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, "session_update_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"session": sess})
}

func (s *Server) handleDeleteAISession(w http.ResponseWriter, r *http.Request) {
	if !s.ensureAISessionStore(w) {
		return
	}
	if err := s.aiSessions.Delete(routeConnectionID(r)); err != nil {
		writeError(w, http.StatusInternalServerError, "session_delete_failed", err.Error())
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleListAITimeline(w http.ResponseWriter, r *http.Request) {
	if s.aiTimeline == nil {
		writeJSON(w, http.StatusOK, map[string]any{"snapshots": []llm.FileSnapshotView{}})
		return
	}
	sessionKey := strings.TrimSpace(r.URL.Query().Get("sessionKey"))
	writeJSON(w, http.StatusOK, map[string]any{"snapshots": s.aiTimeline.List(sessionKey)})
}

func (s *Server) handleRollbackAITimeline(w http.ResponseWriter, r *http.Request) {
	if s.aiTimeline == nil {
		writeError(w, http.StatusServiceUnavailable, "timeline_unavailable", "快照时间线存储尚未初始化")
		return
	}
	snapID := routeConnectionID(r)
	snap, err := s.aiTimeline.Get(snapID)
	if err != nil {
		writeError(w, http.StatusNotFound, "snapshot_not_found", err.Error())
		return
	}

	var sftpClient *sftp.Client
	var cleanup func()

	switch snap.TargetType {
	case "terminal_session":
		termSess := s.terminals.get(snap.TargetID)
		if termSess == nil {
			writeError(w, http.StatusConflict, "terminal_closed", "原终端会话已断开，无法直接通过该会话回滚文件")
			return
		}
		c, cErr := termSess.getSFTP()
		if cErr != nil {
			writeError(w, http.StatusBadRequest, "sftp_failed", "无法建立 SFTP 连接: "+cErr.Error())
			return
		}
		sftpClient = c
	case "ssh_host":
		sshClient, cErr := s.dialSavedSSHHost(r.Context(), snap.TargetID)
		if cErr != nil {
			writeError(w, http.StatusBadRequest, "ssh_dial_failed", "连接 SSH 主机失败: "+cErr.Error())
			return
		}
		sc, sErr := sftp.NewClient(sshClient)
		if sErr != nil {
			_ = sshClient.Close()
			writeError(w, http.StatusBadRequest, "sftp_failed", "建立 SFTP 通道失败: "+sErr.Error())
			return
		}
		sftpClient = sc
		cleanup = func() {
			_ = sc.Close()
			_ = sshClient.Close()
		}
	default:
		writeError(w, http.StatusBadRequest, "unsupported_target", "不支持的回滚目标类型: "+snap.TargetType)
		return
	}
	if cleanup != nil {
		defer cleanup()
	}

	cleanPath := path.Clean(snap.FilePath)
	if !snap.ExistedBefore {
		// File was newly created by AI -> remove it on rollback
		if rmErr := sftpClient.Remove(cleanPath); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
			writeError(w, http.StatusBadRequest, "rollback_failed", "回滚删除新建文件失败: "+rmErr.Error())
			return
		}
	} else {
		if writeErr := writeSFTPFileContent(sftpClient, cleanPath, snap.BeforeContent); writeErr != nil {
			writeError(w, http.StatusBadRequest, "rollback_failed", "回滚写入原文件内容失败: "+writeErr.Error())
			return
		}
	}

	view, err := s.aiTimeline.MarkRolledBack(snapID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "timeline_update_failed", err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"snapshot": view,
		"message":  fmt.Sprintf("已将 %s 回滚至修改前状态", cleanPath),
	})
}

func (s *Server) dialSavedSSHHost(ctx context.Context, hostID string) (*gossh.Client, error) {
	if s.sshHosts == nil {
		return nil, errors.New("SSH 主机存储不可用")
	}
	cfg, err := s.sshHosts.Get(hostID)
	if err != nil {
		return nil, fmt.Errorf("找不到 SSH 主机 (%s): %w", hostID, err)
	}
	return ssh.DialClient(ctx, ssh.Spec{
		Host:                  cfg.Host,
		Port:                  cfg.Port,
		Username:              cfg.Username,
		AuthType:              cfg.AuthType,
		Password:              cfg.Password,
		PrivateKey:            cfg.PrivateKey,
		Passphrase:            cfg.Passphrase,
		HostKeyFingerprint:    cfg.HostKeyFingerprint,
		InsecureIgnoreHostKey: cfg.InsecureIgnoreHostKey,
	})
}

// aiSSHRunCache caches SSH + SFTP clients dialed on-demand during a single Global Agent run.
type aiSSHRunCache struct {
	mu      sync.Mutex
	clients map[string]*gossh.Client
	sftps   map[string]*sftp.Client
}

func newAISSHRunCache() *aiSSHRunCache {
	return &aiSSHRunCache{
		clients: make(map[string]*gossh.Client),
		sftps:   make(map[string]*sftp.Client),
	}
}

func (c *aiSSHRunCache) CloseAll() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for _, sc := range c.sftps {
		_ = sc.Close()
	}
	for _, cli := range c.clients {
		_ = cli.Close()
	}
	c.sftps = nil
	c.clients = nil
}

func (c *aiSSHRunCache) getSSH(ctx context.Context, s *Server, hostID string) (*gossh.Client, error) {
	c.mu.Lock()
	if cli, ok := c.clients[hostID]; ok {
		c.mu.Unlock()
		return cli, nil
	}
	c.mu.Unlock()

	cli, err := s.dialSavedSSHHost(ctx, hostID)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	if existing, ok := c.clients[hostID]; ok {
		c.mu.Unlock()
		_ = cli.Close()
		return existing, nil
	}
	c.clients[hostID] = cli
	c.mu.Unlock()
	return cli, nil
}

func (c *aiSSHRunCache) getSFTP(ctx context.Context, s *Server, hostID string) (*sftp.Client, error) {
	c.mu.Lock()
	if sc, ok := c.sftps[hostID]; ok {
		c.mu.Unlock()
		return sc, nil
	}
	c.mu.Unlock()

	cli, err := c.getSSH(ctx, s, hostID)
	if err != nil {
		return nil, err
	}
	sc, err := sftp.NewClient(cli)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	if existing, ok := c.sftps[hostID]; ok {
		c.mu.Unlock()
		_ = sc.Close()
		return existing, nil
	}
	c.sftps[hostID] = sc
	c.mu.Unlock()
	return sc, nil
}

func runCommandOnSSHClient(cli *gossh.Client, cmd string, timeout time.Duration) (string, error) {
	sess, err := cli.NewSession()
	if err != nil {
		return "", fmt.Errorf("创建 SSH 执行会话失败: %w", err)
	}
	defer sess.Close()
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	type res struct {
		out []byte
		err error
	}
	done := make(chan res, 1)
	go func() {
		out, rErr := sess.CombinedOutput(cmd)
		done <- res{out: out, err: rErr}
	}()
	select {
	case r := <-done:
		trimmed := strings.TrimSpace(string(r.out))
		if r.err != nil {
			if trimmed != "" {
				return trimmed, errors.New(trimmed)
			}
			return "", r.err
		}
		return string(r.out), nil
	case <-time.After(timeout):
		_ = sess.Close()
		return "", fmt.Errorf("命令执行超时（超过 %v）", timeout)
	}
}

func writeSFTPFileContent(sc *sftp.Client, cleanPath, content string) error {
	dir := path.Dir(cleanPath)
	if dir != "" && dir != "." && dir != "/" {
		_ = sc.MkdirAll(dir)
	}
	f, err := sc.OpenFile(cleanPath, os.O_WRONLY|os.O_CREATE|os.O_TRUNC)
	if err != nil {
		return err
	}
	defer f.Close()
	_, err = io.WriteString(f, content)
	return err
}

type remoteFileModifyTarget struct {
	sessionKey  string
	targetType  string // "terminal_session" | "ssh_host"
	targetID    string
	targetLabel string
	sftpClient  *sftp.Client
}

// executeRemoteFileModify handles both edit_remote_file (exact string replace) and write_remote_file (full write)
// with Unified Diff preview, human-in-the-loop approval, and Timeline snapshot recording for 1-click rollback.
func (s *Server) executeRemoteFileModify(
	ctx context.Context,
	target remoteFileModifyTarget,
	tc llm.ToolCall,
	args map[string]interface{},
	isFullWrite bool,
	emit func(string, any),
) string {
	filePath := strings.TrimSpace(stringArg(args, "path"))
	reason := strings.TrimSpace(stringArg(args, "reason"))
	if filePath == "" || !strings.HasPrefix(filePath, "/") {
		msg := "path 必须为远程绝对路径"
		emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false, "summary": filePath})
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
		return "Error: " + msg
	}
	cleanPath := path.Clean(filePath)

	// Read current content if file exists
	existedBefore := false
	beforeContent := ""
	if f, err := target.sftpClient.Open(cleanPath); err == nil {
		raw, rErr := io.ReadAll(io.LimitReader(f, 512*1024+1))
		_ = f.Close()
		if rErr != nil {
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false, "summary": cleanPath})
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": rErr.Error()})
			return "Error: " + rErr.Error()
		}
		if len(raw) > 512*1024 {
			msg := "目标文件超过 512KB，为安全起见不支持由 AI 直接编辑"
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false, "summary": cleanPath})
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		existedBefore = true
		beforeContent = string(raw)
	}

	var afterContent string
	if isFullWrite {
		afterContent = stringArg(args, "content")
	} else {
		if !existedBefore {
			msg := fmt.Sprintf("文件 %s 不存在，无法执行局部替换（如需新建文件请使用 write 工具）", cleanPath)
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false, "summary": cleanPath})
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		oldText := stringArg(args, "old_text")
		newText := stringArg(args, "new_text")
		if oldText == "" {
			msg := "缺少 old_text 参数"
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false, "summary": cleanPath})
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		count := strings.Count(beforeContent, oldText)
		if count == 0 {
			msg := fmt.Sprintf("在 %s 中未找到匹配的 old_text，请先读取文件确认精确内容后再编辑", cleanPath)
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false, "summary": cleanPath})
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		if count > 1 {
			msg := fmt.Sprintf("在 %s 中匹配到 %d 处相同的 old_text，请提供更长上下文以精确定位", cleanPath, count)
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false, "summary": cleanPath})
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		afterContent = strings.Replace(beforeContent, oldText, newText, 1)
	}

	diffText, additions, deletions := llm.BuildUnifiedDiff(cleanPath, beforeContent, afterContent)
	emit("tool_call", map[string]any{
		"id":           tc.ID,
		"name":         tc.Name,
		"arguments":    args,
		"autoApproved": false,
		"summary":      fmt.Sprintf("%s (+%d -%d)", cleanPath, additions, deletions),
	})

	// File writes/edits ALWAYS require explicit human approval with Diff preview
	approvalID := randomHexID("appr-")
	ch := s.aiRuns.createApproval(approvalID)
	defer s.aiRuns.removeApproval(approvalID)

	emit("approval_required", map[string]any{
		"approvalId":    approvalID,
		"toolCallId":    tc.ID,
		"kind":          "file_edit",
		"command":       cleanPath,
		"filePath":      cleanPath,
		"hostLabel":     target.targetLabel,
		"diff":          diffText,
		"additions":     additions,
		"deletions":     deletions,
		"existedBefore": existedBefore,
		"reason":        reason,
	})

	select {
	case dec := <-ch:
		if dec.Decision == "reject" {
			rejectMsg := "用户拒绝修改文件 " + cleanPath
			if dec.Reason != "" {
				rejectMsg += "：" + dec.Reason
			}
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": rejectMsg, "rejected": true})
			return rejectMsg
		}
	case <-ctx.Done():
		return "Error: 操作已取消"
	}

	if err := writeSFTPFileContent(target.sftpClient, cleanPath, afterContent); err != nil {
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": "写入文件失败: " + err.Error()})
		return "Error: " + err.Error()
	}

	var snapshotID string
	if s.aiTimeline != nil {
		if recorded, rErr := s.aiTimeline.Record(llm.FileSnapshot{
			SessionKey:    target.sessionKey,
			TargetType:    target.targetType,
			TargetID:      target.targetID,
			TargetLabel:   target.targetLabel,
			FilePath:      cleanPath,
			ExistedBefore: existedBefore,
			BeforeContent: beforeContent,
			AfterContent:  afterContent,
			Diff:          diffText,
			Additions:     additions,
			Deletions:     deletions,
		}); rErr == nil {
			snapshotID = recorded.ID
		}
	}

	emit("file_diff", map[string]any{
		"id":            tc.ID,
		"snapshotId":    snapshotID,
		"filePath":      cleanPath,
		"hostLabel":     target.targetLabel,
		"diff":          diffText,
		"additions":     additions,
		"deletions":     deletions,
		"existedBefore": existedBefore,
	})

	out := fmt.Sprintf("已成功写入 %s（+%d -%d 行），快照 ID: %s（支持一键回滚）。", cleanPath, additions, deletions, snapshotID)
	emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": out})
	return out
}

func (s *Server) executeDockerActionWithApproval(
	ctx context.Context,
	runCmd func(cmd string, timeout time.Duration) (string, error),
	hostLabel string,
	tc llm.ToolCall,
	args map[string]interface{},
	emit func(string, any),
) string {
	container := strings.TrimSpace(stringArg(args, "container"))
	action := strings.ToLower(strings.TrimSpace(stringArg(args, "action")))
	reason := strings.TrimSpace(stringArg(args, "reason"))
	if !isSafeDockerIdentifier(container) {
		msg := "非法的容器名称或 ID"
		emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false})
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
		return "Error: " + msg
	}
	if action != "start" && action != "stop" && action != "restart" {
		msg := "仅支持 start、stop 或 restart 操作"
		emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false})
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
		return "Error: " + msg
	}

	cmd := fmt.Sprintf("docker %s %s", action, container)
	emit("tool_call", map[string]any{
		"id":           tc.ID,
		"name":         tc.Name,
		"arguments":    args,
		"autoApproved": false,
		"summary":      cmd,
	})

	approvalID := randomHexID("appr-")
	ch := s.aiRuns.createApproval(approvalID)
	defer s.aiRuns.removeApproval(approvalID)

	emit("approval_required", map[string]any{
		"approvalId": approvalID,
		"toolCallId": tc.ID,
		"kind":       "docker",
		"command":    cmd,
		"hostLabel":  hostLabel,
		"reason":     reason,
	})

	select {
	case dec := <-ch:
		if dec.Decision == "reject" {
			rejectMsg := "用户拒绝执行 Docker 操作: " + cmd
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": rejectMsg, "rejected": true})
			return rejectMsg
		}
	case <-ctx.Done():
		return "Error: 操作已取消"
	}

	out, err := runCmd(cmd, 45*time.Second)
	if err != nil {
		emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
		return "Error: " + err.Error()
	}
	if strings.TrimSpace(out) == "" {
		out = fmt.Sprintf("Docker 操作 %s 执行成功。", cmd)
	}
	emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": out})
	return out
}

func (s *Server) buildGlobalSystemPrompt(chatCtx aiChatContext) string {
	var b strings.Builder
	b.WriteString("你是「紫东直连」桌面端的全局跨资产 AI Agent，能够同时协同排查多个已绑定的 SSH 远程服务器、Docker 容器与多种数据库（MySQL/PostgreSQL/SQLite/SQL Server/Oracle/达梦 DM8）。\n")
	b.WriteString("请始终使用简体中文，结构清晰、准确简洁地回答。\n\n")

	b.WriteString("当前会话已绑定的资产清单（调用工具时请使用对应的 id）：\n")
	if len(chatCtx.BoundHostIDs) > 0 && s.sshHosts != nil {
		b.WriteString("【已绑定 SSH 主机】\n")
		hostMap := make(map[string]string)
		for _, h := range s.sshHosts.List() {
			hostMap[h.ID] = fmt.Sprintf("- host_id=%q | 名称=%s | 地址=%s@%s:%d", h.ID, h.Name, h.Username, h.Host, h.Port)
		}
		for _, id := range chatCtx.BoundHostIDs {
			if line, ok := hostMap[id]; ok {
				b.WriteString(line + "\n")
			}
		}
	} else {
		b.WriteString("【已绑定 SSH 主机】暂无（如用户需要排查服务器，可提示用户在顶部「@ 挂载资产」中选择 SSH 主机）\n")
	}

	if len(chatCtx.BoundConnIDs) > 0 && s.store != nil {
		b.WriteString("【已绑定数据库连接】\n")
		if views, err := s.store.ListViews(); err == nil {
			connMap := make(map[string]string)
			for _, c := range views {
				connMap[c.ID] = fmt.Sprintf("- connection_id=%q | 名称=%s | 引擎=%s | 默认库=%s", c.ID, c.Name, c.Engine, c.Database)
			}
			for _, id := range chatCtx.BoundConnIDs {
				if line, ok := connMap[id]; ok {
					b.WriteString(line + "\n")
				}
			}
		}
	} else {
		b.WriteString("【已绑定数据库连接】暂无（如用户需要查库，可提示用户在顶部「@ 挂载资产」中选择数据库连接）\n")
	}

	b.WriteString("\n安全与协作规范：\n")
	b.WriteString("- 仅操作上方已绑定的资产；只读排查命令自动放行，任何写命令、Docker 操作和文件修改都会自动向用户展示 Diff/命令审批卡片。\n")
	b.WriteString("- 修改远程文件前务必先用 ssh_read_file 读取确认当前内容，优先使用 ssh_edit_file 做精准局部替换（修改后会自动生成快照支持一键回滚）。\n")
	b.WriteString("- 对数据库仅允许只读 SQL 探查（SELECT/EXPLAIN/SHOW/DESCRIBE）；如需写库 SQL，请在回复中给出 SQL 代码块由用户自行审查执行。\n")
	return b.String()
}

func globalToolDefinitions(hasHosts, hasConns bool) []llm.ToolDefinition {
	var tools []llm.ToolDefinition
	if hasHosts {
		tools = append(tools,
			llm.ToolDefinition{
				Name:        "ssh_run_command",
				Description: "在已绑定的指定 SSH 主机上执行单行 Shell 命令。只读命令自动放行，写/高危命令弹窗审批。",
				Parameters: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"host_id": map[string]interface{}{"type": "string", "description": "已绑定的 SSH 主机 host_id"},
						"command": map[string]interface{}{"type": "string", "description": "单行 Shell 命令"},
						"reason":  map[string]interface{}{"type": "string", "description": "执行该命令的目的"},
					},
					"required": []string{"host_id", "command"},
				},
			},
			llm.ToolDefinition{
				Name:        "ssh_read_file",
				Description: "通过 SFTP 只读查看指定 SSH 主机上的文本文件内容（绝对路径，最多 300 行）。",
				Parameters: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"host_id":    map[string]interface{}{"type": "string", "description": "已绑定的 SSH 主机 host_id"},
						"path":       map[string]interface{}{"type": "string", "description": "远程绝对路径"},
						"start_line": map[string]interface{}{"type": "integer", "description": "起始行号（默认 1）"},
						"end_line":   map[string]interface{}{"type": "integer", "description": "结束行号（默认 200）"},
					},
					"required": []string{"host_id", "path"},
				},
			},
			llm.ToolDefinition{
				Name:        "ssh_list_dir",
				Description: "通过 SFTP 列出指定 SSH 主机上的目录条目。",
				Parameters: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"host_id": map[string]interface{}{"type": "string", "description": "已绑定的 SSH 主机 host_id"},
						"path":    map[string]interface{}{"type": "string", "description": "远程目录路径"},
					},
					"required": []string{"host_id", "path"},
				},
			},
			llm.ToolDefinition{
				Name:        "ssh_edit_file",
				Description: "精准替换指定 SSH 主机远程文件中的一段唯一文本（会展示 Diff 审批卡片并保存回滚快照）。请先读取文件再编辑。",
				Parameters: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"host_id":  map[string]interface{}{"type": "string", "description": "已绑定的 SSH 主机 host_id"},
						"path":     map[string]interface{}{"type": "string", "description": "远程文件绝对路径"},
						"old_text": map[string]interface{}{"type": "string", "description": "待替换的精确原文"},
						"new_text": map[string]interface{}{"type": "string", "description": "替换后的新内容"},
						"reason":   map[string]interface{}{"type": "string", "description": "修改说明"},
					},
					"required": []string{"host_id", "path", "old_text", "new_text"},
				},
			},
			llm.ToolDefinition{
				Name:        "ssh_write_file",
				Description: "新建或完整重写指定 SSH 主机上的远程文本文件（会展示 Diff 审批卡片并保存回滚快照）。",
				Parameters: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"host_id": map[string]interface{}{"type": "string", "description": "已绑定的 SSH 主机 host_id"},
						"path":    map[string]interface{}{"type": "string", "description": "远程文件绝对路径"},
						"content": map[string]interface{}{"type": "string", "description": "完整文件内容"},
						"reason":  map[string]interface{}{"type": "string", "description": "写入说明"},
					},
					"required": []string{"host_id", "path", "content"},
				},
			},
			llm.ToolDefinition{
				Name:        "ssh_docker_inspect",
				Description: "查看指定 SSH 主机上的 Docker 容器列表与运行状态。",
				Parameters: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"host_id": map[string]interface{}{"type": "string", "description": "已绑定的 SSH 主机 host_id"},
					},
					"required": []string{"host_id"},
				},
			},
			llm.ToolDefinition{
				Name:        "ssh_docker_logs",
				Description: "查看指定 SSH 主机上某个 Docker 容器最近 N 行日志。",
				Parameters: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"host_id":   map[string]interface{}{"type": "string", "description": "已绑定的 SSH 主机 host_id"},
						"container": map[string]interface{}{"type": "string", "description": "容器名称或 ID"},
						"tail":      map[string]interface{}{"type": "integer", "description": "行数（默认 100）"},
					},
					"required": []string{"host_id", "container"},
				},
			},
			llm.ToolDefinition{
				Name:        "ssh_docker_action",
				Description: "对指定 SSH 主机上的 Docker 容器执行 start / stop / restart（需用户审批）。",
				Parameters: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"host_id":   map[string]interface{}{"type": "string", "description": "已绑定的 SSH 主机 host_id"},
						"container": map[string]interface{}{"type": "string", "description": "容器名称或 ID"},
						"action":    map[string]interface{}{"type": "string", "enum": []string{"start", "stop", "restart"}},
						"reason":    map[string]interface{}{"type": "string", "description": "操作原因"},
					},
					"required": []string{"host_id", "container", "action"},
				},
			},
		)
	}

	if hasConns {
		tools = append(tools,
			llm.ToolDefinition{
				Name:        "db_list_tables",
				Description: "列出已绑定数据库连接中的表和视图。",
				Parameters: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"connection_id": map[string]interface{}{"type": "string", "description": "已绑定的数据库连接 connection_id"},
						"database":      map[string]interface{}{"type": "string", "description": "数据库名（选填，默认使用连接配置库）"},
						"schema":        map[string]interface{}{"type": "string", "description": "Schema 名（选填）"},
					},
					"required": []string{"connection_id"},
				},
			},
			llm.ToolDefinition{
				Name:        "db_describe_table",
				Description: "查询已绑定数据库中某张表的列定义、主键、索引与建表 DDL。",
				Parameters: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"connection_id": map[string]interface{}{"type": "string", "description": "已绑定的数据库连接 connection_id"},
						"table":         map[string]interface{}{"type": "string", "description": "表名"},
						"database":      map[string]interface{}{"type": "string", "description": "数据库名（选填）"},
						"schema":        map[string]interface{}{"type": "string", "description": "Schema 名（选填）"},
					},
					"required": []string{"connection_id", "table"},
				},
			},
			llm.ToolDefinition{
				Name:        "db_execute_readonly_sql",
				Description: "在已绑定数据库上执行单条只读查询（SELECT/EXPLAIN/SHOW/DESCRIBE），最多返回 50 行。",
				Parameters: map[string]interface{}{
					"type": "object",
					"properties": map[string]interface{}{
						"connection_id": map[string]interface{}{"type": "string", "description": "已绑定的数据库连接 connection_id"},
						"sql":           map[string]interface{}{"type": "string", "description": "单条只读 SQL"},
						"database":      map[string]interface{}{"type": "string", "description": "数据库名（选填）"},
						"schema":        map[string]interface{}{"type": "string", "description": "Schema 名（选填）"},
					},
					"required": []string{"connection_id", "sql"},
				},
			},
		)
	}
	return tools
}

func containsString(slice []string, item string) bool {
	for _, s := range slice {
		if s == item {
			return true
		}
	}
	return false
}

func (s *Server) hostDisplayName(hostID string) string {
	if s.sshHosts != nil {
		for _, h := range s.sshHosts.List() {
			if h.ID == hostID {
				return h.Name
			}
		}
	}
	return hostID
}

func (s *Server) executeGlobalAITool(
	ctx context.Context,
	chatCtx aiChatContext,
	sshCache *aiSSHRunCache,
	tc llm.ToolCall,
	args map[string]interface{},
	emit func(string, any),
) string {
	switch tc.Name {
	case "ssh_run_command", "ssh_read_file", "ssh_list_dir", "ssh_edit_file", "ssh_write_file",
		"ssh_docker_inspect", "ssh_docker_logs", "ssh_docker_action":
		hostID := strings.TrimSpace(stringArg(args, "host_id"))
		if hostID == "" && len(chatCtx.BoundHostIDs) == 1 {
			hostID = chatCtx.BoundHostIDs[0]
		}
		if hostID == "" || !containsString(chatCtx.BoundHostIDs, hostID) {
			msg := "指定的 host_id 未绑定到当前 AI 会话，无法访问"
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false})
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		hostLabel := s.hostDisplayName(hostID)

		switch tc.Name {
		case "ssh_run_command":
			cmd := strings.TrimSpace(stringArg(args, "command"))
			reason := strings.TrimSpace(stringArg(args, "reason"))
			if cmd == "" {
				msg := "缺少 command 参数"
				emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
				return "Error: " + msg
			}
			approvalMode := s.llmStore.GetSettings().TerminalApprovalMode
			isReadOnly := llm.IsReadOnlyShellCommand(cmd)
			sessionKey := chatCtx.AISessionID
			if sessionKey == "" {
				sessionKey = "global-" + hostID
			}
			autoApproved := (approvalMode == llm.ApprovalReadonlyAuto && isReadOnly) || s.aiRuns.isSessionAutoApproved(sessionKey)
			emit("tool_call", map[string]any{
				"id":           tc.ID,
				"name":         tc.Name,
				"arguments":    args,
				"autoApproved": autoApproved,
				"readOnly":     isReadOnly,
				"summary":      fmt.Sprintf("[%s] %s", hostLabel, cmd),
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
					"hostLabel":  hostLabel,
					"reason":     reason,
					"readOnly":   isReadOnly,
				})
				select {
				case dec := <-ch:
					if dec.Decision == "reject" {
						rejectMsg := "用户拒绝在 " + hostLabel + " 上执行此命令"
						emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": rejectMsg, "rejected": true})
						return rejectMsg
					}
					if dec.Decision == "approve_session" {
						s.aiRuns.setSessionAutoApproved(sessionKey)
					}
				case <-ctx.Done():
					return "Error: 操作已取消"
				}
			}
			cli, err := sshCache.getSSH(ctx, s, hostID)
			if err != nil {
				emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
				return "Error: " + err.Error()
			}
			out, err := runCommandOnSSHClient(cli, cmd, 30*time.Second)
			truncOut, truncated := truncateToolOutput(out, 12000)
			if err != nil {
				emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": truncOut, "error": err.Error(), "truncated": truncated})
				return fmt.Sprintf("Command failed: %s\nOutput:\n%s", err.Error(), truncOut)
			}
			if truncOut == "" {
				truncOut = "(命令执行成功，无输出)"
			}
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": truncOut, "truncated": truncated})
			return truncOut

		case "ssh_read_file":
			filePath := strings.TrimSpace(stringArg(args, "path"))
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true, "summary": fmt.Sprintf("[%s] %s", hostLabel, filePath)})
			if filePath == "" || !strings.HasPrefix(filePath, "/") {
				msg := "path 必须为远程绝对路径"
				emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
				return "Error: " + msg
			}
			sc, err := sshCache.getSFTP(ctx, s, hostID)
			if err != nil {
				emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
				return "Error: " + err.Error()
			}
			return readRemoteFileWithSFTP(sc, filePath, intArg(args, "start_line", 1), intArg(args, "end_line", 200), tc, emit)

		case "ssh_list_dir":
			dirPath := strings.TrimSpace(stringArg(args, "path"))
			if dirPath == "" {
				dirPath = "."
			}
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true, "summary": fmt.Sprintf("[%s] %s", hostLabel, dirPath)})
			sc, err := sshCache.getSFTP(ctx, s, hostID)
			if err != nil {
				emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
				return "Error: " + err.Error()
			}
			return listRemoteDirWithSFTP(sc, dirPath, tc, emit)

		case "ssh_edit_file", "ssh_write_file":
			sc, err := sshCache.getSFTP(ctx, s, hostID)
			if err != nil {
				emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false})
				emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
				return "Error: " + err.Error()
			}
			return s.executeRemoteFileModify(ctx, remoteFileModifyTarget{
				sessionKey:  chatCtx.AISessionID,
				targetType:  "ssh_host",
				targetID:    hostID,
				targetLabel: hostLabel,
				sftpClient:  sc,
			}, tc, args, tc.Name == "ssh_write_file", emit)

		case "ssh_docker_inspect":
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true, "summary": fmt.Sprintf("[%s] docker ps -a", hostLabel)})
			cli, err := sshCache.getSSH(ctx, s, hostID)
			if err != nil {
				emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
				return "Error: " + err.Error()
			}
			out, err := runCommandOnSSHClient(cli, "docker ps -a --format 'table {{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}'", 15*time.Second)
			if err != nil {
				emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
				return "Error: " + err.Error()
			}
			out, truncated := truncateToolOutput(out, 12000)
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "output": out, "truncated": truncated})
			return out

		case "ssh_docker_logs":
			container := strings.TrimSpace(stringArg(args, "container"))
			tail := intArg(args, "tail", 100)
			if tail < 1 || tail > 500 {
				tail = 100
			}
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": true, "summary": fmt.Sprintf("[%s] docker logs --tail %d %s", hostLabel, tail, container)})
			if !isSafeDockerIdentifier(container) {
				msg := "非法的容器名称或 ID"
				emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
				return "Error: " + msg
			}
			cli, err := sshCache.getSSH(ctx, s, hostID)
			if err != nil {
				emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
				return "Error: " + err.Error()
			}
			out, err := runCommandOnSSHClient(cli, fmt.Sprintf("docker logs --tail %d %s", tail, container), 20*time.Second)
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

		case "ssh_docker_action":
			cli, err := sshCache.getSSH(ctx, s, hostID)
			if err != nil {
				emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false})
				emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": err.Error()})
				return "Error: " + err.Error()
			}
			return s.executeDockerActionWithApproval(ctx, func(cmd string, timeout time.Duration) (string, error) {
				return runCommandOnSSHClient(cli, cmd, timeout)
			}, hostLabel, tc, args, emit)
		}

	case "db_list_tables", "db_describe_table", "db_execute_readonly_sql":
		connID := strings.TrimSpace(stringArg(args, "connection_id"))
		if connID == "" && len(chatCtx.BoundConnIDs) == 1 {
			connID = chatCtx.BoundConnIDs[0]
		}
		if connID == "" || !containsString(chatCtx.BoundConnIDs, connID) {
			msg := "指定的 connection_id 未绑定到当前 AI 会话，无法访问"
			emit("tool_call", map[string]any{"id": tc.ID, "name": tc.Name, "arguments": args, "autoApproved": false})
			emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
			return "Error: " + msg
		}
		subCtx := aiChatContext{
			ConnectionID: connID,
			Database:     strings.TrimSpace(stringArg(args, "database")),
			Schema:       strings.TrimSpace(stringArg(args, "schema")),
		}
		mappedTC := tc
		switch tc.Name {
		case "db_list_tables":
			mappedTC.Name = "list_tables"
		case "db_describe_table":
			mappedTC.Name = "describe_table"
		case "db_execute_readonly_sql":
			mappedTC.Name = "execute_readonly_sql"
		}
		return s.executeSQLAITool(ctx, subCtx, mappedTC, args, emit)
	}

	msg := "未知全局工具: " + tc.Name
	emit("tool_result", map[string]any{"id": tc.ID, "name": tc.Name, "error": msg})
	return "Error: " + msg
}

func readRemoteFileWithSFTP(client *sftp.Client, filePath string, startLine, endLine int, tc llm.ToolCall, emit func(string, any)) string {
	if startLine < 1 {
		startLine = 1
	}
	if endLine < startLine {
		endLine = startLine + 199
	}
	if endLine-startLine > 299 {
		endLine = startLine + 299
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
}

func listRemoteDirWithSFTP(client *sftp.Client, dirPath string, tc llm.ToolCall, emit func(string, any)) string {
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
}

// unused import guard for db if needed
var _ = db.EngineMySQL
