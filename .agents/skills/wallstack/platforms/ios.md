# iOS and Swift

Run `wallstack platform --platform ios --json` at the project root. For a walkthrough, use `wallstack platform --demo --platform ios`. Explain why a domain value can be tested without launching a view.

## Choose proof for the change

- A host-compatible package with tests can use `swift test`. Narrow a reproduction with `swift test --filter FareTests`. Use an app or simulator scheme when a package requires iOS frameworks.
- Inspect shared schemes and test targets. If multiple choices exist, list them with `xcodebuild -list -workspace <name>.xcworkspace` or the equivalent project command. Confirm the test plan, platform and available destinations with `xcodebuild -showdestinations` for the selected scheme.
- Use `wallstack platform --scheme "Travel App" --simulator "iPhone 16 Pro"` with real names. For a single reproduction, append `-only-testing:ModuleTests/Case/testName` to the appropriate Xcode test command. Keep machine-specific simulator IDs out of shared configuration.
- For UI changes, check the affected interaction, a second text size, accessibility labels and an error state on a simulator or device. Distinguish unit tests, UI tests and a build-only result.

## Respond to a blocked edit

Keep SwiftUI views in presentation and SwiftData records in persistence. Map records to plain Swift values before calling domain logic. Follow the existing module structure and test the conversion.

Finish with `wallstack check` at the configured root. Report the scheme, destination, test count and any untested device behavior.
