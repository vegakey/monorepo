#if canImport(SwiftUI)
import SwiftUI

@MainActor
struct VegaAuthScreens: View {
    @ObservedObject var presenter: VegaAccountPresenter
    @State private var email = ""
    @State private var password = ""
    @State private var code = ""
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.vegaAccountDismiss) private var dismissTray

    private var auth: VegaNativeAuthState? { presenter.snapshot.auth }
    private var knownEmail: String { auth?.email ?? presenter.snapshot.emailChallenge?.email ?? email }
    private var busy: Bool { presenter.isBusy || presenter.snapshot.isLoading }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            screen
            if let error = presenter.error ?? auth?.error { VegaNotice(text: error) }
            if busy && presenter.screen != .loading && auth?.step != .loading { ProgressView().accessibilityLabel("Working") }
        }
        .onChange(of: presenter.screen) { clearSecrets() }
        .onChange(of: presenter.snapshot.contextId) { clearSecrets(); email = "" }
        .onChange(of: presenter.snapshot.identity) { clearSecrets() }
        .onChange(of: presenter.snapshot.emailChallenge?.id) { code = "" }
        .onChange(of: auth?.email) { clearSecrets() }
        .onChange(of: auth?.step) { clearSecrets() }
        .onChange(of: auth?.mode) { clearSecrets() }
        .onChange(of: auth?.oauth) { clearSecrets() }
        .onChange(of: presenter.configuration) { clearSecrets() }
        .onDisappear { clearSecrets() }
    }

    @ViewBuilder private var screen: some View {
        if auth?.step == .loading {
            loading
        } else if auth?.step == .error && presenter.screen != .oauthCallback {
            VegaPage(title: "Authentication needs attention", subtitle: auth?.message) {
                if auth?.error == nil && presenter.error == nil { VegaNotice(text: "The authentication provider reported an error. Try again.") }
                if let oauth = auth?.oauth { authButton("Try again", action: .retryOAuth(requestId: oauth.requestId)) }
                VegaBackButton(presenter: presenter)
            }
        } else {
        switch presenter.screen {
        case .signIn: signIn
        case .email: emailForm
        case .emailVerification: verification
        case .password: passwordForm(create: false)
        case .createPassword: passwordForm(create: true)
        case .passkeySetup: passkeySetup
        case .walletSetup: walletSetup
        case .signInReview: signInReview
        case .connections: connections
        case .signOut: signOut
        case .oauthConsent: oauthConsent
        case .oauthCallback: oauthCallback
        case .completion: completion
        case .loading: loading
        default: VegaPage(title: "Sign in") { VegaBackButton(presenter: presenter) }
        }
        }
    }

    private var signIn: some View {
        VegaPage(title: signInTitle, subtitle: presenter.supports(.sendEmail) ? "Use your email or a passkey to continue." : "Continue with your passkey.") {
            requestedAccess
            expiryRow("Sign-in expires", deadline: presenter.signInExpiresAt)
            if !hasSignInAction { VegaNotice(text: "Sign-in is unavailable from this provider.") }
            if presenter.supports(.sendEmail) {
                emailEntry
                if supports(.signInWithPasskey) || presenter.supports(.signIn) { VegaMethodDivider() }
            }
            authButton("Continue with passkey", action: .signInWithPasskey, image: "touchid", primary: !presenter.supports(.sendEmail))
            if !supports(.signInWithPasskey) && presenter.supports(.signIn) {
                VegaActionButton(title: "Continue with passkey", systemImage: "touchid", primary: !presenter.supports(.sendEmail), disabled: busy) { presenter.perform(.signIn) }
            }
            if hasAlternateMethods {
                DisclosureGroup("More sign-in options") {
                    VStack(spacing: 8) {
                        if presenter.supports(.sendEmail) { accountModePicker }
                        authButton("Create account with passkey", action: .createAccountWithPasskey, image: "plus")
                        if !supports(.createAccountWithPasskey) && presenter.supports(.createAccount) {
                            VegaActionButton(title: "Create account", primary: false, disabled: busy) { presenter.perform(.createAccount) }
                        }
                        authButton("Use a phone", action: .signInWithPhone, image: "iphone")
                        if presenter.supports(.restore) {
                            VegaActionButton(title: "Restore account", primary: false, disabled: busy) { presenter.perform(.restore) }
                        }
                    }.padding(.top, 8)
                }.vegakeyFont(.body).tint(VegakeyTheme.text(in: colorScheme))
            }
        }
        .onAppear { if email.isEmpty { email = auth?.email ?? "" } }
    }

    private var signInTitle: String {
        if auth?.mode == .create { return "Create your account" }
        if hasRequestedAccess, let name = presenter.configuration.requestingAppName { return "Sign in to \(name)" }
        return "Sign in to Vegakey"
    }

    @ViewBuilder private var accountModePicker: some View {
        if supports(.selectMode(.signIn)) {
            Picker("Account", selection: Binding(get: { auth?.mode ?? .signIn }, set: { clearSecrets(); perform(.selectMode($0)) })) {
                Text("Sign in").tag(VegaNativeAuthState.Mode.signIn)
                Text("Create account").tag(VegaNativeAuthState.Mode.create)
            }.pickerStyle(.segmented).disabled(busy)
        }
    }

    private var emailEntry: some View {
        VStack(spacing: 8) {
            TextField("Email address", text: $email)
                #if os(iOS)
                .textContentType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                .keyboardType(.emailAddress).submitLabel(.continue)
                #endif
                .textFieldStyle(VegaInputStyle()).disabled(busy).onSubmit { sendEmail() }
            VegaActionButton(title: busy ? "Checking…" : "Continue with email", systemImage: "envelope", disabled: busy || !validEmail) { sendEmail() }
        }
    }

    private var hasAlternateMethods: Bool {
        supports(.createAccountWithPasskey) || presenter.supports(.createAccount) || supports(.signInWithPhone) || presenter.supports(.restore) ||
        (presenter.supports(.sendEmail) && supports(.selectMode(.signIn)))
    }

    private var hasRequestedAccess: Bool {
        !(presenter.configuration.requestedPermissions ?? []).isEmpty || !(presenter.configuration.grantDetails ?? []).isEmpty
    }

    @ViewBuilder private var requestedAccess: some View {
        if hasRequestedAccess {
            VegaCard {
                VegaSectionHeader(title: "Requested access")
                permissionRows(presenter.configuration.requestedPermissions ?? [])
                ForEach(Array((presenter.configuration.grantDetails ?? []).enumerated()), id: \.offset) { index, grant in
                    VegaJSONDisclosure(title: "Grant \(index + 1)", value: grant)
                }
            }
        }
    }

    private func permissionRows(_ permissions: [String]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(permissions.enumerated()), id: \.offset) { index, permission in
                if index > 0 { VegaDivider() }
                Label(permission, systemImage: "checkmark").vegakeyFont(.body)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var emailForm: some View {
        VegaPage(title: auth?.mode == .create ? "Create an email account" : "Continue with email") {
            accountModePicker
            if presenter.supports(.sendEmail) {
                emailEntry
            } else { VegaNotice(text: "Email sign-in is unavailable from this provider.") }
            VegaBackButton(presenter: presenter)
        }
        .onAppear { if email.isEmpty { email = auth?.email ?? "" } }
    }

    private var verification: some View {
        VegaPage(title: "Check your email", subtitle: "Enter the code sent to \(knownEmail).") {
            if let challenge = presenter.snapshot.emailChallenge {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let now = context.date.timeIntervalSince1970 * 1000
                    let expired = now >= challenge.expiresAt
                    let remaining = max(0, Int(ceil(((challenge.resendAllowedAt ?? 0) - now) / 1000)))
                    VStack(alignment: .leading, spacing: 16) {
                        VegaOTPInput(code: $code, codeLength: challenge.codeLength,
                                     isInvalid: presenter.error != nil || auth?.error != nil, isEnabled: !busy && !expired)
                        if expired { VegaNotice(text: "This code has expired. Request a new code.") }
                        if presenter.supports(.verifyEmail) {
                            VegaActionButton(title: "Verify email", disabled: busy || expired || code.count != challenge.codeLength) {
                                let submitted = code; code = ""
                                presenter.perform(.native(.verifyEmail(challengeId: challenge.id, code: submitted)))
                            }
                        }
                        if presenter.supports(.resendEmail) {
                            VegaActionButton(title: remaining > 0 ? "Resend in \(remaining)s" : "Resend code", primary: false, disabled: busy || remaining > 0) {
                                code = ""; presenter.perform(.native(.resendEmail(challengeId: challenge.id)))
                            }
                        }
                    }
                }
                if !presenter.supports(.verifyEmail) && !presenter.supports(.resendEmail) { VegaNotice(text: "Email verification is unavailable from this provider.") }
            } else { VegaNotice(text: "No email verification is pending.") }
            VegaActionButton(title: "Use a different email", primary: false, disabled: busy) { clearSecrets(); presenter.navigate(.email) }
        }
    }

    private func passwordForm(create: Bool) -> some View {
        VegaPage(title: create ? "Create a password" : "Enter your password", subtitle: knownEmail) {
            VStack(alignment: .leading, spacing: 8) {
                Text("Password").vegakeyFont(.caption).foregroundStyle(VegakeyTheme.muted(in: colorScheme))
                SecureField(create ? "Create a password" : "Enter your password", text: $password)
                #if os(iOS)
                .textContentType(create ? .newPassword : .password)
                #endif
                .textFieldStyle(VegaInputStyle()).disabled(busy)
                .onSubmit { submitPassword(create: create) }
                if create { Text("Use \(auth?.passwordMinimumLength ?? 8)–\(auth?.passwordMaximumLength ?? 128) characters.").vegakeyFont(.caption).foregroundStyle(VegakeyTheme.muted(in: colorScheme)) }
            }
            if supports(.password(email: "", password: "", mode: .signIn)) {
                VegaActionButton(title: create ? "Create account" : "Sign in", disabled: busy || !validPassword || knownEmail.isEmpty) { submitPassword(create: create) }
            } else { VegaNotice(text: "Password authentication is unavailable from this provider.") }
            VegaActionButton(title: "Back to email", primary: false, disabled: busy) { clearSecrets(); presenter.navigate(.email) }
        }
    }

    private var passkeySetup: some View {
        VegaPage(title: "Create a passkey", subtitle: "Use your device to sign in as \(knownEmail) next time.") {
            if presenter.supports(.setupPasskey) {
                VegaActionButton(title: "Create passkey", systemImage: "touchid", disabled: busy || !presenter.hasIdentity) { presenter.perform(.native(.setupPasskey)) }
            } else { VegaNotice(text: "Passkey setup is unavailable from this provider.") }
            if auth?.passkeyRequired != true { authButton("Not now", action: .skipPasskey) }
        }
    }

    private var walletSetup: some View {
        VegaPage(title: "Finish wallet setup", subtitle: "Continue setting up the wallet for your saved passkey.") {
            if presenter.supports(.setupWallet) {
                VegaActionButton(title: "Finish wallet setup", disabled: busy || !presenter.hasIdentity) { presenter.perform(.native(.setupWallet)) }
            } else { VegaNotice(text: "Wallet setup is unavailable from this provider.") }
        }
    }

    private var signInReview: some View {
        VegaPage(title: "Authorize this app", subtitle: "Approve to let \(presenter.configuration.requestingAppName ?? "this app") use the access listed below.") {
            requestedAccess
            VegaCard {
                if let origin = presenter.configuration.requestingOrigin { VegaDetailRow(title: "Application", value: origin) }
                if let kind = presenter.configuration.signInRequestKind { VegaDetailRow(title: "Request", value: kind) }
                expiryRow("Sign-in expires", deadline: presenter.signInExpiresAt)
                if let deadline = presenter.configuration.signInExpiresAt, deadline != presenter.signInExpiresAt {
                    expiryRow("Request expires", deadline: deadline)
                }
            }
            if let identity = presenter.snapshot.identity {
                VegaCard {
                    Label(identity.method == .email ? "Email account" : "Passkey account", systemImage: identity.method == .email ? "envelope" : "touchid")
                        .vegakeyFont(.caption).foregroundStyle(VegakeyTheme.muted(in: colorScheme))
                    Text(identity.label).vegakeyFont(.body).textSelection(.enabled)
                    if let email = identity.email, email != identity.label { VegaDetailRow(title: "Email", value: email) }
                    if let deadline = identity.expiresAt { expiryRow("Account expires", deadline: deadline) }
                }
            }
            if let notice = presenter.configuration.signInReviewNotice { VegaNotice(text: notice) }
            TimelineView(.periodic(from: .now, by: 1)) { _ in
                let expired = presenter.isSignInExpired || presenter.isExpired(presenter.snapshot.identity?.expiresAt)
                VStack(alignment: .leading, spacing: 16) {
                    if expired { VegaNotice(text: "This sign-in request or account session has expired.") }
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { signInDecisions(expired: expired) }
                        VStack(spacing: 8) { signInDecisions(expired: expired) }
                    }
                }
            }
        }
    }

    @ViewBuilder private func signInDecisions(expired: Bool) -> some View {
        VegaActionButton(title: "Deny", primary: false, disabled: busy) { presenter.perform(.deny) }
        if let identity = presenter.snapshot.identity, let value = try? VegaUIJSON.encoded(identity), presenter.supports(.approveSignIn) {
            VegaActionButton(title: "Approve", disabled: busy || expired || !presenter.hasIdentity) { presenter.perform(.approveSignIn(identity: value)) }
        }
    }

    private var connections: some View {
        VegaPage(title: "Connections", subtitle: "Manage how you connect to your account.") {
            VegaCard {
                if let identity = presenter.snapshot.identity {
                    VegaDetailRow(title: "Account", value: identity.label)
                    VegaStatusBadge(title: passkeyStatus(identity), systemImage: "key")
                    if let device = presenter.snapshot.connection?.deviceName ?? presenter.configuration.passkeyDeviceName { VegaDetailRow(title: "Device", value: device) }
                    VegaDetailRow(title: "Sign-in method", value: identity.method.rawValue)
                } else { Text("No confirmed account connection.") }
                if let wallet = presenter.snapshot.wallet {
                    VegaAddressRow(value: wallet.address)
                } else if let session = presenter.snapshot.account.session {
                    VegaAddressRow(value: session.account.address)
                }
            }
            if presenter.supports(.verifyPasskey) {
                VegaActionButton(title: "Verify passkey", systemImage: "touchid", disabled: busy || !presenter.hasIdentity) { presenter.perform(.verifyPasskey) }
            }
            if presenter.supports(.signOut) {
                VegaActionButton(title: "Sign out", primary: false, disabled: busy) { presenter.navigate(.signOut) }
            }
            VegaBackButton(presenter: presenter)
        }
    }

    private func passkeyStatus(_ identity: VegaNativeIdentity) -> String {
        switch presenter.snapshot.connection?.passkeyStatus {
        case .checking: return "Checking…"
        case .unverified: return "Not verified"
        case .verified: return "Verified on this device"
        case .usedForSignIn: return "Used to sign in"
        case .notLinked: return "Not linked"
        case nil: return identity.hasPasskey ? "Linked" : "Not linked"
        }
    }

    private var signOut: some View {
        VegaPage(title: "Sign out?", subtitle: "You can sign in again with your email or passkey. Your account and passkeys will remain available.") {
            if let identity = presenter.snapshot.identity { VegaDetailRow(title: "Account", value: identity.label) }
            HStack(spacing: 8) {
                VegaActionButton(title: "Cancel", primary: false, disabled: busy) { clearSecrets(); presenter.navigate(.connections) }
                if presenter.supports(.signOut) {
                    VegaActionButton(title: "Sign out", disabled: busy) { presenter.perform(.signOut) }
                }
            }
        }
    }

    private var oauthConsent: some View {
        VegaPage(title: "Connection requested") {
            if let oauth = auth?.oauth {
                Text("\(oauth.clientName) has requested to connect to your account with the following permissions.").vegakeyFont(.body)
                    .foregroundStyle(VegakeyTheme.muted(in: colorScheme))
                if oauth.origin != nil || oauth.accountLabel != nil || oauth.expiresAt != nil {
                    VegaCard {
                        if let origin = oauth.origin { VegaDetailRow(title: "Application origin", value: origin) }
                        if let account = oauth.accountLabel { VegaDetailRow(title: "Account", value: account) }
                        if let deadline = oauth.expiresAt { expiryRow("Request expires", deadline: deadline) }
                    }
                }
                VegaCard {
                    VegaSectionHeader(title: "Allowed permissions")
                    permissionRows(oauth.permissions)
                }
                TimelineView(.periodic(from: .now, by: 1)) { _ in
                    let expired = presenter.isExpired(oauth.expiresAt)
                    VStack(alignment: .leading, spacing: 16) {
                        if expired { VegaNotice(text: "This connection request has expired.") }
                        HStack(spacing: 8) {
                            authButton("Deny", action: .denyOAuth(requestId: oauth.requestId))
                            if supports(.approveOAuth(requestId: oauth.requestId)) {
                                VegaActionButton(title: "Allow", disabled: busy || expired || !presenter.hasIdentity || oauth.status != .pending) {
                                    perform(.approveOAuth(requestId: oauth.requestId))
                                }
                            }
                        }
                    }
                }
                if !supports(.approveOAuth(requestId: oauth.requestId)) { VegaNotice(text: "Connection approval is unavailable from this provider.") }
            } else { VegaNotice(text: "Waiting for a verified connection request.") }
        }
    }

    private var oauthCallback: some View {
        VegaPage(title: "Returning to the application", subtitle: auth?.message) {
            if let oauth = auth?.oauth {
                switch oauth.status {
                case .pending:
                    ProgressView("Finishing sign-in…")
                    authButton("Continue", action: .finishOAuth(requestId: oauth.requestId))
                case .completed: VegaStatusBadge(title: "Sign-in completed", systemImage: "checkmark")
                case .cancelled: VegaStatusBadge(title: "Sign-in was cancelled", systemImage: "xmark")
                case .failed:
                    if auth?.error == nil && presenter.error == nil { Text("Sign-in could not be completed.") }
                    authButton("Try again", action: .retryOAuth(requestId: oauth.requestId))
                }
            } else { Text("Waiting for the authentication provider.") }
        }
    }

    private var completion: some View {
        VStack(alignment: .leading, spacing: 24) {
            VegakeyBrandMark(size: 40)
            VegaPage(title: presenter.snapshot.completion?.title ?? "Account status", subtitle: presenter.snapshot.completion?.message ?? auth?.message) {
                if let state = presenter.snapshot.completion {
                    if state.phase == .loading || state.phase == .closing { ProgressView() }
                } else if let identity = presenter.snapshot.identity, presenter.hasIdentity {
                    VegaDetailRow(title: "Signed in as", value: identity.label)
                }
                VegaActionButton(title: "Done", primary: false) {
                    clearSecrets(); presenter.cancel()
                    if let dismissTray { dismissTray() } else { presenter.perform(.close) }
                }
            }
        }
    }

    private var loading: some View {
        VStack(alignment: .leading, spacing: 24) {
            VegakeyBrandMark(size: 40)
            VegaPage(title: "Loading", subtitle: auth?.message) {
                ProgressView().accessibilityLabel("Loading account")
            }
        }
    }

    private func expiryRow(_ title: String, deadline: Double) -> some View {
        VegaDetailRow(title: title, value: deadline.isFinite && deadline > 0 && deadline <= 8_640_000_000_000_000
            ? Date(timeIntervalSince1970: deadline / 1000).formatted(date: .abbreviated, time: .shortened)
            : "Invalid expiry")
    }
    private func supports(_ action: VegaNativeAuthAction) -> Bool { auth?.supportedActions.contains(action.name) == true }
    private func perform(_ action: VegaNativeAuthAction) {
        guard !busy, supports(action) else { return }
        presenter.perform(.native(.auth(action)))
    }
    @ViewBuilder private func authButton(_ title: String, action: VegaNativeAuthAction, image: String? = nil, primary: Bool = false) -> some View {
        if supports(action) {
            VegaActionButton(title: title, systemImage: image, primary: primary, disabled: busy) { perform(action) }
        }
    }
    private var hasSignInAction: Bool {
        presenter.supports(.sendEmail) || presenter.supports(.signIn) || presenter.supports(.createAccount) ||
        presenter.supports(.restore) || supports(.signInWithPasskey) || supports(.createAccountWithPasskey) || supports(.signInWithPhone)
    }
    private var validEmail: Bool {
        let value = email.trimmingCharacters(in: .whitespacesAndNewlines)
        return value.contains("@") && !value.contains(where: \.isWhitespace) && value.split(separator: "@").count == 2
    }
    private var validPassword: Bool {
        password.count >= max(8, auth?.passwordMinimumLength ?? 8) && password.count <= (auth?.passwordMaximumLength ?? 128)
    }
    private func sendEmail() {
        guard !busy, validEmail, presenter.supports(.sendEmail) else { return }
        presenter.perform(.native(.sendEmail(email: email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())))
    }
    private func submitPassword(create: Bool) {
        guard !busy, validPassword, !knownEmail.isEmpty else { return }
        let action = VegaNativeAuthAction.password(email: knownEmail, password: password, mode: create ? .create : .signIn)
        guard supports(action) else { return }
        password = ""; perform(action)
    }
    private func clearSecrets() { password = ""; code = "" }
}
#endif
