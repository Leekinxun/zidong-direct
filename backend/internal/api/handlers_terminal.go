package api

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/pkg/sftp"

	"web-db-client/internal/config"
	"web-db-client/internal/db"
	"web-db-client/internal/ssh"
	"web-db-client/internal/store"
)

const (
	terminalAttachTTL   = 15 * time.Second
	maxTerminalOpenBody = 64 * 1024
)

type terminalSession struct {
	terminal *ssh.Terminal
	sftp     *sftp.Client
	sftpMu   sync.Mutex
	timer    *time.Timer
	attached bool
	done     chan struct{}
}

func (entry *terminalSession) getSFTP() (*sftp.Client, error) {
	entry.sftpMu.Lock()
	defer entry.sftpMu.Unlock()
	if entry.sftp != nil {
		return entry.sftp, nil
	}
	if entry.terminal == nil {
		return nil, errors.New("terminal closed")
	}
	sshClient := entry.terminal.SSHClient()
	if sshClient == nil {
		return nil, errors.New("当前终端不支持 SFTP 文件传输")
	}
	client, err := sftp.NewClient(sshClient)
	if err != nil {
		return nil, err
	}
	entry.sftp = client
	return client, nil
}

func (entry *terminalSession) runSSHCommand(cmd string, timeout time.Duration) (string, error) {
	if entry.terminal == nil {
		return "", errors.New("terminal closed")
	}
	sshClient := entry.terminal.SSHClient()
	if sshClient == nil {
		return "", errors.New("当前终端不支持远程命令执行")
	}
	session, err := sshClient.NewSession()
	if err != nil {
		return "", fmt.Errorf("创建 SSH 执行会话失败: %w", err)
	}
	defer session.Close()

	if timeout <= 0 {
		timeout = 30 * time.Second
	}

	type execResult struct {
		output []byte
		err    error
	}

	done := make(chan execResult, 1)
	go func() {
		out, runErr := session.CombinedOutput(cmd)
		done <- execResult{output: out, err: runErr}
	}()

	select {
	case res := <-done:
		trimmedOut := strings.TrimSpace(string(res.output))
		if res.err != nil {
			if trimmedOut != "" {
				return trimmedOut, fmt.Errorf("%s", trimmedOut)
			}
			return "", res.err
		}
		return string(res.output), nil
	case <-time.After(timeout):
		_ = session.Close()
		return "", fmt.Errorf("命令执行超时（超过 %v）", timeout)
	}
}

type terminalSessions struct {
	mu       sync.Mutex
	sessions map[string]*terminalSession
	stopped  bool
}

func (sessions *terminalSessions) reserve(id string, limit int) bool {
	sessions.mu.Lock()
	defer sessions.mu.Unlock()
	if sessions.stopped || len(sessions.sessions) >= limit {
		return false
	}
	if sessions.sessions == nil {
		sessions.sessions = make(map[string]*terminalSession)
	}
	if _, exists := sessions.sessions[id]; exists {
		return false
	}
	sessions.sessions[id] = &terminalSession{done: make(chan struct{})}
	return true
}

func (sessions *terminalSessions) start(id string, terminal *ssh.Terminal) bool {
	sessions.mu.Lock()
	defer sessions.mu.Unlock()
	entry := sessions.sessions[id]
	if entry == nil {
		return false
	}
	entry.terminal = terminal
	entry.timer = time.AfterFunc(terminalAttachTTL, func() { sessions.close(id, true) })
	return true
}

func (sessions *terminalSessions) attach(id string) (session *terminalSession, alreadyAttached bool) {
	sessions.mu.Lock()
	defer sessions.mu.Unlock()
	entry := sessions.sessions[id]
	if entry == nil || entry.terminal == nil {
		return nil, false
	}
	if entry.attached {
		return nil, true
	}
	entry.attached = true
	entry.timer.Stop()
	return entry, false
}

func (sessions *terminalSessions) active(id string) *ssh.Terminal {
	sessions.mu.Lock()
	defer sessions.mu.Unlock()
	if entry := sessions.sessions[id]; entry != nil && entry.attached {
		return entry.terminal
	}
	return nil
}

func (sessions *terminalSessions) get(id string) *terminalSession {
	sessions.mu.Lock()
	defer sessions.mu.Unlock()
	return sessions.sessions[id]
}

func (sessions *terminalSessions) close(id string, unattachedOnly bool) {
	sessions.mu.Lock()
	entry := sessions.sessions[id]
	if entry == nil || (unattachedOnly && entry.attached) {
		sessions.mu.Unlock()
		return
	}
	delete(sessions.sessions, id)
	sessions.mu.Unlock()
	entry.close()
}

