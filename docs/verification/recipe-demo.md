# 料理のデモ

`EXPO_PUBLIC_LIFLOW_MEAL_DEMO=1` を付けてアプリを起動すると、ホームの「料理のおすすめ」と「料理を探す」が使えます。家事一覧の「料理を探す」からも同じ画面を開けます。通常ビルドでは無効です。UI確認用のビルドは `EXPO_PUBLIC_LIFLOW_UI_REVIEW=1` も付けると、料理に使える時間が25分で翌晩も予定が入っているサンプルを使えます。

- ホームは個人カレンダーに保存された予定から、今日の調理に使える連続した時間を探します。普段の後片付けに5分、次の予定までの余裕に10分を取ります。翌日の夕方に空きが少ないと、今日のうちに作れる作り置きの順位を上げます。
- 「料理を探す」はカテゴリ別の一覧です。料理名や食材の入力に、よく使う食材、人数、時間、味・難易度の条件を重ねられます。検索欄を選ぶと、各条件の候補がその場で開きます。人数を変えると材料の分量も変わります。
- レシピの「作った」を押すと、今日の記録として保存されます。同じボタンで取り消せます。好み、最近作った料理の味、よく使った食材を固定のルールで順位付けに使います。好みと記録は端末内に保存します。
- 確認用データは通常の記録と別のキーに保存します。

```sh
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --experimental-strip-types --test tests/recipe-demo.test.mjs
```

## デモ用レシピ

分量と説明文はこのデモ用に作成しました。調理時間は目安です。炒め物のうち火力や鍋の大きさに左右されやすいものは、一度に作れる量を2人分までとしています。

料理や調理法の確認先

- [キッコーマン ホームクッキング　鶏の照り焼き](https://www.kikkoman.co.jp/homecook/search/recipe/00053411/)
- [キッコーマン ホームクッキング　しょうがを使った料理](https://www.kikkoman.co.jp/homecook/series/syouga/recipe.html)
- [キッコーマン ホームクッキング　キャベツとツナのパスタ](https://www.kikkoman.co.jp/homecook/search/recipe/00057952/)
- [キッコーマン ホームクッキング　さば缶のトマト煮](https://www.kikkoman.co.jp/homecook/search/recipe/00058591/)
- [キッコーマン ホームクッキング　小松菜のナムル](https://www.kikkoman.co.jp/homecook/search/recipe/00006385/)
- [味の素パーク　ツナと卵のチャーハン](https://park.ajinomoto.co.jp/recipe/card/706435/)
- [厚生労働省　家庭でできる食中毒予防の6つのポイント](https://www.mhlw.go.jp/topics/syokuchu/dl/point0709.pdf)
