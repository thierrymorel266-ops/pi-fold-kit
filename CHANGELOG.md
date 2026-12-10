# Changelog

## [0.1.0] - 2026-12-10

- Initial public release of `pi-fold-kit`.
- Display-only folding wrappers for Pi built-in tools (`read`, `grep`, `find`, `ls`, `bash`, `edit`, `write`) preserving `promptSnippet`, `promptGuidelines`, schemas, and `execute` with first-wins extension ownership checks.
- Adaptive `auto` / `split` / `unified` diff rendering with line gutters, inline token emphasis, and live pending previews.
- Decoupled global protocol `Symbol.for("pi-fold-kit.api.v1")` + `Symbol.for("pi-fold-kit.pending.v1")` for load-order-independent integration by other extensions.
- Reload-safe and defensive `compactPadding` option, plus `/fold-kit [status | init | reload]` management command.
