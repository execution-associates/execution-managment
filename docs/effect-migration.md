# CRM migration plan

1. Keep the existing React screens, URLs, MCP protocol, authorization rules, SQL migrations and file formats. Share Effect Schema contracts between browser, Worker and tools rather than independently asserting wire types.
2. Compose request, session, workspace and scheduled operations as typed Effects. Keep Cloudflare and Node/SQLite as adapters to the same application. Run Effects at host and React boundaries.
3. Describe the Cloudflare resources and configuration with Alchemy. Keep deployment separate from verification; do not point local work at an installed database or demo.
4. Exercise the built application from Chromium, HTTP and MCP with disposable storage. Make these journeys the default gate; keep focused tests for policy, provider and failure cases.
