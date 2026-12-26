# Static Asset Dependencies

Use static asset dependency views when a Skill, Context, or Lens depends on support
files as well as other Renma assets:

```bash
renma graph . --view dependencies --focus skill.release --format mermaid
renma graph . --view asset-impact --focus skills/git/scripts/create-tag.mjs --format markdown
```

These views expose file-reference topology for downstream selection and export
consumers; they do not implement export. The existing `full` graph separately
exposes `owns_local_resource` for cataloged Skill-local distribution contents,
plus reference and owner-provenance edges for Context/Lens scripts.
A consumer can combine that inventory with reference closure when it needs all
supported files belonging to a selected Skill.

Both views require `--focus`. JSON, Markdown, and Mermaid use the same finite,
cycle-safe closure. Focus accepts an exact asset ID or source path; an ambiguous
ID requires an exact path. JSON retains `renma.graph.v1` and adds
`dependencyTraversal.focusPath` and `dependencyTraversal.direction` only for
these views. Nodes retain content hashes and ownership evidence. Edges retain
kind, source path, declaration/binding evidence, and static reference location.
When the same source refers to a support target more than once, the shared
catalog retains the earliest detected reference as representative evidence.

## Relationships

The closure follows valid explicit composition (`requires`, `optional`, and
`applies_to`) and `statically_references` support edges. It includes optional
composition without claiming every referenced file is required at runtime.
`dependencies` traverses outgoing edges; `asset-impact` traverses incoming
edges and preserves their original direction.

For example, a Skill can declare another Skill:

```yaml
---
name: release
description: Prepare a release.
metadata:
  renma.id: skill.release
  renma.requires-skill: '["skill.git"]'
---
```

The helper Skill can refer to its script in its body:

```markdown
Run `scripts/create-tag.mjs`.
```

The dependency view then includes `skill.release → skill.git →
skills/git/scripts/create-tag.mjs`. Changing the script makes both Skills
visible in `asset-impact`, provided the static references exist.

Containment alone does not create this closure. An unused file in the same
`scripts/` directory is inventory, not evidence that its owning Skill uses it.
Ownership, policy inheritance, conflicts, general references, Discovery
continuations, and lifecycle relationships are excluded from traversal.
Existing `composition` and `impact` views continue to follow only explicit
composition.

## Context, Lens, and cross-distribution references

No additional dependency metadata is required. Markdown bodies can name
cataloged support files with links, quoted paths, or the existing bounded
helper-command grammar. For a Context at `contexts/release/policy.md`:

```markdown
Read [the script guide](../../skills/git/references/tagging.md).
Use `skills/git/assets/tag-format.json`.
Run `node skills/git/scripts/create-tag.mjs`.

[Local validator](scripts/validate.py)

Run: `python scripts/validate.py`
```

New cross-distribution Markdown references resolve exact relative paths from
the source document's directory. Paths beginning with `skills/`,
`.agents/skills/`, `contexts/`, or `lenses/` are repository-relative. Helper
commands in Contexts/Lenses resolve relative paths from their source document,
while explicit repository-root helper paths retain their existing meaning. Existing
Skill-local support references retain their Skill-relative and unique-basename
resolution behavior.

Cross-distribution resolution never guesses a repository-wide basename. It
rejects URLs, absolute paths, repository escapes, dynamic paths, directory
selectors, and globs. Only discovered, cataloged support targets (`script`,
`asset`, `reference`, `profile`, or `example`) become new static edges. It does
not fetch dependencies or install packages. Supported executable files under
`contexts/**` and `lenses/**` are discovered by default. An exact reference to
one of these scripts can also make that individual file inspectable under narrow
discovery globs; exclusions, depth/size limits, and symlink safety still apply.
Directory references never admit their children. Excluded, missing, unreadable,
or noncataloged targets do not become resolved edges. Files outside existing
catalog boundaries, such as repository `tools/` executables, remain available
through the separate `executable` view.

