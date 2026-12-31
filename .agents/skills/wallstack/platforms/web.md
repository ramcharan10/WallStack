# Web

Use `wallstack platform --platform web --json` to find package roots and test commands. For a walkthrough, show `wallstack platform --demo --platform web` and trace the request from a component to its server handler.

## Choose proof for the change

- Check the package manager field, lockfile, workspace scripts and CI entry point. Preserve a reviewed command. Prefer one-shot runs such as a defined `test:ci` script over an interactive watcher. Use the team's workspace filter for a focused reproduction.
- For server rendering, verify initial HTML and the hydrated client. For UI changes, exercise one real journey with keyboard navigation, narrow layout, loading, empty and error states. Check failed requests and unexpected console errors. Use existing browser tests when available.
- For an API change, test the authorized request, rejected inputs and the data reaching the client. Keep credentials and privileged modules on the server. A browser build alone does not establish correct behavior.

## Respond to a blocked edit

For a client importing a server dependency, move the lookup into an existing server handler or server component and return only the required fields. Keep browser-only APIs in a client module. Move shared types and pure helpers into an independent file.

Use `wallstack check` at the configured project root. Report the package, test command, browser coverage and anything unverified.
