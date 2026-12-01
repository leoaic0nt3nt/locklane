package main

import (
	"archive/tar"
	"archive/zip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
)

const maxProjectBytes = 128 << 20
const maxProjectFiles = 10000

type managedProject struct {
	Name      string            `json:"name"`
	Workspace string            `json:"-"`
	Baseline  map[string]string `json:"-"`
}

type projectRecord struct {
	Name     string            `json:"name"`
	ID       string            `json:"id"`
	Baseline map[string]string `json:"baseline"`
}

func readProject() (managedProject, error) {
	b, err := os.ReadFile(filepath.Join(homeDir(), "project.json"))
	if err != nil {
		return managedProject{}, err
	}
	var value projectRecord
	if json.Unmarshal(b, &value) != nil || !strings.HasPrefix(value.ID, "workspace-") || !filepath.IsLocal(value.ID) || filepath.Base(value.ID) != value.ID || value.Baseline == nil {
		return managedProject{}, errors.New("не удалось прочитать рабочую копию")
	}
	return managedProject{Name: value.Name, Workspace: filepath.Join(homeDir(), "projects", value.ID), Baseline: value.Baseline}, nil
}

func excludedPath(name string) bool {
	for _, part := range strings.Split(strings.ToLower(filepath.ToSlash(name)), "/") {
		if part == ".git" || part == ".ssh" || part == ".aws" || part == ".npmrc" || part == ".netrc" ||
			part == ".mcp.json" || part == ".claude" || part == ".env" || strings.HasPrefix(part, ".env.") ||
			strings.HasSuffix(part, ".pem") || strings.HasSuffix(part, ".key") {
			return true
		}
	}
	return false
}

// A launcher opened by the installer can inherit the PATH from before WinGet
// installed Git. Its standard installation is immediately usable in that case.
func managedGit() string {
	if path, err := exec.LookPath("git"); err == nil {
		return path
	}
	if runtime.GOOS == "windows" {
		return filepath.Join(os.Getenv("ProgramFiles"), "Git", "cmd", "git.exe")
	}
	return "git"
}

func snapshotProject(ctx context.Context, source string) (projectRecord, error) {
	source, err := validateProject(source)
	if err != nil {
		return projectRecord{}, err
	}
	actual, err := exec.CommandContext(ctx, managedGit(), "-C", source, "rev-parse", "--show-toplevel").Output()
	if err != nil {
		return projectRecord{}, errors.New("выбери Git-проект с первым коммитом")
	}
	root, err := filepath.EvalSymlinks(strings.TrimSpace(string(actual)))
	if err != nil || root != source {
		return projectRecord{}, errors.New("выбери корневую папку Git-проекта")
	}
	parent := filepath.Join(homeDir(), "projects")
	if err = os.MkdirAll(parent, 0700); err != nil {
		return projectRecord{}, err
	}
	destination, err := os.MkdirTemp(parent, "workspace-")
	if err != nil {
		return projectRecord{}, err
	}
	keep := false
	defer func() {
		if !keep {
			_ = os.RemoveAll(destination)
		}
	}()
	// The host-only parent is private. The bind root must accept writes from
	// the guest's UID 1000 even when the host account has a different UID.
	if err = os.Chmod(destination, 0777); err != nil {
		return projectRecord{}, err
	}
	baseline, err := archiveProject(ctx, source, destination)
	if err != nil {
		return projectRecord{}, err
	}
	keep = true
	return projectRecord{Name: filepath.Base(source), ID: filepath.Base(destination), Baseline: baseline}, nil
}

func archiveProject(ctx context.Context, source, destination string) (map[string]string, error) {
	childCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(childCtx, managedGit(), "-C", source, "archive", "--format=tar", "HEAD")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err = cmd.Start(); err != nil {
		return nil, err
	}
	files, err := extractProject(tar.NewReader(stdout), destination)
	if err == nil {
		// Git pads tar output beyond the end marker. On a small Windows pipe
		// the writer cannot exit until we read this tail before Wait.
		_, err = io.Copy(io.Discard, stdout)
	}
	if err != nil {
		cancel()
		_ = stdout.Close()
	}
	if finished := cmd.Wait(); err == nil && finished != nil {
		err = errors.New("Git не смог создать копию текущего коммита")
	}
	return files, err
}

