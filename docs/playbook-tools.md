# Personal MCP playbook tools

Administrators can explicitly grant these tools under Personal MCP access. Inherited defaults, existing connections, and the shared service token do not gain these permissions. Use the normal personal key or app authorization flow after granting access.

| Tool | Inputs | Result |
| --- | --- | --- |
| `playbook_schema` | None | Trigger names, example definitions, step shapes, fields, comparisons, and compiler limits. Use distinct IDs for every step. |
| `preview_playbook` | `playbook`, optional `dealValue` and `paymentAmount` | Compiler problems or a synthetic trace of the steps, including example AI answers and webhook payloads. |
| `draft_playbook` | `playbook` | The ID and revision of a new inactive draft in the browser playbook builder. |

Preview uses a fixed example contact, related records, and a January 1, 2026 starting date. Both example amounts default to 100. Payment amounts are available for payment triggers. The compiler checks stage, project, and teammate references against workspace configuration. The trace uses example names and excludes live CRM records. AI reviews use their first configured answer. Webhook steps show an example payload. Preview does not check provider connectivity or destination readiness.

Saving validates the definition and creates a draft for browser review. The write checks the personal authorization and workspace revision in the same database statement. Existing drafts can be edited in the browser, where administrators also review destination readiness and control activation.
