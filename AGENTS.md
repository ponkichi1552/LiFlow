This is an Expo/React Native mobile application. Prioritize mobile-first patterns, performance, and cross-platform compatibility.

At the start of work and when resuming it, read `docs/user-working-instructions.md` and the active work record. Carry forward open acceptance checks before making new changes.

## Agent models and local storage

- Prefer Windows for heavy tests, benchmarks and Android builds when available. Check capacity and concurrent use, verify the source revision and local changes, and keep the Mac responsive for editing and Apple-only tasks.
- Use regular ChatGPT for any work it can handle, including research, drafting, comparisons and review. Reserve Codex for work requiring workspace access, integration and verification. Apply the model choices below only to remaining delegated coding tasks.
- Do not use Luna models for sub-agents. Choose the delegated model according to the task and the user's latest instructions. Use `gpt-6.2-sol` for straightforward tasks and `gpt-6.3-astra` for complex reasoning. Keep reports concise and avoid duplicate work.
- Permanently remove temporary files, generated screenshots and obsolete build outputs once they have no remaining use. Do not move unused material to external storage merely to keep it.
- Keep necessary source, unique unadopted work, current verification records and retained user data organized by purpose. Verify copies by content before removing their originals during a storage migration; confirm that duplicates are identical before deleting them.

## Delegation for prediction and difficult bugs

- For prediction accuracy improvements and difficult bugs, the primary agent first defines the user outcome, the scope, and measurable acceptance criteria. Include the reproduction case or current baseline when available, the inputs to check, and the behavior that must be preserved.
- Delegate the investigation and improvement to `gpt-6.3-astra` with reasoning effort `xhigh`. Give Astra the objective and acceptance criteria, and leave the investigative and implementation approach to it. Ask for evidence of the result and any remaining uncertainties.
- The primary agent independently checks the result against the acceptance criteria before adopting the change or reporting completion. Reproduce bug fixes through the affected entry point and check relevant regressions. Compare prediction changes against the baseline on the same evaluation data, and use independent evaluation data when available.

## Task continuity and device capacity

- Treat a user's question, correction, or incident report as guidance for the active task. Check what actually happened after a failure, preserve completed results and pending inputs, and continue through a safe available method. If work remains, end the turn only at the user's instruction or when a specific technical or authorization dependency prevents further progress.
- Record batch-specific user instructions in the existing work record, including who owns each step, the total concurrency limit, and the evidence required for completion. Update the record when the user changes those instructions. Before starting or resuming the batch, check these requirements against the saved work state. Carry forward the assigned roles after a crash or interruption. When a handoff is needed, pass the work record, existing inputs, verified chat URLs, and last confirmed step, then confirm the recipient's role before proceeding.
- For ongoing multi-step work, keep the primary agent's own assignments, completed evidence, remaining work, and next action in the project work record. Maintain this record separately from the list of delegated cases. Reread it when resuming after a handoff, interruption, or context compaction, and update it as each assignment progresses.
- Check system memory pressure and free disk space before browser batches, builds, and large transfers. Recheck memory pressure and total open tab count before adding verification tabs. Reuse existing inputs and saved outputs. If the host shows memory pressure or an application crashes, stop the operation adding load, check the device and application state, and resume safely with fewer concurrent operations.
- Count every open verification tab toward the user's requested tab limit, including finished tabs. When using about seven chats, keep at most seven verification tabs open in total. Save and verify a finished result before closing its tab and opening the next. Keep file attachment and send operations sequential. Response generation may overlap within the tab limit.
- After a timeout or uncertain browser action, inspect the exact chat's posted messages, attachment and response before attempting another send. Report a request as sent only after the posted message is visible. Report a comparison as complete only after its response has finished and been saved.
- Verify the exact screen, setting, or data the user identified before making changes. Preserve existing files and test records until the user clearly authorizes their removal. When reporting verification, state the actual surfaces and scenarios checked, including any open gaps.
- When a step fails, fix and verify one occurrence before repeating it across cases. For recurring errors and incidents that disrupt the user's work, add the concrete preventive check to the project instructions or the existing workflow and apply it when resuming.

## Manual-analysis verification

- Verify the model and reasoning setting in the actual request before testing. Check the requested deadline across the app and HTTP transport, and inspect the effective output-token cap. Apply the user's specified limits to the actual test configuration.
- Check that the PDF, its product label and source URL, and the saved API response identify the same case. Verify the PDF hash before pairing inputs. Keep subagents within their assigned role and use the reviewer designated by the user.
- When the user assigns subagents to prepare inputs and coordinate comparisons, have them do that work and assign one operator to the shared browser. Use the designated normal chat to produce the initial answer and to reread the PDF after both answers are available. Before declaring the batch complete, match the saved comparisons to the full case list.
- Give every trial a unique output path and record the observed usage, latency and outcome before reusing a slot. Record unavailable measurements explicitly. Preserve the inputs for any outstanding comparison so it can resume from the existing API response.

