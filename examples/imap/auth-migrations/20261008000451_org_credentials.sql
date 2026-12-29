CREATE TABLE IF NOT EXISTS _migratr_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL);
DROP TABLE "apikey";
CREATE TABLE "apikey" ("id" text NOT NULL, "configId" text NOT NULL, "name" text, "start" text, "referenceId" text NOT NULL, "prefix" text, "key" text NOT NULL, "refillInterval" integer, "refillAmount" integer, "lastRefillAt" date, "enabled" integer, "rateLimitEnabled" integer, "rateLimitTimeWindow" integer, "rateLimitMax" integer, "requestCount" integer, "remaining" integer, "lastRequest" date, "expiresAt" date, "createdAt" date NOT NULL, "updatedAt" date NOT NULL, "permissions" text, "metadata" text, PRIMARY KEY ("id"));
CREATE INDEX "apikey_configId_idx" ON "apikey" ("configId");
CREATE INDEX "apikey_referenceId_idx" ON "apikey" ("referenceId");
CREATE INDEX "apikey_key_idx" ON "apikey" ("key");
INSERT INTO _migratr_migrations (version, name, checksum, applied_at) VALUES (20261008000451, 'org_credentials', '67929dae962c5c9152be002b1909850297ed0a6718dc9e5b5f37bf0041e6720c', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
