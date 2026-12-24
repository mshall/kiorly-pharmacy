-- W229: a sale's lines were read without ORDER BY, so their order followed the physical row order (the FEFO lot order of a sale flipped once on main CI).
-- Additive only: the position of the line within the sale as priced. Existing rows get 0 and keep a deterministic order through the id tie-break.
ALTER TABLE "SaleLine" ADD COLUMN "lineNo" INTEGER NOT NULL DEFAULT 0;