func (entry *terminalSession) close() {
	close(entry.done)
	if entry.timer != nil {
		entry.timer.Stop()
	}
	entry.sftpMu.Lock()
	if entry.sftp != nil {
		_ = entry.sftp.Close()
		entry.sftp = nil
	}
	entry.sftpMu.Unlock()
	if entry.terminal != nil {
		entry.terminal.Close()
	}
}

func (sessions *terminalSessions) closeAll(stop bool) {
	sessions.mu.Lock()
	sessions.stopped = sessions.stopped || stop
	entries := sessions.sessions
	sessions.sessions = nil
	sessions.mu.Unlock()
	for _, entry := range entries {
		entry.close()
	}
}

// CloseTerminals stops admission and releases the terminal transports before shutdown.
func (s *Server) CloseTerminals() {
	s.terminals.closeAll(true)
}

func (s *Server) addTerminalRoutes(mux *http.ServeMux) {
	mux.HandleFunc("POST /api/terminal/sessions", s.handleOpenTerminal)
	mux.HandleFunc("GET /api/terminal/sessions/{id}/output", s.handleTerminalOutput)
	mux.HandleFunc("GET /api/terminal/sessions/{id}/stream", s.handleTerminalStream)
	mux.HandleFunc("POST /api/terminal/sessions/{id}/input", s.handleTerminalInput)
	mux.HandleFunc("POST /api/terminal/sessions/{id}/resize", s.handleTerminalResize)
	mux.HandleFunc("DELETE /api/terminal/sessions/{id}", s.handleCloseTerminal)
	mux.HandleFunc("POST /api/system/reset", s.handleSystemReset)

	mux.HandleFunc("GET /api/terminal/sessions/{id}/sftp/list", s.handleSFTPList)
	mux.HandleFunc("POST /api/terminal/sessions/{id}/sftp/upload", s.handleSFTPUpload)
	mux.HandleFunc("GET /api/terminal/sessions/{id}/sftp/download", s.handleSFTPDownload)
	mux.HandleFunc("POST /api/terminal/sessions/{id}/sftp/mkdir", s.handleSFTPMkdir)
	mux.HandleFunc("POST /api/terminal/sessions/{id}/sftp/delete", s.handleSFTPDelete)

	mux.HandleFunc("GET /api/terminal/sessions/{id}/docker/status", s.handleDockerStatus)
	mux.HandleFunc("GET /api/terminal/sessions/{id}/docker/containers", s.handleDockerContainers)
	mux.HandleFunc("POST /api/terminal/sessions/{id}/docker/containers/action", s.handleDockerContainerAction)
	mux.HandleFunc("GET /api/terminal/sessions/{id}/docker/containers/logs", s.handleDockerContainerLogs)
	mux.HandleFunc("GET /api/terminal/sessions/{id}/docker/images", s.handleDockerImages)
	mux.HandleFunc("DELETE /api/terminal/sessions/{id}/docker/images", s.handleDockerImageRemove)
	mux.HandleFunc("POST /api/terminal/sessions/{id}/docker/images/remove", s.handleDockerImageRemove)
	mux.HandleFunc("POST /api/terminal/sessions/{id}/docker/prune", s.handleDockerPrune)
}

type terminalDimensions struct {
	Rows int `json:"rows"`
	Cols int `json:"cols"`
}

