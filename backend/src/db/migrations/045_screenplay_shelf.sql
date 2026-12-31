-- What an assistant answer was about, so the shop sidebar can match it: JSON list of topics.
ALTER TABLE screenplay_assistant_messages ADD COLUMN topics TEXT NOT NULL DEFAULT '[]';
