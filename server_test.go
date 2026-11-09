package main

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRememberFolderAcrossRestartsAndExport(t *testing.T) {
	dest := t.TempDir()
	cfgFile := filepath.Join(t.TempDir(), "settings.json")
	s := &service{token: strings.Repeat("a", 32), origin: "http://127.0.0.1:12345", configFile: cfgFile, lastPing: time.Now()}
	request := func(srv *service, method, path string, body []byte) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, bytes.NewReader(body))
		if method == "POST" {
			req.Header.Set("Origin", srv.origin)
			req.Header.Set("X-TSprite-Request", "1")
		}
		w := httptest.NewRecorder()
		srv.handle(w, req)
		return w
	}
	s.chooseDirectory = func() string { return dest }
	resp := request(s, "POST", "/session/"+s.token+"/folder", nil)
	if resp.Code != 200 {
		t.Fatalf("pick folder: %d: %s", resp.Code, resp.Body)
	}
	if got := loadSettings(cfgFile).OutputFolder; got != dest {
		t.Fatalf("folder not persisted: %q", got)
	}
	restarted := &service{token: strings.Repeat("b", 32), origin: s.origin, configFile: cfgFile, folder: loadSettings(cfgFile).OutputFolder, lastPing: time.Now()}
	resp = request(restarted, "GET", "/session/"+restarted.token+"/folder", nil)
	if resp.Code != 200 {
		t.Fatalf("restored folder: %d", resp.Code)
	}
	var folder map[string]any
	if err := json.Unmarshal(resp.Body.Bytes(), &folder); err != nil {
		t.Fatal(err)
	}
	if folder["path"] != dest || folder["available"] != true {
		t.Fatalf("invalid restored path: %v", folder)
	}
	for i := 0; i < 2; i++ {
		resp = request(restarted, "POST", "/session/"+restarted.token+"/save?name=image.png", []byte("PNG-TEST"))
		if resp.Code != 200 {
			t.Fatalf("save %d: %d %s", i, resp.Code, resp.Body)
		}
	}
	for _, name := range []string{"image.png", "image (1).png"} {
		if _, err := os.Stat(filepath.Join(dest, name)); err != nil {
			t.Fatalf("missing %s: %v", name, err)
		}
	}
	for _, name := range []string{"../bad.png", "C:%5Cbad.png", "folder%2Fbad.png", "CON.png"} {
		resp = request(restarted, "POST", "/session/"+restarted.token+"/save?name="+name, []byte("PNG-TEST"))
		if resp.Code == 200 {
			t.Fatalf("accepted forbidden filename %q", name)
		}
	}
}
func TestFolderRequestsRequireValidOrigin(t *testing.T) {
	s := &service{token: strings.Repeat("a", 32), origin: "http://127.0.0.1:12345"}
	req := httptest.NewRequest("POST", "/session/"+s.token+"/save?name=ok.png", bytes.NewReader([]byte("x")))
	req.Header.Set("Origin", "http://attacker.example")
	req.Header.Set("X-TSprite-Request", "1")
	w := httptest.NewRecorder()
	s.handle(w, req)
	if w.Code != 403 {
		t.Fatalf("expected 403, got %d", w.Code)
	}
}