func normalizeDirectTerminalSSH(cfg *db.SSHConfig) error {
	cfg.Host = strings.TrimSpace(cfg.Host)
	cfg.Username = strings.TrimSpace(cfg.Username)
	if cfg.Host == "" || len(cfg.Host) > 255 || strings.ContainsAny(cfg.Host, "/\\") ||
		strings.IndexFunc(cfg.Host, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0 {
		return errors.New("请输入有效的 SSH 主机地址")
	}
	if strings.HasPrefix(cfg.Host, "[") && strings.HasSuffix(cfg.Host, "]") {
		cfg.Host = cfg.Host[1 : len(cfg.Host)-1]
		if !strings.Contains(cfg.Host, ":") {
			return errors.New("请输入有效的 SSH 主机地址")
		}
	}
	if strings.Contains(cfg.Host, ":") {
		if _, err := netip.ParseAddr(cfg.Host); err != nil {
			return errors.New("请将 SSH 主机和端口分开填写")
		}
	}
	if cfg.Port < 0 || cfg.Port > 65535 {
		return errors.New("SSH 端口必须在 1 到 65535 之间")
	}
	if cfg.Username == "" || strings.IndexFunc(cfg.Username, unicode.IsControl) >= 0 {
		return errors.New("请输入有效的 SSH 用户名")
	}
	switch cfg.AuthType {
	case "", "password":
		cfg.AuthType = "password"
		cfg.PrivateKey = ""
		cfg.Passphrase = ""
	case "privateKey":
		cfg.Password = ""
	default:
		return errors.New("请选择密码或私钥认证")
	}
	return nil
}

func (s *Server) handleOpenTerminal(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ConnectionID string        `json:"connectionId"`
		SSHHostID    string        `json:"sshHostId"`
		SSH          *db.SSHConfig `json:"ssh"`
		Local        bool          `json:"local"`
		Shell        string        `json:"shell"`
		Encoding     string        `json:"encoding"`
		terminalDimensions
	}
	if !decodeJSONBody(w, r, maxTerminalOpenBody, &req) {
		return
	}
	if req.Local {
		writeError(w, http.StatusForbidden, "local_terminal_disabled", "Web 版默认禁用本机终端，请使用 SSH 远程连接")
		return
	}
	sourceCount := 0
	for _, present := range []bool{req.ConnectionID != "", req.SSHHostID != "", req.SSH != nil} {
		if present {
			sourceCount++
		}
	}
	if sourceCount != 1 {
		writeError(w, http.StatusBadRequest, "invalid_terminal_source", "请选择一个已保存的 SSH 来源或填写 SSH 服务器信息")
		return
	}
	cfg := req.SSH
	switch {
	case cfg != nil:
		if err := normalizeDirectTerminalSSH(cfg); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_ssh_config", err.Error())
			return
		}
	case req.SSHHostID != "":
		if s.sshHosts == nil {
			writeError(w, http.StatusServiceUnavailable, "ssh_hosts_unavailable", "SSH 主机存储不可用")
			return
		}
		host, err := s.sshHosts.Get(req.SSHHostID)
		if errors.Is(err, store.ErrSSHHostNotFound) {
			writeError(w, http.StatusNotFound, "ssh_host_not_found", "找不到所选 SSH 主机")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "ssh_host_read_failed", "无法读取已保存的 SSH 主机")
			return
		}
		cfg = &host
	default:
		cfg = s.savedConnectionSSH(w, req.ConnectionID)
		if cfg == nil {
			return
		}
	}
	sshCfg := *cfg

	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		writeError(w, http.StatusInternalServerError, "terminal_failed", "无法分配终端会话")
		return
	}
	id := hex.EncodeToString(token[:])
	limit := s.cfg.MaxTerminalSessions
	if limit <= 0 {
		limit = config.DefaultMaxTerminalSessions
	}
	if !s.terminals.reserve(id, limit) {
		writeError(w, http.StatusTooManyRequests, "terminal_limit", fmt.Sprintf("终端会话已达上限（%d 个），请先断开其他终端", limit))
		return
	}
	success := false
	defer func() {
		if !success {
			s.terminals.close(id, false)
		}
	}()
	terminal, err := ssh.OpenTerminalWithEncoding(r.Context(), ssh.Spec{
		Host:                  sshCfg.Host,
		Port:                  sshCfg.Port,
		Username:              sshCfg.Username,
		AuthType:              sshCfg.AuthType,
		Password:              sshCfg.Password,
		PrivateKey:            sshCfg.PrivateKey,
		Passphrase:            sshCfg.Passphrase,
		HostKeyFingerprint:    sshCfg.HostKeyFingerprint,
		InsecureIgnoreHostKey: sshCfg.InsecureIgnoreHostKey,
	}, req.Rows, req.Cols, req.Encoding)
	if err != nil {
		writeError(w, http.StatusBadRequest, "terminal_connect_failed", "无法打开 SSH 终端："+err.Error())
		return
	}
	if r.Context().Err() != nil {
		terminal.Close()
		return
	}
	if !s.terminals.start(id, terminal) {
		terminal.Close()
		writeTerminalClosed(w)
		return
	}
	success = true
	writeJSON(w, http.StatusCreated, map[string]string{"sessionId": id})
}

func (s *Server) handleTerminalOutput(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "终端输出需要 GET 请求")
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		writeError(w, http.StatusInternalServerError, "terminal_stream_failed", "无法打开终端输出流")
		return
	}
	id := r.PathValue("id")
	session, alreadyAttached := s.terminals.attach(id)
	if alreadyAttached {
		writeError(w, http.StatusConflict, "terminal_already_attached", "终端已连接到另一个输出流")
		return
	}
	if session == nil {
		writeTerminalClosed(w)
		return
	}
	terminal := session.terminal
	defer s.terminals.close(id, false)
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-r.Context().Done():
			terminal.Close()
		case <-done:
		}
	}()

	w.Header().Set("Content-Type", "application/octet-stream")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()
	buf := make([]byte, terminalOutputChunk)
	for {
		n, readErr := terminal.Output.Read(buf)
		if n > 0 {
			if _, err := w.Write(buf[:n]); err != nil {
				return
			}
			flusher.Flush()
		}
		if readErr != nil {
			return
		}
	}
}

