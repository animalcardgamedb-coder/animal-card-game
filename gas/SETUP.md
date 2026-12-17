/opt/homebrew/Library/Homebrew/cmd/shellenv.sh: line 18: /bin/ps: Operation not permitted
# GAS・スプレッドシート連携の追加手順

## Cardsへの領土カード統合と50件ずつの読み込み

`Cards` をカード一覧の唯一の取込先にします。既存の `Territories` シートは互換読み込み専用で残し、削除しません。領土かどうかは `card_type` の値 `領土` で判定し、APIの従来の `cards` / `territories` 配列へ分けて返すため、Firestoreの `cards` / `territoryCards` / `reserveCards` の構造と既存IDは変わりません。

1. `DeckMakerCardApi.gs` を既存のApps Scriptプロジェクトへ新しいファイルとして追加します。
2. `Main.gs` の `doGet(e)` の先頭で `resource === "cards"` を判定し、`getCardDataApiPage_(e.parameter.offset, e.parameter.limit)` を `createJsonResponse(..., e.parameter.prefix || "")` で返します。
3. `Main.gs` の従来の一括レスポンスでも、`const unified = getUnifiedCardLists_()` の `cards` と `territories` を使います。従来のJSONP利用者との互換性を維持します。
4. 既存 `Import.gs` の `importBulkHtml()` と `parseCardBlock()` を更新し、RYOも含めてすべて `Cards` へ `card_id` / `card_name` / `card_type` の列で登録します。領土の `card_type` は `領土`、RYOのIDはそのままです。
5. `Spreadsheet.gs` の `getIdSortInfo()` でRYOの並び順を他のカードIDより後ろにします。更新・並び替えは必ず行全体で行います。
6. `MonthlyOfficialSync.gs` の `updateImportedSourceUrls_()` はRYOの公式URLも `Cards.card_id` へ保存します。旧 `Territories` の同ID行も残し、互換性のため更新対象から外しません。
7. GASエディタで `testCardDataApiPagesReadOnly` を実行し、最初の2ページ・総件数・処理時間を確認します。この確認関数はデータを書き換えません。問題がなければサイトとGASを同時に公開した後、`migrateLegacyTerritoriesToCards` を1回実行してCardsへ統合します。この関数はRYOカードをIDで照合して登録・更新し、既存の `Territories` シートは削除しません。移行結果の件数とIDを確認してください。

フロント側は `resource=cards&offset=...&limit=50` をJSONPで逐次呼び出します。完全な取得前にキャッシュを書かず、同じページを開いたまま再試行する場合は失敗した位置から続けます。ページを離れて再訪したときは不完全データを使わず、先頭から安全に取得し直します。v2の完全キャッシュは読み込み可能です。Firebaseのデッキ保存形式は変更しません。

このフォルダーはGitHub Pages側のコードとは別に、既存のGoogle Apps Scriptプロジェクトへ追加するための補助コードです。GitHubへ反映しただけではスプレッドシートやGASは変更されません。

## 1. 商品リンク関連シートを作成する

1. 既存GASプロジェクトに ProductLinks.gs を追加して、その内容を貼り付けます。
2. GASエディタで setupProductLinkSheets を選んで実行し、権限を承認します。
3. 次の3シートが作成されます。
   - 商品リンク: カードと領土のID・名前を自動同期し、各販売サイトの検索URLを初期入力します。イエローサブマリンは指定されたカード一覧URLに統一します。REALiZEと駿河屋の検索URLも生成します。URLを手入力で修正しても、同じIDの行のURLは同期時に維持されます（イエローサブマリンは固定URLを優先します）。
   - アフィリエイト: CardsシートにあるカードID・カード名を並べ、Amazon、楽天市場、メルカリ、ゲーマーズ、駿河屋の列を用意します。URLは空欄のままなので手動で入力できます。駿河屋は公式アフィリエイトプログラムがあります。REALiZE公式通販サイトの独自アフィリエイトプログラムは公開情報で確認できなかったため、該当列は追加していません。REALiZEの楽天市場店を紹介する場合は、既存の「楽天市場」欄に楽天アフィリエイトURLを登録できます。
   - パック・デッキリンク: 商品種別、商品名、公式商品URL、各販売サイトURL、収録カードIDの列を用意します。商品ごとに1行を追加し、収録カードIDにはカードIDをカンマ区切りで入れてください。例: ACG-001,ACG-002,ACG-003

### 公式商品情報を自動取り込みする

公式の商品一覧ページ（https://acgtcg.com/products.html）から、リンク先の商品詳細ページを巡回して商品情報を登録できます。

