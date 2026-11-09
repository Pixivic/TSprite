//go:build windows

package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

func browserBinary() (string, error) {
	choices := []string{"msedge.exe", "chrome.exe"}
	for _, n := range choices {
		if p, err := exec.LookPath(n); err == nil {
			return p, nil
		}
	}
	for _, base := range []string{os.Getenv("ProgramFiles(x86)"), os.Getenv("ProgramFiles"), os.Getenv("LocalAppData")} {
		for _, suffix := range []string{"Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"} {
			if base == "" {
				continue
			}
			p := filepath.Join(base, filepath.FromSlash(suffix))
			if _, err := os.Stat(p); err == nil {
				return p, nil
			}
		}
	}
	return "", errors.New("Microsoft Edge or Chrome was not found")
}
func main() {
	var nonce [16]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		log.Fatal(err)
	}
	configPath, err := userSettingsPath()
	if err != nil {
		log.Fatal(err)
	}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	defer listener.Close()
	port := listener.Addr().(*net.TCPAddr).Port
	service := &service{token: hex.EncodeToString(nonce[:]), configFile: configPath, lastPing: time.Now()}
	service.folder = loadSettings(configPath).OutputFolder
	service.origin = fmt.Sprintf("http://127.0.0.1:%d", port)
	url := service.origin + "/session/" + service.token
	server := &http.Server{Handler: http.HandlerFunc(service.handle), ReadHeaderTimeout: 5 * time.Second}
	go func() { _ = server.Serve(listener) }()
	browser, err := browserBinary()
	if err != nil {
		showError("TSprite", err.Error())
		return
	}
	cmd := exec.Command(browser, "--app="+url, "--new-window")
	if err = cmd.Start(); err != nil {
		showError("TSprite", "Could not open browser window: "+err.Error())
		return
	}
	ticker := time.NewTicker(10 * time.Second)
	defer ticker.Stop()
	for range ticker.C {
		service.mu.Lock()
		elapsed := time.Since(service.lastPing)
		service.mu.Unlock()
		if elapsed > 75*time.Second {
			break
		}
	}
	_ = server.Close()
}
