package application

import (
	"context"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

	"icloudspace/internal/rounds"
)

func TestRequestDrainAndRoundLog(t *testing.T) {
	called := false
	d := &requestDrain{next: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { called = true; w.WriteHeader(204) })}
	w := httptest.NewRecorder()
	d.ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	if !called || w.Code != 204 {
		t.Fatalf("open drain called=%v code=%d", called, w.Code)
	}
	d.stop()
	w = httptest.NewRecorder()
	d.ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	if w.Code != 503 {
		t.Fatalf("closing drain code=%d", w.Code)
	}
	ev := roundLog(rounds.Event{At: 42, Level: "info", Name: "step", Scope: "source", Outcome: "ok",
		Progress: rounds.Progress{RoundID: "r1", Trigger: rounds.Automatic, Attempts: 2, Recovered: true}})
	if ev.OccurredAt != 42 || ev.RoundKey != "r1" || ev.Fields["automatic"] != "true" || ev.Fields["recovered"] != "true" || ev.SourceID != nil {
		t.Fatalf("roundLog %+v", ev)
	}
	p := rounds.Progress{}
	p.Source.SourceID = 9
	ev = roundLog(rounds.Event{Progress: p})
	if ev.SourceID == nil || *ev.SourceID != 9 {
		t.Fatalf("roundLog source %+v", ev.SourceID)
	}
}

func TestServeRejectsNilAndCancelled(t *testing.T) {
	var app *Assembly
	if err := app.Serve(context.Background(), nil, nil); !errors.Is(err, ErrServe) {
		t.Errorf("nil assembly err=%v", err)
	}
	app = &Assembly{}
	if err := app.Serve(context.Background(), nil, nil); !errors.Is(err, ErrServe) {
		t.Errorf("nil listeners err=%v", err)
	}
	ln1, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ln2, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := app.Serve(ctx, ln1, ln2); !errors.Is(err, context.Canceled) {
		t.Errorf("cancelled serve err=%v", err)
	}
}
