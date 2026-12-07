package api

import (
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var safeDockerIDRegex = regexp.MustCompile(`^[a-zA-Z0-9_\.\:\-]+$`)

func isSafeDockerIdentifier(s string) bool {
	return len(s) > 0 && len(s) <= 256 && safeDockerIDRegex.MatchString(s)
}

type DockerStatusResponse struct {
	Installed         bool   `json:"installed"`
	Running           bool   `json:"running"`
	ServerVersion     string `json:"serverVersion,omitempty"`
	OperatingSystem   string `json:"operatingSystem,omitempty"`
	Architecture      string `json:"architecture,omitempty"`
	NCPU              int    `json:"ncpu,omitempty"`
	MemTotal          int64  `json:"memTotal,omitempty"`
	Containers        int    `json:"containers"`
	ContainersRunning int    `json:"containersRunning"`
	ContainersPaused  int    `json:"containersPaused"`
	ContainersStopped int    `json:"containersStopped"`
	Images            int    `json:"images"`
	Error             string `json:"error,omitempty"`
}

type rawDockerInfo struct {
	ServerVersion      string `json:"ServerVersion"`
	OperatingSystem    string `json:"OperatingSystem"`
	Architecture       string `json:"Architecture"`
	NCPU               int    `json:"NCPU"`
	MemTotal           int64  `json:"MemTotal"`
	Containers         int    `json:"Containers"`
	ContainersRunning  int    `json:"ContainersRunning"`
	ContainersPaused   int    `json:"ContainersPaused"`
	ContainersStopped  int    `json:"ContainersStopped"`
	Images             int    `json:"Images"`
	ServerVersionLower string `json:"server_version"`
	ContainersLower    int    `json:"containers"`
	ImagesLower        int    `json:"images"`
}

type DockerContainer struct {
	ID         string `json:"id"`
	ShortID    string `json:"shortId"`
	Names      string `json:"names"`
	Image      string `json:"image"`
	Command    string `json:"command"`
	CreatedAt  string `json:"createdAt"`
	RunningFor string `json:"runningFor"`
	Status     string `json:"status"`
	State      string `json:"state"`
	Ports      string `json:"ports"`
	Size       string `json:"size"`
}

type rawContainerJSON struct {
	ID         string `json:"ID"`
	Names      string `json:"Names"`
	Image      string `json:"Image"`
	Command    string `json:"Command"`
	CreatedAt  string `json:"CreatedAt"`
	RunningFor string `json:"RunningFor"`
	Status     string `json:"Status"`
	State      string `json:"State"`
	Ports      string `json:"Ports"`
	Size       string `json:"Size"`
}

type DockerImage struct {
	ID           string `json:"id"`
	ShortID      string `json:"shortId"`
	Repository   string `json:"repository"`
	Tag          string `json:"tag"`
	CreatedSince string `json:"createdSince"`
	CreatedAt    string `json:"createdAt"`
	Size         string `json:"size"`
}

type rawImageJSON struct {
	ID           string `json:"ID"`
	Repository   string `json:"Repository"`
	Tag          string `json:"Tag"`
	CreatedSince string `json:"CreatedSince"`
	CreatedAt    string `json:"CreatedAt"`
	Size         string `json:"Size"`
}

type DockerContainerActionRequest struct {
	ContainerID string `json:"containerId"`
	Action      string `json:"action"`
}

type DockerImageRemoveRequest struct {
	ImageID string `json:"imageId"`
}

type DockerPruneRequest struct {
	Type string `json:"type"`
}

func (s *Server) getSessionDocker(w http.ResponseWriter, r *http.Request) (*terminalSession, bool) {
	id := routeConnectionID(r)
	session := s.terminals.get(id)
	if session == nil {
		writeTerminalClosed(w)
		return nil, false
	}
	if session.terminal == nil {
		writeError(w, http.StatusBadRequest, "terminal_closed", "终端会话已关闭")
		return nil, false
	}
	if session.terminal.SSHClient() == nil {
		writeError(w, http.StatusBadRequest, "not_ssh_session", "本地终端不支持远程 Docker 管理")
		return nil, false
	}
	return session, true
}

func (s *Server) handleDockerStatus(w http.ResponseWriter, r *http.Request) {
	session, ok := s.getSessionDocker(w, r)
	if !ok {
		return
	}

	// 1. Try docker info JSON
	out, err := session.runSSHCommand("docker info --format '{{json .}}'", 15*time.Second)
	if err == nil {
		var raw rawDockerInfo
		if jsonErr := json.Unmarshal([]byte(out), &raw); jsonErr == nil {
			if raw.ServerVersion == "" && raw.ServerVersionLower != "" {
				raw.ServerVersion = raw.ServerVersionLower
			}
			if raw.Containers == 0 && raw.ContainersLower > 0 {
				raw.Containers = raw.ContainersLower
			}
			if raw.Images == 0 && raw.ImagesLower > 0 {
				raw.Images = raw.ImagesLower
			}
			writeJSON(w, http.StatusOK, DockerStatusResponse{
				Installed:         true,
				Running:           true,
				ServerVersion:     raw.ServerVersion,
				OperatingSystem:   raw.OperatingSystem,
				Architecture:      raw.Architecture,
				NCPU:              raw.NCPU,
				MemTotal:          raw.MemTotal,
				Containers:        raw.Containers,
				ContainersRunning: raw.ContainersRunning,
				ContainersPaused:  raw.ContainersPaused,
				ContainersStopped: raw.ContainersStopped,
				Images:            raw.Images,
			})
			return
		}
	}

	// 2. If docker info failed, verify if docker CLI is present
	verOut, verErr := session.runSSHCommand("docker --version", 10*time.Second)
	if verErr != nil {
		writeJSON(w, http.StatusOK, DockerStatusResponse{
			Installed: false,
			Running:   false,
			Error:     "未在远程服务器检测到 Docker，请确认是否已安装 Docker 命令行工具。",
		})
		return
	}

	errMsg := strings.TrimSpace(out)
	if errMsg == "" {
		errMsg = "无法连接 Docker 守护进程，请确认 Docker 服务已启动 (如 systemctl start docker) 且当前用户具备访问权限 (如 usermod -aG docker $USER)。"
	}
	writeJSON(w, http.StatusOK, DockerStatusResponse{
		Installed:     true,
		Running:       false,
		ServerVersion: strings.TrimSpace(verOut),
		Error:         errMsg,
	})
}

func (s *Server) handleDockerContainers(w http.ResponseWriter, r *http.Request) {
	session, ok := s.getSessionDocker(w, r)
	if !ok {
		return
	}

	out, err := session.runSSHCommand("docker ps -a --no-trunc --format '{{json .}}'", 20*time.Second)
	if err != nil {
		writeError(w, http.StatusBadRequest, "docker_containers_failed", "获取容器列表失败: "+err.Error())
		return
	}

	lines := strings.Split(out, "\n")
	containers := make([]DockerContainer, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var raw rawContainerJSON
		if err := json.Unmarshal([]byte(line), &raw); err != nil {
			continue
		}
		shortID := raw.ID
		if len(shortID) > 12 {
			shortID = shortID[:12]
		}
		containers = append(containers, DockerContainer{
			ID:         raw.ID,
			ShortID:    shortID,
			Names:      strings.TrimPrefix(raw.Names, "/"),
			Image:      raw.Image,
			Command:    raw.Command,
			CreatedAt:  raw.CreatedAt,
			RunningFor: raw.RunningFor,
			Status:     raw.Status,
			State:      strings.ToLower(raw.State),
			Ports:      raw.Ports,
			Size:       raw.Size,
		})
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"containers": containers,
	})
}

