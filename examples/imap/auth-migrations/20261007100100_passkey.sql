CREATE TABLE IF NOT EXISTS _migratr_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL);
CREATE TABLE "passkey" ("id" text NOT NULL, "name" text, "publicKey" text NOT NULL, "userId" text NOT NULL REFERENCES "user" ("id") ON DELETE cascade, "credentialID" text NOT NULL, "counter" integer NOT NULL, "deviceType" text NOT NULL, "backedUp" integer NOT NULL, "transports" text, "createdAt" date, "aaguid" text, PRIMARY KEY ("id"));
CREATE INDEX "passkey_userId_idx" ON "passkey" ("userId");
CREATE INDEX "passkey_credentialID_idx" ON "passkey" ("credentialID");
INSERT INTO _migratr_migrations (version, name, checksum, applied_at) VALUES (20261007100100, 'passkey', '9af13a253bce48710630ae0aa109e393ee8702b76c05c5c315fa9ebd4bab3c8e', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
