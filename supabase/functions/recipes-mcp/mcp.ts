// The Model Context Protocol's few messages, answered over plain JSON.
//
// Hand-written rather than the SDK, as Plates' connector is: the protocol a
// tool server needs is a handful of methods, and this way the tests run it
// under Node with nothing installed, the same file Deno runs.
import { Refusal, TOOLS } from "./tools.ts";
import type { Ctx } from "./tools.ts";

/** Versions this server speaks, newest first. A client asking for another gets the newest. */
export const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

export const INSTRUCTIONS = [
  "Recipes is the family recipe site (recipes.cartergividen.com).",
  "Find recipes with search_recipes, then get_recipe for the full ingredients and steps.",
  "Ingredients and instructions are lists of plain lines, in order.",
  "Confirm with the person before adding or changing a recipe, and say what changed.",
  "Change a recipe's photos with set_recipe_photos, from web addresses; photos attached in the chat can't be passed on.",
  "Recipes added or with changed ingredients here are marked for review on the site, where saving them once fills in what Plates needs for shopping lists.",
  "For grocery prices, list_prices shows what is on record and how old it is; find current ones with find_walmart_price (searches are limited each month), then save each with save_price, with store \"Estimate\" when guessing rather than finding a real price.",
].join(" ");

// deno-lint-ignore no-explicit-any
type Message = Record<string, any>;

const ok = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const fail = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

/**
 * One message in, its reply out, or null for a notification (which has no
 * reply). A tool's own failure is a result the AI can read, not a protocol
 * error, so it can say what went wrong and try again.
 */
export async function answer(message: Message, ctx: Ctx): Promise<Message | null> {
  if (!message || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
    return fail(message?.id, -32600, "Not a JSON-RPC 2.0 request.");
  }
  const { id, method, params } = message;
  if (id === undefined) return null;   // a notification: nothing to say back

  switch (method) {
    case "initialize": {
      const asked = params?.protocolVersion;
      return ok(id, {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "recipes", title: "Recipes", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return ok(id, {});
    case "tools/list":
      return ok(id, {
        tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) =>
          ({ name, title, description, inputSchema, annotations })),
      });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return fail(id, -32602, `No tool called ${params?.name}.`);
      try {
        const result = await tool.run(params?.arguments ?? {}, ctx);
        return ok(id, { content: [{ type: "text", text: JSON.stringify(result) }] });
      } catch (e) {
        const text = e instanceof Refusal ? e.message : `Recipes couldn't do that: ${(e as Error)?.message ?? e}`;
        return ok(id, { content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return fail(id, -32601, `Recipes doesn't answer ${method}.`);
  }
}

/** A POST body: one message or a batch. Null when nothing needs saying back. */
export async function answerBody(body: unknown, ctx: Ctx): Promise<unknown | null> {
  if (Array.isArray(body)) {
    const replies = (await Promise.all(body.map((m) => answer(m, ctx)))).filter(Boolean);
    return replies.length ? replies : null;
  }
  return answer(body as Message, ctx);
}