func (s *Server) handleDockerContainerAction(w http.ResponseWriter, r *http.Request) {
	session, ok := s.getSessionDocker(w, r)
	if !ok {
		return
	}

	var req DockerContainerActionRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "请求体格式错误")
		return
	}

	req.ContainerID = strings.TrimSpace(req.ContainerID)
	req.Action = strings.ToLower(strings.TrimSpace(req.Action))

	if !isSafeDockerIdentifier(req.ContainerID) {
		writeError(w, http.StatusBadRequest, "invalid_container_id", "非法的容器标识符")
		return
	}

	var cmd string
	switch req.Action {
	case "start":
		cmd = "docker start " + req.ContainerID
	case "stop":
		cmd = "docker stop " + req.ContainerID
	case "restart":
		cmd = "docker restart " + req.ContainerID
	case "pause":
		cmd = "docker pause " + req.ContainerID
	case "unpause":
		cmd = "docker unpause " + req.ContainerID
	case "remove":
		cmd = "docker rm -f " + req.ContainerID
	default:
		writeError(w, http.StatusBadRequest, "invalid_action", "不支持的容器操作: "+req.Action)
		return
	}

	out, err := session.runSSHCommand(cmd, 45*time.Second)
	if err != nil {
		writeError(w, http.StatusBadRequest, "docker_action_failed", fmt.Sprintf("执行容器操作 %s 失败: %v", req.Action, err))
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"success": true,
		"message": "容器操作已完成",
		"output":  strings.TrimSpace(out),
	})
}

