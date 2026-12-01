package access

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

// This server runs both the live HTTP contract and the delayed-capture race.
// Its merchant and all card confirmations are local test fixtures.
type mockShop struct {
	payments          map[string]payment
	created           map[string]string
	captures, cancels int
	dropCapture       bool
}

func (m *mockShop) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	user, pass, _ := r.BasicAuth()
	if user != "12345" || pass != "test-key" {
		http.Error(w, "auth", 401)
		return
	}
	bits := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	if r.Method == "POST" && r.Header.Get("Idempotence-Key") == "" {
		http.Error(w, "idempotence required", 400)
		return
	}
	if r.Method == "POST" && len(bits) == 1 && bits[0] == "payments" {
		var body struct {
			Amount   money
			Capture  *bool
			Metadata struct {
				Order string `json:"locklane_order"`
			}
			Receipt struct {
				Customer struct{ Email string }
				Items    []map[string]any
			}
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.Capture == nil || *body.Capture || body.Receipt.Customer.Email == "" || len(body.Receipt.Items) != 1 || body.Metadata.Order == "" {
			http.Error(w, "invalid request", 400)
			return
		}
		id := m.created[body.Metadata.Order]
		if id == "" {
			id = fmt.Sprintf("demo-pay-%04d", len(m.payments))
			p := payment{ID: id, Status: "pending", Test: true, Amount: body.Amount}
			p.Metadata.Order = body.Metadata.Order
			p.Recipient.Account = user
			p.Confirmation.URL = "https://pay.example/checkout/" + id
			m.created[body.Metadata.Order] = id
			m.payments[id] = p
		}
		_ = json.NewEncoder(w).Encode(m.payments[id])
		return
	}
	if len(bits) == 1 && bits[0] == "refunds" {
		var v struct {
			PaymentID string `json:"payment_id"`
			Amount    money
			Receipt   struct{ Items []map[string]any }
		}
		_ = json.NewDecoder(r.Body).Decode(&v)
		p, ok := m.payments[v.PaymentID]
		if !ok || v.Amount != p.Amount || len(v.Receipt.Items) != 1 {
			http.Error(w, "invalid refund", 400)
			return
		}
		p.Refunded = p.Amount
		m.payments[p.ID] = p
		_ = json.NewEncoder(w).Encode(map[string]string{"id": "refund-01", "status": "succeeded"})
		return
	}
	if len(bits) < 2 {
		http.NotFound(w, r)
		return
	}
	p, ok := m.payments[bits[1]]
	if !ok {
		http.NotFound(w, r)
		return
	}
	if len(bits) == 3 {
		switch bits[2] {
		case "capture":
			m.captures++
			p.Status = "succeeded"
			p.Paid = true
		case "cancel":
			m.cancels++
			p.Status = "canceled"
		default:
			http.NotFound(w, r)
			return
		}
		m.payments[p.ID] = p
		if bits[2] == "capture" && m.dropCapture {
			m.dropCapture = false
			http.Error(w, "lost response", 503)
			return
		}
	}
	_ = json.NewEncoder(w).Encode(p)
}
func TestCheckoutThroughStorefront(t *testing.T) {
	m := &mockShop{payments: map[string]payment{}, created: map[string]string{}}
	upstream := httptest.NewServer(m)
	defer upstream.Close()
	gateway := Gateway{"127.0.0.1:51820", key(1), []Slot{{"10.2.0.2", "203.0.113.8"}}}
	release := Release{Version: "0.3.0-beta.2", ClaudeVersion: "2.1.333", Builds: map[string]Build{"windows-amd64": {"https://files.example/locklane.zip", strings.Repeat("a", 64)}}}
	db := filepath.Join(t.TempDir(), "licenses.json")
	// Verify first write can migrate an existing grants-only database.
	if err := os.WriteFile(db, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	pass := strings.Repeat("k", 32)
	now := time.Now().UTC()
	shopConfig := BillingConfig{"https://pilot.example", 2490, 1, 0, true}
	setup := func() *Service {
		s, err := NewService(db, gateway, release, []byte(pass), pass, PreviewPeers{})
		if err != nil {
			t.Fatal(err)
		}
		s.now = func() time.Time { return now }
		if err = s.EnableCheckout(shopConfig, "12345", "test-key"); err != nil {
			t.Fatal(err)
		}
		s.sales.endpoint = upstream.URL
		return s
	}
	s := setup()
	call := func(method, path string, body io.Reader, headers map[string]string, cookie *http.Cookie) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://pilot.example"+path, body)
		for k, v := range headers {
			r.Header.Set(k, v)
		}
		if cookie != nil {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		s.Handler().ServeHTTP(w, r)
		return w
	}
	formHeaders := map[string]string{"Origin": shopConfig.Origin, "Content-Type": "application/x-www-form-urlencoded"}
	match := func(pattern, html string) string {
		t.Helper()
		m := regexp.MustCompile(pattern).FindStringSubmatch(html)
		if len(m) < 2 {
			t.Fatalf("missing field %s", pattern)
		}
		return m[1]
	}
	newOrder := func(renew string) (string, *http.Cookie, string) {
		form := call("GET", "/buy", nil, nil, nil)
		secret := match(`name="key" value="([^"]+)"`, form.Body.String())
		data := url.Values{"key": {secret}, "email": {"buyer@example.test"}, "eligible": {"yes"}, "renew": {renew}}.Encode()
		w := call("POST", "/buy", strings.NewReader(data), formHeaders, nil)
		if w.Code != 303 {
			t.Fatalf("new order %d", w.Code)
		}
		path := w.Header().Get("Location")
		cookie := w.Result().Cookies()[0]
		if !cookie.Secure || !cookie.HttpOnly || call("GET", path, nil, nil, nil).Code != 404 {
			t.Fatal("public receipt")
		}
		retry := call("POST", "/buy", strings.NewReader(data), formHeaders, nil)
		if retry.Header().Get("Location") != path {
			t.Fatal("duplicate order")
		}
		page := call("GET", path, nil, nil, cookie)
		if !strings.Contains(page.Body.String(), "https://pay.example/checkout/") {
			t.Fatal("missing hosted checkout")
		}
		return strings.TrimPrefix(path, "/orders/"), cookie, secret
	}
	hook := func(o Order, event string) int {
		body := fmt.Sprintf(`{"event":%q,"object":{"id":%q,"status":"succeeded","paid":true}}`, event, o.Payment)
		return call("POST", "/payments/yookassa", strings.NewReader(body), nil, nil).Code
	}
	authorize := func(id string) Order {
		o, _ := s.readOrder(id)
		p := m.payments[o.Payment]
		p.Status = "waiting_for_capture"
		m.payments[p.ID] = p
		return o
	}
	id, cookie, secret := newOrder("")
	o, _ := s.readOrder(id)
	if hook(o, "payment.succeeded") != 200 || len(s.grants) != 0 {
		t.Fatal("notification alone authorized a grant")
	}
	// The provider may accept a capture even if the response goes missing.
	authorize(id)
	m.dropCapture = true
	if hook(o, "payment.waiting_for_capture") != 503 {
		t.Fatal("capture error hidden")
	}
	s = setup()
	if err := s.syncPayment(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	o, _ = s.readOrder(id)
	if o.State != "paid" || len(s.grants) != 1 || !o.Until.Equal(now.Add(30*24*time.Hour)) || m.captures != 1 {
		t.Fatal("payment was not applied exactly once after restart")
	}
	var wg sync.WaitGroup
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if hook(o, "payment.succeeded") != 200 {
				t.Error("redelivery failed")
			}
		}()
	}
	wg.Wait()
	page := call("GET", "/orders/"+id, nil, nil, cookie)
	code := s.signed("activation", id)
	if !strings.Contains(page.Body.String(), code) {
		t.Fatal("missing activation code")
	}
	restore := call("POST", "/buy/restore", strings.NewReader(url.Values{"key": {secret}}.Encode()), formHeaders, nil)
	if restore.Code != 303 || restore.Header().Get("Location") != "/orders/"+id {
		t.Fatal("cannot restore order")
	}
	device := fmt.Sprintf(`{"code":%q,"public_key":%q}`, code, key(2))
	deviceResult := call("POST", "/v1/activate", strings.NewReader(device), nil, nil)
	var lease Lease
	_ = json.Unmarshal(deviceResult.Body.Bytes(), &lease)
	if deviceResult.Code != 200 || lease.Token == "" || lease.Egress != gateway.Slots[0].Egress {
		t.Fatal("issued code cannot activate launcher")
	}
	download := call("POST", "/download", strings.NewReader(url.Values{"code": {code}}.Encode()), formHeaders, nil)
	if download.Code != 200 || !strings.Contains(download.Body.String(), "https://files.example/locklane.zip") {
		t.Fatal("missing download")
	}
	// Capacity is assigned on payment authorization, never on a checkout visit.
	other, _, _ := newOrder("")
	sold := authorize(other)
	if hook(sold, "payment.waiting_for_capture") != 200 || m.cancels != 1 || m.captures != 1 {
		t.Fatal("sold out order was charged")
	}
	now = now.Add(24 * time.Hour)
	renew, _, _ := newOrder(code)
	extension := authorize(renew)
	if hook(extension, "payment.waiting_for_capture") != 200 {
		t.Fatal("renew failed")
	}
	g := s.grants[o.Grant]
	if !g.Expires.Equal(o.Until.AddDate(0, 0, 30)) || len(s.grants) != 1 || g.Slot != o.Slot {
		t.Fatal("renew changed device/IP or days")
	}
	// A manually captured payment without remaining capacity must reverse itself.
	extra, _, _ := newOrder("")
	extraOrder, _ := s.readOrder(extra)
	manual := m.payments[extraOrder.Payment]
	manual.Status = "succeeded"
	manual.Paid = true
	m.payments[manual.ID] = manual
	if hook(extraOrder, "payment.succeeded") != 200 || m.payments[manual.ID].Refunded != manual.Amount {
		t.Fatal("captured excess payment not returned")
	}
	if err := s.syncPayment(context.Background(), extra); err != nil {
		t.Fatal(err)
	}
	extraOrder, _ = s.readOrder(extra)
	if extraOrder.State != "refunded" {
		t.Fatal("refund unresolved")
	}
	// Mismatched financial fields never settle a payment.
	invalid, _, _ := newOrder(code)
	badOrder := authorize(invalid)
	p := m.payments[badOrder.Payment]
	p.Amount = money{"1.00", "RUB"}
	m.payments[p.ID] = p
	if hook(badOrder, "payment.waiting_for_capture") != 503 || m.captures != 2 {
		t.Fatal("wrong amount accepted")
	}
	rp := m.payments[extension.Payment]
	rp.Refunded = rp.Amount
	m.payments[rp.ID] = rp
	refund := fmt.Sprintf(`{"event":"refund.succeeded","object":{"id":"refund-01","payment_id":%q}}`, rp.ID)
	for i := 0; i < 2; i++ {
		if call("POST", "/payments/yookassa", strings.NewReader(refund), nil, nil).Code != 200 {
			t.Fatal("refund")
		}
	}
	if !s.grants[o.Grant].Expires.Equal(o.Until) {
		t.Fatal("renewal refund did not restore original expiry")
	}
	now = o.Until
	auth := map[string]string{"Authorization": "Bearer " + lease.Token}
	if call("POST", "/v1/lease", nil, auth, nil).Code != 403 {
		t.Fatal("access after expiry")
	}
	fresh, _, _ := newOrder("")
	freshOrder := authorize(fresh)
	if hook(freshOrder, "payment.waiting_for_capture") != 200 || !s.grants[o.Grant].Revoked {
		t.Fatal("expired IP was not safely reclaimed")
	}
}