func extractProject(archive *tar.Reader, destination string) (map[string]string, error) {
	root, err := os.OpenRoot(destination)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	files := map[string]string{}
	total := int64(0)
	for {
		h, e := archive.Next()
		if e == io.EOF {
			return files, nil
		}
		if e != nil {
			return nil, e
		}
		name := filepath.FromSlash(strings.TrimSuffix(h.Name, "/"))
		if !filepath.IsLocal(name) || name == "." || strings.ContainsAny(h.Name, "\\\r\n") {
			return nil, errors.New("недопустимый путь в Git-копии")
		}
		if excludedPath(name) || (h.Typeflag != tar.TypeReg && h.Typeflag != tar.TypeRegA) {
			continue
		}
		total += h.Size
		if h.Size < 0 || total > maxProjectBytes || len(files) >= maxProjectFiles {
			return nil, errors.New("рабочая копия превышает 128 МБ или 10 000 файлов")
		}
		dir := filepath.Dir(name)
		if e = root.MkdirAll(dir, 0777); e != nil {
			return nil, e
		}
		for dir != "." {
			if e = root.Chmod(dir, 0777); e != nil {
				return nil, e
			}
			dir = filepath.Dir(dir)
		}
		mode := fs.FileMode(0666)
		if h.Mode&0111 != 0 {
			mode = 0777
		}
		f, e := root.OpenFile(name, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode)
		if e != nil {
			return nil, e
		}
		hash := sha256.New()
		_, e = io.CopyN(io.MultiWriter(f, hash), archive, h.Size)
		if e == nil {
			e = f.Chmod(mode)
		}
		closeErr := f.Close()
		if e != nil || closeErr != nil {
			return nil, errors.Join(e, closeErr)
		}
		files[filepath.ToSlash(name)] = hex.EncodeToString(hash.Sum(nil))
	}
}

type fileChange struct {
	Path string `json:"path"`
	Kind string `json:"kind"`
}

func visitProject(project managedProject, consume func(string, fs.FileMode, []byte) error) error {
	root, err := os.OpenRoot(project.Workspace)
	if err != nil {
		return err
	}
	defer root.Close()
	bytes, count := 0, 0
	return fs.WalkDir(root.FS(), ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if excludedPath(path) {
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if entry.IsDir() || !entry.Type().IsRegular() {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		file, err := root.Open(path)
		if err != nil {
			return err
		}
		defer file.Close()
		actual, err := file.Stat()
		if err != nil {
			return err
		}
		if !actual.Mode().IsRegular() || !os.SameFile(info, actual) {
			return errors.New("файл изменился во время проверки")
		}
		data, err := io.ReadAll(io.LimitReader(file, int64(maxProjectBytes-bytes)+1))
		if err != nil {
			return err
		}
		bytes += len(data)
		count++
		if bytes > maxProjectBytes || count > maxProjectFiles {
			return errors.New("копия слишком большая для экспорта")
		}
		return consume(path, actual.Mode(), data)
	})
}

func projectChanges(project managedProject) ([]fileChange, error) {
	result := []fileChange{}
	seen := map[string]bool{}
	err := visitProject(project, func(path string, _ fs.FileMode, data []byte) error {
		seen[path] = true
		old, exists := project.Baseline[path]
		if !exists {
			result = append(result, fileChange{path, "added"})
		} else if sum := sha256.Sum256(data); old != hex.EncodeToString(sum[:]) {
			result = append(result, fileChange{path, "changed"})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	for path := range project.Baseline {
		if !seen[path] {
			result = append(result, fileChange{path, "deleted"})
		}
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Path < result[j].Path })
	return result, nil
}

func zipProject(project managedProject, target io.Writer) error {
	z := zip.NewWriter(target)
	err := visitProject(project, func(path string, mode fs.FileMode, data []byte) error {
		header := &zip.FileHeader{Name: path, Method: zip.Deflate}
		if mode&0111 != 0 {
			header.SetMode(0755)
		} else {
			header.SetMode(0644)
		}
		entry, err := z.CreateHeader(header)
		if err != nil {
			return err
		}
		_, err = entry.Write(data)
		return err
	})
	return errors.Join(err, z.Close())
}
