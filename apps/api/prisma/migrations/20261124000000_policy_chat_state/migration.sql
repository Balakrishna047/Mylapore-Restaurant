-- AlterTable
ALTER TABLE "MenuItem" ALTER COLUMN "rating" DROP NOT NULL,
ALTER COLUMN "rating" DROP DEFAULT;

-- AlterTable
ALTER TABLE "ChatSession" ADD COLUMN     "agentSequence" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "agentSessionId" TEXT,
ADD COLUMN     "agentSessionStartedAt" TIMESTAMP(3),
ADD COLUMN     "lockedUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "PolicySetting" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" TEXT,

    CONSTRAINT "PolicySetting_pkey" PRIMARY KEY ("key")
);

