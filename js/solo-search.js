

/*
  カードタイプの固定順。
  指定順は「タイプ順」の降順として扱います。
  複合タイプ（&）は先頭タイプを基準に、その後ろに構成タイプを置きます。
  まったく新しいタイプは「領土」の直前に入る扱いです。
*/
const CARD_TYPE_ORDER = [
  "動物",
  "動物&縄張り",
  "動物&道具",
  "縄張り",
  "道具",
  "場面",
  "特技",
  "領土"
];

function getCardTypeOrderKey(type) {
  const normalized = String(type || "").replace(/\\s+/g, "");
  if (!normalized) return 9999;
  const exact = CARD_TYPE_ORDER.indexOf(normalized);
  if (exact >= 0) return exact;

  const parts = normalized.split("&").map(value => value.trim()).filter(Boolean);
  if (parts.length > 1) {
    const base = CARD_TYPE_ORDER.indexOf(parts[0]);
    if (base >= 0) {
      const componentRanks = parts.slice(1).map(part => {
        const rank = CARD_TYPE_ORDER.indexOf(part);
        return rank >= 0 ? rank : 9998;
      });
      return base + componentRanks.reduce((value, rank, index) => value + (rank / Math.pow(100, index + 1)), 0);
    }
  }

  // 未知の単独タイプ／未知の複合タイプは領土の直前。
  return CARD_TYPE_ORDER.indexOf("領土") - 0.5;
}

window.getCardTypeOrderKey = getCardTypeOrderKey;
window.compareCardTypes = function(first, second) {
  const comparison = getCardTypeOrderKey(first) - getCardTypeOrderKey(second);
  if (comparison !== 0) return comparison;
  return String(first || "").localeCompare(String(second || ""), "ja", { numeric: true, sensitivity: "base" });
};


/*
  テキスト正規化

  検索処理で使う、
  テキストの正規化関数です。
*/

function normalize(value) {

  return String(value || "")
    .toLowerCase()
    .trim();

}


function normalizeWithFullWidth(value) {

  return normalize(value)
    .replace(/\u3000/g, " ");

}


/*
  複数の値を分割

  スプレッドシートのセルに、

  A,B,C

  のように複数の値が入っている場合、
  A・B・Cに分けます。

  「、」
  「|」
  「｜」
  「改行」

  による区切りにも対応しています。
*/

function splitValues(value) {

  return String(value || "")
    .split(/[,、|｜\n]/)
    .map(
      value =>
        value.trim()
    )
    .filter(
      value =>
        value !== ""
    );

}


/*
  フィルターの選択肢を作る

  指定したデータから、
  重複しない一覧を作ります。
*/

function getUniqueValues(
  data,
  field
) {

  const values = [];

  data.forEach(
    item => {

      splitValues(
        item[field]
      ).forEach(
        value => {

          if (
            !values.includes(
              value
            )
          ) {

            values.push(
              value
            );

          }

        }
      );

    }
  );

  return values.sort(
    (a, b) =>
      a.localeCompare(
        b,
        "ja"
      )
  );

}


function getUniquePackLinkNames() {
  const rows = Array.isArray(window.window.soloSearchAppState && window.window.soloSearchAppState.packLinks)
    ? window.window.soloSearchAppState.packLinks
    : [];
  const values = rows
    .map(row => readPackLinkValue(row, ["product_name", "商品名", "パック名", "デッキ名"]))
    .map(value => String(value || "").trim())
    .filter(Boolean)
    .filter(value => value !== "アニマルカードゲーム公式プレイマット" && value !== "領土セット");
  return [...new Set(values)].sort((a, b) => a.localeCompare(b, "ja", { numeric: true }));
}

function readPackLinkValue(row, keys) {
  if (!row || !Array.isArray(keys)) return "";
  for (const key of keys) {
    if (row[key] != null && String(row[key]).trim() !== "") return row[key];
  }
  return "";
}

