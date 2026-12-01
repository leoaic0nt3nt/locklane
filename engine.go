package main

import (
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

//go:embed web/*.html web/*.css web/*.js web/*.svg web/managed-*.webp web/managed-rubik.woff2 runtime/gate.go runtime/*.sh runtime/*.py runtime/Dockerfile.* runtime/desktop-seccomp.json
var assets embed.FS

var contextMu sync.RWMutex
var selectedContext = "desktop-linux"

func dockerContext() string {
	if s := os.Getenv("LOCKLANE_DOCKER_CONTEXT"); s != "" {
		return s
	}
	contextMu.RLock()
	defer contextMu.RUnlock()
	return selectedContext
}
func docker(ctx context.Context, args ...string) (string, error) {
	return dockerAt(ctx, dockerContext(), args...)
}
func dockerAt(ctx context.Context, name string, args ...string) (string, error) {
	a := append([]string{"--context", name}, args...)
	b, e := exec.CommandContext(ctx, dockerBinary(), a...).CombinedOutput()
	if e != nil {
		return string(b), fmt.Errorf("Docker: %w", e)
	}
	return string(b), nil
}
func compose(ctx context.Context, args ...string) (string, error) {
	a := composeArgs()
	a = append(a, args...)
	return docker(ctx, a...)
}
func composeArgs() []string {
	project := "locklane"
	if managed() {
		project = "locklane-managed"
	}
	return []string{"compose", "--project-name", project, "--file", filepath.Join(homeDir(), "compose.json")}
}
func doctor() error {
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
	defer cancel()
	candidates := []string{"desktop-linux", "default"}
	dev := os.Getenv("LOCKLANE_DOCKER_CONTEXT")
	if dev != "" {
		candidates = []string{dev}
	}
	for _, name := range candidates {
		if dev == "" {
			endpoint, err := dockerAt(ctx, name, "context", "inspect", name, "--format", "{{.Endpoints.docker.Host}}")
			if err != nil || !localEndpoint(strings.TrimSpace(endpoint)) {
				continue
			}
		}
		out, err := dockerAt(ctx, name, "info", "--format", "{{json .}}")
		var info struct {
			OSType          string
			OperatingSystem string
		}
		if err != nil || json.Unmarshal([]byte(out), &info) != nil || info.OSType != "linux" {
			continue
		}
		if dev == "" && !strings.Contains(strings.ToLower(info.OperatingSystem), "docker desktop") {
			continue
		}
		if _, err = dockerAt(ctx, name, "compose", "version"); err != nil {
			continue
		}
		contextMu.Lock()
		selectedContext = name
		contextMu.Unlock()
		return nil
	}
	return errors.New("Запусти локальный Docker Desktop в режиме Linux containers. Глобальный Docker context не переключается")
}
func localEndpoint(s string) bool {
	return strings.HasPrefix(s, "unix://") || strings.HasPrefix(s, "npipe://")
}
func materialize(c Config) error {
	root := filepath.Join(homeDir(), "runtime")
	names, e := fs.ReadDir(assets, "runtime")
	if e != nil {
		return e
	}
	for _, n := range names {
		if n.IsDir() || strings.HasSuffix(n.Name(), "_test.go") {
			continue
		}
		b, e := assets.ReadFile("runtime/" + n.Name())
		if e != nil {
			return e
		}
		if e = writePrivate(filepath.Join(root, n.Name()), b); e != nil {
			return e
		}
	}
	if e = writePrivate(filepath.Join(homeDir(), "resolv.conf"), []byte("nameserver 1.1.1.1\noptions timeout:2 attempts:1\n")); e != nil {
		return e
	}
	if e = os.Chmod(filepath.Join(homeDir(), "resolv.conf"), 0644); e != nil {
		return e
	}
	mounts := []any{map[string]any{"type": "volume", "source": "status", "target": "/state"}, map[string]any{"type": "volume", "source": "tailscale", "target": "/var/lib/tailscale"}, map[string]any{"type": "bind", "source": filepath.Join(homeDir(), "resolv.conf"), "target": "/etc/resolv.conf", "read_only": true}}
	if c.Provider == "wireguard" {
		mounts = append(mounts, map[string]any{"type": "bind", "source": filepath.Join(homeDir(), "secrets", "wg.conf"), "target": "/secrets/wg.conf", "read_only": true})
	}
	if c.Provider == "proxy" {
		mounts = append(mounts, map[string]any{"type": "bind", "source": filepath.Join(homeDir(), "secrets", "proxy.json"), "target": "/secrets/proxy.json", "read_only": true})
	}
	gateway := map[string]any{"build": map[string]any{"context": root, "dockerfile": "Dockerfile.gateway"}, "image": "locklane-gateway:0.1.0", "cap_drop": []string{"ALL"}, "cap_add": []string{"NET_ADMIN", "NET_RAW", "SETUID", "SETGID", "DAC_OVERRIDE"}, "devices": []string{"/dev/net/tun:/dev/net/tun"}, "security_opt": []string{"no-new-privileges:true"}, "environment": map[string]string{"LL_PROVIDER": c.Provider, "LL_EXPECTED_IP": c.ExpectedIP, "LL_EXIT_NODE": c.ExitNode, "LL_ENDPOINT": c.Endpoint, "LL_ADDRESSES": c.Addresses}, "volumes": mounts, "restart": "unless-stopped", "pids_limit": 150, "stop_grace_period": "12s"}
	workspace := map[string]any{"build": map[string]any{"context": root, "dockerfile": "Dockerfile.workspace"}, "image": "locklane-workspace:0.1.0", "network_mode": "service:gateway", "depends_on": map[string]any{"gateway": map[string]string{"condition": "service_healthy"}}, "user": "1000:1000", "cap_drop": []string{"ALL"}, "security_opt": []string{"no-new-privileges:true"}, "read_only": true, "tmpfs": []string{"/tmp:rw,nosuid,size=256m"}, "volumes": []any{map[string]any{"type": "bind", "source": c.Project, "target": "/workspace"}, map[string]any{"type": "volume", "source": "claude-home", "target": "/home/node"}, map[string]any{"type": "volume", "source": "status", "target": "/state", "read_only": true}, map[string]any{"type": "bind", "source": filepath.Join(homeDir(), "resolv.conf"), "target": "/etc/resolv.conf", "read_only": true}}, "pids_limit": 300, "init": true, "restart": "no"}
	if managed() {
		gateway["image"] = "locklane-managed-gateway:0.2.0"
		gateway["build"].(map[string]any)["dockerfile"] = "Dockerfile.managed-gateway"
		gateway["restart"] = "no"
		gateway["environment"].(map[string]string)["LL_MANAGED"] = "1"
		gateway["volumes"] = append(mounts, map[string]any{"type": "bind", "source": filepath.Join(homeDir(), "access-gate"), "target": "/access", "read_only": true})
		workspace["image"] = "locklane-managed-desktop:0.3-" + c.ClaudeVersion
		workspace["environment"] = map[string]string{"LL_EXPECTED_IP": c.ExpectedIP}
		workspace["security_opt"] = []string{"no-new-privileges:true", "seccomp=" + filepath.Join(root, "desktop-seccomp.json")}
		workspace["shm_size"] = "256m"
		workspace["pids_limit"] = 512
		workspace["build"].(map[string]any)["dockerfile"] = "Dockerfile.managed-desktop"

	}
	data := map[string]any{"services": map[string]any{"gateway": gateway, "workspace": workspace}, "volumes": map[string]any{"status": map[string]string{}, "tailscale": map[string]string{}, "claude-home": map[string]string{}}}
	b, _ := json.MarshalIndent(data, "", "  ")
	return writePrivate(filepath.Join(homeDir(), "compose.json"), b)
}

type TunnelState struct {
	Ready    bool   `json:"ready"`
	Reason   string `json:"reason"`
	IP       string `json:"ip"`
	Checked  int64  `json:"checked_at"`
	LoginURL string `json:"login_url,omitempty"`
}

func tunnel() TunnelState {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	raw, e := compose(ctx, "exec", "-T", "gateway", "cat", "/state/status.json")
	var s TunnelState
	if e != nil || json.Unmarshal([]byte(raw), &s) != nil {
		return TunnelState{Reason: "Среда не запущена"}
	}
	age := time.Now().Unix() - s.Checked
	if age < 0 || age > 8 {
		s.Ready = false
		s.Reason = "Нет свежего подтверждения туннеля"
	}
	return s
}
func stopStack() error {
	if _, e := os.Stat(filepath.Join(homeDir(), "compose.json")); os.IsNotExist(e) {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_, e := compose(ctx, "down", "--remove-orphans")
	return e
}
func startStack(ctx context.Context, log func(string)) error {
	c, e := readConfig()
	if e != nil {
		return errors.New("Сначала сохрани настройки")
	}
	return startStackWith(ctx, c, log)
}

func startStackWith(ctx context.Context, c Config, log func(string)) error {
	if e := doctor(); e != nil {
		return e
	}
	var e error
	if e = stopStack(); e != nil {
		return e
	}
	if e = materialize(c); e != nil {
		return e
	}
	if managed() {
		if err := clearSoftwareReceipt(); err != nil {
			return err
		}
		if err := rememberGateway(false); err != nil {
			return err
		}
		log("Готовим шлюз WireGuard.")
		if out, err := compose(ctx, "build", "gateway"); err != nil {
			log(tail(out, 2000))
			return errors.New("не удалось собрать шлюз")
		}
		if _, err := compose(ctx, "up", "--no-deps", "-d", "gateway"); err != nil {
			return err
		}
		if err := rememberGateway(true); err != nil {
			return err
		}
		err := prepareManagedSoftware(ctx, c, log)
		if err == nil {
			log("Устанавливаем проверенные пакеты в песочницу.")
			var out string
			out, err = compose(ctx, "build", "workspace")
			if err != nil {
				log(tail(out, 2000))
			}
		}
		if err != nil {
			_ = rememberGateway(false)
			_ = stopStack()
			return err
		}
		if err := recordSoftware(c.ClaudeVersion); err != nil {
			_ = rememberGateway(false)
			_ = stopStack()
			return err
		}
		log("Claude Desktop и Claude Code установлены.")
		return nil
	}
	log("Собираем изолированную среду. Первая сборка требует загрузки образов.")
	out, e := compose(ctx, "build")
	if e != nil {
		log(tail(out, 4000))
		return errors.New("Сборка не завершена. Проверь журнал и доступ к Docker Hub")
	}
	log("Образы готовы. Запускаем шлюз с закрытой сетью.")
	out, e = compose(ctx, "up", "-d", "gateway")
	if e != nil {
		log(tail(out, 2000))
		return e
	}
	log("Шлюз запущен. Ожидаем вход в VPN и проверку закреплённого IP.")
	return nil
}
func ensureWorkspace() error {
	if managed() && !softwareReady() {
		return errors.New("сначала заверши установку среды в Locklane")
	}
	if managed() && !managedLeaseReady() {
		return errors.New("нет действующего доступа")
	}
	s := tunnel()
	if managed() {
		d, err := loadDevice()
		if err != nil || !managedLeaseReady() {
			return errors.New("нет действующего доступа")
		}
		s = pinnedTunnel(s, d.Lease.Egress)
	}
	if !s.Ready {
		return errors.New("VPN не подтверждён: " + s.Reason)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	out, e := compose(ctx, "up", "-d", "--no-deps", "workspace")
	if e != nil {
		return fmt.Errorf("Не удалось запустить среду: %s", tail(out, 1000))
	}
	return nil
}
func tail(s string, n int) string {
	if len(s) > n {
		return s[len(s)-n:]
	}
	return s
}

func dockerBinary() string {
	if p, e := exec.LookPath("docker"); e == nil {
		return p
	}
	var candidates []string
	home, _ := os.UserHomeDir()
	switch runtime.GOOS {
	case "darwin":
		candidates = []string{"/Applications/Docker.app/Contents/Resources/bin/docker", filepath.Join(home, ".docker", "bin", "docker"), "/usr/local/bin/docker"}
	case "windows":
		candidates = []string{filepath.Join(os.Getenv("ProgramFiles"), "Docker", "Docker", "resources", "bin", "docker.exe")}
	}
	for _, p := range candidates {
		if st, e := os.Stat(p); e == nil && !st.IsDir() {
			return p
		}
	}
	return "docker"
}
