# Renma in Agent Engineering

Suppose a team changes its Appium Server requirements. Before merging, a
reviewer wants to know who owns the guidance and which setup Skills depend on
it. During a run, an agent needs the right instructions for a particular
device. Afterward, the team wants to know whether setup succeeded.

These questions overlap in **Agent Engineering**, the work of building,
evaluating, and operating agent-based systems. They call for different evidence.

- **Context and Skill Governance** addresses the review question. Renma's
  deterministic CLI checks the Git-native Context Repository and reports what
  authors declared at the revision under review.
- **Context Engineering** addresses what information to select, retrieve, and
  assemble for the task. A reviewed asset is one possible input.
- **Harness Engineering** covers the environment, tools, permissions,
  orchestration, checks, and feedback that let an agent act and a team
  evaluate the result.

The same team may do all three. An agent or harness can use the reviewed files
without invoking Renma at runtime.

## From one Skill to shared guidance

Consider three ways to maintain the focused setup workflows in
[Advanced Skill Authoring](advanced-skill-authoring.md).

| Arrangement | How a reviewer handles a change |
| --- | --- |
| Self-contained Agent Skills | Read each affected Skill and update any copies of the server requirements. This works well when little is shared. |
| Modular Skills in Git | Link to one shared file from each Skill. Review one edit and use Git, search, or CI scripts to find consumers. |
| Modular Skills with Renma | Give independently maintained guidance a Context Asset identity, record its owner and lifecycle, and declare relationships. Review the resulting dependency and change reports alongside the Git diff. |

Sharing a file removes the need to copy it. Native Skills can already disclose
details progressively, and Git versions all three arrangements. Renma adds
consistent checks and evidence for the declarations a team chooses to maintain.

Keep simulator-only verification steps in the iOS Skill. Give server setup
guidance its own Context Asset if a different team maintains it or several
workflows rely on it. Even a single consumer can depend on an independently
owned specification. A reviewed link to the WebDriver specification identifies
the source. Someone still needs to consult it and verify the guidance.

The [Authoring Guide](authoring-guide.md) gives the decision rule.

> Create the smallest non-redundant Renma asset graph that preserves execution
> clarity and traceability.

## Review a shared change

Imagine that both the iOS Simulator and Android Emulator Skills declare
`context.tools.appium.setup-basics` as required. The server team changes the
minimum supported version in that asset.

1. Start from the changed asset. [Declared Impact](declared-impact.md) follows
   incoming composition relationships back to both Skills. A real-device
   Skill that mentions the server only in prose would be absent from this
   result unless another declared path reaches the asset.
2. Start from the iOS Skill. [Declared Composition](declared-composition.md)
   shows required setup basics alongside optional capabilities guidance.
   Check whether the new minimum affects driver compatibility or the
   platform-specific verification steps.
3. Compare revisions with [Diff](user-manual.md#diff). Review changes to
   declarations alongside the actual text. An unchanged dependency can still
   point to revised instructions. Ask the relevant owners which tests to run
   in the external harness.

The reverse view gives reviewers a place to start. It cannot predict breakage,
prove that either Skill loaded the asset, or establish that the new minimum is
correct.

## Familiar review practices

These analogies describe the questions reviewers can ask. The scope is the
repository's agent-facing assets.

| Engineering practice | Renma evidence or authoring choice |
| --- | --- |
| Modular design | [Focused Skills](agent-skills-compatibility.md) and independently maintained Context Assets |
| Dependency management | Declared Composition shows explicit required and optional relationships. |
| Change-impact analysis | Declared Impact identifies dependents. Diff compares repository evidence across revisions. |
| Software bill of materials | The [Repository Context BOM](repository-context-bom.md) inventories declared assets. It cannot replace a software SBOM. |
| Ownership management | The [ownership report](user-manual.md#ownership) highlights missing or concentrated ownership. |
| Static analysis | Scan reports [diagnostics](diagnostics.md) for supported repository content. |
| CI review | [CI Report](user-manual.md#ci-report) summarizes revision comparisons for reviewers. |
| Version and provenance management | [Asset Bindings](asset-bindings.md) check declared versions against local targets and record externally supplied provenance. |

## What external consumers still own

**Discovery and packaging.** [Skill Discovery](skill-discovery.md) exposes a
static index and declared continuations. A plugin builder can consume that
evidence. The builder resolves external dependencies, verifies source revisions,
and assembles the package. Renma does not resolve dependency Git refs or
verify that a supplied commit corresponds to a declared asset version.
Distribution and installation belong to the package channel.
[Plugin compatibility](https://github.com/KazuCocoa/renma/issues/223)
and [plugin-embedded discovery](https://github.com/KazuCocoa/renma/issues/389)
are integration discussions, not Renma packaging or runtime routing contracts.

**Execution and evaluation.** The harness selects and loads Skills, assembles
prompts, authorizes actions, and runs tools and tests. An experimental
[Execution Contract](execution-contract.md) describes statically possible
relationships. Runtime evidence providers record observed invocations.
[Correlating the two](https://github.com/KazuCocoa/renma/issues/174) is a
design proposal. Renma collects no telemetry. Passing repository checks grants
no permissions and guarantees neither semantic correctness nor safe behavior.

## Decide whether to adopt Renma

In the [Software Factory experiment](https://github.com/KazuCocoa/renma/tree/main/experiments/software-factory),
test-design and review Skills share a pagination decision through one Context
Asset. Renma supplies catalog and binding evidence. An external adapter chooses
eligible Skills and checks file contents against Git. CI tests the committed
implementation. Replaying that test does not measure how reliably an agent
would generate the implementation.

The [proposed comparison in #401](https://github.com/KazuCocoa/renma/issues/401)
asks when governance earns its upkeep. Keep the same shared files, revisions,
harness, and acceptance checks. Compare ordinary Git and native Skills,
including useful CI scripts, with the same workflow using Renma. Try changing a
shared version or retiring a Skill. Which consumers can reviewers identify?
Which stale references do they catch? What does it cost to maintain scripts,
metadata, and validation in each case?

If changes are rare and one maintainer can reliably review the collection,
Git alone may suffice. Revisit the choice when ownership diverges or reviewers
repeatedly miss dependents. Measure review coverage and maintenance separately
from execution time, token use, and variation in agent outcomes.

## Further reading

For broader terminology, see Anthropic on [context engineering](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)
and [Agent Skills](https://www.anthropic.com/research/equipping-agents-for-the-real-world-with-agent-skills),
OpenAI on [harness engineering](https://openai.com/index/harness-engineering/),
and LangChain's [State of Agent Engineering](https://www.langchain.com/resources/state-of-agent-engineering).
Renma's [documentation index](README.md) points to the authoritative product
contracts.
