import { MAX_ITEMS, MAX_PROPS_SIZE, MAX_TEXT, parseDefinition, type DefinitionError, type KeyDef, type Schema } from "./schema.ts";
import { isObject } from "./security.ts";

// The schema as a JSON Schema (draft 2020-12) document: the specification of
// the props of one user, which any JSON Schema validator understands. The
// panel exports it and imports it back. Only what Chancela can enforce is
// written, and an import refuses anything else rather than ignore it: a rule
// in the file that Chancela would not apply is worse than an error.

export const JSON_SCHEMA_DIALECT = "https://json-schema.org/draft/2020-12/schema";
/** Chancela's own annotation: whether the person sees the prop on their profile. Validators ignore it. */
export const SELF_VISIBLE = "x-chancela-selfVisible";
/** The most keys one import may carry. */
export const MAX_IMPORT_KEYS = 500;

/** The document that describes the props object of one user. */
export function toJsonSchema(schema: Schema): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const def of schema.values()) {
    const text = { type: "string", ...(def.allowed ? { enum: def.allowed } : {}), maxLength: def.maxLength ?? MAX_TEXT };
    properties[def.key] = {
      ...(def.type === "string" ? text : def.type === "string[]" ? { type: "array", items: text, maxItems: MAX_ITEMS } : { type: def.type }),
      ...(def.description ? { description: def.description } : {}),
      ...(def.default !== null ? { default: def.default } : {}),
      [SELF_VISIBLE]: def.selfVisible,
    };
  }
  return {
    $schema: JSON_SCHEMA_DIALECT,
    title: "Chancela props",
    description: `The props of one user. The dots in the names only group the props of one system: nothing is nested. All the props of one user, as JSON, fit in ${MAX_PROPS_SIZE} characters.`,
    type: "object",
    properties,
    required: [...schema.values()].filter((def) => def.required).map((def) => def.key),
    additionalProperties: false,
  };
}

export type ImportError = {
  code: "invalid_file" | "too_many_keys" | "unsupported_keyword" | "invalid_required" | DefinitionError;
  key?: string;
  keyword?: string;
};

const TOP_KEYWORDS = new Set(["$schema", "$id", "title", "description", "type", "properties", "required", "additionalProperties"]);
const KEY_KEYWORDS = new Set(["type", "description", "default", "enum", "maxLength", "items", "maxItems", SELF_VISIBLE]);
const TEXT_KEYWORDS = new Set(["type", "enum", "maxLength"]);

/** Reads a document made by `toJsonSchema` (or written by hand in the same form) into key definitions, in order. */
export function fromJsonSchema(doc: unknown): KeyDef[] | ImportError {
  if (!isObject(doc) || !isObject(doc.properties)) return { code: "invalid_file" };
  for (const keyword of Object.keys(doc)) if (!TOP_KEYWORDS.has(keyword)) return { code: "unsupported_keyword", keyword };
  if (doc.type !== undefined && doc.type !== "object") return { code: "unsupported_keyword", keyword: "type" };
  if (doc.additionalProperties !== undefined && doc.additionalProperties !== false) return { code: "unsupported_keyword", keyword: "additionalProperties" };

  const entries = Object.entries(doc.properties);
  if (entries.length > MAX_IMPORT_KEYS) return { code: "too_many_keys" };
  const required = doc.required ?? [];
  if (!Array.isArray(required)) return { code: "invalid_required" };
  for (const name of required) {
    if (typeof name !== "string" || !Object.hasOwn(doc.properties, name)) return { code: "invalid_required", key: String(name).slice(0, 64) };
  }

  const defs: KeyDef[] = [];
  for (const [key, spec] of entries) {
    if (!isObject(spec)) return { code: "invalid_type", key };
    for (const keyword of Object.keys(spec)) if (!KEY_KEYWORDS.has(keyword)) return { code: "unsupported_keyword", key, keyword };
    let text: Record<string, unknown> = spec;
    let type = spec.type;
    if (spec.type === "array") {
      if (!isObject(spec.items) || spec.items.type !== "string") return { code: "invalid_type", key };
      for (const keyword of Object.keys(spec.items)) if (!TEXT_KEYWORDS.has(keyword)) return { code: "unsupported_keyword", key, keyword: `items.${keyword}` };
      if (spec.enum !== undefined || spec.maxLength !== undefined) return { code: "unsupported_keyword", key, keyword: spec.enum !== undefined ? "enum" : "maxLength" };
      // The limit on the number of items is Chancela's, the same for every list.
      if (spec.maxItems !== undefined && spec.maxItems !== MAX_ITEMS) return { code: "unsupported_keyword", key, keyword: "maxItems" };
      text = spec.items;
      type = "string[]";
    } else if (spec.items !== undefined || spec.maxItems !== undefined) {
      return { code: "unsupported_keyword", key, keyword: spec.items !== undefined ? "items" : "maxItems" };
    }
    // An empty list of allowed values would accept nothing, not anything.
    if (Array.isArray(text.enum) && text.enum.length === 0) return { code: "invalid_allowed", key };
    if (spec[SELF_VISIBLE] !== undefined && typeof spec[SELF_VISIBLE] !== "boolean") return { code: "unsupported_keyword", key, keyword: SELF_VISIBLE };
    const def = parseDefinition(key, {
      type, required: required.includes(key), default: spec.default ?? null, description: spec.description ?? "",
      selfVisible: spec[SELF_VISIBLE] === true, allowed: text.enum ?? null,
      // The general limit, written out by the export, is the same as no limit of its own.
      maxLength: text.maxLength === MAX_TEXT ? null : text.maxLength ?? null,
    });
    if (typeof def === "string") return { code: def, key };
    defs.push(def);
  }
  return defs;
}
