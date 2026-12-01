package access

import (
	"crypto/subtle"
	"html/template"
	"net/http"
	"strings"
)

var downloadPage = template.Must(template.New("download").Funcs(template.FuncMap{"platformName": func(k string) string { return Platforms[k] }}).Parse(`<!doctype html>
<html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Скачать Locklane</title><link rel="stylesheet" href="/access.css"><header>Locklane<span>Managed</span></header><main class="download"><h1>Скачать Locklane</h1>
{{if .Builds}}<p>Выбери сборку для своего компьютера.</p>{{range $platform, $build := .Builds}}<p><a href="{{$build.Download}}" rel="noreferrer">Скачать · {{platformName $platform}}</a><br><small>SHA-256 <code>{{$build.SHA256}}</code></small></p>{{end}}
{{else if .Download}}<p><a href="{{.Download}}" rel="noreferrer">Скачать сборку {{.Version}}</a></p><p>SHA-256 <code>{{.SHA256}}</code></p>
{{else}}{{if .Message}}<p role="status">{{.Message}}</p>{{end}}
<form method="post"><label for="code">Код из покупки</label>
<input id="code" name="code" type="password" maxlength="160" minlength="12" required autocomplete="off">
<button type="submit">Получить ссылку</button></form>
{{end}}</main></html>`))

func (s *Service) download(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	if r.Method == "POST" {
		r.Body = http.MaxBytesReader(w, r.Body, 8192)
		if r.ParseForm() == nil {
			key := digest(strings.TrimSpace(r.PostForm.Get("code")))
			s.mu.Lock()
			defer s.mu.Unlock()
			for _, g := range s.grants {
				if subtle.ConstantTimeCompare([]byte(key), []byte(g.CodeHash)) == 1 && !g.Revoked && g.Expires.After(s.now()) {
					if s.release.Download != "" || len(s.release.Builds) > 0 {
						_ = downloadPage.Execute(w, s.release)
						return
					}
					_ = downloadPage.Execute(w, map[string]string{"Message": "Сборка ещё не опубликована."})
					return
				}
			}
		}
		w.WriteHeader(http.StatusForbidden)
		_ = downloadPage.Execute(w, map[string]string{"Message": "Код недействителен или срок доступа закончился."})
		return
	}
	_ = downloadPage.Execute(w, map[string]string{})
}

func (s *Service) releaseInfo(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimPrefix(r.Header.Get("Authorization"), "Bearer ")
	id, _, _ := strings.Cut(token, ".")
	s.mu.Lock()
	defer s.mu.Unlock()
	release := s.release
	g, exists := s.grants[id]
	if !exists || g.PublicKey == "" || g.Revoked || !g.Expires.After(s.now()) ||
		subtle.ConstantTimeCompare([]byte(token), []byte(s.token(g))) != 1 {
		release.Download, release.SHA256 = "", ""
		release.Builds = nil
	}
	respond(w, http.StatusOK, release)
}
