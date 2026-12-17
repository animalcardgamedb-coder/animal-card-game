/opt/homebrew/Library/Homebrew/cmd/shellenv.sh: line 18: /bin/ps: Operation not permitted
/**
 * Paginated card API for the unified Cards sheet.
 * Add this file to the existing spreadsheet-bound Apps Script project.
 * Main.gs doGet must route resource=cards to getCardDataApiPage_().
 */
function getCardDataApiPage_(offset, limit) {
  const startedAt = Date.now();
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
  const safeLimit = Math.max(1, Math.min(50, Math.floor(Number(limit) || 50)));
  const ss = getDatabaseSpreadsheet();
  const cardsSheet = ss.getSheetByName("Cards");
  if (!cardsSheet) throw new Error("Cardsシートが見つかりません。");

  const lastRow = cardsSheet.getLastRow();
  const lastColumn = cardsSheet.getLastColumn();
  const headers = lastColumn
    ? cardsSheet.getRange(1, 1, 1, lastColumn).getValues()[0]
    : [];
  const idColumn = headers.indexOf("card_id") + 1;
  if (!idColumn) throw new Error("Cardsシートにcard_id列がありません。");

  const cardCount = Math.max(0, lastRow - 1);
  const readStartedAt = Date.now();
  const cardIds = cardCount
    ? cardsSheet.getRange(2, idColumn, cardCount, 1).getDisplayValues().flat().map(value => String(value || "").trim().toUpperCase()).filter(Boolean)
    : [];
  const cardIdSet = new Set(cardIds);
  const readMs = Date.now() - readStartedAt;

  // Keep the old Territories sheet as a compatibility source until all old
  // RYO rows have been copied to Cards. Duplicate IDs are omitted automatically.
  const legacyTerritories = typeof getSheetData === "function" ? getSheetData("Territories") : [];
  const legacyOnly = legacyTerritories.filter(item => {
    const id = String(item.territory_id || "").trim().toUpperCase();
    return id && !cardIdSet.has(id);
  });
  const totalCount = cardCount + legacyOnly.length;
  const pageStart = Math.min(safeOffset, totalCount);
  const pageEnd = Math.min(pageStart + safeLimit, totalCount);
  const pageRows = [];

  if (pageStart < cardCount) {
    const count = Math.min(pageEnd, cardCount) - pageStart;
    if (count > 0) {
      const rows = cardsSheet.getRange(pageStart + 2, 1, count, lastColumn).getValues();
      pageRows.push(...sheetToObjects([headers].concat(rows)));
    }
  }
  if (pageEnd > cardCount) {
    const legacyStart = Math.max(0, pageStart - cardCount);
    const legacyEnd = Math.min(legacyOnly.length, pageEnd - cardCount);
    pageRows.push(...legacyOnly.slice(legacyStart, legacyEnd));
  }

  const cards = [];
  const territories = [];
  pageRows.forEach(item => {
    const type = String(item.card_type || item.type || item.territory_type || "").trim();
    const isTerritory = Boolean(item.territory_id) || type === "領土";
    if (!isTerritory) {
      cards.push(item);
      return;
    }
    territories.push({
      ...item,
      territory_id: String(item.territory_id || item.card_id || item.id || ""),
      territory_name: String(item.territory_name || item.card_name || item.name || ""),
      territory_type: String(item.territory_type || item.card_type || item.type || "領土")
    });
  });

  const nextOffset = pageEnd < totalCount ? pageEnd : null;
  const data = {
    cards,
    territories,
    totalCount,
    offset: pageStart,
    nextOffset,
    complete: nextOffset === null,
    timings: { sheetReadMs: readMs, serverTotalMs: Date.now() - startedAt }
  };

  if (pageStart === 0) {
    if (typeof ensureUserTagSheets_ === "function") ensureUserTagSheets_();
    data.officialKeywords = getSheetData("OfficialKeywords");
    data.officialEffects = getSheetData("OfficialEffects");
    data.userTags = typeof getUserTagsData_ === "function" ? getUserTagsData_() : [];
    data.cardUserTags = typeof getCardUserTagsData_ === "function" ? getCardUserTagsData_() : [];
    data.lastSuccessfulSyncAt = typeof getLastSuccessfulOfficialSyncAt_ === "function" ? getLastSuccessfulOfficialSyncAt_() : "";
    const links = typeof getPurchaseLinkDataForApi_ === "function"
      ? getPurchaseLinkDataForApi_()
      : { productLinks: [], affiliateLinks: [], packLinks: [] };
    data.productLinks = links.productLinks || [];
    data.affiliateLinks = links.affiliateLinks || [];
    data.packLinks = links.packLinks || [];
  }
  return data;
}

