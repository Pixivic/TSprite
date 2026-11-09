//go:build windows

package main

import (
	"runtime"
	"strings"
	"syscall"
	"unsafe"
)

var (
	shell32 = syscall.NewLazyDLL("shell32.dll")
	ole32   = syscall.NewLazyDLL("ole32.dll")
	user32  = syscall.NewLazyDLL("user32.dll")
)

type browseInfo struct {
	owner, root, displayName, title uintptr
	flags                           uint32
	callback, param                 uintptr
	image                           int32
}

func browserAppWindow() uintptr {
	getTitle := func(hwnd uintptr) string {
		if hwnd == 0 {
			return ""
		}
		buf := make([]uint16, 256)
		n, _, _ := user32.NewProc("GetWindowTextW").Call(
			hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
		return syscall.UTF16ToString(buf[:n])
	}
	isApp := func(hwnd uintptr) bool {
		if hwnd == 0 {
			return false
		}
		visible, _, _ := user32.NewProc("IsWindowVisible").Call(hwnd)
		title := getTitle(hwnd)
		return visible != 0 && (title == "TSprite" || strings.HasPrefix(title, "TSprite - "))
	}
	foreground, _, _ := user32.NewProc("GetForegroundWindow").Call()
	if isApp(foreground) {
		return foreground
	}
	var found uintptr
	callback := syscall.NewCallback(func(hwnd, _ uintptr) uintptr {
		if isApp(hwnd) {
			found = hwnd
			return 0
		}
		return 1
	})
	user32.NewProc("EnumWindows").Call(callback, 0)
	return found
}

func pickFolder() string {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if hr, _, _ := ole32.NewProc("CoInitializeEx").Call(0, 2); hr == 0 || hr == 1 {
		defer ole32.NewProc("CoUninitialize").Call()
	}
	buffer := make([]uint16, 32768)
	title, _ := syscall.UTF16PtrFromString("Select TSprite output folder")
	info := browseInfo{owner: browserAppWindow(), displayName: uintptr(unsafe.Pointer(&buffer[0])), title: uintptr(unsafe.Pointer(title)), flags: 0x0001 | 0x0040 | 0x0010}
	pidl, _, _ := shell32.NewProc("SHBrowseForFolderW").Call(uintptr(unsafe.Pointer(&info)))
	if pidl == 0 {
		return ""
	}
	defer ole32.NewProc("CoTaskMemFree").Call(pidl)
	path := make([]uint16, 32768)
	good, _, _ := shell32.NewProc("SHGetPathFromIDListW").Call(pidl, uintptr(unsafe.Pointer(&path[0])))
	if good == 0 {
		return ""
	}
	return syscall.UTF16ToString(path)
}
func showError(title, message string) {
	t, _ := syscall.UTF16PtrFromString(title)
	m, _ := syscall.UTF16PtrFromString(message)
	user32.NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(m)), uintptr(unsafe.Pointer(t)), 0x10)
}
