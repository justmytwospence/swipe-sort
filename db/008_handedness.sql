ALTER TABLE accounts ADD COLUMN handedness text NOT NULL DEFAULT 'right' CHECK (handedness IN ('left', 'right'));
