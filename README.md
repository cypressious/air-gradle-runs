# Gradle Runs

An Air app that shows the progress of the Gradle builds that agents start, in a tool window.

<img src="screenshot.png" width="360" alt="The Gradle Runs tool window with two running and three finished builds">

## What is Air?

[JetBrains Air](https://www.jetbrains.com/air/) is a system for building software with AI agents.
Its IDE plugin, [Air in IDEs](https://www.jetbrains.com/help/air/air-in-ides-overview.html), runs coding agents
such as Claude, Codex and Junie in JetBrains IDEs, and it lets you follow their work and review their changes.
It is bundled with the IDEs since 2026.3. For 2026.2, get it from the
[Marketplace](https://plugins.jetbrains.com/plugin/33314-air).
To set it up, see the [quickstart](https://www.jetbrains.com/help/air/air-in-ides-quickstart.html).

An Air app adds its own view to the IDE, such as a tool window. This app is a YAML file and a small local Node server.
The online docs do not cover Air apps yet. For the built-in help, run `air-ide help user-apps` in an Air agent session.

This app is tested with IntelliJ IDEA 2027.1 on Windows.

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

The app keeps the newest 200 finished builds for up to 7 days, and it shows up to 50 builds.

## Uninstall

Click **Uninstall hook** at the bottom of the tool window, then delete the app files.

## Development

Run the tests with `node --test gradle-runs/server.test.mjs`.
To try a change, copy `gradle-runs.yaml` and the `gradle-runs` folder into `~/.air/apps/` again.
