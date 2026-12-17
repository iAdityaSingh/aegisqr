#!/bin/sh
# Runs once, on first start of the Postgres container. Passwords come from env, never from files in git.
set -eu
PSQL="psql -v ON_ERROR_STOP=1 --username $POSTGRES_USER"
$PSQL --dbname "$POSTGRES_DB" -f /schema/schema.sql
$PSQL --dbname "$POSTGRES_DB" -v pw="$AEGIS_APP_DB_PASSWORD" <<'SQL'
ALTER ROLE aegis_app PASSWORD :'pw';
SQL
# n8n's own metadata DB (workflows, encrypted credentials): separate database and role
$PSQL --dbname postgres -v pw="$N8N_DB_PASSWORD" <<'SQL'
CREATE ROLE n8n LOGIN PASSWORD :'pw' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE DATABASE n8n OWNER n8n;
SQL
if [ "${LOAD_DEMO_DATA:-false}" = "true" ]; then
  $PSQL --dbname "$POSTGRES_DB" -f /schema/seed.sql
fi
