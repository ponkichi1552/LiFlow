# 予測の決定木を再学習する

学習データは合成世帯の候補を数値化したものです。採用版は7,250候補、見送り版は9,039候補です。各行は教師値と86特徴を並べたリトルエンディアンのfloat32、発行ごとの候補数と重みは別ファイルです。2版とも決定木150本、最大深さ3で学習します。候補生成と教師値の処理は [calibrate.mjs](calibrate.mjs)、元の入力と出力のハッシュは [manifest.json](manifest.json) にあります。

このディレクトリから、C++17コンパイラとgzipを使って再実行できます。

```sh
output=$(mktemp -d)
c++ -O2 -std=c++17 train-regret.cpp -o "$output/train-regret"
for stem in calibration-1433732491 calibration-single-1433732491; do
  gzip -dc "$stem.bin.gz" > "$output/$stem.bin"
  case "$stem" in
    calibration-1433732491) rows=7250 ;;
    *) rows=9039 ;;
  esac
  "$output/train-regret" "$output/$stem.bin" "$stem.groups" "$rows" 86 \
    "$output/$stem-weights.json" 150 3 "$stem.weights"
  shasum -a 256 "$output/$stem.bin" "$output/$stem-weights.json"
done
```

2026年12月7日に、両版とも保存されていた重みとバイト単位で一致しました。採用版は [実装の重み](../../../../src/domain/scheduling/adaptive/recommendation/calibrated-window-weights.json) とも一致しています。独立試験の採点結果と入力は [検証結果](../report.md) にあります。
