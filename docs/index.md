---
title: Git-native context and skill governance for agent engineering
description: Renma is a Git-native Context Repository and deterministic CLI for reviewing Agent Skills, shared knowledge, ownership, and declared dependencies.
head:
  - [meta, { property: og:title, content: "Renma · Git-native context and skill governance for agent engineering" }]
  - [meta, { property: og:description, content: "Review Agent Skills and shared knowledge in Git. See who owns them and which declared dependencies a change may affect." }]
  - [meta, { property: og:type, content: website }]
  - [meta, { property: og:image, content: "https://kazucocoa.github.io/renma/branding/renma-logo.png" }]
  - [meta, { property: og:image:alt, content: "Renma" }]
  - [meta, { name: twitter:card, content: summary_large_image }]
---

<div id="renma" class="intro">
  <img src="/branding/renma-logo.png" alt="Renma" width="785" height="323" />
  <h1>Git-native context and skill governance for agent engineering.</h1>
  <p>Review Agent Skills and shared knowledge in a Git-native Context Repository.
  Renma’s deterministic CLI checks ownership, lifecycle, and declared relationships
  across the files your agents, plugins, and workflows use.</p>
  <nav aria-label="Get started with Renma">

[Get Started](#quick-start) [Documentation](README.md) [GitHub](https://github.com/KazuCocoa/renma)

  </nav>
</div>

## Why A Context Repository?

One setup Skill can be easy to review. When several teams copy the same
specification into different Skills, a single change can leave stale instructions,
broken links, and no clear owner for the fix.

A Context Asset gives independently maintained knowledge a stable identity,
owner, and lifecycle in Git. The authoritative source can stay elsewhere.
Reviewing a reference does not verify the source’s contents or grant access.

### One change, two setup workflows

Suppose the server team raises the minimum Appium Server version. Both
[setup Skills](advanced-skill-authoring.md) declare the same required Context
Asset, but each keeps its own steps and verification criteria.

<div class="branches">
  <div><strong>Shared Context Asset</strong>Appium setup basics</div>
  <div><strong>iOS Simulator Skill</strong>Verify a simulator session</div>
  <div><strong>Android Emulator Skill</strong>Verify an emulator session</div>
</div>

[Declared Impact](declared-impact.md) traces the changed asset back to both
Skills. Reviewers can ask each owner to check driver compatibility. A mention
in prose alone creates no such dependency. The external harness runs the tests.

## Where Renma Fits

Agent engineering spans building, evaluating, and operating agent systems.
Context engineering covers what information to retrieve and assemble for a
task. Harness engineering covers tools, orchestration, permissions, and
feedback. These responsibilities overlap.

<div class="branches">
  <div><strong>Git-reviewed Context Repository</strong>Agent Skills · Context Assets · Context Lenses</div>
  <div><strong>Renma → review evidence</strong>People and CI inspect declarations and changes.</div>
  <div><strong>External consumers → execution</strong>Builders package assets. Agents and harnesses use them directly.</div>
</div>

Renma adds optional **context and skill governance** at the repository layer.
Consumers can use the files without calling Renma at runtime.

## What Renma Checks

| Review question | Explore |
| --- | --- |
| Which Skills and assets exist? | [Catalog](user-manual.md#catalog) |
| Who owns them? | [Ownership](user-manual.md#ownership) |
| Which dependencies are required or optional? | [Graph](user-manual.md#graph) and [Declared Composition](declared-composition.md) |
| Which declared dependents may be affected? | [Declared Impact](declared-impact.md) |
| What changed between revisions? | [Diff](user-manual.md#diff) |
| Which repository checks raised findings? | [Scan](user-manual.md#scan) and [Diagnostics](diagnostics.md) |
| What needs attention in a pull request? | [CI Report](user-manual.md#ci-report) |
| Which assets and relationships does this snapshot declare? | [Repository Context BOM](repository-context-bom.md) |
| Which exact versions are declared and what provenance was supplied? | [Asset Bindings](asset-bindings.md) |
| Where can static Skill Discovery start and continue? | [Skill Index](skill-discovery.md) |

## Product Boundary

The Skill Index describes published entrypoints and declared continuations.
Renma does not choose Skills, assemble prompts, load live Context, execute
workflows, or collect telemetry. Builders resolve external dependencies,
verify provenance, and package plugins. A declared version alone cannot
verify a supplied commit.

[Security checks](security-policy.md) cover supported repository declarations
and instructions. They cannot enforce runtime permissions or guarantee correct
or safe agent behavior.

## When to Adopt Renma

- **Independent Skills** keep each workflow self-contained. A few stable
  Skills with little shared knowledge may be easy for one maintainer to review.
- **Modular Skills in Git** can share Markdown, disclose detail progressively,
  and use version history, CI, and custom checks. Keep that approach if it
  already answers your review questions.
- **Modular Skills with Renma** add consistent ownership, lifecycle, and
  dependency reports across teams and consumers. Consider them when specs
  change often or reviewers struggle to trace changes across workflows.

Compare the work of maintaining metadata and validation with the work of
checking each change manually or maintaining your own scripts.

## Quick Start

Run these read-only checks from your repository root with Node.js and npm.

```bash
npx renma scan . --fail-on high
npx renma catalog . --format markdown
npx renma graph . --format markdown
npx renma readiness . --format markdown
```

## Read Next

- [Renma in Agent Engineering](https://github.com/KazuCocoa/renma/blob/8b2054a41c6ede5366e906d25a441e60dbe43dbb/docs/agent-engineering.md) explores the Appium example and adoption trade-offs.
- [User Manual](user-manual.md) and [Documentation Index](README.md) cover commands and reference material.
- [Authoring Guide](authoring-guide.md), [Advanced Skill Authoring](advanced-skill-authoring.md), and [Examples](https://github.com/KazuCocoa/renma/tree/main/examples) show how to structure a repository.
- [Agent Skills Compatibility](agent-skills-compatibility.md), [Machine-Readable JSON Compatibility](machine-readable-json.md), and the [Changelog](changelog.md) cover compatibility and releases.

<style scoped>
.intro {
  padding: clamp(20px, 4vw, 40px);
  border-radius: 16px;
  background: var(--vp-c-bg-soft);
}
.intro img {
  width: 160px;
  height: auto;
}
.dark .intro img {
  background: #f6f6f7;
  border-radius: 8px;
  padding: 6px;
}
.intro h1 {
  margin: 20px 0;
  font-size: clamp(1.75rem, 3vw, 2.5rem);
  line-height: 1.15;
  text-wrap: balance;
}
.intro nav p {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin: 24px 0 0;
}
.intro nav a {
  padding: 8px 16px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 24px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 14px;
  font-weight: 600;
  text-decoration: none;
}
.intro nav a:first-child {
  color: var(--vp-button-brand-text);
  background: var(--vp-button-brand-hover-bg);
}
.intro nav a:hover {
  text-decoration: underline;
}
.branches {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 32px 12px;
  margin: 24px 0;
  text-align: center;
  font-size: 15px;
  line-height: 1.5;
}
.branches div {
  position: relative;
  padding: 14px;
  border-radius: 10px;
  background: var(--vp-c-bg-soft);
}
.branches strong {
  display: block;
}
.branches div:first-child {
  grid-column: 1 / -1;
  color: var(--vp-c-brand-1);
  background: var(--vp-c-brand-soft);
}
.branches div:first-child::after,
.branches div:nth-child(2)::before {
  content: "";
  position: absolute;
  height: 16px;
  border-left: 2px solid var(--vp-c-brand-2);
}
.branches div:first-child::after {
  top: 100%;
  left: calc(50% - 1px);
}
.branches div:nth-child(2)::before {
  bottom: 100%;
  left: 50%;
  width: calc(100% + 12px);
  border-top: 2px solid var(--vp-c-brand-2);
  border-right: 2px solid var(--vp-c-brand-2);
}
@media (max-width: 540px) {
  .intro nav a {
    flex: 1 0 100%;
    text-align: center;
  }
  .branches div {
    padding: 12px 6px;
    overflow-wrap: anywhere;
  }
}
</style>
