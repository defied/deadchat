-- Script review notes can carry the exact text the reviewer proposes in place
-- of the quote. The writer approves it, sees a side-by-side diff, and
-- approves again to apply it to the script.
ALTER TABLE screenplay_review_notes ADD COLUMN replacement TEXT;
