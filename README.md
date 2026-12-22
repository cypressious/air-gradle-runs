# Gradle Runs

An Air app that shows the progress of the Gradle builds that agents start, in a tool window and in the status bar.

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

## How it works

The app has three parts. The first two share a folder with one JSON file for each build:

```
Gradle build + hook  --writes-->  JSON files  <--reads--  server.mjs  <--polls--  page.html
```

1. **The hook** (`agent-build-progress.gradle`) is a Gradle init script. It saves the task graph when Gradle has computed it,
   and a build service listens for the tasks that finish. The service writes the progress to the JSON file of the build,
   about twice a second at most, but at once when a task fails or the build ends. An error in a write never fails the build.
2. **The server** (`server.mjs`) is an MCP server that Air starts. It has no dependencies.
   It reads the files, and it asks `air-ide session list` for the Air sessions. It matches the Claude session id
   in the file with a session, so the page can link a build to the session that started it.
   Agents can also call its `facts` tool to get the builds as text.
3. **The page** (`page.html`) is the tool window. It asks the server for the builds each second while one runs,
   and every 5 seconds otherwise.

The **status bar widget** shows the progress of the running builds. A click opens a list of the running and the recent builds
with their sessions, and a click on a build opens its session. The server gives the widget its content, and it tells the IDE to refresh it when a build changes.

Some details:

- **Running tasks** are a guess. The API that the hook uses reports only finished tasks, so the hook lists the tasks
  that did not finish but whose dependencies did.
- **Lost builds** are builds whose Gradle daemon stopped before they ended. The file has the process id of the daemon,
  and the server checks that this process is still alive.
- **Limits:** the server keeps the newest 200 finished builds for up to 7 days, and the page shows up to 50 builds.
  The server deletes older files when it reads the folder.
- **Location** of the files: `%LOCALAPPDATA%\gradle-runs\runs` on Windows,
  `~/Library/Application Support/gradle-runs/runs` on macOS and `~/.local/state/gradle-runs/runs`
  (or `$XDG_STATE_HOME/gradle-runs/runs`) on Linux.

## Uninstall

Click **Uninstall hook** at the bottom of the tool window, then delete the app files.

## Development

Run the tests with `node --test gradle-runs/server.test.mjs`.
To try a change, copy `gradle-runs.yaml` and the `gradle-runs` folder into `~/.air/apps/` again.
