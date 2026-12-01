-- /agent/* verifies x-turn-token by looking up the chat turn that issued it.
CREATE INDEX "ChatTurn_turnToken_idx" ON "ChatTurn"("turnToken");
