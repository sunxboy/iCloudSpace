// Package application assembles the canonical owners. It never initializes or
// converts a database; a matched installation must already pass startup gates.
package application

import (
	"context"
	"crypto/tls"
	"database/sql"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync/atomic"
	"time"

	"icloudspace/internal/accessimap"
	"icloudspace/internal/accounts"
	"icloudspace/internal/addressauth"
	"icloudspace/internal/addresses"
	"icloudspace/internal/adminauth"
	"icloudspace/internal/blobstore"
	"icloudspace/internal/bodymaintenance"
	"icloudspace/internal/creationengine"
	"icloudspace/internal/externalregistration"
	"icloudspace/internal/httpapi"
	"icloudspace/internal/installation"
	"icloudspace/internal/installationresources"
	"icloudspace/internal/intake"
	"icloudspace/internal/localcleanup"
	"icloudspace/internal/mailout"
	"icloudspace/internal/mailview"
	"icloudspace/internal/networkroute"
	"icloudspace/internal/operationlog"
	"icloudspace/internal/provider/apple"
	"icloudspace/internal/provider/applemail"
	upstream "icloudspace/internal/provider/imap"
	"icloudspace/internal/providersession"
	"icloudspace/internal/rounds"
	"icloudspace/internal/seenworker"
	"icloudspace/internal/sourceguard"
	"icloudspace/internal/syncengine"
	"icloudspace/internal/vault"
)

type Assembly struct {
	Process               installation.Process
	Settings              installation.Settings
	Handler               http.Handler
	Accounts              *accounts.Service
	Addresses             *addresses.Service
	ExternalRegistrations *externalregistration.Service
	Authority             *addressauth.Authority
	ProviderSessions      *providersession.Service
	Mail                  *mailview.Service
	Mailout               *mailout.Service
	Creation              *creationengine.Engine
	Bodies                *bodymaintenance.Service
	LocalCleanup          *localcleanup.Service
	Synchronization       *rounds.Coordinator
	IMAPS                 *accessimap.Service
	Seen                  *seenworker.Service
	Logs                  *operationlog.Service
	Registry              *sourceguard.Registry
	Slots                 *rounds.Slots
	pool                  *upstream.Pool
	files                 *blobstore.Store
	ui                    *httpapi.ManagementUI
	publicUI              *httpapi.PublicViewerUI
	documentation         *httpapi.PublicDocumentation
	serving               atomic.Bool
	processLease          *sql.Conn
	leaseLost             atomic.Bool
	ready                 atomic.Bool
	budgets               installation.Budgets
}

func New(ctx context.Context, db *sql.DB, process installation.Process) (app *Assembly, err error) {
	budgets, err := process.Budgets()
	if err != nil {
		return nil, err
	}
	box, err := process.Vault()
	if err != nil {
		return nil, err
	}
	settings, err := installation.ReadSettings(ctx, db, process.InstallationID, box)
	if err != nil {
		return nil, err
	}
	app = &Assembly{Process: process, Settings: settings, Registry: sourceguard.New(), budgets: budgets}
	owned := app
	defer func() {
		if err != nil {
			owned.Close()
		}
	}()
	// Composition phases run in the original wiring order; any failure
	// returns immediately and the deferred Close releases partial owners.
	build := &assemblyBuild{app: app, db: db, process: process, box: box, settings: settings, budgets: budgets}
	if err = build.buildCore(ctx); err != nil {
		return nil, err
	}
	if err = build.buildAccounts(ctx); err != nil {
		return nil, err
	}
	if err = build.buildSync(ctx); err != nil {
		return nil, err
	}
	if err = build.buildMail(ctx); err != nil {
		return nil, err
	}
	if err = build.buildWorkersAndUI(ctx); err != nil {
		return nil, err
	}
	return app, nil
}

// assemblyBuild carries the composition root's shared locals across wiring
// phases. It is construction state only and is discarded after New returns.
type assemblyBuild struct {
	app          *Assembly
	db           *sql.DB
	process      installation.Process
	box          *vault.Vault
	settings     installation.Settings
	budgets      installation.Budgets
	proxy        *url.URL
	route        *networkroute.Dialer
	archiveBytes int64
	logger       *slog.Logger
}

