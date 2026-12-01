package main

import (
	"bytes"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestManagedAdmissionRequiresPinnedAddress(t *testing.T) {
	s := TunnelState{Ready: true, IP: "203.0.113.17"}
	if !pinnedTunnel(s, s.IP).Ready || pinnedTunnel(s, "203.0.113.18").Ready || pinnedTunnel(s, "").Ready {
		t.Fatal("managed readiness must match the pinned address")
	}
	s.Ready = false
	if pinnedTunnel(s, s.IP).Ready {
		t.Fatal("matching address cannot reopen a closed tunnel")
	}
}

type testTerminalBuffer struct{ bytes.Buffer }

func (b *testTerminalBuffer) Close() error { return nil }

func TestManagedTerminalInputStaysInItsSession(t *testing.T) {
	var input testTerminalBuffer
	app := &App{terminal: &managedTerminal{id: "new", input: &input}}
	write := func(session string) int {
		r := httptest.NewRequest("POST", "/api/terminal/input", strings.NewReader(`{"cols":80,"rows":25}`))
		r.Header.Set("X-Locklane-Session", session)
		w := httptest.NewRecorder()
		app.writeTerminal(w, r)
		return w.Code
	}
	if write("old") != 400 || write("") != 400 || input.Len() != 0 {
		t.Fatal("stale input reached a different session")
	}
	if write("new") != 204 || input.Len() == 0 {
		t.Fatal("current session could not accept input")
	}
}