## Weather service

- Use the configured LiFlow weather Supabase project via `EXPO_PUBLIC_WEATHER_SUPABASE_URL`. Preserve the on-device cache and its freshness rules when the network is unavailable. The optional self-hosted route is for explicitly configured deployments. Keep Google Cloud out of the weather retrieval and refresh path, and keep weather separate from account and sharing services.

## Canonical development source

- The canonical GitHub repository is `ponkichi1552/LiFlow` (`https://github.com/ponkichi1552/LiFlow`). `origin` points there.
- `jphacks/tkb_2633` is retained for history only. Do not push to, modify, archive, or delete that repository. The local `legacy-jphacks` remote has its push URL disabled.
- `main` is the canonical integrated development source. Reuse the current checkout and branch for the authorized task. Create another branch or worktree only when isolation is actually needed.
- After the authorized change passes its checks, integrate it into `main` and retire the completed branch. Do not leave completed work only on a feature branch while `main` falls behind.
- Preserve uncommitted work and unadopted experiments in a verified, recoverable archive before retiring their refs. A historical checkout is not the current app source. See `docs/development-workflow.md`.

## Expo has changed — do not trust your training data

Expo ships breaking changes every SDK release. APIs you remember are likely renamed, moved, or removed. Before writing any code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching versioned docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt — an index of all Expo docs with corrections to common LLM misconceptions. Follow its links to the specific page you need; never answer from memory.

## Commands

Use `bunx` instead of `npx` if the project uses bun (`bun.lock` present).

```bash
npx expo install <package>  # ALWAYS use instead of npm/yarn/pnpm/bun add — resolves SDK-compatible versions
npx expo start              # start the dev server
npx expo lint               # lint
npx tsc --noEmit            # typecheck
npx expo-doctor             # diagnose dependency and config issues
npx expo install --fix      # fix incompatible package versions
```

Run lint and typecheck before declaring any task done.

## Navigation & Routing

- Use **Expo Router** for all navigation. Routes live in `src/app/` — every file there is a screen, `_layout.tsx` files define navigators. Keep non-route code (components, hooks, utils) outside `src/app/`.
- Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.
- Docs: https://docs.expo.dev/router/introduction.md

## Building with EAS

Use EAS to build, sign, and submit the app in the cloud (`eas build`, `eas submit`) and to ship over-the-air updates (`eas update`) — no local Xcode or Android Studio required. Run EAS CLI as `bunx eas-cli <command>` in Bun projects, or `npx eas-cli@latest <command>` otherwise; substitute that for bare `eas` in docs examples.
Docs: https://docs.expo.dev/eas/index.md

## Rules

- If `ios/` and `android/` directories do not exist, they are generated (Continuous Native Generation). Never create or edit them by hand — configure native behavior in `app.json` and config plugins.
- Expo Go only includes its bundled native modules. After adding a library with native code, the app needs a development build: `npx expo run:ios|android` locally, or `eas build --profile development`.
- Prefer recommended Expo modules over third-party libraries, and check your available skills before adding dependencies. Docs: https://docs.expo.dev/versions/latest/index.md

## Preserve existing features

- Read `docs/feature-contracts.json` before changing an existing feature. These are acceptance requirements, including waste recurrence/onboarding/calendar labels and unknown-date chore activation.
- Keep the required behavior tests and screen wiring tests. Do not delete or relax a feature contract just to make a failing change pass. Change a contract only when the user's requested behavior changes, and explain it in the change report.
- `npm test` checks that required tests still exist and then executes them. CI independently checks the registry too. Restored or newly added behavior needs a regression test that fails when the behavior is removed.
- Compare the current main with the relevant feature branch before integration. A successful test suite without coverage for a missing feature is not proof that the integration preserved it.

## Test scope during UI redesign

- Read `docs/ui-design-rules.md` before UI/UX changes. Reuse `SettingsHeader`, `SettingsRow`, `SettingsGroup`, `SettingsAction`, `SettingsCheckbox` and `SettingsSegments`; keep action intent and theme colors consistent. Update the rules when the user changes an accepted design decision.
- Follow `docs/testing-strategy.md`. The user authorized removing brittle presentation checks on 2026-10-31.
- Preserve behavior, data integrity, authority, synchronization, input/save flows, navigation callbacks, accessibility and native compatibility checks even when their filenames contain `ui`, `screen` or `layout`.
- Do not pin font sizes, spacing, exact product colors, internal view counts or positions in required tests. Verify visual hierarchy, alignment, gestures and animation smoothness on actual screens during the final UI review.
- Keep feature contracts and Cloud security regressions registered. A `manualReview` reference records visual acceptance work; it is not an automated pass.
