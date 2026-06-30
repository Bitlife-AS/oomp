#!/usr/bin/env -S npx tsx
/**
 * pack.ts — Pack a directory of standalone OOML artefact files into a
 * single OOMP (OOML Multi-Pack) document for one namespace.
 *
 * Usage:
 *   npx tsx pack.ts <namespace> <artefacts-dir> [options]
 *
 * <namespace>      The namespace to pack. Also used as the output
 *                   filename: "<namespace>.json".
 * <artefacts-dir>   Directory containing standalone OOML artefact JSON
 *                   files (classes and/or attribute definitions). Searched
 *                   recursively.
 *
 * Options:
 *   --output-dir <dir>   Directory to write the OOMP file into.
 *                        Default: the current working directory.
 *   --no-pretty          Write compact (non-indented) JSON output.
 *   --help, -h           Show usage information and exit.
 *
 * Example:
 *   npx tsx pack.ts com.example.biz path/to/artefacts/dir
 *     -> writes ./com.example.biz.json
 *
 * Implements the inverse of the expansion algorithm defined in OOMP.md §6.1:
 * for every property that is present, with an identical value, on every
 * artefact being packed, that property is hoisted into a shared `common`
 * block and removed from each entry. `name` is omitted per-entry whenever
 * it equals the artefact's own local FQN name, relying on OOMP's name
 * inference (§6.2) to restore it on expansion. FQN/FQN-range values that
 * are qualified with the target namespace are stripped back down to their
 * unqualified local form (§6.3, in reverse).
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

interface CliOptions {
	namespace: string;
	artefactsDir: string;
	outputDir: string;
	pretty: boolean;
}

interface LoadedArtefact {
	/** Absolute path to the source file, for error messages. */
	sourcePath: string;
	/** The artefact's own namespace, parsed from its fqn. */
	namespace: string;
	/** The artefact's local name, parsed from its fqn. */
	localName: string;
	/** The artefact's exact version, parsed from its fqn. */
	version: string;
	/** True if this artefact is an attribute definition (has a top-level "kind"). */
	isAttributeDefinition: boolean;
	/** The full, unmodified artefact document. */
	artefact: JsonObject;
}

/** Error type carrying a user-facing message, distinct from unexpected bugs. */
class CliError extends Error {}

// ─────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────

const FQN_PATTERN =
	/^([a-z][a-z0-9]*(?:\.[a-z][a-z0-9]*)+)\/([A-Z][A-Za-z0-9]*)@((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;

const NAMESPACE_PATTERN = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/;

/**
 * Properties that must never be hoisted into `common`, even if identical
 * across every artefact: each is either entry-specific by construction
 * (`fqn`), already handled by a dedicated mechanism (`name`, via
 * inference) rather than the generic common/entry merge, or a property
 * OOML artefacts never store explicitly at all (`dependencies`, which is
 * always derived from an artefact's own body).
 */
const NEVER_COMMON_PROPERTIES = new Set(["fqn", "name", "dependencies"]);

// ─────────────────────────────────────────────────────────────────────────
// CLI argument parsing
// ─────────────────────────────────────────────────────────────────────────

const HELP_TEXT = `
pack.ts — Pack a directory of standalone OOML artefact files into a single
OOMP (OOML Multi-Pack) document for one namespace.

Usage:
  npx tsx pack.ts <namespace> <artefacts-dir> [options]

Arguments:
  <namespace>       The namespace to pack. Also used as the output
                    filename: "<namespace>.json".
  <artefacts-dir>   Directory containing standalone OOML artefact JSON
                    files. Searched recursively.

Options:
  --output-dir <dir>   Directory to write the OOMP file into.
                       Default: current working directory.
  --no-pretty          Write compact (non-indented) JSON output.
                       Default: pretty-printed with tab indentation.
  --help, -h           Show this help text and exit.

Example:
  npx tsx pack.ts com.example.biz path/to/artefacts/dir
    -> writes ./com.example.biz.json
`.trim();

function printHelp(): void {
	console.log(HELP_TEXT);
}

function parseArgs(argv: string[]): CliOptions | null {
	const positional: string[] = [];
	let pretty = true;
	let outputDir = ".";

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];

		if (arg === "--help" || arg === "-h") {
			printHelp();
			return null;
		}
		if (arg === "--no-pretty") {
			pretty = false;
			continue;
		}
		if (arg === "--output-dir") {
			const value = argv[i + 1];
			if (value === undefined || value.startsWith("-")) {
				throw new CliError(
					`--output-dir requires a directory argument.\n\n${HELP_TEXT}`,
				);
			}
			outputDir = value;
			i++; // consume the value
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
			`Missing required argument: <artefacts-dir>\n\n${HELP_TEXT}`,
		);
	}

	if (positional.length > 2) {
		throw new CliError(
			`Too many arguments. Expected exactly <namespace> and <artefacts-dir>.\n\n${HELP_TEXT}`,
		);
	}

	const [namespace, artefactsDir] = positional;

	if (!NAMESPACE_PATTERN.test(namespace)) {
		throw new CliError(
			`"${namespace}" is not a valid OOML namespace (expected reverse-domain form, e.g. "com.example.biz").`,
		);
	}

	return { namespace, artefactsDir, outputDir, pretty };
}

