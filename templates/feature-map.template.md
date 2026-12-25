# Feature: Core User Flow

## Sub-features
- Primary happy path
- Empty / error state handling

## How to reach (user POV)
- Navigate to `/` or run primary CLI entry command.

## How to drive
- `wallstack browse start` -> `wallstack browse goto http://127.0.0.1:3000` -> `wallstack browse text`

## Observable end state
- Expected heading/status visible with zero console errors or unhandled exceptions.

## Code surfaces
- `src/index.js`

## Gotchas
- Record preconditions, seed data, or known edge-case traps here.
