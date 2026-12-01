package access

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Shop credentials stay server-side. The endpoint cannot be supplied by a webhook.
type BillingConfig struct {
	Origin        string `json:"origin"`
	PriceRUB      int    `json:"price_rub"`
	VATCode       int    `json:"vat_code"`
	TaxSystemCode int    `json:"tax_system_code,omitempty"`
	Test          bool   `json:"test"`
}
type checkout struct {
	conf                BillingConfig
	shop, key, endpoint string
	client              *http.Client
}
type money struct {
	Value    string `json:"value"`
	Currency string `json:"currency"`
}
type payment struct {
	ID       string `json:"id"`
	Status   string `json:"status"`
	Paid     bool   `json:"paid"`
	Test     bool   `json:"test"`
	Amount   money  `json:"amount"`
	Refunded money  `json:"refunded_amount"`
	Metadata struct {
		Order string `json:"locklane_order"`
	} `json:"metadata"`
	Recipient struct {
		Account string `json:"account_id"`
	} `json:"recipient"`
	Confirmation struct {
		URL string `json:"confirmation_url"`
	} `json:"confirmation"`
}

var providerID = regexp.MustCompile("^[A-Za-z0-9-]{8,64}$")

func (s *Service) EnableCheckout(c BillingConfig, shop, key string) error {
	u, err := url.Parse(c.Origin)
	_, preview := s.peers.(PreviewPeers)
	if err != nil || !httpsLink(c.Origin) || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || c.PriceRUB < 1 || c.PriceRUB > 100000 || c.VATCode < 1 || c.VATCode > 12 || c.TaxSystemCode < 0 || c.TaxSystemCode > 6 || strings.TrimSpace(shop) == "" || key == "" || (preview != c.Test) {
		return errors.New("invalid shop, receipt settings or public HTTPS origin; test payments require the inert preview gateway; a real gateway requires a live shop")
	}
	if !c.Test && len(s.release.Builds) == 0 {
		return errors.New("publish platform downloads before enabling live checkout")
	}
	for _, o := range s.orders {
		if o.Shop != shop || o.Test != c.Test {
			return errors.New("use a separate order database for each shop and payment mode")
		}
	}
	s.sales = &checkout{c, shop, key, "https://api.yookassa.ru/v3", &http.Client{Timeout: 7 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
	return nil
}
func (c *checkout) api(ctx context.Context, method, path, idem string, body any, resp any) error {
	var reader io.Reader
	if body != nil {
		buf, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(buf)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.endpoint+path, reader)
	if err != nil {
		return err
	}
	req.SetBasicAuth(c.shop, c.key)
	if method == "POST" {
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Idempotence-Key", idem)
	}
	res, err := c.client.Do(req)
	if err != nil {
		return errors.New("платёжный сервис временно недоступен")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 && res.StatusCode != 201 {
		return fmt.Errorf("платёжный сервис вернул HTTP %d", res.StatusCode)
	}
	return json.NewDecoder(io.LimitReader(res.Body, 65536)).Decode(resp)
}
func (o Order) receipt() map[string]any {
	receipt := map[string]any{"customer": map[string]string{"email": o.Email}, "items": []any{map[string]any{"description": "Locklane Managed, доступ на 30 дней", "quantity": "1.00", "amount": o.amount(), "vat_code": o.VATCode, "payment_mode": "full_payment", "payment_subject": "service"}}}
	if o.TaxSystemCode != 0 {
		receipt["tax_system_code"] = o.TaxSystemCode
	}
	return receipt
}
func (c *checkout) create(ctx context.Context, o Order) (payment, error) {
	var p payment
	body := map[string]any{"amount": o.amount(), "capture": false, "payment_method_data": map[string]string{"type": "bank_card"}, "confirmation": map[string]string{"type": "redirect", "return_url": c.conf.Origin + "/orders/" + o.ID}, "description": "Locklane Managed · 30 дней", "metadata": map[string]string{"locklane_order": o.ID}, "receipt": o.receipt()}
	err := c.api(ctx, "POST", "/payments", "new-"+o.ID, body, &p)
	return p, err
}
func (o Order) amount() money { return money{strconv.Itoa(o.Price) + ".00", "RUB"} }
func (c *checkout) matches(o Order, p payment) bool {
	return providerID.MatchString(p.ID) && (o.Payment == "" || o.Payment == p.ID) && o.ID == p.Metadata.Order && p.Amount == o.amount() && p.Recipient.Account == c.shop && p.Test == c.conf.Test
}
