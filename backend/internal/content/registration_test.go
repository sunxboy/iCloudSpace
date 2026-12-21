package content

import (
	"strings"
	"testing"
)

const registrationAliasForTest = "alias@icloud.com"

func registrationMessageForTest() *Message {
	return &Message{
		HeaderComplete: true,
		BodyComplete:   true,
		Subject:        "OpenAI - Access Deactivated",
		Text:           "Your account associated with " + registrationAliasForTest + " has been deactivated.",
		Recipients: RecipientEvidence{Strong: []RecipientField{
			{Header: "Delivered-To", Tier: 3, Addresses: []string{registrationAliasForTest}, Valid: true},
		}},
	}
}

func registrationDirectoryForTest() *Directory {
	return NewDirectory([]Alias{{ID: "addr-1", Address: registrationAliasForTest, Enabled: true}})
}

func detectForTest(message *Message) (RegistrationBanEvidence, bool) {
	return DetectRegistrationBan(message, SourceRoute{Kind: SourceCustom}, registrationDirectoryForTest(), 1<<20)
}

func TestDetectRegistrationBanHappyPath(t *testing.T) {
	evidence, ok := detectForTest(registrationMessageForTest())
	if !ok {
		t.Fatal("deactivation notification not detected")
	}
	if evidence.AddressID != "addr-1" || evidence.Service != "openai" || evidence.Kind != "account_deactivated" {
		t.Fatalf("evidence = %+v", evidence)
	}
	// Summary carries no source text or address.
	if strings.Contains(evidence.Summary, registrationAliasForTest) || evidence.Summary == "" {
		t.Fatalf("summary = %q", evidence.Summary)
	}
}

func TestDetectRegistrationBanSubjectForms(t *testing.T) {
	for _, tc := range []struct {
		subject string
		want    bool
	}{
		{"OpenAI - Access Deactivated", true},
		{"openai - access deactivated", true},
		{"  OpenAI   -   Access   Deactivated  ", true},
		{"OpenAI - Access Deactivated [case-123]", true},
		{"Re: OpenAI - Access Deactivated", false},
		{"Fwd: OpenAI - Access Deactivated", false},
		{"OpenAI - Access Deactivated - urgent", false},
		{"OpenAI - Access Deactivated []", false},
		{"OpenAI - Access Deactivated [a] [b]", false},
		{"OpenAI - Access Deactivated [unclosed", false},
		{"Your OpenAI account", false},
		{"", false},
	} {
		message := registrationMessageForTest()
		message.Subject = tc.subject
		if _, ok := detectForTest(message); ok != tc.want {
			t.Errorf("subject %q: detected = %v, want %v", tc.subject, ok, tc.want)
		}
	}
}

func TestDetectRegistrationBanRequiresCompleteEvidence(t *testing.T) {
	if _, ok := DetectRegistrationBan(nil, SourceRoute{Kind: SourceCustom}, registrationDirectoryForTest(), 1<<20); ok {
		t.Error("nil message detected")
	}
	if _, ok := DetectRegistrationBan(registrationMessageForTest(), SourceRoute{Kind: SourceCustom}, nil, 1<<20); ok {
		t.Error("nil directory detected")
	}
	for name, mutate := range map[string]func(*Message){
		"incomplete header": func(m *Message) { m.HeaderComplete = false },
		"incomplete body":   func(m *Message) { m.BodyComplete = false },
		"no strong field":   func(m *Message) { m.Recipients.Strong = nil },
		"weak only": func(m *Message) {
			m.Recipients.Weak = m.Recipients.Strong
			m.Recipients.Strong = nil
		},
		"invalid strong field": func(m *Message) { m.Recipients.Strong[0].Valid = false },
		"strong field no addresses": func(m *Message) {
			m.Recipients.Strong[0].Addresses = nil
		},
		"privacy claim only": func(m *Message) {
			m.Recipients.Strong = nil
			m.Recipients.Privacy = []string{"p=" + registrationAliasForTest}
		},
		"body account differs": func(m *Message) {
			m.Text = "Your account associated with someone-else@example.com has been deactivated."
		},
		"no account in body": func(m *Message) { m.Text = "Your access has been deactivated." },
		"conflicting accounts": func(m *Message) {
			m.Text += " The account associated with other@example.com too."
		},
	} {
		message := registrationMessageForTest()
		mutate(message)
		if _, ok := detectForTest(message); ok {
			t.Errorf("%s: detected", name)
		}
	}
	for _, maxBytes := range []int64{0, -1} {
		if _, ok := DetectRegistrationBan(registrationMessageForTest(), SourceRoute{Kind: SourceCustom}, registrationDirectoryForTest(), maxBytes); ok {
			t.Errorf("maxHTMLBytes %d: detected", maxBytes)
		}
	}
	// Delivery to an unknown alias cannot create evidence for our alias even
	// when the body names it.
	message := registrationMessageForTest()
	message.Recipients.Strong[0].Addresses = []string{"unknown@icloud.com"}
	if _, ok := detectForTest(message); ok {
		t.Error("foreign delivery detected")
	}
}

