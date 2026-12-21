package operationlog

import (
	"context"
	"log/slog"
	"strconv"
)

type safeHandler struct {
	ring    *Ring
	base    Event
	grouped bool
}

func (r *Ring) Handler() slog.Handler {
	return &safeHandler{ring: r, base: Event{Fields: map[string]string{}}}
}
func (*safeHandler) Enabled(context.Context, slog.Level) bool { return true }
func (h *safeHandler) WithAttrs(attrs []slog.Attr) slog.Handler {
	copy := &safeHandler{ring: h.ring, grouped: h.grouped, base: clone(Entry{Event: h.base}).Event}
	if !h.grouped {
		for _, attr := range attrs {
			apply(&copy.base, attr)
		}
	}
	return copy
}
func (h *safeHandler) WithGroup(name string) slog.Handler {
	return &safeHandler{ring: h.ring, base: clone(Entry{Event: h.base}).Event, grouped: h.grouped || name != ""}
}

// attrStringValue projects only scalar slog values; objects, errors and
// other kinds are discarded rather than stringified.
func attrStringValue(attr slog.Attr) (string, bool) {
	switch attr.Value.Kind() {
	case slog.KindString:
		return attr.Value.String(), true
	case slog.KindInt64:
		return strconv.FormatInt(attr.Value.Int64(), 10), true
	case slog.KindUint64:
		return strconv.FormatUint(attr.Value.Uint64(), 10), true
	case slog.KindBool:
		return strconv.FormatBool(attr.Value.Bool()), true
	default:
		return "", false
	}
}

// applyKnownField handles the first-class event fields, reporting whether
// the key was one of them. Unknown keys fall through to bounded metadata.
func applyKnownField(e *Event, key, value string) bool {
	switch key {
	case "source_id":
		if id, err := strconv.ParseInt(value, 10, 64); err == nil && id > 0 {
			e.SourceID = &id
		}
	case "round_key":
		e.RoundKey = token(value, 128)
	case "attempt":
		if n, err := strconv.ParseInt(value, 10, 32); err == nil && n >= 0 {
			e.Attempt = int(n)
		}
	case "phase":
		e.Phase = token(value, 80)
	case "outcome":
		e.Outcome = token(value, 80)
	case "error_code":
		e.ErrorCode = token(value, 80)
		if value != "" && e.ErrorCode == "" {
			e.ErrorCode = "redacted_error"
		}
	default:
		return false
	}
	return true
}
func apply(e *Event, attr slog.Attr) {
	value, ok := attrStringValue(attr)
	if !ok || applyKnownField(e, attr.Key, value) {
		return
	}
	if _, exists := e.Fields[attr.Key]; !exists && len(e.Fields) >= MaximumFields {
		return
	}
	for key, value := range metadataFields(map[string]string{attr.Key: value}) {
		e.Fields[key] = value
	}
}
func (h *safeHandler) Handle(_ context.Context, record slog.Record) error {
	e := clone(Entry{Event: h.base}).Event
	e.OccurredAt, e.Level = record.Time.UnixNano(), record.Level.String()
	if !h.grouped {
		record.Attrs(func(attr slog.Attr) bool { apply(&e, attr); return true })
	}
	h.ring.Append(e)
	return nil
}
