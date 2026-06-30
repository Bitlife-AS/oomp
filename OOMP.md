# OOMP — Oh! OOML Multi-Pack

## Companion Specification — Draft 0.1.0

---

> **Status:** Draft
> **Version:** 0.1.0
> **Companion to:** OOML Specification (OOML.md)
> **License:** BSD-3-Clause

---

## 1. Introduction

OOMP (**Oh! OOML Multi-Pack** — read with the enthusiasm of someone who has just discovered a four-pack of creepy paper) is a transport and query-result format for bundling multiple OOML artefacts that share a single namespace.

OOMP is **not** part of the OOML language. It defines no new modelling concepts and changes the meaning of nothing in the OOML Specification. It is a packaging convention for a registry, API, or any other distribution system to use when returning many artefacts from the same namespace in a single response, while eliminating the repetition that naturally occurs when artefacts share a namespace, authorship, licence, and other common properties.

A correctly formed OOMP document is always losslessly and deterministically expandable into a set of standalone OOML artefacts identical to what those artefacts would look like if fetched individually. OOMP carries no information that is not already implied by, or directly present in, the OOML artefacts it bundles.

### 1.1 Motivation

A namespace publishing hundreds of related classes — for example a complete encoding of schema.org's type system, or an OSDU schema namespace — tends to repeat the same `ooml`, `authors`, `license`, and namespace-prefixed FQN segments across every single artefact. This repetition costs bandwidth, costs storage, and costs nothing in information content: it is fully predictable from the namespace and a handful of shared defaults.

OOMP factors this repetition out once per package rather than once per artefact, while guaranteeing that the original, fully-qualified, fully-specified artefact form can always be reconstructed exactly.

### 1.2 Relationship to the OOML Registry

OOMP is expected to be a response format offered by OOML registries (such as the forthcoming `registry.ooml.org`) for namespace-scoped bulk retrieval — for example, "give me every artefact published under `org.schema`." It may also be used as a static file format for namespace snapshots, archives, or offline distribution. Its use is entirely optional; any OOML artefact remains independently valid and independently fetchable on its own.

---

## 2. Design Goals and Non-Goals

### 2.1 Goals

| Goal | Description |
|------|-------------|
| **Lossless** | Every OOMP document expands deterministically to the exact standalone artefact set it represents |
| **Deterministic** | Expansion follows a fixed, unambiguous algorithm with no implementation-defined behaviour |
| **Minimal** | No properties or concepts beyond what is needed to eliminate namespace-scoped repetition |
| **Non-authoritative** | OOMP carries no identity, version, or semantics of its own; an OOMP document is not itself an OOML artefact |
| **Transport-only** | OOMP defines a wire/file format, not a modelling concept; it is entirely outside the OOML language |

### 2.2 Non-Goals

