package content

import (
	"errors"
	"strings"
	"sync"
	"testing"
)

func TestFindCodesPrefersVerificationContext(t *testing.T) {
	candidates, err := FindCodes(
		"Your verification code is 482916",
		"Order number 771204 shipped. Tracking 99182736.",
		"", 10, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	best, ok := SelectCode(candidates, 6)
	if !ok || best.Code != "482916" || best.Source != CodeSubject {
		t.Fatalf("selected = %+v, %v; candidates = %+v", best, ok, candidates)
	}
}

func TestFindCodesPreservesLeadingZeroesAndBounds(t *testing.T) {
	candidates, err := FindCodes("", "code 001234 and pin 9876 and long 123456789 end", "", 10, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	for _, c := range candidates {
		found[c.Code] = true
		if len(c.Code) < 4 || len(c.Code) > 8 {
			t.Fatalf("candidate out of length bounds: %+v", c)
		}
	}
	if !found["001234"] || !found["9876"] {
		t.Fatalf("candidates = %+v", candidates)
	}
	if found["123456789"] || found["12345678"] {
		t.Fatalf("over-long digit run split into candidate: %+v", candidates)
	}
	// Digit runs glued to letters/underscores are not whole codes.
	candidates, err = FindCodes("", "abc123456 xyz_654321", "", 10, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 0 {
		t.Fatalf("glued digit runs accepted: %+v", candidates)
	}
}

func TestFindCodesLimitsAndHTML(t *testing.T) {
	if _, err := FindCodes("", "123456", "", 0, 1<<20); !errors.Is(err, ErrLimits) {
		t.Fatalf("zero maxCandidates err = %v", err)
	}
	if _, err := FindCodes("", "123456", "", 10, 0); !errors.Is(err, ErrLimits) {
		t.Fatalf("zero htmlBytes err = %v", err)
	}
	candidates, err := FindCodes("", "", "<p>Your one-time code: <b>731905</b></p>", 10, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	best, ok := SelectCode(candidates, 6)
	if !ok || best.Code != "731905" || best.Source != CodeHTML {
		t.Fatalf("html selection = %+v, %v", best, ok)
	}
	// Candidate cap holds even with many numbers.
	var body strings.Builder
	for i := range 200 {
		body.WriteString(" code ")
		body.WriteString(strings.Repeat("1", 6))
		_ = i
	}
	candidates, err = FindCodes("", body.String(), "", 5, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) > 5 {
		t.Fatalf("candidate cap violated: %d", len(candidates))
	}
}

func TestSelectCodeLengthFilter(t *testing.T) {
	candidates := []CodeCandidate{
		{Code: "1234", Score: 100},
		{Code: "123456", Score: 10},
		{Code: "654321", Score: 20},
	}
	best, ok := SelectCode(candidates, 6)
	if !ok || best.Code != "654321" {
		t.Fatalf("6-digit selection = %+v", best)
	}
	best, ok = SelectCode(candidates, 0)
	if !ok || best.Code != "1234" {
		t.Fatalf("any-length selection = %+v", best)
	}
	if _, ok := SelectCode(candidates, 8); ok {
		t.Fatal("8-digit selection must find nothing")
	}
	if _, ok := SelectCode(nil, 6); ok {
		t.Fatal("empty selection must find nothing")
	}
}

func TestFindCodesConcurrent(t *testing.T) {
	var wg sync.WaitGroup
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for range 50 {
				candidates, err := FindCodes("verification code 482916", "body 123456", "", 10, 1<<20)
				if err != nil || len(candidates) == 0 {
					t.Errorf("FindCodes = %v, %v", candidates, err)
					return
				}
			}
		}()
	}
	wg.Wait()
}
