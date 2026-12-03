# 開発コードの正本

正本は [ponkichi1552/LiFlow](https://github.com/ponkichi1552/LiFlow) の`main`と、それに同期した作業コピーとする。変更を一時的に分離した枝を、完了後も別の最新版として運用しない。現在のアプリの機能を調べるときは、古い作業コピーや実験枝ではなく`main`を使う。

2026-10-30、ユーザーの指示により、現在の`main`へ到達する履歴を保ったまま個人アカウントの新規非公開リポジトリへ移した。`origin`と`main`の追跡先は新リポジトリである。旧`jphacks/tkb_2633`は削除・アーカイブ・更新をせず、そのまま残す。ローカルでは`legacy-jphacks`として参照を残し、push URLを無効にして誤更新を防ぐ。

2026-10-30、ユーザーから「正本を決めず、取り込み済みの枝を増やしたままにしている」管理状態について指摘を受けた。GitHubの7ブランチの履歴は共有グループの統合枝に含まれていたが、`main`はそこから92コミット遅れていた。これは独立した7製品ではなく、正本への統合と後片付けが遅れた状態だった。

## 作業の進め方

1. 現在の正本と作業コピー・未コミット変更を確認する。既存の作業場所を再利用する。
2. 変更の隔離が必要な場合だけ作業枝を使う。実装・回帰・lint・型検査・必要な実機検査を同じ変更へ揃える。
3. 検査したコミットを既存PRで`main`へ統合する。履歴のある枝をまとめる際は、その履歴を保持する。ブランチ保護や検査を迂回しない。
4. 統合後の`main`と作業コピーを照合し、完了した枝を整理する。復元用のref一覧とGit bundleを先に検証する。

未採用の実験は、評価・設定・期待する結果が異なるため、正本へ機械的に合併しない。ローカルの変更ファイル・patch・commitの参照を保全し、過去の作業コピーは履歴の保管先として扱う。現在のアプリを起動・検査する場所と区別する。

今回の整理は開発コードの統合である。GitHub Actionsの`main`更新はCIとNative configurationの検査を実行する。App Store公開、EAS公開、Firebase Rules配備を自動実行するworkflowはない。Rules配備と実端末の確認は[別の記録](sharing-v2/20-v2-default-and-live-rollout.md)に残す。

ローカルの退避先はリポジトリ外の私的なチェックポイントに記録し、秘密情報や招待リンクをGitHubへ含めない。

## コードを整理する時の確認

1行に複数の判断や更新が並ぶ場合は、順序が目で追えるように分ける。同じ変換が複数の呼び出し元にある場合は、入力と戻り値が一致することを確認してから共通化する。画面専用の日付表記やPDFのページリンクは、表示側のモジュールに置く。

共有スケジューラーの契約に含まれるファイルを変更する前に、その差分が署名データ・計画・日時の解釈に影響するか調べる。同じバージョンで読み書きを継続する場合は、旧版で生成した署名付きデータを再生し、受信判定、既存レコードのID、ペイロード、計画のハッシュを比較する。

## SDK 58のネイティブ再生成

現在のExpo 58 CLIでは、`prebuild`は既存の`ios/`・`android/`を消して再生成することが既定になっている。既存の生成済み作業場所を保って設定を反映する場合は`prebuild --no-clean`を明示する。再生成した場合は、署名鍵の一致、ビルド出力先、外部ボリュームへの生成物のリンクを再確認する。古い出力先に残るAPKを最新と扱わず、実際の出力と端末へ導入したSHAを照合する。

SQLiteの外部キー既定値は公式config pluginの`customBuildFlags`で設定する。JavaScriptだけの更新では、新しいネイティブ接続の既定値は変わらない。ネイティブ再ビルド後、別接続の制約、不正な参照の拒否、親削除時の整合性を両OSで確認する。

## ネイティブ環境の復元と事前確認

復元前後に`npm run doctor:native`を実行する。インストール済みのExpo・React Nativeがロックファイルと一致するか、Android SDKにCMake 3.22.1とNinjaがあるか、`.cxx`がシンボリックリンクになっていないかを確認する。iOSではPodsのロックファイル、`node_modules`への参照、Xcodeの同一ターゲット内での`ExpoModulesProvider.swift`の重複を確認する。

`android/local.properties`に`sdk.dir`があれば、そのSDKを確認する。未指定ならSDKの環境変数か標準パスを確認する。CMake・Ninjaが不足していれば、選択したSDKの`sdkmanager`で`cmake;3.22.1`を追加する。`.cxx`のシンボリックリンクが原因でビルドに失敗している場合は、Gradleを停止し、表示されたリンクを`unlink`してから再ビルドする。

通常はチェックアウト、`node_modules`、`ios/Pods`、Androidの`.cxx`を同じAPFSの作業場所に置く。macOSでExFATの外付けストレージを利用するときは、SDKやPodsをAPFSディスクイメージ内に置く。Podsを外に置く場合は、`PODS_ROOT/../../node_modules`が現在のチェックアウトを参照するようにする。Podsとロックファイルが一致しなければ`cd ios && pod install --deployment`で復元する。Xcodeの重複は各ターゲットのコンパイル対象を示す`PBXSourcesBuildPhase`で調べる。

ビルド中に外付けボリュームが切れた場合は、失敗したビルドのGradleプロセスとボリュームを参照する画面を閉じる。既存イメージが通常再接続できなければ、読み取り専用で接続して`diskutil verifyVolume`で整合性を確認する。問題がなければ通常接続に戻し、`doctor:native`を再実行する。APKの出力日時と埋め込みコードを確認してから端末に導入する。

外部Podsを使ってXcodeを直接ビルドする場合は、チェックアウト直下で`LIFLOW_CHECKOUT="$(pwd -P)"`を実行する。`PODFILE_DIR="$LIFLOW_CHECKOUT/ios"`、`REACT_NATIVE_PATH="$LIFLOW_CHECKOUT/node_modules/react-native"`、`PROJECT_ROOT="$LIFLOW_CHECKOUT"`を`xcodebuild`のビルド設定引数に加える。Podsの実体名が `Pods` と異なる場合は、Expo Constantsが設定の生成を省略するため `EXPO_CONSTANTS_ALLOW_NON_PODS=1` も渡す。Googleログインを使うiOS版は、導入前に `npm run doctor:native -- --ios-app <LiFlow.appのパス>` で、埋め込みOAuth設定・Bundle ID・Info.plistのURLスキームを照合する。MetroでOAuth設定を変更した場合も、同じ設定を埋め込んだビルドが必要。

`EXPO_PUBLIC_*`の値を変えたら、その値を設定した環境でJS bundle taskを強制再実行してからReleaseを作る。

```sh
cd android
./gradlew :app:createBundleReleaseJsAndAssets --rerun :app:assembleRelease
```

Firebase Emulator検査は[READMEの固定コマンド](../README.md)（Firebase CLI 15.34.1、`demo-liflow-sharing`）を使う。Emulator用JDK 21はその子プロセスだけに設定し、Android native buildのJDK 17を保つ。

## iOS Releaseの検査用ビルド

シミュレーターでもKeychainを使用するため、`CODE_SIGNING_ALLOWED=NO`で作った実行ファイルを、そのまま共有機能の検査に使わない。標準のシミュレーター用署名を有効にしてビルドする。SDKが生成する`Simulated.xcent`と、実行ファイルの`__TEXT,__entitlements`を確認する。実機用のentitlementsを後からシミュレーターへ付ける方法とは異なる。

埋め込みJavaScriptだけを更新する場合も、検査済みのネイティブ実行ファイルと署名情報を維持し、`scripts/compile-ios-release-bundle.mjs`で対応するHermesバイトコードへ変換する。生のJavaScriptをReleaseの`main.jsbundle`として扱わない。署名の整合性を確認してから、同じbundle IDへデータを保持して上書きする。

ウィジェットの登録または同梱レイアウトを変更した場合は、Expoでネイティブプロジェクトを再生成してからビルドする。実機への上書き前に `npm run doctor:native -- --ios-app <app>` と `npm run doctor:native -- --android-apk <apk>` を対応する成果物に実行し、家事と予定の両方が含まれることを確認する。iOSでは本体と拡張のApp Group、同梱される拡張ライブラリの署名チームも照合する。実機用にアプリを再署名する場合は、拡張内のライブラリ、拡張、アプリ本体の順に署名する。

iOSの監査機も、本体のJavaScriptを更新するときにウィジェットの同梱レイアウトを照合する。家事と予定の2件を新たに生成したExpoの設定から書き出し、本体とWidgetKit拡張にある両方の `ExpoWidgetsLayoutRegistry.json` がその出力と一致することを確かめる。既存の配置はApp Groupに保存されたレイアウトを使えるため、ホーム画面の見た目だけで初回の同梱レイアウトを判定しない。

ホームの見出しが表示されただけでは、共有状態の復元成功とはしない。保存情報のエラーがないこと、所属グループが表示されること、個人／共有設定の切替、予定保存・再表示・削除まで確認する。UI検査では、失敗したケースの下書きを次のケースの新規予定へ追記しない。検査で作ったと特定できるデータだけを片付け、無関係な下書きや予定は破棄しない。

## iPhone実機用の開発署名

実機用の証明書と本体・ウィジェットのプロファイルは `~/.config/liflow/ios-device-signing.env` の参照を使う。署名前に、証明書、チーム、アプリID、App Group、対象端末、有効期限をプロファイルの実ファイルと照合する。確認用の独立アプリでは、アプリIDと表示名が検査用の値で、`EXPO_PUBLIC_LIFLOW_UI_REVIEW=menu` が埋め込みバンドルに反映されていることを確認する。

隔離した場所でビルドする場合は、`package.json` の起動ファイルと、`src/` から相対パスで取り込む `server/appliance-care-api/src/` の共通モジュールを同じ相対パスで含める。Xcodeのコンパイル前に `node -e "require('expo/scripts/resolveAppEntry')" "$PWD" ios absolute` で起動ファイルを照合する。

開発鍵へのアクセスを調べるときは、選んだ証明書に対応する秘密鍵のアクセスリストを読み取り専用で確認する。Macのログインキーチェーンが開いていること、署名に許可されたアプリに `/usr/bin/codesign` があること、鍵のパーティション一覧に `apple:` があることを確認する。macOSの `man security` に記載のとおり、`apple-tool:` だけの状態では `codesign` で認証画面が出る。認証画面が出た署名処理は止め、対象の開発鍵と設定を特定してから再開する。

2026-11-22にarm64の検査ファイルへ署名できたときの指定は以下のとおり。実機用アプリは内側のFramework、ウィジェット、本体の順に署名する。ウィジェットと本体はそれぞれのプロファイルと許可範囲に合うentitlementsを使い、本体を `codesign --verify --deep --strict` で検証する。

```sh
/usr/bin/codesign --keychain "$HOME/Library/Keychains/login.keychain-db" \
  --sign "$LIFLOW_IOS_DEVICE_DEV_IDENTITY_SHA1" --identifier "$LIFLOW_SIGNING_BUNDLE_ID" \
  --timestamp=none "$LIFLOW_SIGNING_PROBE"
/usr/bin/codesign --verify --strict "$LIFLOW_SIGNING_PROBE"
```

検査ファイル・アプリ本体・端末起動は別々に結果を記録する。署名済みアプリと記録は `~/Library/Application Support/LiFlow/DeviceBuild` と `~/Library/Application Support/LiFlow/Verification` に置く。記録には再現したコマンド、鍵への許可の照合結果、アプリID、ビルド番号、埋め込みバンドルのSHA-256、実機で確認した画面を残す。秘密鍵とパスワードはキーチェーンと認証処理の中で扱う。

### iPhone実機の操作確認

2026-11-22のCodexでは、Node REPLで `@oai/sky/repl` の `get_computer()` を使い、Device Hub（`com.apple.dt.Devices`）の画面取得、通常のタップ、押下保持を確認した。パッケージが見つからない場合はCodexに同梱されている `cua_node/lib/node_modules` をNode REPLの検索先へ追加する。アプリ操作には、画面を取得した同じ接続を使う。

確認用アプリは `xcrun devicectl device process launch` で対象ケースを開き、`xcrun devicectl device capture screenshot` で端末の結果を取得できる。実機操作の直前に対象の見出しを照合する。完了条件はタップ先と復帰先を実際に確認すること。初回設定の戻るは前の手順へ進むため、順に戻って確認用データ一覧への到達まで記録する。

## Androidの計測用ビルド

環境変数だけを切り替えても、Gradleが埋め込みJavaScriptを再生成するとは限らない。計測フラグを変更した際は、対象の生成済みbundleを無効化して再生成したことと、APK内の実際のフラグを確認する。単に`BUILD SUCCESSFUL`だったことを、計測コードの導入証拠にしない。

USB接続したAndroidの実画面はAndroid Studioの「Running Devices → ＋」で接続済み端末を選択して開く。Gradleのプロジェクト同期が失敗しても、USBの端末表示とCLIからのビルド・導入は個別に確認できる。

計測後は、データを保持して診断OFFのReleaseへ戻す。作業コピーの一時的な計測コード、生成済みbundle、APK出力、端末へ導入した版を照合する。起動操作からの時間、JavaScript開始からの描画時間、操作ハンドラーからのlayout時間、自動操作ツールの検出待ちを区別する。

## 共有と本人の推奨計算の版

正式な共有状態と本人だけの推奨計算には、それぞれソース契約を持たせる。共通ルール・権限・共通予定の互換性は `scheduler-contract.json`、本人の推奨はv2の `personal-scheduler-contract.json` で検査する。前者から後者や個人カレンダーへruntime importする変更は拒否する。ローカル推奨の改善だけで、既存グループの署名済み版やrosterを書き換えない。ソースhashの更新だけで検査を回避せず、変更した側の版と回帰を揃える。

共有の受信保存の一括化は `receiveStorageRevision` を2に進める。操作・元署名・受領・投影・受信位置が従来と一致することを確認した前後のソース指紋を検査で固定し、既存グループと旧端末は同じ署名付きスケジューラ版で同期できる。

署名検証の高速化はローカルの `signatureVerificationRevision` を2に進める。固定版libsodiumが受理した署名を優先し、ほかの結果を現行のNobleへ渡す。署名した原文、受理・拒否の条件、署名済みスケジューラ版を維持する。読み込み側、ネイティブ接続コード、配布用ライブラリもソース契約で検査する。現行と同じNobleで検証済みの旧キャッシュは、元の暗号化ポリシーに一致する場合に読み込む。

`calendarProjectionRevision` 2では検証済みの固定幅ISO日付を文字列順で比較する。同日の終日・開始時刻・IDの順序は従来どおり。繰り返し展開では同じ予定の期間を再利用し、画面の時刻変換では同じ投影内の確定時刻を再利用する。

`calendarProjectionRevision` 3では、繰り返しの個別回を移行するときに、変更前と変更後の周期をそれぞれ一度だけたどる。対応する回がなくなっても保存済みの個別回を保持する。夏時間で存在しない回の時刻を編集前の値として開けるようにし、保存時と他端末での受信時には確定した時刻を従来と同じ条件で検証する。