The shared catalog emits these resolved support edges once, so full graph,
BOM dependency/dependent rows, and Trust Graph also retain them. Reference
edges do not transfer policy or expand the Skill-local security inspection
boundary. Direct Context/Lens links to Context/Lens scripts also supply the
separate owner evidence described below; other references do not transfer ownership.

## Referenced data and media

An exact path under `contexts/` or `lenses/` can bring a supporting file into
the catalog as an `asset` even when the scan globs only select Markdown.
For example, link to `[Settings](assets/settings.json)` from
`contexts/release/policy.md`. If the JSON contains
`{"guide":"./guide.txt","logo":"lenses/shared/logo.png"}`, the dependency
view includes both `contexts/release/assets/guide.txt` and the logo.
Use `--view asset-impact --focus lenses/shared/logo.png` to trace the chain back.

- UTF-8 `.json`, `.jsonc`, `.jsonl`, `.txt`, `.yaml`, `.yml`, `.toml`,
  `.csv`, `.tsv` and `.xml` support files can supply further references.
  Use a quoted filename for a sibling data file or a literal path with a
  directory component. Skill-local resolution retains its existing rules.
- JSON, JSONC and JSONL use string values. Object keys are ignored even when
  the colon is on another line. CSV paths can appear in any column, as in
  `1,images/logo.png`. Commas inside double quotes stay within the field.
- Opaque files such as PNG, PDF and ZIP, and files detected as binary,
  are leaf nodes. Script classification still takes precedence under `scripts/`.
- Exclusions, size and depth limits, and symlink checks apply at every step.
  References do not assign an owner. Unreferenced siblings stay outside
  discovery unless selected by the configured globs.

## Context/Lens script parents

Scripts under Context/Lens roots do not require a README. Each inspected,
parser-eligible standalone Context or Lens that directly links the script is an
ownership candidate. Exact Markdown links (including reference-style links) supply
candidates; consumer Skills, prose path tokens, commands and Python/JavaScript
imports do not. Excluded, unreadable, oversized or otherwise uninspected sources
supply no candidate. Transitive references do not establish ownership.

One declared owner, or agreement among multiple declared owners, resolves the
effective owner. Conflicting declared owners produce `ownership.source: ambiguous`
and a null effective owner. With no valid declared owners the script is unowned.
Candidates without a declared owner remain in the evidence but do not vote.
Every candidate retains its asset ID/path, link locations and owner declaration
location. Multiple sources never collapse into one `inheritedFrom` parent,
even when their owners agree. Classification parent resolution describes source
asset multiplicity, separately from ownership agreement.

Owner-conflict diagnostics apply only to inspected, cataloged scripts. Missing,
excluded, or otherwise uninspected targets retain their existing reference and
inspection-coverage handling without acquiring ownership-conflict diagnostics.

Reference reachability and executable import dependencies remain independent of
ownership. All reference edges survive ambiguity; resolved ownership emits an
`inherits_owner` edge for each declaring source. Direct links do not imply
structural containment or policy inheritance. README-package reachability
requirements no longer apply; existing Skill-local reachability checks remain.

This owner resolution never inherits or merges security policies. Caller policy
evidence stays attached to each caller/invocation, even for callers with identical
owners. Scripts retain their script classification and inspection boundary.

## Interpretation

Static edges are evidence of references, not proof of runtime reads or script
execution. Reverse closure is change-review scope, not guaranteed breakage.
Unresolved composition remains visible in the forward view, but only uniquely
resolved, kind-correct targets are expanded. Missing support references do not
create speculative nodes. A closure is not a complete inventory or an assurance
that every runtime dependency was captured.

A script's own packages, imports, and portable environment are the responsibility
of its language and packaging tools (for example, Python tooling), rather than
Renma. This feature does not introduce a language import resolver. Use
[`graph --view executable`](user-manual.md#inspect-executable-relationships)
for the existing canonical script invocation and script dependency topology.
