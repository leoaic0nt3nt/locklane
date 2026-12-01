package main

import (
	"archive/zip"
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestManagedProjectCopiesCommittedFilesWithoutHostMount(t *testing.T) {
	t.Setenv("LOCKLANE_HOME", t.TempDir())
	// Windows places os.TempDir inside AppData, which the real launcher
	// deliberately excludes. Use an ordinary repository for this scenario.
	source, err := os.MkdirTemp(".", "locklane-project-test-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(source) })
	source, err = filepath.Abs(source)
	if err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) {
		command := exec.Command("git", append([]string{"-C", source}, args...)...)
		if b, err := command.CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, b)
		}
	}
	run("init", "-q")
	run("config", "core.autocrlf", "false")
	for name, value := range map[string]string{"main.txt": "committed\n", "remove.txt": "remove\n", ".env": "separate secret"} {
		if err := os.WriteFile(filepath.Join(source, name), []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	run("add", ".")
	run("-c", "user.name=Demo", "-c", "user.email=demo@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qm", "fixture")
	if err := os.WriteFile(filepath.Join(source, "main.txt"), []byte("original draft"), 0600); err != nil {
		t.Fatal(err)
	}
	record, err := snapshotProject(context.Background(), source)
	if err != nil {
		t.Fatal(err)
	}
	p := managedProject{Workspace: filepath.Join(homeDir(), "projects", record.ID), Baseline: record.Baseline}
	if len(p.Baseline) != 2 {
		t.Fatalf("unexpected files: %v", p.Baseline)
	}
	file, _ := os.ReadFile(filepath.Join(p.Workspace, "main.txt"))
	if string(file) != "committed\n" {
		t.Fatal("copied uncommitted content")
	}
	if err = os.WriteFile(filepath.Join(p.Workspace, "main.txt"), []byte("agent copy"), 0600); err != nil {
		t.Fatal(err)
	}
	if err = os.Remove(filepath.Join(p.Workspace, "remove.txt")); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(filepath.Join(p.Workspace, "new.txt"), []byte("new file"), 0600); err != nil {
		t.Fatal(err)
	}
	changes, err := projectChanges(p)
	if err != nil || len(changes) != 3 || changes[0].Kind != "changed" || changes[1].Kind != "added" || changes[2].Kind != "deleted" {
		t.Fatalf("unexpected diff: %v %v", changes, err)
	}
	original, _ := os.ReadFile(filepath.Join(source, "main.txt"))
	if string(original) != "original draft" {
		t.Fatal("agent copy wrote to original")
	}
	var exported bytes.Buffer
	if err = zipProject(p, &exported); err != nil {
		t.Fatal(err)
	}
	z, err := zip.NewReader(bytes.NewReader(exported.Bytes()), int64(exported.Len()))
	if err != nil || len(z.File) != 2 {
		t.Fatalf("unexpected export: %v", err)
	}
}
