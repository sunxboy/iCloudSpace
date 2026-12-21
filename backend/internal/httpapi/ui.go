package httpapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"html"
	"net/http"
	"path"
	"strings"
	"time"

	"icloudspace/internal/webassets"
)

var ErrUI = errors.New("httpapi: management assets or installed entry are invalid")

const ManagementUIPath = "/admin"

type ManagementUI struct {
	bundle   *webassets.Bundle
	entry    string
	index    []byte
	previous string
}

// NewManagementUI binds one built frontend to its installed entry. Neither API
// discovery nor cookies are inferred from the current browser pathname.
func NewManagementUI(directory, entry string) (*ManagementUI, error) {
	return NewManagementUIWithPrevious(directory, entry, "")
}

// NewManagementUIWithPrevious accepts one explicit navigation-only transition.
// It does not mount old APIs or authenticate an old session cookie.
func NewManagementUIWithPrevious(directory, entry, previous string) (*ManagementUI, error) {
	return NewManagementUIWithRecovery(directory, entry, previous, previous)
}

// NewManagementUIWithRecovery keeps one explicit old storage scope available
// after its navigation routes have been retired. No old API is mounted and no
// browser operation is replayed by publishing this recovery identity.
func NewManagementUIWithRecovery(directory, entry, previous, recovery string) (*ManagementUI, error) {
	if recovery == "" {
		recovery = previous
	}
	if !webassets.ValidEntry(entry) {
		return nil, ErrUI
	}
	for _, old := range []string{previous, recovery} {
		if old != "" && (!webassets.ValidEntry(old) || old == entry || strings.HasPrefix(old, entry+"/") || strings.HasPrefix(entry, old+"/")) {
			return nil, ErrUI
		}
	}
	if previous != "" && previous != recovery {
		return nil, ErrUI
	}
	return openManagementUI(directory, entry, previous, recovery)
}

func openManagementUI(directory, entry, previous, recovery string) (*ManagementUI, error) {
	bundle, err := webassets.OpenManagement(directory, entry)
	if err != nil {
		return nil, ErrUI
	}
	bootstrap, _ := json.Marshal(struct {
		Version             int    `json:"version"`
		UIPath              string `json:"ui_path"`
		ControlPath         string `json:"control_path"`
		PublicMailPath      string `json:"public_mail_path"`
		PreviousControlPath string `json:"previous_control_path,omitempty"`
	}{1, entry, entry + "/api/control/v1", PublicMailBase, previousControlPath(recovery)})
	injection := []byte(`<base href="` + html.EscapeString(entry+"/") + `"><script id="space-runtime" type="application/json">` + string(bootstrap) + `</script>`)
	return &ManagementUI{bundle: bundle, entry: entry, index: bundle.Splice(injection), previous: previous}, nil
}

func previousControlPath(previous string) string {
	if previous == "" {
		return ""
	}
	return previous + "/api/control/v1"
}

func (ui *ManagementUI) Close() error {
	if ui == nil {
		return nil
	}
	return ui.bundle.Close()
}
func (ui *ManagementUI) Register(mux *http.ServeMux) {
	mux.Handle(ui.entry, ui)
	mux.Handle(ui.entry+"/", ui)
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		http.Redirect(w, r, ui.entry, http.StatusTemporaryRedirect)
	})
	if ui.previous != "" {
		mux.HandleFunc(ui.previous, ui.previousNavigation)
		mux.HandleFunc(ui.previous+"/", ui.previousNavigation)
	}
}

func (ui *ManagementUI) previousNavigation(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	relative := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, ui.previous), "/")
	if relative == "api" || strings.HasPrefix(relative, "api/") {
		WriteProblem(w, http.StatusNotFound, currentMeta(w), Problem{Kind: "not_found", Code: "ENDPOINT_NOT_FOUND", Message: "The endpoint does not exist."})
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	target := ui.entry + strings.TrimPrefix(r.URL.EscapedPath(), ui.previous)
	if r.URL.RawQuery != "" {
		target += "?" + r.URL.RawQuery
	}
	if r.URL.ForceQuery && r.URL.RawQuery == "" {
		target += "?"
	}
	http.Redirect(w, r, target, http.StatusTemporaryRedirect)
}
func (ui *ManagementUI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != ui.entry && !strings.HasPrefix(r.URL.Path, ui.entry+"/") {
		http.NotFound(w, r)
		return
	}
	relative := strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, ui.entry), "/")
	if relative == "api" || strings.HasPrefix(relative, "api/") {
		WriteProblem(w, 404, currentMeta(w), Problem{Kind: "not_found", Code: "ENDPOINT_NOT_FOUND", Message: "The endpoint does not exist."})
		return
	}
	if r.Method != "GET" && r.Method != "HEAD" {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "Method not allowed", 405)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'")
	if relative != "" && relative != "index.html" && ui.serveAsset(w, r, relative) {
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	http.ServeContent(w, r, "index.html", time.Time{}, bytes.NewReader(ui.index))
}

// serveAsset serves one bundle file, or a 404 for asset-shaped paths.
// It returns false only for extensionless SPA routes, which fall through
// to the index document.
func (ui *ManagementUI) serveAsset(w http.ResponseWriter, r *http.Request, relative string) bool {
	if strings.Contains(relative, "\\") || path.Clean(relative) != relative || strings.HasPrefix(relative, "/") {
		http.NotFound(w, r)
		return true
	}
	file, err := ui.bundle.Open(relative)
	if err == nil {
		defer file.Close()
		if info, e := file.Stat(); e == nil && info.Mode().IsRegular() {
			w.Header().Set("Cache-Control", "no-cache")
			if strings.HasPrefix(relative, "assets/") {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			http.ServeContent(w, r, info.Name(), info.ModTime(), file)
			return true
		}
	}
	if relative == "assets" || strings.HasPrefix(relative, "assets/") || path.Ext(relative) != "" {
		http.NotFound(w, r)
		return true
	}
	return false
}
