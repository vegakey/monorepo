// Swift 5.10 Foundation lacks Sendable annotations on URLSessionTaskDelegate.
@preconcurrency import Foundation

@MainActor
public protocol VegaAccountTransport: AnyObject {
    func request(_ path: String, method: String, body: VegaJSON?) async throws -> VegaJSON
    /// Cancel outstanding work while retaining credentials for server sign-out.
    func cancelPendingRequests()
    func reset()
}

public extension VegaAccountTransport {
    func cancelPendingRequests() { }

    func request(_ path: String, method: String = "GET", body: VegaJSON? = nil) async throws -> VegaJSON {
        try await request(path, method: method, body: body)
    }
}

/// Implement with a secure native store such as Keychain. Cookie data is private
/// transport state and must never be included in account snapshots or diagnostics.
@MainActor
public protocol VegaAccountCredentialStore: AnyObject {
    func load() throws -> Data?
    func save(_ data: Data) throws
    func clear() throws
}

@MainActor
public final class VegaHTTPAccountTransport: VegaAccountTransport {
    public let baseURL: URL
    public let origin: String

    private let policy: AccountURLPolicy
    private let credentialStore: (any VegaAccountCredentialStore)?
    private let configuration: URLSessionConfiguration
    private var epoch: AccountTransportEpoch

    /// `baseURL` is the complete account API prefix, e.g.
    /// `https://api.example.com/api/v1/account`. `origin` is the trusted HTTPS
    /// relying-party origin, e.g. `https://example.com`.
    /// HTTP API URLs are allowed only for localhost, 127.0.0.1, or ::1.
    /// A supplied configuration can customize timeouts and protocol classes;
    /// its cookie, credential, and cache stores are always replaced.
    public init(
        baseURL: URL,
        origin: String,
        credentialStore: (any VegaAccountCredentialStore)? = nil,
        configuration: URLSessionConfiguration = .ephemeral
    ) throws {
        let policy = try AccountURLPolicy(baseURL: baseURL)
        guard let originURL = URL(string: origin),
              let components = URLComponents(url: originURL, resolvingAgainstBaseURL: false),
              components.scheme?.lowercased() == "https", components.host?.isEmpty == false,
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              components.path.isEmpty || components.path == "/" else {
            throw VegaAccountError(code: "invalid_origin", message: "The account origin must be a trusted HTTPS origin.")
        }
        self.baseURL = policy.baseURL
        self.origin = AccountURLPolicy.origin(of: originURL)
        self.policy = policy
        self.credentialStore = credentialStore
        self.configuration = configuration.copy() as! URLSessionConfiguration
        self.epoch = Self.makeEpoch(configuration: self.configuration, policy: policy, origin: self.origin)
        if let data = try credentialStore?.load() {
            try hydrate(data, into: epoch.cookies)
        }
    }

    public func request(_ path: String, method: String = "GET", body: VegaJSON? = nil) async throws -> VegaJSON {
        let url = try policy.url(for: path)
        guard !method.isEmpty, method.utf8.allSatisfy({ (65...90).contains($0) || (97...122).contains($0) }) else {
            throw VegaAccountError(code: "invalid_method", message: "The HTTP method is invalid.")
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData)
        request.httpMethod = method.uppercased()
        request.setValue(origin, forHTTPHeaderField: "Origin")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        if let body { request.httpBody = try JSONEncoder().encode(body) }

        let activeEpoch = epoch
        if let cookieHeader = HTTPCookie.requestHeaderFields(with: activeEpoch.cookies.cookies(for: url) ?? [])["Cookie"] {
            request.setValue(cookieHeader, forHTTPHeaderField: "Cookie")
        }
        let data: Data
        let response: URLResponse
        do {
            try Task.checkCancellation()
            (data, response) = try await activeEpoch.session.data(for: request)
        } catch {
            guard epoch === activeEpoch, !Task.isCancelled else { throw CancellationError() }
            if (error as? URLError)?.code == .cancelled { throw CancellationError() }
            throw VegaAccountError(code: "transport_error", message: error.localizedDescription)
        }
        // URLSession may finish concurrently with invalidateAndCancel(). The old
        // session owns a different jar, and only the current epoch may persist it.
        guard epoch === activeEpoch else { throw CancellationError() }
        try Task.checkCancellation()
        guard let response = response as? HTTPURLResponse,
              let responseURL = response.url, policy.allows(responseURL) else {
            throw VegaAccountError(code: "invalid_response", message: "The account server returned an invalid response.")
        }
        if (300..<400).contains(response.statusCode) {
            throw VegaAccountError(code: "redirect_rejected", message: "The account server redirected outside the permitted API.", status: response.statusCode)
        }
        policy.receiveCookies(from: response, into: activeEpoch.cookies)
        try persist(activeEpoch.cookies)
        let value: VegaJSON
        if data.isEmpty { value = .null }
        else if let decoded = try? JSONDecoder().decode(VegaJSON.self, from: data) { value = decoded }
        else {
            throw VegaAccountError(code: "invalid_response", message: "The account server returned invalid JSON.", status: response.statusCode)
        }
        guard (200..<300).contains(response.statusCode) else {
            let nested = value["error"]
            throw VegaAccountError(
                code: nested?["code"]?.string ?? value["code"]?.string ?? "http_\(response.statusCode)",
                message: nested?["message"]?.string ?? value["message"]?.string ?? nested?.string ?? HTTPURLResponse.localizedString(forStatusCode: response.statusCode),
                status: response.statusCode
            )
        }
        return value
    }

