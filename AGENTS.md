# Working on this repository

## Anything a person can do, an agent can do

Every action a signed-in person can take in the web interface must also be possible through the CRM's MCP endpoint (`/mcp`), with that person's own access. A feature is not finished until its tools ship with it.

- Add the tool to `src/mcp-policy.ts`, define it in `worker/mcp.ts`, and run it through the same handler the web page uses, so access checks and limits stay the same. `worker/signature-tools.ts` is an example.
- `worker/mcp-parity.test.mjs` enforces this. It reads the server's routes, actions and workspace collections and fails when one has no tool. Record the new tool there.
- `worker/mcp-gaps.json` lists actions from before this rule that still have no complete tool. Remove entries as tools are added. Never add one.
- Test each tool through `/mcp`, not only its handler.
