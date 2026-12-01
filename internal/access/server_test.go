package access

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type recordingPeers struct {
	allows, removes int
	ttl             time.Duration
	failure         error
}

func (p *recordingPeers) Allow(_ context.Context, _, _ string, ttl time.Duration) error {
	p.allows++
	p.ttl = ttl
	return p.failure
}
func (p *recordingPeers) Remove(_ context.Context, _, _ string) error { p.removes++; return nil }
func key(value byte) string {
	return base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{value}, 32))
}

func TestManagedLicenseLifecycle(t *testing.T) {
	peers := new(recordingPeers)
	path := filepath.Join(t.TempDir(), "licenses.json")
	gateway := Gateway{Endpoint: "127.0.0.1:51820", PublicKey: key(1), Slots: []Slot{{Address: "10.177.9.2", Egress: "203.0.113.17"}}}
	release := Release{Version: "0.2.0-beta.1", ClaudeVersion: "2.1.333",
		Download: "https://download.example.invalid/locklane.zip", SHA256: strings.Repeat("a", 64)}
	password := strings.Repeat("a", 30)
	secret := []byte(strings.Repeat("b", 40))
	s, err := NewService(path, gateway, release, secret, password, peers)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 1, 7, 0, 0, 0, time.UTC)
	s.now = func() time.Time { return now }
	grant, code, err := s.issue("Demo", 30)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = s.issue("Other", 30); err == nil {
		t.Fatal("assigned the same IPv4 twice")
	}
	handler := s.Handler()
	req := func(method, path, token string, body []byte) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, bytes.NewReader(body))
		if token != "" {
			r.Header.Set("Authorization", "Bearer "+token)
		}
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	activate := func(device string) *httptest.ResponseRecorder {
		body, _ := json.Marshal(map[string]string{"code": code, "public_key": device})
		return req("POST", "/v1/activate", "", body)
	}
	first := activate(key(2))
	var lease Lease
	if first.Code != 200 || json.Unmarshal(first.Body.Bytes(), &lease) != nil || lease.Token == "" || lease.Egress != grant.Slot.Egress {
		t.Fatalf("activation failed: %d %s", first.Code, first.Body)
	}
	var replay Lease
	retry := activate(key(2))
	_ = json.Unmarshal(retry.Body.Bytes(), &replay)
	if replay.Token != lease.Token || activate(key(3)).Code != 403 {
		t.Fatal("activation was not device-bound and idempotent")
	}
	s.release.Builds = map[string]Build{"windows-amd64": {Download: "https://download.example.invalid/windows.zip", SHA256: strings.Repeat("b", 64)}}
	if strings.Contains(req("GET", "/v1/release", "", nil).Body.String(), "windows.zip") ||
		!strings.Contains(req("GET", "/v1/release", lease.Token, nil).Body.String(), "windows.zip") {
		t.Fatal("platform downloads must be gated like the legacy archive")
	}
	if strings.Contains(req("GET", "/v1/release", "", nil).Body.String(), release.Download) ||
		!strings.Contains(req("GET", "/v1/release", lease.Token, nil).Body.String(), release.Download) {
		t.Fatal("release exposed a gated link or hid it from an active device")
	}
	downloadReq := httptest.NewRequest("POST", "/download", strings.NewReader(url.Values{"code": {code}}.Encode()))
	downloadReq.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	downloadResponse := httptest.NewRecorder()
	handler.ServeHTTP(downloadResponse, downloadReq)
	if downloadResponse.Code != 200 || !strings.Contains(downloadResponse.Body.String(), "windows.zip") {
		t.Fatal("issued code did not authorize the download")
	}
	peers.failure = errors.New("test gateway offline")
	if req("POST", "/v1/session", lease.Token, nil).Code != 503 || s.grants[grant.ID].Sessions != 0 {
		t.Fatal("a failed admission was counted")
	}
	peers.failure = nil
	if req("POST", "/v1/session", lease.Token, nil).Code != 200 || s.grants[grant.ID].Sessions != 1 {
		t.Fatal("session was not counted")
	}
	contents, err := os.ReadFile(path)
	if err != nil || bytes.Contains(contents, []byte(code)) || bytes.Contains(contents, []byte(lease.Token)) {
		t.Fatal("raw credential persisted")
	}

	now = grant.Expires.Add(-3 * time.Second)
	timed := req("POST", "/v1/lease", lease.Token, nil)
	var last Lease
	if timed.Code != 200 || json.Unmarshal(timed.Body.Bytes(), &last) != nil || last.Until != grant.Expires || peers.ttl > 3*time.Second {
		t.Fatal("lease extended beyond paid expiry")
	}
	before := peers.allows
	now = grant.Expires
	if req("POST", "/v1/lease", lease.Token, nil).Code != 403 || peers.allows != before {
		t.Fatal("expired subscription renewed a peer")
	}
	restarted, err := NewService(path, gateway, release, secret, password, peers)
	if err != nil {
		t.Fatal(err)
	}
	s = restarted
	s.now = func() time.Time { return now }
	handler = s.Handler()
	forms := func(action string, csrf string) *httptest.ResponseRecorder {
		fields := url.Values{"action": {action}, "id": {grant.ID}, "days": {"30"}, "csrf": {csrf}}
		r := httptest.NewRequest("POST", "/admin", strings.NewReader(fields.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r.SetBasicAuth("admin", password)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	if req("GET", "/admin", "", nil).Code != 401 || forms("revoke", "").Code != 403 {
		t.Fatal("admin controls are not authenticated")
	}
	if forms("extend", s.csrf()).Code != http.StatusOK || req("POST", "/v1/lease", lease.Token, nil).Code != 200 {
		t.Fatal("extended device did not regain its original IPv4")
	}
	if forms("revoke", s.csrf()).Code != 200 || peers.removes != 1 || req("POST", "/v1/lease", lease.Token, nil).Code != 403 {
		t.Fatal("revocation did not invalidate the device")
	}
}
