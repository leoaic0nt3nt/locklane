package access

import (
	"crypto/hmac"
	"html/template"
	"net/http"
	"net/mail"
	"regexp"
	"strings"
	"time"
)

const receiptCookie = "ll_receipt"

var receiptKey = regexp.MustCompile("^[A-Za-z0-9_-]{32}$")
var orderID = regexp.MustCompile("^[a-f0-9]{36}$")
var storefront = template.Must(template.New("buy").Parse(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Locklane · Подписка</title><link rel="stylesheet" href="/access.css"><header>Locklane<span>Managed</span></header><main class="download">
{{if .Form}}<h1>Locklane на 30 дней</h1><p>Изолированная рабочая среда и один закреплённый IPv4 для компьютера. Стоимость {{.Price}} ₽. Каждый следующий период оплачивается отдельно.</p>
<p>Для Claude требуется собственный аккаунт и доступ в стране использования. <a href="https://www.anthropic.com/legal/supported-regions" rel="noreferrer">Поддерживаемые регионы Anthropic</a></p>
<form action="/buy" method="post"><input type="hidden" name="key" value="{{.Key}}"><label>Email для чека<input type="email" name="email" maxlength="254" required autocomplete="email"></label><label>Код Locklane для продления, если уже есть<input name="renew" maxlength="160" type="password" autocomplete="off"></label>
<label><input name="eligible" type="checkbox" required value="yes"> Я могу пользоваться Claude по правилам Anthropic.</label>
<button>Оформить заказ за {{.Price}} ₽</button></form>
<details><summary>Вернуться к заказу</summary><form action="/buy/restore" method="post"><label>Ключ восстановления заказа<input name="key" type="password" required autocomplete="off"></label><button>Открыть заказ</button></form></details>
{{else}}<h1>{{.Title}}</h1><p role="status">{{.Message}}</p>
{{if .Recovery}}<p>Сохрани ключ восстановления. Он откроет этот заказ в другом браузере.</p><code>{{.Recovery}}</code>{{end}}
{{if .Pay}}<p><a href="{{.Pay}}" rel="noreferrer">Перейти к оплате {{.Price}} ₽</a></p>{{end}}
{{if .Code}}<p>Вставь этот код при первом запуске Locklane.</p><code>{{.Code}}</code>{{end}}
{{if .Download}}<p>Доступ оплачен до {{.Until}}. <a href="/download">Скачать лаунчер</a></p>{{end}}
{{if .Refresh}}<form method="get"><button>Проверить оплату</button></form>{{end}}<p><a href="/buy">К подписке</a></p>{{end}}</main></html>`))

type purchasePage struct {
	Form, Refresh, Download                         bool
	Key, Recovery, Title, Message, Pay, Code, Until string
	Price                                           int
}

func (s *Service) checkoutRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /buy", func(w http.ResponseWriter, _ *http.Request) {
		renderPurchase(w, purchasePage{Form: true, Price: s.sales.conf.PriceRUB, Key: randomText(24)})
	})
	mux.HandleFunc("POST /buy", s.buy)
	mux.HandleFunc("POST /buy/restore", s.restoreOrder)
	mux.HandleFunc("GET /orders/{id}", s.orderPage)
	mux.HandleFunc("POST /payments/yookassa", s.paymentHook)
}
func renderPurchase(w http.ResponseWriter, p purchasePage) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_ = storefront.Execute(w, p)
}
func (s *Service) checkoutForm(w http.ResponseWriter, r *http.Request) (string, string, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	if r.Header.Get("Origin") != s.sales.conf.Origin || r.ParseForm() != nil {
		http.Error(w, "Форма устарела. Открой страницу заказа снова.", 403)
		return "", "", false
	}
	key := r.PostForm.Get("key")
	if !receiptKey.MatchString(key) {
		http.Error(w, "Неверный ключ восстановления.", 400)
		return "", "", false
	}
	return key, digest(key)[:36], true
}
func rememberOrder(w http.ResponseWriter, id, key string) {
	http.SetCookie(w, &http.Cookie{Name: receiptCookie, Value: key, Path: "/orders/" + id, Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode, MaxAge: 90 * 86400})
}
func (s *Service) restoreOrder(w http.ResponseWriter, r *http.Request) {
	key, id, ok := s.checkoutForm(w, r)
	if !ok {
		return
	}
	if _, ok = s.readOrder(id); !ok {
		http.NotFound(w, r)
		return
	}
	rememberOrder(w, id, key)
	http.Redirect(w, r, "/orders/"+id, http.StatusSeeOther)
}
func (s *Service) buy(w http.ResponseWriter, r *http.Request) {
	key, id, ok := s.checkoutForm(w, r)
	if !ok {
		return
	}
	email := strings.TrimSpace(r.PostForm.Get("email"))
	addr, err := mail.ParseAddress(email)
	if err != nil || addr.Address != email || len(email) > 254 || r.PostForm.Get("eligible") != "yes" {
		http.Error(w, "Проверь email и условия использования.", 400)
		return
	}
	c := s.sales.conf
	s.mu.Lock()
	_, exists := s.orders[id]
	if !exists {
		o := Order{Shop: s.sales.shop, Test: c.Test, ID: id, Email: email, Price: c.PriceRUB, VATCode: c.VATCode, TaxSystemCode: c.TaxSystemCode, Created: s.now().UTC(), State: "pending"}
		renewal := strings.TrimSpace(r.PostForm.Get("renew"))
		if renewal != "" {
			hash := digest(renewal)
			for _, g := range s.grants {
				if !g.Revoked && hmac.Equal([]byte(g.CodeHash), []byte(hash)) {
					o.Renew = g.ID
					break
				}
			}
			if o.Renew == "" {
				s.mu.Unlock()
				http.Error(w, "Не удалось найти подписку для продления.", 400)
				return
			}
		}
		recent := 0
		for _, p := range s.orders {
			if s.now().Sub(p.Created) < time.Minute {
				recent++
			}
		}
		if recent >= 30 {
			s.mu.Unlock()
			w.Header().Set("Retry-After", "60")
			http.Error(w, "Повтори через минуту.", 429)
			return
		}
		err = s.commit(nil, &o)
	}
	s.mu.Unlock()
	if err != nil {
		http.Error(w, "Не удалось сохранить заказ.", 503)
		return
	}
	rememberOrder(w, id, key)
	http.Redirect(w, r, "/orders/"+id, http.StatusSeeOther)
}
func (s *Service) orderPage(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	cookie, err := r.Cookie(receiptCookie)
	if err != nil || !orderID.MatchString(id) || !receiptKey.MatchString(cookie.Value) || !hmac.Equal([]byte(id), []byte(digest(cookie.Value)[:36])) {
		http.NotFound(w, r)
		return
	}
	o, ok := s.readOrder(id)
	if !ok {
		http.NotFound(w, r)
		return
	}
	page := purchasePage{Price: o.Price, Title: "Заказ Locklane", Recovery: cookie.Value}
	if o.State != "paid" && o.State != "canceled" && o.State != "refunded" {
		if err := s.syncPayment(r.Context(), id); err != nil {
			page.Message = "Платёж пока не подтверждён. Сохрани ключ заказа и повтори проверку."
			page.Refresh = true
			renderPurchase(w, page)
			return
		}
		o, _ = s.readOrder(id)
	}
	switch o.State {
	case "paid":
		page.Title = "Оплата подтверждена"
		page.Download = true
		page.Until = o.Until.Format("02.01.2006 15:04 UTC")
		if o.Renew == "" {
			page.Code = s.signed("activation", id)
		} else {
			page.Message = "Твой прежний код продлён на 30 дней."
		}
	case "refunded":
		page.Title = "Возврат подтверждён"
	case "returning":
		page.Message = "Оформляем возврат."
		page.Refresh = true
	case "canceled", "canceling":
		page.Message = "Оплата отменена. Деньги за этот заказ не списаны."
	default:
		page.Pay = o.CheckoutURL
		page.Message = "После оплаты вернись сюда за кодом."
		page.Refresh = true
	}
	renderPurchase(w, page)
}
