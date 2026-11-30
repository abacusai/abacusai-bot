import type { RpcContext } from "../context";
import { unsupported } from "../errors";
import { impl, requireMainRenderer } from "./impl";

/** The main window only: these hold the keys to the user's servers. */
const servers = (context: RpcContext, path: string) => {
  requireMainRenderer(context);
  const remote = context.deps.serviceHost.remoteServers;
  if (!remote) throw unsupported(path);
  return remote;
};

export const serversRouter = impl.servers.router({
  list: impl.servers.list.handler(({ context }) =>
    servers(context, "servers.list").list()
  ),
  remove: impl.servers.remove.handler(({ input, context }) =>
    servers(context, "servers.remove").remove(input.name)
  ),
  answerForm: impl.servers.answerForm.handler(async ({ input, context }) => ({
    problem: await servers(context, "servers.answerForm").answerForm(
      input.requestId,
      input.conversationKey,
      input.server,
      input.trust
    ),
  })),
});
