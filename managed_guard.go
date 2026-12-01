package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
	"unicode/utf16"
)

//go:embed installer/mac-guard.sh
var macGuard []byte

//go:embed installer/windows-guard.ps1
var windowsGuard []byte

//go:embed installer/Install.ps1
var windowsInstall string

func nativeInstall(action string) error {
	if runtime.GOOS != "windows" {
		return errors.New("на Mac открой Install.command из архива")
	}
	var script string
	switch action {
	case "install":
		executable, err := os.Executable()
		if err != nil {
			return err
		}
		script = "& {\n" + windowsInstall + "\n} -Launcher " + ps(executable)
	case "--install-host-guard":
		script = "& {\n" + string(windowsGuard) + "\n} -Mode Install"
	case "--remove-host-guard":
		script = "& {\n" + string(windowsGuard) + "\n} -Mode Remove"
	default:
		return errors.New("неизвестная операция")
	}
	out, err := powershell("try { " + script + " } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }")
	fmt.Fprintln(os.Stderr, out)
	return err
}

func hostGuard(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.CommandContext(ctx, "/bin/bash", "-s", "--", "check")
		cmd.Stdin = bytes.NewReader(macGuard)
	case "windows":
		var script strings.Builder
		script.WriteString("[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); try { & {\n")
		script.Write(windowsGuard)
		script.WriteString("\n} -Mode Check } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }")
		units := utf16.Encode([]rune(script.String()))
		buf := make([]byte, len(units)*2)
		for i, v := range units {
			buf[2*i] = byte(v)
			buf[2*i+1] = byte(v >> 8)
		}
		path := filepath.Join(os.Getenv("SystemRoot"), "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
		cmd = exec.CommandContext(ctx, path, "-NoProfile", "-NonInteractive", "-EncodedCommand", base64.StdEncoding.EncodeToString(buf))
	default:
		return errors.New("системная защита поддерживается на macOS и Windows")
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" || len(msg) > 600 {
			msg = "запусти установщик Locklane и проверь системные разрешения"
		}
		return fmt.Errorf("Блокировка обычного Claude не подтверждена. %s", msg)
	}
	return nil
}
