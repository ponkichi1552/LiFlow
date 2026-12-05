# LiFlow

LiFlowは、家事と日々の予定を一緒に管理するiOS・Androidアプリです。家事の周期、前回の実施日、生活リズム、予定の空き時間、天気をもとに、家事を行う日を提案します。予定外に済ませた家事も実施日を選んで記録できます。個人でも、家族や同居人と分担しても使えます。

> 開発中です。基本の家事管理は端末内で使えます。グループ同期やPDF解析などは、利用する機能に応じて接続の設定が必要です。

[使い方](#使い方) · [できること](#できること) · [データの取り扱い](#データの取り扱い) · [開発環境](#開発環境) · [検証の記録](#検証の記録)

## 使い方

1. **管理する家事を選ぶ。** 初回設定では、家事と休日などの生活リズムを設定します。前回いつやったか分からない家事は「不明」のまま始められます。
2. **今日やる家事を見る。** ホームには今日と先のおすすめが並びます。予定表と見比べたいときは「カレンダー」を開きます。
3. **終わった家事を記録する。** ホームのチェックで完了できます。予定にない家事は「家事の完了を記録」を開き、「実施日」で行った日を選んでチェックします。ここで付けた記録は同じチェックで取り消せます。共有に対応したグループでは「記録先」で個人と共有を切り替えられます。

<p align="center">
  <img src="docs/readme/01-home.png" width="31%" alt="今日やる家事を確認するホーム">
  <img src="docs/readme/02-calendar.png" width="31%" alt="家事と予定を一覧できる月カレンダー">
  <img src="docs/readme/03-guide-search.png" width="31%" alt="家事ガイドの検索画面">
</p>

2026年11月15日の開発版を、確認用データで撮影した画面例です。 [撮影時の記録](docs/readme/screenshots.json) · [開発時のデモ動画](https://youtu.be/RIMiwtUhU-I)

## できること

### 家事を計画する・調べる

- **周期と実施日を調整する。** 家事の周期は自動調整と固定から選べます。自動調整では実施履歴を使い、実施目安の範囲内で生活リズムや予定に合わせて日程を探します。外干しに関わる家事では、干す時間帯の予報も考慮します。
- **必要なときだけ記録する。** アイロンがけなどは定期予定を作らず記録できます。自分で追加する家事も周期は任意です。完了記録では、期限を過ぎた家事やよく記録する家事を先頭の欄から探せます。
- **素材や困りごとから調べる。** 家事一覧では「ステンレス 水垢」のように検索できます。共通の説明は一つのガイドにまとめ、家事ごとの周期や予定は個別に設定できます。洗濯表示の意味や、作業に役立つ豆知識も確認できます。

[家事の周期と日程の仕様](docs/specifications/adaptive-scheduling-2026-11-04.md)

### カレンダー・ゴミ収集日・天気

| 機能 | 使い方 |
| --- | --- |
| カレンダー | 年・月・1日・2日・3日・7日・リスト表示。月表示や7日表示の家事件数から、その日の家事一覧を開けます。「日表示で家事を隠す」も選べます。 |
| 予定の編集 | 終日や繰り返しの予定、場所、メモ、通知を設定できます。新規予定では、名前に書いた「来週の火曜日18時」などから日時の候補を出します。月・日表示では長押しで移動でき、繰り返しの変更範囲を選べます。保存前に閉じた予定の入力は破棄されます。 |
| ゴミ収集日 | 種類ごとに毎週・隔週・毎月の収集日を登録できます。当日の対象は、ホームの「今日のゴミ出し」に表示されます。 |
| 天気 | 市区町村を設定すると、ホームに週間予報、カレンダーに取得できた日の天気が出ます。詳しい予報は横に送って今日から最大16日先まで見られます。気温と体感温度、降水量、風などを確認できます。表示できる期間は取得できた予報によります。 |

[カレンダーの操作仕様](docs/audits/2026-11-15-calendar-final-verification.md) · [繰り返し予定の仕様](docs/audits/2026-11-15-calendar-recurrence-scopes.md) · [予報の配信と保存](docs/security/weather-regional-cache-2026-11-05.md)

### 共有・外部連携・家電

- **家族や同居人と分担する。** 招待でグループに参加し、共有したい家事や予定を登録します。担当指定、各自、誰か1人、交代などの方式を選べます。共有の履歴では、誰が実施したかを確認できます。 [共有の仕様](docs/sharing-v2/01-specification.md)
- **Google CalendarとGoogle Tasksを使う。** Google Calendarの予定を取り込んで空き時間を日程の提案に使えます。編集できる予定を同期したり、LiFlowの共有予定を自分のGoogle Calendarに表示したりできます。Google Tasksでは対象の家事の予定日、完了、取り消しを同期できます。 [Google連携の手順](docs/google-sync-setup.md)
- **説明書から家電のお手入れを調べる。** 端末の取扱説明書PDFを開けます。解析に対応した環境では、6 MiB・100ページ以内のパスワードなしPDFを選び、同意して送信すると、型番や説明書のお手入れ手順を確認できます。解析中は別の画面へ移動でき、一覧から結果や再試行の状態を確認できます。 [PDFの受付・解析・削除](docs/appliance-public-api-2026-10-31.md)
- **通知やウィジェットで確認する。** 家事と予定の通知はそれぞれ設定できます。「次の家事」ウィジェットでは家事の確認と完了、「今日の予定」ウィジェットでは予定の確認とカレンダーを開く操作ができます。
- **表示を選ぶ。** ライト・ダークの外観と、ホームの背景色を選べます。

## データの取り扱い

個人の家事、予定、履歴は端末のSQLiteに保存し、家事の日程も端末内で計算します。保存済みの家電やPDFはオフラインで開けます。

| 外部接続 | 使うデータ |
| --- | --- |
| 天気 | 選んだ地域の予報を取得し、端末にも保存します。配信には気象庁・MET Norwayの予報とOpen-Meteoの公開データを使います。 |
| グループ共有 | 共有する家事、予定、履歴などの変更を端末で暗号化・署名して配送します。通信が戻ると未送信分を再処理します。 |
| Google連携 | 接続して有効にした連携に必要なカレンダーやタスクを同期します。 |
| PDF解析 | 同意して選んだPDFを暗号化して送信します。解析用サーバーで復号し、必要なデータをOpenAIに送ります。受付の一時データは処理完了、受領確認、保持期限に応じて削除します。 |

[共有データと通信の最小化](docs/security/data-minimization-2026-11-15.md) · [署名付き配送](docs/security/signed-device-delivery.md) · [アカウント削除](docs/security/account-deletion.md) · [購読の実装と公開前の設定](docs/subscription-implementation-2026-11-02.md)

## 開発環境

Node.js 24とnpmを使います。iOSにはmacOSとXcode、AndroidにはAndroid SDKが必要です。

```sh
git clone https://github.com/ponkichi1552/LiFlow.git
cd LiFlow
npm ci
```

`npm run ios` または `npm run android` で対象OSの開発ビルドを作成して起動します。開発ビルドを導入済みなら `npm start` でMetroを起動できます。 [Expo SDK 58](https://docs.expo.dev/versions/v58.0.0/) · [ネイティブビルドと実機確認の手順](docs/development-workflow.md)

- **設定例。** モバイルとサーバーの設定は [`.env.example`](.env.example) と [`.env.server.example`](.env.server.example) を参照してください。OpenAI APIキーなどの秘密はサーバー側で管理します。
- **PDFの開発API。** 設定後に `npm run api:install`、`npm run api:dev` の順で起動します。
- **画面の確認。** `EXPO_PUBLIC_LIFLOW_UI_REVIEW=menu` を指定して起動し、「設定 → UI確認用データ」で予定や共有、家電の解析結果などを合成データで操作できます。 [画面と回帰のテスト方針](docs/testing-strategy.md)

### テスト

```sh
npm run check
```

lint、TypeScriptの型検査、機能契約・共有スケジューラーの照合、Nodeの回帰テストを実行します。ネイティブの事前検査には `npm run doctor:native` を使います。 [機能契約](docs/feature-contracts.json) · [GitHub Actions](https://github.com/ponkichi1552/LiFlow/actions)

共有・権限・同期の結合テストはJava 21を用意し、AuthとFirestoreのエミュレーター上で合成データを使って実行します。

```sh
npx --yes firebase-tools@15.34.1 emulators:exec \
  --non-interactive --only firestore,auth \
  --project demo-liflow-sharing --config firebase.json \
  "npm run test:sharing-cloud"
```

### コードの構成

| 場所 | 内容 |
| --- | --- |
| [`src/app`](src/app) · [`src/components`](src/components) | Expo Routerの画面と共通UI |
| [`src/domain`](src/domain) · [`src/features`](src/features) | 家事・日程の計算と各機能の処理 |
| [`src/platform`](src/platform) · [`modules`](modules) | SQLite、通知、ウィジェット、外部サービスとの接続 |
| [`server`](server) · [`supabase`](supabase) | 家電解析、アカウント、配送、天気配信 |
| [`tests`](tests) · [`docs`](docs) | テスト、仕様、検証記録 |

## 検証の記録

- **Daybreak。** 2026年12月1日にOpenAI Daybreakで、当時のリポジトリ全体のソースを対象とする自動セキュリティスキャンを実施しました。 [Daybreakの概要](https://openai.com/daybreak/) · [対象コミット](https://github.com/ponkichi1552/LiFlow/commit/c341bcc456dd28689f818842c826507ccf7e858b) · [対応コミット](https://github.com/ponkichi1552/LiFlow/commit/ae5de9d4d5a273390781398eea97c1cc99ad27cc)
- **実機の起動計測。** 2026年11月19〜20日のReleaseビルドで、完全終了からホームの操作が反映されるまでを計測しました。結果は当時の端末とビルドの記録です。 [iOSの計測](https://github.com/ponkichi1552/LiFlow/commit/b08138e9fe87b24a5e4b344f94694ff06af769d8) · [Androidの計測](https://github.com/ponkichi1552/LiFlow/commit/7203720b4f993343792013001e37158e2b331e8b)
- **サーバー。** 確認した範囲と修正内容を監査記録に残しています。 [サーバー監査記録](docs/audits/2026-12-02-server.md)

## ライセンス

ソースコードは [MIT License](LICENSE) です。取扱説明書、天気データ、外部サービス、依存ライブラリには、それぞれの利用条件が適用されます。
