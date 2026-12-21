package content

import (
	"strings"
	"testing"
)

// Characterization of the FindCodes scan/retain/score behaviour (Cycle 8),
// beyond the basic cases in otp_test.go.

func TestFindCodesRunBoundaries(t *testing.T) {
	// Runs at the very start/end of a source are whole codes.
	candidates, err := FindCodes("123456", "654321", "", 10, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 2 {
		t.Fatalf("candidates = %+v, want 2", candidates)
	}
	// Punctuation neighbours are fine; letter/underscore/unicode-letter
	// neighbours glue the run to a word and disqualify it.
	candidates, err = FindCodes("", "(123456) [654321] é111111 222222é x_333333", "", 10, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	for _, c := range candidates {
		found[c.Code] = true
	}
	if !found["123456"] || !found["654321"] || len(candidates) != 2 {
		t.Fatalf("candidates = %+v", candidates)
	}
	// 3-digit and 9-digit runs are not candidates and are never split.
	candidates, err = FindCodes("", "pin 123 and 123456789 done", "", 10, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 0 {
		t.Fatalf("out-of-range runs accepted: %+v", candidates)
	}
	// 4, 5, 7 and 8 digit runs are all in range.
	candidates, err = FindCodes("", "a 1234 b 12345 c 1234567 d 12345678 e", "", 10, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 4 {
		t.Fatalf("candidates = %+v, want 4 lengths", candidates)
	}
}

func TestFindCodesRuneOffsetsAndContextWindow(t *testing.T) {
	// Offsets are rune offsets, not byte offsets.
	candidates, err := FindCodes("", "验证码是 482916 请勿泄露", "", 10, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 1 || candidates[0].Start != 5 || candidates[0].End != 11 {
		t.Fatalf("candidates = %+v, want rune span 5..11", candidates)
	}
	// Context is clipped to 80 runes either side of the code.
	body := strings.Repeat("x ", 100) + "code 123456 " + strings.Repeat("y ", 100)
	candidates, err = FindCodes("", body, "", 10, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 1 {
		t.Fatalf("candidates = %+v", candidates)
	}
	if got := len([]rune(candidates[0].Context)); got != 80+6+80 {
		t.Fatalf("context runes = %d, want %d", got, 80+6+80)
	}
}

func TestFindCodesRetainsBestUnderCap(t *testing.T) {
	// With a tight cap the heap keeps the highest-scored candidates,
	// evicting weaker ones seen earlier.
	body := "order number 111111 shipped. invoice 222222 due. " +
		"Your verification code is 482916. Your login code is 731905."
	candidates, err := FindCodes("", body, "", 2, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 2 {
		t.Fatalf("candidates = %+v, want cap 2", candidates)
	}
	for _, c := range candidates {
		if c.Code == "111111" || c.Code == "222222" {
			t.Fatalf("weak candidate retained under cap: %+v", candidates)
		}
	}
	if candidates[0].Score < candidates[1].Score {
		t.Fatalf("candidates not sorted best-first: %+v", candidates)
	}
}

func TestFindCodesScoringSignals(t *testing.T) {
	scoreOf := func(subject, text string) int {
		t.Helper()
		candidates, err := FindCodes(subject, text, "", 10, 1<<20)
		if err != nil || len(candidates) != 1 {
			t.Fatalf("FindCodes(%q, %q) = %+v, %v", subject, text, candidates, err)
		}
		return candidates[0].Score
	}
	// Subject source and verification keyword both raise the score.
	if scoreOf("verification code 123456", "") <= scoreOf("", "verification code 123456") {
		t.Fatal("subject source must outscore text source")
	}
	if scoreOf("", "verification code 123456") <= scoreOf("", "the number 123456 appears") {
		t.Fatal("verification keyword must raise score")
	}
	// Negative context (order/tracking) penalizes.
	if scoreOf("", "order number 123456") >= scoreOf("", "the number 123456 appears") {
		t.Fatal("order context must penalize score")
	}
	// A bare 4-digit year-like value with no positive keyword is penalized
	// relative to a non-year 4-digit value.
	if scoreOf("", "in 2024 it happened") >= scoreOf("", "in 4829 it happened") {
		t.Fatal("year-like code must be penalized without positive context")
	}
	// ...but a verification keyword rescues the year-like value.
	if scoreOf("", "verification code 2024") <= scoreOf("", "in 2024 it happened") {
		t.Fatal("positive keyword must rescue year-like code")
	}
}

func TestFindCodesTieBreakOrder(t *testing.T) {
	// Equal scores: subject before text before HTML, then earlier offset.
	candidates, err := FindCodes("number 111111", "number 222222 and number 333333",
		"<p>number 444444</p>", 10, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	if len(candidates) != 4 {
		t.Fatalf("candidates = %+v, want 4", candidates)
	}
	// Subject candidate carries the subject bonus, HTML the penalty, so
	// the two text candidates sit between them in offset order.
	want := []string{"111111", "222222", "333333", "444444"}
	for i, code := range want {
		if candidates[i].Code != code {
			t.Fatalf("order = %+v, want %v", candidates, want)
		}
	}
}

func TestFindCodesHTMLOverBudget(t *testing.T) {
	html := "<p>" + strings.Repeat("x", 4096) + " code 123456</p>"
	if _, err := FindCodes("", "", html, 10, 64); err == nil {
		t.Fatal("HTML over byte budget must error, not silently scan")
	}
}
