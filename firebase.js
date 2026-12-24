import { initializeApp } from "https://www.gstatic.com/firebasejs/13.0.0/firebase-app.js";
import {
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-auth.js";
import {
  collection,
  deleteField,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  limit,
  query,
  serverTimestamp,
  startAfter,
  setDoc,
  updateDoc,
  where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/13.0.0/firebase-firestore.js";

/*
  Firebase project configuration.
  These browser settings identify the Firebase project; Firestore rules
  provide the actual protection for user data.
*/
const firebaseConfig = {
  apiKey: "AIzaSyBx56x3h9_VGWTxGnKPom3tVh-vO3f3PQk",
  authDomain: "animal-card-game-ee36b.firebaseapp.com",
  projectId: "animal-card-game-ee36b",
  storageBucket: "animal-card-game-ee36b.firebasestorage.app",
  messagingSenderId: "704030396662",
  appId: "1:704030396662:web:2e28d6cb4db7efbadd5cd7"
};

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);

let signedInUser = null;
let selectedDeckId = "";
let selectedDeck = null;

// 同じ画面内でのFirestore重複読み込みを抑える短時間キャッシュ。
// タブを閉じると消え、公開デッキは最大30秒、タグ一覧は最大60秒で更新されます。
let publicDeckCache = null;
let publicDeckCacheAt = 0;
let publicDeckPromise = null;
let publicDeckCursor = null;
let publicDeckHasMore = true;
let ownedDeckCursor = null;
let ownedDeckHasMore = true;
const DECK_PAGE_SIZE = 50;
let deckTagCache = null;
let deckTagCacheAt = 0;
let deckTagPromise = null;
const PUBLIC_DECK_CACHE_TTL_MS = 30 * 1000;
const DECK_TAG_CACHE_TTL_MS = 60 * 1000;

function invalidatePublicDeckCache() {
  publicDeckCache = null;
  publicDeckCacheAt = 0;
  publicDeckCursor = null;
  publicDeckHasMore = true;
  publicDeckPromise = null;
  ownedDeckCursor = null;
  ownedDeckHasMore = true;
}

function invalidateDeckTagCache() {
  deckTagCache = null;
  deckTagCacheAt = 0;
}

const byId = id => document.getElementById(id);

function normalizeTags(tags) {
  return [...new Set((Array.isArray(tags) ? tags : []).map(tag => String(tag).trim()).filter(Boolean))]
    .slice(0, 12)
    .map(tag => tag.slice(0, 24));
}

function normalizeSharedDeckTags(tags) {
  const unique = new Map();
  (Array.isArray(tags) ? tags : []).forEach(value => {
    const tag = String(value || "").trim().slice(0, 24);
    const key = tag.toLocaleLowerCase("ja-JP");
    if (tag && !unique.has(key)) unique.set(key, tag);
  });
  return [...unique.values()].sort((a, b) => a.localeCompare(b, "ja"));
}

function sharedDeckTagDocumentId(value) {
  return "tag-" + encodeURIComponent(String(value || "").trim().toLocaleLowerCase("ja-JP"));
}

function sharedDeckTagDocument(value) {
  const tag = String(value || "").trim().slice(0, 24);
  return {
    name: tag,
    normalized: tag.toLocaleLowerCase("ja-JP"),
    createdAt: serverTimestamp(),
    createdByUid: signedInUser.uid
  };
}

function validateTerritoryDeckCards(cards) {
  const list = Array.isArray(cards) ? cards : [];
  const total = list.reduce((sum, card) => sum + Math.max(1, Number(card?.quantity) || 1), 0);
  const territoryData = window.appState?.allTerritories || [];
  const countsByName = new Map();
  for (const card of list) {
    const rawId = String(card?.itemId || card?.territory_id || "").replace(/^territory:/, "");
    const item = territoryData.find(candidate => String(candidate.territory_id) === rawId);
    const name = String(item?.territory_name || card?.name || rawId).trim();
    const speciesText = String(item?.species ?? card?.species ?? "").trim();
    const speciesValues = speciesText.split(/[,、|｜]/).map(value => value.trim());
    const isBasic = speciesValues.includes("基礎");
    if (isBasic) continue;

    const key = name.toLocaleLowerCase("ja-JP");
    countsByName.set(key, (countsByName.get(key) || 0) + Math.max(1, Number(card?.quantity) || 1));
    if (countsByName.get(key) > 4) {
      throw new Error("種属が「基礎」ではない領土カードは、同じカード名を最大4枚までしか入れられません（「" + name + "」）。");
    }
  }
}

function getTerritoryCardDetails(card) {
  const rawId = String(card?.itemId || card?.territory_id || "").replace(/^territory:/, "");
  const territoryData = window.appState?.allTerritories || [];
  const item = territoryData.find(candidate => String(candidate.territory_id) === rawId);
  const name = String(item?.territory_name || card?.territory_name || card?.name || rawId).trim();
  const speciesText = String(item?.species ?? card?.species ?? "").trim();
  const speciesValues = speciesText.split(/[,、|｜]/).map(value => value.trim());
  return { name, isBasic: speciesValues.includes("基礎") };
}

function territoryDeckLimitStatus(cards) {
  const list = Array.isArray(cards) ? cards : [];
  const total = list.reduce((sum, card) => sum + Math.max(1, Number(card?.quantity) || 1), 0);
  const byName = new Map();
  list.forEach(card => {
    const info = getTerritoryCardDetails(card);
    if (!info.name || info.isBasic) return;
    const key = info.name.toLocaleLowerCase("ja-JP");
    const entry = byName.get(key) || { name: info.name, quantity: 0 };
    entry.quantity += Math.max(1, Number(card?.quantity) || 1);
    byName.set(key, entry);
  });
  return { total, byName };
}

function canAddTerritoryCardToList(item, cards) {
  const status = territoryDeckLimitStatus(cards);
  const info = getTerritoryCardDetails({
    itemId: item?.territory_id || item?.card_id || item?.id,
    territory_id: item?.territory_id,
    territory_name: item?.territory_name,
    name: item?.territory_name || item?.card_name || item?.name,
    species: item?.species
  });
  if (info.isBasic) return true;
  const currentCount = status.byName.get(info.name.toLocaleLowerCase("ja-JP"))?.quantity || 0;
  return currentCount < 4;
}

function deckContentRef(deckId) { return doc(db, "decks", String(deckId), "content", "data"); }
function deckContentFrom(deck) {
  return { cards: Array.isArray(deck.cards) ? deck.cards : [], territoryCards: Array.isArray(deck.territoryCards) ? deck.territoryCards : [], reserveCards: Array.isArray(deck.reserveCards) ? deck.reserveCards : [], considerationCards: Array.isArray(deck.considerationCards) ? deck.considerationCards : [] };
}
function deckSummary(data) {
  const main = Array.isArray(data.cards) ? data.cards : [];
  const territory = Array.isArray(data.territoryCards) ? data.territoryCards : [];
  const visible = [...main, ...territory];
  const hasLegacyArrays = ["cards", "territoryCards", "reserveCards", "considerationCards"].some(field => Array.isArray(data[field]));
  const total = cards => cards.reduce((sum, card) => sum + Math.max(1, Number(card?.quantity) || 1), 0);
  return {
    ...data,
    totalCardCount: hasLegacyArrays || !Number.isFinite(Number(data.totalCardCount)) ? total(main) + total(territory) : Number(data.totalCardCount),
    cardTypeCount: hasLegacyArrays || !Number.isFinite(Number(data.cardTypeCount)) ? visible.length : Number(data.cardTypeCount),
    coverItemId: hasLegacyArrays || typeof data.coverItemId !== "string" ? String(visible.find(card => card?.itemId)?.itemId || "") : data.coverItemId
  };
}
function deckSummaryFields(deck) {
  const content = deckContentFrom(deck);
  const visible = [...content.cards, ...content.territoryCards];
  const total = cards => cards.reduce((sum, card) => sum + Math.max(1, Number(card?.quantity) || 1), 0);
  return { contentVersion: 2, totalCardCount: total(content.cards) + total(content.territoryCards), cardTypeCount: visible.length, coverItemId: String(visible.find(card => card?.itemId)?.itemId || "") };
}
async function readDeckWithContent(deckId, snapshot) {
  if (!snapshot?.exists()) return null;
  const metadata = snapshot.data();
  const contentSnapshot = await getDoc(deckContentRef(deckId));
  const content = contentSnapshot.exists() ? contentSnapshot.data() : {};
  // Prefer legacy arrays still present on the parent document. An older open
  // client may have saved one pile before it refreshed to the split format.
  return deckSummary({ id: snapshot.id, ...content, ...metadata });
}
async function writeDeckContent(deckId, nextDeck, metadataChanges = {}) {
  const content = deckContentFrom(nextDeck);
  const batch = writeBatch(db);
  batch.set(deckContentRef(deckId), content);
  batch.update(doc(db, "decks", deckId), { ...metadataChanges, ...deckSummaryFields(nextDeck), cards: deleteField(), territoryCards: deleteField(), reserveCards: deleteField(), considerationCards: deleteField(), updatedAt: serverTimestamp() });
  await batch.commit();
  invalidatePublicDeckCache();
  return { ...nextDeck, ...content, ...metadataChanges, ...deckSummaryFields(nextDeck) };
}
async function createSplitDeck(data, contentData = {}) {
  const ref = doc(collection(db, "decks"));
  const content = deckContentFrom(contentData);
  const batch = writeBatch(db);
  batch.set(ref, { ...data, ...deckSummaryFields(content), createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  batch.set(deckContentRef(ref.id), content);
  await batch.commit();
  invalidatePublicDeckCache();
  return ref;
}

function setStatus(elementId, message) {
  const element = byId(elementId);
  if (element) element.textContent = message;
}

function showModal(id) {
  const modal = byId(id);
  if (modal) modal.style.display = "block";
}

function hideModal(id) {
  const modal = byId(id);
  if (modal) modal.style.display = "none";
}

function readableError(error) {
  const messages = {
    "auth/email-already-in-use": "このメールアドレスは登録済みです。ログインをお試しください。",
    "auth/invalid-email": "メールアドレスの形式を確認してください。",
    "auth/weak-password": "パスワードを見直してください。",
    "auth/invalid-credential": "メールアドレスまたはパスワードを確認してください。",
    "auth/popup-closed-by-user": "Googleログインをキャンセルしました。",
    "auth/unauthorized-domain": "このサイトのドメインがFirebaseで許可されていません。FirebaseのAuthentication設定で許可が必要です。",
    "permission-denied": "Firestoreのアクセスが拒否されました。Firebaseのルール設定を確認してください。"
  };
  if (!error?.code && error?.message) return error.message;
  return messages[error?.code] || `処理に失敗しました。時間をおいて再度お試しください。 (${error?.code || "エラー"})`;
}

async function runAuthAction(action, successMessage = "ログインしました。") {
  setStatus("account-status", "処理中です……");
  try {
    if (location.protocol === "file:") {
      throw new Error("このローカルファイルではFirebaseログインを使えません。GitHub Pages上のサイトを開いてログインしてください。");
    }
    await action();
    setStatus("account-status", successMessage);
  } catch (error) {
    setStatus("account-status", readableError(error));
  }
}

byId("account-open-button")?.addEventListener("click", () => showModal("account-modal"));
byId("deck-open-button")?.addEventListener("click", async () => {
  showModal("deck-modal");
  if (signedInUser) await loadOwnedDecks();
  await loadPublicDecks();
});

document.querySelectorAll("[data-close-modal]").forEach(button => {
  button.addEventListener("click", () => hideModal(button.dataset.closeModal));
});

document.querySelectorAll(".feature-modal").forEach(modal => {
  modal.addEventListener("click", event => {
    if (event.target === modal) hideModal(modal.id);
  });
});

byId("email-signin-button")?.addEventListener("click", () => {
  const email = byId("account-email").value.trim();
  const password = byId("account-password").value;
  runAuthAction(() => signInWithEmailAndPassword(auth, email, password));
});

byId("email-signup-button")?.addEventListener("click", () => {
  const email = byId("account-email").value.trim();
  const password = byId("account-password").value;
  runAuthAction(() => createUserWithEmailAndPassword(auth, email, password));
});

byId("google-signin-button")?.addEventListener("click", () => {
  runAuthAction(() => signInWithPopup(auth, new GoogleAuthProvider()));
});

byId("signout-button")?.addEventListener("click", () => {
  runAuthAction(() => signOut(auth), "ログアウトしました。");
});

onAuthStateChanged(auth, async user => {
  signedInUser = user;
  const accountButton = byId("account-open-button");
  if (accountButton) accountButton.textContent = user ? "ログイン中" : "ログイン";
  byId("signout-button").hidden = !user;
  byId("email-signin-button").hidden = Boolean(user);
  byId("email-signup-button").hidden = Boolean(user);
  byId("google-signin-button").hidden = Boolean(user);
  byId("deck-editor").hidden = !user;
  byId("deck-login-hint").hidden = Boolean(user);
  if (user) {
    setStatus("account-status", `ログイン中：${user.displayName || user.email || "ユーザー"}`);
    byId("menu-account-status")?.replaceChildren(document.createTextNode(user.displayName || user.email || "ログイン中"));
    await loadOwnedDecks();
  } else {
    selectedDeckId = "";
    selectedDeck = null;
    byId("owned-deck-select").innerHTML = '<option value="">デッキを選択してください</option>';
    byId("selected-deck-editor").hidden = true;
    updateAddCardButton();
    setStatus("menu-account-status", "ログインしていません");
  }
  window.dispatchEvent(new CustomEvent("animaldeck:authchange", { detail: { signedIn: Boolean(user) } }));
});

async function loadOwnedDecks() {
  if (!signedInUser) return;
  setStatus("deck-status", "自分のデッキを読み込んでいます……");
  try {
    const deckQuery = query(
      collection(db, "decks"),
      where("ownerUid", "==", signedInUser.uid)
    );
    const snapshot = await getDocs(deckQuery);
    const select = byId("owned-deck-select");
    select.replaceChildren(new Option("デッキを選択してください", ""));
    snapshot.forEach(deckDoc => {
      const data = deckDoc.data();
      select.add(new Option(data.name || "名前のないデッキ", deckDoc.id));
    });
    if (selectedDeckId && snapshot.docs.some(deckDoc => deckDoc.id === selectedDeckId)) {
      select.value = selectedDeckId;
      await loadSelectedDeck(selectedDeckId);
    } else {
      selectedDeckId = "";
      selectedDeck = null;
      byId("selected-deck-editor").hidden = true;
      updateAddCardButton();
    }
    setStatus("deck-status", snapshot.empty ? "まだデッキがありません。名前を入力して作成できます。" : "自分のデッキを読み込みました。");
  } catch (error) {
    setStatus("deck-status", readableError(error));
  }
}

byId("create-deck-button")?.addEventListener("click", async () => {
  if (!signedInUser) return;
  const name = byId("new-deck-name").value.trim();
  if (!name) {
    setStatus("deck-status", "デッキ名を入力してください。");
    return;
  }
  try {
    const deckRef = await createSplitDeck({
      ownerUid: signedInUser.uid,
      ownerName: String(signedInUser.displayName || "プレイヤー").slice(0, 50),
      name,
      isPublic: false
    }, { cards: [] });
    invalidatePublicDeckCache();
    byId("new-deck-name").value = "";
    selectedDeckId = deckRef.id;
    await loadOwnedDecks();
    setStatus("deck-status", "非公開デッキを作成しました。");
  } catch (error) {
    setStatus("deck-status", readableError(error));
  }
});

byId("owned-deck-select")?.addEventListener("change", event => {
  if (event.target.value) loadSelectedDeck(event.target.value);
  else {
    selectedDeckId = "";
    selectedDeck = null;
    byId("selected-deck-editor").hidden = true;
    updateAddCardButton();
  }
});

async function loadSelectedDeck(deckId) {
  if (!signedInUser) return;
  try {
    const snapshot = await getDoc(doc(db, "decks", deckId));
    if (!snapshot.exists() || snapshot.data().ownerUid !== signedInUser.uid) {
      throw new Error("permission-denied");
    }
    const loadedDeck = await readDeckWithContent(snapshot.id, snapshot);
    selectedDeckId = snapshot.id;
    selectedDeck = loadedDeck;
    byId("selected-deck-name").value = selectedDeck.name || "";
    byId("selected-deck-visibility").value = selectedDeck.isPublic ? "public" : "private";
    byId("selected-deck-editor").hidden = false;
    renderOwnedDeckCards();
    updateAddCardButton();
    setStatus("deck-status", `「${selectedDeck.name}」を選択中です。`);
  } catch (error) {
    setStatus("deck-status", readableError(error));
  }
}

byId("save-deck-settings-button")?.addEventListener("click", async () => {
  if (!selectedDeckId || !selectedDeck || !signedInUser) return;
  const name = byId("selected-deck-name").value.trim();
  if (!name) {
    setStatus("deck-status", "デッキ名を入力してください。");
    return;
  }
  try {
    selectedDeck = await writeDeckContent(selectedDeckId, {
      ...selectedDeck,
      name,
      isPublic: byId("selected-deck-visibility").value === "public"
    }, {
      name,
      isPublic: byId("selected-deck-visibility").value === "public"
    });
    await loadOwnedDecks();
    setStatus("deck-status", selectedDeck.isPublic ? "デッキを公開しました。" : "デッキを非公開にしました。");
  } catch (error) {
    setStatus("deck-status", readableError(error));
  }
});

byId("delete-deck-button")?.addEventListener("click", async () => {
  if (!selectedDeckId || !signedInUser) return;
  if (!window.confirm("このデッキを削除します。よろしいですか？")) return;
  try {
    const batch = writeBatch(db);
    batch.delete(doc(db, "decks", selectedDeckId));
    batch.delete(deckContentRef(selectedDeckId));
    await batch.commit();
    invalidatePublicDeckCache();
    selectedDeckId = "";
    selectedDeck = null;
    await loadOwnedDecks();
    setStatus("deck-status", "デッキを削除しました。");
  } catch (error) {
    setStatus("deck-status", readableError(error));
  }
});

function updateAddCardButton() {
  const button = byId("add-card-to-deck-button");
  if (button) button.disabled = !(signedInUser && selectedDeckId && selectedDeck);
}

async function saveDeckCards(cards, successMessage) {
  try {
    selectedDeck = await writeDeckContent(selectedDeckId, { ...selectedDeck, cards });
    renderOwnedDeckCards();
    setStatus("deck-status", successMessage);
  } catch (error) {
    setStatus("deck-status", readableError(error));
    await loadSelectedDeck(selectedDeckId);
  }
}

function renderOwnedDeckCards() {
  const list = byId("deck-card-list");
  list.replaceChildren();
  (selectedDeck?.cards || []).forEach((card, index) => {
    const item = document.createElement("li");
    item.append(document.createTextNode(`${card.name || "カード"} × ${card.quantity || 1}`));
    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.textContent = "1枚減らす";
    removeButton.addEventListener("click", () => {
      const cards = [...selectedDeck.cards];
      const quantity = Number(cards[index].quantity || 1);
      if (quantity <= 1) cards.splice(index, 1);
      else cards[index] = { ...cards[index], quantity: quantity - 1 };
      saveDeckCards(cards, "デッキを更新しました。");
    });
    item.append(removeButton);
    list.append(item);
  });
  if (!list.childElementCount) {
    const empty = document.createElement("li");
    empty.textContent = "カードはまだ入っていません。カード詳細から追加できます。";
    list.append(empty);
  }
}

byId("refresh-public-decks-button")?.addEventListener("click", loadPublicDecks);

async function loadPublicDecks() {
  setStatus("deck-status", "公開デッキを読み込んでいます……");
  try {
    const publicQuery = query(
      collection(db, "decks"),
      where("isPublic", "==", true),
      limit(30)
    );
    const snapshot = await getDocs(publicQuery);
    const list = byId("public-deck-list");
    list.replaceChildren();
    const decks = snapshot.docs.map(deckDoc => ({ id: deckDoc.id, ...deckDoc.data() }));
    decks.sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
    decks.forEach(data => {
      const item = document.createElement("li");
      const total = Number.isFinite(Number(data.totalCardCount))
        ? Number(data.totalCardCount)
        : (Array.isArray(data.cards) ? data.cards : []).reduce((sum, card) => sum + Math.max(1, Number(card.quantity) || 1), 0);
      item.textContent = `${data.name || "名前のないデッキ"}（${data.ownerName || "プレイヤー"}）・${total}枚`;
      list.append(item);
    });
    if (snapshot.empty) {
      const empty = document.createElement("li");
      empty.textContent = "公開デッキはまだありません。";
      list.append(empty);
    }
    setStatus("deck-status", "公開デッキを読み込みました。");
  } catch (error) {
    setStatus("deck-status", readableError(error));
  }
}

/*
  ACGビルダーJSON互換マッピング。
  数値ID→カード番号の規則は、公開されている acg_solo の
  idToCardNoMain / idToCardNoTerr の実装に基づく。
  未確認のIDは推測で変換せず、エラーとして報告する。
*/
window.acgBuilderJsonCompat = {
  idToCardNo(id, pile = "main") {
    const n = Number(id);
    if (!Number.isInteger(n)) return null;
    if (pile === "territory") {
      if (8001 <= n && n <= 8018) return "RYO-" + String(n - 8000).padStart(3, "0");
      return null;
    }
    if (n === 9028) return "BP1-080";
    if (1 <= n && n <= 164) return "ACG-" + String(n).padStart(3, "0");
    if (5001 <= n && n <= 5079) return "BP1-" + String(n - 5000).padStart(3, "0");
    if (5101 <= n && n <= 5180) return "BP2-" + String(n - 5100).padStart(3, "0");
    if (5201 <= n && n <= 5280) return "BP3-" + String(n - 5200).padStart(3, "0");
    if (5301 <= n && n <= 5380) return "BP4-" + String(n - 5300).padStart(3, "0");
    if (5401 <= n && n <= 5480) return "BP5-" + String(n - 5400).padStart(3, "0");
    if (5501 <= n && n <= 5580) return "BP6-" + String(n - 5500).padStart(3, "0");
    return null;
  },
  cardNoToId(cardNo, pile = "main") {
    const value = String(cardNo || "").trim().toUpperCase().replace(/[‐‑‒–—−]/g, "-");
    let match;
    if (pile === "territory") {
      match = value.match(/^RYO-(\d{1,3})$/);
      if (match && Number(match[1]) >= 1 && Number(match[1]) <= 18) return 8000 + Number(match[1]);
      return null;
    }
    match = value.match(/^ACG-(\d{1,3})$/);
    if (match && Number(match[1]) >= 1 && Number(match[1]) <= 164) return Number(match[1]);
    match = value.match(/^BP1-(\d{1,3})$/);
    if (match && Number(match[1]) >= 1 && Number(match[1]) <= 79) return 5000 + Number(match[1]);
    if (value === "BP1-080") return 9028;
    match = value.match(/^BP2-(\d{1,3})$/);
    if (match && Number(match[1]) >= 1 && Number(match[1]) <= 80) return 5100 + Number(match[1]);
    match = value.match(/^BP3-(\d{1,3})$/);
    if (match && Number(match[1]) >= 1 && Number(match[1]) <= 80) return 5200 + Number(match[1]);
    match = value.match(/^BP4-(\d{1,3})$/);
    if (match && Number(match[1]) >= 1 && Number(match[1]) <= 80) return 5300 + Number(match[1]);
    match = value.match(/^BP5-(\d{1,3})$/);
    if (match && Number(match[1]) >= 1 && Number(match[1]) <= 80) return 5400 + Number(match[1]);
    match = value.match(/^BP6-(\d{1,3})$/);
    if (match && Number(match[1]) >= 1 && Number(match[1]) <= 80) return 5500 + Number(match[1]);
    return null;
  },
  findCardByNo(cardNo, pile = "main") {
    const list = pile === "territory" ? (window.appState?.allTerritories || []) : (window.appState?.allCards || []);
    const keys = pile === "territory"
      ? ["territory_card_number", "territory_number", "card_number", "card_no", "cardNumber", "cardNo", "カードナンバー", "territory_id"]
      : ["card_number", "card_no", "cardNumber", "cardNo", "カードナンバー", "card_id"];
    const normalize = value => String(value ?? "").trim().toUpperCase().replace(/[‐‑‒–—−]/g, "-");
    return list.find(item => keys.some(key => normalize(item?.[key]) === normalize(cardNo))) || null;
  },
  getCardNo(item, pile = "main") {
    const keys = pile === "territory"
      ? ["territory_card_number", "territory_number", "card_number", "card_no", "cardNumber", "cardNo", "カードナンバー", "territory_id"]
      : ["card_number", "card_no", "cardNumber", "cardNo", "カードナンバー", "card_id"];
    for (const key of keys) {
      const value = String(item?.[key] ?? "").trim();
      if (this.cardNoToId(value, pile) != null) return value.toUpperCase().replace(/[‐‑‒–—−]/g, "-");
    }
    return null;
  }
};

/*
  新しい画面から安全に使うデッキ操作。
  所有権の確認とFirestoreへの保存は、従来どおりサーバールールでも検証されます。
*/
window.animalDeckApp = {
  isSignedIn() {
    return Boolean(signedInUser);
  },
  current() {
    return selectedDeck ? { id: selectedDeckId, ...selectedDeck } : null;
  },
  isOwner() {
    return Boolean(signedInUser && selectedDeck && selectedDeck.ownerUid === signedInUser.uid);
  },
  viewPublic(deck) {
    if (!deck?.id || deck.isPublic !== true) throw new Error("このデッキは公開されていません。");
    selectedDeckId = deck.id;
    selectedDeck = { ...deck };
    return this.current();
  },
  async listOwned(reset = true) {
    if (!signedInUser) return [];
    if (reset) { ownedDeckCursor = null; ownedDeckHasMore = true; this._ownedDeckCache = []; }
    if (!ownedDeckHasMore) return [...(this._ownedDeckCache || [])];
    let ownedQuery = query(collection(db, "decks"), where("ownerUid", "==", signedInUser.uid), limit(DECK_PAGE_SIZE));
    if (ownedDeckCursor) ownedQuery = query(collection(db, "decks"), where("ownerUid", "==", signedInUser.uid), startAfter(ownedDeckCursor), limit(DECK_PAGE_SIZE));
    const snapshot = await getDocs(ownedQuery);
    if (snapshot.docs.length) ownedDeckCursor = snapshot.docs[snapshot.docs.length - 1];
    ownedDeckHasMore = snapshot.docs.length === DECK_PAGE_SIZE;
    const page = snapshot.docs.map(item => deckSummary({ id: item.id, ...item.data() }));
    this._ownedDeckCache = [...(this._ownedDeckCache || []), ...page];
    return [...this._ownedDeckCache].sort((a, b) => (b.updatedAt?.toMillis?.() || 0) - (a.updatedAt?.toMillis?.() || 0));
  },
  hasMoreOwned() { return ownedDeckHasMore; },
  async loadMoreOwned() { return this.listOwned(false); },
  async getPublicById(id) {
    const safeId = String(id || "").trim();
    if (!safeId) return null;
    const snapshot = await getDoc(doc(db, "decks", safeId));
    if (!snapshot.exists() || snapshot.data().isPublic !== true) return null;
    return readDeckWithContent(safeId, snapshot);
  },
  async listPublic(reset = true) {
    if (reset) { publicDeckCursor = null; publicDeckHasMore = true; publicDeckCache = []; publicDeckCacheAt = 0; }
    if (!publicDeckHasMore) return [...(publicDeckCache || [])];
    let publicQuery = query(collection(db, "decks"), where("isPublic", "==", true), limit(DECK_PAGE_SIZE));
    if (publicDeckCursor) publicQuery = query(collection(db, "decks"), where("isPublic", "==", true), startAfter(publicDeckCursor), limit(DECK_PAGE_SIZE));
    publicDeckPromise = (async () => {
      const snapshot = await getDocs(publicQuery);
      if (snapshot.docs.length) publicDeckCursor = snapshot.docs[snapshot.docs.length - 1];
      publicDeckHasMore = snapshot.docs.length === DECK_PAGE_SIZE;
      const page = snapshot.docs.map(item => deckSummary({ id: item.id, ...item.data() }));
      publicDeckCache = [...(publicDeckCache || []), ...page];
      publicDeckCacheAt = Date.now();
      return [...publicDeckCache].sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
    })();
    try { return await publicDeckPromise; }
    finally { publicDeckPromise = null; }
  },
  hasMorePublic() { return publicDeckHasMore; },
  async loadMorePublic() { return this.listPublic(false); },
  async listDeckTags() {
    const now = Date.now();
    if (deckTagCache && now - deckTagCacheAt < DECK_TAG_CACHE_TTL_MS) return [...deckTagCache];
    if (deckTagPromise) return [...await deckTagPromise];

    deckTagPromise = (async () => {
    let snapshot = await getDocs(collection(db, "deckTagCatalog"));
    const knownIds = new Set(snapshot.docs.map(item => item.id));
    let migratedLegacyTags = false;

    // Promote tags from the previous per-user list into the shared catalogue.
    if (signedInUser) {
      const legacySnapshot = await getDoc(doc(db, "users", signedInUser.uid));
      const legacyTags = normalizeTags(legacySnapshot.exists() ? legacySnapshot.data().deckTags : []);
      for (const tag of legacyTags) {
        const tagId = sharedDeckTagDocumentId(tag);
        if (knownIds.has(tagId)) continue;
        await setDoc(doc(db, "deckTagCatalog", tagId), sharedDeckTagDocument(tag));
        knownIds.add(tagId);
        migratedLegacyTags = true;
      }
    }

    if (migratedLegacyTags) snapshot = await getDocs(collection(db, "deckTagCatalog"));
    return normalizeSharedDeckTags(snapshot.docs.filter(item => item.data().deleted !== true).map(item => item.data().name));
    })();

    try {
      const tags = await deckTagPromise;
      deckTagCache = tags;
      deckTagCacheAt = Date.now();
      return [...tags];
    } finally {
      deckTagPromise = null;
    }
  },
  async addDeckTag(value) {
    if (!signedInUser) throw new Error("共通デッキタグを登録するにはログインしてください。");
    const tag = String(value || "").trim().slice(0, 24);
    if (!tag) throw new Error("タグ名を入力してください。");

    const ref = doc(db, "deckTagCatalog", sharedDeckTagDocumentId(tag));
    const existing = await getDoc(ref);
    if (existing.exists()) {
      if (existing.data().deleted === true) {
        await updateDoc(ref, { deleted: false });
        invalidateDeckTagCache();
      }
      return this.listDeckTags();
    }

    try {
      await setDoc(ref, sharedDeckTagDocument(tag));
      invalidateDeckTagCache();
    } catch (error) {
      // A simultaneous registration of the same tag may have created the same document.
      const concurrent = await getDoc(ref);
      if (!concurrent.exists()) throw error;
    }
    invalidateDeckTagCache();
    return this.listDeckTags();
  },
  async deleteDeckTag(value) {
    const tag = String(value || "").trim().slice(0, 24);
    if (!tag) throw new Error("削除するタグ名を確認できませんでした。");
    const ref = doc(db, "deckTagCatalog", sharedDeckTagDocumentId(tag));
    const snapshot = await getDoc(ref);
    if (snapshot.exists() && snapshot.data().deleted !== true) {
      await updateDoc(ref, { deleted: true });
      invalidateDeckTagCache();
    }
    return this.listDeckTags();
  },
  async select(id) {
    await loadSelectedDeck(id);
    if (!selectedDeck || selectedDeckId !== id) throw new Error("permission-denied");
    return this.current();
  },
  async create(name, tags = [], extraZones = {}) {
    if (!signedInUser) throw new Error("ログインしてください。");
    const reserveCards = Array.isArray(extraZones.reserveCards) ? extraZones.reserveCards : [];
    const considerationCards = Array.isArray(extraZones.considerationCards) ? extraZones.considerationCards : [];
    if (reserveCards.length > 200 || considerationCards.length > 200) throw new Error("予備デッキまたは検討中のカード種類数が上限を超えています。");
    const safeName = String(name || "").trim().slice(0, 50);
    if (!safeName) throw new Error("デッキ名を入力してください。");
    const deckRef = await createSplitDeck({
      ownerUid: signedInUser.uid,
      ownerName: String(signedInUser.displayName || "プレイヤー").slice(0, 50),
      name: safeName,
      tags: normalizeTags(tags),
      description: "",
      isPublic: false
    }, { cards: [], territoryCards: [], reserveCards, considerationCards });
    invalidatePublicDeckCache();
    await loadSelectedDeck(deckRef.id);
    return this.current();
  },
  async copyPublicDeck() {
    if (!signedInUser) throw new Error("ログインしてください。");
    if (!selectedDeck || selectedDeck.isPublic !== true) throw new Error("公開デッキのみコピーできます。");

    const copyArray = value => Array.isArray(value)
      ? value.map(card => ({ ...card }))
      : [];

    const safeBaseName = String(selectedDeck.name || "デッキ").trim().slice(0, 50);
    const copyName = String(safeBaseName + " のコピー").slice(0, 50);

    const deckRef = await createSplitDeck({
      ownerUid: signedInUser.uid,
      ownerName: String(signedInUser.displayName || "プレイヤー").slice(0, 50),
      name: copyName,
      tags: normalizeTags(selectedDeck.tags),
      description: String(selectedDeck.description || "").slice(0, 2000),
      isPublic: false
    }, {
      cards: copyArray(selectedDeck.cards),
      territoryCards: copyArray(selectedDeck.territoryCards),
      reserveCards: copyArray(selectedDeck.reserveCards),
      considerationCards: copyArray(selectedDeck.considerationCards)
    });

    invalidatePublicDeckCache();
    await loadSelectedDeck(deckRef.id);
    return this.current();
  },
  async importDeck(data) {
    const compat = window.acgBuilderJsonCompat;
    const isAcgBuilder = data && typeof data === "object" &&
      ["mainDeck", "territoryDeck", "reserveDeck", "considerationDeck"].some(key =>
        data[key] && typeof data[key] === "object" && !Array.isArray(data[key]));
    let main = [];
    let territory = [];
    let reserve = [];
    let consideration = [];
    let warnings = [];
    if (data && data.format === "animal-card-game-deck" && data.version === 1) {
      main = Array.isArray(data.mainCards) ? data.mainCards : [];
      territory = Array.isArray(data.territoryCards) ? data.territoryCards : [];
    } else if (isAcgBuilder) {
      if (!compat) throw new Error("ACGビルダー形式の変換機能を読み込めませんでした。");
      const convertZone = (zone, pile, label) => Object.entries(zone || {}).map(([id, quantity]) => {
        const cardNo = compat.idToCardNo(id, pile);
        if (!cardNo) {
          warnings.push(label + "のID " + id + " は対応表にありません。");
          return null;
        }
        const item = compat.findCardByNo(cardNo, pile);
        if (!item) {
          warnings.push(label + "のID " + id + "（" + cardNo + "）に一致するカードがサイト内にありません。");
          return null;
        }
        return {
          itemId: String(pile === "territory" ? item.territory_id : item.card_id),
          name: String(item.card_name || item.territory_name || cardNo),
          quantity: Math.max(1, Math.min(99, Math.floor(Number(quantity) || 1)))
        };
      }).filter(Boolean);
      main = convertZone(data.mainDeck, "main", "基礎デッキ");
      territory = convertZone(data.territoryDeck, "territory", "領土デッキ");
      reserve = convertZone(data.reserveDeck, "main", "予備デッキ");
      consideration = convertZone(data.considerationDeck, "main", "検討中");
      if (warnings.length && !main.length && !territory.length && !(reserve || []).length && !(consideration || []).length) {
        throw new Error("読み込めるカードがありません。カードデータの読み込み後か、対応するカードIDかを確認してください。\n" + warnings.slice(0, 8).join("\n"));
      }
    } else {
      throw new Error("このデッキファイル形式には対応していません。");
    }
    if (warnings.length && !window.confirm("一部のカードやデッキ領域を取り込めません。\n\n" + warnings.slice(0, 12).join("\n") + (warnings.length > 12 ? "\nほか " + (warnings.length - 12) + " 件" : "") + "\n\n読み込めるカードだけでデッキを作成しますか？")) {
      throw new Error("取り込みをキャンセルしました。");
    }
    if (main.length > 200 || territory.length > 200) throw new Error("カードの種類数が上限を超えています。");
    const clean = (list, pile) => list.map(card => {
      const itemId = String(card.itemId || "").trim();
      const name = String(card.name || "").trim().slice(0, 100);
      const quantity = Math.max(1, Math.min(99, Number(card.quantity) || 1));
      if (!itemId || !name) throw new Error("読み込むデッキにカードIDまたはカード名がありません。");
      return { itemId: `${pile}:${itemId.replace(/^(card|territory):/, "")}`, name, quantity };
    });
    const deckName = String(data.name || "読み込みデッキ").trim().slice(0, 44);
    const cleanExtra = list => list.map(card => ({
      itemId: `card:${String(card.itemId || "").replace(/^(card|territory):/, "")}`,
      name: String(card.name || "カード").slice(0, 100),
      quantity: Math.max(1, Math.min(99, Number(card.quantity) || 1))
    }));
    const reserveCards = isAcgBuilder ? cleanExtra(reserve) : [];
    const considerationCards = isAcgBuilder ? cleanExtra(consideration) : [];
    await this.create(`${deckName || "読み込みデッキ"} のコピー`, normalizeTags(data.tags), { reserveCards, considerationCards });
    await this.saveCards(clean(main, "card"), "main");
    await this.saveCards(clean(territory, "territory"), "territory");
    if (warnings.length) {
      console.warn("ACGビルダーJSONの一部を取り込めませんでした:", warnings);
      window.dispatchEvent(new CustomEvent("animaldeck:importwarnings", { detail: warnings }));
    }
    return this.current();
  },
  async updateSettings(name, isPublic, tags = selectedDeck?.tags || [], description = selectedDeck?.description || "") {
    if (!signedInUser || !selectedDeckId || !selectedDeck) throw new Error("ログインしてデッキを選択してください。");
    const safeName = String(name || "").trim().slice(0, 50);
    if (!safeName) throw new Error("デッキ名を入力してください。");
    const safeDescription = String(description || "").slice(0, 2000);
    selectedDeck = await writeDeckContent(selectedDeckId, {
      ...selectedDeck,
      name: safeName,
      isPublic: Boolean(isPublic),
      tags: normalizeTags(tags),
      description: safeDescription
    }, {
      name: safeName,
      isPublic: Boolean(isPublic),
      tags: normalizeTags(tags),
      description: safeDescription
    });
    return this.current();
  },
  territoryLimitStatus() {
    return territoryDeckLimitStatus(selectedDeck?.territoryCards || []);
  },
  canAddTerritoryCard(item) {
    return canAddTerritoryCardToList(item, selectedDeck?.territoryCards || []);
  },
  async moveCardBetweenPiles(sourceCards, sourcePile, targetCards, targetPile) {
    if (!signedInUser || !selectedDeckId || !selectedDeck) throw new Error("ログインしてデッキを選択してください。");
    const sf=sourcePile==="reserve"?"reserveCards":sourcePile==="territory"?"territoryCards":"cards";
    const tf=targetPile==="reserve"?"reserveCards":targetPile==="territory"?"territoryCards":"cards";
    if(sf===tf)return this.saveCards(sourceCards,sourcePile);
    if(targetPile==="reserve"&&targetCards.reduce((a,c)=>a+Math.max(1,Number(c?.quantity)||1),0)>15)throw new Error("予備デッキは合計15枚までです。");
    selectedDeck = await writeDeckContent(selectedDeckId, { ...selectedDeck, [sf]: sourceCards, [tf]: targetCards });return this.current();
  },
  async saveCards(cards, pile = "main") {
    if (!signedInUser || !selectedDeckId || !selectedDeck) throw new Error("ログインしてデッキを選択してください。");
    if (!Array.isArray(cards) || cards.length > 200) throw new Error("デッキに登録できる種類数の上限を超えています。");
    const field = pile === "territory" ? "territoryCards" : pile === "reserve" ? "reserveCards" : "cards";
    // Main deck intentionally has no card-count limit. Reserve additions are validated in addCard().
    // Older decks may already exceed a limit. Allow removals and reordering; additions are checked in addCard().
    selectedDeck = await writeDeckContent(selectedDeckId, { ...selectedDeck, [field]: cards });
    renderOwnedDeckCards();
    return this.current();
  },
  async saveExtraZone(cards, zone) {
    if (!signedInUser || !selectedDeckId || !selectedDeck) throw new Error("ログインしてデッキを選択してください。");
    const fields = { reserve: "reserveCards", consideration: "considerationCards" };
    const field = fields[zone];
    if (!field) throw new Error("保存先を確認できませんでした。");
    if (!Array.isArray(cards) || cards.length > 200) throw new Error("登録できる種類数の上限を超えています。");
    const clean = cards.map(card => {
      const itemId = String(card.itemId || "").trim();
      const name = String(card.name || "カード").trim().slice(0, 100);
      const quantity = Math.max(1, Math.min(99, Number(card.quantity) || 1));
      if (!itemId) throw new Error("カードIDを確認できませんでした。");
      const normalizedItemId = /^(card|territory):/.test(itemId) ? itemId : "card:" + itemId;
      return { itemId: normalizedItemId, name, quantity };
    });
    selectedDeck = await writeDeckContent(selectedDeckId, { ...selectedDeck, [field]: clean });
    renderOwnedDeckCards();
    return this.current();
  },
  async addCard(item, pile = "main") {
    if (!selectedDeck) throw new Error("先にデッキを選択してください。");
    const rawId = String(item?.card_id || item?.territory_id || item?.itemId || "");
    const isTerritory = Boolean(item?.territory_id) || String(rawId).startsWith("territory:");
    if (pile === "main" && isTerritory) throw new Error("領土カードは基礎デッキには登録できません。");
    if (pile === "territory" && !isTerritory) throw new Error("領土デッキには領土カードを登録してください。");
    const id = `${pile === "territory" || (pile === "reserve" && isTerritory) ? "territory" : "card"}:${rawId.replace(/^(card|territory):/, "")}`;
    const name = String(item?.card_name || item?.territory_name || item?.name || "");
    if (!rawId || !name) throw new Error("カードIDを確認できませんでした。");
    const field = pile === "territory" ? "territoryCards" : pile === "reserve" ? "reserveCards" : "cards";
    const cards = [...(selectedDeck[field] || [])];
    if (pile === "territory" && !canAddTerritoryCardToList(item, cards)) return this.current();
    if (pile === "reserve") {
      const total = cards.reduce((sum, card) => sum + Math.max(1, Number(card.quantity) || 1), 0);
      const existing = cards.find(card => String(card.itemId).replace(/^(card|territory):/, "") === id.replace(/^(card|territory):/, ""));
      if (total >= 15) throw new Error("予備デッキは合計15枚までです。");
    }
    const found = cards.find(card => String(card.itemId).replace(/^(card|territory):/, "") === id.replace(/^(card|territory):/, ""));
    if (found) found.quantity = Math.min(99, Number(found.quantity || 1) + 1);
    else cards.push({ itemId: id, name, quantity: 1 });
    return this.saveCards(cards, pile);
  },
  async changeQuantity(itemId, change, pile = "main") {
    if (!selectedDeck) throw new Error("先にデッキを選択してください。");
    const field = pile === "territory" ? "territoryCards" : pile === "reserve" ? "reserveCards" : "cards";
    const cards = [...(selectedDeck[field] || [])];
    const found = cards.find(card => String(card.itemId) === String(itemId));
    if (!found) return this.current();
    const quantity = Number(found.quantity || 1) + Number(change || 0);
    if (quantity <= 0) cards.splice(cards.indexOf(found), 1);
    else found.quantity = Math.min(99, quantity);
    return this.saveCards(cards, pile);
  },
  async deleteCurrent() {
    if (!signedInUser || !selectedDeckId) throw new Error("先にデッキを選択してください。");
    const batch = writeBatch(db);
    batch.delete(doc(db, "decks", selectedDeckId));
    batch.delete(deckContentRef(selectedDeckId));
    await batch.commit();
    invalidatePublicDeckCache();
    selectedDeckId = "";
    selectedDeck = null;
    return true;
  }
};
