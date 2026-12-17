/opt/homebrew/Library/Homebrew/cmd/shellenv.sh: line 18: /bin/ps: Operation not permitted
/* Google Apps Script のAPI URL */
const API_URL =
  "https://script.google.com/macros/s/AKfycbwvFRsrFEnoZOE2GAEtv6Ihf51tb61B8Uqk_VaolPgkcH0nHC8dqY3436h7Y5L8EoRd/exec";

function getCardConditionText(item) {
  if (!item || typeof item !== "object") return "";
  return Object.entries(item)
    .filter(([key]) => /condition|条件|コンディション/i.test(key))
    .map(([, value]) => Array.isArray(value) ? value.join("、") :
      value && typeof value === "object" ? JSON.stringify(value) : String(value ?? "").trim())
    .filter(Boolean)
    .join("、");
}

const CARD_DATA_CACHE_KEY = "acgCardDataCache:v3";
const LEGACY_CARD_DATA_CACHE_KEY = "acgCardDataCache:v2";
const CARD_DATA_PAGE_SIZE = 50;
const CARD_DATA_REQUEST_TIMEOUT_MS = 30000;
let activeCardDataRequest = null;
let partialCardDataLoad = null;

function readCardDataCache_() {
  try {
    const raw = localStorage.getItem(CARD_DATA_CACHE_KEY) ||
      localStorage.getItem(LEGACY_CARD_DATA_CACHE_KEY);
    if (!raw) return null;
    const cache = JSON.parse(raw);
    const data = cache && cache.data;
    if (!cache || !Number.isFinite(cache.savedAt) ||
        !data || !Array.isArray(data.cards) || !Array.isArray(data.territories)) return null;
    return cache;
  } catch (_) { return null; }
}

function writeCardDataCache_(data) {
  try {
    localStorage.setItem(CARD_DATA_CACHE_KEY, JSON.stringify({ savedAt: Date.now(), complete: true, data }));
  } catch (_) { /* Storage is optional; keep the page usable. */ }
}

function latestScheduledCardSyncAt_() {
  const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
  const nowJst = new Date(Date.now() + JST_OFFSET_MS);
  let year = nowJst.getUTCFullYear();
  let month = nowJst.getUTCMonth();
  function fourthFridayUtcMs_(y, m) {
    const firstWeekday = new Date(Date.UTC(y, m, 1)).getUTCDay();
    const day = 1 + ((5 - firstWeekday + 7) % 7) + 21;
    return Date.UTC(y, m, day, 6, 30) - JST_OFFSET_MS;
  }
  let scheduledAt = fourthFridayUtcMs_(year, month);
  if (Date.now() < scheduledAt) {
    month -= 1;
    if (month < 0) { month = 11; year -= 1; }
    scheduledAt = fourthFridayUtcMs_(year, month);
  }
  return scheduledAt;
}
window.latestScheduledCardSyncAt = latestScheduledCardSyncAt_;

function isTerritoryRecord_(item) {
  const type = String(item?.card_type || item?.territory_type || item?.type || "").trim();
  return Boolean(item?.territory_id) || type === "領土";
}

function normalizeTerritoryRecord_(item) {
  const normalized = { ...item };
  normalized.territory_id = String(item.territory_id || item.card_id || item.id || "");
  normalized.territory_name = String(item.territory_name || item.card_name || item.name || "");
  normalized.territory_type = String(item.territory_type || item.card_type || item.type || "領土");
  delete normalized.card_id;
  delete normalized.card_name;
  delete normalized.card_type;
  return normalized;
}

function normalizeCardPage_(data) {
  const sourceCards = Array.isArray(data.cards) ? data.cards : [];
  const typedTerritories = sourceCards.filter(isTerritoryRecord_).map(normalizeTerritoryRecord_);
  const cards = sourceCards.filter(item => !isTerritoryRecord_(item));
  const territories = (Array.isArray(data.territories) ? data.territories : []).map(normalizeTerritoryRecord_);
  const territoryById = new Map();
  [...typedTerritories, ...territories].forEach(item => {
    if (item.territory_id) territoryById.set(item.territory_id, item);
  });
  return { cards, territories: [...territoryById.values()] };
}

