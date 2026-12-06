# LiFlowの検証記録

[家事予測の手法・採否・再学習の記録](chore-forecast-2026-12/experiment-history.md)

## 家事予定の推測

[家事予測の検証結果と合成データ](chore-forecast-2026-12/report.md)に、開発時の比較、採点済みの独立最終試験、結果の集計と入力ファイルを置いています。 [予測・保存の処理時間](chore-forecast-2026-12/runtime.md) · [以前の生活様式テスト入力集](../qa-assets/realistic-2026-11-06/README.md)

## 自動テストと端末検証

- 2026年12月5日、`98fde415` のCIでiOS・Androidの各5,522件中5,521件が成功し、1件がスキップされました。共有のFirestore検査は220件成功。ネイティブ構成検査は2ジョブとも成功しました。 [CI](https://github.com/ponkichi1552/LiFlow/actions/runs/47503637228) · [ネイティブ構成検査](https://github.com/ponkichi1552/LiFlow/actions/runs/47503637220)
- 2026年11月19〜20日のReleaseビルドで、完全終了からホームの操作が反映されるまでを計測しました。iPhone 12は中央値0.738秒（3回）、Android Xperiaは通常起動1.414秒（5回）、上書き更新直後1.489秒（5回）。各数値は当時の端末とビルドのものです。 [iOSの計測](https://github.com/ponkichi1552/LiFlow/commit/b08138e9fe87b24a5e4b344f94694ff06af769d8) · [Androidの計測](https://github.com/ponkichi1552/LiFlow/commit/7203720b4f993343792013001e37158e2b331e8b)

[GitHub Actionsの一覧](https://github.com/ponkichi1552/LiFlow/actions) · [画面と回帰のテスト方針](../testing-strategy.md)

## セキュリティとサーバー

- 2026年12月1日、OpenAI Daybreakで当時のリポジトリ全体のソースを対象とした自動セキュリティスキャンを実施しました。 [Daybreakの概要](https://openai.com/daybreak/) · [対象コミット](https://github.com/ponkichi1552/LiFlow/commit/c341bcc456dd28689f818842c826507ccf7e858b) · [対応コミット](https://github.com/ponkichi1552/LiFlow/commit/ae5de9d4d5a273390781398eea97c1cc99ad27cc)
- サーバーで確認した範囲と修正内容は個別の記録にあります。 [サーバー監査記録](../audits/2026-12-02-server.md)
