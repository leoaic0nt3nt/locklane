package main

import (
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDesktopRejectsUntrustedBrowserAndClosedLease(t *testing.T) {
	t.Setenv("LOCKLANE_HOME", t.TempDir())
	a := App{origin: "http://127.0.0.1:1234", token: "test-token"}
	for _, v := range []struct {
		host, origin, protocol string
		want                   int
	}{
		{"127.0.0.1:1234", "", "binary, locklane.test-token", 403},
		{"127.0.0.1:1234", "https://other.invalid", "binary, locklane.test-token", 403},
		{"other.invalid", a.origin, "binary, locklane.test-token", 403},
		{"127.0.0.1:1234", a.origin, "binary, locklane.incorrect", 403},
		{"127.0.0.1:1234", a.origin, "binary, locklane.test-token", 400},
	} {
		r := httptest.NewRequest("GET", a.origin+"/api/desktop", nil)
		r.Host = v.host
		r.Header.Set("Origin", v.origin)
		r.Header.Set("Sec-WebSocket-Protocol", v.protocol)
		w := httptest.NewRecorder()
		a.serveDesktop(w, r)
		if w.Code != v.want || a.busy {
			t.Fatalf("unexpected desktop admission: %d", w.Code)
		}
	}
}
func TestFreshInstallClosesAnyStalePermit(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("LOCKLANE_HOME", dir)
	if err := writePrivate(filepath.Join(dir, "access-gate", "heartbeat"), []byte("9999999999")); err != nil {
		t.Fatal(err)
	}
	a := App{}
	if err := a.recoverManaged(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "access-gate", "heartbeat")); !os.IsNotExist(err) {
		t.Fatal("old launcher heartbeat survived")
	}
	if managedLeaseReady() {
		t.Fatal("new or unactivated launcher admitted a session")
	}
	if err := resumeManagedGateway(t.Context()); err != nil {
		t.Fatal("fresh install attempted a connection", err)
	}
	if err := rememberGateway(true); err != nil {
		t.Fatal(err)
	}
	if err := rememberGateway(false); err != nil {
		t.Fatal(err)
	}
	if err := resumeManagedGateway(t.Context()); err != nil {
		t.Fatal("manual stop was not preserved", err)
	}
}
func TestManagedDesktopUsesGatewayAndHasNoHostDisplay(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("LOCKLANE_HOME", dir)
	old := accessURL
	accessURL = "https://access.example.org"
	defer func() { accessURL = old }()
	c := Config{Provider: "wireguard", Project: filepath.Join(dir, "project"), ExpectedIP: "192.0.2.1", ClaudeVersion: "2.1.333"}
	if err := materialize(c); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(dir, "compose.json"))
	if err != nil {
		t.Fatal(err)
	}
	var stack struct {
		Services map[string]struct {
			NetworkMode string `json:"network_mode"`
			Restart     string
			Ports       []any
			Privileged  bool
			ReadOnly    bool     `json:"read_only"`
			CapAdd      []string `json:"cap_add"`
			Volumes     []struct{ Type, Source, Target string }
			Build       struct{ Dockerfile string }
		}
	}
	if json.Unmarshal(raw, &stack) != nil {
		t.Fatal("invalid compose")
	}
	w := stack.Services["workspace"]
	if w.NetworkMode != "service:gateway" || !w.ReadOnly || w.Privileged || len(w.CapAdd)+len(w.Ports) != 0 || w.Restart != "no" || w.Build.Dockerfile != "Dockerfile.managed-desktop" || stack.Services["gateway"].Restart != "no" {
		t.Fatal("unsafe GUI runtime")
	}
	for _, m := range w.Volumes {
		if m.Type == "bind" && m.Source != c.Project && m.Source != filepath.Join(dir, "resolv.conf") {
			t.Fatal("unexpected host mount", m)
		}
	}
	if pinnedTunnel(TunnelState{Ready: true, Checked: time.Now().Unix(), IP: "192.0.2.2"}, c.ExpectedIP).Ready {
		t.Fatal("wrong IP admitted")
	}
}

func TestMountedHeartbeatKeepsItsInodeAndRejectsTornRecords(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("LOCKLANE_HOME", dir)
	if err := writePermitStamp("heartbeat", 12345); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, "access-gate", "heartbeat")
	before, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := writePermitStamp("heartbeat", 12400); err != nil {
		t.Fatal(err)
	}
	after, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if !os.SameFile(before, after) || readPermitStamp("heartbeat") != 12400 {
		t.Fatal("guest could lose its mounted heartbeat")
	}
	if err := os.WriteFile(path, []byte("00000000000000012400 00000000000000012499"), 0600); err != nil {
		t.Fatal(err)
	}
	if readPermitStamp("heartbeat") != 0 {
		t.Fatal("torn record accepted")
	}
}

func TestViewerCanDecodeLocalRFBImages(t *testing.T) {
	a := App{origin: "http://127.0.0.1:1234"}
	w := httptest.NewRecorder()
	a.managedRoutes().ServeHTTP(w, httptest.NewRequest("GET", a.origin+"/", nil))
	if !strings.Contains(w.Header().Get("Content-Security-Policy"), "img-src 'self' data:;") {
		t.Fatal("noVNC cannot decode its JPEG/PNG framebuffer rectangles")
	}
}
