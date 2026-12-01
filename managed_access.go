package main

import (
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/leoaic0nt3nt/locklane/internal/access"
)

// The managed build pins its access service at link time.
var accessURL string

func managed() bool { return accessURL != "" }

type deviceAccess struct {
	Private string       `json:"private_key"`
	Public  string       `json:"public_key"`
	Token   string       `json:"token,omitempty"`
	Lease   access.Lease `json:"lease"`
}

var accessMu sync.Mutex
var accessHTTP = &http.Client{Timeout: 9 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func callAccess(ctx context.Context, method, path, token string, body, target any) error {
	base, err := url.Parse(accessURL)
	if err != nil || base.Host == "" || base.User != nil || base.RawQuery != "" || base.Fragment != "" ||
		(base.Scheme != "https" && !(base.Scheme == "http" && net.ParseIP(base.Hostname()).IsLoopback())) {
		return errors.New("не настроен защищённый сервер доступа")
	}
	var reader io.Reader
	if body != nil {
		data, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, strings.TrimRight(accessURL, "/")+path, reader)
	if err != nil {
		return err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := accessHTTP.Do(req)
	if err != nil {
		return errors.New("сервер доступа временно недоступен")
	}
	defer res.Body.Close()
	decoder := json.NewDecoder(io.LimitReader(res.Body, 16384))
	if res.StatusCode == http.StatusForbidden {
		return errAccessDenied
	}
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("сервер доступа вернул HTTP %d", res.StatusCode)
	}
	if err := decoder.Decode(target); err != nil {
		return errors.New("не удалось прочитать ответ сервера доступа")
	}
	return nil
}

var errAccessDenied = errors.New("код недействителен, уже использован или срок доступа закончился")

func loadDevice() (deviceAccess, error) {
	var d deviceAccess
	data, err := os.ReadFile(filepath.Join(homeDir(), "secrets", "device.json"))
	if err != nil {
		return d, err
	}
	err = json.Unmarshal(data, &d)
	return d, err
}

func saveDevice(d deviceAccess) error {
	d.Lease.Token = ""
	b, err := json.Marshal(d)
	if err != nil {
		return err
	}
	return writePrivate(filepath.Join(homeDir(), "secrets", "device.json"), b)
}

func verifyLease(lease access.Lease) error {
	now := time.Now()
	if lease.Grant == "" || !lease.Until.After(now) || lease.Until.After(lease.Expires) ||
		lease.Until.After(now.Add(access.LeaseWindow+5*time.Second)) {
		return errors.New("сервер вернул недействительный срок или адрес доступа")
	}
	base, _ := url.Parse(accessURL)
	if lease.Preview && (base == nil || !net.ParseIP(base.Hostname()).IsLoopback()) {
		return errors.New("тестовый профиль доступен только на этом компьютере")
	}
	gateway := access.Gateway{Endpoint: lease.Endpoint, PublicKey: lease.ServerKey, Slots: []access.Slot{{Address: lease.Address, Egress: lease.Egress}}}
	return gateway.Validate(lease.Preview)
}

// A stable inode matters on VM file shares. Renaming a file every second can
// give an already mounted guest intermittent ENOENT. Write a fixed-width,
// duplicated timestamp in one operation; incomplete reads never grant access.
func writePermitStamp(name string, value int64) error {
	dir := filepath.Join(homeDir(), "access-gate")
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	f, err := os.OpenFile(filepath.Join(dir, name), os.O_CREATE|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer f.Close()
	stamp := fmt.Sprintf("%020d", max(int64(0), value))
	_, err = f.WriteAt([]byte(stamp+" "+stamp), 0)
	return err
}
func readPermitStamp(name string) int64 {
	b, err := os.ReadFile(filepath.Join(homeDir(), "access-gate", name))
	if err != nil {
		return 0
	}
	left, right, ok := strings.Cut(string(b), " ")
	if !ok || len(left) != 20 || left != right {
		return 0
	}
	v, _ := strconv.ParseInt(left, 10, 64)
	return v
}
func writeLeaseDeadline(until time.Time) error { return writePermitStamp("until", until.Unix()) }

func activateDevice(ctx context.Context, code string) error {
	accessMu.Lock()
	defer accessMu.Unlock()
	d, err := loadDevice()
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if d.Token != "" {
		return errors.New("устройство уже активировано. Продление применяется к действующему доступу")
	}
	return claimDevice(ctx, code, d, "device.json")
}

// Retain the previous local workspace and credentials until the new key works.
// A separate durable keypair makes a retry safe if activation's reply is lost.
func replaceExpiredDevice(ctx context.Context, code string) error {
	accessMu.Lock()
	defer accessMu.Unlock()
	d, err := loadDevice()
	if err != nil {
		return err
	}
	var old access.Lease
	err = callAccess(ctx, "POST", "/v1/lease", d.Token, nil, &old)
	if err == nil {
		return errors.New("текущая подписка действует")
	}
	if !errors.Is(err, errAccessDenied) {
		return err
	}
	if err = writeLeaseDeadline(time.Time{}); err != nil {
		return err
	}
	if err = stopManagedStack(); err != nil {
		return err
	}
	path := filepath.Join(homeDir(), "secrets", "next-device.json")
	var next deviceAccess
	data, err := os.ReadFile(path)
	if err == nil {
		if err = json.Unmarshal(data, &next); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err = claimDevice(ctx, code, next, "next-device.json"); err != nil {
		return err
	}
	return os.Remove(path)
}
func claimDevice(ctx context.Context, code string, d deviceAccess, staging string) error {
	if d.Private == "" {
		priv, err := ecdh.X25519().GenerateKey(rand.Reader)
		if err != nil {
			return err
		}
		d.Private = base64.StdEncoding.EncodeToString(priv.Bytes())
		d.Public = base64.StdEncoding.EncodeToString(priv.PublicKey().Bytes())
		data, err := json.Marshal(d)
		if err != nil {
			return err
		}
		if err = writePrivate(filepath.Join(homeDir(), "secrets", staging), data); err != nil {
			return err
		}
	}
	var lease access.Lease
	if err := callAccess(ctx, "POST", "/v1/activate", "", map[string]string{"code": strings.TrimSpace(code), "public_key": d.Public}, &lease); err != nil {
		return err
	}
	if lease.Token == "" {
		return errors.New("сервер не выдал токен устройства")
	}
	if err := verifyLease(lease); err != nil {
		return err
	}
	d.Token, d.Lease = lease.Token, lease
	if err := saveDevice(d); err != nil {
		return err
	}
	return writeLeaseDeadline(lease.Until)
}

func refreshAccess(ctx context.Context, session bool) (deviceAccess, error) {
	accessMu.Lock()
	defer accessMu.Unlock()
	d, err := loadDevice()
	if err != nil || d.Token == "" {
		return d, errors.New("активируй доступ ключом")
	}
	path := "/v1/lease"
	if session {
		path = "/v1/session"
	}
	var lease access.Lease
	if err = callAccess(ctx, "POST", path, d.Token, nil, &lease); err != nil {
		if errors.Is(err, errAccessDenied) {
			d.Lease.Until = time.Time{}
			deadlineErr := writeLeaseDeadline(time.Time{})
			if saveErr := saveDevice(d); deadlineErr != nil || saveErr != nil {
				return d, errors.Join(err, deadlineErr, saveErr)
			}
		}
		return d, err
	}
	if err = verifyLease(lease); err != nil {
		return d, err
	}
	if lease.Preview != d.Lease.Preview || lease.Grant != d.Lease.Grant || lease.Address != d.Lease.Address || lease.Egress != d.Lease.Egress ||
		lease.Endpoint != d.Lease.Endpoint || lease.ServerKey != d.Lease.ServerKey {
		_ = writeLeaseDeadline(time.Time{})
		return d, errors.New("сервер изменил сетевой профиль устройства")
	}
	d.Lease = lease
	if err = saveDevice(d); err != nil {
		return d, err
	}
	return d, writeLeaseDeadline(lease.Until)
}

func refreshLoop() {
	tick := time.NewTicker(12 * time.Second)
	defer tick.Stop()
	for {
		ctx, cancel := context.WithTimeout(context.Background(), 9*time.Second)
		_, _ = refreshAccess(ctx, false)
		cancel()
		<-tick.C
	}
}

func managedConfig(d deviceAccess, project string) (Config, error) {
	lease := d.Lease
	if err := verifyLease(lease); err != nil {
		return Config{}, err
	}
	if lease.Preview {
		return Config{}, errors.New("для запуска нужен действующий WireGuard-шлюз")
	}
	if !access.ValidKey(d.Private) {
		return Config{}, errors.New("недопустимый ключ устройства")
	}
	profile := fmt.Sprintf("[Interface]\nPrivateKey = %s\nAddress = %s/32\n\n[Peer]\nPublicKey = %s\nEndpoint = %s\nAllowedIPs = 0.0.0.0/0\nPersistentKeepalive = 25\n", d.Private, lease.Address, lease.ServerKey, lease.Endpoint)
	profile, endpoint, addresses, err := parseWG(profile)
	if err != nil {
		return Config{}, err
	}
	if err = writePrivate(filepath.Join(homeDir(), "secrets", "wg.conf"), []byte(profile)); err != nil {
		return Config{}, err
	}
	return Config{Provider: "wireguard", ExpectedIP: lease.Egress, Project: project, Endpoint: endpoint, Addresses: addresses}, nil
}

func managedLeaseReady() bool {
	d, err := loadDevice()
	if err != nil || d.Token == "" || d.Lease.Preview || verifyLease(d.Lease) != nil {
		return false
	}
	// The same deadline is mounted read-only in the gateway. A missing write stays closed.
	now := time.Now().Unix()
	until := readPermitStamp("until")
	if until <= now || until > d.Lease.Until.Unix() {
		return false
	}
	if _, err := os.Stat(filepath.Join(homeDir(), "resume-gateway")); err != nil {
		return false
	}
	beat := readPermitStamp("heartbeat")
	return now >= beat && now-beat < 5
}
