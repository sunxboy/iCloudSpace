package blobstore

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
	"testing"
)

// Characterization (Cycle 13 batch C): validExpected is the explicit
// size/digest authorization gate for StageExpected.
func TestCycle13ValidExpected(t *testing.T) {
	sum := sha256.Sum256([]byte("body"))
	good := Expected{ByteSize: 4, SHA256: hex.EncodeToString(sum[:])}
	if !validExpected(good) {
		t.Fatal("valid expected rejected")
	}
	if !validExpected(Expected{ByteSize: 0, SHA256: good.SHA256}) {
		t.Fatal("zero size must be valid")
	}
	for _, bad := range []Expected{
		{ByteSize: -1, SHA256: good.SHA256},
		{ByteSize: 4, SHA256: strings.ToUpper(good.SHA256)},
		{ByteSize: 4, SHA256: good.SHA256[:63]},
		{ByteSize: 4, SHA256: "zz" + good.SHA256[2:]},
		{ByteSize: 4, SHA256: ""},
	} {
		if validExpected(bad) {
			t.Fatalf("invalid expected accepted: %+v", bad)
		}
	}
}