function getPackLinkCardIds(row) {
  const text = readPackLinkValue(row, ["card_ids", "収録カードID", "収録カードID（カンマ区切り）", "カードID一覧"]);
  return String(text || "")
    .split(/[,，、;；\s]+/)
    .map(value => value.trim())
    .filter(Boolean);
}

function cardMatchesSelectedPackLinks(item, selectedPackNames) {
  if (!selectedPackNames.length) return true;
  if (isTerritory(item)) return false;
  const rows = Array.isArray(window.window.soloSearchAppState && window.window.soloSearchAppState.packLinks)
    ? window.window.soloSearchAppState.packLinks
    : [];
  const cardId = String(item.card_id || "").trim();
  if (!cardId) return false;
  return rows.some(row => {
    const name = String(readPackLinkValue(row, ["product_name", "商品名", "パック名", "デッキ名"]) || "").trim();
    return selectedPackNames.includes(name) && getPackLinkCardIds(row).includes(cardId);
  });
}

function getConditionFilterValues(data) {
  const values = new Set();
  data.forEach(item => {
    const text = window.soloGetCardConditionText?.(item) || "";
    // Only expose single kanji tokens. Repeats and slash-separated conditions
    // therefore share the same button (for example 山山/森 -> 山 and 森).
    (text.match(/[\p{Script=Han}]/gu) || []).forEach(character => values.add(character));
  });
  return [...values].sort((a, b) => a.localeCompare(b, "ja"));
}

function getFilterMatchMode(elementId) {
  return document.getElementById(elementId)?.value === "and" ? "and" : "or";
}

function sortCardResults(data, sortValue) {
  if (!sortValue || sortValue === "source") return data;
  const [field, direction] = String(sortValue).split("-");
  const descending = direction === "desc";
  const valueFor = item => {
    switch (field) {
      case "id": return item.card_id ?? item.territory_id ?? "";
      case "name": return item.card_name ?? item.territory_name ?? "";
      case "type": return item.card_type ?? item.territory_type ?? "";
      case "species": return item.species ?? "";
      case "cost": return item.cost;
      case "atk": return item.atk;
      case "def": return item.def;
      default: return "";
    }
  };
  return data.map((item, index) => ({ item, index })).sort((a, b) => {
    const first = valueFor(a.item);
    const second = valueFor(b.item);
    let comparison;
    if (["cost", "atk", "def"].includes(field)) {
      const firstMissing = first === "" || first == null || !Number.isFinite(Number(first));
      const secondMissing = second === "" || second == null || !Number.isFinite(Number(second));
      if (firstMissing || secondMissing) {
        // Keep cards without a numeric stat at the end in either direction.
        comparison = firstMissing === secondMissing ? 0 : (firstMissing ? 1 : -1);
        if (comparison !== 0) return comparison;
      } else {
        comparison = Number(first) - Number(second);
      }
    } else if (field === "type") {
      comparison = window.compareCardTypes
        ? window.compareCardTypes(first, second)
        : String(first).localeCompare(String(second), "ja", { numeric: true, sensitivity: "base" });
    } else {
      comparison = String(first).localeCompare(String(second), "ja", { numeric: true, sensitivity: "base" });
    }
    if (comparison === 0) return a.index - b.index;
    // タイプ順は指定された固定順そのものを「降順」として扱う。
    // 通常の降順反転は行わない。
    return field === "type" ? comparison : (descending ? -comparison : comparison);
  }).map(entry => entry.item);
}


/*
  フィルターの選択肢を表示
*/

function createMultiFilter(
  elementId,
  values
) {

  const container =
    document.getElementById(
      elementId
    );

  if (!container) {
    return;
  }

  container.innerHTML = "";

  values.forEach(
    value => {

      const label =
        document.createElement(
          "label"
        );

      const checkbox =
        document.createElement(
          "input"
        );

      checkbox.type =
        "checkbox";

      checkbox.value =
        value;

      checkbox.addEventListener("change",()=>window.dispatchEvent(new Event("solo-search-change")));

      label.appendChild(
        checkbox
      );

      label.appendChild(
        document.createTextNode(
          value
        )
      );

      container.appendChild(
        label
      );

    }
  );

}


