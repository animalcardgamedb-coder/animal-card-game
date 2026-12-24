/**
 * One-time migration of legacy deck documents to split metadata/content storage.
 *
 * Run from Google Cloud Shell (project owner/editor credentials required):
 *   gcloud config set project animal-card-game-ee36b
 *   npm install firebase-admin
 *   gcloud auth application-default login
 *   node scripts/migrate-deck-storage.mjs          # dry run
 *   node scripts/migrate-deck-storage.mjs --apply  # perform migration
 *
 * This script copies the four card arrays into decks/{deckId}/content/data,
 * writes compact summary fields to decks/{deckId}, then removes the arrays
 * from the parent document in the same batch. It never deletes a deck.
 */
import { applicationDefault, initializeApp } from "firebase-admin/app";
import { FieldPath, FieldValue, getFirestore } from "firebase-admin/firestore";

const PROJECT_ID = "animal-card-game-ee36b";
const APPLY = process.argv.includes("--apply");
const PAGE_SIZE = 200;
const app = initializeApp({ credential: applicationDefault(), projectId: PROJECT_ID });
const db = getFirestore(app);

const fields = ["cards", "territoryCards", "reserveCards", "considerationCards"];
const quantity = cards => (Array.isArray(cards) ? cards : [])
  .reduce((sum, card) => sum + Math.max(1, Number(card?.quantity) || 1), 0);

function summarize(data) {
  const main = Array.isArray(data.cards) ? data.cards : [];
  const territory = Array.isArray(data.territoryCards) ? data.territoryCards : [];
  const reserve = Array.isArray(data.reserveCards) ? data.reserveCards : [];
  const visible = [...main, ...territory];
  const first = visible.find(card => card?.itemId);
  return {
    totalCardCount: quantity(main) + quantity(territory),
    cardTypeCount: visible.length,
    coverItemId: String(first?.itemId || "")
  };
}

let cursor = null;
let scanned = 0;
let migrated = 0;
let skipped = 0;

while (true) {
  let query = db.collection("decks").orderBy(FieldPath.documentId()).limit(PAGE_SIZE);
  if (cursor) query = query.startAfter(cursor);
  const page = await query.get();
  if (page.empty) break;

  const batch = db.batch();
  let batchWrites = 0;

  for (const snapshot of page.docs) {
    scanned += 1;
    const data = snapshot.data();
    const contentRef = snapshot.ref.collection("content").doc("data");
    const contentSnapshot = await contentRef.get();

    if (data.contentVersion === 2 && contentSnapshot.exists) {
      skipped += 1;
      continue;
    }

    const content = Object.fromEntries(fields.map(field => [
      field,
      Array.isArray(data[field]) ? data[field] : []
    ]));
    const summary = summarize(data);

    if (APPLY) {
      batch.set(contentRef, content);
      const update = {
        contentVersion: 2,
        ...summary,
        cards: FieldValue.delete(),
        territoryCards: FieldValue.delete(),
        reserveCards: FieldValue.delete(),
        considerationCards: FieldValue.delete()
      };
      batch.update(snapshot.ref, update);
      batchWrites += 2;
      migrated += 1;
    } else {
      migrated += 1;
    }
  }

  if (APPLY && batchWrites) await batch.commit();
  cursor = page.docs[page.docs.length - 1];
  console.log(`scanned=${scanned} migrated=${migrated} alreadySplit=${skipped}`);
  if (page.size < PAGE_SIZE) break;
}

console.log(APPLY ? "Migration completed." : "Dry run completed. No Firestore data was changed.");
console.log({ scanned, wouldMigrateOrMigrated: migrated, alreadySplit: skipped });
