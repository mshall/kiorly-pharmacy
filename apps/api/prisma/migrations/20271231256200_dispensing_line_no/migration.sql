-- W256: dispensing lines were read without ORDER BY (dispensing sheet, list, label, data-subject export, re-pick) and the sale made on completion is priced in the order they were read,
-- so the sale's line numbers (W229) inherited the unstable order. Additive only: the position of the line within the dispensing as written. Existing rows get 0 and keep a deterministic order through the id tie-break.
ALTER TABLE "DispensingLine" ADD COLUMN "lineNo" INTEGER NOT NULL DEFAULT 0;
