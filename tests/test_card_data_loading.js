const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { performance } = require("node:perf_hooks");

function loadApiHarness(responses) {
  const local = new Map();
  const calls = [];
  const status = { hidden: true, textContent: "", setAttribute() {} };
  const list = {
    children: [],
    replaceChildren(...children) { this.children = children; },
    append(...children) { this.children.push(...children); },
    querySelector() { return null; },
    set textContent(value) { this.children = []; this.value = value; }
  };
  const document = {
    getElementById(id) {
      if (id === "card-load-progress") return status;
      if (id === "card-list") return list;
      if (id === "result-count") return { textContent: "" };
      return null;
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() {
      return { src: "", onerror: null, remove() {}, setAttribute() {}, append() {} };
    },
    body: {
      appendChild(script) {
        const params = new URL(script.src).searchParams;
        const offset = Number(params.get("offset"));
        calls.push(offset);
        setImmediate(() => {
          const data = responses[offset];
          if (data instanceof Error) script.onerror();
          else context[params.get("prefix")](data);
        });
      }
    }
  };
  const appState = { allCards: [], allTerritories: [], allData: [], currentCategory: "all" };
  const context = {
    window: {}, appState, document, performance,
    URLSearchParams, setTimeout, clearTimeout,
    localStorage: {
      getItem(key) { return local.get(key) || null; },
      setItem(key, value) { local.set(key, value); }
    },
    createFilterOptions() {},
    displayCards(cards, options) { context.rendered.push({ ids: cards.map(item => item.card_id || item.territory_id), options }); },
    renderUserTagFilter() {},
    applyUserTagsToData() {},
    rendered: [],
    console
  };
  context.window = context;
  context.window.appState = appState;
  context.window.animalDeckBuilderSearch = () => {};
  vm.runInNewContext(fs.readFileSync("js/api.js", "utf8"), context, { filename: "js/api.js" });
  return { context, local, calls, appState, status };
}

async function testIncrementalPagesCacheOnlyAfterCompletion() {
  const first = {
    cards: [
      { card_id: "ACG-001", card_name: "通常", card_type: "動物" },
      { card_id: "TD-001", card_name: "領土TD", card_type: "領土" }
    ],
    territories: [], totalCount: 3, offset: 0, nextOffset: 2, complete: false,
    userTags: [], cardUserTags: [], productLinks: [], affiliateLinks: [], packLinks: []
  };
  const last = {
    cards: [
      { card_id: "RYO-001", card_name: "領土RYO", card_type: "領土" }
    ],
    territories: [], totalCount: 3, offset: 2, nextOffset: null, complete: true
  };
  const h = loadApiHarness({ 0: first, 2: last });
  let result;
  const finished = new Promise(resolve => { h.context.loadCards(true, value => { result = value; resolve(); }); });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.local.size, 0, "partial data must not be cached");
  await finished;
  assert.deepEqual(h.calls, [0, 2]);
  assert.equal(result.success, true);
  assert.deepEqual(Array.from(h.appState.allCards, item => item.card_id), ["ACG-001"]);
  assert.deepEqual(Array.from(h.appState.allTerritories, item => item.territory_id), ["TD-001", "RYO-001"]);
  assert.equal(h.local.has("acgCardDataCache:v3"), true);
  assert.match(h.status.textContent, /3件（100%）/);
  assert.equal(h.context.rendered.length, 2);
  assert.equal(h.context.rendered[1].options.append, true);
  assert.equal(h.context.rendered[1].options.resultTotal, 3, "result count must not count the final page twice");
  assert.equal(h.appState.currentSearchResults.length, 3, "search results must match the complete data set");
}

function testGasPaginationUsesOnlyCardsWhenTerritoriesSheetIsGone() {
  const headers = ["card_id", "card_name", "card_type", "species", "effect_text"];
  const rows = [
    ["ACG-001", "通常", "動物", "", ""],
    ["TD-066", "平野", "領土", "基礎", "本文"],
    ["RYO-001", "平野", "領土", "基礎", "本文"],
    ["RYO-002", "山岳", "領土", "基礎", "本文"]
  ];
  const cardsSheet = {
    getLastRow: () => rows.length + 1,
    getLastColumn: () => headers.length,
    getRange(row, column, rowCount, columnCount) {
      return {
        getValues() {
          const source = row === 1 ? [headers] : rows.slice(row - 2, row - 2 + rowCount);
          return source.map(record => record.slice(column - 1, column - 1 + columnCount));
        },
        getDisplayValues() { return this.getValues().map(record => record.map(String)); }
      };
    }
  };
  const context = {
    Date,
    getDatabaseSpreadsheet: () => ({ getSheetByName: name => name === "Cards" ? cardsSheet : null }),
    getSheetData: name => {
      if (name === "Territories") throw new Error("Deleted Territories sheet must not be read");
      return name === "Cards" ? rows.map(row => Object.fromEntries(headers.map((key, i) => [key, row[i]]))) : [];
    },
    sheetToObjects(values) {
      const h = values[0];
      return values.slice(1).map(row => Object.fromEntries(h.map((key, i) => [key, row[i]])));
    },
    ensureUserTagSheets_() {}, getUserTagsData_: () => [], getCardUserTagsData_: () => [],
    getLastSuccessfulOfficialSyncAt_: () => "", getPurchaseLinkDataForApi_: () => ({})
  };
  vm.runInNewContext(fs.readFileSync("gas/DeckMakerCardApi.gs", "utf8"), context);
  const first = context.getCardDataApiPage_(0, 2);
  const last = context.getCardDataApiPage_(2, 2);
  const unified = context.getUnifiedCardLists_();
  assert.equal(first.totalCount, 4);
  assert.equal(first.cards.length, 1);
  assert.deepEqual(Array.from(first.territories, item => item.territory_id), ["TD-066"]);
  assert.deepEqual(Array.from(last.territories, item => item.territory_id), ["RYO-001", "RYO-002"]);
  assert.equal(last.complete, true);
  assert.deepEqual(Array.from(unified.territories, item => item.territory_id), ["TD-066", "RYO-001", "RYO-002"]);
}

testIncrementalPagesCacheOnlyAfterCompletion()
  .then(() => {
    testGasPaginationUsesOnlyCardsWhenTerritoriesSheetIsGone();
    process.stdout.write("Card loading contracts passed.\n");
  })
  .catch(error => { console.error(error); process.exitCode = 1; });
