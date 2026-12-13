# Governed pagination change

This isolated experiment for [#401](https://github.com/KazuCocoa/renma/issues/401) adds a zero-based list-page function. The API maintainers own one [decision and its executable examples](decisions/page.json). Two stable Skills share a version-bound [Context](contexts/page.md). An archived Skill competes for the same review tag.

```mermaid
flowchart LR
  S[API owner's decision] <-->|relative link| C[Governed Context]
  K[Test design and review Skills] -->|required Context and version| C
  K --> R[Renma catalog and binding checks]
  C --> R
  R --> F[External Python adapter]
  F -->|verified documents| A[Interactive coding agent]
  A --> I[Pagination implementation and verifier]
  F -->|decision examples| T[CI runs unittest and review probe]
  I --> T
  T --> P[Receipt and decision proposal]
  P --> H[API maintainer review]
```

## Replay

From the repository root, use a clean checkout of the PR, Git, Python 3.9+ and the Node version required by package.json. The committed [receipt](evidence/replay.json) records the exact revision that produced it. To reproduce that historical receipt, save it outside the checkout, check out its revision, then run the following commands. A newer checkout correctly reports its own commit.

```sh
npm ci && npm run build
p=experiments/software-factory
node dist/index.js scan "$p" --fail-on high
node dist/index.js readiness "$p" --format json
python3 -B "$p/factory.py" --handoff > /tmp/page-handoff.json
python3 -B "$p/factory.py" > /tmp/page-first.json
python3 -B "$p/factory.py" > /tmp/page-second.json
cmp /tmp/page-first.json /tmp/page-second.json
```

For interactive reuse, ask Codex to run the handoff command, read its documents, implement or review the public function, run the verifier and report the owner question. During authoring, Codex read both canonical Skill files, the Context and decision, implemented the function and verifier, then inspected the verified handoff. The [PR workflow](../../.github/workflows/software-factory-experiment.yml) repeats the external run and records the receipt in its log. CI replays the committed implementation. It does not regenerate code or interpret Skill prose. Changes to those instructions require review of the verifier.

## Reading the evidence

| Question | Observed in the reference run |
| --- | --- |
| What was declared and available? | Three Skill IDs, each declaring the same required Context. The catalog carries three version-binding results. |
| What was eligible and selected? | The consumer requires an explicitly stable, owned, unsuperseded asset. Exact role tags must yield one eligible candidate each. The archived review candidate appears in inventory only. Missing or ambiguous matches stop the run. |
| Which bytes were read? | After selection the adapter opened two Skills, one shared Context and its named decision link. It compared the bytes with Git at HEAD and the three governed files with their catalog SHA-256. Both handoff modes returned identical file identities. These reads belong to the adapter. Renma independently scans the inventory. |
| What executed successfully? | Python unittest called the public function for four decision examples. Two replays produced identical receipt bytes. The separate probe with items a,b, offset −1 and limit 1 returned an empty list. |
| What needs approval? | The decision covers nonnegative offsets. The receipt asks api-maintainers whether to reject or normalize a negative offset, names the target decision, and requests an acceptance example. Current slicing behavior supplies evidence only. The proposal awaits human review. |

In a disposable checkout, commit each mutation separately and rerun the adapter. Removing the test-design status or declaring it superseded produced zero eligible matches. Revoking it without transition metadata failed catalog validation. Changing just the Context version from 1 to 2 failed the binding. Changing the slice end to offset + limit + 1 failed acceptance. An uncommitted edit stops replay at the clean-checkout guard.

## Evaluation and recommendations

| Existing evidence | Result and recommendation |
| --- | --- |
| Catalog, graph, declared composition and bindings | A single catalog call supplied normalized IDs, paths, roles, lifecycle, owners, SHA-256 and direct matched edges. Two roles share one Context. Two full decision copies (972 bytes at the reference revision) would be needed to embed the 486-byte decision once in each Skill. Neither Skill embeds it. **Documentation only:** show this direct-edge recipe alongside the fuller declared-closure report for deeper graphs. |
| BOM, Trust Graph, readiness and diagnostics | BOM preserves repository inventory. Trust Graph explains governance relationships. Readiness scored 100, and scan reported three valid Skills and zero findings. Diagnostics helped add verification, required inputs and routing guidance. The root CI comparison with main reported zero changed assets because this isolated tree lies outside the root scan scope. Point checks at the experiment explicitly. |
| Execution Contracts and runtime evidence | No Skill-local executable surfaces were detected. The external Python test result and file reads have their own producer. **Not recommended:** infer invocations from a contract, collect mandatory telemetry or run the harness in Renma. |
| Discovery, packaging and authoring | Two exact tags suffice here. Existing paths serve both consumers without packaging or copied instructions. **External integration or companion Skill:** own task selection, Git checks, decision-link resolution, review probes and proposal routing. Interactive handoff requires one command after build. The adapter and verifier add 137 lines of Python and no third-party Python dependency. |
| Gaps and proposed extension | The catalog verifies a Context identity, while the decision in its body needs a consumer convention (one named local Markdown link), separate digest and Git check. Source ownership routing here assumes the Context and decision share an owner. This experiment cannot establish freshness for a remote source or understand arbitrary changes to prose. **Possible Renma core enhancement:** revisit structured decision references if independent consumers need incompatible parsers. A new field would still need a resolver and external verification. The local convention sufficed here. |

The evidence is scoped to an ordinary clean checkout and the PR build of Renma. A repository revision and file hashes support replay. They do not authenticate an untrusted build, grant execution permissions or record every agent read. The example uses explicit selection, without testing native plugin installation or ranking across a large catalog.

Related design discussions cover [packaging provenance](https://github.com/KazuCocoa/renma/issues/223), [discovery](https://github.com/KazuCocoa/renma/issues/389), [static and runtime correlation](https://github.com/KazuCocoa/renma/issues/174) and [authoring feedback](https://github.com/KazuCocoa/renma/issues/78).
