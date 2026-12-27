-- G2: AI innings summary, one per innings.
CREATE TABLE "InningsReport" (
    "id" SERIAL NOT NULL,
    "inningsId" INTEGER NOT NULL,
    "matchId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "highlights" TEXT[],
    "source" "CommentarySource" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InningsReport_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "InningsReport_inningsId_key" ON "InningsReport"("inningsId");

CREATE INDEX "InningsReport_matchId_createdAt_idx" ON "InningsReport"("matchId", "createdAt");

ALTER TABLE "InningsReport" ADD CONSTRAINT "InningsReport_inningsId_fkey" FOREIGN KEY ("inningsId") REFERENCES "Innings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "InningsReport" ADD CONSTRAINT "InningsReport_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Exactly three highlights, and a non-blank summary.
ALTER TABLE "InningsReport" ADD CONSTRAINT "InningsReport_shape" CHECK (cardinality("highlights") = 3 AND length(btrim("text")) > 0);
