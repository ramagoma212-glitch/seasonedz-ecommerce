-- Milestone 209: ChatGPT connection proof of concept. Revocable access keys
-- (hashed), owner-approval requests and an audit log. Additive only.

-- CreateTable
CREATE TABLE "AgentAccessKey" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "keyLast4" TEXT NOT NULL,
    "scopes" TEXT[],
    "createdByAdminEmail" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "revokedByAdminEmail" TEXT,

    CONSTRAINT "AgentAccessKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentActionRequest" (
    "id" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "summary" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "result" JSONB,
    "failureReason" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "decidedByAdminEmail" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentActionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentAuditLog" (
    "id" TEXT NOT NULL,
    "keyId" TEXT,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target" TEXT,
    "outcome" TEXT NOT NULL,
    "detail" JSONB,
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentAccessKey_keyHash_key" ON "AgentAccessKey"("keyHash");

-- CreateIndex
CREATE INDEX "AgentAccessKey_revokedAt_idx" ON "AgentAccessKey"("revokedAt");

-- CreateIndex
CREATE INDEX "AgentActionRequest_status_createdAt_idx" ON "AgentActionRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AgentActionRequest_keyId_createdAt_idx" ON "AgentActionRequest"("keyId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentAuditLog_createdAt_idx" ON "AgentAuditLog"("createdAt");

-- CreateIndex
CREATE INDEX "AgentAuditLog_keyId_createdAt_idx" ON "AgentAuditLog"("keyId", "createdAt");

-- AddForeignKey
ALTER TABLE "AgentActionRequest" ADD CONSTRAINT "AgentActionRequest_keyId_fkey" FOREIGN KEY ("keyId") REFERENCES "AgentAccessKey"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentAuditLog" ADD CONSTRAINT "AgentAuditLog_keyId_fkey" FOREIGN KEY ("keyId") REFERENCES "AgentAccessKey"("id") ON DELETE SET NULL ON UPDATE CASCADE;



ALTER TABLE "AgentAccessKey" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "AgentAccessKey" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "AgentAccessKey" FROM authenticated;
  END IF;
END $$;

ALTER TABLE "AgentActionRequest" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "AgentActionRequest" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "AgentActionRequest" FROM authenticated;
  END IF;
END $$;

ALTER TABLE "AgentAuditLog" ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "AgentAuditLog" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "AgentAuditLog" FROM authenticated;
  END IF;
END $$;
