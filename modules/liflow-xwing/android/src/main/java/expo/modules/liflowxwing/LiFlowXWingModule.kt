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
  }
}

internal object XWingBridge {
  init {
    System.loadLibrary("liflow_xwing")
  }

  external fun encapsulate(publicKey: ByteArray): ByteArray
}
