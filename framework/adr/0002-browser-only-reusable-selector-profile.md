# ADR-0002: Browser-only targets via a reusable SelectorProfile

- Status: Accepted · 2026-12-23

## Context
The framework must be **universal** across the owner's own web apps, not bespoke per app. Targets
are browser UIs only.

## Decision
All target/app mapping is declarative: a **SelectorProfile** maps stable element names to locators
(role/testid/label/text/css). Scenario and agent code reference element **names**, never raw
selectors. A `hydra profile check` command validates a profile against a live app, and an
`docs/adapter-authoring.md` guide documents authoring a profile.

## Consequences
- New apps need config, not code; profiles are versioned and testable.
- Unsupported/odd UIs may need custom locator strategies (escape hatch: `by: custom`).
- Profiles become first-class artifacts and can be shared across scenarios.
