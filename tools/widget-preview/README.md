# LiFlow Widget Preview

MacでAndroidとiPhoneの家事・予定ウィジェットを見比べるローカルアプリ。種類、サイズ、明暗、データの有無は両OSで同時に切り替わる。サンプルの家事完了はタップした側に反映される。

正規チェックアウトで `node tools/widget-preview/build.cjs` を実行すると、`~/Applications/LiFlow Widget Preview.app` が作られる。ウィジェットのコードを変更したら同じコマンドを実行して開き直す。引数に別の `.app` のパスも指定できる。

ビルドには既存の `node_modules`、Xcodeのコマンドラインツール、Java、Kotlinコンパイラー、JSON-javaのJARを使う。既定でAndroid Studio同梱のKotlinとGradleキャッシュのJSON-javaを探す。必要に応じて `LIFLOW_PREVIEW_ANDROID_STUDIO`、`LIFLOW_PREVIEW_KOTLINC`、`LIFLOW_PREVIEW_JSON_JAR` で場所を指定する。

アプリは固定のサンプルデータだけを使う。Expoのレイアウトは本体と同じコンパイラーで変換し、WebKitに表示する。Androidの予定は実際のKotlin描画コードをMacの2D描画に接続し、ビルド時に画像を生成する。書体や余白には近似があり、ホーム画面への追加とOS固有の動作は実機側で確認する。
