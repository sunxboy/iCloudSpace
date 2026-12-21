package accounts

// Characterization tests for the pure validation/normalization helpers,
// written before the Cycle 8 helper extraction. Hermetic: no DB/network.

import (
	"errors"
	"math"
	"strings"
	"testing"
)

func TestValidHost(t *testing.T) {
	valid := []string{
		"imap.example.com", "EXAMPLE.COM", "localhost", "a", "a.",
		"example.com.", "1.2.3.4", "999.1.1.1", "::1", "2001:db8::1",
		"a-b.example-1.com", strings.Repeat("a", 63) + ".com",
	}
	for _, host := range valid {
		if !validHost(host) {
			t.Errorf("validHost(%q) = false, want true", host)
		}
	}
	invalid := []string{
		"", " ", ".", "..", "a..b", "-bad.example.com", "bad-.example.com",
		"a_b.example.com", "exam ple.com", "example.com:993", "example.com/path",
		"user@example.com", "example.com?x", "example.com#x", `example\.com`,
		"exam\tple.com", "example.com\n", "münchen.example",
		strings.Repeat("a", 64) + ".com",
		strings.Repeat("a.", 130) + "com", // over 253 bytes
		"fe80::1%eth0",
	}
	for _, host := range invalid {
		if validHost(host) {
			t.Errorf("validHost(%q) = true, want false", host)
		}
	}
}

func validCustomInput() CreateInput {
	return CreateInput{
		Kind:             Custom,
		DisplayName:      " Main ",
		AddressNamespace: " User@Example.COM ",
		Endpoint:         Endpoint{Host: "IMAP.Example.COM.", Port: 993, Username: "user"},
		AddressSuffix:    "Example.COM.",
		Credentials:      Credentials{Version: 1, IMAPPassword: " secret "},
	}
}

func fieldOf(t *testing.T, err error) string {
	t.Helper()
	var fe *FieldError
	if !errors.As(err, &fe) {
		t.Fatalf("err = %v, want FieldError", err)
	}
	if !errors.Is(err, ErrInvalid) {
		t.Fatalf("err = %v, want wrapping ErrInvalid", err)
	}
	return fe.Field
}

func TestNormalizeInputCustom(t *testing.T) {
	out, err := normalizeInput(validCustomInput())
	if err != nil {
		t.Fatal(err)
	}
	if out.AddressNamespace != "user@example.com" || out.Endpoint.Host != "imap.example.com" ||
		out.AddressSuffix != "example.com" || out.DisplayName != " Main " ||
		out.Credentials.IMAPPassword != " secret " || out.Apple != nil {
		t.Fatalf("normalized = %+v", out)
	}
}

func TestNormalizeInputApple(t *testing.T) {
	in := validCustomInput()
	in.Kind = AppleDirect
	in.Apple = &PrincipalInput{AppleID: " Me@iCloud.com ", Region: "china"}
	out, err := normalizeInput(in)
	if err != nil {
		t.Fatal(err)
	}
	if out.Apple.AppleID != "me@icloud.com" || out.Apple.Region != "china" {
		t.Fatalf("apple = %+v", out.Apple)
	}
	// The caller's principal is not mutated through the shared pointer.
	if in.Apple.AppleID != " Me@iCloud.com " {
		t.Fatalf("input principal mutated: %+v", in.Apple)
	}
	in.Kind = AppleForwarded
	in.Apple.Region = "global"
	if _, err := normalizeInput(in); err != nil {
		t.Fatal(err)
	}
}

func TestNormalizeInputRejects(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*CreateInput)
		field  string
	}{
		{"kind", func(in *CreateInput) { in.Kind = "other" }, "kind"},
		{"display name control", func(in *CreateInput) { in.DisplayName = "a\nb" }, "display_name"},
		{"display name too long", func(in *CreateInput) { in.DisplayName = strings.Repeat("a", 513) }, "display_name"},
		{"namespace not address", func(in *CreateInput) { in.AddressNamespace = "example.com" }, "address_namespace"},
		{"endpoint host", func(in *CreateInput) { in.Endpoint.Host = "bad_host" }, "endpoint"},
		{"endpoint port zero", func(in *CreateInput) { in.Endpoint.Port = 0 }, "endpoint"},
		{"endpoint port too large", func(in *CreateInput) { in.Endpoint.Port = 65536 }, "endpoint"},
		{"endpoint username empty", func(in *CreateInput) { in.Endpoint.Username = "  " }, "endpoint"},
		{"suffix empty", func(in *CreateInput) { in.AddressSuffix = "" }, "address_suffix"},
		{"suffix is IP", func(in *CreateInput) { in.AddressSuffix = "1.2.3.4" }, "address_suffix"},
		{"suffix invalid", func(in *CreateInput) { in.AddressSuffix = "-bad.com" }, "address_suffix"},
		{"credentials version", func(in *CreateInput) { in.Credentials.Version = 2 }, "credentials"},
		{"credentials empty", func(in *CreateInput) { in.Credentials.IMAPPassword = "" }, "credentials"},
		{"custom with apple", func(in *CreateInput) {
			in.Apple = &PrincipalInput{AppleID: "me@icloud.com", Region: "global"}
		}, "apple"},
		{"apple kind without principal", func(in *CreateInput) { in.Kind = AppleDirect }, "apple"},
		{"apple id invalid", func(in *CreateInput) {
			in.Kind = AppleDirect
			in.Apple = &PrincipalInput{AppleID: "not-an-address", Region: "global"}
		}, "apple"},
		{"apple region invalid", func(in *CreateInput) {
			in.Kind = AppleForwarded
			in.Apple = &PrincipalInput{AppleID: "me@icloud.com", Region: "europe"}
		}, "apple"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			in := validCustomInput()
			tc.mutate(&in)
			if _, err := normalizeInput(in); fieldOf(t, err) != tc.field {
				t.Fatalf("field = %q, want %q (err %v)", fieldOf(t, err), tc.field, err)
			}
		})
	}
	// Kind is checked before later fields.
	in := validCustomInput()
	in.Kind, in.DisplayName = "other", "a\nb"
	if _, err := normalizeInput(in); fieldOf(t, err) != "kind" {
		t.Fatalf("precedence field = %v, want kind", err)
	}
}

