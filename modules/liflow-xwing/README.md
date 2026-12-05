# LiFlow X-Wing

`LiFlowXWing.encapsulate` runs on the Expo module's background queue. It accepts a 1216-byte X-Wing public key and returns the 1120-byte encapsulation followed by the 32-byte shared secret. The client clears the returned secret after deriving the PDF encryption key. Both platforms use the operating system's randomness through libsodium 1.0.22.

The iOS module links the existing `LiFlowEd25519` pod's libsodium archive. The Android binaries are built from that module's pinned source archive with Android NDK r27b. To regenerate all four Android ABIs, set `ANDROID_NDK_HOME` to NDK `27.1.12297006` and run `modules/liflow-xwing/native/build-android.sh` from the repository root. Use `BUILD_ROOT` to choose a temporary build location.

The [PDF worker rollout](../../docs/security/paid-analysis-queue-2026-11-05.md) describes when to configure the public key for the new mode.
