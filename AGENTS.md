# Hemma fork conventions

- Match the existing Hemma tiles and popups: use its theme tokens, bundled icon system, circular controls, spacing, and typography.
- Prefer icons over text labels for familiar actions whenever appropriate. Every icon button must retain an accessible name and a tooltip. Keep text when it is needed to distinguish a setting or explain a value.
- Keep all user configuration available in Studio; do not require YAML for normal tile or icon configuration.
- Run `npm test` for frontend changes. Include regression coverage for existing Studio media tiles when changing shared tile formatting.
