package accessimap

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"strings"
	"testing"
	"time"

	"github.com/emersion/go-imap/v2"
)

type fakeConn struct {
	net.Conn
	buf bytes.Buffer
	err error
}

func (c *fakeConn) Write(p []byte) (int, error) {
	if c.err != nil {
		return 0, c.err
	}
	return c.buf.Write(p)
}
func (c *fakeConn) Close() error                     { return nil }
func (c *fakeConn) SetReadDeadline(time.Time) error  { return nil }
func (c *fakeConn) SetWriteDeadline(time.Time) error { return nil }
func (c *fakeConn) SetDeadline(time.Time) error      { return nil }
func (c *fakeConn) Read(p []byte) (int, error)       { return 0, io.EOF }
func (c *fakeConn) LocalAddr() net.Addr              { return nil }
func (c *fakeConn) RemoteAddr() net.Addr             { return nil }

func newTestWire(selecting bool) (*secureWire, *fakeConn) {
	conn := &fakeConn{}
	ctx, cancel := context.WithCancel(context.Background())
	w := &secureWire{Conn: conn, ctx: ctx, cancel: cancel, selecting: selecting}
	return w, conn
}

func TestCycle11WireWriteFraming(t *testing.T) {
	w, conn := newTestWire(false)
	in := "* 1 EXISTS\r\nA1 OK done\r\n"
	n, err := w.Write([]byte(in))
	if err != nil || n != len(in) || conn.buf.String() != in {
		t.Fatalf("write n=%d err=%v out=%q", n, err, conn.buf.String())
	}
	// Literal payload that looks like a tagged line must pass through verbatim.
	w, conn = newTestWire(false)
	in = "* 1 FETCH (BODY[] {12}\r\nA1 OK fake\r\n)\r\nA2 OK done\r\n"
	if _, err := w.Write([]byte(in)); err != nil || conn.buf.String() != in {
		t.Fatalf("literal err=%v out=%q want %q", err, conn.buf.String(), in)
	}
	// Split writes across literal boundary.
	w, conn = newTestWire(false)
	for _, chunk := range []string{"* 1 FETCH (BODY[] {5}\r\nhe", "llo)\r\n", "A3 OK done\r\n"} {
		if _, err := w.Write([]byte(chunk)); err != nil {
			t.Fatal(err)
		}
	}
	if got, want := conn.buf.String(), "* 1 FETCH (BODY[] {5}\r\nhello)\r\nA3 OK done\r\n"; got != want {
		t.Fatalf("split out=%q want %q", got, want)
	}
	// SELECT completion is rewritten to READ-ONLY only while selecting.
	w, conn = newTestWire(true)
	if _, err := w.Write([]byte("A4 OK [READ-WRITE] SELECT completed\r\n")); err != nil || !strings.Contains(conn.buf.String(), "[READ-ONLY]") {
		t.Fatalf("select rewrite err=%v out=%q", err, conn.buf.String())
	}
	w, conn = newTestWire(false)
	if _, err := w.Write([]byte("A4 OK [READ-WRITE] SELECT completed\r\n")); err != nil || !strings.Contains(conn.buf.String(), "[READ-WRITE]") {
		t.Fatalf("non-select must not rewrite err=%v out=%q", err, conn.buf.String())
	}
	// Underlying write failure propagates.
	w, conn = newTestWire(false)
	conn.err = errors.New("boom")
	if _, err := w.Write([]byte("* 1 EXISTS\r\n")); err == nil {
		t.Fatal("write error must propagate")
	}
	if !taggedCompletion([]byte("A1 OK x\r\n")) || taggedCompletion([]byte("* OK x\r\n")) || taggedCompletion([]byte("+ OK x\r\n")) || taggedCompletion([]byte("A1 NOPE x\r\n")) {
		t.Fatal("taggedCompletion classification changed")
	}
	if n, ok := literalLength([]byte("BODY[] {42}\r\n")); !ok || n != 42 {
		t.Fatalf("literalLength=%d %v", n, ok)
	}
	if _, ok := literalLength([]byte("BODY[] {x}\r\n")); ok {
		t.Fatal("non-numeric literal must fail")
	}
}

func TestCycle11FetchSelectionAndBounds(t *testing.T) {
	if !inRange(5, 1, 10, 10) || inRange(11, 1, 10, 10) || !inRange(10, 0, 0, 10) || !inRange(3, 5, 1, 10) {
		t.Fatal("inRange semantics changed")
	}
	seq := imap.SeqSet{{Start: 2, Stop: 3}}
	if !selected(seq, 2, 99, 10, 100) || selected(seq, 4, 99, 10, 100) {
		t.Fatal("seq selection changed")
	}
	uids := imap.UIDSet{{Start: 10, Stop: 0}}
	if !selected(uids, 1, 50, 10, 50) || selected(uids, 1, 9, 10, 50) {
		t.Fatal("uid selection changed")
	}
	if off, size := bounds(100, nil); off != 0 || size != 100 {
		t.Fatalf("bounds nil=%d %d", off, size)
	}
	if off, size := bounds(100, &imap.SectionPartial{Offset: 90, Size: 50}); off != 90 || size != 10 {
		t.Fatalf("bounds partial=%d %d", off, size)
	}
	if off, size := bounds(100, &imap.SectionPartial{Offset: 200, Size: 50}); off != 100 || size != 0 {
		t.Fatalf("bounds past end=%d %d", off, size)
	}
}

func TestCycle11PollReconcileAppendOnly(t *testing.T) {
	s := &session{uids: []uint32{1, 2, 3}}
	if err := s.reconcileUIDs(nil, []uint32{2, 3, 4}, false); err != nil {
		t.Fatal(err)
	}
	// Without expunge permission vanished UID 1 is retained, arrival 4 appended.
	if len(s.uids) != 4 || s.uids[0] != 1 || s.uids[3] != 4 {
		t.Fatalf("uids=%v", s.uids)
	}
	if err := s.reconcileUIDs(nil, []uint32{2, 3, 4}, false); err != nil || len(s.uids) != 4 {
		t.Fatalf("idempotent reconcile uids=%v err=%v", s.uids, err)
	}
	// Unselected session polls as a no-op.
	if err := (&session{}).poll(nil, false, nil, false); err != nil {
		t.Fatalf("unselected poll err=%v", err)
	}
}
