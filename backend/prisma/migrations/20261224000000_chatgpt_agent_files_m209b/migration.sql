-- Milestone 209 phase 2: images ChatGPT asked to add to a product, held
-- privately until the owner approves the request. Additive only.

-- CreateTable
CREATE TABLE "AgentPendingFile" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentPendingFile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentPendingFile_requestId_key" ON "AgentPendingFile"("requestId");

-- AddForeignKey
ALTER TABLE "AgentPendingFile" ADD CONSTRAINT "AgentPendingFile_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "AgentActionRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Same protection as every other table: only the backend (service role)
-- can read or write it.
ALTER TABLE "AgentPendingFile" ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE "AgentPendingFile" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE "AgentPendingFile" FROM authenticated;
  END IF;
END $$;