func TestValidationHelpers(t *testing.T) {
	if !validKind(Custom) || !validKind(AppleDirect) || !validKind(AppleForwarded) || validKind("") || validKind("CUSTOM") {
		t.Fatal("validKind mismatch")
	}
	if !boundedText("", 4, false) || boundedText("  ", 4, true) || boundedText("abcde", 4, false) ||
		boundedText("a\x00b", 4, false) || boundedText("\xff", 4, false) || !boundedText(" ab ", 4, true) {
		t.Fatal("boundedText mismatch")
	}
	if got, ok := normalizeAddress(" Foo@Bar.com "); !ok || got != "foo@bar.com" {
		t.Fatalf("normalizeAddress = %q,%v", got, ok)
	}
	for _, bad := range []string{"", "foo", "Foo <foo@bar.com>", "foo@bar.com, baz@bar.com", "@bar.com"} {
		if _, ok := normalizeAddress(bad); ok {
			t.Errorf("normalizeAddress(%q) ok, want reject", bad)
		}
	}
	if err := validateCredentials(Credentials{Version: 1, IMAPPassword: "  "}); err != nil {
		t.Fatalf("whitespace password rejected: %v", err)
	}
	for _, bad := range []Credentials{
		{Version: 0, IMAPPassword: "x"},
		{Version: 1, IMAPPassword: strings.Repeat("x", 16<<10+1)},
		{Version: 1, IMAPPassword: "\xff"},
	} {
		if fieldOf(t, validateCredentials(bad)) != "credentials" {
			t.Fatalf("validateCredentials(%+v) field mismatch", bad.Version)
		}
	}
}

func TestNormalizeQueryAndRevisions(t *testing.T) {
	filter, page, err := normalizeQuery(Filter{Query: "  Foo ", Kind: Custom}, Page{})
	if err != nil || filter.Query != "Foo" || page.Limit != DefaultLimit {
		t.Fatalf("normalizeQuery = %+v %+v %v", filter, page, err)
	}
	for _, tc := range []struct {
		filter Filter
		page   Page
		field  string
	}{
		{Filter{Query: "a\nb"}, Page{}, "filter"},
		{Filter{Kind: "other"}, Page{}, "filter"},
		{Filter{}, Page{Limit: -1}, "page"},
		{Filter{}, Page{Limit: MaximumLimit + 1}, "page"},
		{Filter{}, Page{Offset: -1}, "page"},
	} {
		if _, _, err := normalizeQuery(tc.filter, tc.page); fieldOf(t, err) != tc.field {
			t.Fatalf("normalizeQuery(%+v,%+v) err=%v want field %s", tc.filter, tc.page, err, tc.field)
		}
	}
	if v, err := nextRevision(1); v != 2 || err != nil {
		t.Fatalf("nextRevision(1) = %d,%v", v, err)
	}
	for _, bad := range []int64{0, -1, math.MaxInt64} {
		if _, err := nextRevision(bad); !errors.Is(err, ErrConflict) {
			t.Fatalf("nextRevision(%d) err=%v", bad, err)
		}
	}
	if v, _ := nextInstant(10, 5); v != 10 {
		t.Fatalf("nextInstant ahead = %d", v)
	}
	if v, _ := nextInstant(5, 5); v != 6 {
		t.Fatalf("nextInstant equal = %d", v)
	}
	if _, err := nextInstant(1, math.MaxInt64); !errors.Is(err, ErrConflict) {
		t.Fatalf("nextInstant overflow err=%v", err)
	}
}
