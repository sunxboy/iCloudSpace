package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"path"
	"strings"
	"time"

	"icloudspace/internal/webassets"
)

const PublicViewerBase = webassets.ViewerBase

// PublicViewerUI accepts built assets only. Its constructor cannot receive or
// expose an installed management entry, a session, or an access credential.
type PublicViewerUI struct {
	bundle *webassets.Bundle
}

func NewPublicViewerUI(directory string) (*PublicViewerUI, error) {
	bundle, err := webassets.OpenViewer(directory)
	if err != nil {
		return nil, ErrUI
	}
	return &PublicViewerUI{bundle: bundle}, nil
}

func (ui *PublicViewerUI) Close() error {
	if ui == nil {
		return nil
	}
	return ui.bundle.Close()
}
func (ui *PublicViewerUI) Register(mux *http.ServeMux) {
	mux.HandleFunc("GET "+PublicViewerBase+"/addresses/{address_id}", ui.page)
	mux.HandleFunc("GET "+PublicViewerBase+"/assets/{asset...}", ui.asset)
}
func viewerHeaders(w http.ResponseWriter) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; base-uri 'self'; frame-ancestors 'none'; form-action 'none'")
}
func (ui *PublicViewerUI) page(w http.ResponseWriter, r *http.Request) {
	viewerHeaders(w)
	w.Header().Set("Cache-Control", "no-store")
	id, valid := positiveDecimal(r.PathValue("address_id"))
	if !valid || r.URL.RawQuery != "" || r.URL.ForceQuery {
		WriteProblem(w, 400, currentMeta(w), Problem{Kind: "invalid_request", Code: "VIEWER_INPUT_INVALID", Message: "Use an explicit mailbox viewer path and fragment authorization."})
		return
	}
	configuration, _ := json.Marshal(struct {
		Version        int    `json:"version"`
		AddressID      string `json:"address_id"`
		PublicMailPath string `json:"public_mail_path"`
	}{1, decimal(id), PublicMailBase})
	injection := []byte(`<base href="/viewer/"><script id="space-public-viewer" type="application/json">` + string(configuration) + `</script>`)
	bound := ui.bundle.Splice(injection)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	http.ServeContent(w, r, "viewer.html", time.Time{}, bytes.NewReader(bound))
}
func (ui *PublicViewerUI) asset(w http.ResponseWriter, r *http.Request) {
	viewerHeaders(w)
	reference := "assets/" + r.PathValue("asset")
	if reference == "assets/" || path.Clean(reference) != reference || strings.Contains(reference, "\\") {
		http.NotFound(w, r)
		return
	}
	file, err := ui.bundle.Open(reference)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	http.ServeContent(w, r, info.Name(), info.ModTime(), file)
}
