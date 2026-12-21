package imap

import (
	"context"
	"errors"
	"io"
	"net"
	"strings"
	"testing"
)

func cycle11Expectation(consume func(uint32, io.Reader, int64) error) *fetchExpectation {
	client, _ := net.Pipe()
	return &fetchExpectation{s: &session{conn: client}, ctx: context.Background(),
		uids: map[uint32]bool{7: true, 8: true}, seen: map[uint32]bool{}, consume: consume}
}

func TestCycle11Deliver(t *testing.T) {
	var got string
	e := cycle11Expectation(func(uid uint32, r io.Reader, size int64) error {
		raw, err := io.ReadAll(r)
		got = string(raw)
		if uid != 7 || size != 5 {
			t.Errorf("consume uid=%d size=%d", uid, size)
		}
		return err
	})
	e.deliver(7, strings.NewReader("hello"), 5)
	if e.err != nil || got != "hello" || !e.seen[7] {
		t.Fatalf("deliver err=%v got=%q seen=%v", e.err, got, e.seen)
	}
	e.deliver(7, strings.NewReader("hello"), 5)
	if !errors.Is(e.err, ErrDuplicateUID) {
		t.Fatalf("duplicate err=%v", e.err)
	}
	e = cycle11Expectation(func(uint32, io.Reader, int64) error { return nil })
	e.deliver(9, strings.NewReader("x"), 1)
	if !errors.Is(e.err, ErrUnexpectedUID) {
		t.Fatalf("unexpected err=%v", e.err)
	}
	e = cycle11Expectation(func(uint32, io.Reader, int64) error { return nil }) // consumes nothing
	e.deliver(8, strings.NewReader("hello"), 5)
	if !errors.Is(e.err, ErrIncomplete) {
		t.Fatalf("unconsumed err=%v", e.err)
	}
	boom := errors.New("consume boom")
	e = cycle11Expectation(func(uint32, io.Reader, int64) error { return boom })
	e.deliver(8, strings.NewReader("hello"), 5)
	if !errors.Is(e.err, boom) {
		t.Fatalf("consume err=%v", e.err)
	}
}
