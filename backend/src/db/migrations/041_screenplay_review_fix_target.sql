-- A review note's proposed edit can be in a different line from the words
-- the note is pinned to (e.g. the note sits on an action line, the fix is to
-- the scene heading above it). NULL means the note's own line and quote.
ALTER TABLE screenplay_review_notes ADD COLUMN fix_element_id TEXT;
ALTER TABLE screenplay_review_notes ADD COLUMN fix_quote TEXT;
ALTER TABLE screenplay_review_notes ADD COLUMN fix_start INTEGER;
