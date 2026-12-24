"""Static contract checks for split Firestore deck storage and client writes."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]
RULES = (ROOT / "firestore.rules").read_text(encoding="utf-8")
CLIENT = (ROOT / "firebase.js").read_text(encoding="utf-8")
UI = (ROOT / "js/deck-ui.js").read_text(encoding="utf-8")


def function_body(source: str, signature: str) -> str:
    start = source.index(signature)
    if signature.startswith("match "):
        opening = source.index("{\n", start)
    else:
        match = re.search(r"\)\s*\{", source[start:])
        if not match:
            raise AssertionError(f"Could not locate function body: {signature}")
        opening = start + match.end() - 1
    depth = 0
    for position in range(opening, len(source)):
        if source[position] == "{":
            depth += 1
        elif source[position] == "}":
            depth -= 1
            if depth == 0:
                return source[opening + 1:position]
    raise AssertionError(f"Unclosed function body: {signature}")


class SplitDeckStorageContractTests(unittest.TestCase):
    def test_new_decks_write_metadata_and_content_in_one_batch(self):
        body = function_body(CLIENT, "async function createSplitDeck(data, contentData = {})")
        self.assertIn("batch.set(ref,", body)
        self.assertIn("batch.set(deckContentRef(ref.id), content)", body)
        self.assertIn("batch.commit()", body)
        self.assertIn("contentVersion: 2", function_body(CLIENT, "function deckSummaryFields(deck)"))

    def test_card_updates_move_arrays_out_of_metadata_document(self):
        body = function_body(CLIENT, "async function writeDeckContent(deckId, nextDeck, metadataChanges = {})")
        self.assertIn("batch.set(deckContentRef(deckId), content)", body)
        for field in ("cards", "territoryCards", "reserveCards", "considerationCards"):
            self.assertIn(f"{field}: deleteField()", body)
        self.assertIn("updatedAt: serverTimestamp()", body)

    def test_legacy_arrays_take_precedence_during_migration_transition(self):
        body = function_body(CLIENT, "async function readDeckWithContent(deckId, snapshot)")
        self.assertIn("{ id: snapshot.id, ...content, ...metadata }", body)
        summary = function_body(CLIENT, "function deckSummary(data)")
        self.assertIn("hasLegacyArrays", summary)
        self.assertIn("hasLegacyArrays || !Number.isFinite", summary)

    def test_rules_protect_split_content_by_parent_ownership_or_public_status(self):
        deck_rule = function_body(RULES, "match /decks/{deckId} {")
        content_rule = function_body(deck_rule, "match /content/{contentId} {")
        self.assertIn("allow get, list: if resource.data.isPublic == true", deck_rule)
        self.assertIn("ownsDeck(parentBefore().ownerUid)", content_rule)
        self.assertIn("parentBefore().isPublic == true", content_rule)
        self.assertIn("ownsDeck(parentAfter().ownerUid)", content_rule)
        self.assertIn("validDeckContent(request.resource.data)", content_rule)
        self.assertIn("allow delete: if ownsDeck(resource.data.ownerUid)", deck_rule)

    def test_content_rules_keep_the_200_entry_limit(self):
        body = function_body(RULES, "function validDeckContent(data)")
        for field in ("cards", "territoryCards", "reserveCards", "considerationCards"):
            self.assertRegex(body, rf"{field} is list && data\.{field}\.size\(\) <= 200")

    def test_public_and_owned_overviews_are_loaded_in_50_item_pages(self):
        self.assertIn("const DECK_PAGE_SIZE = 50", CLIENT)
        public = function_body(CLIENT, "async listPublic(reset = true)")
        owned = function_body(CLIENT, "async listOwned(reset = true)")
        self.assertIn("startAfter(", public)
        self.assertIn("startAfter(", owned)
        self.assertIn("limit(DECK_PAGE_SIZE)", public)
        self.assertIn("limit(DECK_PAGE_SIZE)", owned)
        self.assertIn("await app().getPublicById(deck.id)", UI)
        self.assertIn("readDeckWithContent(snapshot.id, snapshot)", CLIENT)


if __name__ == "__main__":
    unittest.main()
