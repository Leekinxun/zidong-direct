package api

import (
	"encoding/base64"
	"errors"
	"net"
	"net/http"
	"strconv"
	"strings"

	gossh "golang.org/x/crypto/ssh"

	"web-db-client/internal/db"
	"web-db-client/internal/store"
)

func (s *Server) addSSHHostRoutes(routes *apiRoutes) {
	if !s.cfg.DesktopMode {
		return
	}
	routes.add("GET /api/ssh/hosts", s.handleListSSHHosts)
	routes.add("POST /api/ssh/hosts", s.handleCreateSSHHost)
	routes.add("GET /api/ssh/hosts/{id}", s.handleGetSSHHost)
	routes.add("PUT /api/ssh/hosts/{id}", s.handleUpdateSSHHost)
	routes.add("DELETE /api/ssh/hosts/{id}", s.handleDeleteSSHHost)
}

func (s *Server) handleListSSHHosts(w http.ResponseWriter, _ *http.Request) {
	if s.sshHosts == nil {
		writeError(w, http.StatusServiceUnavailable, "ssh_hosts_unavailable", "SSH 主机存储不可用")
		return
	}
	writeJSON(w, http.StatusOK, map[string][]store.SSHHostView{"hosts": s.sshHosts.List()})
}

func (s *Server) handleCreateSSHHost(w http.ResponseWriter, r *http.Request) {
	if s.sshHosts == nil {
		writeError(w, http.StatusServiceUnavailable, "ssh_hosts_unavailable", "SSH 主机存储不可用")
		return
	}
	var req struct {
		Name         string        `json:"name"`
		ConnectionID string        `json:"connectionId"`
		SSH          *db.SSHConfig `json:"ssh"`
	}
	if !decodeJSONBody(w, r, maxTerminalOpenBody, &req) {
		return
	}
	if (req.ConnectionID != "") == (req.SSH != nil) {
		writeError(w, http.StatusBadRequest, "invalid_ssh_host_source", "请填写 SSH 主机设置或选择一个已保存的数据库 SSH 设置")
		return
	}

	cfg := req.SSH
	if cfg == nil {
		cfg = s.savedConnectionSSH(w, req.ConnectionID)
		if cfg == nil {
			return
		}
		if cfg.AuthType == "" {
			cfg.AuthType = "password"
		}
	}
	if err := validateSSHHost(cfg, false); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_ssh_config", err.Error())
		return
	}

	name := strings.TrimSpace(req.Name)
	if len(name) > 512 {
		writeError(w, http.StatusBadRequest, "invalid_ssh_host_name", "SSH 主机名称过长")
		return
	}
	if name == "" {
		name = cfg.Username + "@" + net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port))
	}
	view, err := s.sshHosts.Create(name, *cfg)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "ssh_host_save_failed", "无法保存 SSH 主机")
		return
	}
	writeJSON(w, http.StatusCreated, map[string]store.SSHHostView{"host": view})
}

func (s *Server) handleGetSSHHost(w http.ResponseWriter, r *http.Request) {
	if s.sshHosts == nil {
		writeError(w, http.StatusServiceUnavailable, "ssh_hosts_unavailable", "SSH 主机存储不可用")
		return
	}
	id := routeConnectionID(r)
	cfg, err := s.sshHosts.Get(id)
	if err != nil {
		writeError(w, http.StatusNotFound, "ssh_host_not_found", "找不到 SSH 主机")
		return
	}
	var view store.SSHHostView
	for _, v := range s.sshHosts.List() {
		if v.ID == id {
			view = v
			break
		}
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"host": view,
		"ssh":  cfg,
	})
}

