package adminauth

import (
	"context"
	"errors"
	"strings"
	"testing"
)

func TestCycle11LoginInputValidation(t *testing.T) {
	s := &Service{}
	for _, c := range [][2]string{{"", "pw"}, {"   ", "pw"}, {strings.Repeat("u", MaxUsernameBytes+1), "pw"}, {"user", ""}, {"user", strings.Repeat("p", MaxLoginPasswordBytes+1)}} {
		if _, err := s.Login(context.Background(), c[0], c[1]); !errors.Is(err, ErrInvalidInput) {
			t.Errorf("Login(%q len(pw)=%d) err=%v want ErrInvalidInput", c[0], len(c[1]), err)
		}
	}
}

func TestCycle11OpaqueAndCSRFGuards(t *testing.T) {
	s := &Service{}
	if s.ValidateCSRF(Session{}, "token") {
		t.Error("unverified session must not validate CSRF")
	}
	if err := s.Logout(context.Background(), ""); err != nil {
		t.Errorf("empty logout is idempotent: %v", err)
	}
	if _, err := s.Authenticate(context.Background(), ""); !errors.Is(err, ErrUnauthenticated) {
		t.Errorf("empty session err=%v", err)
	}
	if _, err := NewService(nil, 0); err == nil {
		t.Error("NewService nil repository must fail")
	}
}