/*
  フィルターの選択肢を作る
*/

function createFilterOptions() {

  const cards =
    window.soloSearchAppState.allCards || [];

  const territories =
    window.soloSearchAppState.allTerritories || [];

  const allData = [
    ...cards,
    ...territories
  ];

  if (
    allData.length === 0
  ) {
    return;
  }


  /*
    ======================================
    カードタイプ
    ======================================

    カードの「card_type」と
    領地の「territory_type」を
    同じフィルターにまとめます。

    領地タイプは独立したフィルターには
    しません。
  */

  const cardTypes = [
    ...getUniqueValues(
      cards,
      "card_type"
    ),
    ...getUniqueValues(
      territories,
      "territory_type"
    )
  ];

  createMultiFilter(
    "card-type-filter",
    [
      ...new Set(
        cardTypes
      )
    ].sort(
      (a, b) =>
        a.localeCompare(
          b,
          "ja"
        )
    )
  );

  createMultiFilter("condition-filter", getConditionFilterValues(allData));

  createMultiFilter("pack-filter", getUniquePackLinkNames());


  /*
    ======================================
    種属
    ======================================

    カードと領地の両方から作ります。
  */

  createMultiFilter(
    "species-filter",
    getUniqueValues(
      allData,
      "species"
    )
  );


  /*
    ======================================
    コスト
    ======================================

    カードと領地の両方から作ります。
  */

  const costs =
    [
      ...new Set(
        allData
          .map(
            item =>
              String(
                item.cost ?? ""
              )
          )
          .filter(
            cost =>
              cost !== ""
          )
      )
    ].sort(
      (a, b) =>
        Number(a) -
        Number(b)
    );

  createMultiFilter(
    "cost-filter",
    costs
  );


  /*
    ======================================
    カードのキーワード能力
    ======================================
  */

  createMultiFilter(
    "card-keyword-filter",
    getUniqueValues(
      cards,
      "official_keywords"
    )
  );


  /*
    ======================================
    領地のキーワード能力
    ======================================
  */

  createMultiFilter(
    "territory-keyword-filter",
    getUniqueValues(
      territories,
      "official_keywords"
    )
  );


  /*
    ======================================
    カードの効果分類
    ======================================
  */

  createMultiFilter(
    "card-effect-filter",
    getUniqueValues(
      cards,
      "official_effects"
    )
  );


  /*
    ======================================
    領地の効果分類
    ======================================
  */

  createMultiFilter(
    "territory-effect-filter",
    getUniqueValues(
      territories,
      "official_effects"
    )
  );

}


/*
  選択されたフィルター値を取得
*/

function getSelectedValues(
  elementId
) {

  const container =
    document.getElementById(
      elementId
    );

  if (!container) {
    return [];
  }

  return Array.from(
    container.querySelectorAll(
      "input[type='checkbox']:checked"
    )
  ).map(
    item =>
      item.value
  );

}


/*
  検索対象が領地かどうかを判定
*/

function isTerritory(
  item
) {

  return Boolean(
    item &&
    item.territory_id
  );

}


/*
  現在のカテゴリに応じて
  検索対象を取得
*/

function getSearchData() {

  // Family-specific filters must search their family regardless of the
  // ordinary category selector currently selected.
  const hasCardSpecificFilters =
    getSelectedValues("card-keyword-filter").length > 0 ||
    getSelectedValues("card-effect-filter").length > 0;

  const hasTerritorySpecificFilters =
    getSelectedValues("territory-keyword-filter").length > 0 ||
    getSelectedValues("territory-effect-filter").length > 0;

  if (hasCardSpecificFilters || hasTerritorySpecificFilters) {
    if (window.soloSearchAppState.allData?.length) return window.soloSearchAppState.allData;
    return [
      ...(window.soloSearchAppState.allCards || []),
      ...(window.soloSearchAppState.allTerritories || [])
    ];
  }

  if (
    window.soloSearchAppState.currentCategory ===
    "card"
  ) {

    return window.soloSearchAppState.allCards || [];

  }

  if (
    window.soloSearchAppState.currentCategory ===
    "territory"
  ) {

    return window.soloSearchAppState.allTerritories || [];

  }

  return window.soloSearchAppState.allData || [];

}