    public func cancelPendingRequests() {
        let oldEpoch = epoch
        epoch = Self.makeEpoch(configuration: configuration, policy: policy, origin: origin)
        for cookie in oldEpoch.cookies.cookies ?? [] where policy.acceptsCookie(cookie) {
            epoch.cookies.setCookie(cookie)
        }
        oldEpoch.session.invalidateAndCancel()
    }

    public func reset() {
        let oldEpoch = epoch
        epoch = Self.makeEpoch(configuration: configuration, policy: policy, origin: origin)
        oldEpoch.session.invalidateAndCancel()
        // The protocol cannot report reset errors. Secure stores should make
        // clear reliable; the in-memory epoch is isolated even if clearing fails.
        try? credentialStore?.clear()
    }

    deinit { epoch.session.invalidateAndCancel() }

    private static func makeEpoch(configuration: URLSessionConfiguration, policy: AccountURLPolicy, origin: String) -> AccountTransportEpoch {
        let isolated = configuration.copy() as! URLSessionConfiguration
        let cookies = URLSessionConfiguration.ephemeral.httpCookieStorage!
        isolated.httpCookieStorage = cookies
        isolated.httpShouldSetCookies = true
        isolated.httpCookieAcceptPolicy = .always
        isolated.urlCredentialStorage = nil
        isolated.httpAdditionalHeaders = nil
        isolated.urlCache = nil
        isolated.requestCachePolicy = .reloadIgnoringLocalCacheData
        let delegate = AccountRedirectDelegate(policy: policy, origin: origin, cookies: cookies)
        return AccountTransportEpoch(session: URLSession(configuration: isolated, delegate: delegate, delegateQueue: nil), cookies: cookies)
    }

    private func persist(_ storage: HTTPCookieStorage) throws {
        guard let credentialStore else { return }
        let cookies = (storage.cookies ?? []).filter { policy.acceptsCookie($0) }
        let properties = cookies.compactMap { cookie -> [String: Any]? in
            guard let properties = cookie.properties else { return nil }
            return Dictionary(uniqueKeysWithValues: properties.map { key, value in
                (key.rawValue, (value as? URL)?.absoluteString ?? value)
            })
        }
        let envelope: [String: Any] = ["version": 1, "scope": baseURL.absoluteString, "cookies": properties]
        try credentialStore.save(PropertyListSerialization.data(fromPropertyList: envelope, format: .binary, options: 0))
    }

    private func hydrate(_ data: Data, into storage: HTTPCookieStorage) throws {
        guard let envelope = try PropertyListSerialization.propertyList(from: data, options: [], format: nil) as? [String: Any],
              envelope["version"] as? Int == 1,
              envelope["scope"] as? String == baseURL.absoluteString,
              let cookies = envelope["cookies"] as? [[String: Any]] else { return }
        for properties in cookies {
            let keyed = Dictionary(uniqueKeysWithValues: properties.map { (HTTPCookiePropertyKey($0.key), $0.value) })
            guard let cookie = HTTPCookie(properties: keyed), policy.acceptsCookie(cookie) else { continue }
            storage.setCookie(cookie)
        }
    }
}

// Both Foundation stores support concurrent access; immutable ownership lets
// deinit invalidate the session without entering the main actor.
private final class AccountTransportEpoch: @unchecked Sendable {
    let session: URLSession
    let cookies: HTTPCookieStorage

    init(session: URLSession, cookies: HTTPCookieStorage) {
        self.session = session
        self.cookies = cookies
    }
}

private struct AccountURLPolicy {
    let baseURL: URL
    let pathPrefix: String

    init(baseURL: URL) throws {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
              Self.supportedEndpoint(components),
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              Self.safePath(components.percentEncodedPath) else {
            throw VegaAccountError(code: "invalid_base_url", message: "The account API URL must use HTTPS or loopback HTTP, without credentials, query, or fragment.")
        }
        while components.percentEncodedPath.hasSuffix("/") { components.percentEncodedPath.removeLast() }
        self.baseURL = components.url!
        self.pathPrefix = components.percentEncodedPath
    }

