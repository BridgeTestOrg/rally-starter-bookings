# Epic Implementer setup record

Written by `install epic-implementer` after approval. It holds the approved proposal and what each
write read back. It never holds a secret: credentials appear only as references.

## Approved proposal

- Repository: rally-starter-bookings
- Provider repository: BridgeTestOrg/rally-starter-bookings
- Bridge destination: https://bridgegpt-api.com
- Credential binding: credential_store:bapi:rally-starter-bookings
- proposal_digest: `b033f11b50be988f7bdfcf12730ce119728f5377764ed11198f61b6bd6ec7f89`

| Answer key | Decision | Approved effect |
|---|---|---|
| gate | approve | store_gate_and_defaults → repository_gate |
| dependency_install | approve | store_declaration → repository_gate.dependency_install |
| ci_database | keep | none |
| must_order_paths | keep | none |
| worker_database | keep | none |
| test_command | 1 test command given | qualify_saved_test_commands → repository_gate.local_commands (only_if_check_passes) |
| setup_pr | keep | none |
| merge_token | keep | none |
| reindex | keep | none |
| worker_mcp_grant | none selected | write_mcp_grant → mcp_grant |
| epic_server | none | write_epic_server_record → epic_server_record |
| epic_branch_ci | include | record_epic_branch_ci_decision → epic_branch_ci |
| approval_exemption | keep | none |
| launch_profile | skip | none |
| tool_visibility | approve | merge_profile_group → host_mcp_profile |

## Read-back

| Write | Status | Target | Detail |
|---|---|---|---|
| gate | in place | repository_gate |  |
| dependency_install | in place | repository_gate.dependency_install |  |
| test_command | in place | repository_gate.local_commands |  |
| worker_mcp_grant | in place | mcp_grant |  |
| epic_server | in place | epic_server_record |  |
| epic_branch_ci | in place | epic_branch_ci |  |
| approval_exemption | in place | github.rulesets |  |
| tool_visibility | in place | host_mcp_profile |  |

## Install commands

- `pnpm install --frozen-lockfile` in `.`; runs in each fresh worker worktree, and again only when pnpm-lock.yaml changes.

## Test trial

Passed the trial run. The test command is `pnpm test`.
