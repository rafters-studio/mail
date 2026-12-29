CREATE TABLE IF NOT EXISTS _migratr_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL);
CREATE TABLE "apikey" ("id" text NOT NULL, "configId" text NOT NULL, "name" text, "start" text, "referenceId" text NOT NULL REFERENCES "user" ("id") ON DELETE cascade, "prefix" text, "key" text NOT NULL, "refillInterval" integer, "refillAmount" integer, "lastRefillAt" date, "enabled" integer, "rateLimitEnabled" integer, "rateLimitTimeWindow" integer, "rateLimitMax" integer, "requestCount" integer, "remaining" integer, "lastRequest" date, "expiresAt" date, "createdAt" date NOT NULL, "updatedAt" date NOT NULL, "permissions" text, "metadata" text, PRIMARY KEY ("id"));
CREATE INDEX "apikey_configId_idx" ON "apikey" ("configId");
CREATE INDEX "apikey_referenceId_idx" ON "apikey" ("referenceId");
CREATE INDEX "apikey_key_idx" ON "apikey" ("key");
INSERT INTO _migratr_migrations (version, name, checksum, applied_at) VALUES (20261007100700, 'api_key', '6c71fe1011d6bdcf6236cc7fd576104379642a851a114d41cdd7f19c68acb585', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