// ─────────────────────────────────────────────────────────────────────────
// Artefact discovery and loading
// ─────────────────────────────────────────────────────────────────────────

/** Recursively collects every ".json" file path under `dir`. */
function findJsonFiles(dir: string): string[] {
	const results: string[] = [];

	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(dir, { withFileTypes: true });
	} catch (err) {
		throw new CliError(
			`Failed to read directory "${dir}": ${(err as Error).message}`,
		);
	}

	for (const entry of entries) {
		const fullPath = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			results.push(...findJsonFiles(fullPath));
		} else if (entry.isFile() && entry.name.endsWith(".json")) {
			results.push(fullPath);
		}
	}

	return results;
}

/**
 * Loads and minimally validates a single artefact file, extracting the
 * parsed namespace/localName/version from its `fqn`. Files that are not
 * valid JSON, or that lack a parseable `fqn`, are skipped with a warning
 * rather than aborting the whole pack — a directory of artefacts may
 * legitimately contain non-artefact JSON files alongside them.
 */
function loadArtefact(filePath: string): LoadedArtefact | null {
	let rawText: string;
	try {
		rawText = fs.readFileSync(filePath, "utf-8");
	} catch (err) {
		console.warn(`Skipping "${filePath}": failed to read (${(err as Error).message})`);
		return null;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch (err) {
		console.warn(`Skipping "${filePath}": not valid JSON (${(err as Error).message})`);
		return null;
	}

	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		console.warn(`Skipping "${filePath}": not a JSON object.`);
		return null;
	}

	const artefact = parsed as JsonObject;
	const fqn = artefact.fqn;

	if (typeof fqn !== "string") {
		console.warn(`Skipping "${filePath}": missing or invalid "fqn" property.`);
		return null;
	}

	const match = FQN_PATTERN.exec(fqn);
	if (!match) {
		console.warn(`Skipping "${filePath}": "fqn" ("${fqn}") is not a valid OOML FQN.`);
		return null;
	}

	const [, namespace, localName, version] = match;
	const isAttributeDefinition = typeof artefact.kind === "string";

	return {
		sourcePath: filePath,
		namespace,
		localName,
		version,
		isAttributeDefinition,
		artefact,
	};
}

// ─────────────────────────────────────────────────────────────────────────
// Packing: common-block extraction and FQN-range unqualification
// ─────────────────────────────────────────────────────────────────────────

/** Deep structural equality for JSON values. */
function deepEqual(a: JsonValue, b: JsonValue): boolean {
	if (a === b) return true;
	if (typeof a !== typeof b) return false;
	if (a === null || b === null) return a === b;

	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b)) return false;
		if (a.length !== b.length) return false;
		return a.every((v, i) => deepEqual(v, b[i]));
	}

	if (typeof a === "object" && typeof b === "object") {
		const aKeys = Object.keys(a as JsonObject).sort();
		const bKeys = Object.keys(b as JsonObject).sort();
		if (aKeys.length !== bKeys.length) return false;
		if (!aKeys.every((k, i) => k === bKeys[i])) return false;
		return aKeys.every((k) => deepEqual((a as JsonObject)[k], (b as JsonObject)[k]));
	}

	return false;
}

/**
 * Computes the `common` block: every property that is present with an
 * identical (deep-equal) value on every artefact in `artefacts`. A
 * property absent from even one artefact, or present with a differing
 * value on even one artefact, is excluded from `common` and left on each
 * entry that carries it.
 *
 * `fqn` and `name` are never candidates for `common` (see
 * NEVER_COMMON_PROPERTIES): `fqn` is always entry-specific by
 * construction, and `name` is handled by per-entry omission relying on
 * OOMP's name-inference rule rather than by the common/entry merge.
 */
function computeCommonBlock(artefacts: LoadedArtefact[]): JsonObject {
	if (artefacts.length === 0) return {};

	const common: JsonObject = {};
	const [first, ...rest] = artefacts;

	for (const key of Object.keys(first.artefact)) {
		if (NEVER_COMMON_PROPERTIES.has(key)) continue;

		const firstValue = first.artefact[key];
		const sharedByAll = rest.every(
			(a) => key in a.artefact && deepEqual(a.artefact[key], firstValue),
		);

		if (sharedByAll) {
			common[key] = firstValue;
		}
	}

	return common;
}

