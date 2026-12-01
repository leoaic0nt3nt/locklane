package access

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"time"
)

const LeaseWindow = 45 * time.Second

type Slot struct {
	Address string `json:"address"`
	Egress  string `json:"egress"`
}

type Gateway struct {
	Endpoint  string `json:"endpoint"`
	PublicKey string `json:"public_key"`
	Slots     []Slot `json:"slots"`
}

type Lease struct {
	ShopURL   string    `json:"shop_url,omitempty"`
	Preview   bool      `json:"preview,omitempty"`
	Token     string    `json:"token,omitempty"`
	Grant     string    `json:"grant"`
	Endpoint  string    `json:"endpoint"`
	ServerKey string    `json:"server_key"`
	Address   string    `json:"address"`
	Egress    string    `json:"egress"`
	Until     time.Time `json:"until"`
	Expires   time.Time `json:"expires"`
}

type Build struct {
	Download string `json:"download"`
	SHA256   string `json:"sha256"`
}

var Platforms = map[string]string{
	"darwin-arm64": "Mac · Apple Silicon", "darwin-amd64": "Mac · Intel",
	"windows-amd64": "Windows · x64", "windows-arm64": "Windows · ARM64",
}

type Release struct {
	Builds        map[string]Build `json:"builds,omitempty"`
	Version       string           `json:"version"`
	ClaudeVersion string           `json:"claude_version"`
	Download      string           `json:"download,omitempty"`
	SHA256        string           `json:"sha256,omitempty"`
	PromoTitle    string           `json:"promo_title,omitempty"`
	PromoURL      string           `json:"promo_url,omitempty"`
}

func ValidKey(key string) bool {
	b, err := base64.StdEncoding.Strict().DecodeString(key)
	return err == nil && len(b) == 32 && !allZero(b)
}

func allZero(b []byte) bool {
	var bits byte
	for _, v := range b {
		bits |= v
	}
	return bits == 0
}

func (g Gateway) Validate(demo bool) error {
	host, port, err := net.SplitHostPort(g.Endpoint)
	endpoint, e := netip.ParseAddr(host)
	number, n := strconv.Atoi(port)
	if err != nil || e != nil || !endpoint.Is4() || n != nil || number < 1 || number > 65535 ||
		(!demo && !PublicIPv4(host)) || !ValidKey(g.PublicKey) || len(g.Slots) == 0 {
		return errors.New("invalid WireGuard endpoint, public key or empty pool")
	}
	addresses, egress := map[string]bool{}, map[string]bool{}
	for _, slot := range g.Slots {
		ip, err := netip.ParseAddr(slot.Address)
		if err != nil || !ip.Is4() || !ip.IsPrivate() || addresses[slot.Address] || egress[slot.Egress] || (!demo && !PublicIPv4(slot.Egress)) {
			return fmt.Errorf("invalid or duplicate allocation %q", slot.Address)
		}
		addresses[slot.Address], egress[slot.Egress] = true, true
	}
	return nil
}

func PublicIPv4(value string) bool {
	ip, err := netip.ParseAddr(value)
	if err != nil || !ip.Is4() || !ip.IsGlobalUnicast() || ip.IsPrivate() || ip.IsLinkLocalUnicast() {
		return false
	}
	for _, reserved := range []string{"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4"} {
		if netip.MustParsePrefix(reserved).Contains(ip) {
			return false
		}
	}
	return true
}

var versionPattern = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$`)
var checksumPattern = regexp.MustCompile(`^[0-9a-f]{64}$`)

func (r Release) Validate() error {
	if !versionPattern.MatchString(r.Version) || !versionPattern.MatchString(r.ClaudeVersion) {
		return errors.New("release versions must be pinned")
	}
	for platform, build := range r.Builds {
		if Platforms[platform] == "" || !httpsLink(build.Download) || !checksumPattern.MatchString(build.SHA256) {
			return errors.New("invalid platform build, URL or checksum")
		}
	}
	if r.Download != "" {
		if !httpsLink(r.Download) || !checksumPattern.MatchString(r.SHA256) {
			return errors.New("distribution requires an HTTPS URL and SHA-256")
		}
	}
	if r.PromoTitle != "" || r.PromoURL != "" {
		if r.PromoTitle == "" || len(r.PromoTitle) > 160 || !httpsLink(r.PromoURL) {
			return errors.New("promotion requires a label and an HTTPS URL")
		}
	}
	return nil
}

func httpsLink(value string) bool {
	u, err := url.Parse(value)
	return err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil
}
