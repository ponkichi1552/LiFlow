#!/usr/bin/env bash
# Build the four Android prebuilts from the repository's pinned libsodium release.
set -euo pipefail
umask 022
export LC_ALL=C

module_dir=$(cd "$(dirname "$0")/.." && pwd -P)
archive="$module_dir/../liflow-ed25519/vendor/libsodium-1.0.22.tar.gz"
archive_sha256=adbdd8f16149e81ac6078a03aca6fc03b592b89ef7b5ed83841c086191be3349
if [[ $(shasum -a 256 "$archive" | awk '{print $1}') != "$archive_sha256" ]]; then
  echo 'Unexpected libsodium source archive' >&2
  exit 1
fi
ndk_revision=27.1.12297006
ndk=${ANDROID_NDK_HOME:-${ANDROID_HOME:-$HOME/Library/Android/sdk}/ndk/$ndk_revision}
if ! awk -F' *= *' -v version="$ndk_revision" '$1 == "Pkg.Revision" && $2 == version { found=1 } END { exit !found }' "$ndk/source.properties"; then
  echo "Android NDK $ndk_revision is required" >&2
  exit 1
fi
case $(uname -s) in
  Darwin) host_tag=darwin-x86_64 ;;
  Linux)  host_tag=linux-x86_64 ;;
  *) echo 'Unsupported NDK host' >&2; exit 1 ;;
esac
toolchain="$ndk/toolchains/llvm/prebuilt/$host_tag"
build_root=${BUILD_ROOT:-${TMPDIR:-/tmp}}
mkdir -p "$build_root"
stage=$(mktemp -d "$build_root/liflow-xwing.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
tar -xzf "$archive" -C "$stage"
source_dir="$stage/libsodium-1.0.22"
build_triple=$("$source_dir/build-aux/config.guess")

build_abi() {
  local abi=$1 host=$2 clang_triple=$3
  local cc="$toolchain/bin/${clang_triple}24-clang"
  local work="$stage/build-$abi"
  local output="$stage/libs/$abi/libliflow_xwing.so"
  mkdir -p "$work" "$(dirname "$output")"
  echo "Building $abi"
  if ! (
    cd "$work"
    # Relative source paths also keep __FILE__ strings independent of the staging directory.
    CC="$cc" AR="$toolchain/bin/llvm-ar" RANLIB="$toolchain/bin/llvm-ranlib" \
      CFLAGS='-O2 -fPIC -ffunction-sections -fdata-sections' \
      ../libsodium-1.0.22/configure --build="$build_triple" --host="$host" \
        --with-sysroot="$toolchain/sysroot" --disable-pie --disable-shared \
        --enable-static --enable-minimal --disable-dependency-tracking &&
      make -C src/libsodium -j"${BUILD_JOBS:-4}"
  ) > "$work/build.log" 2>&1; then
    tail -40 "$work/build.log" >&2
    return 1
  fi
  "$cc" -std=c11 -Wall -Wextra -Werror -O2 -shared -fPIC -fvisibility=hidden \
    -I "$source_dir/src/libsodium/include" -I "$module_dir/ios" \
    "$module_dir/android/src/main/cpp/xwing_jni.c" "$module_dir/ios/liflow_xwing.c" "$work/src/libsodium/.libs/libsodium.a" \
    -Wl,--gc-sections,--exclude-libs,ALL,-z,defs,-z,max-page-size=16384,--build-id=sha1 \
    -Wl,-soname,libliflow_xwing.so -ldl -lm -o "$output"
  "$toolchain/bin/llvm-strip" --strip-unneeded "$output"
  local prefix=Java_expo_modules_liflowxwing_XWingBridge
  diff -u <(printf '%s\n' "${prefix}_decapsulate" "${prefix}_encapsulate" "${prefix}_publicKey") \
    <("$toolchain/bin/llvm-nm" -D --defined-only --format=just-symbols "$output" | sort)
  "$toolchain/bin/llvm-readelf" -lW "$output" | awk \
    '$1 == "LOAD" { count++; if ($NF != "0x4000") bad=1 } END { exit !(count && !bad) }'
}

build_abi arm64-v8a aarch64-linux-android aarch64-linux-android
build_abi armeabi-v7a armv7a-linux-androideabi armv7a-linux-androideabi
build_abi x86_64 x86_64-linux-android x86_64-linux-android
build_abi x86 i686-linux-android i686-linux-android
for abi in arm64-v8a armeabi-v7a x86_64 x86; do
  mkdir -p "$module_dir/android/src/main/jniLibs/$abi"
  install -m 644 "$stage/libs/$abi/libliflow_xwing.so" "$module_dir/android/src/main/jniLibs/$abi/libliflow_xwing.so"
done
