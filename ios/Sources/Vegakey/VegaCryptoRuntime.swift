import Foundation
import JavaScriptCore
import Security

/// A fresh isolated context per operation; no browser, network, script downloads or logging.
/// Called only on the software signer's serial worker queue.
final class VegaCryptoRuntime {
    private let context: JSContext

    init() throws {
        guard let context = JSContext(),
              let url = Bundle.module.url(forResource: "crypto", withExtension: "js"),
              let source = try? String(contentsOf: url, encoding: .utf8) else {
            throw VegaSigningError.runtimeUnavailable
        }
        self.context = context
        let random: @convention(block) (Int) -> [UInt8]? = { count in
            guard (1...65_536).contains(count) else { return nil }
            var bytes = [UInt8](repeating: 0, count: count)
            guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else { return nil }
            return bytes
        }
        context.setObject(random, forKeyedSubscript: "__vegaRandom" as NSString)
        context.evaluateScript(source)
        guard context.exception == nil else { throw VegaSigningError.runtimeUnavailable }
    }

    func call(_ action: String, _ arguments: [String: Any]) throws -> [String: Any] {
        var input = arguments
        input["action"] = action
        let data = try JSONSerialization.data(withJSONObject: input)
        guard let text = String(data: data, encoding: .utf8),
              let engine = context.objectForKeyedSubscript("VegaCrypto"),
              let dispatch = engine.objectForKeyedSubscript("dispatch") else {
            throw VegaSigningError.runtimeUnavailable
        }
        context.exception = nil
        guard let output = dispatch.call(withArguments: [text])?.toString(), context.exception == nil,
              let resultData = output.data(using: .utf8),
              let envelope = try JSONSerialization.jsonObject(with: resultData) as? [String: Any],
              envelope["ok"] as? Bool == true,
              let result = envelope["result"] as? [String: Any] else {
            // Never include JavaScript exception text: it may contain key material or inputs.
            throw VegaSigningError.invalidInput
        }
        return result
    }

    static func bytes(_ result: [String: Any], _ name: String) throws -> Data {
        guard let values = result[name] as? [NSNumber],
              values.allSatisfy({ $0.doubleValue >= 0 && $0.doubleValue <= 255 && $0.doubleValue.rounded() == $0.doubleValue }) else {
            throw VegaSigningError.runtimeUnavailable
        }
        return Data(values.map(\.uint8Value))
    }
}
