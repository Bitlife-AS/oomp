# OOMP — Oh! OOML Multi-Pack

**OOMP** is a transport and query-result format for bundling multiple [OOML](https://github.com/Bitlife-AS/ooml) artefacts that share a single namespace into one JSON document, while eliminating the repetition that naturally occurs across artefacts from the same namespace.

OOMP is a companion specification, not a language extension. It introduces no new modelling concepts and changes the meaning of nothing in the OOML Specification. A correctly formed OOMP document is always losslessly and deterministically expandable into the exact set of standalone OOML artefacts it represents.

---

## Why OOMP exists

A namespace publishing dozens or hundreds of related classes tends to repeat the same `ooml` version, `authors`, `license`, and namespace-prefixed FQN segments on every single artefact. That repetition is fully predictable from the namespace and a handful of shared defaults.

OOMP factors that repetition out once per package instead of once per artefact:

```json
{
	"ooml": "0.1.0",
	"fqn": "com.example.hr/Employee@1.0.0",
	"name": "Employee",
	"authors": ["Example Corp"],
	"license": "CC-BY-4.0",
	"extends": "com.example.hr/Person@^1.0.0",
	"description": "A person employed by the organisation."
}
```

becomes, alongside every other artefact in the same namespace:

```json
{
	"oomp": "0.1.0",
	"namespace": "com.example.hr",
	"common": {
		"ooml": "0.1.0",
		"authors": ["Example Corp"],
		"license": "CC-BY-4.0"
	},
	"classes": {
		"Employee@1.0.0": {
			"extends": "Person@^1.0.0",
			"description": "A person employed by the organisation."
		}
	}
}
```

On a real-world namespace of several hundred classes, the property-level deduplication shown above tends to shrink the document by something on the order of 10% — a real but modest saving, since most of an artefact's content (its own attributes, descriptions, and structure) isn't repetition and therefore isn't eliminated by `common` or namespace-stripping.

The more significant benefit is at the **transport level**. Fetching every artefact in a namespace individually means one HTTP request per artefact — hundreds of round trips for a namespace of any real size, each carrying its own connection and protocol overhead regardless of payload size. An OOMP document collapses that down to a single request. For namespace-scoped bulk retrieval, that reduction in request count typically matters far more than the reduction in payload size.

---

## What OOMP is

- A **registry and API response format** — the expected use case is a registry such as `registry.ooml.org` offering namespace-scoped bulk retrieval ("give me every artefact published under `org.schema`")
- A **lossless, deterministic encoding** — any conformant tool expands an OOMP document back into the exact standalone artefacts it represents, byte-for-byte equivalent modulo standard JSON formatting
- **Non-authoritative** — an OOMP document carries no identity or version of its own; it is not itself an OOML artefact

## What OOMP is not

- A new artefact type or modelling concept
- An authoring or drafting format
- A definition of how a registry computes, caches, or serves these documents (that belongs to the registry's own API design)
- A definition of pagination, filtering, authentication, or any other API-envelope concern

---

## How it works

**`common`** holds default property values merged into every entry. Any property an entry specifies explicitly always wins over the default.

**Entry keys** (`LocalName@version`) carry the local artefact name and exact version; the namespace is supplied once, at the package level.

**FQN-range properties** (`extends`, attribute slot `type`/`valueType`/`keyType`, `aliases` values, `metadata` keys) may omit the namespace prefix when referring to another artefact in the same package — a value containing `/` is already fully qualified and is left untouched.

**`name` inference** — if an entry omits `name`, it is inferred as exactly the local name from its entry key. This is deliberately just a fallback for the common case where a namespace's artefact names already double as good human-readable labels; an entry with an explicit, different `name` is respected unchanged.

The full expansion algorithm — merge, synthesize `fqn`, resolve `name`, qualify FQN ranges — is specified precisely in [`OOMP.md`](OOMP.md) §6, with validation rules in §7 and a complete worked example in §8.

---

## Specification

| File | Description |
|------|-------------|
| [`OOMP.md`](OOMP.md) | Companion specification document |
| [`oomp-schema.json`](oomp-schema.json) | JSON Schema for OOMP documents |

---

## Tooling

| File | Description |
|------|-------------|
| [`unpack.ts`](unpack.ts) | Fetches an OOMP document (local file, URL, or bare namespace resolved against a registry) and expands it into standalone OOML artefact files |
| [`pack.ts`](pack.ts) | Packs a directory of standalone OOML artefact files into a single OOMP document for a given namespace |

Both are run with [`tsx`](https://github.com/privatenumber/tsx), no build step required:

```bash
npx tsx unpack.ts com.example.hr.json path/to/output/dir
npx tsx unpack.ts https://registry.ooml.org/oomp/com.example.hr path/to/output/dir
npx tsx unpack.ts com.example.hr path/to/output/dir

npx tsx pack.ts com.example.hr path/to/artefacts/dir
```

`pack.ts` and `unpack.ts` round-trip: packing a directory of artefacts and then expanding the result reproduces the original artefacts exactly (modulo property order, which carries no semantic meaning per the OOML Specification's own serialisation rules).

Run either script with `--help` for full usage, or `--no-pretty` for compact output.

---

## Relationship to OOML

OOMP depends entirely on the [OOML Specification](https://github.com/Bitlife-AS/ooml) for artefact semantics — what a class or attribute definition *is*, how versioning works, how FQNs are structured. OOMP adds nothing to that model; it only describes how to package and unpack a batch of already-valid OOML artefacts efficiently.

If you are looking for the language itself — classes, attributes, inheritance, metadata — start there. Come here once you need to move many artefacts from one namespace at once.

---

## Contributing

Contributions are welcome. Please open an issue to discuss a proposed change before submitting a pull request, particularly for anything touching the expansion algorithm or validation rules — these need to stay exactly reversible.

---

## Licence

BSD-3-Clause. See the licence header in the specification document.