    static func origin(of url: URL) -> String {
        let scheme = url.scheme!.lowercased()
        var host = url.host!.lowercased()
        if host.contains(":") && !host.hasPrefix("[") { host = "[" + host + "]" }
        let defaultPort = scheme == "https" ? 443 : 80
        let port = url.port.flatMap { $0 == defaultPort ? nil : ":\($0)" } ?? ""
        return "\(scheme)://\(host)\(port)"
    }

    private static func supportedEndpoint(_ components: URLComponents) -> Bool {
        guard let host = components.host?.lowercased(), !host.isEmpty else { return false }
        if components.scheme?.lowercased() == "https" { return true }
        let unbracketed = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        return components.scheme?.lowercased() == "http" && ["localhost", "127.0.0.1", "::1"].contains(unbracketed)
    }

    func url(for path: String) throws -> URL {
        guard !path.hasPrefix("//"), !path.contains("\\"),
              let relative = URLComponents(string: path),
              relative.scheme == nil, relative.host == nil,
              relative.user == nil, relative.password == nil, relative.fragment == nil,
              Self.safePath(relative.percentEncodedPath) else {
            throw VegaAccountError(code: "invalid_path", message: "The request path must stay within the account API.")
        }
        var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        let suffix = relative.percentEncodedPath.hasPrefix("/") ? String(relative.percentEncodedPath.dropFirst()) : relative.percentEncodedPath
        components.percentEncodedPath = pathPrefix + (suffix.isEmpty ? "" : "/" + suffix)
        components.percentEncodedQuery = relative.percentEncodedQuery
        guard let url = components.url, allows(url) else {
            throw VegaAccountError(code: "invalid_path", message: "The request path must stay within the account API.")
        }
        return url
    }

    func allows(_ url: URL) -> Bool {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              Self.supportedEndpoint(components),
              components.user == nil, components.password == nil, components.fragment == nil,
              Self.origin(of: url) == Self.origin(of: baseURL), Self.safePath(components.percentEncodedPath) else { return false }
        return components.percentEncodedPath == pathPrefix || components.percentEncodedPath.hasPrefix(pathPrefix + "/")
    }

    func acceptsCookie(_ cookie: HTTPCookie) -> Bool {
        let domain = cookie.domain.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
        let host = baseURL.host!.lowercased()
        return !domain.isEmpty && (host == domain || host.hasSuffix("." + domain)) && (cookie.expiresDate.map { $0 > Date() } ?? true)
    }

    func receiveCookies(from response: HTTPURLResponse, into storage: HTTPCookieStorage) {
        guard let url = response.url, allows(url) else { return }
        let headers = Dictionary(uniqueKeysWithValues: response.allHeaderFields.map { (String(describing: $0.key), String(describing: $0.value)) })
        for cookie in HTTPCookie.cookies(withResponseHeaderFields: headers, for: url) {
            // Include expiry cookies so the jar can delete old credentials.
            let domain = cookie.domain.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
            let host = baseURL.host!.lowercased()
            if !domain.isEmpty && (host == domain || host.hasSuffix("." + domain)) {
                storage.setCookie(cookie)
            }
        }
    }

    private static func safePath(_ path: String) -> Bool {
        for segment in path.split(separator: "/", omittingEmptySubsequences: false) {
            var decoded = String(segment)
            for _ in 0..<4 {
                guard let next = decoded.removingPercentEncoding else { return false }
                if next == decoded { break }
                decoded = next
            }
            if decoded == "." || decoded == ".." || decoded.contains("/") || decoded.contains("\\") || decoded.contains("%") { return false }
        }
        return true
    }
}

private final class AccountRedirectDelegate: NSObject, URLSessionTaskDelegate {
    let policy: AccountURLPolicy
    let origin: String
    let cookies: HTTPCookieStorage

    init(policy: AccountURLPolicy, origin: String, cookies: HTTPCookieStorage) {
        self.policy = policy
        self.origin = origin
        self.cookies = cookies
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        guard let url = request.url, policy.allows(url),
              ["GET", "HEAD"].contains(task.originalRequest?.httpMethod ?? "GET") else { completionHandler(nil); return }
        policy.receiveCookies(from: response, into: cookies)
        var safeRequest = request
        safeRequest.setValue(HTTPCookie.requestHeaderFields(with: cookies.cookies(for: url) ?? [])["Cookie"], forHTTPHeaderField: "Cookie")
        safeRequest.setValue(origin, forHTTPHeaderField: "Origin")
        safeRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        safeRequest.setValue("application/json", forHTTPHeaderField: "Content-Type")
        safeRequest.setValue("no-store", forHTTPHeaderField: "Cache-Control")
        completionHandler(safeRequest)
    }
}