/** Legacy full-response shape for previously loaded frontend versions. */
function getUnifiedCardLists_() {
  const cards = typeof getSheetData === "function" ? getSheetData("Cards") : [];
  const legacyTerritories = typeof getSheetData === "function" ? getSheetData("Territories") : [];
  const seenTerritoryIds = new Set();
  const normalCards = [];
  const territories = [];

  cards.forEach(item => {
    const type = String(item.card_type || item.type || item.territory_type || "").trim();
    if (item.territory_id || type === "領土") {
      const territory = {
        ...item,
        territory_id: String(item.territory_id || item.card_id || item.id || ""),
        territory_name: String(item.territory_name || item.card_name || item.name || ""),
        territory_type: String(item.territory_type || item.card_type || item.type || "領土")
      };
      if (territory.territory_id) {
        const id = territory.territory_id.trim().toUpperCase();
        seenTerritoryIds.add(id);
        territories.push(territory);
      }
    } else {
      normalCards.push(item);
    }
  });

  legacyTerritories.forEach(item => {
    const territory = {
      ...item,
      territory_id: String(item.territory_id || item.card_id || item.id || ""),
      territory_name: String(item.territory_name || item.card_name || item.name || ""),
      territory_type: String(item.territory_type || item.card_type || item.type || "領土")
    };
    const id = territory.territory_id.trim().toUpperCase();
    if (id && !seenTerritoryIds.has(id)) {
      seenTerritoryIds.add(id);
      territories.push(territory);
    }
  });
  return { cards: normalCards, territories: territories };
}

/** Read-only live-sheet smoke check; this does not write cards or deploy code. */
function testCardDataApiPagesReadOnly() {
  const first = getCardDataApiPage_(0, 50);
  const second = first.nextOffset === null
    ? null
    : getCardDataApiPage_(first.nextOffset, 50);
  if (!Array.isArray(first.cards) || !Array.isArray(first.territories)) {
    throw new Error("最初のAPIページの形式が正しくありません。");
  }
  if (first.cards.length + first.territories.length > 50) {
    throw new Error("最初のAPIページが50件を超えています。");
  }
  const result = {
    firstPageCount: first.cards.length + first.territories.length,
    firstPageTotal: first.totalCount,
    firstPageNextOffset: first.nextOffset,
    secondPageCount: second ? second.cards.length + second.territories.length : 0,
    timings: first.timings
  };
  console.log(JSON.stringify(result));
  return result;
}

/**
 * Idempotently copy legacy RYO records into Cards and leave Territories intact.
 * Run only after the updated API and site code have been published together.
 */
function migrateLegacyTerritoriesToCards() {
  const source = getSheetData("Territories");
  const toCellValue = value => Array.isArray(value) ? value.join(" / ") : String(value || "");
  const territories = source.filter(item => /^RYO-\d{3}$/i.test(String(item.territory_id || "")));
  const cards = territories.map(item => ({
    id: String(item.territory_id),
    card_id: String(item.territory_id),
    card_name: String(item.territory_name || ""),
    reading: String(item.reading || ""),
    cost: String(item.cost || ""),
    condition: String(item.condition || ""),
    card_type: String(item.territory_type || "領土"),
    species: String(item.species || ""),
    atk: "",
    def: "",
    effect_text: String(item.effect_text || ""),
    image_url: String(item.image_url || ""),
    source_url: String(item.source_url || ""),
    status: String(item.status || "公開"),
    official_keywords: toCellValue(item.official_keywords),
    official_effects: toCellValue(item.official_effects)
  }));
  if (!cards.length) throw new Error("Cardsへ移行できるRYOカードがありません。");
  const writeResult = upsertCards(cards);
  if (writeResult.errors && writeResult.errors.length) {
    throw new Error("RYOカードの一部をCardsへ登録できませんでした: " + writeResult.errors.join(" | "));
  }
  sortCardsById();
  const cardIds = new Set(getSheetData("Cards").map(item => String(item.card_id || "").toUpperCase()));
  const missing = cards.map(item => item.card_id).filter(id => !cardIds.has(id.toUpperCase()));
  if (missing.length) throw new Error("Cardsへの登録確認に失敗しました: " + missing.join(", "));
  return {
    success: true,
    migrated: cards.length,
    added: writeResult.added,
    updated: writeResult.updated,
    ids: cards.map(item => item.card_id),
    legacyTerritoriesPreserved: true
  };
}