function applyCardData_(data, options = {}) {
  const normalized = normalizeCardPage_(data);
  appState.allCards = options.append ? [...(appState.allCards || []), ...normalized.cards] : normalized.cards;
  appState.allTerritories = options.append ? [...(appState.allTerritories || []), ...normalized.territories] : normalized.territories;
  appState.allData = [...appState.allCards, ...appState.allTerritories];
  if (!options.append || Object.prototype.hasOwnProperty.call(data, "userTags")) {
    appState.userTags = Array.isArray(data.userTags) ? data.userTags : (appState.userTags || []);
  }
  if (!options.append || Object.prototype.hasOwnProperty.call(data, "cardUserTags")) {
    appState.cardUserTags = Array.isArray(data.cardUserTags) ? data.cardUserTags : (appState.cardUserTags || []);
  }
  if (!options.append || Object.prototype.hasOwnProperty.call(data, "productLinks")) {
    appState.productLinks = Array.isArray(data.productLinks) ? data.productLinks : (appState.productLinks || []);
    appState.affiliateLinks = Array.isArray(data.affiliateLinks) ? data.affiliateLinks : (appState.affiliateLinks || []);
    appState.packLinks = Array.isArray(data.packLinks) ? data.packLinks : (appState.packLinks || []);
  }
  window.applyUserTagsToData?.();
  appState.currentSearchResults = appState.allData;
  return normalized;
}

function updateCardLoadStatus_(loaded, total, message = "") {
  const status = document.getElementById("card-load-progress");
  if (!status) return;
  const percent = total > 0 ? Math.min(100, Math.floor(loaded * 100 / total)) : 0;
  status.hidden = false;
  status.textContent = message || `カードを読み込み中：${loaded} / ${total}件（${percent}%）`;
  status.setAttribute("aria-valuenow", String(percent));
}

function hasActiveCardSearch_() {
  const query = document.getElementById("search-box")?.value?.trim();
  if (query) return true;
  if (appState.currentCategory && appState.currentCategory !== "all") return true;
  const list = document.querySelectorAll("#search-modal-content input[type=checkbox]:checked, #search-modal-content input[type=radio]:checked");
  if (list.length) return true;
  const sort = document.getElementById("card-sort-select")?.value;
  return Boolean(sort && sort !== "source");
}

function renderIncomingCardPage_(newItems, isFirstPage) {
  const start = performance.now();
  const activeSearch = hasActiveCardSearch_();
  if (activeSearch && typeof window.searchCards === "function") {
    window.searchCards();
  } else {
    appState.currentSearchResults = [...(appState.currentSearchResults || []), ...newItems];
    displayCards(newItems, { append: !isFirstPage, resultTotal: appState.currentSearchResults.length });
  }
  window.animalDeckBuilderSearch?.();
  return performance.now() - start;
}

function updateCachedUserTagData(userTags, cardUserTags) {
  const cache = readCardDataCache_();
  if (!cache) return;
  if (Array.isArray(userTags)) cache.data.userTags = userTags;
  if (Array.isArray(cardUserTags)) cache.data.cardUserTags = cardUserTags;
  try {
    localStorage.setItem(CARD_DATA_CACHE_KEY, JSON.stringify({ ...cache, complete: true }));
  } catch (_) {}
}
window.updateCachedUserTagData = updateCachedUserTagData;

function showInitialCardDataLoadError_(result) {
  const list = document.getElementById("card-list");
  if (!list || readCardDataCache_()) return;
  list.querySelector(".card-load-error")?.remove();
  const wrapper = document.createElement("div");
  wrapper.className = "card-load-error";
  const message = document.createElement("p");
  message.setAttribute("role", "alert");
  message.textContent = `カードデータの取得に失敗しました（${String(result.error || "通信エラー")}）。`;
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = "続きから再読み込み";
  retry.addEventListener("click", () => { wrapper.remove(); loadCards(true); });
  wrapper.append(message, retry);
  list.append(wrapper);
}

