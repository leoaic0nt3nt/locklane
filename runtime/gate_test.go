package main

import (
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestPermitNeedsLiveLauncherAndLease(t *testing.T) {
	dir := t.TempDir()
	write := func(name string, value int64) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(fmt.Sprintf("%020d %020d", value, value)), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("until", 1045)
	if permitRemaining(dir, 1000) != 0 {
		t.Fatal("missing heartbeat opened gate")
	}
	for _, test := range []struct{ beat, lease, want int64 }{
		{1000, 1045, 4}, {998, 1045, 2}, {995, 1045, 0}, {1001, 1045, 5}, {1002, 1045, 0}, {1000, 999, 0}, {1000, 1001, 1}, {1000, 1090, 0},
	} {
		write("until", test.lease)
		write("heartbeat", test.beat)
		if got := permitRemaining(dir, 1000); got != test.want {
			t.Fatalf("%+v => %d", test, got)
		}
	}
}
