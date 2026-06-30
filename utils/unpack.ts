#!/usr/bin/env -S npx tsx
/**
 * unpack.ts — Fetch and expand an OOMP (OOML Multi-Pack) document into
 * standalone OOML artefact files.
 *
 * Usage:
 *   npx tsx unpack.ts <source> <output-dir> [options]
 *
 * <source> may be:
 *   - a path to a local OOMP JSON file
 *   - a URL pointing at an OOMP JSON document
 *   - a bare namespace (e.g. "org.schema"), resolved as a short form for
 *     https://registry.ooml.org/oomp/<namespace> when no local file of that
 *     name exists
 *
 * Examples:
 *   npx tsx unpack.ts org.schema.json path/to/output/dir
 *   npx tsx unpack.ts https://registry.ooml.org/oomp/org.schema path/to/output/dir
 *   npx tsx unpack.ts org.schema path/to/output/dir
 *
 * Options:
 *   --no-pretty   Write compact (non-indented) JSON output files.
 *   --help, -h    Show usage information and exit.
 *
 * Implements the expansion algorithm defined in OOMP.md §6.1.
 */

import * as fs from "node:fs";
import * as path from "node:path";

// ─────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────

type JsonValue =
	| string
	| number
	| boolean
	| null
	| JsonValue[]
	| { [key: string]: JsonValue };

type JsonObject = { [key: string]: JsonValue };

interface OompDocument {
	oomp: string;
	namespace: string;
	common?: JsonObject;
	classes?: { [entryKey: string]: JsonObject };
	attributes?: { [entryKey: string]: JsonObject };
}

interface CliOptions {
	source: string;
	outputDir: string;
	pretty: boolean;
}

// ─────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────

const REGISTRY_BASE_URL = "https://registry.ooml.org/oomp/";

