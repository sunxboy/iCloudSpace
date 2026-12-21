package intake

import (
	"strings"
	"testing"
	"time"

	"icloudspace/internal/content"
)

func TestInstantSeenPgTextAndSHA(t *testing.T) {
	at := time.Unix(1700000000, 123).UTC()
	if got := instant(at); got == nil || *got != at.UnixNano() {
		t.Fatalf("instant=%v", got)
	}
	if instant(time.Time{}) != nil {
		t.Fatal("zero instant must be nil")
	}
	if _, err := requiredInstant(time.Unix(1<<62, 0).UTC()); err == nil {
		t.Fatal("out-of-range instant must fail")
	}
	if !seen([]string{`\Seen`}) || !seen([]string{`\seen`}) || seen([]string{`\Flagged`}) || seen(nil) {
		t.Fatal("seen classification changed")
	}
	if got := pgText("a\x00b\xffc"); got != "abc" {
		t.Fatalf("pgText=%q", got)
	}
	raw, err := decodeSHA(strings.Repeat("ab", 32))
	if err != nil || len(raw) != 32 || raw[0] != 0xab {
		t.Fatalf("decodeSHA %v %v", raw, err)
	}
	for _, bad := range []string{"zz", strings.Repeat("ab", 31), strings.Repeat("ab", 33)} {
		if _, err := decodeSHA(bad); err == nil {
			t.Errorf("decodeSHA(%q) must fail", bad)
		}
	}
	if headerComplete(nil) || headerComplete(&content.Message{}) || !headerComplete(&content.Message{HeaderComplete: true}) {
		t.Fatal("headerComplete changed")
	}
}
