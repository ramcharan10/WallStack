# Playbook: UI & UX Polish

- **Default Tier:** Tier 1–2

## Steps
1. **Inspect Existing Design System (`explorer`):** Match existing tokens, spacing, typography, and component primitives—never invent parallel styling systems.
2. **Anti-AI-Slop Checklist:** Audit for generic AI UI clichés: gratuitous gradients, redundant card-in-card nesting, inconsistent spacing, missing hover/focus/disabled states, and broken narrow viewports.
3. **Cover All Interactive States:** Explicitly handle loading, empty, error, keyboard-focus, and long-text overflow states.
4. **Minimal Diff Implementation:** Keep component props minimal and accessible (semantic HTML, ARIA labels, keyboard navigation).
5. **Live Runtime Verification:** Start the real app and verify rendered layout, console/network errors, and interactive flows in a live browser or E2E test—never claim UI works from build output alone.
6. **Deslop (`$deslop`):** Strip unused CSS rules, inline debug styles, and redundant wrapper elements.