func TestDetectRegistrationBanAccountForms(t *testing.T) {
	for _, text := range []string{
		"account associated with <" + registrationAliasForTest + "> was deactivated",
		"account associated with " + registrationAliasForTest + ".",
		"ACCOUNT   ASSOCIATED   WITH   " + strings.ToUpper(registrationAliasForTest) + " was deactivated",
		"account associated with " + registrationAliasForTest + ", and account associated with " + registrationAliasForTest,
	} {
		message := registrationMessageForTest()
		message.Text = text
		if _, ok := detectForTest(message); !ok {
			t.Errorf("text %q: not detected", text)
		}
	}
}

func TestDetectRegistrationBanHTML(t *testing.T) {
	// Account only in visible HTML still counts.
	message := registrationMessageForTest()
	message.Text = "Access deactivated."
	message.HTML = "<html><body><p>account associated with " + registrationAliasForTest + "</p></body></html>"
	if _, ok := detectForTest(message); !ok {
		t.Error("visible HTML account not detected")
	}
	// Account only in hidden regions / comments / attributes never counts.
	for name, html := range map[string]string{
		"script":    "<script>account associated with " + registrationAliasForTest + "</script><p>hi</p>",
		"style":     "<style>account associated with " + registrationAliasForTest + "</style><p>hi</p>",
		"head":      "<head><title>account associated with " + registrationAliasForTest + "</title></head><p>hi</p>",
		"comment":   "<!-- account associated with " + registrationAliasForTest + " --><p>hi</p>",
		"attribute": `<p title="account associated with ` + registrationAliasForTest + `">hi</p>`,
		"template":  "<template>account associated with " + registrationAliasForTest + "</template><p>hi</p>",
	} {
		message := registrationMessageForTest()
		message.Text = "Access deactivated."
		message.HTML = html
		if _, ok := detectForTest(message); ok {
			t.Errorf("%s: hidden account detected", name)
		}
	}
	// Unclosed hidden region fails conservatively even with a text match.
	message = registrationMessageForTest()
	message.HTML = "<script>never closed"
	if _, ok := detectForTest(message); ok {
		t.Error("unclosed hidden region detected")
	}
	// Oversized HTML fails conservatively.
	message = registrationMessageForTest()
	message.HTML = "<p>" + strings.Repeat("x", 2048) + "</p>"
	if _, ok := DetectRegistrationBan(message, SourceRoute{Kind: SourceCustom}, registrationDirectoryForTest(), 1024); ok {
		t.Error("oversized HTML detected")
	}
	// Text and HTML naming different accounts conflict.
	message = registrationMessageForTest()
	message.HTML = "<p>account associated with other@example.com</p>"
	if _, ok := detectForTest(message); ok {
		t.Error("conflicting text/HTML accounts detected")
	}
}
