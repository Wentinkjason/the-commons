// What: errors that teach (2026-12-05) for the MCP door's argument checks. A tool's arguments are checked against its
// strict zod schema by the SDK before the tool runs; this rewrites the words of a refusal, one generic rule for every
// tool, so that it says what the tool wanted:
//   - an unknown argument names the arguments the tool (or the object it sits in) takes, with "(optional)" on the ones
//     it may leave out, and a likely meant one ("did you mean characterName?") when one name holds the other;
//   - a missing required argument names the argument with its own description from the tool's input schema
//     ("Required: expectTurn, the match's current turn number (get_match shows it as turn.number)");
//   - any other refusal of an argument keeps zod's words and adds that description ("... at expectTurn: expectTurn is
//     the match's current turn number (...)").
// Why: the blind readers (research folder agent-walks/2026-12-05-blind-readers.md) met "Required at expectTurn" with no
// word on what the value was, and list_notifications' "Unrecognized key(s) in object: 'all'" without the keys it does
// accept: "the error didn't say which keys it does accept". The descriptions are already written for tools/list; a
// refusal is the moment an agent needs them most.
// How it works: teachArgumentErrors(server) wraps the McpServer's validateToolInput (SDK 1.32.2, a private method; the
// call-tool handler calls it as this.validateToolInput, so an own property on the instance is the one called). The SDK's
// check runs first, unchanged (its element count included); only when it refuses with InvalidParams does the wrapper
// parse the arguments again with the same schema and throw the same McpError code with the same prefix ("Input validation
// error: Invalid arguments for tool <name>: ") and teachIssues' lines in place of zod's. So the answer keeps its shape: an
// isError result "MCP error -32602: Input validation error: ...", HTTP 200, nothing run; the door's key masking
// (routes.ts maskOutgoing) still applies to it.
// How to tell it works: mcp/arguments.test.ts (the blind readers' two calls over real MCP, the nested and the did-you-mean
// cases, every tool's required arguments carrying a description).
// What makes it stale: an SDK upgrade (validateToolInput renamed or its message changed: the wrapper then leaves the SDK's
// words alone and arguments.test.ts fails), zod 4 (issue codes and the schema classes walked here).
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ErrorCode, McpError } from "@modelcontextprotocol/sdk/types.js";

/** The SDK's own prefix for a refused argument, kept word for word (it is what a host already shows). */
export const argumentsPrefix = (toolName: string) => `Input validation error: Invalid arguments for tool ${toolName}: `;

/** The schema inside optional, nullable, default and effects wrappers. */
function unwrap(s: z.ZodTypeAny): z.ZodTypeAny {
  for (;;) {
    if (s instanceof z.ZodOptional || s instanceof z.ZodNullable) s = s.unwrap();
    else if (s instanceof z.ZodDefault) s = s._def.innerType;
    else if (s instanceof z.ZodEffects) s = s.innerType();
    else return s;
  }
}

/** The schema of the argument at `path` (object keys and array indexes), or undefined when the path leaves the schema. */
function schemaAt(root: z.ZodTypeAny, path: readonly (string | number)[]): z.ZodTypeAny | undefined {
  let s: z.ZodTypeAny | undefined = root;
  for (const key of path) {
    const u: z.ZodTypeAny = unwrap(s);
    if (u instanceof z.ZodObject && typeof key === "string") s = (u.shape as Record<string, z.ZodTypeAny>)[key];
    else if (u instanceof z.ZodArray && typeof key === "number") s = u.element as z.ZodTypeAny;
    else return undefined;
    if (!s) return undefined;
  }
  return s;
}

/** `mentions[0].id`, `expectTurn`. */
const named = (path: readonly (string | number)[]) =>
  path.map((k, i) => (typeof k === "number" ? `[${k}]` : i ? `.${k}` : k)).join("");

/** A description as the rest of a sentence: its first word in lower case unless it is an acronym, no closing period. */
function asClause(d: string): string {
  const t = d.trim().replace(/\.$/, "");
  return /^[A-Z](?![A-Z])/.test(t) ? t[0].toLowerCase() + t.slice(1) : t;
}

/** The arguments an object takes, in its order, "(optional)" on the ones that may be left out. */
function takes(obj: z.ZodObject<z.ZodRawShape>): string[] {
  return Object.entries(obj.shape as Record<string, z.ZodTypeAny>).map(([k, v]) => (v.isOptional() ? `${k} (optional)` : k));
}

/** The argument an unknown one most likely meant: one name holds the other (case aside), both at least 3 letters. */
function meant(unknown: string, known: readonly string[]): string | undefined {
  const u = unknown.toLowerCase();
  if (u.length < 3) return undefined;
  return known.find((k) => k.length >= 3 && (k.toLowerCase().includes(u) || u.includes(k.toLowerCase())));
}

/**
 * The lines of a refused call, one per zod issue, worded to teach (see the header). `schema` is the tool's input
 * schema; `toolName` names the tool where an unknown argument sits at the top level.
 */
export function teachIssues(toolName: string, schema: z.ZodTypeAny, issues: readonly z.ZodIssue[]): string {
  return issues.map((issue) => {
    const where = named(issue.path);
    if (issue.code === "unrecognized_keys") {
      const obj = schemaAt(schema, issue.path);
      const shape = obj ? unwrap(obj) : undefined;
      const accepted = shape instanceof z.ZodObject ? takes(shape) : [];
      const knownNames = shape instanceof z.ZodObject ? Object.keys(shape.shape) : [];
      const listed = issue.keys.map((k) => {
        const guess = meant(k, knownNames);
        return `'${k}'${guess ? ` (did you mean ${guess}?)` : ""}`;
      }).join(", ");
      const owner = issue.path.length ? where : toolName;
      const what = accepted.length ? `takes: ${accepted.join(", ")}` : "takes no arguments";
      return `Unrecognized key(s) in object: ${listed}. ${owner} ${what}`;
    }
    const field = issue.path.length ? schemaAt(schema, issue.path) : undefined;
    const about = field?.description ? asClause(field.description) : undefined;
    if (issue.code === "invalid_type" && issue.received === "undefined" && issue.path.length) {
      return `Required: ${where}${about ? `, ${about}` : ""}`;
    }
    if (!issue.path.length) return issue.message;
    return `${issue.message} at ${where}${about ? `: ${where} is ${about}` : ""}`;
  }).join("\n");
}

type Validate = (tool: { inputSchema?: unknown }, args: unknown, toolName: string) => Promise<unknown>;

/**
 * Make every argument refusal of this server's tools teach (see the header). Leaves the server as it is when the SDK no
 * longer has validateToolInput (an upgrade): arguments.test.ts then fails on the words.
 */
export function teachArgumentErrors(server: McpServer): void {
  const inner = server as unknown as { validateToolInput?: Validate };
  const sdk = inner.validateToolInput;
  if (typeof sdk !== "function") return;
  inner.validateToolInput = async (tool, args, toolName) => {
    try {
      return await sdk.call(server, tool, args, toolName);
    } catch (err) {
      const schema = tool.inputSchema;
      if (!(err instanceof McpError) || err.code !== ErrorCode.InvalidParams || !(schema instanceof z.ZodType)) throw err;
      const again = await schema.safeParseAsync(args ?? {});
      if (again.success) throw err; // refused for something else (too many elements): the SDK's words stand
      throw new McpError(ErrorCode.InvalidParams, `${argumentsPrefix(toolName)}${teachIssues(toolName, schema, again.error.issues)}`);
    }
  };
}