func (s *Server) handleUpdateSSHHost(w http.ResponseWriter, r *http.Request) {
	if s.sshHosts == nil {
		writeError(w, http.StatusServiceUnavailable, "ssh_hosts_unavailable", "SSH 主机存储不可用")
		return
	}
	id := routeConnectionID(r)
	if id == "" {
		writeError(w, http.StatusBadRequest, "invalid_id", "缺少主机 ID")
		return
	}

	var req struct {
		Name string        `json:"name"`
		SSH  *db.SSHConfig `json:"ssh"`
	}
	if !decodeJSONBody(w, r, maxTerminalOpenBody, &req) {
		return
	}
	if req.SSH == nil {
		writeError(w, http.StatusBadRequest, "invalid_ssh_config", "缺少 SSH 主机配置")
		return
	}

	cfg := req.SSH
	if cfg.AuthType == "" {
		cfg.AuthType = "password"
	}
	if err := validateSSHHost(cfg, true); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_ssh_config", err.Error())
		return
	}

	name := strings.TrimSpace(req.Name)
	if len(name) > 512 {
		writeError(w, http.StatusBadRequest, "invalid_ssh_host_name", "SSH 主机名称过长")
		return
	}
	if name == "" {
		name = cfg.Username + "@" + net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port))
	}

	view, err := s.sshHosts.Update(id, name, *cfg)
	if err != nil {
		if errors.Is(err, store.ErrSSHHostNotFound) {
			writeError(w, http.StatusNotFound, "ssh_host_not_found", "找不到要编辑的 SSH 主机")
			return
		}
		writeError(w, http.StatusInternalServerError, "ssh_host_update_failed", "无法更新 SSH 主机: "+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]store.SSHHostView{"host": view})
}

func (s *Server) handleDeleteSSHHost(w http.ResponseWriter, r *http.Request) {
	if s.sshHosts == nil {
		writeError(w, http.StatusServiceUnavailable, "ssh_hosts_unavailable", "SSH 主机存储不可用")
		return
	}
	if err := s.sshHosts.Delete(routeConnectionID(r)); err != nil {
		writeError(w, http.StatusInternalServerError, "ssh_host_delete_failed", "无法删除 SSH 主机")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) savedConnectionSSH(w http.ResponseWriter, id string) *db.SSHConfig {
	if s.store == nil {
		writeError(w, http.StatusNotFound, "connection_not_found", "找不到所选连接")
		return nil
	}
	conn, err := s.store.Get(id)
	if err != nil {
		writeError(w, http.StatusNotFound, "connection_not_found", "找不到所选连接")
		return nil
	}
	if !conn.SSH.Enabled {
		writeError(w, http.StatusBadRequest, "ssh_required", "请在所选连接中启用 SSH 并保存设置")
		return nil
	}
	return &conn.SSH
}

func validateSSHHost(cfg *db.SSHConfig, allowEmptyCredential bool) error {
	if err := normalizeDirectTerminalSSH(cfg); err != nil {
		return err
	}
	if cfg.Port == 0 {
		cfg.Port = 22
	}
	cfg.HostKeyFingerprint = strings.TrimSpace(cfg.HostKeyFingerprint)
	if cfg.HostKeyFingerprint == "" {
		if !cfg.InsecureIgnoreHostKey {
			return errors.New("请填写服务器的 SHA256 指纹，或选择跳过主机验证")
		}
	} else {
		encoded, ok := strings.CutPrefix(cfg.HostKeyFingerprint, "SHA256:")
		decoded, err := base64.RawStdEncoding.Strict().DecodeString(encoded)
		if !ok || err != nil || len(decoded) != 32 {
			return errors.New("请输入有效的 SSH 主机 SHA256 指纹")
		}
	}
	if cfg.AuthType == "password" {
		if cfg.Password == "" && !allowEmptyCredential {
			return errors.New("请输入 SSH 密码")
		}
		return nil
	}

	if strings.TrimSpace(cfg.PrivateKey) == "" {
		if !allowEmptyCredential {
			return errors.New("请输入 SSH 私钥")
		}
		return nil
	}
	var err error
	if cfg.Passphrase == "" {
		_, err = gossh.ParsePrivateKey([]byte(cfg.PrivateKey))
	} else {
		_, err = gossh.ParsePrivateKeyWithPassphrase([]byte(cfg.PrivateKey), []byte(cfg.Passphrase))
	}
	if err != nil {
		return errors.New("无法读取 SSH 私钥，请检查私钥格式和口令")
	}
	return nil
}
