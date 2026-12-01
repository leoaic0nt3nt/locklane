package access

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	_ "embed"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

//go:embed access.css
var pageStyle string

type PeerControl interface {
	Allow(context.Context, string, string, time.Duration) error
	Remove(context.Context, string, string) error
}

type Grant struct {
	ID        string    `json:"id"`
	Label     string    `json:"label"`
	CodeHash  string    `json:"code_hash"`
	PublicKey string    `json:"public_key,omitempty"`
	Slot      Slot      `json:"slot"`
	Expires   time.Time `json:"expires"`
	LastSeen  time.Time `json:"last_seen,omitempty"`
	Sessions  int       `json:"sessions"`
	Revoked   bool      `json:"revoked"`
}

type Service struct {
	mu         sync.Mutex
	path       string
	gateway    Gateway
	release    Release
	secret     []byte
	admin      string
	peers      PeerControl
	grants     map[string]Grant
	now        func() time.Time
	orders     map[string]Order
	sales      *checkout
	paymentsMu sync.Mutex
}

func NewService(path string, gateway Gateway, release Release, secret []byte, admin string, peers PeerControl) (*Service, error) {
	if len(secret) < 32 || len(admin) < 24 || peers == nil {
		return nil, errors.New("service requires independent secrets and a gateway controller")
	}
	if err := release.Validate(); err != nil {
		return nil, err
	}
	s := &Service{path: path, gateway: gateway, release: release, secret: secret, admin: admin, peers: peers, now: time.Now, grants: map[string]Grant{}, orders: map[string]Order{}}
	data, err := os.ReadFile(path)
	if err == nil {
		var db struct {
			Format int              `json:"format"`
			Grants map[string]Grant `json:"grants"`
			Orders map[string]Order `json:"orders"`
		}
		if err = json.Unmarshal(data, &db); err == nil {
			switch db.Format {
			case 0:
				err = json.Unmarshal(data, &s.grants)
			case 1:
				if db.Grants == nil || db.Orders == nil {
					return nil, errors.New("incomplete access database")
				}
				s.grants, s.orders = db.Grants, db.Orders
			default:
				return nil, errors.New("unsupported access database version")
			}
		}
	} else if errors.Is(err, os.ErrNotExist) {
		err = nil
	}
	if err != nil || s.grants == nil {
		return nil, fmt.Errorf("cannot read license database: %w", err)
	}
	return s, nil
}

func randomText(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return base64.RawURLEncoding.EncodeToString(b)
}

func digest(value string) string {
	sum := sha256.Sum256([]byte(value))
	return hex.EncodeToString(sum[:])
}

func (s *Service) save(g Grant) error { return s.commit(&g, nil) }

// Update the license and the payment ledger in one rename. Legacy files are
// migrated on first write. Roll back memory if the snapshot could not be saved.
func (s *Service) commit(g *Grant, o *Order) error {
	var oldGrant Grant
	var oldOrder Order
	var hadGrant, hadOrder bool
	if g != nil {
		oldGrant, hadGrant = s.grants[g.ID]
		s.grants[g.ID] = *g
	}
	if o != nil {
		oldOrder, hadOrder = s.orders[o.ID]
		s.orders[o.ID] = *o
	}
	data, err := json.Marshal(struct {
		Format int              `json:"format"`
		Grants map[string]Grant `json:"grants"`
		Orders map[string]Order `json:"orders"`
	}{1, s.grants, s.orders})
	if err == nil {
		err = writeAtomic(s.path, data)
	}
	if err != nil {
		if g != nil {
			if hadGrant {
				s.grants[g.ID] = oldGrant
			} else {
				delete(s.grants, g.ID)
			}
		}
		if o != nil {
			if hadOrder {
				s.orders[o.ID] = oldOrder
			} else {
				delete(s.orders, o.ID)
			}
		}
	}
	return err
}

func writeAtomic(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".access-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(data); err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func (s *Service) token(g Grant) string {
	h := hmac.New(sha256.New, s.secret)
	fmt.Fprintf(h, "%s:%s", g.ID, g.PublicKey)
	return g.ID + "." + base64.RawURLEncoding.EncodeToString(h.Sum(nil))
}

func (s *Service) issue(label string, days int) (Grant, string, error) {
	if days < 1 || days > 366 || len(label) > 120 {
		return Grant{}, "", errors.New("укажи срок от 1 до 366 дней")
	}
	slot, err := s.freeSlot()
	if err != nil {
		return Grant{}, "", err
	}
	code := randomText(24)
	g := Grant{ID: randomText(9), Label: label, CodeHash: digest(code), Slot: slot, Expires: s.now().UTC().AddDate(0, 0, days)}
	return g, code, s.save(g)
}

// Called with mu held. Expired devices must lose their old peer before reuse.
func (s *Service) freeSlot() (Slot, error) {
	for _, slot := range s.gateway.Slots {
		used := false
		for _, o := range s.orders {
			if o.State == "reserved" && o.Slot.Address == slot.Address {
				used = true
				break
			}
		}
		if used {
			continue
		}
		for _, g := range s.grants {
			if g.Slot.Address == slot.Address && !g.Revoked && g.Expires.After(s.now()) {
				used = true
				break
			}
		}
		if used {
			continue
		}
		for _, g := range s.grants {
			if g.Slot.Address != slot.Address {
				continue
			}
			// A revoked peer may have survived an earlier controller failure.
			if g.PublicKey != "" {
				ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
				err := s.peers.Remove(ctx, g.PublicKey, g.Slot.Address)
				cancel()
				if err != nil {
					return Slot{}, errors.New("не удалось освободить адрес на шлюзе")
				}
			}
			if !g.Revoked || g.PublicKey != "" {
				g.PublicKey = ""
				g.Revoked = true
				if err := s.save(g); err != nil {
					return Slot{}, err
				}
			}
		}
		return slot, nil
	}
	return Slot{}, errSoldOut
}

