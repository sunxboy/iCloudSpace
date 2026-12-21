// Package webassets loads and validates the built web resources shared
// by the HTTP adapter (which serves them) and installation validation
// (which only checks them). It owns the concrete file loader so neither
// caller needs the other: httpapi depends on webassets, and
// installationresources depends on webassets, never on httpapi.
package webassets

import (
	"bytes"
	"errors"
	"io"
	"net/url"
	"os"
	"path"
	"strings"

	nethtml "golang.org/x/net/html"
)

// ErrInvalid is the sentinel returned by Open and Validate for every
// rejection; callers may check it with errors.Is, or map it to their
// own boundary error (httpapi.ErrUI, installationresources.ErrResources).
var ErrInvalid = errors.New("webassets: built web resources or installed entry are invalid")

const ViewerBase = "/viewer"

const docsBase = "/docs"

// Bundle is one opened built frontend entry page plus the root its
// referenced assets are served from. Close releases the root.
type Bundle struct {
	root  *os.Root
	index []byte
	head  int
}

func (b *Bundle) Close() error {
	if b == nil || b.root == nil {
		return nil
	}
	return b.root.Close()
}

// Splice returns the entry page with injection inserted immediately
// after the real <head> start tag, before any relative asset request.
func (b *Bundle) Splice(injection []byte) []byte {
	page := make([]byte, 0, len(b.index)+len(injection))
	page = append(page, b.index[:b.head]...)
	page = append(page, injection...)
	page = append(page, b.index[b.head:]...)
	return page
}

// Open opens one referenced asset under the bundle root. Callers own
// path validation and closing the returned file.
func (b *Bundle) Open(reference string) (*os.File, error) {
	return b.root.Open(reference)
}

// Validate opens and closes the management, viewer and documentation
// built entries with the same asset checks their serving constructors
// apply, without serving anything. It checks built resources only:
// the documentation OpenAPI specification is generated in code by
// httpapi (not a built resource), so it is not part of this check.
// Any rejection is ErrInvalid.
func Validate(directory, entry string) error {
	if !ValidEntry(entry) {
		return ErrInvalid
	}
	management, err := OpenManagement(directory, entry)
	if err != nil {
		return ErrInvalid
	}
	if management.Close() != nil {
		return ErrInvalid
	}
	viewer, err := OpenViewer(directory)
	if err != nil {
		return ErrInvalid
	}
	if viewer.Close() != nil {
		return ErrInvalid
	}
	docs, err := OpenDocs(directory)
	if err != nil {
		return ErrInvalid
	}
	if docs.Close() != nil {
		return ErrInvalid
	}
	return nil
}

// Per-entry constructors: the filename/base/marker tuple for each built
// entry is defined once here, so Validate and the httpapi serving
// constructors cannot drift apart.
func OpenManagement(directory, entry string) (*Bundle, error) {
	return Open(directory, "index.html", entry, "<base", `id="space-runtime"`)
}

func OpenViewer(directory string) (*Bundle, error) {
	return Open(directory, "viewer.html", ViewerBase, "<base", "space-runtime", "space-public-viewer")
}

func OpenDocs(directory string) (*Bundle, error) {
	return Open(directory, "docs.html", docsBase, "<base", "space-runtime", "space-public-viewer")
}

// Open reads one built entry page under directory, rejecting oversized
// or non-regular pages, pages without a real <head>, pages carrying a
// forbidden marker (matched case-insensitively), and pages whose
// referenced script/link assets are missing, empty, absolute or escape
// the entry base.
func Open(directory, filename, base string, forbidden ...string) (*Bundle, error) {
	root, err := os.OpenRoot(directory)
	if err != nil {
		return nil, ErrInvalid
	}
	failed := true
	defer func() {
		if failed {
			root.Close()
		}
	}()
	file, err := root.Open(filename)
	if err != nil {
		return nil, ErrInvalid
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 {
		return nil, ErrInvalid
	}
	index, err := io.ReadAll(io.LimitReader(file, (1<<20)+1))
	if err != nil || len(index) > 1<<20 {
		return nil, ErrInvalid
	}
	lower := bytes.ToLower(index)
	head := headInsertion(index)
	if head < 0 {
		return nil, ErrInvalid
	}
	for _, marker := range forbidden {
		if bytes.Contains(lower, []byte(marker)) {
			return nil, ErrInvalid
		}
	}
	if !assetsExist(root, index, base) {
		return nil, ErrInvalid
	}
	failed = false
	return &Bundle{root: root, index: index, head: head}, nil
}

// ValidEntry reports whether entry is a usable installed management
// entry: an absolute, clean path that does not collide with reserved
// API, health, documentation, OAuth or viewer routes.
func ValidEntry(entry string) bool {
	if entry == "" || entry == "/" || entry[0] != '/' || strings.HasSuffix(entry, "/") || strings.ContainsAny(entry, "?#%{}\\\x00\r\n\t ") || strings.Contains(entry, "//") {
		return false
	}
	for _, part := range strings.Split(entry, "/") {
		if part == "." || part == ".." {
			return false
		}
	}
	if entry == "/api" || strings.HasPrefix(entry, "/api/") || entry == "/healthz" || entry == docsBase || entry == "/openapi.json" || entry == "/oauth" || strings.HasPrefix(entry, "/oauth/") || entry == ViewerBase || strings.HasPrefix(entry, ViewerBase+"/") {
		return false
	}
	return true
}

// Base and runtime data must precede every relative script/link request. A
// tokenizer locates the real start tag without matching a comment or script.
func headInsertion(index []byte) int {
	tokenizer := nethtml.NewTokenizer(bytes.NewReader(index))
	offset := 0
	for {
		kind := tokenizer.Next()
		offset += len(tokenizer.Raw())
		if kind == nethtml.ErrorToken {
			return -1
		}
		if kind == nethtml.StartTagToken {
			name, _ := tokenizer.TagName()
			if bytes.EqualFold(name, []byte("head")) {
				return offset
			}
		}
	}
}

func assetsExist(root *os.Root, index []byte, entry string) bool {
	document, err := nethtml.Parse(bytes.NewReader(index))
	if err != nil {
		return false
	}
	scripts := 0
	var visit func(*nethtml.Node) bool
	visit = func(node *nethtml.Node) bool {
		if node.Type == nethtml.ElementNode && (node.Data == "script" || node.Data == "link") {
			for _, attribute := range node.Attr {
				if node.Data == "script" && attribute.Key != "src" || node.Data == "link" && attribute.Key != "href" {
					continue
				}
				if node.Data == "script" {
					scripts++
				}
				u, err := url.Parse(attribute.Val)
				if err != nil || u.IsAbs() || u.Host != "" {
					return false
				}
				reference := strings.TrimPrefix(u.Path, "./")
				if strings.HasPrefix(reference, "/") {
					if !strings.HasPrefix(reference, entry+"/") {
						return false
					}
					reference = strings.TrimPrefix(reference, entry+"/")
				}
				if reference == "" || path.Clean(reference) != reference || strings.Contains(reference, "\\") {
					return false
				}
				file, err := root.Open(reference)
				if err != nil {
					return false
				}
				info, err := file.Stat()
				file.Close()
				if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
					return false
				}
			}
		}
		for child := node.FirstChild; child != nil; child = child.NextSibling {
			if !visit(child) {
				return false
			}
		}
		return true
	}
	return visit(document) && scripts > 0
}