// draftAccountEligible binds draft credentials to the exact Apple principal:
// direct kind, matching revision, Apple ID (case-insensitive) and DSID.
func draftAccountEligible(account accounts.Revealed, mailbox applemail.AppleMailbox) bool {
	return account.Source.Kind == accounts.AppleDirect && account.Source.Apple != nil &&
		account.Source.Apple.Revision == mailbox.PrincipalRevision &&
		strings.EqualFold(account.Source.Apple.AppleID, mailbox.AppleID) &&
		account.Source.Apple.DSID != nil && *account.Source.Apple.DSID == mailbox.DSID
}

// buildCore wires logging, sync slots, the network route and blob store.
func (b *assemblyBuild) buildCore(ctx context.Context) error {
	var err error
	b.app.Logs, err = operationlog.New(ctx, b.db, b.settings.ID, operationlog.Options{Output: os.Stdout})
	if err != nil {
		return err
	}
	b.logger = slog.New(b.app.Logs.Ring().Handler())
	b.app.Slots, err = rounds.NewSlots(b.app.Registry, b.settings.SyncConcurrency)
	if err != nil {
		return err
	}
	b.proxy, err = b.process.ProxyURL()
	if err != nil {
		return err
	}
	b.route, err = networkroute.New(b.proxy, networkroute.Options{})
	if err != nil {
		return err
	}
	b.archiveBytes, err = archiveReadBudget(ctx, b.db, b.budgets.IncomingMessageBytes)
	if err != nil {
		return err
	}
	b.app.files, err = blobstore.Open(b.process.BlobDirectory, blobstore.Options{MaxBytes: b.archiveBytes})
	if err != nil {
		return err
	}
	return nil
}

// buildAccounts wires account/authority owners and the IMAP pool, in
// dependency order: Accounts' source-change fence resolves Authority lazily.
func (b *assemblyBuild) buildAccounts(ctx context.Context) error {
	var err error
	b.app.Accounts, err = accounts.NewWithSourceChangeFence(ctx, b.db, b.settings.ID, b.box, b.app.Registry, nil, accounts.SourceChangeFence{
		Begin: func(ctx context.Context, g *sourceguard.Lease) (accounts.SourceChangeScope, error) {
			return b.app.Authority.BeginSourceChange(ctx, g)
		},
		Resolve: func(ctx context.Context, g *sourceguard.Lease) error {
			return b.app.Authority.ResolveSourceChange(ctx, g)
		},
	})
	if err != nil {
		return err
	}
	b.app.Authority, err = addressauth.NewAuthority(ctx, b.db, b.settings.ID, b.box, b.app.Registry, nil)
	if err != nil {
		return err
	}
	b.app.LocalCleanup, err = localcleanup.New(ctx, b.db, b.settings.ID, b.app.files, b.app.Registry, localcleanup.Options{
		BeginFence: func(ctx context.Context, g *sourceguard.Lease) (localcleanup.Fence, error) {
			return b.app.Authority.BeginSourceChange(ctx, g)
		},
		ResolveFence: b.app.Authority.ResolveSourceChange,
	})
	if err != nil {
		return err
	}
	b.app.Addresses, err = addresses.New(ctx, b.db, b.settings.ID, b.app.Registry, func(ctx context.Context) (addresses.IssueScope, error) {
		scope, err := b.app.Authority.BeginIssue(ctx)
		if err != nil {
			return addresses.IssueScope{}, err
		}
		return addresses.IssueScope{Close: func() { scope.Close() }, Stage: func(ctx context.Context, tx *sql.Tx, in addresses.IssueRequest) error {
			return scope.Stage(ctx, tx, addressauth.IssueRequest{SourceID: in.SourceID, AddressID: in.AddressID, Generation: in.Generation, Profile: addressauth.Profile(in.Profile), OwnerKey: in.OwnerKey})
		}}, nil
	}, nil)
	if err != nil {
		return err
	}
	b.app.Addresses.LocalAppleCapacity = 750
	registrationHash, err := b.process.ExternalRegistrationKeyHash()
	if err != nil {
		return err
	}
	b.app.ExternalRegistrations, err = externalregistration.New(ctx, externalregistration.Config{DB: b.db, InstallationID: b.settings.ID, Addresses: b.app.Addresses, Authority: b.app.Authority, Guards: b.app.Registry, TokenHash: registrationHash})
	if err != nil {
		return err
	}
	b.app.ProviderSessions, err = providersession.New(ctx, b.db, providersession.Config{InstallationID: b.settings.ID, Registry: b.app.Registry, Vault: b.box, Options: func(providersession.Scope) apple.Options { return apple.Options{ProxyURL: b.proxy} }})
	if err != nil {
		return err
	}
	b.app.pool, err = upstream.NewPool(upstream.Config{MaxIdle: b.settings.SyncConcurrency, DialContext: b.route.DialContext, ConnectTimeout: b.budgets.IMAPDial, TLSHandshakeTimeout: b.budgets.IMAPTLSHandshake, CommandTimeout: b.budgets.SyncSegment})
	if err != nil {
		return err
	}
	return nil
}

