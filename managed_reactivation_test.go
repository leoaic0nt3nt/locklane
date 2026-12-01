package main

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/leoaic0nt3nt/locklane/internal/access"
)

func TestNewPaidCodeCanReplaceOnlyConfirmedInactiveSubscription(t *testing.T) {
	t.Setenv("LOCKLANE_HOME", t.TempDir())
	var keys []string
	validOld := true
	until := time.Now().UTC().Add(35 * time.Second)
	lease := access.Lease{Preview: true, Grant: "old", Token: "old-token", ServerKey: base64.StdEncoding.EncodeToString([]byte(strings.Repeat("a", 32))), Endpoint: "127.0.0.1:51820", Address: "10.177.9.2", Egress: "203.0.113.17", Expires: until.AddDate(0, 0, 30), Until: until}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/lease" {
			if !validOld {
				w.WriteHeader(403)
				return
			}
			_ = json.NewEncoder(w).Encode(lease)
			return
		}
		var data map[string]string
		_ = json.NewDecoder(r.Body).Decode(&data)
		keys = append(keys, data["public_key"])
		if data["code"] != "new-paid-code" {
			w.WriteHeader(403)
			return
		}
		next := lease
		next.Grant = "new"
		next.Token = "new-token"
		_ = json.NewEncoder(w).Encode(next)
	}))
	defer api.Close()
	original := accessURL
	accessURL = api.URL
	defer func() { accessURL = original }()
	if err := saveDevice(deviceAccess{Private: "old-private", Public: "old-public", Token: lease.Token, Lease: lease}); err != nil {
		t.Fatal(err)
	}
	if err := replaceExpiredDevice(context.Background(), "new-paid-code"); err == nil || len(keys) != 0 {
		t.Fatal("replaced a live subscription")
	}
	validOld = false
	if err := replaceExpiredDevice(context.Background(), "wrong-code"); err == nil {
		t.Fatal("mistyped code accepted")
	}
	d, _ := loadDevice()
	if d.Token != "old-token" {
		t.Fatal("lost prior profile")
	}
	if err := replaceExpiredDevice(context.Background(), "new-paid-code"); err != nil {
		t.Fatal(err)
	}
	d, _ = loadDevice()
	if d.Token != "new-token" || d.Public != keys[0] || len(keys) != 2 || keys[0] != keys[1] {
		t.Fatal("unstable replacement device")
	}
	if _, err := os.Stat(filepath.Join(homeDir(), "secrets", "next-device.json")); !os.IsNotExist(err) {
		t.Fatal("stale staged key")
	}
}
