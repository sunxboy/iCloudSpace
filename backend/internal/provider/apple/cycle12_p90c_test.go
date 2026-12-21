package apple

import (
	"context"
	"crypto/sha256"
	"strings"
	"testing"
)

// Characterization (Cycle 12 Task C): part URLs stay on the mail service and
// invalid uploads are rejected before any lock/network use (Unknown=false).
func TestCycle12P90CValidPartURL(t *testing.T) {
	client := &Client{document: SessionDocument{Services: Services{Mail: "https://p01-mail.icloud.com"}}}
	cases := map[string]bool{
		"/wm/messagepart?guid=cachedpart:x":                 true,
		"/wm/messagepart/abc":                               true,
		"https://p01-mail.icloud.com/wm/messagepart?guid=x": true,
		"https://evil.example.com/wm/messagepart":           false,
		"http://p01-mail.icloud.com/wm/messagepart":         false,
		"/wm/other":                                       false,
		"/wm/messagepart/../other":                        false,
		"//p01-mail.icloud.com/wm/messagepart":            false,
		"/wm/messagepart#fragment":                        false,
		"https://user@p01-mail.icloud.com/wm/messagepart": false,
		"": false,
	}
	for raw, want := range cases {
		if got := client.validPartURL(raw); got != want {
			t.Errorf("validPartURL(%q) = %v, want %v", raw, got, want)
		}
	}
}

func TestCycle12P90CMailUploadInvalidNeverUnknown(t *testing.T) {
	client := &Client{}
	inputs := []MailUpload{
		{Filename: "a.txt", MediaType: "text/plain", Size: 1},
		{Filename: "a/b.txt", MediaType: "text/plain", Size: 1, Body: strings.NewReader("x")},
		{Filename: "a.txt", MediaType: "text/plain", Size: -1, Body: strings.NewReader("x")},
		{Filename: "a.txt", MediaType: "text/plain", Size: 10<<20 + 1, Body: strings.NewReader("x")},
		{Filename: "a.txt", MediaType: "not a media type", Size: 1, Body: strings.NewReader("x")},
		{Filename: "", MediaType: "text/plain", Size: 0, Body: strings.NewReader("")},
	}
	for _, input := range inputs {
		_, err := client.MailUploadPart(context.Background(), input)
		failure, ok := err.(*Error)
		if !ok || failure.Kind != Invalid || failure.Unknown || failure.Operation != "mail_upload" {
			t.Errorf("input %+v: err = %v, want non-unknown Invalid", input, err)
		}
	}
}

func TestCycle12P90CDecodeMailPartDescriptor(t *testing.T) {
	client := &Client{document: SessionDocument{Services: Services{Mail: "https://p01-mail.icloud.com"}}}
	body := []byte("hello")
	digest := sha256.Sum256(body)
	input := MailUpload{Filename: "a.txt", MediaType: "text/plain", Size: 5, SHA256: digest,
		Body: strings.NewReader("hello")}
	valid := `{"status":200,"uid":"u1","url":"/wm/messagepart?guid=cachedpart:abc",` +
		`"msgPart":{"type":"CoreMail.MessagePart","guid":"cachedpart:abc","name":"a.txt",` +
		`"filename":"a.txt","url":"/wm/messagepart?guid=cachedpart:abc","size":5,` +
		`"datatype":"text/plain","encoding":"base64"}}`
	part, err := client.decodeMailPartDescriptor([]byte(valid), input, 5, digest[:])
	if err != nil {
		t.Fatalf("valid descriptor: %v", err)
	}
	if part.GUID != "cachedpart:abc" || part.Name != "a.txt" || part.Size != 5 ||
		part.URL != "https://p01-mail.icloud.com/wm/messagepart?guid=cachedpart:abc" ||
		part.ContentID == nil || *part.ContentID != "cachedpart:abc" {
		t.Fatalf("part = %+v", part)
	}
	// Every post-send mismatch is Unknown (never auto-retry the upload).
	mutations := map[string]struct {
		body  string
		count int64
		code  string
	}{
		"wrong name":     {strings.Replace(valid, `"name":"a.txt"`, `"name":"b.txt"`, 1), 5, "PART_DESCRIPTOR"},
		"wrong size":     {strings.Replace(valid, `"size":5`, `"size":6`, 1), 5, "PART_DESCRIPTOR"},
		"short count":    {valid, 4, "PART_DESCRIPTOR"},
		"foreign url":    {strings.ReplaceAll(valid, "/wm/messagepart?guid=cachedpart:abc", "https://evil.example.com/wm/messagepart?guid=cachedpart:abc"), 5, "PART_DESCRIPTOR"},
		"wrong type":     {strings.Replace(valid, `"datatype":"text/plain"`, `"datatype":"image/png"`, 1), 5, "PART_TYPE"},
		"guid mismatch":  {strings.ReplaceAll(valid, "guid=cachedpart:abc", "guid=cachedpart:xyz"), 5, "PART_URL"},
		"not json":       {`{`, 5, "PART_DESCRIPTOR"},
		"missing status": {strings.Replace(valid, `"status":200,`, ``, 1), 5, "PART_DESCRIPTOR"},
	}
	for name, tc := range mutations {
		_, err := client.decodeMailPartDescriptor([]byte(tc.body), input, tc.count, digest[:])
		failure, ok := err.(*Error)
		if !ok || failure.Kind != MalformedResponse || !failure.Unknown || failure.Code != tc.code {
			t.Errorf("%s: err = %v, want Unknown MalformedResponse/%s", name, err, tc.code)
		}
	}
	// Digest mismatch is also a descriptor failure, not a retryable error.
	other := sha256.Sum256([]byte("other"))
	if _, err := client.decodeMailPartDescriptor([]byte(valid), input, 5, other[:]); err == nil {
		t.Fatal("digest mismatch must be rejected")
	}
}