- Defining a new artefact type, citizen, or modelling construct
- Replacing or extending any part of the OOML Specification
- Defining authoring workflows, drafts, or working-copy state
- Defining how a registry computes, caches, or serves OOMP responses
- Defining pagination, filtering, authentication, or any other API-envelope concern (these belong to the registry's own API design)

---

## 3. Terminology

| Term | Definition |
|------|------------|
| **OOMP document** | A single JSON object conforming to this specification, bundling artefacts from one namespace |
| **Package namespace** | The namespace declared once at the top level of an OOMP document, shared by every artefact it contains |
| **Common block** | The `common` object: a set of default property values merged into every entry, overridable per entry |
| **Entry** | A single class or attribute definition represented within an OOMP document, keyed by `LocalName@version` |
| **Entry key** | The map key under which an entry appears in `classes` or `attributes`: the artefact's local name and exact version, joined by `@` |
| **Expansion** | The deterministic process of reconstructing a standalone OOML artefact from an OOMP entry |

---

## 4. Document Structure

An OOMP document is a single JSON object:

```json
{
	"oomp": "0.1.0",
	"namespace": "org.schema",
	"common": {
		"ooml": "0.1.0",
		"license": "CC-BY-4.0",
		"authors": ["schema.org Authors"]
	},
	"classes": {
		"AllocateAction@1.0.0": {
			"extends": "OrganizeAction@^1.0.0",
			"description": "The act of organizing tasks/objects/events by associating resources to it."
		},
		"AcceptAction@1.0.0": {
			"extends": "AllocateAction@^1.0.0",
			"description": "The act of committing to/adopting an object."
		}
	},
	"attributes": {
		"UnitOfMeasurement@1.0.0": {
			"kind": "class",
			"type": "org.bipm/Unit@1.0.0",
			"description": "Indicates the unit of measurement of some value."
		}
	}
}
```

### 4.1 Top-Level Properties

| Property | Type | Required | Description |
|----------|------|----------|-------------|
| `oomp` | string | REQUIRED | The OOMP format version this document conforms to. A valid semver string. |
| `namespace` | string | REQUIRED | The package namespace shared by every artefact in this document. Same syntax as an OOML namespace (§4.1 of the OOML Specification). |
| `common` | object | OPTIONAL | Default property values merged into every entry in `classes` and `attributes`. MAY be omitted or empty. |
| `classes` | object | OPTIONAL | Map of entry key to class entry. |
| `attributes` | object | OPTIONAL | Map of entry key to attribute definition entry. |

At least one of `classes` or `attributes` MUST be present and non-empty. An OOMP document with neither is degenerate and MUST be rejected by conformant tooling.

### 4.2 Entry Keys

Each key in `classes` and `attributes` has the form:

```
entry-key = artefact-name "@" version
```

Where `artefact-name` follows the same PascalCase pattern as an OOML class or attribute definition name, and `version` is an exact (non-range) semantic version — identical in form to the version component of a full OOML FQN. An entry key never carries a namespace prefix; the namespace is always the package's own `namespace`.

```
AcceptAction@1.0.0
UnitOfMeasurement@1.0.0
```

Because OOML does not permit FQNs with ambiguous or non-conforming syntax, an entry key inherits that same guarantee: there is exactly one way to parse it into a local name and a version.

---

## 5. The Common Block

### 5.1 Purpose

`common` holds default property values that apply to every entry in both `classes` and `attributes`. Its purpose is purely to eliminate repetition; it carries no semantics beyond "these are the values an entry has unless it says otherwise."

### 5.2 Merge Rule

For every entry, the effective property set is computed as:

1. Start with the contents of `common` (or an empty object if `common` is absent).
2. Overlay every property explicitly present on the entry, **overwriting** any same-named property inherited from `common`.

The entry's own value always wins. There is no deep merging of nested objects or arrays — if an entry specifies `authors`, the entry's `authors` array entirely replaces whatever `common.authors` held; the two are not concatenated.

### 5.3 No Property Allow-List

`common` accepts any property that is valid on an OOML class or attribute definition artefact (per the OOML Specification). There is no restriction on which properties may be factored into `common`, and no validation that a given property is "sensible" to share across an entire namespace — that judgement is left to the producer of the OOMP document.

### 5.4 Shared Scope Across Classes and Attributes

`common` is a single object that applies identically to entries in both `classes` and `attributes`. A property meaningful only to one artefact type (for example `kind`, which has no meaning on a class) is simply inert when merged onto an artefact of the other type — this is not an error condition, and conformant tooling MUST NOT reject an OOMP document on this basis.

This design choice means class properties and attribute definition properties share a single namespace within `common`. A property name MUST NOT carry different intended meanings depending on which artefact type it is merged into.

---

## 6. Expansion

### 6.1 Expansion Algorithm

To reconstruct the standalone OOML artefact for a given entry, a conformant tool MUST perform the following steps, in order:

1. **Merge.** Compute the effective property set per §5.2: start from `common`, overlay the entry's own properties.
2. **Split the entry key.** Separate the entry key into `localName` and `version` at the `@` delimiter.
3. **Synthesize the FQN.** Set `fqn` to `namespace + "/" + localName + "@" + version`, where `namespace` is the OOMP document's top-level `namespace`.
4. **Resolve `name`.** If, after step 1, the effective property set does not include a `name` property, set `name` to `localName` (§6.2). If `name` is present (whether from `common` or the entry itself), it is left unchanged.
5. **Qualify FQN-range properties.** For every property holding an FQN or FQN range (`extends`, attribute slot `type`, `valueType`, `keyType`, `aliases` values, `metadata` object keys), if the value does not contain a `/` character, it is an unqualified local reference within the package namespace; prepend `namespace + "/"` to it (§6.3). A value already containing `/` is left unchanged.
6. **Remove OOMP-only constructs.** The result MUST NOT contain `oomp`, `namespace` (the document-level property; an artefact's own `fqn` already encodes its namespace), `common`, `classes`, or `attributes` as top-level OOMP-specific properties — only the standalone class or attribute definition properties remain.

The result of this algorithm, for every entry, is a standalone OOML artefact identical in form to what that artefact would look like if fetched individually from a registry, and valid against the OOML artefact JSON Schema without modification.

### 6.2 Name Inference

If an entry's effective property set (after the `common`/entry merge) does not include `name`, the artefact's `name` is inferred as exactly the `localName` portion of the entry key — the literal string, unmodified.

```json
"AcceptAction@1.0.0": {
	"extends": "AllocateAction@^1.0.0",
	"description": "..."
}
```

expands to:

```json
{
	"fqn": "org.schema/AcceptAction@1.0.0",
	"name": "AcceptAction",
	"extends": "org.schema/AllocateAction@^1.0.0",
	"description": "..."
}
```

Name inference is a convenience for the common case where an artefact's human-readable label coincides with its local FQN name — a pattern that occurs frequently within namespaces that follow a consistent naming policy (schema.org and many OSDU schemas both exhibit this). It is purely a fallback: an entry that specifies an explicit `name` different from its local name is expanded with that explicit value unchanged, and `common` itself may also supply a default `name` if every entry in the package happens to share one (uncommon in practice, but not prohibited).

### 6.3 Namespace Qualification of FQN Ranges

Any property whose value is an FQN or FQN range may omit the namespace prefix when referring to another artefact in the same package namespace. The test for whether a value requires qualification is purely structural: **does the string contain a `/` character?**

- No `/` → the value is an unqualified local reference; prepend `namespace + "/"`.
- Contains `/` → the value is already a fully qualified FQN or FQN range (referring to an artefact in this namespace or another); leave it unchanged.

This rule applies uniformly to: `extends` (each entry if an array), attribute slot `type` on `object`/`class`/`enum`/`attribute` slots, `valueType` and `keyType` on `list`/`set`/`map` slots, every value in `aliases`, and every key in `metadata`.

The reserved token `"self"` is never namespace-qualified; it is left unchanged by expansion (it is resolved according to §4.3 of the OOML Specification, independently of OOMP).

### 6.4 Determinism

Expansion has no implementation-defined steps. Two conformant tools given the same OOMP document MUST produce byte-for-byte identical sets of standalone artefacts (modulo standard JSON formatting variation such as key order and whitespace, which carry no semantic meaning per the OOML Specification's own serialisation rules).

---

## 7. Validation Rules

An OOMP document is **valid** if and only if all of the following hold. Conformant tooling MUST enforce these rules.

### 7.1 Structural Rules

| Rule ID | Description |
|---------|-------------|
| P01 | `oomp` MUST be a valid semver string. |
| P02 | `namespace` MUST be a valid OOML namespace string. |
| P03 | At least one of `classes` or `attributes` MUST be present and contain at least one entry. |
| P04 | Every key in `classes` and `attributes` MUST match the entry key pattern `LocalName@version`, where `LocalName` follows OOML's PascalCase artefact name rule and `version` is a valid, exact (non-range) semver string. |
| P05 | Entry keys MUST be unique within `classes` and unique within `attributes`. The same local name MAY appear in both `classes` and `attributes` only if no version overlaps with the other map's entries for that name — though producers SHOULD avoid this, as it is a common source of human confusion even though it is not structurally ambiguous. |

### 7.2 Expansion Validity Rules

| Rule ID | Description |
|---------|-------------|
| P06 | Every entry, after expansion (§6.1), MUST produce a document that validates against the OOML artefact JSON Schema. |
| P07 | An entry MUST NOT, after merge with `common`, result in a property value that is structurally invalid (e.g. a `version` property within `common` is meaningless and MUST NOT appear there, since version is only ever supplied via the entry key). |
| P08 | `common` MUST NOT contain `fqn`, `oomp`, `namespace`, `classes`, or `attributes`. These are either OOMP-only constructs or properties that can only be entry-specific. |

---

## 8. Worked Example

### 8.1 OOMP Document

```json
{
	"oomp": "0.1.0",
	"namespace": "org.schema",
	"common": {
		"ooml": "0.1.0",
		"license": "CC-BY-4.0",
		"authors": ["schema.org Authors"]
	},
	"classes": {
		"OrganizeAction@1.0.0": {
			"extends": "Action@^1.0.0",
			"description": "The act of manipulating/administering/supervising/controlling one or more objects."
		},
		"AllocateAction@1.0.0": {
			"extends": "OrganizeAction@^1.0.0",
			"description": "The act of organizing tasks/objects/events by associating resources to it."
		},
		"AcceptAction@1.0.0": {
			"extends": "AllocateAction@^1.0.0",
			"description": "The act of committing to/adopting an object."
		}
	}
}
```

### 8.2 Expanded Artefacts

`AcceptAction` expands to:

```json
{
	"ooml": "0.1.0",
	"fqn": "org.schema/AcceptAction@1.0.0",
	"name": "AcceptAction",
	"license": "CC-BY-4.0",
	"authors": ["schema.org Authors"],
	"extends": "org.schema/AllocateAction@^1.0.0",
	"description": "The act of committing to/adopting an object."
}
```

`AllocateAction` expands to:

```json
{
	"ooml": "0.1.0",
	"fqn": "org.schema/AllocateAction@1.0.0",
	"name": "AllocateAction",
	"license": "CC-BY-4.0",
	"authors": ["schema.org Authors"],
	"extends": "org.schema/OrganizeAction@^1.0.0",
	"description": "The act of organizing tasks/objects/events by associating resources to it."
}
```

Both are now identical in form and content to what a registry would return for these artefacts if fetched individually.

---

*End of OOMP Companion Specification Draft 0.1.0*
