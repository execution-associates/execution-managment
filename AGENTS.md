# Working on this repository

## Anything a person can do, an agent can do

Every action a signed-in person can take in the web interface must also be possible through the CRM's MCP endpoint (`/mcp`). An agent signs in through OAuth as a person and has exactly that person's access, no more and no less. A feature is not finished until agents can use it.

- Describe each new route or action in `worker/agent-actions.ts`, including its inputs. Agents then reach it through `run_action`, which calls the same handler as the web page. Never write a second permission check for agents.
- Describe new record fields and workspace settings in the same file. Agents edit them with `change_records`.
- `worker/mcp-parity.test.mjs` compares that file with the server's routes, actions and record shapes, and fails when something is missing. `worker/oauth.test.mjs` calls every listed action through `/mcp`.
- Mark an action `confirm` when it reaches people outside the CRM, spends money or cannot be undone.
