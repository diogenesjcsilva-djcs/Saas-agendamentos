# Repository instructions

## Frontend design skill

For any task that creates, redesigns, or materially changes a user-facing page or component, first read and apply `.agents/skills/frontend-design/SKILL.md`.

Treat the skill as the design process for this repository, not as permission to replace established product decisions. Apply these project-specific constraints:

- Preserve UseAgendeAI's existing indigo identity: primary `#4F46E5`, dark indigo `#4338CA`, lavender `#EEF2FF`, and white, unless the user explicitly approves a change.
- Design for service professionals and their customers. Use real product workflows and clear Portuguese (Brazil) interface copy; do not invent capabilities, prices, trial terms, or business claims.
- Keep the current information architecture and working behavior unless the task explicitly calls for changing them.
- Make every screen responsive, including narrow mobile widths; verify keyboard navigation, visible focus, semantic controls, readable contrast, and reduced-motion preferences.
- Avoid generic SaaS templates, repetitive identical cards, decorative gradients, unnecessary labels, and motion without a user benefit.
- Reuse the repository's existing component system, tokens, and dependencies before introducing new ones.
- Before coding, provide a concise design plan (palette, typography, layout, and distinctive principle), then critique it against the actual screen and product context.
- After implementation, inspect the changed UI at desktop and mobile sizes when the environment supports it, run relevant checks, and report what was and was not verified.
- Do not claim that visual or automated tests passed unless they were actually run.

For backend-only, documentation-only, or infrastructure-only tasks, do not force the frontend design process.
