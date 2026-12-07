-- Persist Enhanced Chat (MIAW) executive sessions across API restarts and multiple replicas
ALTER TABLE "ChatSession"
ADD COLUMN IF NOT EXISTS "execConversationId" TEXT,
ADD COLUMN IF NOT EXISTS "execAccessToken" TEXT,
ADD COLUMN IF NOT EXISTS "execIntroMessageId" TEXT,
ADD COLUMN IF NOT EXISTS "execStartedAt" TIMESTAMP(3);
