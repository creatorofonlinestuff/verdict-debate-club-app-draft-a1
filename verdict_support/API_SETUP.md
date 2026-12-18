# API setup

## Supabase Auth and Postgres (current)

The browser uses `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. Add both to local `.env` (copied from `.env.example`), apply the SQL migration, and configure Supabase Auth redirect URLs/email confirmation. The anon key is a publishable client key; RLS must remain enabled. Never use the service-role key in a `VITE_` variable.

## Gemini, retrieval and maps (planned)

`GEMINI_API_KEY`, `SEARCH_API_KEY` and `MAPS_BROWSER_API_KEY` in `.env.example` are placeholders only. No server endpoint currently consumes these values. Before implementation, use a server-side integration for private AI/search credentials; restrict a Maps browser key by referrer and API. Do not paste secrets into chat or source control.