/*
  カード・領地検索
*/

function soloCopiedSearchCards(options = {}) {

  // While the deck builder is open, shared filter controls update only the
  // builder list and do not overwrite the ordinary search results.
  if (
    !options.builderInternal &&
    window.animalDeckBuilderSearchActive &&
    typeof window.animalDeckBuilderSearch === "function"
  ) {
    window.animalDeckBuilderSearch();
    return;
  }

  const data =
    options.data || getSearchData();

  if (
    !data ||
    data.length === 0
  ) {

    if (options.builderInternal) {
      return [];
    }

    window.soloSearchAppState.currentSearchResults =
      [];

    window.dispatchEvent(new Event("animaldeck:searchresultschange"));

    displayCards(
      []
    );

    return;

  }


  /*
    ======================================
    文字検索
    ======================================
  */

  const keywordInput =
    document.getElementById(
      options.keywordInputId || "search-box"
    );

  const rawKeyword =
    keywordInput
      ? keywordInput.value
        .trim()
        .replace(/\u3000/g, " ")
      : "";

  const searchTerms =
    rawKeyword
      .split(/\s+/)
      .filter(
        term =>
          term !== ""
      );


  /*
    プラス検索
  */

  const includeTerms =
    searchTerms
      .filter(
        term =>
          !term.startsWith("-")
      )
      .map(
        term =>
          normalizeWithFullWidth(
            term
          )
      );


  /*
    マイナス検索
  */

  const excludeTerms =
    searchTerms
      .filter(
        term =>
          term.startsWith("-")
      )
      .map(
        term =>
          normalizeWithFullWidth(
            term.slice(1)
          )
      );


  /*
    ======================================
    複数選択フィルター
    ======================================
  */

  const selectedCardTypes =
    getSelectedValues(
      "card-type-filter"
    );

  const selectedConditions = getSelectedValues("condition-filter");
  const selectedPackLinks = getSelectedValues("pack-filter");
  const conditionMatchMode = getFilterMatchMode("condition-match-mode");
  const keywordMatchMode = getFilterMatchMode("keyword-match-mode");
  const effectMatchMode = getFilterMatchMode("effect-match-mode");

  const selectedSpecies =
    getSelectedValues(
      "species-filter"
    );

  const selectedCosts =
    getSelectedValues(
      "cost-filter"
    );

  const selectedUserTags =
    getSelectedValues("user-tag-filter");


  /*
    カード用キーワード能力
  */

  const selectedCardKeywords =
    getSelectedValues(
      "card-keyword-filter"
    );


  /*
    領地用キーワード能力
  */

  const selectedTerritoryKeywords =
    getSelectedValues(
      "territory-keyword-filter"
    );


  /*
    カード用効果分類
  */

  const selectedCardEffects =
    getSelectedValues(
      "card-effect-filter"
    );


  /*
    領地用効果分類
  */

  const selectedTerritoryEffects =
    getSelectedValues(
      "territory-effect-filter"
    );

  // Filters attached to one family also scope results to that family.
  const hasCardSpecificFilters =
    selectedCardKeywords.length > 0 ||
    selectedCardEffects.length > 0;

  const hasTerritorySpecificFilters =
    selectedTerritoryKeywords.length > 0 ||
    selectedTerritoryEffects.length > 0;

  const hasCategorySpecificFilters =
    hasCardSpecificFilters ||
    hasTerritorySpecificFilters;


  /*
    ======================================
    ATK・DEFの条件
    ======================================
  */

  const atkConditionElement =
    document.getElementById(
      "atk-condition"
    );

  const atkValueElement =
    document.getElementById(
      "atk-value"
    );

  const defConditionElement =
    document.getElementById(
      "def-condition"
    );

  const defValueElement =
    document.getElementById(
      "def-value"
    );

  const atkCondition =
    atkConditionElement
      ? atkConditionElement.value
      : "";

  const atkValue =
    atkValueElement
      ? atkValueElement.value
      : "";

  const defCondition =
    defConditionElement
      ? defConditionElement.value
      : "";

  const defValue =
    defValueElement
      ? defValueElement.value
      : "";


  /*
    ======================================
    カード・領地を1件ずつ調べる
    ======================================
  */

  const filteredData =
    data.filter(
      item => {

        const territory =
          isTerritory(
            item
          );


        /*
          =================================
          文字検索
          =================================
        */

        const name =
          normalizeWithFullWidth(
            territory
              ? item.territory_name
              : item.card_name
          );

        const reading =
          normalizeWithFullWidth(
            item.reading
          );

        const effectText =
          normalizeWithFullWidth(
            item.effect_text
          );

        const condition =
          normalizeWithFullWidth(
            soloGetCardConditionText(item)
          );

        const searchableText =
          name +
          " " +
          reading +
          " " +
          effectText +
          " " +
          condition;


        const matchesInclude =
          includeTerms.every(
            term =>
              searchableText.includes(
                term
              )
          );


        const matchesExclude =
          excludeTerms.every(
            term =>
              !searchableText.includes(
                term
              )
          );


        /*
          =================================
          カードタイプ
          =================================

          カード：
          card_type

          領地：
          territory_type

          のどちらも
          「カードタイプ」として扱います。
        */

        const itemType =
          territory
            ? item.territory_type
            : item.card_type;

        const matchesType =
          selectedCardTypes.length === 0 ||
          splitValues(itemType).some(type => selectedCardTypes.includes(type));

        const conditionText = normalizeWithFullWidth(soloGetCardConditionText(item));
        const conditionMatches = selectedConditions.map(selected =>
          conditionText.includes(normalizeWithFullWidth(selected))
        );
        const matchesCondition = selectedConditions.length === 0 ||
          (conditionMatchMode === "and"
            ? conditionMatches.every(Boolean)
            : conditionMatches.some(Boolean));


        /*
          =================================
          種属
          =================================
        */

        const matchesSpecies =
          selectedSpecies.length === 0 ||
          selectedSpecies.some(
            selected =>
              splitValues(
                item.species
              ).includes(
                selected
              )
          );


        /*
          =================================
          コスト
          =================================
        */

        const matchesCost =
          selectedCosts.length === 0 ||
          selectedCosts.includes(
            String(
              item.cost
            )
          );

        const itemUserTagIds = Array.isArray(item.user_tag_ids)
          ? item.user_tag_ids.map(String)
          : [];
        const matchesUserTags =
          selectedUserTags.length === 0 ||
          selectedUserTags.some(tagId => itemUserTagIds.includes(String(tagId)));


        /*
          =================================
          キーワード能力
          =================================

          カードを検索するときは
          カード用フィルターだけを使用。

          領地を検索するときは
          領地用フィルターだけを使用。

          これによって、
          カードと領地のキーワードが
          混ざりません。
        */

        const selectedKeywords =
          territory
            ? selectedTerritoryKeywords
            : selectedCardKeywords;

        const itemKeywords = splitValues(item.official_keywords);
        const matchesKeyword =
          selectedKeywords.length === 0 ||
          (keywordMatchMode === "and"
            ? selectedKeywords.every(selected => itemKeywords.includes(selected))
            : selectedKeywords.some(selected => itemKeywords.includes(selected)));


        /*
          =================================
          効果分類
          =================================

          キーワード能力と同様に、
          カードと領地を分けて扱います。
        */

        const selectedEffects =
          territory
            ? selectedTerritoryEffects
            : selectedCardEffects;

        const itemEffects = splitValues(item.official_effects);
        const matchesEffect =
          selectedEffects.length === 0 ||
          (effectMatchMode === "and"
            ? selectedEffects.every(selected => itemEffects.includes(selected))
            : selectedEffects.some(selected => itemEffects.includes(selected)));

        const matchesCategorySpecificFilters =
          !hasCategorySpecificFilters ||
          (territory
            ? hasTerritorySpecificFilters
            : hasCardSpecificFilters);


        /*
          =================================
          ATK・DEF
          =================================
        */

        let matchesAtk = true;
        let matchesDef = true;

        const hasAtkCondition =
          Boolean(
            atkCondition &&
            atkValue !== ""
          );

        const hasDefCondition =
          Boolean(
            defCondition &&
            defValue !== ""
          );


        if (
          !territory &&
          hasAtkCondition
        ) {

          const atk =
            Number(
              item.atk || 0
            );

          const compareValue =
            Number(
              atkValue
            );

          if (
            atkCondition ===
            "gte"
          ) {

            matchesAtk =
              atk >=
              compareValue;

          } else if (
            atkCondition ===
            "lte"
          ) {

            matchesAtk =
              atk <=
              compareValue;

          }

        } else if (
          territory &&
          hasAtkCondition
        ) {

          matchesAtk =
            false;

        }


        if (
          !territory &&
          hasDefCondition
        ) {

          const def =
            Number(
              item.def || 0
            );

          const compareValue =
            Number(
              defValue
            );

          if (
            defCondition ===
            "gte"
          ) {

            matchesDef =
              def >=
              compareValue;

          } else if (
            defCondition ===
            "lte"
          ) {

            matchesDef =
              def <=
              compareValue;

          }

        } else if (
          territory &&
          hasDefCondition
        ) {

          matchesDef =
            false;

        }


        /*
          =================================
          すべての条件をANDで結合
          =================================
        */

        return (
          matchesInclude &&
          matchesExclude &&
          matchesType &&
          matchesCondition &&
          matchesSpecies &&
          matchesCost &&
          matchesUserTags &&
          cardMatchesSelectedPackLinks(item, selectedPackLinks) &&
          matchesCategorySpecificFilters &&
          matchesKeyword &&
          matchesEffect &&
          matchesAtk &&
          matchesDef
        );

      }
    );


  /*
    ======================================
    検索結果を保存して表示
    ======================================
  */

  const sortSelectId = options.sortSelectId || (options.builderInternal ? "card-sort" : "card-sort-select");
  const sortValue = document.getElementById(sortSelectId)?.value || "source";
  const sortedData = sortCardResults(filteredData, sortValue);

  if (options.builderInternal) {
    return sortedData;
  }

  window.soloSearchAppState.currentSearchResults = sortedData;
  window.dispatchEvent(new Event("animaldeck:searchresultschange"));
  displayCards(sortedData);

}

function soloGetCardConditionText(item){const v=item?.condition??item?.conditions??item?.condition_text??item?.条件??item?.コンディション;if(Array.isArray(v))return v.join("、");if(v&&typeof v==="object")return Object.values(v).flat().join("、");return String(v??"");}
window.initSoloCopiedSearch=function(data){window.soloSearchAppState={allCards:data.cards||[],allTerritories:data.territories||[],allData:[...(data.cards||[]),...(data.territories||[])],packLinks:data.packLinks||[],userTags:data.userTags||[]};createFilterOptions();const root=document.getElementById("user-tag-filter");if(root){root.replaceChildren();window.soloSearchAppState.userTags.forEach(tag=>{const id=String(tag.id??tag.tag_id??""),name=String(tag.name??tag.tag_name??tag.label??"");if(!id||!name)return;const label=document.createElement("label"),input=document.createElement("input");input.type="checkbox";input.value=id;input.addEventListener("change",soloCopiedSearchCards);label.append(input,document.createTextNode(name));root.append(label)})}};
window.runSoloCopiedSearch=function(){return soloCopiedSearchCards({data:window.soloSearchAppState.allData,builderInternal:true,keywordInputId:"card-search",sortSelectId:"card-sort"})};
