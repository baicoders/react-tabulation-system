-- AlterTable
ALTER TABLE "Event" ADD COLUMN     "explicitCuts" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Round" ADD COLUMN     "fieldCutId" INTEGER;

-- CreateTable
CREATE TABLE "AdvancementCut" (
    "id" SERIAL NOT NULL,
    "eventId" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "sourceIds" INTEGER[],
    "weights" DECIMAL(12,4)[],
    "count" INTEGER,
    "includeTies" BOOLEAN NOT NULL,
    "roster" JSONB NOT NULL,
    "destinations" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdvancementCut_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AdvancementCut_eventId_idx" ON "AdvancementCut"("eventId");

-- AddForeignKey
ALTER TABLE "Round" ADD CONSTRAINT "Round_fieldCutId_fkey" FOREIGN KEY ("fieldCutId") REFERENCES "AdvancementCut"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdvancementCut" ADD CONSTRAINT "AdvancementCut_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;
