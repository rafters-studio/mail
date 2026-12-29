CREATE TABLE IF NOT EXISTS _migratr_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL);
CREATE TABLE "organizationRole" ("id" text NOT NULL, "organizationId" text NOT NULL REFERENCES "organization" ("id") ON DELETE cascade, "role" text NOT NULL, "permission" text NOT NULL, "createdAt" date NOT NULL, "updatedAt" date, PRIMARY KEY ("id"));
CREATE INDEX "organizationRole_organizationId_idx" ON "organizationRole" ("organizationId");
CREATE INDEX "organizationRole_role_idx" ON "organizationRole" ("role");
INSERT INTO _migratr_migrations (version, name, checksum, applied_at) VALUES (20261007100300, 'organization_role', '153c3ee42bbfc560036e08dbc43d65b6a59922769092b49a5158f4caf6e4e552', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
