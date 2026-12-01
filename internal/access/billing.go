package access

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"sort"
	"time"
)

// Buy and renew are explicit purchases. A reservation is made only after the
// card is authorized. Capture, gateway allocation and retries share this ledger.
type Order struct {
	Shop          string    `json:"shop"`
	Test          bool      `json:"test"`
	VerifiedAt    time.Time `json:"verified_at,omitempty"`
	RefundedValue string    `json:"refunded_value,omitempty"`
	ID            string    `json:"id"`
	Email         string    `json:"email,omitempty"`
	Price         int       `json:"price"`
	VATCode       int       `json:"vat_code"`
	TaxSystemCode int       `json:"tax_system_code,omitempty"`
	Created       time.Time `json:"created"`
	State         string    `json:"state"`
	Payment       string    `json:"payment,omitempty"`
	CheckoutURL   string    `json:"checkout_url,omitempty"`
	Renew         string    `json:"renew,omitempty"`
	Grant         string    `json:"grant,omitempty"`
	Slot          Slot      `json:"slot,omitempty"`
	From          time.Time `json:"from,omitempty"`
	Until         time.Time `json:"until,omitempty"`
}

var errSoldOut = errors.New("свободные IP закончились")

func (s *Service) signed(purpose, id string) string {
	h := hmac.New(sha256.New, s.secret)
	fmt.Fprintf(h, "%s:%s", purpose, id)
	return base64.RawURLEncoding.EncodeToString(h.Sum(nil))
}
func (s *Service) readOrder(id string) (Order, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	o, ok := s.orders[id]
	return o, ok
}

// All decisions that change slot ownership use the same lock as admin issuance.
func (s *Service) reserve(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	o := s.orders[id]
	if o.State != "pending" {
		return nil
	}
	if o.Renew != "" {
		g, ok := s.grants[o.Renew]
		if !ok || g.Revoked {
			o.State = "canceling"
		} else {
			o.Slot = g.Slot
			o.State = "reserved"
		}
	} else {
		slot, err := s.freeSlot()
		if err != nil && !errors.Is(err, errSoldOut) {
			return err
		}
		if err != nil {
			o.State = "canceling"
		} else {
			o.Slot = slot
			o.State = "reserved"
		}
	}
	return s.commit(nil, &o)
}
func (s *Service) deliver(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	o := s.orders[id]
	if o.State == "paid" || o.State == "refunded" {
		return nil
	}
	if o.State != "reserved" {
		return errors.New("successful payment requires a recorded IP reservation")
	}
	g := s.grants[o.Renew]
	if o.Renew != "" && (g.ID == "" || g.Revoked) {
		o.State = "returning"
		return s.commit(nil, &o)
	}
	if o.Renew == "" {
		g = Grant{ID: randomText(9), Label: "Заказ " + o.ID[:10], CodeHash: digest(s.signed("activation", id)), Slot: o.Slot}
	}
	start := s.now().UTC()
	if g.Expires.After(start) {
		start = g.Expires
	}
	o.From = start
	o.Until = start.AddDate(0, 0, 30)
	g.Expires = o.Until
	o.Grant = g.ID
	o.VerifiedAt = s.now().UTC()
	o.State = "paid"
	o.CheckoutURL = ""
	return s.commit(&g, &o)
}

