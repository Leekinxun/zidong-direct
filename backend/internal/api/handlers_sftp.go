package api

import (
	"archive/tar"
	"compress/gzip"
	"errors"
	"io"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/pkg/sftp"
)

type SFTPItem struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	IsDir   bool   `json:"isDir"`
	Size    int64  `json:"size"`
	Mode    string `json:"mode"`
	ModTime string `json:"modTime"`
}

type SFTPListResponse struct {
	CurrentPath string     `json:"currentPath"`
	ParentPath  string     `json:"parentPath"`
	Files       []SFTPItem `json:"files"`
}

func (s *Server) getSessionSFTP(w http.ResponseWriter, r *http.Request) (*sftp.Client, bool) {
	id := routeConnectionID(r)
	session := s.terminals.get(id)
	if session == nil {
		writeTerminalClosed(w)
		return nil, false
	}
	client, err := session.getSFTP()
	if err != nil {
		writeError(w, http.StatusBadRequest, "sftp_failed", "无法建立 SFTP 连接："+err.Error())
		return nil, false
	}
	return client, true
}

func (s *Server) handleSFTPList(w http.ResponseWriter, r *http.Request) {
	client, ok := s.getSessionSFTP(w, r)
	if !ok {
		return
	}
	requested := strings.TrimSpace(r.URL.Query().Get("path"))
	currentPath := requested
	if currentPath == "" {
		wd, err := client.Getwd()
		if err == nil && wd != "" {
			currentPath = wd
		} else {
			real, err := client.RealPath(".")
			if err == nil && real != "" {
				currentPath = real
			} else {
				currentPath = "/"
			}
		}
	} else {
		currentPath = path.Clean(currentPath)
		if !path.IsAbs(currentPath) {
			real, err := client.RealPath(currentPath)
			if err == nil && real != "" {
				currentPath = real
			}
		}
	}

	entries, err := client.ReadDir(currentPath)
	if err != nil {
		writeError(w, http.StatusBadRequest, "sftp_read_dir_failed", "无法读取远程目录："+err.Error())
		return
	}

	var items []SFTPItem
	for _, entry := range entries {
		name := entry.Name()
		if name == "." || name == ".." {
			continue
		}
		itemPath := path.Join(currentPath, name)
		items = append(items, SFTPItem{
			Name:    name,
			Path:    itemPath,
			IsDir:   entry.IsDir(),
			Size:    entry.Size(),
			Mode:    entry.Mode().String(),
			ModTime: entry.ModTime().Format(time.RFC3339),
		})
	}

	sort.Slice(items, func(i, j int) bool {
		if items[i].IsDir != items[j].IsDir {
			return items[i].IsDir
		}
		return strings.ToLower(items[i].Name) < strings.ToLower(items[j].Name)
	})

	parentPath := path.Dir(currentPath)
	if currentPath == "/" || currentPath == "." {
		parentPath = currentPath
	}

	writeJSON(w, http.StatusOK, SFTPListResponse{
		CurrentPath: currentPath,
		ParentPath:  parentPath,
		Files:       items,
	})
}

func sftpMkdirAll(client *sftp.Client, dir string) error {
	dir = path.Clean(dir)
	if dir == "." || dir == "/" || dir == "" {
		return nil
	}
	stat, err := client.Stat(dir)
	if err == nil && stat.IsDir() {
		return nil
	}
	parent := path.Dir(dir)
	if parent != dir && parent != "." && parent != "/" {
		_ = sftpMkdirAll(client, parent)
	}
	return client.Mkdir(dir)
}

func (s *Server) handleSFTPUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "需要 POST 请求")
		return
	}
	client, ok := s.getSessionSFTP(w, r)
	if !ok {
		return
	}

	mr, err := r.MultipartReader()
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid_multipart", "无法读取上传表单："+err.Error())
		return
	}

	var targetDir string
	var uploadedFiles []string

	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, "upload_read_error", "读取上传内容失败："+err.Error())
			return
		}
		formName := part.FormName()
		if formName == "path" {
			data, err := io.ReadAll(part)
			_ = part.Close()
			if err != nil {
				writeError(w, http.StatusBadRequest, "upload_error", "读取上传目标路径失败")
				return
			}
			targetDir = strings.TrimSpace(string(data))
			continue
		}

		if formName == "file" {
			filename := part.FileName()
			if filename == "" {
				filename = "upload.bin"
			}
			cleanRel := strings.TrimLeft(strings.ReplaceAll(filename, "\\", "/"), "/")
			cleanRel = path.Clean("/" + cleanRel)
			cleanRel = strings.TrimPrefix(cleanRel, "/")
			if cleanRel == "" || cleanRel == "." {
				cleanRel = "upload.bin"
			}
			if targetDir == "" {
				targetDir = "."
			}
			destPath := path.Join(targetDir, cleanRel)
			dirToCreate := path.Dir(destPath)
			if dirToCreate != "." && dirToCreate != "/" {
				_ = sftpMkdirAll(client, dirToCreate)
			}

			dst, err := client.Create(destPath)
			if err != nil {
				_ = part.Close()
				writeError(w, http.StatusBadRequest, "sftp_create_file_failed", "无法在服务器创建文件 "+cleanRel+"："+err.Error())
				return
			}

			_, copyErr := io.Copy(dst, part)
			closeErr := dst.Close()
			_ = part.Close()

			if copyErr != nil {
				writeError(w, http.StatusInternalServerError, "sftp_upload_failed", "文件写入失败："+copyErr.Error())
				return
			}
			if closeErr != nil {
				writeError(w, http.StatusInternalServerError, "sftp_upload_failed", "关闭远程文件失败："+closeErr.Error())
				return
			}

			uploadedFiles = append(uploadedFiles, destPath)
		} else {
			_ = part.Close()
		}
	}

	if len(uploadedFiles) == 0 {
		writeError(w, http.StatusBadRequest, "no_file_uploaded", "未提供上传文件")
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"files": uploadedFiles,
	})
}

