package access

import (
	"context"
	"errors"
	"net/netip"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type LinuxPeers struct{ Interface, Set string }

var deviceName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}$`)

func (p LinuxPeers) Validate() bool {
	return deviceName.MatchString(p.Interface) && deviceName.MatchString(p.Set)
}

func (p LinuxPeers) Check(ctx context.Context) error {
	if !p.Validate() {
		return errors.New("invalid gateway interfaces")
	}
	raw, err := exec.CommandContext(ctx, "iptables", "-S", "FORWARD").Output()
	if err != nil {
		return err
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) < 3 || lines[1] != "-A FORWARD -i "+p.Interface+" -j LL_PEER_IN" ||
		lines[2] != "-A FORWARD -o "+p.Interface+" -j LL_PEER_OUT" {
		return errors.New("gateway access rules must precede other forwarding rules")
	}
	return exec.CommandContext(ctx, "iptables", "-C", "LL_PEER_IN", "-m", "set", "--match-set", p.Set, "src", "-j", "LL_PEER_WAN").Run()
}

func (p LinuxPeers) Allow(ctx context.Context, key, address string, ttl time.Duration) error {
	ip, err := netip.ParseAddr(address)
	if err != nil || !ip.Is4() || !ip.IsPrivate() || !p.Validate() || !ValidKey(key) || ttl < time.Second || ttl > LeaseWindow {
		return errors.New("invalid peer or lease duration")
	}
	deadline := time.Now().Add(ttl)
	if err := p.Check(ctx); err != nil {
		return err
	}
	if err := exec.CommandContext(ctx, "wg", "set", p.Interface, "peer", key, "allowed-ips", address+"/32").Run(); err != nil {
		return err
	}
	seconds := int(time.Until(deadline).Seconds())
	if seconds < 1 {
		return errors.New("not enough access time remains")
	}
	return exec.CommandContext(ctx, "ipset", "-exist", "add", p.Set, address, "timeout", strconv.Itoa(seconds)).Run()
}

func (p LinuxPeers) Remove(ctx context.Context, key, address string) error {
	ip, err := netip.ParseAddr(address)
	if !p.Validate() || !ValidKey(key) || err != nil || !ip.Is4() || !ip.IsPrivate() {
		return errors.New("invalid peer")
	}
	block := exec.CommandContext(ctx, "ipset", "-exist", "del", p.Set, address).Run()
	peer := exec.CommandContext(ctx, "wg", "set", p.Interface, "peer", key, "remove").Run()
	return errors.Join(block, peer)
}

// Preview uses the same activation flow with an inert gateway fixture.
type PreviewPeers struct{}

func (PreviewPeers) Allow(context.Context, string, string, time.Duration) error { return nil }
func (PreviewPeers) Remove(context.Context, string, string) error               { return nil }
