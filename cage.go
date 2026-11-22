package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
)

func cagePath() (string, error) {
	if runtime.GOOS != "darwin" && (runtime.GOOS != "windows" || runtime.GOARCH != "amd64") {
		return "", errors.New("Cage поддерживается на macOS и Windows x64")
	}
	configured := os.Getenv("LOCKLANE_CAGE_PATH")
	if configured != "" && !filepath.IsAbs(configured) {
		return "", errors.New("LOCKLANE_CAGE_PATH должен содержать абсолютный путь")
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	dir := filepath.Dir(exe)
	paths := []string{configured}
	if configured == "" {
		switch runtime.GOOS {
		case "darwin":
			// LOCKLANE.app/Contents/MacOS/LOCKLANE, or a standalone CLI.
			if filepath.Base(dir) == "MacOS" && filepath.Base(filepath.Dir(dir)) == "Contents" {
				dir = filepath.Dir(filepath.Dir(filepath.Dir(dir)))
			}
			paths = []string{filepath.Join(dir, "LOCKLANE Cage.app")}
		case "windows":
			paths = []string{filepath.Join(dir, "Cage", "Cage.exe")}
		}
	}
	for _, path := range paths {
		binary := path
		if runtime.GOOS == "darwin" {
			binary = filepath.Join(path, "Contents", "MacOS", "Cage")
		}
		if path != "" {
			if info, err := os.Stat(binary); err == nil && info.Mode().IsRegular() {
				return path, nil
			}
		}
	}
	return "", errors.New("Модуль Cage не найден. Положи русскую сборку рядом с LOCKLANE по инструкции в README")
}

func openCage() error {
	app, err := cagePath()
	if err != nil {
		return err
	}
	config, err := filepath.Abs(filepath.Join(homeDir(), "Cage", "config.json"))
	if err != nil {
		return err
	}
	profile := "CLAUDE_CAGE_CONFIG=" + config
	var cmd *exec.Cmd
	if runtime.GOOS == "darwin" {
		cmd = exec.Command("/usr/bin/open", "--env", profile, "-a", app)
		err = cmd.Run()
	} else {
		cmd = exec.Command(app)
		cmd.Dir = filepath.Dir(app)
		cmd.Env = append(os.Environ(), profile)
		if err = cmd.Start(); err == nil {
			go cmd.Wait()
		}
	}
	if err != nil {
		return fmt.Errorf("не удалось открыть Cage: %w", err)
	}
	return nil
}
