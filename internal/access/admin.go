package access

import (
	"context"
	"crypto/subtle"
	"html/template"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"
)

var page = template.Must(template.New("admin").Parse(`<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Locklane · Доступы</title><link rel="stylesheet" href="/access.css"><header>Locklane<span>Managed</span></header><main><h1>Доступы Locklane</h1>
<p>Выдано {{.Total}} · Действует {{.Active}} · Занято IP {{.Occupied}} из {{.Capacity}}</p>
{{if .Message}}<p role="status">{{.Message}}</p>{{end}}
{{if .Code}}<p>Код для клиента <strong><code>{{.Code}}</code></strong>. Скопируй его сейчас.</p>{{end}}
<h2>Выдать доступ</h2><form method="post"><input type="hidden" name="csrf" value="{{.CSRF}}">
<fieldset><label>Имя клиента<input name="label" maxlength="120" required></label>
<label>Срок в днях<input name="days" type="number" min="1" max="366" value="30" required></label>
<button name="action" value="issue">Создать код</button></fieldset></form>
{{if .Orders}}<h2>Заказы</h2><div class="data"><table><thead><tr><th>Заказ</th><th>Создан</th><th>Сумма</th><th>Состояние</th><th>Платёж ЮKassa</th></tr></thead><tbody>{{range .Orders}}<tr><td>{{.Number}}</td><td>{{.When}}</td><td>{{.Price}} ₽</td><td>{{.State}}</td><td>{{.Payment}}</td></tr>{{end}}</tbody></table></div>{{end}}
<h2>Подписки</h2><div class="data"><table><thead><tr><th>Клиент</th><th>Статичный IP</th><th>Действует до</th><th>Допуски к запуску</th><th>Активность</th><th>Действия</th></tr></thead><tbody>
{{range .Rows}}<tr><td>{{.Label}}<br><small>{{.State}}</small></td><td>{{.IP}}</td><td>{{.Expires}}</td><td>{{.Sessions}}</td><td>{{.LastSeen}}</td><td>{{if not .Revoked}}
<form method="post"><input type="hidden" name="csrf" value="{{$.CSRF}}"><input type="hidden" name="id" value="{{.ID}}">
<input type="number" name="days" min="1" max="366" value="30" aria-label="Дней продления">
<button name="action" value="extend">Продлить</button><button name="action" value="revoke" formnovalidate>Отозвать</button></form>
{{end}}</td></tr>{{else}}<tr><td colspan="6">Кодов пока нет.</td></tr>{{end}}
</tbody></table></div></main></html>`))

func (s *Service) authorize(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, password, ok := r.BasicAuth()
		if !ok || user != "admin" || subtle.ConstantTimeCompare([]byte(digest(password)), []byte(digest(s.admin))) != 1 {
			w.Header().Set("WWW-Authenticate", `Basic realm="Locklane", charset="UTF-8"`)
			http.Error(w, "Требуется вход администратора", 401)
			return
		}
		next(w, r)
	}
}

func (s *Service) csrf() string { return digest("admin-form:" + s.admin) }

func (s *Service) adminPage(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.render(w, "", "")
}

func (s *Service) adminAction(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, 8192)
	if r.ParseForm() != nil || subtle.ConstantTimeCompare([]byte(r.PostForm.Get("csrf")), []byte(s.csrf())) != 1 {
		http.Error(w, "Форма устарела", 403)
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	days, _ := strconv.Atoi(r.PostForm.Get("days"))
	var message, code string
	switch r.PostForm.Get("action") {
	case "issue":
		_, value, err := s.issue(strings.TrimSpace(r.PostForm.Get("label")), days)
		if err != nil {
			message = err.Error()
		} else {
			code = value
			message = "Доступ выдан."
		}
	case "extend", "revoke":
		g, exists := s.grants[r.PostForm.Get("id")]
		if !exists || g.Revoked {
			message = "Доступ уже отозван или не найден."
			break
		}
		if r.PostForm.Get("action") == "extend" {
			if days < 1 || days > 366 {
				message = "Укажи срок от 1 до 366 дней."
				break
			}
			base := g.Expires
			if base.Before(s.now()) {
				base = s.now().UTC()
			}
			g.Expires = base.AddDate(0, 0, days)
			if err := s.save(g); err != nil {
				message = "Не удалось сохранить продление."
			} else {
				message = "Доступ продлён."
			}
			break
		}
		g.Revoked = true
		if err := s.save(g); err != nil {
			message = "Не удалось сохранить отзыв."
			break
		}
		message = "Доступ отозван."
		if g.PublicKey != "" {
			ctx, cancel := context.WithTimeout(r.Context(), 8*time.Second)
			err := s.peers.Remove(ctx, g.PublicKey, g.Slot.Address)
			cancel()
			if err != nil {
				message = "Доступ отозван. Шлюз закроет трафик по истечении действующей аренды."
			}
		}
	default:
		message = "Неизвестное действие."
	}
	s.render(w, message, code)
}

func (s *Service) render(w http.ResponseWriter, message, code string) {
	type row struct {
		ID, Label, State, IP, Expires, LastSeen string
		Sessions                                int
		Revoked                                 bool
	}
	rows := make([]row, 0, len(s.grants))
	active, occupied := 0, 0
	for _, g := range s.grants {
		state := "Действует"
		if !g.Expires.After(s.now()) {
			state = "Истёк"
		} else if !g.Revoked {
			active++
		}
		if g.Revoked {
			state = "Отозван"
		} else {
			occupied++
		}
		lastSeen := "—"
		if !g.LastSeen.IsZero() {
			lastSeen = g.LastSeen.Format("02.01.2006 15:04 UTC")
		}
		rows = append(rows, row{g.ID, g.Label, state, g.Slot.Egress, g.Expires.Format("02.01.2006 15:04 UTC"), lastSeen, g.Sessions, g.Revoked})
	}
	sort.Slice(rows, func(i, j int) bool {
		return rows[i].Label < rows[j].Label || (rows[i].Label == rows[j].Label && rows[i].ID < rows[j].ID)
	})
	type purchaseRow struct {
		Number, When, State, Payment string
		Price                        int
	}
	var orders []purchaseRow
	if s.sales != nil {
		states := map[string]string{"pending": "Ожидает", "reserved": "IP зарезервирован", "paid": "Оплачен", "canceled": "Отменён", "canceling": "Отмена", "refunded": "Возвращён", "returning": "Возврат"}
		for _, o := range s.orders {
			status := states[o.State]
			if o.State == "paid" && o.RefundedValue != "" && o.RefundedValue != "0.00" {
				status += " · возврат " + o.RefundedValue + " ₽"
			}
			orders = append(orders, purchaseRow{o.ID[:10], o.Created.UTC().Format("2006-01-02 15:04"), status, o.Payment, o.Price})
		}
		sort.Slice(orders, func(i, j int) bool { return orders[i].When > orders[j].When })
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_ = page.Execute(w, map[string]any{"Rows": rows, "Orders": orders, "CSRF": s.csrf(), "Message": message, "Code": code, "Capacity": len(s.gateway.Slots), "Total": len(rows), "Active": active, "Occupied": occupied})
}