function requestCardPage_(offset, limit) {
  return new Promise((resolve, reject) => {
    const callbackName = "loadCardDataPage_" + Date.now() + "_" + Math.random().toString(36).slice(2);
    const script = document.createElement("script");
    let done = false;
    const started = performance.now();
    const timer = setTimeout(() => finish(new Error("データ取得がタイムアウトしました。")), CARD_DATA_REQUEST_TIMEOUT_MS);
    function finish(error, data) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      script.onerror = null;
      script.remove();
      try { delete window[callbackName]; } catch (_) { window[callbackName] = undefined; }
      if (error) reject(error);
      else resolve({ data, networkMs: performance.now() - started });
    }
    window[callbackName] = data => finish(null, data);
    script.onerror = () => finish(new Error("GASとの通信に失敗しました。"));
    const separator = API_URL.includes("?") ? "&" : "?";
    const params = new URLSearchParams({ resource: "cards", offset: String(offset), limit: String(limit), prefix: callbackName, _: String(Date.now()) });
    script.src = API_URL + separator + params.toString();
    document.body.appendChild(script);
  });
}

function applyCompleteCardData_(data, metadata = {}) {
  applyCardData_(data);
  document.querySelector("#card-list .card-load-error")?.remove();
  const filterSetupStartedAt = performance.now();
  createFilterOptions();
  window.renderUserTagFilter?.();
  if (metadata.metrics) metadata.metrics.filterSetupMs = performance.now() - filterSetupStartedAt;
  // The first response is rendered as soon as it arrives. Final sorting/filtering
  // updates the list only when the user has selected non-default criteria.
  if (hasActiveCardSearch_()) window.searchCards?.();
  partialCardDataLoad = null;
  writeCardDataCache_(data);
  const total = Number(metadata.totalCount || appState.allData.length);
  updateCardLoadStatus_(total, total, `読み込み完了：${total}件（100%）`);
  if (metadata.metrics) console.info("カード読み込み計測", metadata.metrics);
}

