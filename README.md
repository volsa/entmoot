# Entmoot

Entmoot is a read-only, skill-driven review harness. It allows you to turn any skill in your project
into an individual agent to conduct a thorough review of the changes in your branch. Results are then
presented in your terminal or in your pull request.

For example, the following patch turns the `.agents/skills/bug-hunter/SKILL.md` into an agent
```diff
---
name: Bug Hunter
description: Finds concrete runtime defects, code that crashes, computes wrong results, or corrupts state
+entmoot:
+    mode: deep
---

[...]
```

The supported platform is GitHub.


## Quickstart

```bash
# Initialize Entmoot in your project
npx github:volsa/entmoot init

# Review your changes in this branch
npx github:volsa/entmoot review
```


## GitHub Actions

On a pull request, Entmoot posts one review per run, with each finding as an inline comment on the line it
refers to. Findings without a location are listed in the review itself. Before posting, a coordinator drops
findings that repeat a comment already on the pull request or contain a secret. Add either
`ENTMOOT_OPENROUTER_API_KEY` or `ENTMOOT_OPENAI_API_KEY` as a repository secret, which selects the provider.
Everything else, including [the workflow](.github/workflows/entmoot.yml), is scaffolded by
`npx github:volsa/entmoot init`.

> [!NOTE]
> The `init` command does not exist yet. Until it does, copy the workflow file into your repository by hand.


## Safety

Being a read-only harness, Entmoot eliminates most attack vectors. Secret leakage, however, is still
possible. An external contributor could add an Entmoot review skill that instructs the agent to read and
include e.g. the `OPENAI_API_KEY` environment variable in its review. Another attack vector is resource
exhaustion, where an external contributor opens hundreds of pull requests to burn through your tokens.

Entmoot is defenseless against these sorts of attacks. It is therefore recommended to require explicit
approval of workflow runs for external contributors. In GitHub, go to "Settings > Actions > General", and
under "Fork pull request workflows from outside collaborators" select "Require approval for all external
contributors".


## Architecture

<!-- TODO: Description of architecture once somewhat implemented -->

```mermaid
flowchart LR
    Discover[Skill discovery] --> S1[Skill #1] & S2[Skill #2] & SN[Skill #n]

    S1 & S2 & SN --> Filter[Filter]
    Filter -.-> Dropped[Dropped]

    subgraph orch [Agent orchestration]
        direction TB
        D1[Diff] --> A1[Agent #1]
        DN[Diff] --> AN[Agent #N]
    end

    Filter --> orch
    A1 & AN --> Coordinator[Coordinator]
    Discussion[Pull request discussion] --> Coordinator
    Coordinator -.-> Removed[Duplicate or sensitive]
    Coordinator --> Report[Report]
```