// buildSync wires intake and the synchronization coordinator.
func (b *assemblyBuild) buildSync(ctx context.Context) error {
	var err error
	intakeRepo := intake.NewRepository(b.db, b.app.Registry)
	pipeline := intake.New(b.app.Registry, intakeRepo, b.app.files, b.app.pool)
	if err = pipeline.ConfigureLimits(b.budgets.IncomingMessageBytes, b.budgets.BodyBytes); err != nil {
		return err
	}
	roundRepo := rounds.NewPostgres(b.db, b.app.Registry)
	executor, err := syncengine.New(syncengine.Config{Registry: b.app.Registry, Slots: b.app.Slots, Accounts: b.app.Accounts, Sessions: b.app.ProviderSessions, Addresses: b.app.Addresses, Intake: intakeRepo, Pipeline: pipeline, Rounds: roundRepo, MaxPendingSources: b.process.MaximumSources})
	if err != nil {
		return err
	}
	b.app.Synchronization, err = rounds.New(rounds.Config{Workers: b.settings.SyncConcurrency, MaxSources: b.process.MaximumSources, EventCapacity: 2000, AllowDegradedDirectory: true, StepTimeout: b.budgets.SyncSegment, RoundTimeout: b.budgets.SyncRoundActive}, roundRepo, executor, b.app.Registry, b.app.Slots)
	if err != nil {
		return err
	}
	return nil
}

// buildMail wires mail reading, draft/SMTP transports and mailout.
func (b *assemblyBuild) buildMail(ctx context.Context) error {
	var err error
	readLimits := mailview.DefaultLimits()
	readLimits.BodyBytes = b.budgets.BodyBytes
	readLimits.MessageBytes = b.archiveBytes
	b.app.Mail, err = mailview.New(ctx, b.db, b.settings.ID, b.app.Authority, b.app.files, mailview.Options{Limits: readLimits, Wake: func(source int64) { b.app.Synchronization.Wake(source, rounds.Public) }})
	if err != nil {
		return err
	}
	drafts, err := applemail.NewDraftWriter(applemail.DraftConfig{ReadPool: b.app.pool, Credentials: func(ctx context.Context, mailbox applemail.AppleMailbox) (applemail.DraftEndpoint, error) {
		account, err := b.app.Accounts.Reveal(ctx, mailbox.SourceID)
		if err != nil || !draftAccountEligible(account, mailbox) {
			return applemail.DraftEndpoint{}, mailout.ErrIneligible
		}
		endpoint := account.Source.Endpoint
		return applemail.DraftEndpoint{Host: endpoint.Host, Port: uint16(endpoint.Port), Username: endpoint.Username, Password: account.Credentials.IMAPPassword}, nil
	}, AcquireSlot: func(ctx context.Context, gate *sourceguard.Lease) (io.Closer, error) {
		return b.app.Slots.Acquire(ctx, gate)
	}, DialContext: b.route.DialContext})
	if err != nil {
		return err
	}
	smtpProxy, err := b.process.SMTPProxyURL()
	if err != nil {
		return err
	}
	smtpRoute, err := networkroute.New(smtpProxy, networkroute.Options{})
	if err != nil {
		return err
	}
	smtpTransport, err := applemail.NewSMTPTransport(applemail.SMTPConfig{Drafts: drafts, DialContext: smtpRoute.DialContext})
	if err != nil {
		return err
	}
	provider, err := applemail.New(applemail.Config{Sessions: b.app.ProviderSessions, Drafts: drafts, SMTP: smtpTransport})
	if err != nil {
		return err
	}
	b.app.Mailout, err = mailout.New(ctx, b.db, b.settings.ID, b.box, b.app.Registry, provider, mailout.Options{AuthorizeBootstrap: httpapi.AuthorizeMailBootstrap})
	if err != nil {
		return err
	}
	return nil
}

