package expo.modules.liflowxwing

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class LiFlowXWingModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("LiFlowXWing")

    // A module AsyncFunction dispatches on Expo's background module queue.
    AsyncFunction("encapsulate") { publicKey: ByteArray ->
      XWingBridge.encapsulate(publicKey)
    }

    AsyncFunction("publicKey") { seed: ByteArray ->
      require(seed.size == 32) { "Invalid X-Wing seed length" }
      try {
        XWingBridge.publicKey(seed)
      } finally {
        seed.fill(0)
      }
    }

    AsyncFunction("decapsulate") { ciphertext: ByteArray, seed: ByteArray ->
      require(seed.size == 32) { "Invalid X-Wing seed length" }
      try {
        XWingBridge.decapsulate(ciphertext, seed)
      } finally {
        seed.fill(0)
      }
    }
  }
}

internal object XWingBridge {
  init {
    System.loadLibrary("liflow_xwing")
  }

  external fun encapsulate(publicKey: ByteArray): ByteArray
  external fun publicKey(seed: ByteArray): ByteArray
  external fun decapsulate(ciphertext: ByteArray, seed: ByteArray): ByteArray
}
