import { z } from "zod";
import { directoryQuery, pluginHref } from "../../lib/plugin-links";
import { accountTabs } from "../../lib/community";
import { feedbackHref } from "../../lib/feedback";
import { publicPlugin } from "../../data/public-catalog";
import { CommunityError } from "./store";
import { uuid } from "./validation";

const directory = z.string().max(1200).default("");
const pluginId = z.string().max(120);
const legacyInput = z.strictObject({
  pluginId,
  section: z.enum(["reviews", "comments"]),
  directory,
});
export const loginInput = z.union([legacyInput, z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("home"), directory, anchor: z.enum(["", "plugins", "guide", "top"]), savedAfterLogin: z.literal(true).optional() }),
  z.strictObject({ kind: z.literal("support"), anchor: z.enum(["requests", "my-records"]).optional() }),
  z.strictObject({ kind: z.literal("account"), tab: z.enum(accountTabs) }),
  z.strictObject({ kind: z.literal("feedback"), pluginId: pluginId.optional(), resume: uuid.optional(), modal: z.boolean().optional(), directory }),
  z.strictObject({ kind: z.literal("plugin"), pluginId, directory, section: z.enum(["", "reviews", "comments"]),
    discussion: uuid.optional(), reply: uuid.optional() }),
])]);

export function targetLocation(input: z.infer<typeof loginInput>, lookup = publicPlugin): { path: string; anchor: string; failurePath?: string } {
  function requirePlugin(id: string) {
    if (!lookup(id)) throw new CommunityError(404, "NOT_FOUND");
  }
  if ("kind" in input && input.kind === "home") {
    const directory = directoryQuery(input.directory);
    const path = "/" + directory;
    if (!input.savedAfterLogin) return { path, anchor: input.anchor };
    const next = new URLSearchParams(directory);
    next.set("saved", "1");
    next.delete("page");
    return { path: "/" + directoryQuery(next.toString()), anchor: input.anchor, failurePath: path };
  }
  if ("kind" in input && input.kind === "support") return { path: "/support", anchor: input.anchor ?? "requests" };
  if ("kind" in input && input.kind === "account") return { path: "/account?tab=" + input.tab, anchor: "" };
  if ("kind" in input && input.kind === "feedback") {
    if (input.pluginId) requirePlugin(input.pluginId);
    if (!input.modal) return { path: feedbackHref(input.pluginId, input.resume), anchor: "" };
    const base = input.pluginId ? pluginHref(input.pluginId, input.directory) : "/" + directoryQuery(input.directory);
    const [pathname, query] = base.split("?");
    const params = new URLSearchParams(query);
    params.set("feedback", input.pluginId ? "correction" : "submission");
    if (input.resume) params.set("resume", input.resume);
    return { path: pathname + "?" + params, anchor: "" };
  }
  requirePlugin(input.pluginId);
  const path = pluginHref(input.pluginId, input.directory);
  const [pathname, query] = path.split("?");
  const params = new URLSearchParams(query);
  if ("kind" in input && input.section === "comments") {
    if (input.discussion) params.set("discussion", input.discussion);
    if (input.reply) params.set("reply", input.reply);
  }
  return { path: pathname + (params.size ? "?" + params : ""), anchor: input.section };
}
