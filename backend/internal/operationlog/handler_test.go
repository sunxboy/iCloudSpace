package operationlog

import (
	"context"
	"log/slog"
	"testing"
	"time"
)

// Characterization tests for the slog handler projection (Cycle 12
// breadth, written before splitting apply into named helpers).
func TestHandlerProjectsKnownAndMetadataFields(t *testing.T) {
	ring, err := NewRing(Options{})
	if err != nil {
		t.Fatal(err)
	}
	handler := ring.Handler().WithAttrs([]slog.Attr{
		slog.Int64("source_id", 7),
		slog.String("round_key", "round-1"),
		slog.Int("attempt", 2),
		slog.String("phase", "directory"),
		slog.String("outcome", "failed"),
		slog.String("error_code", "bad code!"),
		slog.String("component", "sync"),
		slog.String("unknown_key", "dropped"),
		slog.Any("payload", map[string]string{"x": "y"}),
	})
	record := slog.NewRecord(time.Unix(10, 0), slog.LevelWarn, "ignored message", 0)
	record.AddAttrs(slog.String("outcome", "complete"), slog.Bool("recovered", true))
	if err := handler.Handle(context.Background(), record); err != nil {
		t.Fatal(err)
	}
	page, err := ring.List(Filter{}, Cursor{Limit: 10})
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("List = %+v, %v", page, err)
	}
	event := page.Items[0].Event
	if event.SourceID == nil || *event.SourceID != 7 || event.RoundKey != "round-1" ||
		event.Attempt != 2 || event.Phase != "directory" || event.Outcome != "complete" {
		t.Fatalf("projected event = %+v", event)
	}
	if event.ErrorCode != "redacted_error" {
		t.Fatalf("error_code = %q, want redacted_error", event.ErrorCode)
	}
	if event.Fields["component"] != "sync" || event.Fields["recovered"] != "true" {
		t.Fatalf("metadata fields = %v", event.Fields)
	}
	if _, ok := event.Fields["unknown_key"]; ok {
		t.Fatalf("unknown field retained: %v", event.Fields)
	}
}

func TestHandlerGroupedAttrsAreIgnored(t *testing.T) {
	ring, err := NewRing(Options{})
	if err != nil {
		t.Fatal(err)
	}
	handler := ring.Handler().WithGroup("nested").WithAttrs([]slog.Attr{slog.String("phase", "grouped")})
	record := slog.NewRecord(time.Unix(10, 0), slog.LevelInfo, "msg", 0)
	record.AddAttrs(slog.String("phase", "record"))
	if err := handler.Handle(context.Background(), record); err != nil {
		t.Fatal(err)
	}
	page, err := ring.List(Filter{}, Cursor{Limit: 10})
	if err != nil || len(page.Items) != 1 {
		t.Fatalf("List = %+v, %v", page, err)
	}
	// Grouped handler drops both grouped attrs and record attrs; the
	// ring then fills the default phase.
	if page.Items[0].Phase != "runtime_event" {
		t.Fatalf("phase = %q, want runtime_event default", page.Items[0].Phase)
	}
}

func TestApplyRejectsInvalidNumericFields(t *testing.T) {
	event := Event{Fields: map[string]string{}}
	apply(&event, slog.String("source_id", "-3"))
	apply(&event, slog.String("attempt", "-1"))
	apply(&event, slog.Uint64("attempt", 3))
	if event.SourceID != nil {
		t.Fatalf("source_id = %v, want nil", *event.SourceID)
	}
	if event.Attempt != 3 {
		t.Fatalf("attempt = %d, want 3", event.Attempt)
	}
}
