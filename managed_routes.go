package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/leoaic0nt3nt/locklane/internal/access"
)

const managedVersion = "0.3.0-beta.2"

type managedTerminal struct {
	id    string
	input io.WriteCloser
	mu    sync.Mutex
}

func (a *App) managedRoutes() http.Handler {
	mux := http.NewServeMux()
	web, _ := fs.Sub(assets, "web")
	files := http.FileServer(http.FS(web))
	mux.HandleFunc("GET /", func(w http.ResponseWriter, r *http.Request) {
		if r.Host != strings.TrimPrefix(a.origin, "http://") {
			http.Error(w, "Forbidden", 403)
			return
		}
		w.Header().Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		switch r.URL.Path {
		case "/":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			document, _ := fs.ReadFile(web, "managed.html")
			_, _ = w.Write(document)
		case "/managed.css", "/managed.js", "/managed-rfb.js", "/managed-core.webp", "/managed-orbit.webp", "/managed-claude.svg", "/managed-locklane.svg", "/managed-rubik.woff2", "/mark.svg", "/xterm.js", "/xterm.css", "/xterm-fit.js":
			files.ServeHTTP(w, r)
		default:
			http.NotFound(w, r)
		}
	})
	mux.HandleFunc("GET /api/ping", a.auth(func(w http.ResponseWriter, _ *http.Request) { jsonOut(w, map[string]string{"version": managedVersion}) }))
	mux.HandleFunc("GET /api/host-guard", a.auth(func(w http.ResponseWriter, r *http.Request) {
		if err := hostGuard(r.Context()); err != nil {
			fail(w, err)
			return
		}
		jsonOut(w, map[string]bool{"ready": true})
	}))
	mux.HandleFunc("GET /api/state", a.auth(a.managedState))
	mux.HandleFunc("POST /api/activate", a.auth(func(w http.ResponseWriter, r *http.Request) {
		var v struct {
			Code string `json:"code"`
		}
		if err := requestJSON(w, r, &v); err != nil || len(strings.TrimSpace(v.Code)) < 12 {
			fail(w, errors.New("введи полученный код доступа"))
			return
		}
		if err := activateDevice(r.Context(), v.Code); err != nil {
			fail(w, err)
			return
		}
		jsonOut(w, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("POST /api/reactivate", a.auth(func(w http.ResponseWriter, r *http.Request) {
		var input struct {
			Code string `json:"code"`
		}
		if requestJSON(w, r, &input) != nil || len(strings.TrimSpace(input.Code)) < 12 {
			fail(w, errors.New("введи полученный код доступа"))
			return
		}
		if err := a.job(func(ctx context.Context) error { return replaceExpiredDevice(ctx, input.Code) }); err != nil {
			fail(w, err)
			return
		}
		jsonOut(w, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("POST /api/folder", a.auth(func(w http.ResponseWriter, _ *http.Request) {
		p, err := chooseFolder()
		if err != nil {
			fail(w, errors.New("папка не выбрана"))
			return
		}
		jsonOut(w, map[string]string{"path": strings.TrimSpace(p)})
	}))
	mux.HandleFunc("POST /api/project", a.auth(a.managedSelectProject))
	mux.HandleFunc("POST /api/start", a.auth(a.managedStart))
	mux.HandleFunc("POST /api/stop", a.auth(func(w http.ResponseWriter, _ *http.Request) {
		a.mu.Lock()
		if a.preparing && a.cancel != nil {
			a.stopPreparing = true
			a.cancel()
			a.mu.Unlock()
			jsonOut(w, map[string]bool{"ok": true})
			return
		}
		cancelSession := a.sessionCancel
		if cancelSession != nil {
			err := rememberGateway(false)
			cancelSession()
			a.mu.Unlock()
			if err != nil {
				fail(w, err)
				return
			}
			jsonOut(w, map[string]bool{"ok": true})
			return
		}
		a.mu.Unlock()
		err := a.job(func(_ context.Context) error { return stopManagedStack() })
		if err != nil {
			fail(w, err)
			return
		}
		jsonOut(w, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("GET /api/desktop", a.serveDesktop)
	mux.HandleFunc("POST /api/terminal", a.auth(a.serveTerminal))
	mux.HandleFunc("POST /api/terminal/input", a.auth(a.writeTerminal))
	mux.HandleFunc("GET /api/project/changes", a.auth(a.managedChanges))
	mux.HandleFunc("GET /api/project/export", a.auth(a.managedExport))
	mux.HandleFunc("GET /api/release", a.auth(func(w http.ResponseWriter, r *http.Request) {
		var release access.Release
		device, _ := loadDevice()
		if err := callAccess(r.Context(), "GET", "/v1/release", device.Token, nil, &release); err != nil {
			fail(w, err)
			return
		}
		if err := release.Validate(); err != nil {
			fail(w, err)
			return
		}
		if len(release.Builds) > 0 {
			build := release.Builds[runtime.GOOS+"-"+runtime.GOARCH]
			release.Download, release.SHA256 = build.Download, build.SHA256
			release.Builds = nil
		}
		jsonOut(w, release)
	}))
	return mux
}

func requestJSON(w http.ResponseWriter, r *http.Request, out any) error {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768))
	d.DisallowUnknownFields()
	if err := d.Decode(out); err != nil {
		return err
	}
	if d.Decode(new(any)) != io.EOF {
		return errors.New("недопустимый запрос")
	}
	return nil
}

func (a *App) managedState(w http.ResponseWriter, _ *http.Request) {
	project, _ := readProject()
	a.mu.Lock()
	busy, running, errS := a.busy, a.terminal != nil, a.lastError
	activeSession := a.sessionCancel != nil
	preparing := a.preparing
	logs := append([]string{}, a.logs...)
	a.mu.Unlock()
	_, stackErr := os.Stat(filepath.Join(homeDir(), "compose.json"))
	stack := stackErr == nil
	s := TunnelState{Reason: "Шлюз ещё не запущен"}
	if stack && softwareReady() && managedLeaseReady() {
		s = tunnel()
	}
	d, _ := loadDevice()
	if !managedLeaseReady() {
		s = TunnelState{Reason: "Сетевой доступ закрыт"}
	} else {
		s = pinnedTunnel(s, d.Lease.Egress)
	}
	shop := ""
	if d.Lease.ShopURL == strings.TrimRight(accessURL, "/")+"/buy" {
		shop = d.Lease.ShopURL
	}
	jsonOut(w, map[string]any{
		"shop_url": shop, "activated": d.Token != "", "preview": d.Lease.Preview, "expires": d.Lease.Expires,
		"lease_until": d.Lease.Until, "lease_active": d.Token != "" && verifyLease(d.Lease) == nil,
		"expected_ip": d.Lease.Egress, "project": project.Name, "project_id": filepath.Base(project.Workspace), "tunnel": s,
		"busy": busy, "stack": stack, "terminal": running, "session": activeSession, "preparing": preparing, "error": errS, "logs": logs, "version": managedVersion,
	})
}

func stopManagedStack() error {
	if err := rememberGateway(false); err != nil {
		return err
	}
	if err := stopStack(); err != nil {
		return err
	}
	err := os.Remove(filepath.Join(homeDir(), "compose.json"))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

func pinnedTunnel(s TunnelState, expected string) TunnelState {
	if s.Ready && (expected == "" || s.IP != expected) {
		s.Ready = false
		s.Reason = "Выходной IP отличается от закреплённого"
	}
	return s
}

func (a *App) managedSelectProject(w http.ResponseWriter, r *http.Request) {
	d, _ := loadDevice()
	if d.Token == "" || verifyLease(d.Lease) != nil {
		fail(w, errors.New("для выбора проекта нужен действующий доступ"))
		return
	}
	var v struct {
		Path string `json:"path"`
	}
	if requestJSON(w, r, &v) != nil || strings.TrimSpace(v.Path) == "" {
		fail(w, errors.New("укажи путь к Git-проекту"))
		return
	}
	err := a.job(func(ctx context.Context) error {
		record, err := snapshotProject(ctx, v.Path)
		if err != nil {
			return err
		}
		published := false
		defer func() {
			if !published {
				_ = os.RemoveAll(filepath.Join(homeDir(), "projects", record.ID))
			}
		}()
		if err = stopManagedStack(); err != nil {
			return err
		}
		data, err := json.Marshal(record)
		if err != nil {
			return err
		}
		err = writePrivate(filepath.Join(homeDir(), "project.json"), data)
		published = err == nil
		return err
	})
	if err != nil {
		fail(w, err)
		return
	}
	jsonOut(w, map[string]bool{"ok": true})
}

func (a *App) managedStart(w http.ResponseWriter, _ *http.Request) {
	err := a.job(func(ctx context.Context) error {
		a.mu.Lock()
		a.preparing = true
		a.stopPreparing = false
		a.mu.Unlock()
		defer func() {
			a.mu.Lock()
			stop := a.stopPreparing
			a.preparing = false
			a.stopPreparing = false
			a.mu.Unlock()
			if stop {
				_ = stopManagedStack()
			}
		}()
		project, err := readProject()
		if err != nil {
			return errors.New("сначала выбери проект")
		}
		d, err := refreshAccess(ctx, false)
		if err != nil {
			return err
		}
		c, err := managedConfig(d, project.Workspace)
		if err != nil {
			return err
		}
		var release access.Release
		if err = callAccess(ctx, "GET", "/v1/release", "", nil, &release); err != nil {
			return err
		}
		if err = release.Validate(); err != nil {
			return err
		}
		c.ClaudeVersion = release.ClaudeVersion
		return startStackWith(ctx, c, a.log)
	})
	if err != nil {
		fail(w, err)
		return
	}
	jsonOut(w, map[string]bool{"ok": true})
}

func (a *App) serveTerminal(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	r = r.WithContext(ctx)
	if !managedLeaseReady() {
		fail(w, errors.New("туннель и доступ должны быть подтверждены"))
		return
	}
	a.mu.Lock()
	if a.busy || a.terminal != nil {
		a.mu.Unlock()
		fail(w, errors.New("терминал или другая операция уже запущены"))
		return
	}
	a.busy = true
	a.sessionCancel = cancel
	a.mu.Unlock()
	defer func() {
		a.mu.Lock()
		a.busy = false
		a.terminal = nil
		a.sessionCancel = nil
		a.mu.Unlock()
	}()
	if err := hostGuard(r.Context()); err != nil {
		fail(w, err)
		return
	}
	if err := ensureWorkspace(); err != nil {
		fail(w, err)
		return
	}
	defer func() {
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		_, _ = compose(ctx, "stop", "workspace")
		if _, err := os.Stat(filepath.Join(homeDir(), "resume-gateway")); errors.Is(err, os.ErrNotExist) {
			_ = stopManagedStack()
		}
	}()
	if _, err := refreshAccess(r.Context(), true); err != nil {
		fail(w, err)
		return
	}

	args := append([]string{"--context", dockerContext()}, composeArgs()...)
	args = append(args, "exec", "-T", "workspace", "locklane-terminal")
	cmd := exec.CommandContext(r.Context(), dockerBinary(), args...)
	input, err := cmd.StdinPipe()
	if err != nil {
		fail(w, err)
		return
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		fail(w, err)
		return
	}
	cmd.Stderr = cmd.Stdout
	if err = cmd.Start(); err != nil {
		fail(w, errors.New("не удалось открыть терминал Docker"))
		return
	}
	a.mu.Lock()
	session := &managedTerminal{id: rand.Text(), input: input}
	a.terminal = session
	a.mu.Unlock()
	defer input.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("X-Accel-Buffering", "no")
	w.Header().Set("X-Locklane-Session", session.id)
	flusher := http.NewResponseController(w)
	if err = flusher.Flush(); err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return
	}
	buf := make([]byte, 16384)
	for {
		n, e := output.Read(buf)
		if n > 0 {
			if _, err = w.Write(buf[:n]); err != nil {
				break
			}
			if err = flusher.Flush(); err != nil {
				break
			}
		}
		if e != nil {
			break
		}
	}
	_ = input.Close()
	_ = output.Close()
	_ = cmd.Wait()
}

func (a *App) writeTerminal(w http.ResponseWriter, r *http.Request) {
	var v struct {
		Data *string `json:"data,omitempty"`
		Cols int     `json:"cols,omitempty"`
		Rows int     `json:"rows,omitempty"`
	}
	if err := requestJSON(w, r, &v); err != nil {
		fail(w, err)
		return
	}
	if v.Data != nil {
		if data, err := base64.StdEncoding.Strict().DecodeString(*v.Data); err != nil || len(data) > 8192 {
			fail(w, errors.New("недопустимые данные терминала"))
			return
		}
	} else if v.Cols < 2 || v.Cols > 400 || v.Rows < 2 || v.Rows > 200 {
		fail(w, errors.New("недопустимый размер терминала"))
		return
	}
	a.mu.Lock()
	session := a.terminal
	a.mu.Unlock()
	if session == nil || r.Header.Get("X-Locklane-Session") != session.id {
		fail(w, errors.New("терминал закрыт"))
		return
	}
	session.mu.Lock()
	defer session.mu.Unlock()
	if err := json.NewEncoder(session.input).Encode(v); err != nil {
		fail(w, errors.New("терминал завершился"))
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) reviewProject() (managedProject, error) {
	if a.busy || a.terminal != nil {
		return managedProject{}, errors.New("прежде закончи работу в терминале")
	}
	return readProject()
}

func (a *App) managedChanges(w http.ResponseWriter, _ *http.Request) {
	a.mu.Lock()
	defer a.mu.Unlock()
	project, err := a.reviewProject()
	if err != nil {
		fail(w, err)
		return
	}
	changes, err := projectChanges(project)
	if err != nil {
		fail(w, err)
		return
	}
	jsonOut(w, changes)
}

func (a *App) managedExport(w http.ResponseWriter, _ *http.Request) {
	a.mu.Lock()
	defer a.mu.Unlock()
	project, err := a.reviewProject()
	if err != nil {
		fail(w, err)
		return
	}
	tmp, err := os.CreateTemp(homeDir(), ".workspace-export-")
	if err != nil {
		fail(w, err)
		return
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	if err = zipProject(project, tmp); err != nil {
		fail(w, err)
		return
	}
	if _, err = tmp.Seek(0, io.SeekStart); err != nil {
		fail(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="locklane-workspace.zip"`)
	_, _ = io.Copy(w, tmp)
}