async function loadCardPages_(forceRefresh, onComplete) {
  const request = { callbacks: typeof onComplete === "function" ? [onComplete] : [], cancelled: false, previousData: readCardDataCache_()?.data || null };
  activeCardDataRequest = request;
  try {
    if (!partialCardDataLoad || !forceRefresh) {
      partialCardDataLoad = { cards: [], territories: [], offset: 0, loaded: 0, total: null, auxiliary: {}, metrics: { pages: [], transformMs: 0, renderMs: 0 } };
      appState.allCards = [];
      appState.allTerritories = [];
      appState.allData = [];
      appState.currentSearchResults = [];
    }
    const state = partialCardDataLoad;
    let first = state.loaded === 0;
    while (!request.cancelled) {
      const requestOffset = state.offset;
      const { data, networkMs } = await requestCardPage_(requestOffset, CARD_DATA_PAGE_SIZE);
      if (!data || !Array.isArray(data.cards) || !Array.isArray(data.territories)) {
        throw new Error("GASから返されたカードデータの形式が正しくありません。");
      }
      const started = performance.now();
      const normalized = applyCardData_(data, { append: !first });
      state.cards.push(...normalized.cards);
      state.territories.push(...normalized.territories);
      state.loaded += normalized.cards.length + normalized.territories.length;
      state.total = Number.isFinite(Number(data.totalCount)) ? Number(data.totalCount) : null;
      Object.keys(data).forEach(key => {
        if (!["cards", "territories", "totalCount", "offset", "limit", "nextOffset", "complete", "timings"].includes(key)) state.auxiliary[key] = data[key];
      });
      const loadedItems = [...normalized.cards, ...normalized.territories];
      state.metrics.transformMs += performance.now() - started;
      const renderMs = renderIncomingCardPage_(loadedItems, first);
      state.metrics.renderMs += renderMs;
      state.metrics.pages.push({ offset: Number(data.offset ?? state.loaded - loadedItems.length), count: loadedItems.length, jsonpMs: networkMs, server: data.timings || null, renderMs });
      first = false;

      const total = state.total == null ? state.loaded : state.total;
      updateCardLoadStatus_(state.loaded, total);
      const hasPagingMetadata = Object.prototype.hasOwnProperty.call(data, "nextOffset") ||
        Object.prototype.hasOwnProperty.call(data, "totalCount") ||
        Object.prototype.hasOwnProperty.call(data, "offset");
      const nextOffset = Number.isFinite(Number(data.nextOffset)) ? Number(data.nextOffset) : null;
      const complete = data.complete === true || !hasPagingMetadata ||
        (nextOffset == null && loadedItems.length < CARD_DATA_PAGE_SIZE) ||
        (nextOffset == null && state.loaded >= total);
      if (complete) {
        const allData = { ...state.auxiliary, cards: state.cards, territories: state.territories };
        applyCompleteCardData_(allData, { totalCount: state.total, metrics: state.metrics });
        request.callbacks.forEach(callback => { try { callback({ success: true, cached: false, count: state.loaded }); } catch (_) {} });
        activeCardDataRequest = null;
        return;
      }
      if (nextOffset == null || nextOffset <= requestOffset) throw new Error("次ページ位置が不正です。読み込みを中断しました。");
      state.offset = nextOffset;
    }
  } catch (error) {
    activeCardDataRequest = null;
    const total = partialCardDataLoad?.total;
    const loaded = partialCardDataLoad?.loaded || 0;
    if (request.previousData) {
      partialCardDataLoad = null;
      applyCardData_(request.previousData);
      createFilterOptions();
      window.renderUserTagFilter?.();
      displayCards(appState.allData, { resultTotal: appState.allData.length });
      updateCardLoadStatus_(appState.allData.length, appState.allData.length, `更新に失敗しました。保存済みデータ${appState.allData.length}件を表示中です。`);
    }
    if (loaded) updateCardLoadStatus_(loaded, total || loaded, `途中まで取得：${loaded} / ${total || "?"}件。続きの取得に失敗しました。`);
    request.callbacks.forEach(callback => { try { callback({ success: false, error: String(error?.message || error), partial: loaded > 0 }); } catch (_) {} });
    if (loaded) showInitialCardDataLoadError_({ error: error?.message || error });
    else if (!readCardDataCache_()) showInitialCardDataLoadError_({ error: error?.message || error });
  }
}

function loadCards(forceRefresh = false, onComplete) {
  const cache = readCardDataCache_();
  const shouldRefreshForSchedule = !cache || cache.savedAt < latestScheduledCardSyncAt_();
  if (cache && !forceRefresh) {
    applyCardData_(cache.data);
    createFilterOptions();
    window.renderUserTagFilter?.();
    displayCards(appState.allData, { resultTotal: appState.allData.length });
    if (!shouldRefreshForSchedule) {
      updateCardLoadStatus_(appState.allData.length, appState.allData.length, `キャッシュを表示中：${appState.allData.length}件`);
      if (typeof onComplete === "function") onComplete({ success: true, cached: true });
      return;
    }
  }
  if (activeCardDataRequest) {
    if (typeof onComplete === "function") activeCardDataRequest.callbacks.push(onComplete);
    return;
  }
  updateCardLoadStatus_(partialCardDataLoad?.loaded || 0, partialCardDataLoad?.total || 0);
  if (!cache && !partialCardDataLoad) {
    const list = document.getElementById("card-list");
    if (list) list.textContent = "カードデータを取得しています……";
  }
  loadCardPages_(forceRefresh, onComplete);
}

window.loadCards = loadCards;