func (s *Server) handleSFTPDownload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "需要 GET 请求")
		return
	}
	client, ok := s.getSessionSFTP(w, r)
	if !ok {
		return
	}
	remotePath := strings.TrimSpace(r.URL.Query().Get("path"))
	if remotePath == "" {
		writeError(w, http.StatusBadRequest, "missing_path", "缺少 path 参数")
		return
	}

	stat, err := client.Stat(remotePath)
	if err != nil {
		writeError(w, http.StatusNotFound, "sftp_file_not_found", "目标不存在："+err.Error())
		return
	}

	if stat.IsDir() {
		folderName := path.Base(remotePath)
		if folderName == "" || folderName == "/" || folderName == "." {
			folderName = "archive"
		}
		tarName := folderName + ".tar.gz"
		escapedFilename := url.PathEscape(tarName)

		w.Header().Set("Content-Type", "application/gzip")
		w.Header().Set("Content-Disposition", "attachment; filename=\""+tarName+"\"; filename*=UTF-8''"+escapedFilename)

		gw := gzip.NewWriter(w)
		defer gw.Close()
		tw := tar.NewWriter(gw)
		defer tw.Close()

		var walkDir func(current string, relPrefix string) error
		walkDir = func(current string, relPrefix string) error {
			entries, err := client.ReadDir(current)
			if err != nil {
				return err
			}
			for _, entry := range entries {
				name := entry.Name()
				if name == "." || name == ".." {
					continue
				}
				subPath := path.Join(current, name)
				relPath := path.Join(relPrefix, name)
				hdr, err := tar.FileInfoHeader(entry, "")
				if err != nil {
					continue
				}
				hdr.Name = relPath
				if entry.IsDir() {
					hdr.Name += "/"
				}
				if err := tw.WriteHeader(hdr); err != nil {
					return err
				}
				if entry.IsDir() {
					_ = walkDir(subPath, relPath)
				} else {
					f, err := client.Open(subPath)
					if err == nil {
						_, _ = io.Copy(tw, f)
						_ = f.Close()
					}
				}
			}
			return nil
		}

		_ = walkDir(remotePath, folderName)
		return
	}

	file, err := client.Open(remotePath)
	if err != nil {
		writeError(w, http.StatusBadRequest, "sftp_open_failed", "无法打开远程文件："+err.Error())
		return
	}
	defer file.Close()

	filename := path.Base(remotePath)
	escapedFilename := url.PathEscape(filename)

	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", "attachment; filename=\""+filename+"\"; filename*=UTF-8''"+escapedFilename)
	w.Header().Set("Content-Length", strconv.FormatInt(stat.Size(), 10))

	_, _ = io.Copy(w, file)
}

func (s *Server) handleSFTPMkdir(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "需要 POST 请求")
		return
	}
	client, ok := s.getSessionSFTP(w, r)
	if !ok {
		return
	}
	var req struct {
		Path string `json:"path"`
	}
	if !decodeJSONBody(w, r, 1024, &req) {
		return
	}
	dirPath := strings.TrimSpace(req.Path)
	if dirPath == "" {
		writeError(w, http.StatusBadRequest, "missing_path", "缺少 path 参数")
		return
	}
	if err := client.Mkdir(dirPath); err != nil {
		writeError(w, http.StatusBadRequest, "sftp_mkdir_failed", "创建目录失败："+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": dirPath})
}

func (s *Server) handleSFTPDelete(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "需要 POST 请求")
		return
	}
	client, ok := s.getSessionSFTP(w, r)
	if !ok {
		return
	}
	var req struct {
		Path string `json:"path"`
	}
	if !decodeJSONBody(w, r, 1024, &req) {
		return
	}
	targetPath := strings.TrimSpace(req.Path)
	if targetPath == "" {
		writeError(w, http.StatusBadRequest, "missing_path", "缺少 path 参数")
		return
	}
	stat, err := client.Stat(targetPath)
	if err != nil {
		writeError(w, http.StatusNotFound, "sftp_not_found", "目标不存在："+err.Error())
		return
	}
	if stat.IsDir() {
		err = client.RemoveDirectory(targetPath)
	} else {
		err = client.Remove(targetPath)
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, "sftp_delete_failed", "删除失败："+err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "path": targetPath})
}