func (s *Server) handleTerminalInput(w http.ResponseWriter, r *http.Request) {
	terminal := s.terminals.active(r.PathValue("id"))
	if terminal == nil {
		writeTerminalClosed(w)
		return
	}
	defer r.Body.Close()
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, ssh.MaxTerminalInput))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeError(w, http.StatusRequestEntityTooLarge, "terminal_input_too_large", "终端输入过长")
			return
		}
		writeError(w, http.StatusBadRequest, "invalid_terminal_input", "无法读取终端输入")
		return
	}
	switch r.Header.Get("X-Zidong-Terminal-Input") {
	case "", "text":
		writeTerminalCommand(w, terminal.Send(data))
	case "binary":
		writeTerminalCommand(w, terminal.SendRaw(data))
	default:
		writeError(w, http.StatusBadRequest, "invalid_terminal_input", "无法识别终端输入类型")
	}
}

func (s *Server) handleTerminalResize(w http.ResponseWriter, r *http.Request) {
	terminal := s.terminals.active(r.PathValue("id"))
	if terminal == nil {
		writeTerminalClosed(w)
		return
	}
	var req terminalDimensions
	if !decodeJSONBody(w, r, 512, &req) {
		return
	}
	writeTerminalCommand(w, terminal.Resize(req.Rows, req.Cols))
}

func (s *Server) handleCloseTerminal(w http.ResponseWriter, r *http.Request) {
	s.terminals.close(r.PathValue("id"), false)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleSystemReset(w http.ResponseWriter, r *http.Request) {
	var req struct {
		ClearConnections bool `json:"clearConnections"`
		ClearSQLiteFiles bool `json:"clearSqliteFiles"`
		Confirmed        bool `json:"confirmed"`
	}
	if !decodeJSONBody(w, r, 4096, &req) {
		return
	}
	if !req.Confirmed {
		writeError(w, http.StatusBadRequest, "confirmation_required", "请先勾选确认清理操作")
		return
	}
	if !req.ClearConnections && !req.ClearSQLiteFiles {
		writeError(w, http.StatusBadRequest, "bad_request", "请至少选择一项要清理的数据")
		return
	}

	s.terminals.closeAll(false)
	if s.pools != nil {
		s.pools.CloseAll()
	}

	var clearedConns int
	if req.ClearConnections && s.store != nil {
		n, err := s.store.ClearAll()
		if err != nil {
			writeError(w, http.StatusInternalServerError, "reset_failed", "清空连接配置失败: "+err.Error())
			return
		}
		clearedConns = n
	}

	var clearedSSHHosts int
	if req.ClearConnections && s.sshHosts != nil {
		n, err := s.sshHosts.ClearAll()
		if err != nil {
			writeError(w, http.StatusInternalServerError, "reset_failed", "清空 SSH 主机配置失败: "+err.Error())
			return
		}
		clearedSSHHosts = n
	}

	var clearedFiles int
	if req.ClearSQLiteFiles && s.cfg.SQLiteDir != "" {
		entries, err := os.ReadDir(s.cfg.SQLiteDir)
		if err == nil {
			for _, entry := range entries {
				if entry.IsDir() {
					continue
				}
				name := entry.Name()
				ext := strings.ToLower(filepath.Ext(name))
				if ext == ".db" || ext == ".sqlite" || ext == ".sqlite3" ||
					strings.HasSuffix(strings.ToLower(name), "-wal") ||
					strings.HasSuffix(strings.ToLower(name), "-shm") {
					if os.Remove(filepath.Join(s.cfg.SQLiteDir, name)) == nil {
						clearedFiles++
					}
				}
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"clearedConnections": clearedConns,
		"clearedSshHosts":    clearedSSHHosts,
		"clearedSqliteFiles": clearedFiles,
	})
}

func writeTerminalClosed(w http.ResponseWriter) {
	writeError(w, http.StatusNotFound, "terminal_closed", "终端会话已断开")
}

func writeTerminalCommand(w http.ResponseWriter, err error) {
	switch {
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.Is(err, ssh.ErrTerminalClosed):
		writeTerminalClosed(w)
	case errors.Is(err, ssh.ErrTerminalBusy):
		writeError(w, http.StatusTooManyRequests, "terminal_busy", "终端输入缓冲已满")
	case errors.Is(err, ssh.ErrTerminalInputEncoding):
		writeError(w, http.StatusBadRequest, "terminal_input_encoding", err.Error())
	default:
		writeError(w, http.StatusBadRequest, "invalid_terminal_command", err.Error())
	}
}