// buildWorkersAndUI wires creation/body/seen workers, IMAPS, the web UIs
// and finally the management handler.
func (b *assemblyBuild) buildWorkersAndUI(ctx context.Context) error {
	var err error
	b.app.Creation, err = creationengine.New(ctx, b.db, b.settings.ID, b.app.Registry, b.app.Addresses, b.app.ProviderSessions.Provider, creationengine.Options{Logger: b.logger})
	if err != nil {
		return err
	}
	b.app.Bodies, err = bodymaintenance.New(ctx, b.db, b.settings.ID, b.app.files, b.app.Registry, bodymaintenance.Options{CapacityBytes: b.settings.ArchiveCapacityBytes})
	if err != nil {
		return err
	}
	b.app.Seen, err = seenworker.New(ctx, b.db, b.settings.ID, b.box, b.app.Registry, b.app.Slots, seenworker.Options{Writer: seenworker.WriterConfig{DialContext: b.route.DialContext}})
	if err != nil {
		return err
	}
	certificate, err := installationresources.Certificate(b.settings)
	if err != nil {
		return errors.New("application: installed IMAPS certificate pair could not be loaded")
	}
	b.app.IMAPS, err = accessimap.New(b.app.Authority, b.app.Mail, accessimap.Options{TLSConfig: &tls.Config{MinVersion: tls.VersionTLS12, Certificates: []tls.Certificate{certificate}}})
	if err != nil {
		return err
	}
	b.app.ui, err = httpapi.NewManagementUIWithRecovery(b.process.WebDirectory, httpapi.ManagementUIPath, b.process.PreviousManagementPath, b.process.RecoveryManagementPath)
	if err != nil {
		return err
	}
	b.app.publicUI, err = httpapi.NewPublicViewerUI(b.process.WebDirectory)
	if err != nil {
		return err
	}
	b.app.documentation, err = httpapi.NewPublicDocumentation(b.process.WebDirectory)
	if err != nil {
		return err
	}
	b.app.Handler, err = b.app.managementHandler(b.db)
	if err != nil {
		return err
	}
	return nil
}