/**
 * Top-level artefact properties that must never appear explicitly inside
 * an OOMP entry, beyond `fqn` itself. These are properties that OOML
 * artefacts never store — `dependencies` is always derived from an
 * artefact's own body and was removed as a stored property entirely —
 * so if one is present on a loaded input file (e.g. produced by an older
 * tool, or carried over from a stale fixture), it must be stripped here
 * rather than silently copied into the packed entry.
 */
const ALWAYS_STRIP_ENTRY_PROPERTIES = new Set(["fqn", "dependencies"]);

function isPlainObject(value: JsonValue | undefined): value is JsonObject {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The exact inverse of the namespace-qualification step in OOMP.md §6.3:
 * if a string value starts with "<namespace>/", strip that prefix,
 * leaving the bare local reference. Values referring to a different
 * namespace, or already unqualified, or the reserved "self" token, are
 * left unchanged.
 */
function unqualify(value: string, namespace: string): string {
	if (value === "self") return value;
	const prefix = `${namespace}/`;
	if (value.startsWith(prefix)) {
		return value.slice(prefix.length);
	}
	return value;
}

/**
 * Unqualifies the FQN/FQN-range-bearing properties found directly on
 * `obj` — `extends`, `type`/`valueType`/`keyType` (only when the
 * corresponding `kind`/`valueKind`/`keyKind` indicates the value is
 * actually an FQN range rather than a primitive type name), `aliases`
 * values, and `metadata` keys — per OOMP.md §6.3 (reversed). This applies
 * both to a top-level attribute definition artefact (whose `type` etc.
 * live at the top level) and to each individual attribute slot of a
 * class artefact (whose `type` etc. live nested under
 * `attributes.<slotName>`, handled by the caller in
 * `unqualifyFqnRanges`).
 *
 * Crucially, `type` only holds an FQN range when `kind` is one of
 * `object`, `class`, `enum`, or `attribute` — for `kind: "primitive"`,
 * `type` holds a primitive type name (e.g. "string", "uint8") and MUST
 * NOT be touched. Likewise `valueType`/`keyType` only hold FQN ranges
 * when the corresponding `valueKind`/`keyKind` is one of those same four
 * kinds, not when it is "primitive".
 */
function unqualifyOwnFqnRangeProperties(obj: JsonObject, namespace: string): void {
	const kindHoldsFqnRange = (kind: JsonValue | undefined): boolean =>
		typeof kind === "string" &&
		(kind === "object" || kind === "class" || kind === "enum" || kind === "attribute");

	// extends: string | string[] — always an FQN range when present.
	if ("extends" in obj) {
		const ext = obj.extends;
		if (typeof ext === "string") {
			obj.extends = unqualify(ext, namespace);
		} else if (Array.isArray(ext)) {
			obj.extends = ext.map((v) => (typeof v === "string" ? unqualify(v, namespace) : v));
		}
	}

	// type: an FQN range only when this slot's own "kind" says so.
	if (typeof obj.type === "string" && kindHoldsFqnRange(obj.kind)) {
		obj.type = unqualify(obj.type, namespace);
	}

	// valueType: an FQN range only when "valueKind" says so.
	if (typeof obj.valueType === "string" && kindHoldsFqnRange(obj.valueKind)) {
		obj.valueType = unqualify(obj.valueType, namespace);
	}

	// keyType: an FQN range only when "keyKind" says so.
	if (typeof obj.keyType === "string" && kindHoldsFqnRange(obj.keyKind)) {
		obj.keyType = unqualify(obj.keyType, namespace);
	}

	// aliases: { aliasName: fqnRangeString } — always FQN ranges.
	if ("aliases" in obj && isPlainObject(obj.aliases)) {
		const aliases = obj.aliases as JsonObject;
		for (const key of Object.keys(aliases)) {
			const val = aliases[key];
			if (typeof val === "string") {
				aliases[key] = unqualify(val, namespace);
			}
		}
	}

	// metadata: { fqnRangeKey: { ... } } — the KEYS are always FQN ranges.
	if ("metadata" in obj && isPlainObject(obj.metadata)) {
		const metadata = obj.metadata as JsonObject;
		const unqualifiedMetadata: JsonObject = {};
		for (const key of Object.keys(metadata)) {
			unqualifiedMetadata[unqualify(key, namespace)] = metadata[key];
		}
		obj.metadata = unqualifiedMetadata;
	}
}

/**
 * Mutates `entry` in place, unqualifying FQN/FQN-range values throughout
 * the entire entry: on the entry itself (covers attribute definition
 * artefacts, whose `type` etc. are top-level properties, and a class
 * artefact's own `extends`/`aliases`/`metadata`), and additionally inside
 * every attribute slot under `attributes` (covers a class artefact's
 * per-slot `type`/`valueType`/`keyType`/`aliases`/`metadata`, which
 * otherwise are never visited and stay fully namespace-qualified).
 */
function unqualifyFqnRanges(entry: JsonObject, namespace: string): void {
	unqualifyOwnFqnRangeProperties(entry, namespace);

	if ("attributes" in entry && isPlainObject(entry.attributes)) {
		const attributes = entry.attributes as JsonObject;
		for (const slotName of Object.keys(attributes)) {
			const slot = attributes[slotName];
			if (isPlainObject(slot)) {
				unqualifyOwnFqnRangeProperties(slot, namespace);
			}
		}
	}
}

/**
 * Builds a single OOMP entry for one artefact: strips `fqn` and any other
 * property OOML artefacts never store explicitly (see
 * ALWAYS_STRIP_ENTRY_PROPERTIES), drops `name` when it equals the
 * artefact's own local name (relying on inference), removes every
 * property already captured in `common`, and unqualifies FQN/FQN-range
 * values scoped to this package's namespace — both on the entry itself
 * and inside every one of its attribute slots.
 */
function buildEntry(loaded: LoadedArtefact, common: JsonObject): JsonObject {
	const entry: JsonObject = { ...loaded.artefact };

	for (const key of ALWAYS_STRIP_ENTRY_PROPERTIES) {
		delete entry[key];
	}

	// Drop name when it matches the local FQN name; expansion will infer it.
	if (entry.name === loaded.localName) {
		delete entry.name;
	}

	// Remove any property already hoisted into common.
	for (const key of Object.keys(common)) {
		if (key in entry && deepEqual(entry[key], common[key])) {
			delete entry[key];
		}
	}

	unqualifyFqnRanges(entry, loaded.namespace);

	return entry;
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
		return; // --help was shown, or no arguments were given.
	}

	try {
		console.log(`Scanning "${options.artefactsDir}" for OOML artefacts...`);

		const jsonFiles = findJsonFiles(options.artefactsDir);
		if (jsonFiles.length === 0) {
			throw new CliError(
				`No ".json" files found under "${options.artefactsDir}".`,
			);
		}

		const allArtefacts = jsonFiles
			.map(loadArtefact)
			.filter((a): a is LoadedArtefact => a !== null);

		if (allArtefacts.length === 0) {
			throw new CliError(
				`Found ${jsonFiles.length} ".json" file(s) under "${options.artefactsDir}", but none were valid OOML artefacts.`,
			);
		}

		const matching = allArtefacts.filter((a) => a.namespace === options.namespace);

		if (matching.length === 0) {
			const foundNamespaces = [...new Set(allArtefacts.map((a) => a.namespace))].sort();
			console.error(
				`No artefacts with namespace "${options.namespace}" were found in "${options.artefactsDir}".`,
			);
			console.error(
				`Namespace(s) found instead:\n${foundNamespaces.map((ns) => `  - ${ns}`).join("\n")}`,
			);
			process.exitCode = 1;
			return;
		}

		const classArtefacts = matching.filter((a) => !a.isAttributeDefinition);
		const attrArtefacts = matching.filter((a) => a.isAttributeDefinition);

		console.log(
			`Found ${matching.length} artefact(s) in namespace "${options.namespace}": ${classArtefacts.length} class(es), ${attrArtefacts.length} attribute definition(s).`,
		);

		const common = computeCommonBlock(matching);

		const classes: JsonObject = {};
		for (const loaded of classArtefacts) {
			const key = `${loaded.localName}@${loaded.version}`;
			classes[key] = buildEntry(loaded, common);
		}

		const attributes: JsonObject = {};
		for (const loaded of attrArtefacts) {
			const key = `${loaded.localName}@${loaded.version}`;
			attributes[key] = buildEntry(loaded, common);
		}

		const oompDocument: JsonObject = {
			oomp: "0.1.0",
			namespace: options.namespace,
			...(Object.keys(common).length > 0 ? { common } : {}),
			...(classArtefacts.length > 0 ? { classes } : {}),
			...(attrArtefacts.length > 0 ? { attributes } : {}),
		};

		fs.mkdirSync(options.outputDir, { recursive: true });
		const outputPath = path.join(options.outputDir, `${options.namespace}.json`);
		const serialized = options.pretty
			? JSON.stringify(oompDocument, null, "\t") + "\n"
			: JSON.stringify(oompDocument);

		fs.writeFileSync(outputPath, serialized, "utf-8");

		console.log(`Wrote OOMP document to "${outputPath}".`);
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
