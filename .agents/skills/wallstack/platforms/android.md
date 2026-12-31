# Android

Start in the directory containing the Gradle wrapper. Use `wallstack platform --platform android --json` to see detected projects. If the user wants to learn, show `wallstack platform --demo --platform android` and trace one screen through its ViewModel to a repository.

## Choose proof for the change

- Find the actual module and source set in the Gradle settings and build files. For a JVM test, use `./gradlew test` or the project's targeted task. An example for a debug variant is `./gradlew :app:testDebugUnitTest --tests 'dev.demo.FeedTest'`. On Windows use `gradlew.bat`.
- A passing Gradle task can report `NO-SOURCE`. Check the test report and count. If just instrumentation tests exist, use `./gradlew connectedAndroidTest` with a prepared device. State what ran and which device or variant remains unverified.
- For Compose work, verify loading, content, error and retry after a lifecycle change. Exercise accessibility labels and back navigation on the affected screen. Run the project's lint task for resources or manifest edits.

## Respond to a blocked edit

When a screen imports Room or Retrofit, locate the existing repository and expose the value through a ViewModel. Keep Compose types out of use cases. Put a regression test at the seam that failed. A Room annotation in the persistence layer is legitimate.

Use `wallstack check` at the configured project root for final evidence. In a large build, use the exact existing variant command when configuring `--verify-cmd`. Report the selected modules and any missing emulator separately.
