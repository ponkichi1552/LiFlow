import Dispatch
import ExpoModulesCore
import Foundation

public final class LiFlowXWingModule: Module {
  private let encapsulationQueue = DispatchQueue(label: "liflow.xwing.encapsulation", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("LiFlowXWing")

    AsyncFunction("encapsulate") { (publicKey: Data) throws -> Data in
      let result = publicKey.withUnsafeBytes { bytes in
        lf_xwing_encapsulate(bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count)
      }
      guard let result else {
        throw Exception(name: "XWingEncapsulationFailed", description: "Unable to encapsulate the PDF upload key.")
      }
      return Data(bytesNoCopy: result, count: Int(LF_XWING_RESULT_BYTES), deallocator: .custom { pointer, _ in
        lf_xwing_free(pointer)
      })
    }.runOnQueue(encapsulationQueue)
  }
}