func (app *Assembly) managementHandler(db *sql.DB) (http.Handler, error) {
	process := app.Process
	repository, err := adminauth.NewSQLRepository(db)
	if err != nil {
		return nil, err
	}
	identity, err := adminauth.NewService(repository, time.Duration(process.SessionTTLSeconds)*time.Second)
	if err != nil {
		return nil, err
	}
	auth, err := httpapi.NewManagementAuth(httpapi.AuthOptions{BasePath: httpapi.ManagementUIPath + "/api/control/v1", Identity: identity, TrustedProxies: process.ProxyPrefixes(), SecureCookie: process.ForceSecureCookies})
	if err != nil {
		return nil, err
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), time.Second)
		defer cancel()
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		if !app.ready.Load() || app.leaseLost.Load() || db.PingContext(ctx) != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = io.WriteString(w, "{\"status\":\"unavailable\"}\n")
			return
		}
		_, _ = io.WriteString(w, "{\"status\":\"ok\"}\n")
	})
	auth.Register(mux)
	accountHTTP, err := httpapi.NewManagementAccountsWithReadBarrier(auth, app.Accounts, func(ctx context.Context) (io.Closer, error) { return app.Authority.BeginReveal(ctx) })
	if err != nil {
		return nil, err
	}
	accountHTTP.Register(mux)
	cleanupHTTP, err := httpapi.NewManagementLocalCleanup(auth, app.LocalCleanup, identity)
	if err != nil {
		return nil, err
	}
	cleanupHTTP.Register(mux)
	addressHTTP, err := httpapi.NewManagementAddresses(auth, app.Addresses)
	if err != nil {
		return nil, err
	}
	addressHTTP.Register(mux)
	credentialHTTP, err := httpapi.NewManagementCredentials(auth, app.Authority, identity)
	if err != nil {
		return nil, err
	}
	credentialHTTP.Register(mux)
	exportHTTP, err := httpapi.NewManagementCredentialExports(auth, app.Authority, app.Addresses)
	if err != nil {
		return nil, err
	}
	exportHTTP.Register(mux)
	hmeHTTP, err := httpapi.NewManagementHME(auth, app.Addresses, app.Registry, app.ProviderSessions.Provider)
	if err != nil {
		return nil, err
	}
	hmeHTTP.Register(mux)
	providerHTTP, err := httpapi.NewManagementProviderSessions(auth, app.ProviderSessions, app.Registry)
	if err != nil {
		return nil, err
	}
	providerHTTP.Register(mux)
	mailHTTP, err := httpapi.NewMailAccess(app.Authority, app.Mail)
	if err != nil {
		return nil, err
	}
	mailHTTP.RegisterPublic(mux)
	oauthHTTP, err := httpapi.NewOAuthToken(app.Authority)
	if err != nil {
		return nil, err
	}
	oauthHTTP.Register(mux)
	registrationHTTP, err := httpapi.NewExternalRegistration(app.ExternalRegistrations)
	if err != nil {
		return nil, err
	}
	registrationHTTP.Register(mux)
	if err = mailHTTP.RegisterManagement(mux, auth); err != nil {
		return nil, err
	}
	mailoutHTTP, err := httpapi.NewManagementMailout(auth, app.Addresses, app.Mailout, app.Registry, 4)
	if err != nil {
		return nil, err
	}
	mailoutHTTP.Register(mux)
	creationHTTP, err := httpapi.NewManagementCreation(auth, app.Creation, app.Registry)
	if err != nil {
		return nil, err
	}
	creationHTTP.Register(mux)
	synchronizationHTTP, err := httpapi.NewManagementSynchronization(auth, app.Accounts, app.Synchronization)
	if err != nil {
		return nil, err
	}
	synchronizationHTTP.Register(mux)
	eventsHTTP, err := httpapi.NewManagementEvents(auth, app.Logs)
	if err != nil {
		return nil, err
	}
	eventsHTTP.Register(mux)
	app.ui.Register(mux)
	app.publicUI.Register(mux)
	app.documentation.Register(mux)
	return mux, nil
}

// Close only releases owned protocol/file resources. The process runner drains
// HTTP/IMAPS/workers before this point and closes its database pool last.
func (app *Assembly) Close() error {
	if app == nil {
		return nil
	}
	var result error
	if app.IMAPS != nil {
		result = errors.Join(result, app.IMAPS.Close())
	}
	if app.Seen != nil {
		result = errors.Join(result, app.Seen.Close())
	}
	if app.pool != nil {
		result = errors.Join(result, app.pool.Close())
	}
	if app.ui != nil {
		result = errors.Join(result, app.ui.Close())
	}
	if app.publicUI != nil {
		result = errors.Join(result, app.publicUI.Close())
	}
	if app.documentation != nil {
		result = errors.Join(result, app.documentation.Close())
	}
	if app.files != nil {
		result = errors.Join(result, app.files.Close())
	}
	return result
}