const ENTRY_KEY_PATTERN =
	/^[A-Z][A-Za-z0-9]*@(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const SEMVER_PATTERN =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const NAMESPACE_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/;

// ─────────────────────────────────────────────────────────────────────────
// CLI argument parsing
// ─────────────────────────────────────────────────────────────────────────

const HELP_TEXT = `
expand.ts — Fetch and expand an OOMP (OOML Multi-Pack) document into
standalone OOML artefact files.

Usage:
  npx tsx expand.ts <source> <output-dir> [options]

Arguments:
  <source>       Path to a local OOMP file, a URL, or a bare namespace
                 (e.g. "org.schema"). A bare namespace is resolved as a
                 local file first; if no such file exists, it is treated
                 as shorthand for ${REGISTRY_BASE_URL}<namespace>

  <output-dir>   Directory to write expanded artefact files into.
                 Created if it does not already exist.

Options:
  --no-pretty    Write compact (non-indented) JSON output files.
                 Default: pretty-printed with tab indentation.
  --help, -h     Show this help text and exit.

Examples:
  npx tsx expand.ts org.schema.json path/to/output/dir
  npx tsx expand.ts https://registry.ooml.org/oomp/org.schema path/to/output/dir
  npx tsx expand.ts org.schema path/to/output/dir
`.trim();

function printHelp(): void {
	console.log(HELP_TEXT);
}

function parseArgs(argv: string[]): CliOptions | null {
	const positional: string[] = [];
	let pretty = true;

	for (const arg of argv) {
		if (arg === "--help" || arg === "-h") {
			printHelp();
			return null;
		}
		if (arg === "--no-pretty") {
			pretty = false;
			continue;
		}
		if (arg.startsWith("-")) {
			throw new CliError(`Unrecognised option: ${arg}\n\n${HELP_TEXT}`);
		}
		positional.push(arg);
	}

	if (positional.length === 0) {
		printHelp();
		return null;
	}

	if (positional.length < 2) {
		throw new CliError(
			`Missing required argument: <output-dir>\n\n${HELP_TEXT}`,
		);
	}

	if (positional.length > 2) {
		throw new CliError(
			`Too many arguments. Expected exactly <source> and <output-dir>.\n\n${HELP_TEXT}`,
		);
	}

	const [source, outputDir] = positional;
	return { source, outputDir, pretty };
}

/** Error type carrying a user-facing message, distinct from unexpected bugs. */
class CliError extends Error {}

// ─────────────────────────────────────────────────────────────────────────
// Source resolution and fetching
// ─────────────────────────────────────────────────────────────────────────

function isUrl(source: string): boolean {
	return /^https?:\/\//i.test(source);
}

/**
 * A source is "path-like" if it explicitly names a filesystem location
 * (contains a path separator, or a "./"/"../" prefix, or ends in ".json")
 * rather than looking like a bare namespace such as "org.schema". Path-like
 * sources are never reinterpreted as namespaces if the file is missing —
 * doing so would silently turn a typo'd file path into a confusing network
 * request instead of a clear "file not found" error.
 */
function isPathLike(source: string): boolean {
	return (
		source.includes("/") ||
		source.includes("\\") ||
		source.endsWith(".json") ||
		path.isAbsolute(source)
	);
}

/**
 * Resolves the CLI `source` argument to its actual loadable form:
 *   1. If it is a URL, use it directly.
 *   2. If a local file exists at that path, use it.
 *   3. If the source is path-like (looks like a file path) but no such
 *      file exists, fail fast rather than reinterpreting it as a namespace.
 *   4. Otherwise (a bare namespace with no local file match), resolve
 *      against the default registry base URL.
 */
function resolveSource(source: string): { kind: "file" | "url"; location: string } {
	if (isUrl(source)) {
		return { kind: "url", location: source };
	}

	if (fs.existsSync(source) && fs.statSync(source).isFile()) {
		return { kind: "file", location: source };
	}

	if (isPathLike(source)) {
		throw new CliError(`Local file not found: "${source}"`);
	}

	// Bare namespace short form: no local file of that exact name exists.
	const resolvedUrl = REGISTRY_BASE_URL + source;
	return { kind: "url", location: resolvedUrl };
}

async function loadOompDocument(source: string): Promise<OompDocument> {
	const resolved = resolveSource(source);

	let rawText: string;

	if (resolved.kind === "file") {
		try {
			rawText = fs.readFileSync(resolved.location, "utf-8");
		} catch (err) {
			throw new CliError(
				`Failed to read local file "${resolved.location}": ${(err as Error).message}`,
			);
		}
	} else {
		let response: Response;
		try {
			response = await fetch(resolved.location);
		} catch (err) {
			throw new CliError(
				`Failed to fetch "${resolved.location}": ${(err as Error).message}`,
			);
		}
		if (!response.ok) {
			throw new CliError(
				`Failed to fetch "${resolved.location}": HTTP ${response.status} ${response.statusText}`,
			);
		}
		rawText = await response.text();
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch (err) {
		throw new CliError(
			`"${resolved.location}" is not valid JSON: ${(err as Error).message}`,
		);
	}

	validateOompDocument(parsed, resolved.location);
	return parsed as OompDocument;
}

// ─────────────────────────────────────────────────────────────────────────
// OOMP document validation (structural rules, OOMP.md §7)
// ─────────────────────────────────────────────────────────────────────────

function validateOompDocument(doc: unknown, location: string): asserts doc is OompDocument {
	if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
		throw new CliError(`"${location}" does not contain a JSON object.`);
	}

	const obj = doc as JsonObject;

	// P01: oomp MUST be a valid semver string.
	if (typeof obj.oomp !== "string" || !SEMVER_PATTERN.test(obj.oomp)) {
		throw new CliError(
			`"${location}": missing or invalid "oomp" version property.`,
		);
	}

	// P02: namespace MUST be a valid OOML namespace string.
	if (typeof obj.namespace !== "string" || !NAMESPACE_PATTERN.test(obj.namespace)) {
		throw new CliError(
			`"${location}": missing or invalid "namespace" property.`,
		);
	}

	const classes = obj.classes as JsonObject | undefined;
	const attributes = obj.attributes as JsonObject | undefined;

	const hasClasses = isNonEmptyObject(classes);
	const hasAttributes = isNonEmptyObject(attributes);

	// P03: at least one of classes/attributes MUST be present and non-empty.
	if (!hasClasses && !hasAttributes) {
		throw new CliError(
			`"${location}": document contains neither a non-empty "classes" map nor a non-empty "attributes" map.`,
		);
	}

	// P04: entry keys MUST match LocalName@version.
	for (const [mapName, map] of [
		["classes", classes],
		["attributes", attributes],
	] as const) {
		if (!map) continue;
		for (const key of Object.keys(map)) {
			if (!ENTRY_KEY_PATTERN.test(key)) {
				throw new CliError(
					`"${location}": invalid entry key "${key}" in "${mapName}" (expected "LocalName@version").`,
				);
			}
		}
	}

	// P08: common MUST NOT contain fqn/oomp/namespace/classes/attributes/version.
	const common = obj.common as JsonObject | undefined;
	if (common) {
		const forbidden = ["fqn", "oomp", "namespace", "classes", "attributes", "version"];
		for (const key of forbidden) {
			if (key in common) {
				throw new CliError(
					`"${location}": "common" must not contain the "${key}" property.`,
				);
			}
		}
	}
}

function isNonEmptyObject(value: JsonObject | undefined): value is JsonObject {
	return typeof value === "object" && value !== null && Object.keys(value).length > 0;
}

// ─────────────────────────────────────────────────────────────────────────
// Expansion algorithm (OOMP.md §6.1)
// ─────────────────────────────────────────────────────────────────────────

interface ExpandedArtefact {
	/** The artefact's own local name (used for the output filename). */
	localName: string;
	/** The artefact's exact version (used for the output filename). */
	version: string;
	/** The fully expanded, standalone OOML artefact document. */
	artefact: JsonObject;
}

/**
 * Expands a single OOMP entry into a standalone OOML artefact, following
 * the five-step algorithm in OOMP.md §6.1:
 *   1. Merge common defaults with the entry's own properties (entry wins).
 *   2. Split the entry key into local name and version.
 *   3. Synthesize the fully qualified `fqn`.
 *   4. Resolve `name` (inferred from local name if absent after merge).
 *   5. Qualify any unqualified FQN/FQN-range property values with the
 *      package namespace.
 */
function expandEntry(entryKey: string, entry: JsonObject, namespace: string, common: JsonObject): ExpandedArtefact {
	const [localName, version] = entryKey.split("@") as [string, string];

	// Step 1: merge — entry's own properties win over common.
	const merged: JsonObject = { ...common, ...entry };

	// Step 3: synthesize fqn.
	merged.fqn = `${namespace}/${localName}@${version}`;

	// Step 4: resolve name.
	if (!("name" in merged) || typeof merged.name !== "string" || merged.name.length === 0) {
		merged.name = localName;
	}

	// Step 5: qualify FQN-range properties.
	qualifyFqnRanges(merged, namespace);

	// Step 6: OOMP-only top-level constructs were never present on an
	// individual entry to begin with (they only exist on the OOMP document
	// itself), so no further stripping is needed here.

	return { localName, version, artefact: merged };
}

/**
 * Qualifies the FQN/FQN-range-bearing properties found directly on `obj` —
 * `extends`, `type`/`valueType`/`keyType` (only when the corresponding
 * `kind`/`valueKind`/`keyKind` indicates the value is actually an FQN
 * range rather than a primitive type name), `aliases` values, and
 * `metadata` keys — per OOMP.md §6.3. This applies both to a top-level
 * attribute definition artefact (whose `type` etc. live at the top
 * level) and to each individual attribute slot of a class artefact
 * (whose `type` etc. live nested under `attributes.<slotName>`, handled
 * by the caller in `qualifyFqnRanges`).
 *
 * The qualification test is purely structural: a value containing "/" is
 * already fully qualified and is left untouched. The reserved token "self"
 * is never qualified.
 *
 * Crucially, `type` only holds an FQN range when `kind` is one of
 * `object`, `class`, `enum`, or `attribute` — for `kind: "primitive"`,
 * `type` holds a primitive type name (e.g. "string", "uint8") and MUST
 * NOT be touched. Likewise `valueType`/`keyType` only hold FQN ranges
 * when the corresponding `valueKind`/`keyKind` is one of those same four
 * kinds, not when it is "primitive".
 */
function qualifyOwnFqnRangeProperties(obj: JsonObject, namespace: string): void {
	const qualify = (value: string): string => {
		if (value === "self") return value;
		if (value.includes("/")) return value;
		return `${namespace}/${value}`;
	};

	const kindHoldsFqnRange = (kind: JsonValue | undefined): boolean =>
		typeof kind === "string" &&
		(kind === "object" || kind === "class" || kind === "enum" || kind === "attribute");

	// extends: string | string[] — always an FQN range when present.
	if ("extends" in obj) {
		const ext = obj.extends;
		if (typeof ext === "string") {
			obj.extends = qualify(ext);
		} else if (Array.isArray(ext)) {
			obj.extends = ext.map((v) => (typeof v === "string" ? qualify(v) : v));
		}
	}

	// type: an FQN range only when this slot's own "kind" says so.
	if (typeof obj.type === "string" && kindHoldsFqnRange(obj.kind)) {
		obj.type = qualify(obj.type);
	}

	// valueType: an FQN range only when "valueKind" says so.
	if (typeof obj.valueType === "string" && kindHoldsFqnRange(obj.valueKind)) {
		obj.valueType = qualify(obj.valueType);
	}

	// keyType: an FQN range only when "keyKind" says so.
	if (typeof obj.keyType === "string" && kindHoldsFqnRange(obj.keyKind)) {
		obj.keyType = qualify(obj.keyType);
	}

	// aliases: { aliasName: fqnRangeString } — always FQN ranges.
	if ("aliases" in obj && isPlainObject(obj.aliases)) {
		const aliases = obj.aliases as JsonObject;
		for (const key of Object.keys(aliases)) {
			const val = aliases[key];
			if (typeof val === "string") {
				aliases[key] = qualify(val);
			}
		}
	}

	// metadata: { fqnRangeKey: { ... } } — the KEYS are always FQN ranges.
	if ("metadata" in obj && isPlainObject(obj.metadata)) {
		const metadata = obj.metadata as JsonObject;
		const qualifiedMetadata: JsonObject = {};
		for (const key of Object.keys(metadata)) {
			qualifiedMetadata[qualify(key)] = metadata[key];
		}
		obj.metadata = qualifiedMetadata;
	}
}

/**
 * Mutates `merged` in place, qualifying FQN/FQN-range values throughout
 * the entire expanded artefact: on the artefact itself (covers attribute
 * definition artefacts, whose `type` etc. are top-level properties, and a
 * class artefact's own `extends`/`aliases`/`metadata`), and additionally
 * inside every attribute slot under `attributes` (covers a class
 * artefact's per-slot `type`/`valueType`/`keyType`/`aliases`/`metadata`,
 * which otherwise are never visited and stay unqualified).
 */
function qualifyFqnRanges(merged: JsonObject, namespace: string): void {
	qualifyOwnFqnRangeProperties(merged, namespace);

	if ("attributes" in merged && isPlainObject(merged.attributes)) {
		const attributes = merged.attributes as JsonObject;
		for (const slotName of Object.keys(attributes)) {
			const slot = attributes[slotName];
			if (isPlainObject(slot)) {
				qualifyOwnFqnRangeProperties(slot, namespace);
			}
		}
	}
}

function isPlainObject(value: JsonValue | undefined): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Expands every entry across `classes` and `attributes` in an OOMP document. */
function expandDocument(doc: OompDocument): ExpandedArtefact[] {
	const common = doc.common ?? {};
	const results: ExpandedArtefact[] = [];

	for (const [mapName, map] of [
		["classes", doc.classes],
		["attributes", doc.attributes],
	] as const) {
		if (!map) continue;
		for (const [entryKey, entry] of Object.entries(map)) {
			try {
				results.push(expandEntry(entryKey, entry, doc.namespace, common));
			} catch (err) {
				throw new CliError(
					`Failed to expand "${mapName}.${entryKey}": ${(err as Error).message}`,
				);
			}
		}
	}

	return results;
}

// ─────────────────────────────────────────────────────────────────────────
// Output writing
// ─────────────────────────────────────────────────────────────────────────

function writeArtefacts(artefacts: ExpandedArtefact[], outputDir: string, pretty: boolean): void {
	fs.mkdirSync(outputDir, { recursive: true });

	for (const { localName, version, artefact } of artefacts) {
		const filename = `${localName}@${version}.json`;
		const filePath = path.join(outputDir, filename);
		const serialized = pretty
			? JSON.stringify(artefact, null, "\t") + "\n"
			: JSON.stringify(artefact);

		fs.writeFileSync(filePath, serialized, "utf-8");
	}
}

// ─────────────────────────────────────────────────────────────────────────
// Entry point
// ─────────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
	const argv = process.argv.slice(2);

	let options: CliOptions | null;
	try {
		options = parseArgs(argv);
	} catch (err) {
		if (err instanceof CliError) {
			console.error(err.message);
			process.exitCode = 1;
			return;
		}
		throw err;
	}

	if (options === null) {
		// --help was shown, or no arguments were given.
		return;
	}

	try {
		console.log(`Loading OOMP document from "${options.source}"...`);
		const doc = await loadOompDocument(options.source);

		const classCount = doc.classes ? Object.keys(doc.classes).length : 0;
		const attrCount = doc.attributes ? Object.keys(doc.attributes).length : 0;
		console.log(
			`Loaded namespace "${doc.namespace}" (oomp ${doc.oomp}): ${classCount} class(es), ${attrCount} attribute definition(s).`,
		);

		const artefacts = expandDocument(doc);

		writeArtefacts(artefacts, options.outputDir, options.pretty);

		console.log(
			`Wrote ${artefacts.length} artefact file(s) to "${options.outputDir}".`,
		);
	} catch (err) {
		if (err instanceof CliError) {
			console.error(`Error: ${err.message}`);
			process.exitCode = 1;
			return;
		}
		throw err;
	}
}

main().catch((err) => {
	console.error("Unexpected error:", err);
	process.exitCode = 1;
});
