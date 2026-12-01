package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// SHA-256 from the release's signed Debian package index on both architectures.
const desktopVersion = "6.28899.6"

var desktopHashes = map[string]string{
	"arm64": "239c20d218456cacc656d48382fd59116325ac679aa4e476377af1456ac85715",
	"amd64": "7e381601d86570149643d52e9b89c26575ab12fa788aa41ffdd4cca5b0638cf8",
}

// Run the downloader as the workload UID. Gateway root has bootstrap access
// and is deliberately never used to contact a Claude download endpoint.
func tunnelDownload(ctx context.Context, address string, limit, offset int64, dest io.Writer) error {
	args := append([]string{"--context", dockerContext()}, composeArgs()...)
	args = append(args, "exec", "-T", "--user", "1000:1000", "gateway", "curl", "--disable", "--noproxy", "*", "-4fsSL", "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "8", "--max-time", "1200", "--speed-limit", "1024", "--speed-time", "30")
	if offset > 0 {
		args = append(args, "--continue-at", strconv.FormatInt(offset, 10))
	}
	args = append(args, "--", address)
	cmd := exec.CommandContext(ctx, dockerBinary(), args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	n, err := io.Copy(dest, io.LimitReader(out, limit+1))
	_ = out.Close()
	if err != nil || n > limit {
		_ = cmd.Process.Kill()
	}
	wait := cmd.Wait()
	if err != nil || wait != nil || n > limit {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("загрузка через VPN прервалась (%d байт): %s", n, tail(strings.TrimSpace(stderr.String()), 240))
	}
	return nil
}

func validSoftware(path, digest string, size int64) bool {
	f, err := os.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() != size {
		return false
	}
	h := sha256.New()
	_, err = io.Copy(h, f)
	return err == nil && hex.EncodeToString(h.Sum(nil)) == digest
}
func cacheSoftware(ctx context.Context, root, filename, address, digest string, size int64) error {
	destination := filepath.Join(root, filename)
	if validSoftware(destination, digest, size) {
		return nil
	}
	partial := filepath.Join(root, ".download-"+digest)
	var last error
	for attempt := 0; attempt < 3; attempt++ {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		file, err := os.OpenFile(partial, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
		if err != nil {
			return err
		}
		st, err := file.Stat()
		if err != nil {
			file.Close()
			return err
		}
		offset := st.Size()
		if offset < size {
			last = tunnelDownload(ctx, address, size-offset, offset, file)
		}
		if err = file.Close(); err != nil {
			return err
		}
		if validSoftware(partial, digest, size) {
			return os.Rename(partial, destination)
		}
		st, err = os.Stat(partial)
		if err != nil {
			return err
		}
		if st.Size() >= size || (offset > 0 && st.Size() == offset && attempt == 1) {
			if err = os.Remove(partial); err != nil {
				return err
			}
			if last == nil {
				last = errors.New("не совпала контрольная сумма пакета Claude")
			}
		}
		if attempt < 2 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(2 * time.Second):
			}
		}
	}
	if last == nil {
		return errors.New("неполный пакет Claude")
	}
	return last
}
func prepareManagedSoftware(ctx context.Context, c Config, log func(string)) error {
	for i := 0; ; i++ {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if managedLeaseReady() && pinnedTunnel(tunnel(), c.ExpectedIP).Ready {
			break
		}
		if i >= 75 {
			return errors.New("VPN не подтвердил закреплённый IP. Повтори подключение")
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(time.Second):
		}
	}
	raw, err := compose(ctx, "exec", "-T", "gateway", "dpkg", "--print-architecture")
	arch := strings.TrimSpace(raw)
	hash, ok := desktopHashes[arch]
	if err != nil || !ok {
		return errors.New("эта архитектура Docker пока не поддерживается")
	}
	cliArch := map[string]string{"amd64": "linux-x64", "arm64": "linux-arm64"}[arch]
	root := filepath.Join(homeDir(), "runtime")
	log("Загружаем официальный Claude Desktop и Claude Code через проверенный VPN.")
	base := "https://downloads.claude.ai/claude-code-releases/" + c.ClaudeVersion + "/"
	var data bytes.Buffer
	if err = tunnelDownload(ctx, base+"manifest.zst.json", 128*1024, 0, &data); err != nil {
		return err
	}
	var manifest struct {
		Platforms map[string]struct {
			Binary, Checksum string
			Size             int64
		}
	}
	if json.Unmarshal(data.Bytes(), &manifest) != nil {
		return errors.New("не удалось проверить версию Claude Code")
	}
	entry := manifest.Platforms[cliArch]
	decoded, err := hex.DecodeString(entry.Checksum)
	if err != nil || len(decoded) != 32 || entry.Binary != "claude.zst" || entry.Size <= 0 || entry.Size > 512<<20 {
		return errors.New("неизвестный формат дистрибутива Claude Code")
	}
	address := fmt.Sprintf("https://downloads.claude.ai/claude-desktop/apt/stable/pool/main/c/claude-desktop/claude-desktop_%s_%s.deb", desktopVersion, arch)
	if err = cacheSoftware(ctx, root, "claude-desktop.deb", address, hash, map[string]int64{"arm64": 184303444, "amd64": 191718584}[arch]); err != nil {
		return err
	}
	return cacheSoftware(ctx, root, "claude-cli.zst", base+cliArch+"/claude.zst", entry.Checksum, entry.Size)
}

// A crash or an upgrade must not re-open an older, partially prepared image.
func clearSoftwareReceipt() error {
	err := os.Remove(filepath.Join(homeDir(), "software-version"))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
func recordSoftware(cli string) error {
	return writePrivate(filepath.Join(homeDir(), "software-version"), []byte(managedVersion+" "+desktopVersion+" "+cli))
}
func softwareReady() bool {
	receipt, err := os.ReadFile(filepath.Join(homeDir(), "software-version"))
	if err != nil {
		return false
	}
	fields := strings.Fields(string(receipt))
	return len(fields) == 3 && fields[0] == managedVersion && fields[1] == desktopVersion && fields[2] != ""
}