// A refund only withdraws unused time. Renewals share one grant and the device
// stays bound to its IP. A duplicate provider event cannot subtract twice.
func (s *Service) recordRefund(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	o := s.orders[id]
	if o.State == "refunded" {
		return nil
	}
	g, exists := s.grants[o.Grant]
	var changed *Grant
	if o.State == "paid" && exists && !g.Revoked {
		now := s.now().UTC()
		start := o.From
		if now.After(start) {
			start = now
		}
		if o.Until.After(start) {
			adjustment := o.Until.Sub(start)
			// Future paid periods move forward with the entitlement's end.
			// Roll these changes back as a group if storing the refund fails.
			previous := map[string]Order{}
			for key, other := range s.orders {
				if other.ID != o.ID && other.State == "paid" && other.Grant == g.ID && !other.From.Before(o.Until) {
					previous[key] = other
					other.From = other.From.Add(-adjustment)
					other.Until = other.Until.Add(-adjustment)
					s.orders[key] = other
				}
			}
			g.Expires = g.Expires.Add(-adjustment)
			if g.Expires.Before(now) {
				g.Expires = now
			}
			changed = &g
			o.State = "refunded"
			o.CheckoutURL = ""
			if err := s.commit(changed, &o); err != nil {
				for key, other := range previous {
					s.orders[key] = other
				}
				return err
			}
			return nil
		}
	}
	o.State = "refunded"
	o.CheckoutURL = ""
	return s.commit(changed, &o)
}
func (s *Service) syncPayment(ctx context.Context, id string) error {
	// Serialize provider transitions, but never block device heartbeat requests
	// on upstream HTTP. No external operation holds the license-store mutex.
	s.paymentsMu.Lock()
	defer s.paymentsMu.Unlock()
	o, ok := s.readOrder(id)
	if !ok {
		return errors.New("unknown order")
	}
	if o.State == "refunded" || o.State == "canceled" {
		return nil
	}
	c := s.sales
	var p payment
	var err error
	if o.Payment == "" {
		// Provider idempotency is bounded to 24h. Never recreate an ambiguous old
		// payment; a verified webhook can still bind it by its immutable metadata.
		if s.now().Sub(o.Created) > 23*time.Hour {
			return errors.New("старый платёж требует сверки")
		}
		p, err = c.create(ctx, o)
	} else {
		err = c.api(ctx, "GET", "/payments/"+o.Payment, "", nil, &p)
	}
	if err != nil {
		return err
	}
	if !c.matches(o, p) {
		return errors.New("реквизиты платежа не совпали с заказом")
	}
	if o.Payment == "" || (p.Status == "pending" && o.CheckoutURL == "" && p.Confirmation.URL != "") {
		if p.Confirmation.URL != "" && !httpsLink(p.Confirmation.URL) {
			return errors.New("небезопасный адрес оплаты")
		}
		o.Payment = p.ID
		o.CheckoutURL = p.Confirmation.URL
		s.mu.Lock()
		err = s.commit(nil, &o)
		s.mu.Unlock()
		if err != nil {
			return err
		}
	}
	if p.Refunded == o.amount() {
		return s.recordRefund(id)
	}
	switch p.Status {
	case "pending":
		return nil
	case "canceled":
		if o.State == "paid" {
			return errors.New("unexpected canceled paid order")
		}
		o.State = "canceled"
		o.CheckoutURL = ""
		s.mu.Lock()
		defer s.mu.Unlock()
		return s.commit(nil, &o)
	case "waiting_for_capture":
		if err = s.reserve(id); err != nil {
			return err
		}
		o, _ = s.readOrder(id)
		op := "capture"
		body := map[string]any{"amount": o.amount()}
		if o.State == "canceling" {
			op = "cancel"
			body = map[string]any{}
		} else if o.State != "reserved" {
			return errors.New("unexpected authorization state")
		}
		var updated payment
		err = c.api(ctx, "POST", "/payments/"+p.ID+"/"+op, op+"-"+id, body, &updated)
		if err != nil {
			return err
		}
		if !c.matches(o, updated) {
			return errors.New("ответ подтверждения платежа не совпал с заказом")
		}
		if updated.Status == "succeeded" && updated.Paid && op == "capture" {
			return s.deliver(id)
		}
		if updated.Status == "canceled" {
			o.State = "canceled"
			o.CheckoutURL = ""
			s.mu.Lock()
			defer s.mu.Unlock()
			return s.commit(nil, &o)
		}
		return nil
	case "succeeded":
		if o.State == "paid" && p.Paid {
			// Recover from missed refund notifications without writing on every event.
			if s.now().Sub(o.VerifiedAt) < 24*time.Hour && o.RefundedValue == p.Refunded.Value {
				return nil
			}
			o.VerifiedAt = s.now().UTC()
			o.RefundedValue = p.Refunded.Value
			s.mu.Lock()
			defer s.mu.Unlock()
			return s.commit(nil, &o)
		}
		if !p.Paid {
			return errors.New("списание не подтверждено")
		}
		// A merchant can also capture in its dashboard. Reconcile such a
		// verified payment and return it automatically if capacity is gone.
		if o.State == "pending" {
			if err = s.reserve(id); err != nil {
				return err
			}
			o, _ = s.readOrder(id)
		}
		if o.State == "canceling" {
			o.State = "returning"
			s.mu.Lock()
			err = s.commit(nil, &o)
			s.mu.Unlock()
			if err != nil {
				return err
			}
		}
		if o.State == "returning" {
			var response struct{ ID string }
			return c.api(ctx, "POST", "/refunds", "refund-"+id, map[string]any{"payment_id": p.ID, "amount": o.amount(), "receipt": o.receipt()}, &response)
		}
		return s.deliver(id)
	default:
		return errors.New("неизвестный статус платежа")
	}
}
func (s *Service) RunBilling(ctx context.Context) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		s.mu.Lock()
		var ids []string
		for id, o := range s.orders {
			if (o.State == "paid" && s.now().Sub(o.VerifiedAt) >= 24*time.Hour && s.now().Before(o.Until.AddDate(0, 0, 180))) || o.State == "reserved" || o.State == "canceling" || o.State == "returning" || (o.State == "pending" && (o.Payment != "" || s.now().Sub(o.Created) < 23*time.Hour)) {
				ids = append(ids, id)
			}
		}
		s.mu.Unlock()
		sort.Strings(ids)
		for _, id := range ids {
			if ctx.Err() != nil {
				return
			}
			if err := s.syncPayment(ctx, id); err != nil {
				log.Printf("repeat payment reconciliation %s: %v", id, err)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
func (s *Service) paymentHook(w http.ResponseWriter, r *http.Request) {
	var e struct {
		Event  string
		Object struct {
			ID        string
			PaymentID string `json:"payment_id"`
			Metadata  struct {
				Order string `json:"locklane_order"`
			} `json:"metadata"`
		}
	}
	r.Body = http.MaxBytesReader(w, r.Body, 32768)
	if err := json.NewDecoder(r.Body).Decode(&e); err != nil {
		http.Error(w, "invalid", 400)
		return
	}
	pid := e.Object.ID
	switch e.Event {
	case "refund.succeeded":
		pid = e.Object.PaymentID
	case "payment.waiting_for_capture", "payment.succeeded", "payment.canceled":
	default:
		w.WriteHeader(200)
		return
	}
	if !providerID.MatchString(pid) {
		http.Error(w, "invalid", 400)
		return
	}
	// Never accept financial facts from the notification. Unknown objects cannot
	// reserve inventory. Lookup by processor ID normally avoids upstream traffic.
	s.mu.Lock()
	id := ""
	for _, o := range s.orders {
		if o.Payment == pid {
			id = o.ID
			break
		}
	}
	s.mu.Unlock()
	if id == "" {
		if _, known := s.readOrder(e.Object.Metadata.Order); !known || e.Event == "refund.succeeded" {
			w.WriteHeader(200)
			return
		}
		var p payment
		if err := s.sales.api(r.Context(), "GET", "/payments/"+pid, "", nil, &p); err != nil {
			http.Error(w, "retry", 503)
			return
		}
		s.mu.Lock()
		o, ok := s.orders[p.Metadata.Order]
		if !ok || !s.sales.matches(o, p) || p.ID != pid {
			s.mu.Unlock()
			w.WriteHeader(200)
			return
		}
		o.Payment = pid
		if o.CheckoutURL == "" && httpsLink(p.Confirmation.URL) {
			o.CheckoutURL = p.Confirmation.URL
		}
		err := s.commit(nil, &o)
		s.mu.Unlock()
		if err != nil {
			http.Error(w, "retry", 503)
			return
		}
		id = o.ID
	}
	if err := s.syncPayment(r.Context(), id); err != nil {
		http.Error(w, "retry", 503)
		return
	}
	w.WriteHeader(200)
}
