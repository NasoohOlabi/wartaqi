# Wartaqi desktop fix requests

The [website assistant](assistant.md#send-to-t3) can queue a short issue description for a paired administrator. The browser never receives a T3 credential. The shared agent has no tool for this operation. The desktop makes outbound HTTPS requests and opens no listening port.

## Trust and review

- The site checks its signed browser session, expected identity, origin, administrator grant and explicit owner entry. It screens the brief for recognizable secrets, contact details, links and hidden formatting. This cannot identify every name or sensitive fact. Read the text before sending it.
- The desktop token can claim work only for its owner. It cannot create or edit requests. One desktop check claims at most one brief. The bridge asks on the unlocked Windows desktop. Closing the prompt, locking Windows or waiting 60 seconds declines it. Approval requires a second, single-use server authorization against the original session, grant and pairing.
- The bridge sends the reviewed brief over standard input to the local T3 CLI. The site cannot select a project, executable, provider, branch or runtime mode. T3 launches Codex GPT-6.2 Sol with high reasoning in a separate workspace based on `origin/main`. The bridge asks it to implement and test the fix with synthetic data and stop at a PR. This is a task instruction. T3 still has the permissions of its configured project. Review those permissions before approving a brief.
- A timeout can leave the launch outcome unknown. The bridge never retries a launch or reclaims an old job. Check T3 for `Wartaqi fix` and the first eight characters of the request ID before submitting another request. A started status confirms thread creation only.

## Pair one desktop

1. Apply [041](../neon/041-assistant-fixes.sql) to the private database after migration 040, inside one transaction with errors fatal. The default allowlist is empty. Do not copy production pairing data to test environments.
2. Verify the current T3 project's ID and checkout. Obtain a matching Windows CLI from the [official T3 releases](https://github.com/pingdotgg/t3code/releases), check the archive digest and extract it under the current user's local application data. Keep it separate from the machine-wide launcher. Check that the CLI can list the intended project without an incompatible migration warning.
3. Use Windows PowerShell 5.1 as the signed-in desktop user. From the reviewed repository root run `scripts\install-t3-fix-bridge.ps1 -ProjectId $projectId -Executable $cliPath -Desktop $desktopPath`. The installer copies a fixed worker to `%LOCALAPPDATA%\Wartaqi\T3FixBridge`, generates a random 256-bit bearer and protects it with Windows DPAPI for this user. It returns only the SHA-256 verifier. Store no token in the checkout, browser, railway variables or T3 settings.
4. Using private operator input, resolve the intended full administrator to exactly one active `app_accounts.auth_user_id`. In a transaction insert that value as `assistant_fix_owners.owner_user_id` and the hex-decoded verifier as `bridge_hash`. Abort on mismatches or conflicts. Never select every administrator or identify a person by display name. Each additional identity requires a separate explicit pairing.
5. After the new web deployment is healthy, run `scripts\install-t3-fix-bridge.ps1 -Enable`. Task Scheduler runs **Wartaqi - Review T3 fix requests** at limited privilege every five minutes during an interactive login. Checks require a matching T3 desktop and an unlocked session. They can wake a sleeping website. The bridge checks one request at a time. When the desktop version changes, verify and prepare the matching CLI again. Preparing the same project preserves the bearer.

## Disable and revoke

Run `scripts\install-t3-fix-bridge.ps1 -Disable` to stop future checks. For immediate revocation delete the corresponding allowlist entry through the private database operator channel. This also deletes its request history and invalidates unconsumed authorizations. Stop already running threads in T3. Revocation does not undo work that already started. To retire the integration, unregister the scheduled task and remove its local configuration. To rotate the token, revoke first, remove the old local configuration and pair again.

## Diagnostics

The site shows the last ten confirmed requests for up to seven days. Previews last five minutes, queued work expires after 24 hours, and a claimed request has ten minutes to obtain launch authorization. Unacknowledged starts expire ten minutes after authorization. The website removes expired history during maintenance. T3 retains its own project history independently.

Run `powershell.exe -NoProfile -NonInteractive -STA -File scripts\t3-fix-bridge.test.ps1` for offline checks. The database and browser tests use only synthetic data. A real request can use the coding provider and must come from the owner.