1. 既存GASプロジェクトに `OfficialProductImport.gs` を新しいスクリプトファイルとして追加し、同名ファイルの内容を全文貼り付けます。
2. `ProductLinks.gs` と同じプロジェクトに保存します。
3. 関数一覧から `importOfficialProductCatalog` を選択し、「実行」します。初回は外部サイトへのアクセス権限を確認・承認します。
4. 「パック・デッキリンク」シートにある商品名、商品種別、公式商品URL、発売日、希望小売価格、デッキコンセプトが自動入力されます。ページ内のリンクや画像属性で照合できたカードIDも追加します。

既存行は公式商品URLを基準に照合し、販売サイトURLなどの手入力値は保持します。取得できない項目は空欄のままです。カード画像だけで名前やIDが特定できない場合、収録カードIDは完全には自動入力できないため、必要に応じて手で補ってください。 同期の最後に「パック・デッキリンク」の商品行全体を発売日の新しい順に自動整列します。発売日が空欄、または日付として読み取れない商品は末尾にまとめ、販売サイトURL・収録カードIDなどの値は商品と同じ行のまま移動します。

毎週自動で公式ページを確認したい場合は、関数一覧から `installOfficialProductCatalogWeeklySync` を一度実行します。週次同期を止めるには `removeOfficialProductCatalogWeeklySync` を実行してください。週次同期は、GASを実行したGoogleアカウントの権限・タイムゾーンに従います。

この取り込みは公式サイトのページ構造に依存します。公式側でHTMLが変更されると取得に失敗することがあります。実行後は「パック・デッキリンク」シートの内容を確認してください。

syncProductLinkSheets を実行すれば、カード・領土の新規IDをシートに同期できます。手入力済みのリンク列は同じIDである限り維持されます。新カード登録のたびに自動同期するには、既存 Main.gs の doPost 内にある bulkImport 分岐を、次のように変更してください。ほかの分岐（addUserTag など）はそのまま残します。

    if (body.action === "bulkImport") {
      const html = body.html || "";
      if (!html) throw new Error("HTMLデータが空です。");
      const result = importBulkHtml(html);
      if (result && result.success) syncProductLinkSheets();
      return createJsonResponse(result);
    }

これにより、HTMLからのカード・領土登録が成功した後、商品リンク・アフィリエイトシートのID一覧も同期されます。

## 2. GET APIにリンクデータを追加する

Main.gs の doGet では、既存の const data = { ... } が cards、territories、userTags、cardUserTags などをまとめています。その data オブジェクトを作成した直後、return createJsonResponse(data, prefix); の前に、次のコードを追加してください。

    const linkData = getPurchaseLinkDataForApi_();
    data.productLinks = linkData.productLinks;
    data.affiliateLinks = linkData.affiliateLinks;
    data.packLinks = linkData.packLinks;

既存の data オブジェクト名はそのまま使います。

## 3. キーワード能力の取りこぼしを修正する

KeywordParsingFix.gs の内容を使い、既存 HtmlParser.gs の function extractOfficialKeywordsForImport(effectLines) 全体を置き換えてください。別ファイルに同名関数を追加するのではなく、元の関数を置換します。

原因は旧関数が各行に対して /^《([^》]+)》/ を使い、行頭にあるキーワードを1つしか取得していなかったことです。修正版は各行の 《...》 を末尾まで繰り返し取得するため、たとえば 《先制》 《貫通》 のように同じ行に複数のキーワードが並んでいても全て登録します。重複したキーワードは引き続き1回だけ記録します。

## 4. アフィリエイトリンクについて

商品詳細画面では、アフィリエイトシートのAmazon・楽天市場・メルカリ・ゲーマーズ・駿河屋欄にURLがある場合、そのURLを優先して表示する設定になっています（AFFILIATE_LINKS_ENABLED = true）。URLが空欄の場合は、通常の販売サイト検索URLが表示されます。パック・デッキリンクシートのURLは商品ごとのリンクとして表示されます。

ページ内には「一部リンクにはアフィリエイトリンクを含む場合があります」と表示します。公式の「トレーディングカードゲーム商品等の著作物利用に関するガイドライン」では営利目的の著作物利用を禁止しているため、アフィリエイト利用が許可されていると断定できるわけではありません。実際に利用する場合は、ガイドラインや運営からの連絡に応じて判断・調整してください。

## 5. Googleフォームについて

お問い合わせフォームURLは js/site-menu.js の CONTACT_FORM_URL に設定済みです。公開サイトのメニューにある「お問い合わせフォーム」を押すと、指定されたGoogleフォームを新しいタブで開きます。


## 6. カードリストと商品情報を毎月第4木曜日・第4金曜日に自動同期する

