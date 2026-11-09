package main

import (
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

//go:embed web/index.html
var website embed.FS

type settings struct {
	OutputFolder string `json:"outputFolder"`
}
type service struct {
	mu              sync.Mutex
	folder          string
	configFile      string
	token           string
	origin          string
	lastPing        time.Time
	chooseDirectory func() string
}

func userSettingsPath() (string, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "TSprite", "output-folder.json"), nil
}
func loadSettings(path string) settings {
	b, err := os.ReadFile(path)
	if err != nil {
		return settings{}
	}
	var cfg settings
	if json.Unmarshal(b, &cfg) != nil {
		return settings{}
	}
	return cfg
}
func saveSettings(path string, cfg settings) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), "settings-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if err = tmp.Chmod(0600); err != nil {
		tmp.Close()
		return err
	}
	if _, err = tmp.Write(b); err != nil {
		tmp.Close()
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
func respondJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func (s *service) handle(w http.ResponseWriter, r *http.Request) {
	path := "/session/" + s.token
	if r.URL.Path == path && r.Method == http.MethodGet {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		b, err := website.ReadFile("web/index.html")
		if err != nil {
			http.Error(w, "Missing interface", 500)
			return
		}
		_, _ = w.Write(b)
		return
	}
	if !strings.HasPrefix(r.URL.Path, path+"/") {
		http.NotFound(w, r)
		return
	}
	if r.Method == http.MethodPost && (r.Header.Get("X-TSprite-Request") != "1" || r.Header.Get("Origin") != s.origin) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	action := strings.TrimPrefix(r.URL.Path, path+"/")
	switch action {
	case "ping":
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", 405)
			return
		}
		s.mu.Lock()
		s.lastPing = time.Now()
		s.mu.Unlock()
		w.WriteHeader(204)
	case "folder":
		switch r.Method {
		case http.MethodGet:
			s.mu.Lock()
			folder := s.folder
			s.mu.Unlock()
			exists := true
			if folder != "" {
				info, err := os.Stat(folder)
				exists = err == nil && info.IsDir()
			}
			respondJSON(w, 200, map[string]any{"path": folder, "available": exists})
		case http.MethodPost:
			chooser := s.chooseDirectory
			if chooser == nil {
				chooser = pickFolder
			}
			selected := chooser()
			if selected == "" {
				respondJSON(w, 200, map[string]any{"cancelled": true})
				return
			}
			info, err := os.Stat(selected)
			if err != nil || !info.IsDir() {
				respondJSON(w, 422, map[string]any{"error": "Selected directory is not available."})
				return
			}
			s.mu.Lock()
			err = saveSettings(s.configFile, settings{OutputFolder: selected})
			if err == nil {
				s.folder = selected
			}
			s.mu.Unlock()
			if err != nil {
				respondJSON(w, 500, map[string]any{"error": "Could not remember the selected folder: " + err.Error()})
				return
			}
			respondJSON(w, 200, map[string]any{"path": selected, "available": true})
		default:
			http.Error(w, "Method not allowed", 405)
		}
	case "save":
		if r.Method != http.MethodPost {
			http.Error(w, "Method not allowed", 405)
			return
		}
		s.mu.Lock()
		folder := s.folder
		s.mu.Unlock()
		if folder == "" {
			respondJSON(w, 409, map[string]any{"error": "Choose an output folder first."})
			return
		}
		info, err := os.Stat(folder)
		if err != nil || !info.IsDir() {
			respondJSON(w, 409, map[string]any{"error": "The saved output folder is unavailable. Choose another folder."})
			return
		}
		filename := r.URL.Query().Get("name")
		if !validFileName(filename) {
			respondJSON(w, 400, map[string]any{"error": "Invalid output file name."})
			return
		}
		const maxFile = 256 << 20
		r.Body = http.MaxBytesReader(w, r.Body, maxFile)
		name, err := saveUnique(folder, filename, r.Body)
		if err != nil {
			respondJSON(w, 500, map[string]any{"error": "Saving failed: " + err.Error()})
			return
		}
		respondJSON(w, 200, map[string]any{"name": name})
	default:
		http.NotFound(w, r)
	}
}

var windowsReserved = regexp.MustCompile(`(?i)^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$`)

func validFileName(name string) bool {
	if name == "" || name == "." || name == ".." || len(name) > 240 || strings.HasSuffix(name, ".") || strings.HasSuffix(name, " ") {
		return false
	}
	if windowsReserved.MatchString(name) {
		return false
	}
	if filepath.Base(name) != name || strings.ContainsAny(name, `/\\:*?"<>|`) {
		return false
	}
	for _, c := range name {
		if c < 32 {
			return false
		}
	}
	return strings.HasSuffix(strings.ToLower(name), ".png") || strings.HasSuffix(strings.ToLower(name), ".zip")
}
func saveUnique(folder, filename string, body io.Reader) (string, error) {
	ext := filepath.Ext(filename)
	stem := strings.TrimSuffix(filename, ext)
	for i := 0; i < 10000; i++ {
		name := filename
		if i > 0 {
			name = fmt.Sprintf("%s (%d)%s", stem, i, ext)
		}
		file, err := os.OpenFile(filepath.Join(folder, name), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if errors.Is(err, os.ErrExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		_, copyErr := io.Copy(file, body)
		closeErr := file.Close()
		if copyErr == nil {
			copyErr = closeErr
		}
		if copyErr != nil {
			os.Remove(filepath.Join(folder, name))
			return "", copyErr
		}
		return name, nil
	}
	return "", errors.New("too many files with the same name")
}
