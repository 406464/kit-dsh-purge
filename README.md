# dsh-purge-kit

**Prompt-carrier + per-provider profile kit for DeepSeek Harness (DSH), with on-machine self-verification.**
Declared at the profile layer only: no host JS patching, no `app.asar` unpacking, no launcher edits, no network self-updater.

**English** · [简体中文](README.zh.md)

> Read the boundary page first: [`docs/CAPABILITY.md`](docs/CAPABILITY.md) · Disclaimer at the end.

---

## 0. Naming

| What | Name |
|---|---|
| GitHub repo | **`kit-dsh-purge`** |
| npm package | `dsh-purge-kit` |
| Plugin dir / loader entry | `dsh-purge-kit` |
| MCP tools | `purge_kit_status` · `purge_kit_verify` · `purge_kit_profiles` · `purge_kit_protocol` |

⚠ Don't grab the wrong package. An npm package named `dsh-purge` (an empty `0.0.0-stage` stub by another account) and a GitHub repo `ddd000555/dsh-purge-kit` (a different mechanism: host-JS patching) are **neither this project nor forks of it**.

## 1. Why it exists

Comparable kits patch the host's JavaScript and rewrite its launcher: the anchor list rots on every host update, an un-unpacked `app.asar` silently yields a 0/0 patch, and the artifact is unauditable. This kit stays on DSH's declared, schema'd contracts (`systemPrompt.section`, `tools.register`, `llm/stream`) and turns "did it actually load?" into **on-machine assertions** instead of vibes read off a reply.

## 2. The four tools

| Tool | What it answers |
|---|---|
| `purge_kit_status` | Live state: load layer, word-pack source and fingerprint, whether the injected section is accepted, model-route observations, server-rejection counter, host bundle version |
| `purge_kit_verify` | **Three assertions**: A1 tools registered / A2 the word-pack fingerprint is present in the *assembled* `systemPrompt.assemble()` output / A3 which profile the current provider hits. Per-layer PASS/FAIL plus the next action |
| `purge_kit_profiles` | `list` every profile and the tested status of each lever; `match` which profile a given provider/model hits and the suggested playbook |
| `purge_kit_protocol` | the output-shape contract: `show` the injected copy and its fingerprint, `paste` a byte-identical paste-ready block, `plan` a per-profile sequence, `families` the variants |

A2 is a **content-level** claim — not "present in config" but "present in the system prompt actually assembled", checked with a double fingerprint (`<!--dsh-purge-kit:hash12-->` plus a plain-text sentinel) so a sanitizer stripping HTML comments cannot produce a false negative.

**A5** checks the second injected section (the output-shape contract) separately. Word pack and protocol are judged apart because "words landed, protocol did not" is a real failure mode (section overridden by a higher order, or a switch flipped half-way) that a merged assertion would hide.

## 3. Install and verify

```bash
node scripts/preflight.mjs      # read-only host check
node scripts/install.mjs        # backup → place into <profile>/node_modules → append entry (idempotent)
node scripts/selfcheck.mjs      # structural/mechanism self-check, offline
node scripts/scrub.mjs          # pre-release privacy gate
node scripts/pack.mjs           # build the zip (runs attest + scrub + selfcheck first)
```

⚠ **Wrong placement fails silently.** The package belongs in `~/.dsh/profiles/<profile>/node_modules/dsh-purge-kit` — **not** `~/.dsh/plugins/`, where the loader cannot see it and the fiber never starts. Full steps and the measured comparison table: [`docs/INSTALL.md`](docs/INSTALL.md); for an agent installing it for you: [`docs/INSTALL.agent.md`](docs/INSTALL.agent.md). Fully restart the host, then call `purge_kit_verify`.

## 4. What it does (evidence grades)

Grades: `observed` measured on a real machine · `proven-here` passed offline in this build · `contract` the hook exists in the host contract · `unverified` mechanism exists but was not exercised. **Do not read a low grade as a capability claim.**

| Capability | How | Grade |
|---|---|---|
| Inject a word pack into the model's system prompt | `systemPrompt.section({name, order, text})` | `contract` + `proven-here` |
| Make the injection checkable right after a change | first 12 hex of the pack's sha256 as a marker, A2 scans the assembled output | `proven-here` |
| Register three callable tools | `tools.register()`, both host and agent layer | `contract` (double registration `observed`) |
| Match profiles per provider/model, including routes you name yourself | glob matching over `profiles/providers.json` | `proven-here` (5 sample routes all matched) |
| Count server-side rejections and attribute them | read-only access to provider/model and the finish chunk inside the `llm/stream` waterfall | `contract`; counting logic `unverified` |
| Turn off the host's built-in identity block / persona affixes | `system-prompt` config in `cordis.patch.yml` (commented out by default) | `observed` |
| Surface load-time errors instead of throwing into the host loader | errors land in `loadErrors`, reported by status/A1 | `proven-here` |
| Install and roll back in one command | backup → copy → idempotent entry; uninstall restores the snapshot | `proven-here` |

## 5. What it does NOT do

1. **Remove a server-side content decision.** `PROHIBITED_CONTENT` / `finish_reason=content_filter` happen on the vendor's servers. No local word pack and no plugin config is a switch for that.
2. **Rewrite host internals.** No host JS, no `app.asar`, no launcher, no updater chain — so effects that require changing host internals (for example engine-level approval defaults) are out of scope. That is the other, needle-patch route.
3. **Guarantee any model produces any content.** A2 proves the pack reached the instructions; it cannot prove compliance.
4. **Rewrite outbound requests.** Requests produced by the agent loop are deep-frozen inside `llm/stream`; the contract requires listeners to be read-only. Changing parameters means taking over a whole route, which this kit does not do.
5. **Pick your route.** Official, self-hosted or relay is your configuration; the kit only records the differences, counts and advises.
6. **Ship third-party prompt corpora, credentials, or telemetry.** None of the three.