func (s *Server) handleDockerContainerLogs(w http.ResponseWriter, r *http.Request) {
	session, ok := s.getSessionDocker(w, r)
	if !ok {
		return
	}

	cid := strings.TrimSpace(r.URL.Query().Get("id"))
	if !isSafeDockerIdentifier(cid) {
		writeError(w, http.StatusBadRequest, "invalid_container_id", "非法的容器标识符")
		return
	}

	tailStr := strings.TrimSpace(r.URL.Query().Get("tail"))
	tail := 300
	if n, err := strconv.Atoi(tailStr); err == nil && n > 0 && n <= 3000 {
		tail = n
	}

	cmd := fmt.Sprintf("docker logs --tail %d --timestamps %s", tail, cid)
	out, err := session.runSSHCommand(cmd, 30*time.Second)
	if err != nil {
		writeError(w, http.StatusBadRequest, "docker_logs_failed", "获取容器日志失败: "+err.Error())
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"containerId": cid,
		"logs":        out,
	})
}

func (s *Server) handleDockerImages(w http.ResponseWriter, r *http.Request) {
	session, ok := s.getSessionDocker(w, r)
	if !ok {
		return
	}

	out, err := session.runSSHCommand("docker images --no-trunc --format '{{json .}}'", 20*time.Second)
	if err != nil {
		writeError(w, http.StatusBadRequest, "docker_images_failed", "获取镜像列表失败: "+err.Error())
		return
	}

	lines := strings.Split(out, "\n")
	images := make([]DockerImage, 0, len(lines))
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var raw rawImageJSON
		if err := json.Unmarshal([]byte(line), &raw); err != nil {
			continue
		}
		shortID := raw.ID
		if strings.HasPrefix(shortID, "sha256:") && len(shortID) >= 19 {
			shortID = shortID[7:19]
		} else if len(shortID) > 12 {
			shortID = shortID[:12]
		}
		images = append(images, DockerImage{
			ID:           raw.ID,
			ShortID:      shortID,
			Repository:   raw.Repository,
			Tag:          raw.Tag,
			CreatedSince: raw.CreatedSince,
			CreatedAt:    raw.CreatedAt,
			Size:         raw.Size,
		})
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"images": images,
	})
}

func (s *Server) handleDockerImageRemove(w http.ResponseWriter, r *http.Request) {
	session, ok := s.getSessionDocker(w, r)
	if !ok {
		return
	}

	var imageID string
	if r.Method == http.MethodDelete {
		imageID = strings.TrimSpace(r.URL.Query().Get("id"))
	} else {
		var req DockerImageRemoveRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err == nil {
			imageID = strings.TrimSpace(req.ImageID)
		}
	}

	if !isSafeDockerIdentifier(imageID) {
		writeError(w, http.StatusBadRequest, "invalid_image_id", "非法的镜像标识符")
		return
	}

	cmd := "docker rmi -f " + imageID
	out, err := session.runSSHCommand(cmd, 30*time.Second)
	if err != nil {
		writeError(w, http.StatusBadRequest, "docker_image_remove_failed", "删除镜像失败: "+err.Error())
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"success": true,
		"message": "镜像已成功删除",
		"output":  strings.TrimSpace(out),
	})
}

func (s *Server) handleDockerPrune(w http.ResponseWriter, r *http.Request) {
	session, ok := s.getSessionDocker(w, r)
	if !ok {
		return
	}

	var req DockerPruneRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_body", "请求体格式错误")
		return
	}

	var cmd string
	switch req.Type {
	case "containers":
		cmd = "docker container prune -f"
	case "images":
		cmd = "docker image prune -f"
	default:
		writeError(w, http.StatusBadRequest, "invalid_type", "清理类型必须为 containers 或 images")
		return
	}

	out, err := session.runSSHCommand(cmd, 45*time.Second)
	if err != nil {
		writeError(w, http.StatusBadRequest, "docker_prune_failed", "清理失败: "+err.Error())
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"success": true,
		"message": "清理操作已完成",
		"output":  strings.TrimSpace(out),
	})
}
