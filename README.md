# Gradle Runs

An Air app that shows the progress of the Gradle builds that agents start, in a tool window.

<img src="screenshot.png" width="360" alt="The Gradle Runs tool window with two running and three finished builds">

## Install

1. Copy `gradle-runs.yaml` and the `gradle-runs` folder into `~/.air/apps/`.
2. Open the Gradle Runs tool window and approve the app. It needs Node 18 or later.
3. Click **Install hook**. It copies `agent-build-progress.gradle` into `~/.gradle/init.d/`
   (or `$GRADLE_USER_HOME/init.d/`).

The hook runs in every Gradle build, but it records a build only when an agent started it
(`CLAUDE_CODE_SESSION_ID`, `AIR_SESSION_ID` or `AI_AGENT` is set).
It reads those variables at execution time, so they are no configuration cache inputs.
So a build shows up only when its first task finishes: on a configuration cache miss, after configuration.
Adding, updating or removing the hook invalidates the configuration cache once.

## Uninstall

Click **Uninstall hook** at the bottom of the tool window, then delete the app files.

## Development

Run the tests with `node --test gradle-runs/server.test.mjs`.
To try a change, copy `gradle-runs.yaml` and the `gradle-runs` folder into `~/.air/apps/` again.
