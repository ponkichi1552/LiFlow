import Dispatch
import ExpoModulesCore
import ExpoModulesJSI
import Foundation

public final class LiFlowXWingModule: Module {
  private let cryptoQueue = DispatchQueue(label: "liflow.xwing", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("LiFlowXWing")

    AsyncFunction("publicKey") { (seed: RecipientSeed) throws -> Data in
      let result = seed.withBytes { lf_xwing_public_key($0, $1) }
      guard let result else {
        throw Exception(name: "XWingPublicKeyFailed", description: "Unable to derive the recipient public key.")
      }
      return Self.takeResult(result, count: Int(LF_XWING_PUBLIC_KEY_BYTES))
    }.runOnQueue(cryptoQueue)

    AsyncFunction("decapsulate") { (ciphertext: Data, seed: RecipientSeed) throws -> Data in
      let result = ciphertext.withUnsafeBytes { encrypted in
        seed.withBytes { key, length in
          lf_xwing_decapsulate(encrypted.bindMemory(to: UInt8.self).baseAddress, encrypted.count, key, length)
        }
      }
      guard let result else {
        throw Exception(name: "XWingDecapsulationFailed", description: "Unable to decapsulate the recipient key.")
      }
      return Self.takeResult(result, count: Int(LF_XWING_SHARED_SECRET_BYTES))
    }.runOnQueue(cryptoQueue)

    AsyncFunction("encapsulate") { (publicKey: Data) throws -> Data in
      let result = publicKey.withUnsafeBytes { bytes in
        lf_xwing_encapsulate(bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count)
      }
      guard let result else {
        throw Exception(name: "XWingEncapsulationFailed", description: "Unable to encapsulate the PDF upload key.")
      }
      return Self.takeResult(result, count: Int(LF_XWING_RESULT_BYTES))
    }.runOnQueue(cryptoQueue)
  }

  private static func takeResult(_ bytes: UnsafeMutablePointer<UInt8>, count: Int) -> Data {
    Data(bytesNoCopy: bytes, count: count, deallocator: .custom { pointer, _ in
      lf_xwing_free(pointer)
    })
  }
}

// Snapshot the bounded seed while Expo holds the JS runtime. Its native storage
// stays alive across the queue hop and is wiped even if argument conversion fails.
private final class RecipientSeed: AnyArgument {
  static let length = Int(LF_XWING_SEED_BYTES)
  private let bytes: UnsafeMutablePointer<UInt8>

  init(copying input: UnsafeRawBufferPointer) {
    bytes = .allocate(capacity: Self.length)
    UnsafeMutableRawBufferPointer(start: bytes, count: Self.length).copyMemory(from: input)
  }

  func withBytes<Result>(_ use: (UnsafePointer<UInt8>, Int) -> Result) -> Result {
    withExtendedLifetime(self) { use(UnsafePointer(bytes), Self.length) }
  }

  deinit {
    memset_s(bytes, Self.length, 0, Self.length)
    bytes.deallocate()
  }

  static func getDynamicType() -> AnyDynamicType { RecipientSeedType() }
}

private struct RecipientSeedType: AnyDynamicType {
  let description = "32-byte X-Wing recipient seed"
  func wraps<T>(_ type: T.Type) -> Bool { type == RecipientSeed.self }
  func equals(_ type: AnyDynamicType) -> Bool { type is Self }

  @JavaScriptActor
  func cast(jsValue: borrowing JavaScriptValue, appContext: AppContext) throws -> Any {
    guard jsValue.isTypedArray() else { throw invalidSeed() }
    let array = jsValue.getTypedArray()
    guard array.kind == .Uint8Array, array.byteLength == RecipientSeed.length else { throw invalidSeed() }
    return array.withUnsafeBytes { RecipientSeed(copying: $0) }
  }

  func cast<T>(_ value: T, appContext: AppContext) throws -> Any {
    guard let seed = value as? RecipientSeed else { throw invalidSeed() }
    return seed
  }

  func castToJS<T>(_ value: T, appContext: AppContext) throws -> JavaScriptValue { throw invalidSeed() }
  func convertResult<T>(_ value: T, appContext: AppContext) throws -> Any { throw invalidSeed() }

  private func invalidSeed() -> Exception {
    Exception(name: "InvalidXWingSeed", description: "Expected a 32-byte recipient seed.")
  }
}