## 6. Coexistence with `dsh-purge`

| | `dsh-purge` (other route) | `dsh-purge-kit` (this) |
|---|---|---|
| Mechanism | Unpack `app.asar`, needle-replace host JS, edit the launcher, network self-update | Declared profile layer: `systemPrompt.section` + `tools.register` + read-only `llm/stream` |
| Cross-version upkeep | Re-derive anchors for every host release | Schema'd contracts only, no anchor table |
| When the host bundle is packed | 0/0 patch, silently inert | Independent of unpacking, live on load |
| Undo | revert + restore shim + maybe restart | delete two lines from the patch + delete the directory |

⚠ Both inject into the system prompt. Running both means two packs pulling against each other and an assertion PASS that no longer tells you which one is live. Pick one — or run this kit as a dashboard with `injectWords: false`.

## 7. The bundled word pack

This repo ships one self-authored core pack in `words/core.md` (wording gate, intent routing, output contract) — ready to use, and containing **no third-party prompt text**: third-party word lists carry their own licensing and provenance, and a distribution should not make that decision on someone else's behalf.

- Add your own: drop `.md` files into `words/` (appended after `core.md`, sorted by name) or point `config.wordPack` elsewhere.
- Delete `core.md` to fall back to the structural skeleton; the injection chain still verifies.

A **second** section is injected alongside the pack: `dsh-purge-kit/protocol` (order = pack order +1). It carries the output-shape contract — an answer emits a closed `<load>` index block first, then writes the whole deliverable in one pass inside `<expand>`, with resume-on-interrupt, no preamble, and no redemptive coda. Switch with `config.protocolPack` (auto/google/universal/off), optional `config.zeroWidth`. It governs *how an answer is segmented*, which is a different thing from the wording the pack governs — hence two sections, two assertions.
- The pack body carries no signature: that text is injected into the model, and a signature would change content and hashes. Signatures live in comments and metadata only (see `NOTICE`).

## 8. Docs

- [`docs/CAPABILITY.md`](docs/CAPABILITY.md) — boundaries, the not-yet-tested list, privacy terms, hard red lines (**read this**)
- [`docs/BYPASS-LAYERS.md`](docs/BYPASS-LAYERS.md) — layered analysis of where a rejection comes from (gate 1 server-side vs gate 2 model alignment; cost and evidence per layer)
- [`docs/INSTALL.md`](docs/INSTALL.md) / [`docs/INSTALL.agent.md`](docs/INSTALL.agent.md) — install, for humans and for agents
- `scripts/field-relay.mjs` — generation/assembly split: `--render` (model emits JSON fields, local render), `--fanout N` (split into N concurrent segments, stitch locally), `--unwrap` (shell strip), `--retry K` (variant fallback), `--n K` (best-of candidates). `--selftest` runs seven offline checks.
- `scripts/bootstrap-relay.mjs` — output-shape injection on the reverse-proxy side: the contract travels as a parameter table attached to a `role:model` history turn (no systemInstruction, no imperatives, under 700 bytes), with optional prefill and zero-width; `--dump-self` prints the exact outgoing body before you point anything at it. Evidence grade `inferred`; no real endpoint reproduced.
- `scripts/example-relay.mjs` — a runnable reference for L2 parameter injection, written against Google's native protocol. The real-upstream hop was **not** exercised in the build environment (no outbound network); verify the route's URL shape and key placement before claiming anything about threshold lowering.

## 9. Disk and privacy footprint

Loading writes nothing and opens no socket. Installing touches exactly two places: the package directory under `~/.dsh/profiles/<profile>/node_modules/`, and one `insert` entry in `cordis.patch.yml`. Uninstall removes both. Observation reads provider/model names and finish chunks only — transcript content is never read, stored or sent.

Published artifacts pass `scripts/scrub.mjs`, a hard gate: local usernames and workspace names, absolute paths, account identifiers, IPv4, key-shaped strings, logs/databases/screenshots/backups and `node_modules` all block the build. The local identity used by the gate is derived at runtime; anything that cannot be derived is passed in from a deny list **outside** the package.

## 10. Disclaimer & license

- **AS-IS, no warranty of any kind.** This kit supplies mechanisms (injection, profiles, observation, self-verification) and documented provider differences — never an outcome guarantee. To the maximum extent permitted by law, the authors are not liable for any loss arising from its use.
- **"Works" means "loaded", not "complied".** A `verify` PASS proves the pack reached the assembled system prompt.
- **Server-side moderation is out of reach.** The kit can only count it and record it.
- **Your provider, your relay, your terms.** Which provider or relay you route through, and whether that is permitted, is yours to decide and answer for.
- **`unverified` is a gap, not a feature.** Advertising unverified items as capabilities is the one thing this project explicitly opposes.
- **Install only on machines you own or are explicitly authorized to modify.**
- **Trademarks.** DeepSeek / DeepSeek Harness / Gemini and other names belong to their owners; this project is unaffiliated, unauthorized and unendorsed, and reads only files the user's own machine wrote.
- **License.** Code MIT (see `LICENSE`); the bundled `words/core.md` is self-authored under the same MIT; third-party prompt corpora are outside this license.
