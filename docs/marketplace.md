# Module marketplace

Administrators can open **Settings → General → Module marketplace**, use **Create**, or search for modules. This built-in catalog offers optional features and reviewed setup instructions. It does not download or execute third-party extensions.

- Home services, Creative agency, Real estate and Consulting are starting points. Edit the pipeline and stages before adding a kit. The optional team alert starts paused. Existing pipelines remain intact.
- Open a builder directly for a [website](website.md), [migration](site-migration.md), campaign page or [visual workflow](workflows.md). Other cards open [customer support](support.md), the [social calendar](social.md) or team alerts.
- Choose **Copy instructions** to paste a complete request into Codex or Claude. **Copy agent link** points to the public, read-only guide at `/agent/modules/<id>` on the CRM host. The guide contains no tenant data. An agent needs access to the host to read it. Private project details in copied instructions should go only to a trusted agent.
- For custom code, start with **Build your own module**. Use a feature branch and review the diff, permissions, tests and data migrations before deploying. A customized fork should use [update checks](updates.md) and review upstream changes.

For headless use, grant `modules:read` in `MCP_SCOPES` to access `module_catalog` and `module_guide`. The separate `website:draft` scope lets `draft_landing_page` create a new campaign draft. It cannot overwrite an existing page or publish one. Review lead routing and publish as administrator. See [AI studio](studio.md) for connection instructions.

To contribute a catalog entry, edit `src/module-catalog.ts`. Use a stable public ID, a matching launcher and a setup guide free of credentials or tenant-specific examples. Add tests for permission checks and any stored changes.