1. `MonthlyOfficialSync.gs` を既存GASプロジェクトに新しいスクリプトファイルとして追加し、GitHubの同名ファイルを全文貼り付けます。
2. `Import.gs`、`ProductLinks.gs`、`OfficialProductImport.gs`、`MonthlyOfficialSync.gs` を同じGASプロジェクトに保存します。
3. Apps Script の「プロジェクトの設定」でタイムゾーンを `Asia/Tokyo` に設定します。
4. 関数一覧から `runMonthlyOfficialSyncNow` を手動実行し、権限を承認して最初の同期結果を確認します。
5. エラーがないことを確認したら、`installMonthlyOfficialSyncTrigger` を一度実行します。

定期トリガーは毎週木曜日の19時台と金曜日の0時台に起動し、処理本体は第4木曜日19時台またはその直後の第4金曜日0時台のみ実行します。木曜日の処理に失敗・タイムアウトした場合は金曜日0時台に自動再試行します。同期結果が「一部失敗」の場合は同期済みとして記録しないため、再試行を妨げません。毎月の同期はカードIDを基準に既存カードを更新するため、同じカードIDの行を重複追加しません。自動同期結果は `自動同期ログ` シートに記録されます。ログには「検出候補数」「実際に取得できたページ数」「カードデータ0件だったページ数」「取り込んだページ数」も記録されるため、公式側のURL変更や取得失敗を切り分けられます。カードデータを0件しか検出できなかったページは成功扱いにせず、次回の再試行対象になります。

不要になった場合は `removeMonthlyOfficialSyncTrigger` を実行してトリガーを削除してください。インストーラーは、以前に設定した `importOfficialProductCatalog` の単独トリガーも削除し、商品情報が週次で別に二重更新されるのを防ぎます。

### キーワード抽出関数について

添付いただいた `Import.gs` には、実際にカード取り込みで使われる `extractOfficialKeywordsForImport(effectLines)` が定義されています。複数の `《キーワード》` が同じ行にある場合にすべて保存するため、**既存の Import.gs にある同名関数を**次のコードに置き換えてください。別ファイルに同名関数を増やさないでください。

```javascript
function extractOfficialKeywordsForImport(effectLines) {
  const result = [];

  (Array.isArray(effectLines) ? effectLines : []).forEach(function(line) {
    const text = String(line || "");
    const regex = /《([^》]+)》/g;
    let match;

    while ((match = regex.exec(text)) !== null) {
      const keyword = String(match[1] || "").trim();
      if (keyword && result.indexOf(keyword) === -1) {
        result.push(keyword);
      }
    }
  });

  return result;
}
```

以前の案内どおり `HtmlParser.gs` に同名関数も追加していた場合は、重複定義を避け、修正版を Import.gs の既存関数へ統合してください。

## 注意

商品リンクの初期URLは販売サイトで検索するためのURLです。検索パラメータが販売サイト側で変更された場合は、シート内のURLを直接修正できます。販売状況・商品名・在庫の有無は各販売サイトで確認してください。

## 7. 用語集の共有編集

サイトの用語集は既存GAS Webアプリを通じてスプレッドシートに保存します。GASプロジェクトに `GlossaryApi.gs` を追加し、既存の `Main.gs` に次の分岐を入れてください。

- `doGet(e)` の冒頭で、`e.parameter.resource === "glossary"` の場合に `createJsonResponse({ success: true, glossary: getPublicGlossary_() }, e.parameter.prefix || "")` を返す。
- `doPost(e)` の未対応actionエラーより前に、`saveGlossaryTerm` を `saveGlossaryTerm_(body)`、`deleteGlossaryTerm` を `deleteGlossaryTerm_(body)` に渡す分岐を追加し、結果を `createJsonResponse` で返す。

用語集ページを最初に開いたとき、スプレッドシートに「用語集」シートがなければ自動作成します。閲覧データはGASのキャッシュを5分使い、追加・編集・削除時にキャッシュを消します。サイトは用語集を開いたときに1回読み込み、明示的な保存操作ごとに書き込みます。定期的な通信は行いません。

公開サイトの操作欄はログイン不要です。サイト利用者全員が用語を追加・編集・削除できます。既存のWebアプリデプロイを更新し、「次のユーザーとして実行」はプロジェクト所有者、「アクセスできるユーザー」は「全員」のままにしてください。デプロイIDを変えない更新なら、サイトのAPI URL変更は不要です。


### 6-1. 重要：GitHubの変更はGASへ自動反映されません

`MonthlyOfficialSync.gs` をGitHubで更新しても、既存のGoogle Apps Scriptプロジェクトのコードは自動では更新されません。今回の自動同期修正を実際のGASへ反映するには、GitHubの `gas/MonthlyOfficialSync.gs` をGAS側の同名ファイルへ全文貼り付けて保存し、その後 `runMonthlyOfficialSyncNow` を1回実行して結果を確認してください。確認後に `installMonthlyOfficialSyncTrigger` を1回実行してください。既存の古いトリガーはインストーラーが対象ハンドラを削除してから新しい2本を作成します。