func (s *Service) renew(ctx context.Context, g Grant, addSession bool) (Lease, error) {
	now := s.now().UTC()
	if g.Revoked || g.PublicKey == "" || !g.Expires.After(now) {
		return Lease{}, errors.New("доступ закончился или отозван")
	}
	until := now.Add(LeaseWindow)
	if g.Expires.Before(until) {
		until = g.Expires
	}
	if err := s.peers.Allow(ctx, g.PublicKey, g.Slot.Address, until.Sub(s.now())); err != nil {
		return Lease{}, fmt.Errorf("шлюз не выдал доступ: %w", err)
	}
	if addSession {
		g.Sessions++
	}
	// Avoid disk writes on every heartbeat while still showing recent activity.
	if addSession || now.Sub(g.LastSeen) >= time.Minute || g.LastSeen.IsZero() {
		g.LastSeen = now
		if err := s.save(g); err != nil {
			return Lease{}, err
		}
	}
	_, preview := s.peers.(PreviewPeers)
	shopURL := ""
	if s.sales != nil {
		shopURL = s.sales.conf.Origin + "/buy"
	}
	return Lease{ShopURL: shopURL, Preview: preview, Grant: g.ID, Endpoint: s.gateway.Endpoint, ServerKey: s.gateway.PublicKey,
		Address: g.Slot.Address, Egress: g.Slot.Egress, Until: until, Expires: g.Expires}, nil
}

func decode(w http.ResponseWriter, r *http.Request, target any) error {
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192))
	d.DisallowUnknownFields()
	if err := d.Decode(target); err != nil {
		return err
	}
	if d.Decode(new(any)) != io.EOF {
		return errors.New("invalid request")
	}
	return nil
}

func respond(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
func bad(w http.ResponseWriter, status int, msg string) {
	respond(w, status, map[string]string{"error": msg})
}

func (s *Service) Handler() http.Handler {
	mux := http.NewServeMux()
	if s.sales != nil {
		s.checkoutRoutes(mux)
	}
	mux.HandleFunc("GET /access.css", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		_, _ = io.WriteString(w, pageStyle)
	})
	mux.HandleFunc("GET /v1/release", s.releaseInfo)
	mux.HandleFunc("GET /download", s.download)
	mux.HandleFunc("POST /download", s.download)
	mux.HandleFunc("POST /v1/activate", s.activate)
	mux.HandleFunc("POST /v1/lease", s.lease)
	mux.HandleFunc("POST /v1/session", s.lease)
	mux.HandleFunc("GET /admin", s.authorize(s.adminPage))
	mux.HandleFunc("POST /admin", s.authorize(s.adminAction))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
		mux.ServeHTTP(w, r)
	})
}

func (s *Service) activate(w http.ResponseWriter, r *http.Request) {
	var request struct {
		Code      string `json:"code"`
		PublicKey string `json:"public_key"`
	}
	if decode(w, r, &request) != nil || !ValidKey(request.PublicKey) {
		bad(w, 400, "недопустимый ключ устройства")
		return
	}
	key := digest(strings.TrimSpace(request.Code))
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, g := range s.grants {
		if subtle.ConstantTimeCompare([]byte(g.CodeHash), []byte(key)) != 1 {
			continue
		}
		if g.Revoked || !g.Expires.After(s.now()) || (g.PublicKey != "" && g.PublicKey != request.PublicKey) {
			bad(w, 403, "код недействителен или уже привязан")
			return
		}
		if g.PublicKey == "" {
			g.PublicKey = request.PublicKey
			for _, existing := range s.grants {
				if existing.ID != g.ID && existing.PublicKey == g.PublicKey {
					bad(w, 409, "устройство уже привязано")
					return
				}
			}
			if err := s.save(g); err != nil {
				bad(w, 500, "не удалось сохранить активацию")
				return
			}
		}
		lease, err := s.renew(r.Context(), g, false)
		if err != nil {
			bad(w, 503, "шлюз временно недоступен")
			return
		}
		lease.Token = s.token(g)
		respond(w, 200, lease)
		return
	}
	bad(w, 403, "код недействителен или уже привязан")
}

func (s *Service) lease(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	id, _, _ := strings.Cut(token, ".")
	s.mu.Lock()
	defer s.mu.Unlock()
	g, exists := s.grants[id]
	if !exists || g.PublicKey == "" || g.Revoked || !g.Expires.After(s.now()) || !hmac.Equal([]byte(token), []byte(s.token(g))) {
		bad(w, 403, "доступ закончился или отозван")
		return
	}
	value, err := s.renew(r.Context(), g, r.URL.Path == "/v1/session")
	if err != nil {
		bad(w, 503, "шлюз временно недоступен")
		return
	}
	respond(w, 200, value)
}
