package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

func rememberGateway(enable bool) error {
	path := filepath.Join(homeDir(), "resume-gateway")
	if enable {
		return writePrivate(path, []byte("enabled\n"))
	}
	err := os.Remove(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// Only a live launcher with an explicitly enabled gateway emits this heartbeat.
func maintainHeartbeat() {
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for {
		if _, err := os.Stat(filepath.Join(homeDir(), "resume-gateway")); err == nil {
			_ = writePermitStamp("heartbeat", time.Now().Unix())
		}
		<-ticker.C
	}
}

func startDockerAtLogin() {
	if os.Getenv("LOCKLANE_DOCKER_CONTEXT") != "" {
		return
	}
	switch runtime.GOOS {
	case "darwin":
		_ = exec.Command("/usr/bin/open", "-gj", "-a", "/Applications/Docker.app").Run()
	case "windows":
		cmd := exec.Command(filepath.Join(os.Getenv("ProgramFiles"), "Docker", "Docker", "Docker Desktop.exe"))
		if cmd.Start() == nil {
			_ = cmd.Process.Release()
		}
	}
}

// On restart, close a previous lease and stop orphaned workloads BEFORE any
// fresh grant. Never auto-open Claude or replay an interrupted project action.
func (a *App) recoverManaged() error {
	if err := os.Remove(filepath.Join(homeDir(), "access-gate", "heartbeat")); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := writeLeaseDeadline(time.Time{}); err != nil {
		return err
	}
	if _, err := os.Stat(filepath.Join(homeDir(), "compose.json")); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	if err := doctor(); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
	defer cancel()
	// 'down' also removes old workspaces sharing a previous network namespace.
	if _, err := compose(ctx, "down", "--remove-orphans"); err != nil {
		return err
	}
	return nil
}

// The old workspace has already stopped. Access-service failure during
// reconnection must leave the panel available for reviewing local work.
func resumeManagedGateway(ctx context.Context) error {
	if _, err := os.Stat(filepath.Join(homeDir(), "resume-gateway")); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	if !softwareReady() {
		_ = rememberGateway(false)
		return errors.New("для этой версии нужно снова включить среду")
	}
	if _, err := refreshAccess(ctx, false); err != nil {
		return err
	}
	if _, err := compose(ctx, "up", "--no-build", "--no-deps", "-d", "gateway"); err != nil {
		return err
	}
	return nil
}
