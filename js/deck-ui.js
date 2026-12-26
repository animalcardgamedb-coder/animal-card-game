/* Screen and deck-building interactions. Card search remains handled by the existing scripts. */
(() => {
  const $ = id => document.getElementById(id);
  const DECK_DRAFT_STORAGE_KEY = "animalDeckBuilderSettingsDraft:v1";
  const GLOSSARY_STORAGE_KEY = "animalDeckGlossaryCache:v1";
  const GLOSSARY_CACHE_TTL_MS = 5 * 60 * 1000;
  const state = { screen: "search", tab: "mine", decks: [], deck: null, builderQuery: "", publicView: false, previewText: false, compact: false, addItem: null, pendingCard: null, cardLimit: 120, pile: "main", registeredTags: [], normalFilterState: null, builderFilterState: null, dragItemId: null, dragPile: null, dragSearchItem: null, dragKind: null, deckSort: "source", ignoreRemoveUntil: 0, glossary: [], glossaryLoadedAt: 0, glossaryLoadPromise: null, editingGlossaryId: null, drawMain: [], drawTerritory: [] };
  const app = () => window.animalDeckApp;
  let deckListRequestId = 0;
  let deckOpenRequestId = 0;
  const ICON_COLUMNS_STORAGE_KEY = "animalCardGame.iconColumns";
  const clampIconColumns = value => Math.max(1, Math.min(12, Math.trunc(Number(value) || 5)));
  const readSavedIconColumns = () => {
    try {
      return clampIconColumns(window.localStorage.getItem(ICON_COLUMNS_STORAGE_KEY) || window.appState?.currentIconColumns || 5);
    } catch (_) {
      return clampIconColumns(window.appState?.currentIconColumns || 5);
    }
  };
  if (window.appState) window.appState.currentIconColumns = readSavedIconColumns();
  const escapeHTML = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const allCards = () => [...(window.appState?.allCards || []), ...(window.appState?.allTerritories || [])];
  const byItemId = id => {
    const raw = String(id);
    if (raw.startsWith("card:") || raw.startsWith("territory:")) {
      const [kind, value] = [raw.slice(0, raw.indexOf(":")), raw.slice(raw.indexOf(":") + 1)];
      return allCards().find(item => String(kind === "territory" ? item.territory_id : item.card_id) === value);
    }
    return allCards().find(item => String(item.card_id || item.territory_id) === raw);
  };
  const cardName = card => card.card_name || card.territory_name || card.name || "カード";
  const deckCards = deck => Array.isArray(deck?.cards) ? deck.cards : [];
  const territoryCards = deck => Array.isArray(deck?.territoryCards) ? deck.territoryCards : [];
  const reserveCards = deck => Array.isArray(deck?.reserveCards) ? deck.reserveCards : [];
  function applySharedIconColumns(value, persist = false) {
    const columns = clampIconColumns(value);
    if (window.appState) window.appState.currentIconColumns = columns;
    if (persist) {
      try { window.localStorage.setItem(ICON_COLUMNS_STORAGE_KEY, String(columns)); }
      catch (_) { /* Continue using the setting for this page if storage is unavailable. */ }
    }
    const searchInput = $("icon-column-input");
    const settingsInput = $("settings-icon-columns");
    if (searchInput) searchInput.value = String(columns);
    if (settingsInput) settingsInput.value = String(columns);
    if (typeof window.applyIconGrid === "function") window.applyIconGrid();
    ["builder-card-list", "preview-main-card-list", "preview-territory-card-list", "preview-reserve-card-list"].forEach(id => {
      const grid = $(id);
      if (grid) grid.style.gridTemplateColumns = "repeat(" + columns + ", minmax(0, 1fr))";
    });
    return columns;
  }
  const pileCards = (deck, pile = state.pile) => pile === "territory" ? territoryCards(deck) : pile === "reserve" ? reserveCards(deck) : deckCards(deck);
  const allPileCards = deck => [...deckCards(deck), ...territoryCards(deck)];
  const count = deck => Number.isFinite(Number(deck?.totalCardCount)) ? Number(deck.totalCardCount) : allPileCards(deck).reduce((sum, card) => sum + Number(card.quantity || 1), 0);
  function territoryLimitStatus(deck) {
    const cards = territoryCards(deck);
    const total = cards.reduce((sum, card) => sum + Math.max(1, Number(card.quantity) || 1), 0);
    const countsByName = new Map();
    cards.forEach(card => {
      const item = byItemId(card.itemId);
      const name = String(item?.territory_name || card.name || "").trim();
      const species = String(item?.species ?? card.species ?? "");
      const isBasic = species.split(/[,、|｜]/).map(value => value.trim()).includes("基礎");
      if (!name || isBasic) return;
      const key = name.toLocaleLowerCase("ja-JP");
      const entry = countsByName.get(key) || { name, quantity: 0 };
      entry.quantity += Math.max(1, Number(card.quantity) || 1);
      countsByName.set(key, entry);
    });
    return { total, countsByName };
  }
  function canAddCurrentTerritoryItem(item) {
    return state.pile !== "territory" || (app()?.canAddTerritoryCard ? app().canAddTerritoryCard(item) : true);
  }
  function territoryAddLimitMessage(item) {
    if (state.pile !== "territory") return "";
    const limits = territoryLimitStatus(state.deck);
    const name = String(item?.territory_name || item?.name || "").trim();
    const species = String(item?.species || "");
    const isBasic = species.split(/[,、|｜]/).map(value => value.trim()).includes("基礎");
    if (!isBasic && (limits.countsByName.get(name.toLocaleLowerCase("ja-JP"))?.quantity || 0) >= 4) {
      return "種属が「基礎」以外の同名領土カードは最大4枚です";
    }
    return "";
  }
  function captureSearchFilters() {
    const root = $("search-modal-content");
    if (!root) return [];
    return Array.from(root.querySelectorAll("input, select")).map(element => ({
      type: element.type,
      value: element.value,
      checked: element.type === "checkbox" ? element.checked : undefined
    }));
  }

  function applySearchFilters(snapshot) {
    if (!Array.isArray(snapshot)) return;
    const root = $("search-modal-content");
    if (!root) return;
    const controls = Array.from(root.querySelectorAll("input, select"));
    snapshot.forEach((saved, index) => {
      const element = controls[index];
      if (!element) return;
      if (saved.type === "checkbox") element.checked = Boolean(saved.checked);
      else element.value = saved.value;
    });
  }

  function clearSearchFilters() {
    const root = $("search-modal-content");
    if (!root) return;
    root.querySelectorAll("input, select").forEach(element => {
      if (element.type === "checkbox" || element.type === "radio") {
        element.checked = false;
      } else {
        element.value = "";
      }
    });
  }

  function setBuilderPile(pile) {
    state.pile = ["territory", "reserve"].includes(pile) ? pile : "main";
    const territory = state.pile === "territory";
    const reserve = state.pile === "reserve";
    $("main-pile-tab").classList.toggle("active", state.pile === "main");
    $("territory-pile-tab").classList.toggle("active", territory);
    $("reserve-pile-tab").classList.toggle("active", reserve);
    $("main-pile-tab").setAttribute("aria-selected", String(state.pile === "main"));
    $("territory-pile-tab").setAttribute("aria-selected", String(territory));
    $("reserve-pile-tab").setAttribute("aria-selected", String(reserve));
    renderBuilder();
    saveScreenState();
  }

  const SCREEN_STATE_KEY = "animalCardGame.screenState";
  const route = () => new URLSearchParams(window.location.search);
  function syncRoute(screen = state.screen) {
    const params = new URLSearchParams();
    if (screen === "search") params.set("page", "search");
    else if (screen === "decks") params.set("page", "decks");
    else if (screen === "glossary") params.set("page", "glossary");
    if (state.deck?.id && (screen === "preview" || screen === "builder")) params.set("deck", state.deck.id);
    const query = params.toString();
    const nextSearch = query ? "?" + query : "";
    if (window.location.search !== nextSearch) history.replaceState({ screen, deckId: state.deck?.id || "" }, "", window.location.pathname + nextSearch);
  }
  function saveScreenState() {
    try {
      window.sessionStorage.setItem(SCREEN_STATE_KEY, JSON.stringify({
        screen: state.screen,
        deckId: state.deck?.id || "",
        publicView: Boolean(state.publicView),
        tab: state.tab,
        pile: state.pile
      }));
    } catch (_) { /* Screen restoration is best-effort. */ }
  }
  function readScreenState() {
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(SCREEN_STATE_KEY) || "null");
      if (!saved || !["search", "decks", "builder", "preview"].includes(saved.screen)) return null;
      return saved;
    } catch (_) { return null; }
  }
  let pendingScreenRestore = readScreenState();
  let screenRestoreAttempted = false;

  async function restoreScreenState() {
    const saved = pendingScreenRestore;
    if (!saved || screenRestoreAttempted) return;
    if (saved.screen === "search" || saved.screen === "decks") {
      screenRestoreAttempted = true;
      setScreen(saved.screen, false);
      return;
    }
    if (!app()?.isSignedIn()) return;
    screenRestoreAttempted = true;
    try {
      if (saved.publicView) {
        const deck = await app().getPublicById(saved.deckId);
        if (!deck) throw new Error("保存していた公開デッキが見つかりません。");
        state.deck = app().viewPublic(deck);
        state.publicView = true;
      } else {
        if (!saved.deckId) throw new Error("保存していたデッキが見つかりません。");
        state.deck = await app().select(saved.deckId);
        state.publicView = false;
      }
      state.tab = saved.tab === "public" ? "public" : "mine";
      setScreen(saved.screen, false);
      setBuilderPile(saved.pile);
    } catch (_) {
      state.deck = null;
      state.publicView = false;
      setScreen("decks", false);
      setStatus("前回開いていたデッキを復元できなかったため、デッキ選択画面を表示しています。");
    }
  }

  function setScreen(name, persist = true) {
    const previousScreen = state.screen;
    if (previousScreen !== "builder" && name === "builder") {
      state.normalFilterState = captureSearchFilters();
      if (state.builderFilterState) {
        applySearchFilters(state.builderFilterState);
      } else {
        clearSearchFilters();
        state.builderFilterState = captureSearchFilters();
      }
    } else if (previousScreen === "builder" && name !== "builder") {
      state.builderFilterState = captureSearchFilters();
      if (state.normalFilterState) applySearchFilters(state.normalFilterState);
    }
    state.screen = name;
    if (persist) saveScreenState();
    if (persist) syncRoute(name);
    window.animalDeckBuilderSearchActive = name === "builder";
    ["card-modal", "search-modal"].forEach(id => { if ($(id)) $(id).style.display = "none"; });
    $("card-search").hidden = name !== "search";
    $("deck-library-screen").hidden = name !== "decks";
    $("deck-builder-screen").hidden = name !== "builder";
    $("deck-preview-screen").hidden = name !== "preview";
    $("deck-draw-screen").hidden = name !== "draw";
    $("deck-analysis-screen").hidden = name !== "analysis";
    $("glossary-screen").hidden = name !== "glossary";
    document.querySelectorAll("[data-screen]").forEach(button => button.classList.toggle("active", button.dataset.screen === (name === "search" ? "search" : "decks")));
    $("search-mode-button").classList.toggle("active", name === "search");
    $("deck-mode-button").classList.toggle("active", name !== "search");
    window.scrollTo({ top: 0, behavior: "smooth" });
    if (name === "decks") refreshDecks();
    if (name === "builder") { renderBuilder(); }
    if (name === "preview") renderPreview();
    if (name === "draw") { resetDraw(); renderDraw(); }
    if (name === "analysis") renderAnalysis();
    if (name === "glossary") void renderGlossary();
  }
  function setStatus(message) { $("deck-library-status").textContent = message || ""; }
  async function refreshDecks() {
    const requestId = ++deckListRequestId;
    deckOpenRequestId++;
    const requestedTab = state.tab;
    const list = $("deck-library-list");
    list.replaceChildren();
    if (requestedTab === "mine" && !app()?.isSignedIn()) {
      if (requestId !== deckListRequestId || state.screen !== "decks" || state.tab !== requestedTab) return;
      setStatus("デッキを使うには、右上のメニューからログインしてください。");
      state.decks = [];
      renderDeckTiles([]);
      return;
    }
    setStatus("デッキを読み込んでいます…");
    try {
      const decks = requestedTab === "mine" ? await app().listOwned(true) : await app().listPublic(true);
      if (requestId !== deckListRequestId || state.screen !== "decks" || state.tab !== requestedTab) return;
      state.decks = decks;
      renderDeckTiles(state.decks);
      const more = requestedTab === "mine" ? app().hasMoreOwned() : app().hasMorePublic();
      setStatus(state.decks.length ? `${state.decks.length}件を表示中${more ? "（さらに読み込めます）" : ""}` : (requestedTab === "mine" ? "デッキはまだありません。「新しいデッキ」から作成できます。" : "公開デッキはまだありません。"));
    } catch (error) {
      if (requestId !== deckListRequestId || state.screen !== "decks" || state.tab !== requestedTab) return;
      setStatus(error.message || "デッキを読み込めませんでした。ログイン状態や通信を確認してください。");
    }
  }
  function readPublicDeckTagFilters() {
    return Array.from($("deck-tag-filter-options")?.querySelectorAll("button.is-selected") || []).map(button => button.dataset.tag);
  }
  function renderPublicDeckTagFilters() {
    const container = $("deck-tag-filter-options");
    if (!container) return;
    container.replaceChildren();
    if (!state.registeredTags.length) { container.textContent = "共通デッキタグはまだ登録されていません。"; return; }
    state.registeredTags.forEach(tag => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "deck-tag-filter-chip";
      button.dataset.tag = tag;
      button.textContent = tag;
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("click", () => {
        const selected = button.classList.toggle("is-selected");
        button.setAttribute("aria-pressed", String(selected));
        renderDeckTiles(state.decks);
      });
      container.append(button);
    });
  }
  async function refreshPublicDeckTagFilters() {
    try { state.registeredTags = app()?.listDeckTags ? await app().listDeckTags() : []; }
    catch (_) { state.registeredTags = []; }
    renderPublicDeckTagFilters();
  }

  function renderDeckTiles(decks) {
    const list = $("deck-library-list"); list.replaceChildren();
    const queryText = $("deck-search").value.trim().toLowerCase();
    const sort = $("deck-sort-select").value;
    const selectedTags = readPublicDeckTagFilters();
    let filtered = decks.filter(deck => {
      const matchesText = !queryText || `${deck.name} ${(deck.tags || []).join(" ")}`.toLowerCase().includes(queryText);
      const deckTags = Array.isArray(deck.tags) ? deck.tags : [];
      const matchesTags = selectedTags.every(tag => deckTags.some(deckTag => String(deckTag).toLocaleLowerCase("ja-JP") === tag.toLocaleLowerCase("ja-JP")));
      return matchesText && matchesTags;
    });
    if (sort === "name") filtered.sort((a,b) => String(a.name).localeCompare(String(b.name), "ja"));
    if (sort === "count") filtered.sort((a,b) => count(b)-count(a));
    if (state.compact) list.classList.add("compact"); else list.classList.remove("compact");
    if (!filtered.length) { list.innerHTML = `<div class="empty-state">${queryText || selectedTags.length ? "条件に合うデッキはありません。" : (state.tab === "mine" ? "ここに作成したデッキが表示されます。" : "公開されているデッキがここに表示されます。")}</div>`; }
    filtered.forEach(deck => {
      const tile = document.createElement("button"); tile.type = "button"; tile.className = "deck-tile";
      const first = (deck.coverItemId ? byItemId(deck.coverItemId)?.image_url : null) || allPileCards(deck).map(card => byItemId(card.itemId)?.image_url).find(Boolean);
      const typeCount = Number.isFinite(Number(deck.cardTypeCount)) ? Number(deck.cardTypeCount) : allPileCards(deck).length;
      tile.innerHTML = `<div class="deck-cover" ${first ? `style="background:linear-gradient(#0003,#0007),url('${escapeHTML(first)}') center/cover"` : ""}>${first ? "" : "DECK"}</div><div class="deck-tile-top"><h2>${escapeHTML(deck.name || "名前のないデッキ")}</h2><span class="visibility-badge ${deck.isPublic ? "public" : ""}">${deck.isPublic ? "公開" : "非公開"}</span></div><p>${count(deck)}枚 · ${typeCount}種類${deck.tags?.length ? ` · ${deck.tags.map(escapeHTML).join(" / ")}` : ""}</p>`;
      tile.addEventListener("click", () => openDeck(deck)); list.append(tile);
    });
    const hasMore = state.tab === "mine" ? app()?.hasMoreOwned?.() : app()?.hasMorePublic?.();
    if (hasMore) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "outline-button deck-load-more";
      more.style.gridColumn = "1 / -1";
      more.style.justifySelf = "center";
      more.textContent = "さらに50件読み込む";
      more.addEventListener("click", async () => {
        more.disabled = true;
        more.textContent = "読み込み中…";
        try {
          state.decks = state.tab === "mine" ? await app().loadMoreOwned() : await app().loadMorePublic();
          renderDeckTiles(state.decks);
          setStatus(`${state.decks.length}件を表示中${(state.tab === "mine" ? app().hasMoreOwned() : app().hasMorePublic()) ? "（さらに読み込めます）" : ""}`);
        } catch (error) {
          more.disabled = false;
          more.textContent = "再試行";
          setStatus(error.message || "追加読み込みに失敗しました。");
        }
      });
      list.append(more);
    }
  }
  async function openDeck(deck) {
    const requestedTab = state.tab;
    const requestId = ++deckOpenRequestId;
    try {
      const selectedDeck = requestedTab === "mine"
        ? await app().select(deck.id)
        : app().viewPublic(await app().getPublicById(deck.id));
      if (requestId !== deckOpenRequestId || state.screen !== "decks" || state.tab !== requestedTab) return;
      state.deck = selectedDeck;
      state.publicView = requestedTab !== "mine";
      setScreen(state.publicView ? "preview" : "builder");
    } catch (error) {
      if (requestId !== deckOpenRequestId || state.screen !== "decks" || state.tab !== requestedTab) return;
      setStatus(error.message || "デッキを開けませんでした。");
    }
  }
  function readDeckSettingsDraft(deckId) {
    if (!deckId) return null;
    try {
      const all = JSON.parse(localStorage.getItem(DECK_DRAFT_STORAGE_KEY) || "{}");
      const draft = all[String(deckId)];
      if (!draft || typeof draft !== "object") return null;
      return {
        description: typeof draft.description === "string" ? draft.description : "",
        tags: Array.isArray(draft.tags) ? [...draft.tags] : null
      };
    } catch (_) { return null; }
  }
  function writeDeckSettingsDraft(deckId, description, tags) {
    if (!deckId) return;
    try {
      const all = JSON.parse(localStorage.getItem(DECK_DRAFT_STORAGE_KEY) || "{}");
      all[String(deckId)] = {
        description: String(description || "").slice(0, 2000),
        tags: Array.isArray(tags) ? [...tags].slice(0, 12) : []
      };
      localStorage.setItem(DECK_DRAFT_STORAGE_KEY, JSON.stringify(all));
    } catch (_) {}
  }
  function clearDeckSettingsDraft(deckId) {
    if (!deckId) return;
    try {
      const all = JSON.parse(localStorage.getItem(DECK_DRAFT_STORAGE_KEY) || "{}");
      delete all[String(deckId)];
      localStorage.setItem(DECK_DRAFT_STORAGE_KEY, JSON.stringify(all));
    } catch (_) {}
  }
  function getBuilderSettings(deck) {
    const draft = state.publicView ? null : readDeckSettingsDraft(deck?.id || app()?.current()?.id);
    return {
      description: draft?.description ?? String(deck?.description || ""),
      tags: draft?.tags ?? (Array.isArray(deck?.tags) ? deck.tags : [])
    };
  }
  function renderBuilder() {
    const deck=state.deck||app()?.current(); if(!deck){setScreen("decks");return;} state.deck=deck;
    const settings=getBuilderSettings(deck); $("builder-deck-name").value=deck.name||""; $("builder-deck-description").value=settings.description; $("builder-description-count").textContent=String(settings.description.length);
    $("deck-total-count").textContent=count(deck); $("deck-visibility-badge").textContent=deck.isPublic?"公開":"非公開"; $("deck-visibility-badge").classList.toggle("public",!!deck.isPublic);
    $("builder-visibility-button").hidden=state.publicView; $("builder-save-settings-button").hidden=state.publicView; $("delete-current-deck").hidden=state.publicView; $("save-deck-button").hidden=state.publicView; $("builder-deck-name").disabled=state.publicView;
    renderTagOptions("builder-deck-tag-options",settings.tags,state.publicView); renderDeckTagSummary(settings.tags); $("builder-edit-tags-button").hidden=state.publicView; if(state.publicView)$("builder-deck-tag-editor").hidden=true;
    $("public-deck-readonly-note").hidden=!state.publicView; $("builder-tools").hidden=state.publicView; $("builder-card-list").hidden=state.publicView; $("builder-load-more").hidden=true;
    const typeCounts={}; allPileCards(deck).forEach(card=>{const item=byItemId(card.itemId),type=item?.card_type||item?.territory_type||"その他";typeCounts[type]=(typeCounts[type]||0)+Number(card.quantity||1);});
    $("deck-type-stats").innerHTML=Object.entries(typeCounts).map(([type,n])=>`<span class="stat-chip">${escapeHTML(type)}<strong>${n}</strong></span>`).join("");
    $("builder-main-reserve-zones").hidden=true;
    $("main-selected-cards-strip").hidden=true;
    $("reserve-selected-cards-strip").hidden=true;
    $("selected-cards-strip").hidden=false;
    const selectedCards = pileCards(deck, state.pile);
    renderPileStrip($("selected-cards-strip"), selectedCards, state.pile);
    const deckOrderButtons = $("deck-order-buttons");
    if (deckOrderButtons) deckOrderButtons.querySelectorAll("button").forEach(button => {
      button.textContent = button.dataset.sortField === state.lastSortField ? button.dataset.sortLabel || button.textContent : button.dataset.sortField === "id" ? "ID順" : button.dataset.sortField === "name" ? "名前順" : button.dataset.sortField === "type" ? "タイプ順" : button.dataset.sortField === "species" ? "種属順" : button.dataset.sortField === "cost" ? "コスト順" : button.dataset.sortField === "atk" ? "ATK順" : "DEF順";
    });
    const selectedCount = selectedCards.reduce((a,c)=>a+Number(c.quantity||1),0);
    $("selected-pile-count").textContent=(state.pile==="territory"?"領土デッキ：":state.pile==="reserve"?"予備デッキ：":"基礎デッキ：")+selectedCount+"枚";
    if(!state.publicView)renderBuilderCards();
  }
  function renderPileStrip(strip,cards,pile){
    strip.replaceChildren(); attachPileDropZone(strip,pile);
    if(!cards.length){strip.innerHTML='<div class="empty-state">このデッキにはまだカードがありません。</div>';return;}
    cards.forEach(card=>{
      const item=byItemId(card.itemId),mini=document.createElement("div"); mini.className="selected-card-mini"; mini.draggable=!state.publicView; mini.dataset.itemId=String(card.itemId); mini.dataset.pile=pile;
      mini.addEventListener("dragstart",e=>{state.dragItemId=String(card.itemId);state.dragPile=pile;state.dragSearchItem=null;state.dragKind="deck";mini.classList.add("is-dragging");e.dataTransfer?.setData("text/plain",String(card.itemId));if(e.dataTransfer)e.dataTransfer.effectAllowed="move";});
      mini.addEventListener("dragover",e=>{if(state.publicView||state.dragKind!=="deck"||state.dragItemId==null||String(state.dragItemId)===String(card.itemId))return;e.preventDefault();e.stopPropagation();mini.classList.add("is-drag-over");});
      mini.addEventListener("dragleave",()=>mini.classList.remove("is-drag-over"));
      mini.addEventListener("drop",e=>{if(state.publicView)return;e.preventDefault();e.stopPropagation();mini.classList.remove("is-drag-over");const id=state.dragItemId??e.dataTransfer?.getData("text/plain"),src=state.dragPile||pile;if(id==null||String(id)===String(card.itemId))return;state.ignoreRemoveUntil=Date.now()+500;src===pile?void moveCardTo(id,card.itemId,pile):void moveCardBetweenPiles(id,src,pile,card.itemId);});
      mini.addEventListener("dragend",()=>{state.dragItemId=null;state.dragPile=null;state.dragSearchItem=null;state.dragKind=null;document.querySelectorAll(".is-dragging,.is-drag-over,.is-drag-target").forEach(el=>el.classList.remove("is-dragging","is-drag-over","is-drag-target"));});
      const image=document.createElement("button");image.type="button";image.className="selected-card-mini-image";image.innerHTML=item?.image_url?'<img src="'+escapeHTML(item.image_url)+'" alt="'+escapeHTML(card.name)+'">':'<span class="mini-empty">'+escapeHTML(card.name)+'</span>';image.addEventListener("click",e=>{e.preventDefault();e.stopPropagation();if(Date.now()<state.ignoreRemoveUntil||!item)return;state.pendingCard=item;if(typeof window.showCardDetail==="function")window.showCardDetail(item,{deckBuilder:!state.publicView});});
      const q=document.createElement("span");q.className="selected-card-quantity";q.textContent="×"+Number(card.quantity||1);mini.append(image,q);
      if(!state.publicView){const actions=document.createElement("div");actions.className="selected-card-mini-actions";const minus=document.createElement("button");minus.type="button";minus.className="selected-card-quantity-button";minus.textContent="−";minus.onclick=e=>{e.preventDefault();e.stopPropagation();void changeQty(card.itemId,-1,pile);};const plus=document.createElement("button");plus.type="button";plus.className="selected-card-quantity-button selected-card-quantity-add";plus.textContent="＋";plus.onclick=e=>{e.preventDefault();e.stopPropagation();void addCard(item,pile);};actions.append(minus,plus);mini.append(actions);}
      strip.append(mini);
    });
  }
  function attachPileDropZone(strip,pile){
    if(strip.dataset.dropReady==="true")return; strip.dataset.dropReady="true";
    const canAcceptSearchItem = item => {
      if (!item) return false;
      const isTerritory = Boolean(item.territory_id);
      return isTerritory ? ["territory", "reserve"].includes(pile) : ["main", "reserve"].includes(pile);
    };
    const canAcceptDeckItem = () => {
      if (state.dragItemId == null) return false;
      const src = state.dragPile || state.pile;
      return src === pile || (["main", "reserve"].includes(src) && ["main", "reserve"].includes(pile));
    };
    const updateHighlight = e => {
      if (state.publicView) return;
      let valid = false;
      if (state.dragKind === "search") valid = canAcceptSearchItem(state.dragSearchItem);
      else if (state.dragKind === "deck") valid = canAcceptDeckItem();
      if (!valid) return;
      e.preventDefault();
      strip.classList.add("is-drag-target");
    };
    strip.addEventListener("dragenter", updateHighlight);
    strip.addEventListener("dragover", updateHighlight);
    strip.addEventListener("dragleave",e=>{if(!strip.contains(e.relatedTarget))strip.classList.remove("is-drag-target");});
    strip.addEventListener("drop",e=>{
      if (state.publicView) return;
      // A card's own drop handler must win. Otherwise this parent handler
      // receives the same event and sends the card to the end of the pile.
      if (e.target?.closest?.(".selected-card-mini")) return;
      if (state.dragKind === "search" && canAcceptSearchItem(state.dragSearchItem)) {
        e.preventDefault();
        strip.classList.remove("is-drag-target");
        state.ignoreRemoveUntil=Date.now()+500;
        void addCardToPile(state.dragSearchItem,pile);
        return;
      }
      if (state.dragKind === "deck" && canAcceptDeckItem()) {
        e.preventDefault();
        strip.classList.remove("is-drag-target");
        const id=state.dragItemId??e.dataTransfer?.getData("text/plain"),src=state.dragPile||pile;
        if(id==null)return;
        state.ignoreRemoveUntil=Date.now()+500;
        src===pile?void moveCardTo(id,null,pile):void moveCardBetweenPiles(id,src,pile,null);
      }
    });
  }
  function renderBuilderCards(){
    applySharedIconColumns(window.appState?.currentIconColumns,false); if(state.publicView){$("builder-card-list").replaceChildren();$("builder-load-more").hidden=true;return;}
    const source=state.pile==="territory"?(window.appState?.allTerritories||[]):state.pile==="reserve"?[...(window.appState?.allCards||[]),...(window.appState?.allTerritories||[])]: (window.appState?.allCards||[]);
    const result=window.searchCards?(window.searchCards({data:source,keywordInputId:"builder-search",sortSelectId:"builder-sort-select",builderInternal:true})||[]):source;
    const list=$("builder-card-list");list.classList.toggle("compact",state.compact);list.replaceChildren();if(!result.length){$("builder-load-more").hidden=true;list.innerHTML='<div class="empty-state">該当するカードがありません。</div>';return;}
    const visible=result.slice(0,state.cardLimit),active=pileCards(state.deck),key=c=>{const raw=String(c.itemId||"");return raw.startsWith("card:")||raw.startsWith("territory:")?raw:(state.pile==="territory"?"territory:":"card:")+raw;},selected=new Map(active.map(c=>[key(c),c]));
    visible.forEach(item=>{const territory=(window.appState?.allTerritories||[]).includes(item)||Boolean(item.territory_id),id=territory?"territory:"+item.territory_id:"card:"+item.card_id,name=cardName(item),sc=selected.get(id),qty=Number(sc?.quantity||0),tile=document.createElement("div");tile.className="builder-card";
      const detail=document.createElement("button");detail.type="button";detail.className="builder-card-detail";detail.title=name+"の詳細を表示";detail.innerHTML=item.image_url?'<img loading="lazy" src="'+escapeHTML(item.image_url)+'" alt="">':'<div class="no-card-image">'+escapeHTML(name)+'</div>';detail.innerHTML+='<div class="builder-card-name">'+escapeHTML(name)+'</div>';detail.onclick=()=>{state.pendingCard=item;if(typeof window.showCardDetail==="function")window.showCardDetail(item,{deckBuilder:!state.publicView});};detail.draggable=!state.publicView;detail.addEventListener("dragstart",e=>{if(state.publicView)return;state.dragKind="search";state.dragSearchItem=item;state.dragItemId=null;state.dragPile=null;e.dataTransfer?.setData("text/plain",String(item.card_id||item.territory_id||""));if(e.dataTransfer)e.dataTransfer.effectAllowed="copy";tile.classList.add("is-dragging");});detail.addEventListener("dragend",()=>{state.dragSearchItem=null;state.dragKind=null;tile.classList.remove("is-dragging");document.querySelectorAll(".is-drag-target").forEach(el=>el.classList.remove("is-drag-target"));});tile.append(detail);
      if(qty>0){const mark=document.createElement("span");mark.className="quantity-mark";mark.textContent="×"+qty;tile.append(mark);}
      const actions=document.createElement("div");actions.className="builder-card-actions";const remove=document.createElement("button");remove.type="button";remove.className="builder-card-remove";remove.textContent="−";remove.disabled=!sc||state.publicView;remove.onclick=e=>{e.preventDefault();e.stopPropagation();if(sc)void changeQty(sc.itemId,-1,state.pile);};
      const add=document.createElement("button");add.type="button";add.className="builder-card-add";add.textContent="＋";add.title=name+"をデッキに1枚追加";add.disabled=state.publicView||!canAddCurrentTerritoryItem(item);attachAddChoice(add,item);actions.append(remove,add);tile.append(actions);list.append(tile);
    });
    $("builder-load-more").hidden=result.length<=state.cardLimit;$("builder-load-more").textContent="さらに表示（残り "+Math.max(0,result.length-state.cardLimit)+" 件）";
  }
  window.animalDeckBuilderSearch = () => {
    if (state.screen === "builder") renderBuilderCards();
  };

  function attachAddChoice(addButton,item){
    let timer=null,longPressed=false;
    const cancel=()=>{if(timer)clearTimeout(timer);timer=null;};
    const open=event=>{if(!item||state.publicView)return;event?.preventDefault?.();event?.stopPropagation?.();longPressed=true;const menu=document.createElement("div");menu.className="builder-add-choice-popover";menu.setAttribute("role","menu");
      const close=()=>{menu.remove();document.removeEventListener("pointerdown",outside,true);};const choices=item.territory_id?[["領土デッキに追加","territory"],["予備デッキに追加","reserve"]]:[["基礎デッキに追加","main"],["予備デッキに追加","reserve"]];choices.forEach(([label,pile])=>{const b=document.createElement("button");b.type="button";b.textContent=label;b.onclick=e=>{e.preventDefault();e.stopPropagation();close();void addCardToPile(item,pile);};menu.append(b);});
      document.body.append(menu);const r=addButton.getBoundingClientRect(),w=Math.min(220,window.innerWidth-20);menu.style.width=w+"px";menu.style.left=Math.max(10,Math.min(window.innerWidth-w-10,r.left+r.width/2-w/2))+"px";menu.style.top=Math.min(window.innerHeight-menu.offsetHeight-10,r.bottom+6)+"px";const outside=e=>{if(!menu.contains(e.target)&&e.target!==addButton)close();};setTimeout(()=>document.addEventListener("pointerdown",outside,true),0);
    };
    addButton.addEventListener("pointerdown",e=>{if(e.pointerType==="mouse"&&e.button!==0)return;longPressed=false;cancel();timer=setTimeout(()=>open(e),550);});addButton.addEventListener("pointerup",cancel);addButton.addEventListener("pointercancel",cancel);addButton.addEventListener("pointerleave",e=>{if(e.pointerType==="mouse")cancel();});
    addButton.addEventListener("click",e=>{e.preventDefault();e.stopPropagation();if(longPressed){longPressed=false;return;}void addCard(item);});
  }
  async function addCardToPile(item, pile) {
    if (state.publicView || !item || !["main", "territory", "reserve"].includes(pile)) return;
    try {
      const isTerritory = Boolean(item.territory_id);
      if ((pile === "territory" && !isTerritory) || (pile === "main" && isTerritory)) return;
      if (pile === "reserve") {
        const total = reserveCards(state.deck).reduce((sum, card) => sum + Math.max(1, Number(card.quantity) || 1), 0);
        const id = (isTerritory ? "territory:" : "card:") + String(item.territory_id || item.card_id);
        const existing = reserveCards(state.deck).find(card => String(card.itemId) === id);
        if (total + (existing ? 0 : 1) > 15) {
          alert("予備デッキは合計15枚までです。");
          return;
        }
      }
      if (pile === "territory") {
        const limits = territoryLimitStatus(state.deck);
        const name = String(item?.territory_name || item?.name || "").trim();
        const species = String(item?.species || "");
        const isBasic = species.split(/[,、|｜]/).map(value => value.trim()).includes("基礎");
        if (!isBasic && (limits.countsByName.get(name.toLocaleLowerCase("ja-JP"))?.quantity || 0) >= 4) {
          alert("種属が「基礎」以外の同名領土カードは最大4枚です");
          return;
        }
      }
      state.deck = await app().addCard(item, pile);
      state.pendingCard = null;
      if (typeof window.closeCardDetail === "function") window.closeCardDetail();
      renderBuilder();
    } catch (error) {
      alert(error.message || "カードを追加できませんでした。");
    }
  }

  async function addCard(item) {
    if (state.publicView || !item) return;
    try {
      state.deck = await app().addCard(item, state.pile);
      state.pendingCard = null;
      if (typeof window.closeCardDetail === "function") window.closeCardDetail();
      renderBuilder();
    } catch (error) {
      alert(error.message || "カードを追加できませんでした。");
    }
  }
  async function changeQty(id, delta) {
    try { state.deck = await app().changeQuantity(id, delta, state.pile); renderBuilder(); }
    catch (error) { alert(error.message || "枚数を変更できませんでした。"); }
  }

  async function moveCard(itemId, direction) {
    if (state.publicView) return;
    try {
      const pile = state.pile;
      const field = pile === "territory" ? "territoryCards" : pile === "reserve" ? "reserveCards" : "cards";
      const cards = [...(state.deck?.[field] || [])];
      const fromIndex = cards.findIndex(card => String(card.itemId) === String(itemId));
      const toIndex = fromIndex + Number(direction || 0);
      if (fromIndex < 0 || toIndex < 0 || toIndex >= cards.length) return;

      [cards[fromIndex], cards[toIndex]] = [cards[toIndex], cards[fromIndex]];
      state.deck = await app().saveCards(cards, pile);
      renderBuilder();
    } catch (error) {
      alert(error.message || "カードの順番を変更できませんでした。");
    }
  }
  async function moveCardTo(itemId,targetItemId,pile=state.pile){
    if(state.publicView)return;try{const field=pile==="territory"?"territoryCards":pile==="reserve"?"reserveCards":"cards",cards=[...(state.deck?.[field]||[])],from=cards.findIndex(c=>String(c.itemId)===String(itemId));if(from<0)return;const ti=targetItemId==null?cards.length:cards.findIndex(c=>String(c.itemId)===String(targetItemId));if(targetItemId!=null&&ti<0)return;const [moving]=cards.splice(from,1);cards.splice(targetItemId==null?cards.length:(from<ti?ti-1:ti),0,moving);state.deck=await app().saveCards(cards,pile);renderBuilder();}catch(e){alert(e.message||"カードの順番を変更できませんでした。")}finally{state.dragItemId=null;state.dragPile=null;state.dragSearchItem=null;state.dragKind=null;}
  }
  async function moveCardBetweenPiles(itemId,sourcePile,targetPile,targetItemId=null){
    if(state.publicView||sourcePile===targetPile)return;try{const sf=sourcePile==="reserve"?"reserveCards":"cards",tf=targetPile==="reserve"?"reserveCards":"cards",source=[...(state.deck?.[sf]||[])],target=[...(state.deck?.[tf]||[])],from=source.findIndex(c=>String(c.itemId)===String(itemId));if(from<0)return;const moving=source[from],qty=Math.max(1,Number(moving.quantity)||1),total=target.reduce((a,c)=>a+Math.max(1,Number(c.quantity)||1),0),existing=target.find(c=>String(c.itemId)===String(moving.itemId));if(targetPile==="reserve"&&!existing&&total+qty>15)throw new Error("予備デッキは合計15枚までです。");source.splice(from,1);if(existing)existing.quantity=Math.min(99,Math.max(1,Number(existing.quantity)||1)+qty);else{const copy={...moving};const ti=targetItemId==null?-1:target.findIndex(c=>String(c.itemId)===String(targetItemId));target.splice(ti<0?target.length:ti,0,copy);}state.deck=await app().moveCardBetweenPiles(source,sourcePile,target,targetPile);renderBuilder();}catch(e){alert(e.message||"カードを移動できませんでした。")}finally{state.dragItemId=null;state.dragPile=null;}
  }

  function sortDeckCards(cards, sortValue) {
    if (!sortValue || sortValue === "source") return [...cards];
    const [field, direction] = String(sortValue).split("-");
    const descending = direction === "desc";
    const valueFor = card => {
      const item = byItemId(card.itemId) || {};
      switch (field) {
        case "id": return item.card_id ?? item.territory_id ?? card.itemId ?? "";
        case "name": return cardName(item);
        case "type": return item.card_type ?? item.territory_type ?? "";
        case "species": return item.species ?? card.species ?? "";
        case "cost": return item.cost;
        case "atk": return item.atk;
        case "def": return item.def;
        default: return "";
      }
    };
    return cards.map((card,index)=>({card,index})).sort((a,b)=>{
      const first=valueFor(a.card), second=valueFor(b.card);
      let comparison=0;
      if (["cost","atk","def"].includes(field)) {
        const firstMissing=first===""||first==null||!Number.isFinite(Number(first));
        const secondMissing=second===""||second==null||!Number.isFinite(Number(second));
        if (firstMissing||secondMissing) comparison=firstMissing===secondMissing?0:(firstMissing?1:-1);
        else comparison=Number(first)-Number(second);
      } else if (field === "type") {
        comparison = window.compareCardTypes
          ? window.compareCardTypes(first, second)
          : String(first).localeCompare(String(second), "ja", {numeric:true, sensitivity:"base"});
      } else {
        comparison=String(first).localeCompare(String(second),"ja",{numeric:true,sensitivity:"base"});
      }
      if (comparison===0) comparison=a.index-b.index;
      // タイプ順は指定された固定順そのものを「降順」として扱う。
      // 通常の降順反転は行わない。
      return field === "type" ? comparison : (descending ? -comparison : comparison);
    }).map(entry=>entry.card);
  }

  async function sortCurrentDeckPile(sortValue) {
    if (state.publicView || !state.deck || !sortValue) return;
    state.deckSort = "source";
    try {
      const sorted = sortDeckCards(pileCards(state.deck, state.pile), sortValue);
      state.deck = await app().saveCards(sorted, state.pile);
      renderBuilder();
    } catch (error) {
      alert(error.message || "デッキの並び順を変更できませんでした。");
    }
  }

  function expandedPhysicalCards(cards) {
    return (cards || []).flatMap(card => Array.from({ length: Math.max(1, Number(card.quantity) || 1) }, () => ({ ...card })));
  }
  function drawRandom(source, drawn) {
    const sourceCards = expandedPhysicalCards(source);
    const available = sourceCards.map((_, index) => index).filter(index => !drawn._used.has(index));
    if (!available.length) return null;
    const chosenIndex = available[Math.floor(Math.random() * available.length)];
    drawn._used.add(chosenIndex);
    return sourceCards[chosenIndex];
  }
  function resetDraw() {
    const deck = state.deck; state.drawMain = []; state.drawTerritory = [];
    if (!deck) return;
    const main = { _used: new Set() }; for(let i=0;i<5;i++){const card=drawRandom(deckCards(deck),main); if(card) state.drawMain.push(card);}
    state._drawMainUsed = main._used; state._drawTerritoryUsed = new Set();
  }
  function drawOneMain() {
    const deck = state.deck; if (!deck) return;
    const helper = { _used: state._drawMainUsed || new Set() }; const card=drawRandom(deckCards(deck),helper); state._drawMainUsed=helper._used; if(card) state.drawMain.push(card); else $("draw-status").textContent="基礎デッキからこれ以上ドローできません。"; renderDraw();
  }
  function drawOneTerritory() {
    const deck = state.deck; if (!deck) return;
    const helper = { _used: state._drawTerritoryUsed || new Set() }; const card=drawRandom(territoryCards(deck),helper); state._drawTerritoryUsed=helper._used; if(card) state.drawTerritory.push(card); else $("draw-status").textContent="領土デッキからこれ以上ドローできません。"; renderDraw();
  }
  function renderDraw() {
    const render = (rootId, cards) => { const root=$(rootId); root.replaceChildren(); cards.forEach(card=>{const item=byItemId(card.itemId); const el=document.createElement("div"); el.className="draw-card"; el.innerHTML=(item?.image_url?'<img src="'+escapeHTML(item.image_url)+'" alt="">':"")+"<span>"+escapeHTML(card.name||"カード")+"</span>"; root.append(el);}); };
    render("draw-hand-list",state.drawMain); render("draw-territory-list",state.drawTerritory);
    $("draw-hand-count").textContent=state.drawMain.length+"枚"; $("draw-territory-count").textContent=state.drawTerritory.length+"枚";
  }
  function renderAnalysis() {
    const deck=state.deck; if(!deck) return; const all=[...expandedPhysicalCards(deck.cards),...expandedPhysicalCards(deck.territoryCards),...expandedPhysicalCards(deck.reserveCards)];
    const types={}; const costs={};
    all.forEach(card=>{const item=byItemId(card.itemId); const type=item?.card_type||item?.territory_type||"その他"; types[type]=(types[type]||0)+1; const cost=Number(item?.cost); if(Number.isFinite(cost)) costs[cost]=(costs[cost]||0)+1;});
    const max=Math.max(1,...Object.values(costs)); const typeHtml=Object.entries(types).sort((a,b)=>b[1]-a[1]).map(([k,v])=>"<li>"+escapeHTML(k)+"："+v+"枚</li>").join("");
    const costHtml=Object.entries(costs).sort((a,b)=>Number(a[0])-Number(b[0])).map(([k,v])=>"<li>"+escapeHTML(k)+"コスト："+v+"枚<div class=\"analysis-bar\"><i style=\"width:"+(v/max*100)+"%\"></i></div></li>").join("");
    $("deck-analysis-content").innerHTML='<div class="analysis-grid"><div class="analysis-stat"><span>総枚数</span><strong>'+all.length+'枚</strong></div><div class="analysis-stat"><span>種類数</span><strong>'+new Set(all.map(c=>c.itemId)).size+'種類</strong></div></div><h2>タイプ</h2><ul class="analysis-list">'+(typeHtml||"<li>データなし</li>")+'</ul><h2>コスト分布</h2><ul class="analysis-list">'+(costHtml||"<li>コスト情報なし</li>")+'</ul>';
  }
  function applyGlossaryData(data) {
    if (!data || data.success !== true || !Array.isArray(data.glossary)) throw new Error(data?.error || "用語データの形式が正しくありません。");
    state.glossary = data.glossary
      .filter(item => item && typeof item.id === "string" && typeof item.term === "string" && typeof item.description === "string")
      .map(item => ({ id: item.id, term: item.term, description: item.description }))
      .sort((a, b) => a.term.localeCompare(b.term, "ja"));
    state.glossaryLoadedAt = Date.now();
    window.animalGlossaryTerms = Object.fromEntries(state.glossary.map(item => [item.term, item.description]));
    window.dispatchEvent(new CustomEvent("animaldeck:glossaryloaded"));
    return state.glossary;
  }
  function readGlossaryStorage() {
    try {
      const raw = localStorage.getItem(GLOSSARY_STORAGE_KEY);
      if (!raw) return null;
      const saved = JSON.parse(raw);
      if (!saved || !Array.isArray(saved.items)) return null;
      return { savedAt: Number(saved.savedAt) || 0, items: saved.items };
    } catch (_) { return null; }
  }
  function writeGlossaryStorage(items) {
    try {
      localStorage.setItem(GLOSSARY_STORAGE_KEY, JSON.stringify({ savedAt: Date.now(), items }));
    } catch (_) {}
  }
  async function loadGlossaryCache(forceRefresh = false) {
    if (state.glossaryLoadPromise) return state.glossaryLoadPromise;
    const stored = readGlossaryStorage();
    if (!state.glossaryLoadedAt && stored?.items?.length) {
      try { applyGlossaryData({ success: true, glossary: stored.items }); } catch (_) {}
    }
    const scheduledAt = typeof window.latestScheduledCardSyncAt === "function" ? window.latestScheduledCardSyncAt() : 0;
    const isFresh = stored && stored.savedAt >= scheduledAt;
    if (!forceRefresh && state.glossaryLoadedAt && isFresh) return state.glossary;
    state.glossaryLoadPromise = new Promise((resolve, reject) => {
      const callbackName = "receiveGlossaryData_" + Date.now();
      const script = document.createElement("script");
      let finished = false;
      const finish = (error, data) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        script.remove();
        delete window[callbackName];
        state.glossaryLoadPromise = null;
        if (error) { reject(error); return; }
        try {
          const items = applyGlossaryData(data);
          writeGlossaryStorage(items);
          resolve(items);
        } catch (validationError) { reject(validationError); }
      };
      window[callbackName] = data => finish(null, data);
      script.onerror = () => finish(new Error("GASとの通信に失敗しました。"));
      const timer = setTimeout(() => finish(new Error("用語データの取得がタイムアウトしました。")), 15000);
      const separator = API_URL.includes("?") ? "&" : "?";
      script.src = API_URL + separator + "resource=glossary&prefix=" + encodeURIComponent(callbackName) + "&_=" + Date.now();
      document.body.appendChild(script);
    });
    return state.glossaryLoadPromise;
  }
  window.ensureAnimalGlossary = (forceRefresh = false) => loadGlossaryCache(forceRefresh);
  async function postGlossaryAction(payload) {
    const response = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok || !data || data.success !== true) throw new Error(data?.error || "GASとの通信に失敗しました。");
    return data;
  }
  function setGlossaryStatus(message) {
    const status = $("glossary-status");
    if (status) status.textContent = message || "";
  }
  function resetGlossaryForm() {
    state.editingGlossaryId = null;
    $("glossary-form")?.reset();
    $("glossary-submit-button").textContent = "用語を追加";
    $("glossary-cancel-button").hidden = true;
  }
  function beginGlossaryEdit(item) {
    state.editingGlossaryId = item.id;
    $("glossary-term").value = item.term;
    $("glossary-description").value = item.description;
    $("glossary-submit-button").textContent = "変更を保存";
    $("glossary-cancel-button").hidden = false;
    $("glossary-form").scrollIntoView({ behavior: "smooth", block: "start" });
    $("glossary-term").focus();
  }
  async function saveGlossaryForm(event) {
    event.preventDefault();
    const term = $("glossary-term").value.trim();
    const description = $("glossary-description").value.trim();
    const submit = $("glossary-submit-button");
    submit.disabled = true;
    setGlossaryStatus(state.editingGlossaryId ? "用語を更新しています……" : "用語を追加しています……");
    try {
      const data = await postGlossaryAction({
        action: "saveGlossaryTerm",
        id: state.editingGlossaryId || "",
        term,
        description
      });
      const items = applyGlossaryData(data);
      writeGlossaryStorage(items);
      resetGlossaryForm();
      renderGlossaryList();
      setGlossaryStatus("「" + term + "」を保存しました。");
    } catch (error) {
      setGlossaryStatus(error.message || "用語を保存できませんでした。");
    } finally {
      submit.disabled = false;
    }
  }
  async function renderGlossary() {
    try { await loadGlossaryCache(); renderGlossaryList(); }
    catch (error) { $("glossary-list").textContent = error.message || "用語集を読み込めませんでした。"; }
  }
  function renderGlossaryList() {
    const root = $("glossary-list"); if (!root) return; const q = $("glossary-search").value.trim().toLocaleLowerCase("ja-JP");
    root.replaceChildren();
    const matches = state.glossary.filter(item => !q || item.term.toLocaleLowerCase("ja-JP").includes(q) || item.description.toLocaleLowerCase("ja-JP").includes(q));
    if (!matches.length) {
      root.textContent = q ? "該当する用語はありません。" : "用語はまだ登録されていません。";
      return;
    }
    matches.forEach(item => {
      const el = document.createElement("article"); el.className = "glossary-item";
      const title = document.createElement("h2"); title.textContent = item.term;
      const description = document.createElement("p"); description.textContent = item.description;
      const actions = document.createElement("div"); actions.className = "glossary-item-actions";
      const edit = document.createElement("button"); edit.type = "button"; edit.className = "outline-button"; edit.textContent = "編集";
      edit.addEventListener("click", () => beginGlossaryEdit(item));
      const remove = document.createElement("button"); remove.type = "button"; remove.className = "danger-button"; remove.textContent = "削除";
      remove.addEventListener("click", async () => {
        if (!window.confirm("用語「" + item.term + "」を削除しますか？")) return;
        remove.disabled = true;
        setGlossaryStatus("用語を削除しています……");
        try {
          const data = await postGlossaryAction({ action: "deleteGlossaryTerm", id: item.id });
          const items = applyGlossaryData(data);
          writeGlossaryStorage(items);
          if (state.editingGlossaryId === item.id) resetGlossaryForm();
          renderGlossaryList();
          setGlossaryStatus("「" + item.term + "」を削除しました。");
        } catch (error) {
          setGlossaryStatus(error.message || "用語を削除できませんでした。");
        } finally {
          remove.disabled = false;
        }
      });
      actions.append(edit, remove);
      el.append(title, description, actions);
      root.append(el);
    });
  }
  async function restoreUrlRoute() {
    const params = route(); const deckId = params.get("deck");
    if (deckId) {
      try { const deck = await app().getPublicById(deckId); if (!deck) throw new Error("公開デッキが見つかりません。"); state.deck = app().viewPublic(deck); state.publicView = true; setScreen("preview", false); return; }
      catch (_) { setStatus("共有された公開デッキが見つかりません。"); }
    }
    const page = params.get("page");
    if (page === "decks") setScreen("decks", false);
    else if (page === "glossary") setScreen("glossary", false);
    else if (page === "search") setScreen("search", false);
  }

  function buildOfficialDeckListRows(cards) {
    const grouped = new Map();
    (cards || []).forEach(card => {
      const item = byItemId(card.itemId);
      const name = String(card.name || (item ? cardName(item) : "") || "").trim();
      if (!name) return;
      const key = String(card.itemId || name);
      const quantity = Math.max(1, Number(card.quantity) || 1);
      const current = grouped.get(key);
      if (current) current.quantity += quantity;
      else grouped.set(key, { name, quantity });
    });
    // Mapは最初にカードが登場した順を保持するため、デッキ登録順で出力する。
    return [...grouped.values()];
  }

  async function printOfficialTournamentDeckList(deck) {
    if (!deck) throw new Error("デッキ情報がありません。");
    const sections = [
      { key: "main", cards: buildOfficialDeckListRows(deckCards(deck)), capacity: 27 },
      { key: "territory", cards: buildOfficialDeckListRows(territoryCards(deck)), capacity: 10 },
      { key: "reserve", cards: buildOfficialDeckListRows(reserveCards(deck)), capacity: 15 }
    ];
    const pageCount = Math.max(1, ...sections.map(section => Math.ceil(section.cards.length / section.capacity)));

    const loadPdfLib = () => new Promise((resolve, reject) => {
      if (window.PDFLib) return resolve(window.PDFLib);
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js";
      script.onload = () => window.PDFLib
        ? resolve(window.PDFLib)
        : reject(new Error("PDF生成ライブラリは読み込まれましたが、利用できません。"));
      script.onerror = () => reject(new Error("PDF生成ライブラリ（pdf-lib）の読み込みに失敗しました。通信環境やコンテンツブロッカーをご確認ください。"));
      document.head.append(script);
    });

    let PDFLib;
    try {
      PDFLib = await loadPdfLib();
    } catch (error) {
      throw new Error("PDF生成ライブラリの準備に失敗しました。 " + (error?.message || String(error)));
    }

    let response;
    try {
      response = await fetch("./ACG_Deck_List_Sheet_ver2.pdf", { cache: "no-store" });
    } catch (error) {
      throw new Error("サイト内の公式PDFを取得できませんでした。ページを再読み込みしてお試しください。 " + (error?.message || String(error)));
    }
    if (!response.ok) {
      throw new Error("サイト内の公式PDFを取得できませんでした（HTTP " + response.status + "）。");
    }

    let pdfDoc;
    try {
      pdfDoc = await PDFLib.PDFDocument.load(await response.arrayBuffer());
    } catch (error) {
      throw new Error("サイト内の公式PDFを開けませんでした。原本ファイルが正しいか確認してください。 " + (error?.message || String(error)));
    }
    const sourcePage = pdfDoc.getPages()[0];
    if (!sourcePage) throw new Error("公式PDFのページを読み取れませんでした。");

    // 公式原本のページを必要枚数だけ複製し、各ページに透明な記入レイヤーを重ねる。
    const pageWidth = sourcePage.getWidth();
    const pageHeight = sourcePage.getHeight();
    const sourceWidth = 768, rasterScale = 4, scale = pageWidth / sourceWidth;
    const totals = sections.map(section => section.cards.reduce((sum, card) => sum + card.quantity, 0));

    const pages = [sourcePage];
    if (pageCount > 1) {
      // 複製は原本ページに文字を重ねる前に行い、続きページへ先頭ページの記入内容が混ざらないようにする。
      const copies = await pdfDoc.copyPages(pdfDoc, Array.from({ length: pageCount - 1 }, () => 0));
      copies.forEach(copy => pages.push(pdfDoc.addPage(copy)));
    }

    for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
      const page = pages[pageIndex];
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(pageWidth * rasterScale);
      canvas.height = Math.round(pageHeight * rasterScale);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("PDF文字配置用のキャンバスを作成できませんでした。");
      ctx.scale(rasterScale * scale, rasterScale * scale);
      ctx.fillStyle = "#111";
      ctx.textBaseline = "alphabetic";

      const drawText = (value, x, y, maxWidth, fontSize, align) => {
        let size = fontSize;
        ctx.textAlign = align || "left";
        ctx.font = size + 'px "Noto Sans JP", "Yu Gothic", sans-serif';
        while (ctx.measureText(value).width > maxWidth && size > 7) {
          size -= 0.5;
          ctx.font = size + 'px "Noto Sans JP", "Yu Gothic", sans-serif';
        }
        ctx.fillText(value, x, y, maxWidth);
      };
      // 公式用紙上部の「デッキ名」欄。下線の左端から少し空けて記入する。
      drawText(String(deck.name || ""), 128, 140, 280, 13, "left");

      const drawRows = (cards, qtyX, nameX, firstY, step, nameWidth) => {
        cards.rows.forEach((card, index) => {
          const y = firstY + index * step;
          drawText(String(card.quantity), qtyX, y, 62, 11, "center");
          drawText(card.name, nameX, y, nameWidth, 10, "left");
        });
      };
      const mainRows = sections[0].cards.slice(pageIndex * sections[0].capacity, (pageIndex + 1) * sections[0].capacity);
      const territoryRows = sections[1].cards.slice(pageIndex * sections[1].capacity, (pageIndex + 1) * sections[1].capacity);
      const reserveRows = sections[2].cards.slice(pageIndex * sections[2].capacity, (pageIndex + 1) * sections[2].capacity);
      drawRows({ rows: mainRows }, 85.2, 151, 303, 23.85, 192);
      drawRows({ rows: territoryRows }, 454.5, 520.5, 303, 23.85, 192);
      drawRows({ rows: reserveRows }, 454.5, 520.5, 613, 23.85, 192);

      // 合計枚数は先頭ページだけに記載する。
      if (pageIndex === 0) {
        drawText(String(totals[0]), 380.6, 213, 57, 24, "center");
        drawText(String(totals[1]), 529.6, 213, 57, 24, "center");
        drawText(String(totals[2]), 676.5, 213, 57, 24, "center");
      }

      const overlayBytes = await new Promise((resolve, reject) => {
        canvas.toBlob(blob => blob
          ? blob.arrayBuffer().then(resolve, reject)
          : reject(new Error("PDF文字画像を作成できませんでした。")), "image/png");
      });
      const overlay = await pdfDoc.embedPng(overlayBytes);
      page.drawImage(overlay, { x: 0, y: 0, width: pageWidth, height: pageHeight });
    }

    const output = await pdfDoc.save();
    const blob = new Blob([output], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "ACG_公式デッキリスト.pdf";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  function renderPreview() {
    const deck = state.deck;
    if (!deck) return;
    $("preview-deck-name").textContent = deck.name || "デッキ";
    $("preview-deck-description").textContent = deck.description || "説明はありません。";
    $("preview-copy-button").hidden = !state.publicView || deck.isPublic !== true;
    const mainCards = deckCards(deck);
    const territories = territoryCards(deck);
    const reserves = reserveCards(deck);
    const allPreviewCards = [...mainCards, ...territories, ...reserves];
    const total = allPreviewCards.reduce((sum, card) => sum + Math.max(1, Number(card.quantity) || 1), 0);
    $("preview-total-count").textContent = total + "枚";
    const stamp = deck.updatedAt?.toDate?.();
    $("preview-updated-at").textContent = (stamp ? "更新日：" + stamp.toLocaleDateString("ja-JP") + "　" : "") + (deck.isPublic ? "公開デッキ" : "非公開デッキ");
    const expandCopies = Boolean($("preview-expand-copies")?.checked);
    const sections = [
      { cards: mainCards, title: "基礎デッキ", gridId: "preview-main-card-list", countId: "preview-main-count" },
      { cards: territories, title: "領土デッキ", gridId: "preview-territory-card-list", countId: "preview-territory-count" },
      { cards: reserves, title: "予備デッキ", gridId: "preview-reserve-card-list", countId: "preview-reserve-count" }
    ];
    sections.forEach(section => {
      const sectionTotal = section.cards.reduce((sum, card) => sum + Math.max(1, Number(card.quantity) || 1), 0);
      $(section.countId).textContent = sectionTotal + "枚";
      const displayCards = expandCopies
        ? section.cards.flatMap(card => Array.from({ length: Math.max(1, Number(card.quantity) || 1) }, (_, copyIndex) => ({ ...card, copyIndex })))
        : section.cards;
      const grid = $(section.gridId);
      grid.replaceChildren();
      if (!displayCards.length) {
        grid.innerHTML = '<div class="empty-state">このデッキにはカードがありません。</div>';
      }
      displayCards.forEach(card => {
        const item = byItemId(card.itemId);
        const el = document.createElement("div");
        el.className = "preview-card";
        el.setAttribute("role", "button");
        el.setAttribute("tabindex", item ? "0" : "-1");
        el.setAttribute("aria-label", String(card.name || "カード") + "の詳細を表示");
        el.style.cursor = item ? "pointer" : "default";
        el.innerHTML = (item?.image_url ? '<img loading="lazy" src="' + escapeHTML(item.image_url) + '" alt="">' : "") +
          '<span>' + escapeHTML(card.name || "カード") + '</span>' +
          (expandCopies ? "" : '<b>×' + Number(card.quantity || 1) + '</b>');
        const openPreviewCardDetail = () => {
          if (!item || typeof window.showCardDetail !== "function") return;
          state.pendingCard = item;
          window.showCardDetail(item, { deckBuilder: !state.publicView });
        };
        el.addEventListener("click", openPreviewCardDetail);
        el.addEventListener("keydown", event => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          openPreviewCardDetail();
        });
        grid.append(el);
      });
    });
    const textList = $("preview-text-list");
    textList.innerHTML = '<h2>' + escapeHTML(deck.name || "デッキ") + '</h2>' +
      sections.map(section => {
        const sectionCards = expandCopies
          ? section.cards.flatMap(card => Array.from({ length: Math.max(1, Number(card.quantity) || 1) }, () => card))
          : section.cards;
        const sectionTotal = section.cards.reduce((sum, card) => sum + Math.max(1, Number(card.quantity) || 1), 0);
        return '<section class="preview-text-zone"><h3>' + section.title + '（' + sectionTotal + '枚）</h3>' +
          (sectionCards.length ? '<ol>' + sectionCards.map(card => '<li>' + escapeHTML(card.name || "カード") + (expandCopies ? "" : ' × ' + Number(card.quantity || 1)) + '</li>').join("") + '</ol>' : '<p>カードなし</p>') +
          '</section>';
      }).join("");
    const printSheet = $("preview-print-sheet");
    printSheet.innerHTML = '<h1>' + escapeHTML(deck.name || "デッキ") + '</h1>' +
      '<p class="print-deck-summary">' + total + '枚　' + (deck.isPublic ? '公開デッキ' : '非公開デッキ') + '</p>' +
      (deck.description ? '<p class="print-deck-description">' + escapeHTML(deck.description) + '</p>' : '') +
      '<div class="print-deck-zones">' + sections.map(section => {
        const sectionTotal = section.cards.reduce((sum, card) => sum + Math.max(1, Number(card.quantity) || 1), 0);
        return '<section class="print-deck-zone"><h2>' + section.title + '（' + sectionTotal + '枚）</h2>' +
          (section.cards.length ? '<ul>' + section.cards.map(card => '<li>' + escapeHTML(card.name || "カード") + ' <span>× ' + Math.max(1, Number(card.quantity) || 1) + '</span></li>').join("") + '</ul>' : '<p>カードなし</p>') + '</section>';
      }).join("") + '</div>';
        $("preview-text-list").hidden = !state.previewText;
    $("preview-card-sections").hidden = state.previewText;
    applySharedIconColumns(window.appState?.currentIconColumns, false);
  }
  function openModal(id) { const modal = $(id); if (modal) modal.style.display = "block"; }
  function readTags(text) { return [...new Set(String(text || "").split(/[、,，]/).map(tag => tag.trim()).filter(Boolean))].slice(0, 12).map(tag => tag.slice(0, 24)); }
  function getExportSections(deck) {
    return [
      { key: "main", title: "基礎デッキ", cards: deckCards(deck) },
      { key: "territory", title: "領土デッキ", cards: territoryCards(deck) },
      { key: "reserve", title: "予備デッキ", cards: reserveCards(deck) }
    ].filter(section => section.cards.length);
  }

  function getExportCardImageUrl(card) {
    const item = byItemId(card.itemId);
    return item?.image_url || item?.imageUrl || "";
  }

  /*
   * Image export is designed around a fixed 3:4 canvas.
   * The card ratio is kept constant and the largest possible card width is
   * selected after comparing the resulting card-group geometry with the canvas.
   * Labels are deliberately compact and use the same typography throughout.
   */
  function calculateDeckExportLayout(sections, options = {}) {
    const width = Number(options.width) || 1200;
    const height = Number(options.height) || 1600;
    const outer = Number(options.outer) || 24;
    const gap = Number(options.gap) || 6;
    const sectionGap = Number(options.sectionGap) || 10;
    const cardRatio = Number(options.cardRatio) || 0.714;
    const labelHeight = Number(options.labelHeight) || 24;
    const titleHeight = Number(options.titleHeight) || 24;
    const contentWidth = width - outer * 2;
    const contentHeight = height - outer * 2 - titleHeight;
    const usableSections = sections.filter(section => section.cards.length);

    const makeBlock = (section, availableWidth, cardWidth) => {
      const columns = Math.max(1, Math.floor((availableWidth + gap) / (cardWidth + gap)));
      const rows = Math.max(1, Math.ceil(section.cards.length / columns));
      const actualWidth = columns * cardWidth + Math.max(0, columns - 1) * gap;
      const cardHeight = cardWidth / cardRatio;
      const actualHeight = labelHeight + rows * cardHeight + Math.max(0, rows - 1) * gap;
      return {
        section,
        columns,
        rows,
        cardWidth,
        cardHeight,
        actualWidth,
        actualHeight,
        availableWidth
      };
    };

    const arrangements = [];
    if (usableSections.length) {
      arrangements.push({
        key: "stack",
        build: cardWidth => usableSections.map(section => makeBlock(section, contentWidth, cardWidth))
      });
    }
    if (usableSections.length >= 2) {
      arrangements.push({
        key: "main-plus-lower",
        build: cardWidth => {
          const blocks = [];
          const main = usableSections.find(section => section.key === "main") || usableSections[0];
          const lower = usableSections.filter(section => section !== main);
          blocks.push(makeBlock(main, contentWidth, cardWidth));
          if (lower.length === 1) {
            blocks.push(makeBlock(lower[0], contentWidth, cardWidth));
          } else {
            const lowerWidth = (contentWidth - sectionGap) / 2;
            lower.forEach(section => blocks.push(makeBlock(section, lowerWidth, cardWidth)));
          }
          return blocks;
        }
      });
    }

    let best = null;
    for (const arrangement of arrangements) {
      for (let cardWidth = 24; cardWidth <= contentWidth; cardWidth += 1) {
        const blocks = arrangement.build(cardWidth);
        let requiredHeight = 0;
        let blockRows = [];
        if (arrangement.key === "main-plus-lower" && blocks.length >= 3) {
          requiredHeight = blocks[0].actualHeight + sectionGap +
            Math.max(...blocks.slice(1).map(block => block.actualHeight));
          blockRows = [blocks.slice(0, 1), blocks.slice(1)];
        } else {
          requiredHeight = blocks.reduce((sum, block) => sum + block.actualHeight, 0) +
            sectionGap * Math.max(0, blocks.length - 1);
          blockRows = blocks.map(block => [block]);
        }

        if (requiredHeight > contentHeight) continue;

        const usedHeight = requiredHeight;
        const usedArea = blocks.reduce((sum, block) =>
          sum + block.section.cards.length * block.cardWidth * block.cardHeight, 0);
        const emptyArea = Math.max(0, width * height - usedArea);
        const score = cardWidth * 1000000 + usedArea - emptyArea * 0.0001;

        if (!best || score > best.score) {
          best = {
            arrangement: arrangement.key,
            cardWidth,
            cardHeight: cardWidth / cardRatio,
            requiredHeight: usedHeight,
            blocks,
            blockRows,
            score,
            width,
            height,
            outer,
            gap,
            sectionGap,
            labelHeight,
            titleHeight
          };
        }
      }
    }

    if (!best) return null;

    // Place each block row from the top, centering narrower grids inside the canvas.
    let y = outer + titleHeight;
    const positioned = [];
    best.blockRows.forEach((row, rowIndex) => {
      const rowHeight = Math.max(...row.map(block => block.actualHeight));
      const totalRowWidth = row.reduce((sum, block) => sum + block.actualWidth, 0) +
        sectionGap * Math.max(0, row.length - 1);
      let x = (width - totalRowWidth) / 2;
      row.forEach(block => {
        positioned.push({
          ...block,
          x,
          y,
          labelY: y,
          gridY: y + labelHeight
        });
        x += block.actualWidth + sectionGap;
      });
      y += rowHeight + sectionGap;
      if (rowIndex === best.blockRows.length - 1) y -= sectionGap;
    });

    best.blocks = positioned;
    best.usedBottom = y;
    best.remainingBottom = Math.max(0, height - outer - y);
    best.fontSize = Math.max(12, Math.min(20, Math.round(best.cardWidth * 0.11)));
    return best;
  }

  function buildDeckExportSheet(deck) {
    const sheet = $("preview-export-sheet");
    if (!sheet || !deck) return false;
    const sections = getExportSections(deck);
    if (!sections.length) return false;

    const layout = calculateDeckExportLayout(sections);
    if (!layout) return false;

    sheet.replaceChildren();
    sheet.style.setProperty("--export-width", layout.width + "px");
    sheet.style.setProperty("--export-height", layout.height + "px");
    sheet.style.setProperty("--export-font-size", layout.fontSize + "px");
    sheet.dataset.exportLayout = layout.arrangement;

    const title = document.createElement("div");
    title.className = "export-deck-label export-deck-title";
    title.textContent = deck.name || "デッキ";
    title.style.fontSize = layout.fontSize + "px";
    sheet.append(title);

    layout.blocks.forEach(block => {
      const zone = document.createElement("section");
      zone.className = "export-deck-zone";
      zone.style.left = block.x + "px";
      zone.style.top = block.y + "px";
      zone.style.width = block.actualWidth + "px";
      zone.style.height = block.actualHeight + "px";

      const heading = document.createElement("div");
      heading.className = "export-deck-label export-deck-zone-label";
      heading.textContent = block.section.title;
      heading.style.height = layout.labelHeight + "px";
      heading.style.fontSize = layout.fontSize + "px";
      zone.append(heading);

      const grid = document.createElement("div");
      grid.className = "export-deck-card-grid";
      grid.style.gridTemplateColumns = "repeat(" + block.columns + ", " + block.cardWidth + "px)";
      grid.style.gridAutoRows = block.cardHeight + "px";
      grid.style.gap = layout.gap + "px";
      grid.style.width = block.actualWidth + "px";

      block.section.cards.forEach(card => {
        const item = byItemId(card.itemId);
        const cardBox = document.createElement("div");
        cardBox.className = "export-deck-card";
        cardBox.style.width = block.cardWidth + "px";
        cardBox.style.height = block.cardHeight + "px";
        cardBox.style.aspectRatio = "auto";

        const imageUrl = getExportCardImageUrl(card);
        if (imageUrl) {
          const image = document.createElement("img");
          image.src = imageUrl;
          image.alt = "";
          image.loading = "eager";
          image.decoding = "sync";
          image.draggable = false;
          cardBox.append(image);
        } else {
          const missing = document.createElement("div");
          missing.className = "export-deck-card-missing";
          missing.textContent = card.name || cardName(item || {}) || "カード";
          cardBox.append(missing);
        }

        const quantity = document.createElement("span");
        quantity.className = "export-deck-quantity";
        quantity.textContent = "×" + Math.max(1, Number(card.quantity) || 1);
        cardBox.append(quantity);
        grid.append(cardBox);
      });

      zone.append(grid);
      sheet.append(zone);
    });

    return true;
  }

  async function startDeckPngExport(deck) {
    const sections = getExportSections(deck);
    if (!sections.length) { alert("PNGにするカードがありません。"); return; }
    const layout = calculateDeckExportLayout(sections);
    if (!layout) { alert("PNGのレイアウトを計算できませんでした。"); return; }
    const canvas = document.createElement("canvas");
    canvas.width = layout.width;
    canvas.height = layout.height;
    const context = canvas.getContext("2d");
    if (!context) { alert("このブラウザではPNGを生成できません。"); return; }

    context.fillStyle = "#fff";
    context.fillRect(0, 0, layout.width, layout.height);
    context.fillStyle = "#111";
    context.font = "600 " + layout.fontSize + "px Arial, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(deck.name || "デッキ", layout.width / 2, layout.outer + layout.titleHeight / 2);

    const loadImage = async (url, width, height) => {
      let source;
      try {
        source = new URL(url);
      } catch (_) {
        throw new Error("画像URLが正しくありません");
      }
      if (source.protocol !== "https:" && source.protocol !== "http:") {
        throw new Error("対応していない画像URLです");
      }

      // First use a raw CORS relay. Unlike an image-resizing proxy, this returns
      // the original image bytes so the existing canvas crop stays pixel-accurate.
      const relayUrls = [
        "https://proxy.cors.dev/" + source.href,
        "https://api.allorigins.win/raw?url=" + encodeURIComponent(source.href)
      ];
      let lastError = null;
      for (const relayUrl of relayUrls) {
        try {
          const response = await fetch(relayUrl, { method: "GET", mode: "cors", credentials: "omit" });
          if (!response.ok) throw new Error("画像中継HTTP " + response.status);
          const contentType = (response.headers.get("content-type") || "").toLowerCase();
          if (!contentType.startsWith("image/")) throw new Error("画像以外の応答 (" + (contentType || "Content-Typeなし") + ")");
          const blob = await response.blob();
          if (!blob.size) throw new Error("画像データが空です");
          const objectUrl = URL.createObjectURL(blob);
          try {
            const image = await new Promise((resolve, reject) => {
              const element = new Image();
              element.onload = () => resolve(element);
              element.onerror = () => reject(new Error("画像デコード失敗"));
              element.src = objectUrl;
            });
            return image;
          } finally {
            URL.revokeObjectURL(objectUrl);
          }
        } catch (error) {
          lastError = error;
        }
      }
      throw lastError || new Error("画像中継に失敗しました");
    };

    try {
      for (const block of layout.blocks) {
        context.fillStyle = "#111";
        context.font = "600 " + layout.fontSize + "px Arial, sans-serif";
        context.textAlign = "center";
        context.textBaseline = "middle";
        context.fillText(block.section.title, block.x + block.actualWidth / 2, block.labelY + layout.labelHeight / 2);
        for (let index = 0; index < block.section.cards.length; index += 1) {
          const card = block.section.cards[index];
          const x = block.x + (index % block.columns) * (block.cardWidth + layout.gap);
          const y = block.gridY + Math.floor(index / block.columns) * (block.cardHeight + layout.gap);
          const imageUrl = getExportCardImageUrl(card);
          context.fillStyle = "#f7f7f7";
          context.fillRect(x, y, block.cardWidth, block.cardHeight);
          if (imageUrl) {
            const image = await loadImage(imageUrl, block.cardWidth, block.cardHeight);
            context.save();
            context.beginPath();
            context.rect(x, y, block.cardWidth, block.cardHeight);
            context.clip();
            const scale = Math.max(block.cardWidth / image.naturalWidth, block.cardHeight / image.naturalHeight);
            const w = image.naturalWidth * scale;
            const h = image.naturalHeight * scale;
            context.drawImage(image, x + (block.cardWidth - w) / 2, y + (block.cardHeight - h) / 2, w, h);
            context.restore();
          } else {
            const item = byItemId(card.itemId);
            context.fillStyle = "#111";
            context.font = "12px Arial, sans-serif";
            context.textAlign = "center";
            context.textBaseline = "middle";
            context.fillText(card.name || cardName(item || {}) || "カード", x + block.cardWidth / 2, y + block.cardHeight / 2, block.cardWidth - 12);
          }
          context.strokeStyle = "#111";
          context.lineWidth = 1;
          context.strokeRect(x + .5, y + .5, block.cardWidth - 1, block.cardHeight - 1);
          const quantity = Math.max(1, Number(card.quantity) || 1);
          const badgeWidth = Math.max(34, layout.cardWidth * .28);
          const badgeHeight = Math.max(18, layout.cardWidth * .14);
          const bx = x + block.cardWidth - badgeWidth - 4;
          const by = y + block.cardHeight - badgeHeight - 4;
          context.fillStyle = "#fff";
          context.fillRect(bx, by, badgeWidth, badgeHeight);
          context.strokeStyle = "#111";
          context.strokeRect(bx + .5, by + .5, badgeWidth - 1, badgeHeight - 1);
          context.fillStyle = "#111";
          context.font = "700 " + Math.max(10, layout.fontSize - 2) + "px Arial, sans-serif";
          context.textAlign = "center";
          context.textBaseline = "middle";
          context.fillText("×" + quantity, bx + badgeWidth / 2, by + badgeHeight / 2);
        }
      }
      const blob = await new Promise((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("PNG変換失敗")), "image/png"));
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = (String(deck.name || "deck").replace(/[\\/:*?"<>|]/g, "_") || "deck") + ".png";
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      console.error("PNG export failed:", error);
      alert("PNGを生成できませんでした。画像中継サービスまたは画像配信元との通信に失敗しました。詳細は開発者コンソールをご確認ください。PDF保存は引き続き利用できます。");
    }
  }

  function startDeckPdfExport(deck) {
    if (!buildDeckExportSheet(deck)) {
      alert("PDFにするカードがありません。");
      return;
    }
    document.body.classList.add("exporting-deck-pdf");
    const clear = () => document.body.classList.remove("exporting-deck-pdf");
    window.addEventListener("afterprint", clear, { once: true });
    window.setTimeout(clear, 60000);
    window.print();
  }

  function openDeckImageExportChooser(deck) {
    const modal = $("deck-export-format-modal");
    if (!modal) {
      startDeckPdfExport(deck);
      return;
    }
    modal.hidden = false;
    modal.setAttribute("aria-hidden", "false");
  }

  function exportDeck(deck) {
    const data = { format: "animal-card-game-deck", version: 1, name: deck.name || "デッキ", tags: deck.tags || [], exportedAt: new Date().toISOString(), mainCards: deckCards(deck).map(card => ({ itemId: String(card.itemId).startsWith("card:") ? String(card.itemId).slice(5) : String(card.itemId), name: card.name || "カード", quantity: Number(card.quantity || 1) })), territoryCards: territoryCards(deck).map(card => ({ itemId: String(card.itemId).startsWith("territory:") ? String(card.itemId).slice(10) : String(card.itemId), name: card.name || "領地", quantity: Number(card.quantity || 1) })) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = `${(deck.name || "deck").replace(/[\\/:*?"<>|]/g, "_")}.animaldeck.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function exportAcgBuilderDeck(deck) {
    const compat = window.acgBuilderJsonCompat;
    if (!compat) { setStatus("ACGビルダー形式の変換機能を読み込めませんでした。"); return; }
    const mainDeck = {};
    const territoryDeck = {};
    const reserveDeck = {};
    const considerationDeck = {};
    const failures = [];
    const addZone = (entries, pile, output, label) => entries.forEach(entry => {
      const item = byItemId(entry.itemId);
      const cardNo = compat.getCardNo(item, pile);
      const externalId = cardNo ? compat.cardNoToId(cardNo, pile) : null;
      if (externalId == null) {
        failures.push((entry.name || cardName(item || {}) || "カード") + "：対応するACGビルダーIDを特定できません");
        return;
      }
      const key = String(externalId);
      output[key] = Math.min(99, (Number(output[key]) || 0) + Math.max(1, Number(entry.quantity) || 1));
    });
    addZone(deckCards(deck), "main", mainDeck, "基礎デッキ");
    addZone(territoryCards(deck), "territory", territoryDeck, "領土デッキ");
    addZone(Array.isArray(deck.reserveCards) ? deck.reserveCards : [], "main", reserveDeck, "予備デッキ");
    addZone(Array.isArray(deck.considerationCards) ? deck.considerationCards : [], "main", considerationDeck, "検討中");
    if (failures.length) {
      setStatus("ACGビルダー形式では書き出せませんでした。カード番号の対応を確認してください。\n" + failures.slice(0, 8).join("\n"));
      return;
    }
    const data = {
      mainDeck,
      territoryDeck,
      reserveDeck,
      considerationDeck,
      name: String(deck.name || "デッキ"),
      description: "",
      poster: "",
      createdAt: new Date().toISOString()
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${(deck.name || "deck").replace(/[\\/:*?"<>|]/g, "_")}.acg-builder.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus("ACGビルダー形式のJSONを書き出しました。メイン・領土・予備・検討中の各領域を出力しました。");
  }
  function renderTagOptions(containerId, selected = [], disabled = false) {
    const container = $(containerId); if (!container) return;
    const selectedSet = new Set(selected);
    container.replaceChildren();
    const optionTags = [...state.registeredTags];
    selected.forEach(tag => {
      if (!optionTags.some(existing => existing.toLocaleLowerCase("ja-JP") === String(tag).toLocaleLowerCase("ja-JP"))) {
        optionTags.push(String(tag));
      }
    });
    if (!optionTags.length) { container.textContent = "共通タグがまだありません。メニューの「共通デッキタグ登録」から追加できます。"; return; }
    optionTags.forEach(tag => {
      const label = document.createElement("label"); const input = document.createElement("input");
      input.type = "checkbox"; input.value = tag; input.checked = selectedSet.has(tag); input.disabled = disabled;
      input.addEventListener("change", () => { if (containerId === "builder-deck-tag-options") state.deck.tags = readTagChecks(containerId); });
      label.append(input, document.createTextNode(tag)); container.append(label);
    });
  }
  function renderDeckTagSummary(tags) {
    const root = $("builder-deck-tag-summary");
    if (!root) return;
    root.replaceChildren();
    if (!tags.length) { root.textContent = "タグは設定されていません。"; return; }
    tags.forEach(tag => { const chip = document.createElement("span"); chip.className = "user-tag-chip"; chip.textContent = tag; root.append(chip); });
  }
  function readTagChecks(containerId) { return Array.from($(containerId)?.querySelectorAll("input:checked") || []).map(input => input.value); }
  async function refreshTagOptions() {
    let loadError = "";
    try {
      state.registeredTags = app()?.listDeckTags ? await app().listDeckTags() : [];
    } catch (error) {
      state.registeredTags = [];
      loadError = error.message || "共有タグ一覧を読み込めませんでした。";
    }
    renderTagOptions("builder-deck-tag-options", state.deck?.tags || [], state.publicView);
    const list = $("deck-tag-list");
    if (list) {
      list.replaceChildren();
      state.registeredTags.forEach(tag => {
        const item = document.createElement("li");
        const name = document.createElement("span");
        name.textContent = tag;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.className = "danger-button deck-tag-delete-button";
        remove.textContent = "削除";
        remove.setAttribute("aria-label", String(tag) + "を共通デッキタグから削除");
        remove.addEventListener("click", async () => {
          if (!window.confirm('共通デッキタグ「' + tag + '」を削除しますか？')) return;
          try {
            await app().deleteDeckTag(tag);
            await refreshTagOptions();
            $("deck-tag-status").textContent = "「" + tag + "」を共通一覧から削除しました。";
          } catch (error) {
            $("deck-tag-status").textContent = error.message || "タグを削除できませんでした。";
          }
        });
        item.classList.add("deck-tag-list-item");
        item.append(name, remove);
        list.append(item);
      });
      if (!state.registeredTags.length && !loadError) list.textContent = "共通タグはまだ登録されていません。";
    }
    const status = $("deck-tag-status");
    if (status && loadError) status.textContent = loadError + "（共有タグ用のFirestoreルールが公開されているか確認してください。）";
  }
  async function importDeckFile(file, acgBuilderOnly = false) {
    try {
      const data = JSON.parse(await file.text());
      if (acgBuilderOnly) {
        const isAcgBuilder = data && typeof data === "object" &&
          ["mainDeck", "territoryDeck", "reserveDeck", "considerationDeck"].some(key =>
            data[key] && typeof data[key] === "object" && !Array.isArray(data[key]));
        if (!isAcgBuilder) {
          throw new Error("ACGビルダー形式のJSONではないようです。ACGビルダーから書き出したJSONを選択してください。");
        }
      }
      state.deck = await app().importDeck(data); state.publicView = false; setStatus(data && data.mainDeck ? "ACGビルダー形式のデッキを読み込み、コピーを作成しました。未対応カードがある場合は内容をご確認ください。予備デッキ・検討中もこの画面で確認・枚数変更できます。" : "デッキを読み込み、コピーを作成しました。"); setScreen("builder");
    } catch (error) { setStatus(error.message || "デッキファイルを読み込めませんでした。"); }
  }
  function resolveA4PrintCard(entry, pile) {
    const rawItemId = String(entry?.itemId ?? entry?.card_id ?? entry?.territory_id ?? "");
    const prefixMatch = rawItemId.match(/^(card|territory):(.*)$/);
    const id = prefixMatch ? prefixMatch[2] : rawItemId;
    const resolvedPile = prefixMatch ? (prefixMatch[1] === "territory" ? "territory" : "main") : pile;
    const sourceList = resolvedPile === "territory"
      ? (window.appState?.allTerritories || [])
      : (window.appState?.allCards || []);
    const idField = resolvedPile === "territory" ? "territory_id" : "card_id";
    let source = id ? sourceList.find(item => String(item[idField]) === id) : null;
    const requestedName = String(entry?.name || entry?.card_name || entry?.territory_name || "").trim();
    if (!source && requestedName) source = sourceList.find(item => cardName(item) === requestedName);
    const candidateUrl = String(source?.image_url || entry?.image_url || entry?.imageUrl || "");
    const allowedImageUrl = candidateUrl.startsWith("https://") || candidateUrl.startsWith("http://") || candidateUrl.startsWith("data:image/");
    return { name: requestedName || (source ? cardName(source) : "カード"), imageUrl: allowedImageUrl ? candidateUrl : "" };
  }

  function buildA4Sheets(container, cards, printMode = false) {
    container.replaceChildren();
    const perPage = 9;
    for (let start = 0; start < cards.length; start += perPage) {
      const page = document.createElement("section");
      page.className = printMode ? "a4-print-page" : "a4-preview-page";
      page.setAttribute("aria-label", (Math.floor(start / perPage) + 1) + "ページ目");
      const grid = document.createElement("div");
      grid.className = printMode ? "a4-print-grid" : "a4-preview-grid";
      const pageCards = cards.slice(start, start + perPage);
      for (let rowStart = 0; rowStart < pageCards.length; rowStart += 3) {
        const row = document.createElement("div");
        row.className = printMode ? "a4-print-row" : "a4-preview-row";
        pageCards.slice(rowStart, rowStart + 3).forEach(card => {
          const image = document.createElement("img");
          image.className = printMode ? "a4-print-card" : "a4-preview-card";
          image.src = card.imageUrl;
          image.alt = "";
          image.draggable = false;
          image.decoding = "sync";
          row.append(image);
        });
        grid.append(row);
      }
      page.append(grid);
      container.append(page);
    }
  }

  async function loadA4PrintDeck(file) {
    const status = $("a4-layout-status");
    const printButton = $("a4-print-button");
    printButton.disabled = true;
    $("a4-layout-preview").replaceChildren();
    $("a4-print-area").replaceChildren();
    try {
      const data = JSON.parse(await file.text());
      const mainCards = Array.isArray(data.mainCards) && data.mainCards.length
        ? data.mainCards
        : (Array.isArray(data.cards) ? data.cards : []);
      const territories = Array.isArray(data.territoryCards) && data.territoryCards.length
        ? data.territoryCards
        : (Array.isArray(data.territories) ? data.territories : []);
      const sourceEntries = [
        { pile: "main", entries: mainCards },
        { pile: "territory", entries: territories }
      ].flatMap(group => group.entries.map(entry => ({ ...entry, __pile: group.pile })));
      if (!sourceEntries.length) {
        throw new Error("このJSONには基礎デッキ／領土デッキのカード一覧がありません。サイトから書き出したデッキJSONを選択してください。");
      }

      const expectedCopies = sourceEntries.reduce((sum, entry) => sum + Math.max(1, Math.floor(Number(entry.quantity) || 1)), 0);
      if (expectedCopies > 900) {
        throw new Error("一度に印刷できるのは最大900枚です。枚数を分けて読み込んでください。");
      }
      const printCards = [];
      let missingCopies = 0;
      const missingNames = [];
      sourceEntries.forEach(entry => {
        const quantity = Math.max(1, Math.floor(Number(entry.quantity) || 1));
        const resolved = resolveA4PrintCard(entry, entry.__pile);
        if (!resolved.imageUrl) {
          missingCopies += quantity;
          if (missingNames.length < 5) missingNames.push(resolved.name);
          return;
        }
        for (let copy = 0; copy < quantity; copy++) printCards.push(resolved);
      });
      if (!printCards.length) {
        throw new Error("カード画像を特定できませんでした。カード検索画面のデータ読み込みが終わってから、もう一度ファイルを選択してください。");
      }

      const rawFileName = String(file.name || "デッキ");
      const deckName = String(data.name || rawFileName.slice(0, rawFileName.toLowerCase().endsWith(".json") ? -5 : undefined) || "デッキ");
      buildA4Sheets($("a4-layout-preview"), printCards, false);
      buildA4Sheets($("a4-print-area"), printCards, true);
      const pages = Math.ceil(printCards.length / 9);
      let message = "「" + deckName + "」を読み込みました：" + printCards.length + "枚・" + pages + "ページ（1ページ最大9枚）。";
      if (missingCopies) {
        message += " 画像を見つけられなかった" + missingCopies + "枚は除外しました" + (missingNames.length ? "（例：" + missingNames.join("、") + "）" : "") + "。";
      }
      status.textContent = message;
      printButton.disabled = false;
    } catch (error) {
      status.textContent = error.message || "デッキファイルを読み込めませんでした。";
      printButton.disabled = true;
    }
  }

  async function printA4Deck() {
    const printButton = $("a4-print-button");
    if (printButton.disabled) return;
    printButton.disabled = true;
    $("a4-layout-status").textContent = "カード画像を準備しています…";
    try {
      const images = Array.from($("a4-print-area").querySelectorAll("img"));
      await Promise.all(images.map(image => (
        typeof image.decode === "function"
          ? image.decode().catch(() => undefined)
          : Promise.resolve()
      )));
      $("a4-layout-status").textContent = "印刷画面を開きます。A4・倍率100%で印刷してください。";
      document.body.classList.add("printing-a4-cards");
      window.addEventListener("afterprint", () => document.body.classList.remove("printing-a4-cards"), { once: true });
      window.print();
    } finally {
      printButton.disabled = false;
    }
  }

  function prepareSearchPanel() {
    const modal = $("search-modal-content");
    modal.querySelectorAll(".filter").forEach(filter => {
      const details = document.createElement("details"); details.className = "filter";
      const title = filter.querySelector(".filter-title");
      if (!title) return;
      const summary = document.createElement("summary"); summary.className = "filter-title"; summary.textContent = title.textContent.trim(); details.append(summary);
      const body = document.createElement("div"); body.className = "filter-body";
      while (filter.firstChild) { const child = filter.firstChild; filter.removeChild(child); if (child !== title) body.append(child); }
      details.append(body); filter.replaceWith(details);
    });
  }
  document.addEventListener("DOMContentLoaded", () => {
    // Register this action before the rest of page initialization. If another
    // initializer fails, the tournament-list button must still remain usable.
    const officialListButton = $("official-deck-list-button");
    const officialListStatus = $("official-deck-list-status");
    if (officialListButton) {
      const finishOfficialList = () => {
        officialListButton.disabled = false;
        officialListButton.classList.remove("is-loading");
        officialListButton.querySelector(".official-list-button-label").textContent = "大会用デッキリスト";
        if (officialListStatus) officialListStatus.textContent = "";
      };
      officialListButton.addEventListener("click", () => {
        if (officialListButton.disabled) return;
        officialListButton.disabled = true;
        officialListButton.classList.add("is-loading");
        officialListButton.querySelector(".official-list-button-label").textContent = "準備中…";
        if (officialListStatus) officialListStatus.textContent = "デッキリストを作成しています…";
        // Let the loading indicator paint before opening the browser print dialog.
        window.setTimeout(async () => {
          try {
            if (!state.deck) throw new Error("デッキ情報を読み込めませんでした。デッキ確認画面を開き直してください。");
            if (officialListStatus) officialListStatus.textContent = "公式PDFを作成しています…";
            window.addEventListener("afterprint", finishOfficialList, { once: true });
            await printOfficialTournamentDeckList(state.deck);
            window.setTimeout(finishOfficialList, 60000);
          } catch (error) {
            console.error("[大会用デッキリスト]", error);
            finishOfficialList();
            if (officialListStatus) officialListStatus.textContent = "出力に失敗しました。";
            alert("大会用デッキリストを開けませんでした。\\n" + (error?.message || String(error)));
          }
        }, 120);
      });
    }
    prepareSearchPanel();
    applySharedIconColumns(readSavedIconColumns(), false);
    void loadGlossaryCache().catch(() => {});
    document.querySelectorAll("[data-close-modal]").forEach(button => {
      button.addEventListener("click", () => {
        const modal = $(button.dataset.closeModal);
        if (modal) modal.style.display = "none";
        document.body.style.overflow = "";
      });
    });
    document.querySelectorAll("[data-screen]").forEach(button => button.addEventListener("click", () => setScreen(button.dataset.screen === "search" ? "search" : "decks")));
    $("deck-mode-button").addEventListener("click", () => setScreen("decks"));
    $("search-mode-button").addEventListener("click", () => setScreen("search"));
    $("home-button").addEventListener("click", () => setScreen("search"));
    $("display-toggle-button").addEventListener("click", () => { const next = window.appState.currentDisplayMode === "list" ? "icon" : "list"; if (window.setDisplayMode) window.setDisplayMode(next); $("icon-column-input").hidden = next !== "icon"; applySharedIconColumns(window.appState.currentIconColumns, false); });
    $("icon-column-input").addEventListener("change", event => {
      const value = applySharedIconColumns(event.target.value, true);
      $("display-settings-status").textContent = "表示列数を" + value + "列に設定しました。";
    });
    $("settings-open-button").addEventListener("click", () => {
      $("menu-panel").hidden = true;
      $("menu-open-button").setAttribute("aria-expanded", "false");
      applySharedIconColumns(window.appState?.currentIconColumns, false);
      $("display-settings-status").textContent = "";
      openModal("display-settings-modal");
    });
    $("a4-layout-open-button").addEventListener("click", () => {
      $("menu-panel").hidden = true;
      $("menu-open-button").setAttribute("aria-expanded", "false");
      $("a4-layout-status").textContent = "デッキファイルを選択してください。";
      $("a4-layout-file").value = "";
      $("a4-layout-preview").replaceChildren();
      $("a4-print-area").replaceChildren();
      $("a4-print-button").disabled = true;
      openModal("a4-layout-modal");
    });
    $("a4-layout-file").addEventListener("change", event => {
      const file = event.target.files?.[0];
      if (file) void loadA4PrintDeck(file);
    });
    $("a4-print-button").addEventListener("click", () => { void printA4Deck(); });
    $("display-settings-form").addEventListener("submit", event => {
      event.preventDefault();
      const value = applySharedIconColumns($("settings-icon-columns").value, true);
      $("icon-column-input").value = String(value);
      $("display-settings-status").textContent = "設定を保存しました。カード一覧は" + value + "列で表示されます。";
    });
    window.addEventListener("storage", event => {
      if (event.key !== ICON_COLUMNS_STORAGE_KEY) return;
      applySharedIconColumns(event.newValue || 5, false);
    });
    $("menu-open-button").addEventListener("click", event => {
      event.stopPropagation();
      const panel = $("menu-panel");
      panel.hidden = !panel.hidden;
      $("menu-open-button").setAttribute("aria-expanded", String(!panel.hidden));
    });
    document.addEventListener("click", event => {
      const panel = $("menu-panel");
      const button = $("menu-open-button");
      if (!panel || panel.hidden) return;
      if (panel.contains(event.target) || button?.contains(event.target)) return;
      panel.hidden = true;
      button?.setAttribute("aria-expanded", "false");
    });
    $("account-open-button").addEventListener("click", () => {
      $("menu-panel").hidden = true;
      openModal("account-modal");
      if (location.protocol === "file:") {
        $("local-auth-notice").hidden = false;
        ["google-signin-button", "email-signin-button", "email-signup-button"].forEach(id => { const button = $(id); if (button) button.disabled = true; });
      }
    });
    $("new-deck-open-button").addEventListener("click", async () => { if (!app()?.isSignedIn()) { $("menu-panel").hidden = false; openModal("account-modal"); return; } try { state.deck = await app().create("新しいデッキ"); state.publicView = false; $("new-deck-panel").hidden = true; setScreen("builder"); $("builder-deck-name").focus(); $("builder-deck-name").select(); } catch (error) { setStatus(error.message || "デッキを作成できませんでした。"); } });
    $("new-deck-cancel-button").addEventListener("click", () => { $("new-deck-panel").hidden = true; });
    $("new-deck-panel").addEventListener("submit", async event => { event.preventDefault(); try { state.deck = await app().create($("new-deck-screen-name").value); state.publicView = false; $("new-deck-screen-name").value = ""; $("new-deck-panel").hidden = true; setScreen("builder"); } catch (error) { setStatus(error.message || "デッキを作成できませんでした。"); } });
    $("deck-tags-open-button").addEventListener("click", async () => { $("menu-panel").hidden = true; openModal("deck-tags-modal"); await refreshTagOptions(); });
    $("deck-tag-form").addEventListener("submit", async event => {
      event.preventDefault();
      const input = $("deck-tag-name");
      const requestedTag = input.value.trim().slice(0, 24);
      const wasAlreadyRegistered = state.registeredTags.some(tag => tag.toLocaleLowerCase("ja-JP") === requestedTag.toLocaleLowerCase("ja-JP"));
      try {
        state.registeredTags = await app().addDeckTag(requestedTag);
        input.value = "";
        await refreshTagOptions();
        $("deck-tag-status").textContent = wasAlreadyRegistered
          ? "このタグはすでに共通一覧に登録されています。"
          : "共通タグとして登録しました。すべての利用者がデッキ編集で選べます。";
      } catch (error) {
        $("deck-tag-status").textContent = error.message || "共通タグを登録できませんでした。";
      }
    });
    $("import-deck-button").addEventListener("click", () => { if (!app()?.isSignedIn()) { setStatus("デッキを読み込むにはログインしてください。"); return; } $("import-deck-file").click(); });
    $("import-deck-file").addEventListener("change", event => { const file = event.target.files?.[0]; if (file) importDeckFile(file); event.target.value = ""; });
    $("import-acg-builder-button").addEventListener("click", () => { if (!app()?.isSignedIn()) { setStatus("デッキを読み込むにはログインしてください。"); return; } $("import-acg-builder-file").click(); });
    $("import-acg-builder-file").addEventListener("change", event => { const file = event.target.files?.[0]; if (file) importDeckFile(file, true); event.target.value = ""; });
    $("my-decks-tab").addEventListener("click", () => { state.tab = "mine"; state.publicView = false; $("my-decks-tab").classList.add("active"); $("public-decks-tab").classList.remove("active"); $("my-decks-tab").setAttribute("aria-selected", "true"); $("public-decks-tab").setAttribute("aria-selected", "false"); refreshDecks(); });
    $("public-decks-tab").addEventListener("click", () => { state.tab = "public"; $("public-decks-tab").classList.add("active"); $("my-decks-tab").classList.remove("active"); $("my-decks-tab").setAttribute("aria-selected", "false"); $("public-decks-tab").setAttribute("aria-selected", "true"); refreshDecks(); });
    $("deck-search").addEventListener("input", () => renderDeckTiles(state.decks)); $("deck-sort-select").addEventListener("change", () => renderDeckTiles(state.decks));
    $("deck-tag-filter-toggle").addEventListener("click", () => {
      const panel = $("deck-tag-filter-panel");
      const expanded = panel.hidden;
      panel.hidden = !expanded;
      $("deck-tag-filter-toggle").setAttribute("aria-expanded", String(expanded));
      if (expanded && !panel.dataset.loaded) { panel.dataset.loaded = "true"; void refreshPublicDeckTagFilters(); }
    });
    $("deck-tag-filter-clear").addEventListener("click", () => {
      $("deck-tag-filter-options").querySelectorAll("button.is-selected").forEach(button => { button.classList.remove("is-selected"); button.setAttribute("aria-pressed", "false"); });
      renderDeckTiles(state.decks);
    });
    $("deck-list-view-toggle").addEventListener("click", () => { state.compact = !state.compact; renderDeckTiles(state.decks); });
    document.querySelectorAll("[data-back]").forEach(button => button.addEventListener("click", () => {
      if (button.dataset.back === "builder" && state.publicView && state.screen === "preview") {
        setScreen("decks");
        return;
      }
      setScreen(button.dataset.back === "builder" ? "builder" : button.dataset.back === "preview" ? "preview" : "decks");
    }));
    const applyBuilderSearch = () => { state.builderQuery = $("builder-search").value; renderBuilderCards(); };
    $("builder-search").addEventListener("input", applyBuilderSearch);
    $("builder-search").addEventListener("keydown", event => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      applyBuilderSearch();
      $("builder-search").blur();
    });
    $("builder-sort-select").addEventListener("change", applyBuilderSearch);
    $("reset-button").addEventListener("click", () => {
      if (state.screen === "builder") {
        state.builderQuery = "";
        $("builder-search").value = "";
      }
    }, true);
    window.addEventListener("animaldeck:searchresultschange", () => { if (state.screen === "builder") renderBuilderCards(); });
    $("builder-load-more").addEventListener("click", () => { state.cardLimit += 120; renderBuilderCards(); });
    $("builder-filter-button").addEventListener("click", () => openModal("search-modal"));
    $("builder-grid-button").addEventListener("click", () => { state.compact = !state.compact; renderBuilderCards(); });
    $("detail-add-to-deck-button").addEventListener("click", () => {
      if (state.screen === "builder" && !state.publicView && state.pendingCard) {
        addCard(state.pendingCard);
      }
    });
    const selectedDeckTags = () => readTagChecks("builder-deck-tag-options");
    $("main-pile-tab").addEventListener("click", () => setBuilderPile("main"));
    $("territory-pile-tab").addEventListener("click", () => setBuilderPile("territory"));
    $("reserve-pile-tab").addEventListener("click", () => setBuilderPile("reserve"));
    [["main-pile-tab","main"],["territory-pile-tab","territory"],["reserve-pile-tab","reserve"]].forEach(([id,pile]) => {
      const tab=$(id); if(!tab) return;
      const canAccept = () => {
        if (!state.dragKind) return false;
        if (state.dragKind === "search" && state.dragSearchItem) {
          const isTerritory = Boolean(state.dragSearchItem.territory_id);
          return isTerritory ? ["territory","reserve"].includes(pile) : ["main","reserve"].includes(pile);
        }
        if (state.dragKind === "deck" && state.dragItemId != null) {
          const src = state.dragPile || state.pile;
          return src === pile || (["main","reserve"].includes(src) && ["main","reserve"].includes(pile));
        }
        return false;
      };
      const highlight = e => {
        if (state.publicView || !canAccept()) return;
        e.preventDefault();
        tab.classList.add("is-drag-target");
        tab.setAttribute("aria-dropeffect","move");
      };
      tab.addEventListener("dragenter",highlight);
      tab.addEventListener("dragover",highlight);
      tab.addEventListener("dragleave",e=>{if(!tab.contains(e.relatedTarget)){tab.classList.remove("is-drag-target");tab.removeAttribute("aria-dropeffect");}});
      tab.addEventListener("drop",e=>{
        if (state.publicView || !canAccept()) return;
        e.preventDefault();
        tab.classList.remove("is-drag-target");
        tab.removeAttribute("aria-dropeffect");
        if(state.dragKind==="search"&&state.dragSearchItem){
          state.ignoreRemoveUntil=Date.now()+500;
          void addCardToPile(state.dragSearchItem,pile);
          return;
        }
        if(state.dragKind==="deck"&&state.dragItemId!=null){
          const src=state.dragPile||state.pile,id=state.dragItemId;
          if(src===pile)return;
          state.ignoreRemoveUntil=Date.now()+500;
          void moveCardBetweenPiles(id,src,pile,null);
        }
      });
    });
    $("deck-order-buttons").addEventListener("click", event => {
      const button = event.target.closest("button[data-sort-field]");
      if (!button || state.publicView) return;
      const field = button.dataset.sortField;
      // 「タイプ順」は指定されたゲーム上の固定順を降順で使う。
      const direction = field === "type"
        ? "desc"
        : (state.lastSortField === field && state.lastSortDirection === "asc" ? "desc" : "asc");
      state.lastSortField = field;
      state.lastSortDirection = direction;
      button.textContent = ({id:"ID",name:"名前",type:"タイプ",species:"種属",cost:"コスト",atk:"ATK",def:"DEF"})[field] + (direction === "asc" ? "↑" : "↓");
      void sortCurrentDeckPile(field + "-" + direction);
    });
    // Keep deck tabs responsive even when the dragged element is a nested child.
    document.addEventListener("dragover", event => {
      const tab = event.target?.closest?.(".deck-pile-tabs button");
      if (!tab || state.publicView || !state.dragKind) return;
      const pile = tab.id === "main-pile-tab" ? "main" : tab.id === "territory-pile-tab" ? "territory" : tab.id === "reserve-pile-tab" ? "reserve" : null;
      if (!pile) return;
      let valid = false;
      if (state.dragKind === "search" && state.dragSearchItem) {
        valid = Boolean(state.dragSearchItem.territory_id) ? ["territory","reserve"].includes(pile) : ["main","reserve"].includes(pile);
      } else if (state.dragKind === "deck" && state.dragItemId != null) {
        const source = state.dragPile || state.pile;
        valid = source === pile || (["main","reserve"].includes(source) && ["main","reserve"].includes(pile));
      }
      if (valid) { event.preventDefault(); document.querySelectorAll(".deck-pile-tabs button.is-drag-target").forEach(el => { if (el !== tab) { el.classList.remove("is-drag-target"); el.removeAttribute("aria-dropeffect"); } }); tab.classList.add("is-drag-target"); tab.setAttribute("aria-dropeffect","move"); }
    }, true);
    document.addEventListener("drop", event => {
      const tab = event.target?.closest?.(".deck-pile-tabs button");
      if (!tab || state.publicView || !state.dragKind) return;
      const pile = tab.id === "main-pile-tab" ? "main" : tab.id === "territory-pile-tab" ? "territory" : tab.id === "reserve-pile-tab" ? "reserve" : null;
      if (!pile) return;
      tab.classList.remove("is-drag-target");
      tab.removeAttribute("aria-dropeffect");
    });
    $("builder-edit-tags-button").addEventListener("click", () => { renderTagOptions("builder-deck-tag-options", state.deck?.tags || [], state.publicView); $("builder-deck-tag-editor").hidden = false; });
    $("builder-cancel-tags-button").addEventListener("click", () => { renderTagOptions("builder-deck-tag-options", state.deck?.tags || [], state.publicView); $("builder-deck-tag-editor").hidden = true; });
    $("builder-apply-tags-button").addEventListener("click", () => {
      state.deck.tags = readTagChecks("builder-deck-tag-options");
      writeDeckSettingsDraft(state.deck?.id, $("builder-deck-description").value, state.deck.tags);
      renderDeckTagSummary(state.deck.tags);
      $("builder-deck-tag-editor").hidden = true;
    });
    $("builder-save-settings-button").addEventListener("click", async () => {
      try {
        state.deck = await app().updateSettings($("builder-deck-name").value, state.deck.isPublic, selectedDeckTags(), $("builder-deck-description").value);
        clearDeckSettingsDraft(state.deck?.id);
        setScreen("decks");
      } catch (error) { alert(error.message); }
    });
    $("builder-visibility-button").addEventListener("click", async () => {
      const makePublic = !state.deck.isPublic;
      if (makePublic && !confirm("このデッキとカード一覧を、ほかの利用者に公開しますか？")) return;
      try {
        state.deck = await app().updateSettings($("builder-deck-name").value, makePublic, selectedDeckTags(), $("builder-deck-description").value);
        clearDeckSettingsDraft(state.deck?.id);
        renderBuilder();
      } catch (error) { alert(error.message); }
    });
    $("save-deck-button").addEventListener("click", async () => {
      try {
        state.deck = await app().updateSettings($("builder-deck-name").value, state.deck.isPublic, selectedDeckTags(), $("builder-deck-description").value);
        clearDeckSettingsDraft(state.deck?.id);
        setScreen("decks");
      } catch (error) { alert(error.message); }
    });
    $("delete-current-deck").addEventListener("click", async () => { if (!confirm(`「${state.deck?.name}」を削除します。この操作は取り消せません。`)) return; try { await app().deleteCurrent(); state.deck = null; setScreen("decks"); } catch (error) { alert(error.message); } });
    $("builder-deck-description").addEventListener("input", event => {
      $("builder-description-count").textContent = String(event.target.value.length);
      writeDeckSettingsDraft(state.deck?.id, event.target.value, selectedDeckTags());
    });
    $("preview-deck-button").addEventListener("click", () => setScreen("preview"));
     $("preview-copy-button").addEventListener("click", async () => {
       if (!app()?.isSignedIn()) {
         $("menu-panel").hidden = false;
         openModal("account-modal");
         return;
       }
       if (!state.publicView || state.deck?.isPublic !== true) {
         alert("公開デッキの確認画面からコピーしてください。");
         return;
       }
       const button = $("preview-copy-button");
       button.disabled = true;
       try {
         const copied = await app().copyPublicDeck();
         state.deck = copied;
         state.publicView = false;
         state.tab = "mine";
         setScreen("builder");
         $("builder-deck-name").focus();
         $("builder-deck-name").select();
         setStatus("デッキをコピーしました。マイデッキとして編集できます。");
       } catch (error) {
         alert(error.message || "デッキをコピーできませんでした。");
       } finally {
         button.disabled = false;
       }
     });

    $("print-deck-button").addEventListener("click", () => {
      document.body.classList.add("printing-deck-summary");
      const clearPrintMode = () => document.body.classList.remove("printing-deck-summary");
      window.addEventListener("afterprint", clearPrintMode, { once: true });
      window.setTimeout(clearPrintMode, 60000);
      window.print();
    });
    $("export-deck-button").addEventListener("click", () => exportDeck(state.deck)); $("preview-export-button").addEventListener("click", () => exportDeck(state.deck)); $("preview-image-export-button").addEventListener("click", () => openDeckImageExportChooser(state.deck)); $("export-acg-builder-button")?.addEventListener("click", () => exportAcgBuilderDeck(state.deck));
    $("deck-export-format-close").addEventListener("click", () => { $("deck-export-format-modal").hidden = true; $("deck-export-format-modal").setAttribute("aria-hidden", "true"); });
    $("deck-export-png-button").addEventListener("click", () => { $("deck-export-format-modal").hidden = true; $("deck-export-format-modal").setAttribute("aria-hidden", "true"); void startDeckPngExport(state.deck); }); $("deck-export-pdf-button").addEventListener("click", () => { $("deck-export-format-modal").hidden = true; $("deck-export-format-modal").setAttribute("aria-hidden", "true"); startDeckPdfExport(state.deck); });
    
    $("preview-view-toggle").addEventListener("click", () => { state.previewText = !state.previewText; $("preview-view-toggle").textContent = state.previewText ? "カード表示" : "文字一覧"; renderPreview(); });
    $("preview-expand-copies").addEventListener("change", renderPreview);
    $("draw-hand-button").addEventListener("click", () => { resetDraw(); setScreen("draw"); });
    $("preview-solo-play-button").addEventListener("click", () => {
      const deck = state.deck;
      if (!deck) {
        alert("デッキ情報を読み込めませんでした。デッキ確認画面を開き直してください。");
        return;
      }
      const transfer = {
        version: 1,
        createdAt: Date.now(),
        deckId: String(deck.id || ""),
        name: String(deck.name || "デッキ"),
        cards: deckCards(deck).map(card => ({ ...card })),
        territoryCards: territoryCards(deck).map(card => ({ ...card })),
        reserveCards: reserveCards(deck).map(card => ({ ...card }))
      };
      try {
        localStorage.setItem("animalDeckBuilder.soloPlayTransfer:v1", JSON.stringify(transfer));
        window.location.href = "solo-play.html?fromDeck=1";
      } catch (error) {
        alert("1人回し画面へデッキを渡せませんでした。ブラウザーの保存容量を確認してください。");
        console.error("[1人回しデッキ受け渡し]", error);
      }
    });
    $("analyze-deck-button").addEventListener("click", () => setScreen("analysis"));
    $("draw-reset-button").addEventListener("click", () => { resetDraw(); renderDraw(); });
    $("draw-main-button").addEventListener("click", drawOneMain);
    $("draw-territory-button").addEventListener("click", drawOneTerritory);
    $("glossary-open-button").addEventListener("click", () => { $("menu-panel").hidden = true; void loadGlossaryCache(); setScreen("glossary"); });
    $("glossary-search").addEventListener("input", renderGlossaryList);
    $("glossary-form").addEventListener("submit", saveGlossaryForm);
    $("glossary-cancel-button").addEventListener("click", () => { resetGlossaryForm(); setGlossaryStatus(""); });
    window.addEventListener("animaldeck:authchange", () => {
      refreshTagOptions();
      if ($("deck-tag-filter-panel")?.dataset.loaded) void refreshPublicDeckTagFilters();
      if (pendingScreenRestore && !screenRestoreAttempted) void restoreScreenState();
      else if (state.screen === "decks") refreshDecks();
      void restoreUrlRoute();
    });
    // Restore simple screens immediately; deck screens wait until Firebase resolves sign-in state.
    if (pendingScreenRestore && ["search", "decks"].includes(pendingScreenRestore.screen)) {
      void restoreScreenState();
    }
  });
})();
