package main

import (
	"context"
	"crypto/subtle"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/gorilla/websocket"
)

// Browsers cannot set custom WebSocket headers. The second offered subprotocol
// carries the local launch token; only "binary" is echoed to the browser.
func (a *App) desktopOrigin(r *http.Request) bool {
	protocols := websocket.Subprotocols(r)
	return r.Host == strings.TrimPrefix(a.origin, "http://") && r.Header.Get("Origin") == a.origin &&
		a.token != "" && len(protocols) == 2 && protocols[0] == "binary" &&
		subtle.ConstantTimeCompare([]byte(protocols[1]), []byte("locklane."+a.token)) == 1
}

func (a *App) serveDesktop(w http.ResponseWriter, r *http.Request) {
	a.desktopWithGuard(w, r, hostGuard)
}

func (a *App) desktopWithGuard(w http.ResponseWriter, r *http.Request, guard func(context.Context) error) {
	if !a.desktopOrigin(r) {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	if !managedLeaseReady() {
		fail(w, errors.New("для запуска нужен действующий доступ и подтверждённый VPN"))
		return
	}
	a.mu.Lock()
	if a.busy || a.terminal != nil {
		a.mu.Unlock()
		http.Error(w, "Среда занята", http.StatusConflict)
		return
	}
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	a.sessionCancel = cancel
	a.busy = true
	a.lastError = ""
	a.mu.Unlock()
	defer func() { a.mu.Lock(); a.busy = false; a.sessionCancel = nil; a.mu.Unlock() }()
	if err := guard(r.Context()); err != nil {
		a.mu.Lock()
		a.lastError = err.Error()
		a.mu.Unlock()
		fail(w, err)
		return
	}
	up := websocket.Upgrader{Subprotocols: []string{"binary"}, CheckOrigin: a.desktopOrigin}
	conn, err := up.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	if err = a.runDesktop(ctx, cancel, conn); err != nil && ctx.Err() == nil {
		a.mu.Lock()
		a.lastError = err.Error()
		a.mu.Unlock()
	}
}

func (a *App) runDesktop(ctx context.Context, cancel context.CancelFunc, conn *websocket.Conn) error {
	if _, err := refreshAccess(ctx, true); err != nil {
		return err
	}
	if err := ensureWorkspace(); err != nil {
		return err
	}
	defer func() {
		if _, err := os.Stat(filepath.Join(homeDir(), "resume-gateway")); errors.Is(err, os.ErrNotExist) {
			_ = stopManagedStack()
			return
		}
		stop, done := context.WithTimeout(context.Background(), 20*time.Second)
		defer done()
		if _, err := compose(stop, "stop", "workspace"); err != nil {
			_ = writeLeaseDeadline(time.Time{})
			a.log("Docker не подтвердил остановку рабочего контейнера. Выключи среду перед повторным запуском.")
		}
	}()
	args := append([]string{"--context", dockerContext()}, composeArgs()...)
	args = append(args, "exec", "-T", "workspace", "locklane-desktop")
	cmd := exec.CommandContext(ctx, dockerBinary(), args...)
	input, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	defer input.Close()
	output, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	defer output.Close()
	if err := cmd.Start(); err != nil {
		return errors.New("Docker не открыл окно Claude Desktop")
	}
	defer func() { _ = cmd.Process.Kill(); _ = cmd.Wait() }()
	// Only the foreground goroutine writes websocket frames. Closing the
	// connection and the command unblocks both directions on every exit.
	conn.SetReadLimit(1 << 20)
	go func() {
		defer cancel()
		for {
			kind, reader, err := conn.NextReader()
			if err != nil || kind != websocket.BinaryMessage {
				return
			}
			if _, err = io.Copy(input, reader); err != nil {
				return
			}
		}
	}()
	buffer := make([]byte, 32<<10)
	for {
		n, err := output.Read(buffer)
		if n > 0 {
			_ = conn.SetWriteDeadline(time.Now().Add(8 * time.Second))
			if conn.WriteMessage(websocket.BinaryMessage, buffer[:n]) != nil {
				return nil
			}
		}
		if err != nil {
			return errors.New("Окно Claude Desktop закрылось. Проверь соединение и журнал среды")
		}
	}
}
