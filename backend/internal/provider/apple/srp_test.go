package apple

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/hex"
	"math/big"
	"strings"
	"testing"
)

var srpSaltForTest = []byte{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15}

func srpAttemptForTest() *srpAttempt {
	n, g := srpGroup()
	secret := big.NewInt(123456789)
	return &srpAttempt{secret: secret, public: new(big.Int).Exp(g, secret, n)}
}

func srpChallengeForTest(protocol string) srpChallenge {
	n, g := srpGroup()
	serverPublic := new(big.Int).Exp(g, big.NewInt(987654321), n)
	return srpChallenge{
		Protocol:     protocol,
		Salt:         base64.StdEncoding.EncodeToString(srpSaltForTest),
		Iterations:   1000,
		ServerPublic: base64.StdEncoding.EncodeToString(padded(serverPublic)),
		Continuation: "cont-1",
	}
}

// Golden proofs captured from the pre-refactor implementation with a fixed
// ephemeral secret: any change to the SRP equations, padding, hash inputs or
// s2k preprocessing breaks these values.
func TestSRPProofGolden(t *testing.T) {
	for _, tc := range []struct{ protocol, client, server string }{
		{"s2k", "x/oD8faQFimVTpTBiKcIZWC7Qvqy53L32naKaDzSd7k=", "871ZKIfhYL4EyZAmf6rG47xcw4qUSuKjusHeGq/nMWo="},
		{"s2k_fo", "RMF3dMyEbctLu1vvR5CxKBSpRJ5OjjUmuovcoOnwYYc=", "4OciwSfe+BjnUZOAA0jqQjR90KTQQ627n00967F6BbI="},
	} {
		client, server, err := srpAttemptForTest().proof(
			context.Background(), "user@example.com", "correct horse battery staple", srpChallengeForTest(tc.protocol))
		if err != nil {
			t.Fatalf("%s: %v", tc.protocol, err)
		}
		if client != tc.client || server != tc.server {
			t.Errorf("%s proof = (%s, %s), want (%s, %s)", tc.protocol, client, server, tc.client, tc.server)
		}
	}
	// Identity and password both feed the proof.
	base, _, _ := srpAttemptForTest().proof(context.Background(), "user@example.com", "pw", srpChallengeForTest("s2k"))
	otherIdentity, _, _ := srpAttemptForTest().proof(context.Background(), "other@example.com", "pw", srpChallengeForTest("s2k"))
	otherPassword, _, _ := srpAttemptForTest().proof(context.Background(), "user@example.com", "pw2", srpChallengeForTest("s2k"))
	if base == otherIdentity || base == otherPassword {
		t.Error("proof does not depend on identity and password")
	}
}

func TestPasswordMaterialGoldenAndBounds(t *testing.T) {
	for protocol, want := range map[string]string{
		"s2k":    "a340a4775d7cf0cd51e87f67bb5f17030246e9c2920792611499d79f568c05e6",
		"s2k_fo": "579eb0370ef58f719f36a12d8de87ffef1178c0c2f303cbd2054143d57f4c928",
	} {
		material, err := passwordMaterial("pw", srpSaltForTest, 100, protocol)
		if err != nil || hex.EncodeToString(material) != want {
			t.Errorf("%s material = %x, %v; want %s", protocol, material, err, want)
		}
	}
	for _, tc := range []struct {
		name       string
		salt       []byte
		iterations int
		protocol   string
	}{
		{"zero iterations", srpSaltForTest, 0, "s2k"},
		{"negative iterations", srpSaltForTest, -1, "s2k"},
		{"too many iterations", srpSaltForTest, 1_000_001, "s2k"},
		{"salt too short", srpSaltForTest[:7], 100, "s2k"},
		{"salt too long", make([]byte, 1025), 100, "s2k"},
		{"unknown protocol", srpSaltForTest, 100, "s2k_fo2"},
		{"empty protocol", srpSaltForTest, 100, ""},
	} {
		if _, err := passwordMaterial("pw", tc.salt, tc.iterations, tc.protocol); err == nil {
			t.Errorf("%s: accepted", tc.name)
		} else if failure, ok := err.(*Error); !ok || failure.Kind != Invalid {
			t.Errorf("%s: err = %v, want Invalid", tc.name, err)
		}
	}
	// Boundary values are accepted.
	if _, err := passwordMaterial("pw", srpSaltForTest[:8], 1, "s2k"); err != nil {
		t.Errorf("minimum salt/iterations rejected: %v", err)
	}
}

func TestSRPProofRejectsMalformedChallenges(t *testing.T) {
	n, _ := srpGroup()
	encode := func(b []byte) string { return base64.StdEncoding.EncodeToString(b) }
	cases := map[string]func(*srpChallenge){
		"salt field too long":    func(c *srpChallenge) { c.Salt = strings.Repeat("A", 2049) },
		"server public too long": func(c *srpChallenge) { c.ServerPublic = strings.Repeat("A", 345) },
		"empty continuation":     func(c *srpChallenge) { c.Continuation = "" },
		"continuation control":   func(c *srpChallenge) { c.Continuation = "a\x01b" },
		"salt not base64":        func(c *srpChallenge) { c.Salt = "!!!" },
		"salt unpadded base64":   func(c *srpChallenge) { c.Salt = strings.TrimRight(c.Salt, "=") },
		"server not base64":      func(c *srpChallenge) { c.ServerPublic = "!!!" },
		"server empty":           func(c *srpChallenge) { c.ServerPublic = "" },
		"server zero":            func(c *srpChallenge) { c.ServerPublic = encode(make([]byte, 256)) },
		"server equals group":    func(c *srpChallenge) { c.ServerPublic = encode(padded(n)) },
		"server above group":     func(c *srpChallenge) { c.ServerPublic = encode(padded(new(big.Int).Add(n, big.NewInt(1)))) },
		"zero iterations":        func(c *srpChallenge) { c.Iterations = 0 },
		"unknown protocol":       func(c *srpChallenge) { c.Protocol = "plain" },
	}
	for name, mutate := range cases {
		challenge := srpChallengeForTest("s2k")
		mutate(&challenge)
		client, server, err := srpAttemptForTest().proof(context.Background(), "user@example.com", "pw", challenge)
		if err == nil || client != "" || server != "" {
			t.Errorf("%s: proof = (%q, %q, %v), want rejection", name, client, server, err)
		}
	}
}

func TestSRPProofCancelledContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, _, err := srpAttemptForTest().proof(ctx, "user@example.com", "pw", srpChallengeForTest("s2k"))
	failure, ok := err.(*Error)
	if !ok || failure.Kind != Canceled || failure.Unknown {
		t.Fatalf("cancelled proof err = %v, want Canceled not-unknown", err)
	}
}

func TestBeginSRPAndGroup(t *testing.T) {
	n, g := srpGroup()
	if n.BitLen() != 2048 || g.Cmp(big.NewInt(2)) != 0 {
		t.Fatalf("group = %d bits, g=%v", n.BitLen(), g)
	}
	first, err := beginSRP()
	if err != nil {
		t.Fatal(err)
	}
	second, err := beginSRP()
	if err != nil {
		t.Fatal(err)
	}
	// 256-bit ephemeral with the top bit set; public is g^secret mod n.
	if first.secret.BitLen() != 256 {
		t.Fatalf("secret bit length = %d, want 256", first.secret.BitLen())
	}
	if want := new(big.Int).Exp(g, first.secret, n); first.public.Cmp(want) != 0 {
		t.Fatal("public value is not g^secret mod n")
	}
	if first.secret.Cmp(second.secret) == 0 {
		t.Fatal("two attempts share a secret")
	}
	if got := padded(big.NewInt(1)); len(got) != 256 || got[255] != 1 || !bytes.Equal(got[:255], make([]byte, 255)) {
		t.Fatal("padded does not produce 256-byte big-endian form")
	}
}
